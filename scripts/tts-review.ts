#!/usr/bin/env bun
/**
 * Browser-based whole-chapter TTS review & annotation server for /root/qingshan-gujian.
 *
 * Features:
 * - Whole chapters only (drafts/volX/chNN.md), live directory scanning + mtime cache
 * - Fixed character voice casting + 8 wuxia extra archetypes loaded from scripts/tts-cast.json (hot-reloaded)
 * - Configurable natural breaths ("气口") between sentences, dialogue turns, paragraphs, and `* * *` scenes
 * - High-concurrency Python asyncio edge-tts batch worker + two-level content-hash cache:
 *     L1: .tts-cache/turns/    (per-turn MP3 + SentenceBoundary cues + exact MPEG duration)
 *     L2: .tts-cache/chapters/ (lossless ffmpeg-concat chapter MP3 + merged verbatim segments)
 * - Review notes read/write directly to reports/chNN-review-notes.md
 *
 * Usage:
 *   bun scripts/tts-review.ts [--port 4173] [--host 127.0.0.1]
 *   bun scripts/tts-review.ts --precache vol1 [--voice zh-CN-YunjianNeural] [--dialogue cast] [--breath normal]
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const DRAFTS_DIR = join(REPO_ROOT, 'drafts');
const REPORTS_DIR = join(REPO_ROOT, 'reports');
const CACHE_DIR = join(REPO_ROOT, '.tts-cache');
const TURN_CACHE_DIR = join(CACHE_DIR, 'turns');
const CHAPTER_CACHE_DIR = join(CACHE_DIR, 'chapters');
const HTML_PATH = join(import.meta.dir, 'tts-review.html');
const BATCH_PY_PATH = join(import.meta.dir, 'tts-batch.py');
const CAST_JSON_PATH = join(import.meta.dir, 'tts-cast.json');

const BATCH_CONCURRENCY = 8;

mkdirSync(TURN_CACHE_DIR, { recursive: true });
mkdirSync(CHAPTER_CACHE_DIR, { recursive: true });
mkdirSync(REPORTS_DIR, { recursive: true });

const VOICES = [
  { id: 'zh-CN-YunjianNeural', label: '旁白：云健（说书男声 · 推荐）' },
  { id: 'zh-CN-YunxiNeural', label: '旁白：云希（叙事男声）' },
  { id: 'zh-CN-YunyangNeural', label: '旁白：云扬（播音男声）' },
  { id: 'zh-CN-XiaoxiaoNeural', label: '旁白：晓晓（自然女声）' },
  { id: 'zh-CN-XiaoyiNeural', label: '旁白：晓伊（轻快女声）' },
] as const;

const DIALOGUE_MODES = [
  { id: 'cast', label: '配音：角色固定音色 + 龙套套路' },
  { id: 'auto', label: '配音：简易男女分声（云希/晓晓）' },
  { id: 'off', label: '配音：单音色不区分' },
] as const;

const BREATH_PRESETS = {
  compact: {
    id: 'compact',
    label: '气口：紧凑（段 0.25s）',
    paraMs: 250,
    dialogueMs: 120,
    sentenceMs: 0,
    sceneMs: 900,
  },
  normal: {
    id: 'normal',
    label: '气口：舒缓（段 0.55s · 推荐）',
    paraMs: 550,
    dialogueMs: 220,
    sentenceMs: 0,
    sceneMs: 1400,
  },
  storyteller: {
    id: 'storyteller',
    label: '气口：说书（句 0.26s / 段 0.75s）',
    paraMs: 750,
    dialogueMs: 280,
    sentenceMs: 260,
    sceneMs: 1600,
  },
} as const;

type DialogueMode = (typeof DIALOGUE_MODES)[number]['id'];
type BreathMode = keyof typeof BREATH_PRESETS;

const ALLOWED_VOICE_IDS = new Set<string>(VOICES.map((v) => v.id));
const ALLOWED_DIALOGUE_MODES = new Set<string>(DIALOGUE_MODES.map((m) => m.id));
const ALLOWED_BREATH_MODES = new Set<string>(Object.keys(BREATH_PRESETS));
const WHOLE_CHAPTER_RE = /^ch\d+\.md$/i;

interface VoiceProfile {
  name: string;
  gender: 'male' | 'female';
  voice: string;
  pitch: string;
  rate: string;
  isNamed: boolean;
}

interface CastCharacterConfig {
  name: string;
  aliases?: string[];
  role?: string;
  gender: 'male' | 'female';
  voice: string;
  pitch: string;
  rate: string;
}

interface CastArchetypeConfig {
  id: string;
  name: string;
  keywords: string[];
  gender: 'male' | 'female';
  voice: string;
  pitch: string;
  rate: string;
}

interface CastFileConfig {
  version: number;
  description?: string;
  characters: CastCharacterConfig[];
  archetypes: CastArchetypeConfig[];
  fallback: {
    female: { name: string; voice: string; pitch: string; rate: string };
    male: { name: string; voice: string; pitch: string; rate: string };
  };
}

interface CastMatcher {
  token: string;
  profile: VoiceProfile;
  priority: number; // higher = preferred on tie
}

interface LoadedCast {
  mtimeMs: number;
  raw: CastFileConfig;
  matchers: CastMatcher[];
  fallbackMale: VoiceProfile;
  fallbackFemale: VoiceProfile;
}

let cachedCast: LoadedCast | null = null;

function getCast(): LoadedCast {
  const st = statSync(CAST_JSON_PATH);
  if (cachedCast && cachedCast.mtimeMs === st.mtimeMs) return cachedCast;

  const raw = JSON.parse(readFileSync(CAST_JSON_PATH, 'utf8')) as CastFileConfig;
  const matchers: CastMatcher[] = [];

  for (const ch of raw.characters) {
    const profile: VoiceProfile = {
      name: ch.name,
      gender: ch.gender,
      voice: ch.voice,
      pitch: ch.pitch || '+0Hz',
      rate: ch.rate || '+0%',
      isNamed: true,
    };
    const tokens = [ch.name, ...(ch.aliases || [])].filter(Boolean);
    for (const token of tokens) {
      matchers.push({ token, profile, priority: 2 });
    }
  }

  for (const arch of raw.archetypes) {
    const profile: VoiceProfile = {
      name: arch.name,
      gender: arch.gender,
      voice: arch.voice,
      pitch: arch.pitch || '+0Hz',
      rate: arch.rate || '+0%',
      isNamed: false,
    };
    for (const kw of arch.keywords) {
      if (!kw) continue;
      matchers.push({ token: kw, profile, priority: 1 });
    }
  }

  // Sort longest token first, then named characters before archetypes
  matchers.sort((a, b) => b.token.length - a.token.length || b.priority - a.priority);

  cachedCast = {
    mtimeMs: st.mtimeMs,
    raw,
    matchers,
    fallbackMale: {
      name: raw.fallback.male.name,
      gender: 'male',
      voice: raw.fallback.male.voice,
      pitch: raw.fallback.male.pitch || '+0Hz',
      rate: raw.fallback.male.rate || '+0%',
      isNamed: false,
    },
    fallbackFemale: {
      name: raw.fallback.female.name,
      gender: 'female',
      voice: raw.fallback.female.voice,
      pitch: raw.fallback.female.pitch || '+0Hz',
      rate: raw.fallback.female.rate || '+0%',
      isNamed: false,
    },
  };
  return cachedCast;
}

interface Paragraph {
  pIdx: number;
  lineNo: number;
  text: string;
  isHeading: boolean;
  sceneBreakBefore: boolean;
}

interface SceneAnchor {
  index: number;
  lineNo: number;
  preview: string;
}

interface SynthTurn {
  index: number;
  pIdx: number;
  lineNo: number;
  kind: 'narration' | 'dialogue';
  speaker: string;
  displayText: string;
  ttsText: string;
  voice: string;
  pitch: string;
  rate: string;
  pauseAfterMs: number;
}

interface Segment {
  id: number;
  pIdx: number;
  lineNo: number;
  text: string;
  kind: 'narration' | 'dialogue';
  speaker: string;
  voice: string;
  pitch: string;
  rate: string;
  startMs: number | null;
  endMs: number | null;
}

interface SrtCue {
  startMs: number;
  endMs: number;
  text: string;
}

interface SynthConfig {
  voice: string;
  dialogue: DialogueMode;
  breath: BreathMode;
}

interface DraftEntry {
  file: string;
  vol: string;
  chapter: string;
  name: string;
  title: string;
  chars: number;
  mtimeMs: number;
  cached: boolean;
  cachedTurns: number;
  totalTurns: number;
  scenes: SceneAnchor[];
}

interface NoteItem {
  lineIndex: number;
  raw: string;
  done: boolean;
  time: string;
  location: string | null;
  sectionFile: string | null;
  lineNo: number | null;
  quote: string;
  comment: string;
}

interface SynthProgress {
  status: 'running' | 'done' | 'error';
  doneTurns: number;
  totalTurns: number;
  cachedTurns: number;
  startedAt: number;
  error?: string;
}

// ---------------------------------------------------------------------------
// Path safety & validation
// ---------------------------------------------------------------------------

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function resolveDraftPath(relFile: string): string {
  const cleaned = relFile.replace(/^\/+/, '');
  if (!cleaned.endsWith('.md') || cleaned.includes('..')) {
    throw new HttpError(400, 'Invalid draft path');
  }
  if (!WHOLE_CHAPTER_RE.test(basename(cleaned))) {
    throw new HttpError(400, `Only whole chapter files (chNN.md) are supported: ${relFile}`);
  }
  const abs = resolve(DRAFTS_DIR, cleaned);
  if (!abs.startsWith(DRAFTS_DIR + '/') || !existsSync(abs)) {
    throw new HttpError(404, `Chapter not found: ${relFile}`);
  }
  return abs;
}

function getChapterKey(relFile: string): string {
  const name = basename(relFile, '.md');
  const m = name.match(/^(ch\d+)/i);
  return m ? m[1]!.toLowerCase() : name;
}

function getNotesFilePath(relFile: string): string {
  const ch = getChapterKey(relFile);
  const abs = resolve(REPORTS_DIR, `${ch}-review-notes.md`);
  if (!abs.startsWith(REPORTS_DIR + '/')) {
    throw new HttpError(400, 'Invalid notes path');
  }
  return abs;
}

function parseConfig(params: {
  voice?: string | null;
  dialogue?: string | null;
  breath?: string | null;
}): SynthConfig {
  const voice = params.voice || VOICES[0].id;
  if (!ALLOWED_VOICE_IDS.has(voice)) throw new HttpError(400, `Unsupported voice: ${voice}`);

  const rawDialogue = params.dialogue || 'cast';
  const dialogue = (ALLOWED_DIALOGUE_MODES.has(rawDialogue) ? rawDialogue : 'cast') as DialogueMode;

  const rawBreath = params.breath || 'normal';
  const breath = (ALLOWED_BREATH_MODES.has(rawBreath) ? rawBreath : 'normal') as BreathMode;

  return { voice, dialogue, breath };
}

// ---------------------------------------------------------------------------
// Markdown parsing, contextual speaker resolution & turn segmentation
// ---------------------------------------------------------------------------

function parseMarkdownParagraphs(raw: string): Paragraph[] {
  const lines = raw.split(/\r?\n/);
  const paragraphs: Paragraph[] = [];
  let pIdx = 0;
  let pendingSceneBreak = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    if (
      /^(\*\s*){3,}$/.test(trimmed) ||
      /^(-\s*){3,}$/.test(trimmed) ||
      /^(_\s*){3,}$/.test(trimmed)
    ) {
      if (paragraphs.length > 0) pendingSceneBreak = true;
      continue;
    }
    if (/^<!--[\s\S]*-->$/.test(trimmed)) continue;

    const isHeading = /^#{1,6}\s+/.test(trimmed);
    const text = trimmed
      .replace(/^#{1,6}\s+/, '')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/\*(.+?)\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    if (!text) continue;

    paragraphs.push({
      pIdx: pIdx++,
      lineNo: i + 1,
      text,
      isHeading,
      sceneBreakBefore: pendingSceneBreak,
    });
    pendingSceneBreak = false;
  }

  return paragraphs;
}

function extractSceneAnchors(paragraphs: Paragraph[]): SceneAnchor[] {
  const scenes: SceneAnchor[] = [];
  for (const p of paragraphs) {
    if (p.isHeading) continue;
    if (scenes.length === 0 || p.sceneBreakBefore) {
      const clean = p.text.replace(/\s+/g, '');
      const preview = clean.length > 20 ? `${clean.slice(0, 20)}…` : clean;
      scenes.push({
        index: scenes.length + 1,
        lineNo: p.lineNo,
        preview,
      });
    }
  }
  return scenes;
}

function isWordChar(ch: string): boolean {
  return /[\p{L}\p{N}]/u.test(ch);
}

function hasSpeakableChars(s: string): boolean {
  for (const ch of s) {
    if (isWordChar(ch)) return true;
  }
  return false;
}

function normalizeStr(s: string): string {
  let out = '';
  for (const ch of s) {
    if (isWordChar(ch)) out += ch.toLowerCase();
  }
  return out;
}

// Prepositions indicating the following mention is an object/recipient rather than the speaker
const OBJECT_PREFIX_RE =
  /(?:朝|向|对|冲|替|给|跟|与|把|将|被|叫|让|拉住|扶起|推开|拦住|看着|盯着|望向|望着|瞧着|指着|拍着|踹向|踢向|抽得|护着|救下|递给|交给|问|唤|骂|喝退|目送|见|看|望|瞧|听|陪|随|带|领)(?:那|这|身旁|眼前|门外|一旁|两个|两名|两位|几个|几名|一名|一个|那个|这个|他|她|自家|身边)?$/;

interface MentionHit {
  start: number;
  end: number;
  profile: VoiceProfile;
  priority: number;
  isObject: boolean;
}

function findMentions(text: string, cast: LoadedCast): MentionHit[] {
  // Strip any 「...」 so we never attribute a speaker from someone's name mentioned inside a quote
  const cleaned = text.replace(/「[^」]*」/g, (m) => ' '.repeat(m.length));
  const occupied = new Uint8Array(cleaned.length);
  const hits: MentionHit[] = [];

  for (const m of cast.matchers) {
    let from = 0;
    while (from < cleaned.length) {
      const idx = cleaned.indexOf(m.token, from);
      if (idx < 0) break;
      from = idx + m.token.length;

      let overlap = false;
      for (let k = idx; k < idx + m.token.length; k++) {
        if (occupied[k]) {
          overlap = true;
          break;
        }
      }
      if (overlap) continue;
      for (let k = idx; k < idx + m.token.length; k++) occupied[k] = 1;

      const prefix = cleaned.slice(Math.max(0, idx - 8), idx);
      const isObject = OBJECT_PREFIX_RE.test(prefix);
      hits.push({
        start: idx,
        end: idx + m.token.length,
        profile: m.profile,
        priority: m.priority,
        isObject,
      });
    }
  }

  hits.sort((a, b) => a.start - b.start);
  return hits;
}

function pickBestSubject(text: string, cast: LoadedCast, preferFirst = false): VoiceProfile | null {
  const hits = findMentions(text, cast);
  if (hits.length === 0) return null;
  const subjects = hits.filter((h) => !h.isObject);
  const pool = subjects.length > 0 ? subjects : hits;
  return (preferFirst ? pool[0] : pool[pool.length - 1])!.profile;
}

function lastSentenceOf(text: string): string {
  const trimmed = text.trimEnd();
  if (!trimmed) return '';
  const m = trimmed.match(/[^。！？]*$/);
  return m ? m[0]! : trimmed;
}

const SIMPLE_FEMALE_RE =
  /(?:姑娘|少女|女子|妇人|老妇|夫人|小姐|丫鬟|婢女|婆子|尼姑|道姑|师妹|师姐|师娘|母亲|娘亲|妻子|嫂子|大娘|大嫂|婶娘|阿妈|她)/g;
const SIMPLE_MALE_RE =
  /(?:汉子|男子|老头|老者|壮汉|番僧|管事|老爷|书吏|水手|脚夫|小贩|乞丐|大汉|少年|书生|和尚|道士|差役|家奴|护院|他)/g;

function lastRegexIdx(re: RegExp, str: string): number {
  re.lastIndex = 0;
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(str)) !== null) last = m.index + m[0].length;
  return last;
}

interface SpeakerTracker {
  lastSubject: VoiceProfile | null;
  lastMale: VoiceProfile | null;
  lastFemale: VoiceProfile | null;
  recentSpeakers: VoiceProfile[]; // last 2 distinct speakers in current scene
}

function recordSubject(tracker: SpeakerTracker, p: VoiceProfile | null) {
  if (!p) return;
  tracker.lastSubject = p;
  if (p.gender === 'female') tracker.lastFemale = p;
  else tracker.lastMale = p;
}

function recordSpeaker(tracker: SpeakerTracker, p: VoiceProfile) {
  recordSubject(tracker, p);
  const filtered = tracker.recentSpeakers.filter((x) => x.name !== p.name);
  filtered.push(p);
  if (filtered.length > 2) filtered.shift();
  tracker.recentSpeakers = filtered;
}

function resolveCastSpeaker(
  cast: LoadedCast,
  preClause: string,
  fullBeforeInPara: string,
  postClause: string,
  tracker: SpeakerTracker,
): VoiceProfile {
  // 1. Check the immediate sentence right before 「
  const lastSent = lastSentenceOf(preClause);
  if (lastSent.trim()) {
    const subj = pickBestSubject(lastSent, cast, false);
    if (subj) return subj;
  }

  // 2. Check earlier sentences in preClause (between previous 」 and this 「)
  if (preClause.trim() && preClause.trim() !== lastSent.trim()) {
    const subj = pickBestSubject(preClause, cast, false);
    if (subj) return subj;
  }

  // 3. Pronoun check in lastSent (他 / 她) before falling back to broader paragraph
  if (lastSent.includes('她') && !lastSent.includes('他')) {
    return tracker.lastFemale ?? cast.fallbackFemale;
  }
  if (lastSent.includes('他') && !lastSent.includes('她')) {
    if (tracker.lastMale) return tracker.lastMale;
  }

  // 4. Paragraph starts with 「...」 -> check immediate post-quote attribution (e.g. 「…」周衡道。)
  if (!preClause.trim() && postClause.trim()) {
    const firstPostSent = postClause.split(/[。！？]/)[0] || '';
    if (/(?:道|说|笑|喝|骂|问|答|叹|叫|喊|吟|唱|低声|冷笑|笑道|沉声)/.test(firstPostSent)) {
      const postSubj = pickBestSubject(firstPostSent, cast, true);
      if (postSubj) return postSubj;
    }
  }

  // 5. Broader paragraph before quote
  if (fullBeforeInPara.trim() && fullBeforeInPara !== preClause) {
    const subj = pickBestSubject(fullBeforeInPara, cast, false);
    if (subj) return subj;
  }

  // 6. Bare dialogue turn alternation in a 2-speaker scene
  if (!preClause.trim() && tracker.recentSpeakers.length === 2) {
    return tracker.recentSpeakers[0]!; // alternate back to the other speaker
  }

  // 7. Carry forward active paragraph subject from previous paragraph
  if (tracker.lastSubject) return tracker.lastSubject;

  return cast.fallbackMale;
}

interface RawSlice {
  kind: 'narration' | 'dialogue';
  speaker: string;
  text: string;
  voice: string;
  pitch: string;
  rate: string;
}

function splitParagraphDialogue(
  p: Paragraph,
  cfg: SynthConfig,
  cast: LoadedCast,
  tracker: SpeakerTracker,
): RawSlice[] {
  const narratorSlice = (text: string): RawSlice => ({
    kind: 'narration',
    speaker: '旁白',
    text,
    voice: cfg.voice,
    pitch: '+0Hz',
    rate: '+0%',
  });

  if (p.sceneBreakBefore) {
    tracker.lastSubject = null;
    tracker.lastMale = null;
    tracker.lastFemale = null;
    tracker.recentSpeakers = [];
  }

  if (cfg.dialogue === 'off' || p.isHeading || !p.text.includes('「')) {
    if (!p.isHeading && cfg.dialogue === 'cast') {
      const subj = pickBestSubject(p.text, cast, false);
      if (subj) recordSubject(tracker, subj);
    }
    return [narratorSlice(p.text)];
  }

  const slices: RawSlice[] = [];
  const re = /「([^」]*)」/g;
  let cursor = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(p.text)) !== null) {
    const inner = m[1]!;
    const start = m.index;
    const end = start + m[0].length;
    const beforeAll = p.text.slice(0, start);
    const preClause = p.text.slice(cursor, start);
    const postClause = p.text.slice(end, Math.min(p.text.length, end + 36));
    const atStart = beforeAll.trim() === '';
    const afterColon = beforeAll.trimEnd().endsWith('：');
    const hasSentPunct = /[。！？…—]/.test(inner);
    const isDialogue = (afterColon || atStart || hasSentPunct) && hasSpeakableChars(inner);

    if (!isDialogue) continue;

    if (start > cursor) {
      const narr = p.text.slice(cursor, start);
      if (hasSpeakableChars(narr)) {
        slices.push(narratorSlice(narr));
      } else if (slices.length > 0) {
        slices[slices.length - 1]!.text += narr;
      }
    }

    const prefix = cursor === 0 && start > 0 && slices.length === 0 ? p.text.slice(0, start) : '';
    let speaker = '人物对话';
    let voice = cfg.voice;
    let pitch = '+0Hz';
    let rate = '+0%';

    if (cfg.dialogue === 'cast') {
      const prof = resolveCastSpeaker(cast, preClause, beforeAll, postClause, tracker);
      recordSpeaker(tracker, prof);
      speaker = prof.name;
      voice = prof.voice;
      pitch = prof.pitch;
      rate = prof.rate;
    } else {
      // 'auto': simple male/female split
      const tail = beforeAll.slice(-36);
      const fIdx = lastRegexIdx(SIMPLE_FEMALE_RE, tail);
      const mIdx = lastRegexIdx(SIMPLE_MALE_RE, tail);
      if (fIdx >= 0 && fIdx > mIdx) {
        speaker = '女声对话';
        voice = cfg.voice === 'zh-CN-XiaoxiaoNeural' ? 'zh-CN-XiaoyiNeural' : 'zh-CN-XiaoxiaoNeural';
      } else {
        speaker = '男声对话';
        voice = cfg.voice === 'zh-CN-YunxiNeural' ? 'zh-CN-YunjianNeural' : 'zh-CN-YunxiNeural';
      }
    }

    slices.push({
      kind: 'dialogue',
      speaker,
      text: prefix + m[0],
      voice,
      pitch,
      rate,
    });
    cursor = end;
  }

  if (cursor < p.text.length) {
    const tail = p.text.slice(cursor);
    if (hasSpeakableChars(tail) || slices.length === 0) {
      slices.push(narratorSlice(tail));
    } else {
      slices[slices.length - 1]!.text += tail;
    }
    if (cfg.dialogue === 'cast') {
      const tailSubj = pickBestSubject(tail, cast, false);
      if (tailSubj) recordSubject(tracker, tailSubj);
    }
  }

  return slices.length > 0 ? slices : [narratorSlice(p.text)];
}

function splitNarrationSentences(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '「' || ch === '『' || ch === '（') depth++;
    else if ((ch === '」' || ch === '』' || ch === '）') && depth > 0) depth--;

    if (depth === 0 && (ch === '。' || ch === '！' || ch === '？')) {
      let end = i + 1;
      while (end < text.length && /[。！？…」』）]/.test(text[end]!)) {
        end++;
      }
      const chunk = text.slice(start, end);
      if (hasSpeakableChars(chunk)) {
        parts.push(chunk);
        start = end;
        i = end - 1;
      }
    }
  }

  if (start < text.length) {
    const tail = text.slice(start);
    if (hasSpeakableChars(tail) || parts.length === 0) {
      parts.push(tail);
    } else {
      parts[parts.length - 1] += tail;
    }
  }

  return parts;
}

function buildTurnsForParagraphs(paragraphs: Paragraph[], cfg: SynthConfig): SynthTurn[] {
  const breath = BREATH_PRESETS[cfg.breath];
  const cast = getCast();
  const tracker: SpeakerTracker = {
    lastSubject: null,
    lastMale: null,
    lastFemale: null,
    recentSpeakers: [],
  };
  const turns: SynthTurn[] = [];

  for (let pi = 0; pi < paragraphs.length; pi++) {
    const p = paragraphs[pi]!;
    const nextPara = pi + 1 < paragraphs.length ? paragraphs[pi + 1]! : null;
    const rawSlices = splitParagraphDialogue(p, cfg, cast, tracker);

    const expanded: RawSlice[] = [];
    for (const s of rawSlices) {
      if (breath.sentenceMs > 0 && s.kind === 'narration' && !p.isHeading) {
        const sents = splitNarrationSentences(s.text);
        for (const sent of sents) {
          expanded.push({ ...s, text: sent });
        }
      } else {
        expanded.push(s);
      }
    }

    for (let si = 0; si < expanded.length; si++) {
      const slice = expanded[si]!;
      const isLastInPara = si === expanded.length - 1;
      const nextSlice = !isLastInPara ? expanded[si + 1]! : null;

      let pauseAfterMs = 0;
      if (isLastInPara) {
        if (!nextPara) {
          pauseAfterMs = 0;
        } else if (nextPara.sceneBreakBefore) {
          pauseAfterMs = breath.sceneMs;
        } else {
          pauseAfterMs = breath.paraMs;
        }
      } else if (nextSlice && nextSlice.kind !== slice.kind) {
        pauseAfterMs = breath.dialogueMs;
      } else if (breath.sentenceMs > 0) {
        pauseAfterMs = breath.sentenceMs;
      }

      let ttsText = slice.text;
      if (slice.kind === 'dialogue') {
        const stripped = slice.text.replace(/^[^「]*「/, '').replace(/」[^」]*$/, '').trim();
        if (hasSpeakableChars(stripped)) ttsText = stripped;
      }

      turns.push({
        index: turns.length,
        pIdx: p.pIdx,
        lineNo: p.lineNo,
        kind: slice.kind,
        speaker: slice.speaker,
        displayText: slice.text,
        ttsText,
        voice: slice.voice,
        pitch: slice.pitch,
        rate: slice.rate,
        pauseAfterMs,
      });
    }
  }

  return turns;
}

function alignTurnCues(turn: SynthTurn, cues: SrtCue[], offsetMs: number, startSegId: number): Segment[] {
  const text = turn.displayText;
  const base = {
    pIdx: turn.pIdx,
    lineNo: turn.lineNo,
    kind: turn.kind,
    speaker: turn.speaker,
    voice: turn.voice,
    pitch: turn.pitch,
    rate: turn.rate,
  };

  if (!cues.length) {
    return [{ id: startSegId, ...base, text, startMs: offsetMs, endMs: offsetMs }];
  }

  if (cues.length === 1) {
    return [
      {
        id: startSegId,
        ...base,
        text,
        startMs: cues[0]!.startMs + offsetMs,
        endMs: cues[0]!.endMs + offsetMs,
      },
    ];
  }

  const norm: { cIdx: number; ch: string }[] = [];
  let idx = 0;
  for (const ch of text) {
    if (isWordChar(ch)) norm.push({ cIdx: idx, ch: ch.toLowerCase() });
    idx += ch.length;
  }

  interface SplitPoint {
    charOffset: number;
    startMs: number;
    endMs: number;
  }

  const splits: SplitPoint[] = [];
  let cursor = 0;

  for (const cue of cues) {
    const q = normalizeStr(cue.text);
    if (!q || cursor >= norm.length) continue;

    const anchorLen = Math.min(4, q.length);
    const anchor = q.slice(0, anchorLen);
    let startPos = -1;
    const maxLookahead = Math.min(norm.length - anchorLen, cursor + 120);

    for (let pos = cursor; pos <= maxLookahead; pos++) {
      let ok = true;
      for (let k = 0; k < anchorLen; k++) {
        if (norm[pos + k]!.ch !== anchor[k]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        startPos = pos;
        break;
      }
    }
    if (startPos < 0) startPos = cursor;

    let np = startPos;
    let qp = 0;
    let lastMatch = startPos;
    while (qp < q.length && np < norm.length) {
      if (norm[np]!.ch === q[qp]) {
        lastMatch = np;
        np++;
        qp++;
        continue;
      }
      let resynced = false;
      for (let skip = 1; skip <= 4 && !resynced; skip++) {
        if (np + skip < norm.length && norm[np + skip]!.ch === q[qp]) {
          np += skip;
          resynced = true;
        } else if (qp + skip < q.length && norm[np]!.ch === q[qp + skip]) {
          qp += skip;
          resynced = true;
        }
      }
      if (!resynced) {
        np++;
        qp++;
      }
    }

    const charOffset = norm[startPos]!.cIdx;
    const prev = splits[splits.length - 1];
    if (prev && prev.charOffset === charOffset) {
      prev.endMs = Math.max(prev.endMs, cue.endMs);
    } else {
      splits.push({ charOffset, startMs: cue.startMs, endMs: cue.endMs });
    }
    cursor = lastMatch + 1;
  }

  if (splits.length === 0) {
    return [
      {
        id: startSegId,
        ...base,
        text,
        startMs: cues[0]!.startMs + offsetMs,
        endMs: cues[cues.length - 1]!.endMs + offsetMs,
      },
    ];
  }

  const out: Segment[] = [];
  for (let i = 0; i < splits.length; i++) {
    const sp = splits[i]!;
    const startChar = i === 0 ? 0 : sp.charOffset;
    const endChar = i + 1 < splits.length ? splits[i + 1]!.charOffset : text.length;
    const slice = text.slice(startChar, endChar);
    if (!slice) continue;
    out.push({
      id: startSegId + out.length,
      ...base,
      text: slice,
      startMs: sp.startMs + offsetMs,
      endMs: sp.endMs + offsetMs,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// FFprobe, silence clips, L1 turn cache & L2 chapter cache
// ---------------------------------------------------------------------------

async function probeDurationMs(mp3Path: string): Promise<number> {
  const proc = Bun.spawn(
    [
      'ffprobe',
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      mp3Path,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const exit = await proc.exited;
  if (exit !== 0) throw new Error(`ffprobe failed on ${mp3Path}`);
  const sec = Number((await new Response(proc.stdout).text()).trim());
  if (!Number.isFinite(sec) || sec <= 0) {
    throw new Error(`Invalid duration from ffprobe on ${mp3Path}`);
  }
  return Math.round(sec * 1000);
}

const silenceClipCache = new Map<number, Promise<{ mp3Path: string; durationMs: number }>>();

function ensureSilenceClip(ms: number): Promise<{ mp3Path: string; durationMs: number }> {
  const existing = silenceClipCache.get(ms);
  if (existing) return existing;
  const job = (async () => {
    const mp3Path = join(TURN_CACHE_DIR, `_silence_${ms}ms_24k_48k_raw.mp3`);
    if (!existsSync(mp3Path)) {
      const tmp = `${mp3Path}.${Date.now()}.tmp.mp3`;
      const proc = Bun.spawn(
        [
          'ffmpeg',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'anullsrc=r=24000:cl=mono',
          '-t',
          (ms / 1000).toFixed(3),
          '-c:a',
          'libmp3lame',
          '-b:a',
          '48k',
          '-write_xing',
          '0',
          '-id3v2_version',
          '0',
          tmp,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const exit = await proc.exited;
      if (exit !== 0) {
        const stderr = await new Response(proc.stderr).text();
        throw new Error(`ffmpeg silence generation failed: ${stderr}`);
      }
      renameSync(tmp, mp3Path);
    }
    const durationMs = await probeDurationMs(mp3Path);
    return { mp3Path, durationMs };
  })();
  silenceClipCache.set(ms, job);
  return job;
}

function turnCacheKey(voice: string, pitch: string, rate: string, ttsText: string): string {
  // Keep backward compatibility with default +0Hz/+0% turn files already in .tts-cache/turns/
  const payload =
    pitch === '+0Hz' && rate === '+0%'
      ? `${voice}\0${ttsText}`
      : `${voice}\0${pitch}\0${rate}\0${ttsText}`;
  const hash = createHash('sha256').update(payload).digest('hex').slice(0, 16);
  return `${voice}__${hash}`;
}

function getTurnPaths(voice: string, pitch: string, rate: string, ttsText: string) {
  const key = turnCacheKey(voice, pitch, rate, ttsText);
  return {
    key,
    mp3Path: join(TURN_CACHE_DIR, `${key}.mp3`),
    metaPath: join(TURN_CACHE_DIR, `${key}.json`),
  };
}

function getChapterCachePaths(relFile: string, cfg: SynthConfig, turns: SynthTurn[]) {
  const slug = relFile.replace(/\.md$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_');
  const prefix = `${slug}__${cfg.voice}__${cfg.dialogue}__${cfg.breath}`;
  const sig = turns
    .map((t) => `${turnCacheKey(t.voice, t.pitch, t.rate, t.ttsText)}:${t.pauseAfterMs}:${t.speaker}`)
    .join('|');
  const hash = createHash('sha256').update(sig).digest('hex').slice(0, 12);
  const baseName = `${prefix}__${hash}`;
  return {
    prefix,
    baseName,
    audioName: `${baseName}.mp3`,
    mp3Path: join(CHAPTER_CACHE_DIR, `${baseName}.mp3`),
    metaPath: join(CHAPTER_CACHE_DIR, `${baseName}.json`),
  };
}

function cleanupOldChapterCache(prefix: string, keepBaseName: string) {
  try {
    for (const name of readdirSync(CHAPTER_CACHE_DIR)) {
      if (name.startsWith(`${prefix}__`) && !name.startsWith(`${keepBaseName}.`)) {
        unlinkSync(join(CHAPTER_CACHE_DIR, name));
      }
    }
  } catch {
    // non-fatal
  }
}

interface BatchJob {
  key: string;
  voice: string;
  pitch: string;
  rate: string;
  text: string;
  mp3Path: string;
  metaPath: string;
}

async function runBatchTurnSynth(
  jobs: BatchJob[],
  onItemDone: (ok: boolean, error?: string) => void,
): Promise<void> {
  if (jobs.length === 0) return;

  const proc = Bun.spawn(['python3', BATCH_PY_PATH], {
    env: process.env,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });

  proc.stdin.write(JSON.stringify({ concurrency: BATCH_CONCURRENCY, jobs }));
  proc.stdin.end();

  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const errors: string[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const ev = JSON.parse(line) as { key: string; ok: boolean; error?: string };
        if (!ev.ok) errors.push(`${ev.key}: ${ev.error || 'unknown error'}`);
        onItemDone(ev.ok, ev.error);
      } catch {
        // ignore non-json
      }
    }
  }

  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const stderr = (await new Response(proc.stderr).text()).trim();
    throw new HttpError(502, `tts-batch.py exited ${exitCode}: ${stderr}`);
  }
  if (errors.length > 0) {
    throw new HttpError(502, `edge-tts failed on ${errors.length} turn(s): ${errors[0]}`);
  }
}

interface SynthResult {
  audioUrl: string;
  segments: Segment[];
  durationMs: number;
  cached: boolean;
  totalTurns: number;
  cachedTurns: number;
}

const inflightChapters = new Map<string, Promise<SynthResult>>();
const synthProgressMap = new Map<string, SynthProgress>();

function progressKey(relFile: string, cfg: SynthConfig): string {
  return `${relFile}::${cfg.voice}::${cfg.dialogue}::${cfg.breath}`;
}

async function synthesizeChapter(relFile: string, cfg: SynthConfig): Promise<SynthResult> {
  const abs = resolveDraftPath(relFile);
  const raw = readFileSync(abs, 'utf8');
  const paragraphs = parseMarkdownParagraphs(raw);
  const turns = buildTurnsForParagraphs(paragraphs, cfg);
  const paths = getChapterCachePaths(relFile, cfg, turns);

  if (existsSync(paths.mp3Path) && existsSync(paths.metaPath)) {
    const meta = JSON.parse(readFileSync(paths.metaPath, 'utf8')) as {
      segments: Segment[];
      durationMs: number;
    };
    return {
      audioUrl: `/api/audio/${encodeURIComponent(paths.audioName)}`,
      segments: meta.segments,
      durationMs: meta.durationMs,
      cached: true,
      totalTurns: turns.length,
      cachedTurns: turns.length,
    };
  }

  const inflight = inflightChapters.get(paths.baseName);
  if (inflight) return inflight;

  const missingByKey = new Map<string, BatchJob>();
  let cachedCount = 0;

  for (const t of turns) {
    const tp = getTurnPaths(t.voice, t.pitch, t.rate, t.ttsText);
    if (existsSync(tp.mp3Path) && existsSync(tp.metaPath)) {
      cachedCount++;
    } else if (!missingByKey.has(tp.key)) {
      missingByKey.set(tp.key, {
        key: tp.key,
        voice: t.voice,
        pitch: t.pitch,
        rate: t.rate,
        text: t.ttsText,
        mp3Path: tp.mp3Path,
        metaPath: tp.metaPath,
      });
    }
  }

  const missingJobs = [...missingByKey.values()];
  const pKey = progressKey(relFile, cfg);
  const progress: SynthProgress = {
    status: 'running',
    doneTurns: cachedCount,
    totalTurns: cachedCount + missingJobs.length,
    cachedTurns: cachedCount,
    startedAt: Date.now(),
  };
  synthProgressMap.set(pKey, progress);

  const job = (async (): Promise<SynthResult> => {
    try {
      await runBatchTurnSynth(missingJobs, () => {
        progress.doneTurns++;
      });

      const pauseValues = [...new Set(turns.map((t) => t.pauseAfterMs).filter((ms) => ms > 0))];
      const silenceClips = new Map<number, { mp3Path: string; durationMs: number }>();
      await Promise.all(
        pauseValues.map(async (ms) => {
          silenceClips.set(ms, await ensureSilenceClip(ms));
        }),
      );

      const concatFiles: string[] = [];
      const allSegments: Segment[] = [];
      let offsetMs = 0;

      for (const t of turns) {
        const tp = getTurnPaths(t.voice, t.pitch, t.rate, t.ttsText);
        const meta = JSON.parse(readFileSync(tp.metaPath, 'utf8')) as {
          durationMs: number;
          cues: SrtCue[];
        };
        concatFiles.push(tp.mp3Path);

        const segs = alignTurnCues(t, meta.cues, offsetMs, allSegments.length);
        allSegments.push(...segs);
        offsetMs += meta.durationMs;

        if (t.pauseAfterMs > 0) {
          const sil = silenceClips.get(t.pauseAfterMs)!;
          concatFiles.push(sil.mp3Path);
          offsetMs += sil.durationMs;
        }
      }

      const tmpId = `${paths.baseName}.${Date.now()}.tmp`;
      const listFile = join(CHAPTER_CACHE_DIR, `${tmpId}.txt`);
      const tmpMp3 = join(CHAPTER_CACHE_DIR, `${tmpId}.mp3`);
      const listContent = concatFiles
        .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
        .join('\n');
      writeFileSync(listFile, listContent + '\n', 'utf8');

      try {
        const proc = Bun.spawn(
          ['ffmpeg', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', tmpMp3],
          { stdout: 'pipe', stderr: 'pipe' },
        );
        const exit = await proc.exited;
        if (exit !== 0) {
          const stderr = await new Response(proc.stderr).text();
          throw new HttpError(500, `ffmpeg concat failed: ${stderr.trim()}`);
        }
        const totalDurationMs = await probeDurationMs(tmpMp3);
        renameSync(tmpMp3, paths.mp3Path);
        writeFileSync(
          paths.metaPath,
          JSON.stringify({ segments: allSegments, durationMs: totalDurationMs }),
          'utf8',
        );
        cleanupOldChapterCache(paths.prefix, paths.baseName);

        progress.status = 'done';
        return {
          audioUrl: `/api/audio/${encodeURIComponent(paths.audioName)}`,
          segments: allSegments,
          durationMs: totalDurationMs,
          cached: false,
          totalTurns: turns.length,
          cachedTurns: cachedCount,
        };
      } finally {
        for (const f of [listFile, tmpMp3]) {
          try {
            if (existsSync(f)) unlinkSync(f);
          } catch {
            // ignore
          }
        }
      }
    } catch (err) {
      progress.status = 'error';
      progress.error = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      inflightChapters.delete(paths.baseName);
      setTimeout(() => {
        if (synthProgressMap.get(pKey) === progress) {
          synthProgressMap.delete(pKey);
        }
      }, 15_000);
    }
  })();

  inflightChapters.set(paths.baseName, job);
  return job;
}

// ---------------------------------------------------------------------------
// Whole-chapter listing (with mtime memoization) & background precache queue
// ---------------------------------------------------------------------------

interface ParsedDraftMemo {
  mtimeMs: number;
  size: number;
  title: string;
  chars: number;
  paragraphs: Paragraph[];
  scenes: SceneAnchor[];
}

const parsedDraftMemo = new Map<string, ParsedDraftMemo>();

function getParsedDraftMemo(abs: string, name: string): ParsedDraftMemo {
  const st = statSync(abs);
  const prev = parsedDraftMemo.get(abs);
  if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
    return prev;
  }
  const raw = readFileSync(abs, 'utf8');
  const title = raw.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? name.replace(/\.md$/, '');
  const paragraphs = parseMarkdownParagraphs(raw);
  const scenes = extractSceneAnchors(paragraphs);
  const memo: ParsedDraftMemo = {
    mtimeMs: st.mtimeMs,
    size: st.size,
    title,
    chars: raw.replace(/\s+/g, '').length,
    paragraphs,
    scenes,
  };
  parsedDraftMemo.set(abs, memo);
  return memo;
}

function listDrafts(cfg: SynthConfig): { drafts: DraftEntry[]; notesCounts: Record<string, number> } {
  const drafts: DraftEntry[] = [];
  const seenAbs = new Set<string>();
  const vols = existsSync(DRAFTS_DIR)
    ? readdirSync(DRAFTS_DIR)
        .filter((d) => statSync(join(DRAFTS_DIR, d)).isDirectory())
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    : [];

  for (const vol of vols) {
    const volDir = join(DRAFTS_DIR, vol);
    const files = readdirSync(volDir)
      .filter((f) => WHOLE_CHAPTER_RE.test(f))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    for (const name of files) {
      const abs = join(volDir, name);
      seenAbs.add(abs);
      const rel = `${vol}/${name}`;
      const chapter = name.replace(/\.md$/i, '').toLowerCase();
      const memo = getParsedDraftMemo(abs, name);
      const turns = buildTurnsForParagraphs(memo.paragraphs, cfg);

      const chapterPaths = getChapterCachePaths(rel, cfg, turns);
      const chapterCached = existsSync(chapterPaths.mp3Path) && existsSync(chapterPaths.metaPath);
      let cachedTurns = 0;
      if (chapterCached) {
        cachedTurns = turns.length;
      } else {
        for (const t of turns) {
          const tp = getTurnPaths(t.voice, t.pitch, t.rate, t.ttsText);
          if (existsSync(tp.mp3Path) && existsSync(tp.metaPath)) cachedTurns++;
        }
      }

      drafts.push({
        file: rel,
        vol,
        chapter,
        name,
        title: memo.title,
        chars: memo.chars,
        mtimeMs: memo.mtimeMs,
        cached: chapterCached,
        cachedTurns,
        totalTurns: turns.length,
        scenes: memo.scenes,
      });
    }
  }

  for (const k of parsedDraftMemo.keys()) {
    if (!seenAbs.has(k)) parsedDraftMemo.delete(k);
  }

  const notesCounts: Record<string, number> = {};
  if (existsSync(REPORTS_DIR)) {
    for (const f of readdirSync(REPORTS_DIR)) {
      const m = f.match(/^(ch\d+)-review-notes\.md$/i);
      if (!m) continue;
      const content = readFileSync(join(REPORTS_DIR, f), 'utf8');
      const count = (content.match(/^- \[ \] /gm) ?? []).length;
      notesCounts[m[1]!.toLowerCase()] = count;
    }
  }

  return { drafts, notesCounts };
}

interface PrecacheState {
  running: boolean;
  cfg: SynthConfig;
  queue: string[];
  current: string | null;
  done: number;
  total: number;
}

const precacheState: PrecacheState = {
  running: false,
  cfg: { voice: VOICES[0].id, dialogue: 'cast', breath: 'normal' },
  queue: [],
  current: null,
  done: 0,
  total: 0,
};

function startPrecache(files: string[], cfg: SynthConfig) {
  if (precacheState.running) return precacheState;
  precacheState.running = true;
  precacheState.cfg = cfg;
  precacheState.queue = [...files];
  precacheState.current = null;
  precacheState.done = 0;
  precacheState.total = files.length;

  (async () => {
    try {
      while (precacheState.queue.length > 0) {
        const file = precacheState.queue.shift()!;
        precacheState.current = file;
        try {
          await synthesizeChapter(file, cfg);
        } catch (err) {
          console.error(`[precache] failed ${file}:`, err);
        }
        precacheState.done++;
      }
    } finally {
      precacheState.running = false;
      precacheState.current = null;
    }
  })();

  return precacheState;
}

// ---------------------------------------------------------------------------
// Review notes read / write (compatible with reports/chNN-review-notes.md & review-doc.sh)
// ---------------------------------------------------------------------------

function parseNotesFile(absPath: string): NoteItem[] {
  if (!existsSync(absPath)) return [];
  const lines = readFileSync(absPath, 'utf8').split(/\r?\n/);
  const items: NoteItem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const m = raw.match(/^- \[([ xX])\] (\d{1,2}:\d{2}) (.*)$/);
    if (!m) continue;
    const done = m[1]!.toLowerCase() === 'x';
    const time = m[2]!;
    let rest = m[3]!.trim();

    let location: string | null = null;
    let sectionFile: string | null = null;
    let lineNo: number | null = null;
    const locMatch = rest.match(/^([a-zA-Z0-9._-]+\.md(?::(\d+))?)\s+(.*)$/);
    if (locMatch) {
      location = locMatch[1]!;
      sectionFile = location.split(':')[0] ?? null;
      lineNo = locMatch[2] ? Number(locMatch[2]) : null;
      rest = locMatch[3]!.trim();
    }

    let quote = '';
    let comment = rest;
    const bodyMatch = rest.match(/^「([\s\S]*?)」\s*(?:→|->)\s*([\s\S]*)$/);
    if (bodyMatch) {
      quote = bodyMatch[1]!;
      comment = bodyMatch[2]!;
    }

    items.push({
      lineIndex: i,
      raw,
      done,
      time,
      location,
      sectionFile,
      lineNo,
      quote,
      comment,
    });
  }

  return items;
}

function ensureNotesFileHeader(absPath: string, relFile: string) {
  if (existsSync(absPath)) return;
  const ch = getChapterKey(relFile);
  const vol = relFile.split('/')[0] || 'vol1';
  const header = [
    `# ${ch} 修改意见（每行一条，填完告诉我「看完了」）`,
    '',
    '> 位置写「文件:行号」或直接引原句都行；改法写清楚「→ 改成什么」。',
    `> 行号以当前 \`drafts/${vol}/${ch}.md\` 为准。`,
    '',
    '（下面写你的）',
    '',
  ].join('\n');
  writeFileSync(absPath, header, 'utf8');
}

function formatNowHHMM(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function sanitizeInline(s: string): string {
  return s.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
}

function appendNote(relFile: string, lineNo: number | null, quote: string, comment: string): NoteItem[] {
  const abs = getNotesFilePath(relFile);
  ensureNotesFileHeader(abs, relFile);

  const fileName = basename(relFile);
  const loc = lineNo && lineNo > 0 ? `${fileName}:${lineNo}` : fileName;
  const cleanQuote = sanitizeInline(quote);
  const cleanComment = sanitizeInline(comment);
  if (!cleanComment) throw new HttpError(400, 'Comment cannot be empty');

  const bullet = cleanQuote
    ? `- [ ] ${formatNowHHMM()} ${loc} 「${cleanQuote}」 → ${cleanComment}`
    : `- [ ] ${formatNowHHMM()} ${loc} → ${cleanComment}`;

  const existing = readFileSync(abs, 'utf8');
  const sep = existing.endsWith('\n') || existing.length === 0 ? '' : '\n';
  writeFileSync(abs, `${existing}${sep}${bullet}\n`, 'utf8');
  return parseNotesFile(abs);
}

function updateNote(
  relFile: string,
  rawMatch: string,
  updates: { done?: boolean; comment?: string },
): NoteItem[] {
  const abs = getNotesFilePath(relFile);
  if (!existsSync(abs)) throw new HttpError(404, 'Notes file not found');
  const lines = readFileSync(abs, 'utf8').split(/\r?\n/);
  const idx = lines.findIndex((l) => l === rawMatch);
  if (idx < 0) throw new HttpError(409, 'Note line changed or not found');

  let line = lines[idx]!;
  if (typeof updates.done === 'boolean') {
    line = line.replace(/^- \[[ xX]\] /, updates.done ? '- [x] ' : '- [ ] ');
  }
  if (typeof updates.comment === 'string') {
    const clean = sanitizeInline(updates.comment);
    if (!clean) throw new HttpError(400, 'Comment cannot be empty');
    if (line.includes(' → ')) {
      const arrowIdx = line.lastIndexOf(' → ');
      line = `${line.slice(0, arrowIdx)} → ${clean}`;
    } else {
      line = `${line} → ${clean}`;
    }
  }

  lines[idx] = line;
  writeFileSync(abs, lines.join('\n'), 'utf8');
  return parseNotesFile(abs);
}

function deleteNote(relFile: string, rawMatch: string): NoteItem[] {
  const abs = getNotesFilePath(relFile);
  if (!existsSync(abs)) throw new HttpError(404, 'Notes file not found');
  const lines = readFileSync(abs, 'utf8').split(/\r?\n/);
  const idx = lines.findIndex((l) => l === rawMatch);
  if (idx < 0) throw new HttpError(409, 'Note line changed or not found');
  lines.splice(idx, 1);
  writeFileSync(abs, lines.join('\n'), 'utf8');
  return parseNotesFile(abs);
}

// ---------------------------------------------------------------------------
// HTTP Range audio streaming
// ---------------------------------------------------------------------------

function serveAudio(audioName: string, req: Request): Response {
  const safeName = basename(audioName);
  if (!safeName.endsWith('.mp3') || safeName !== audioName) {
    throw new HttpError(400, 'Invalid audio file');
  }
  const abs = resolve(CHAPTER_CACHE_DIR, safeName);
  if (!abs.startsWith(CHAPTER_CACHE_DIR + '/') || !existsSync(abs)) {
    throw new HttpError(404, 'Audio not found');
  }

  const size = statSync(abs).size;
  const file = Bun.file(abs);
  const rangeHeader = req.headers.get('range');

  if (rangeHeader) {
    const m = rangeHeader.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start >= size || start > end) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${size}` },
        });
      }
      return new Response(file.slice(start, end + 1), {
        status: 206,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Cache-Control': 'public, max-age=86400',
        },
      });
    }
  }

  return new Response(file, {
    status: 200,
    headers: {
      'Content-Type': 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(size),
      'Cache-Control': 'public, max-age=86400',
    },
  });
}

// ---------------------------------------------------------------------------
// CLI args & precache CLI mode
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]) {
  let host = process.env.HOST || '127.0.0.1';
  let port = Number(process.env.PORT || 4173);
  let precacheTarget: string | null = null;
  let voice: string = VOICES[0].id;
  let dialogue: string = 'cast';
  let breath: string = 'normal';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--host' && argv[i + 1]) host = argv[++i]!;
    else if (arg === '--port' && argv[i + 1]) port = Number(argv[++i]!);
    else if (arg === '--precache' && argv[i + 1]) precacheTarget = argv[++i]!;
    else if (arg === '--voice' && argv[i + 1]) voice = argv[++i]!;
    else if (arg === '--dialogue' && argv[i + 1]) dialogue = argv[++i]!;
    else if (arg === '--breath' && argv[i + 1]) breath = argv[++i]!;
  }
  return { host, port, precacheTarget, cfg: parseConfig({ voice, dialogue, breath }) };
}

const args = parseArgs(process.argv.slice(2));

if (args.precacheTarget) {
  const { drafts } = listDrafts(args.cfg);
  const t = args.precacheTarget.toLowerCase();
  const targets = drafts.filter(
    (d) => t === 'all' || d.vol.toLowerCase() === t || d.chapter === t || d.file.toLowerCase() === t,
  );
  if (targets.length === 0) {
    console.error(`No chapters matched --precache ${args.precacheTarget}`);
    process.exit(1);
  }
  console.log(
    `Pre-caching ${targets.length} chapter(s) [voice=${args.cfg.voice}, dialogue=${args.cfg.dialogue}, breath=${args.cfg.breath}]...`,
  );
  for (const d of targets) {
    const t0 = Date.now();
    const res = await synthesizeChapter(d.file, args.cfg);
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(
      `  ${d.file}: ${res.cached ? 'HIT' : 'BUILT'} (${res.cachedTurns}/${res.totalTurns} turns cached, ${(res.durationMs / 1000).toFixed(0)}s audio, ${sec}s)`,
    );
  }
  process.exit(0);
}

// ---------------------------------------------------------------------------
// HTTP Server
// ---------------------------------------------------------------------------

const server = Bun.serve({
  hostname: args.host,
  port: args.port,
  idleTimeout: 255,
  async fetch(req) {
    try {
      const url = new URL(req.url);
      const { pathname } = url;

      if (pathname === '/' && req.method === 'GET') {
        return new Response(Bun.file(HTML_PATH), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }

      if (pathname === '/api/cast' && req.method === 'GET') {
        const cast = getCast();
        return json({
          file: relative(REPO_ROOT, CAST_JSON_PATH),
          ...cast.raw,
        });
      }

      if (pathname === '/api/files' && req.method === 'GET') {
        const cfg = parseConfig({
          voice: url.searchParams.get('voice'),
          dialogue: url.searchParams.get('dialogue'),
          breath: url.searchParams.get('breath'),
        });
        const { drafts, notesCounts } = listDrafts(cfg);
        return json({
          voices: VOICES,
          dialogueModes: DIALOGUE_MODES,
          breathModes: Object.values(BREATH_PRESETS),
          drafts,
          notesCounts,
          precache: precacheState,
        });
      }

      if (pathname === '/api/doc' && req.method === 'GET') {
        const relFile = url.searchParams.get('file');
        if (!relFile) throw new HttpError(400, 'Missing file parameter');
        const cfg = parseConfig({
          voice: url.searchParams.get('voice'),
          dialogue: url.searchParams.get('dialogue'),
          breath: url.searchParams.get('breath'),
        });
        const abs = resolveDraftPath(relFile);
        const memo = getParsedDraftMemo(abs, basename(relFile));
        const turns = buildTurnsForParagraphs(memo.paragraphs, cfg);
        const paths = getChapterCachePaths(relFile, cfg, turns);

        let audioUrl: string | null = null;
        let segments: Segment[] | null = null;
        let durationMs = 0;

        if (existsSync(paths.mp3Path) && existsSync(paths.metaPath)) {
          const meta = JSON.parse(readFileSync(paths.metaPath, 'utf8')) as {
            segments: Segment[];
            durationMs: number;
          };
          audioUrl = `/api/audio/${encodeURIComponent(paths.audioName)}`;
          segments = meta.segments;
          durationMs = meta.durationMs;
        }

        const speakerSummary: Record<string, { count: number; voice: string; pitch: string; rate: string }> = {};
        for (const t of turns) {
          if (t.kind !== 'dialogue') continue;
          const prev = speakerSummary[t.speaker];
          if (prev) prev.count++;
          else speakerSummary[t.speaker] = { count: 1, voice: t.voice, pitch: t.pitch, rate: t.rate };
        }

        const notesPath = getNotesFilePath(relFile);
        const notes = parseNotesFile(notesPath);

        return json({
          file: relFile,
          chapter: getChapterKey(relFile),
          notesFile: relative(REPO_ROOT, notesPath),
          paragraphs: memo.paragraphs,
          totalTurns: turns.length,
          dialogueTurns: turns.filter((t) => t.kind === 'dialogue').length,
          speakerSummary,
          audioUrl,
          segments,
          durationMs,
          notes,
        });
      }

      if (pathname === '/api/synth-status' && req.method === 'GET') {
        const relFile = url.searchParams.get('file') || '';
        const cfg = parseConfig({
          voice: url.searchParams.get('voice'),
          dialogue: url.searchParams.get('dialogue'),
          breath: url.searchParams.get('breath'),
        });
        const progress = synthProgressMap.get(progressKey(relFile, cfg)) ?? null;
        return json({ progress, precache: precacheState });
      }

      if (pathname === '/api/synthesize' && req.method === 'POST') {
        const body = (await req.json()) as {
          file?: string;
          voice?: string;
          dialogue?: string;
          breath?: string;
        };
        if (!body.file) throw new HttpError(400, 'Missing file');
        const cfg = parseConfig(body);
        const result = await synthesizeChapter(body.file, cfg);
        return json(result);
      }

      if (pathname === '/api/precache' && req.method === 'POST') {
        const body = (await req.json()) as {
          target?: string;
          voice?: string;
          dialogue?: string;
          breath?: string;
        };
        const cfg = parseConfig(body);
        const { drafts } = listDrafts(cfg);
        const target = (body.target || 'all').toLowerCase();
        const files = drafts
          .filter((d) => !d.cached && (target === 'all' || d.vol.toLowerCase() === target))
          .map((d) => d.file);
        if (files.length === 0) {
          return json({ started: false, message: '所选章节已全部缓存', precache: precacheState });
        }
        const st = startPrecache(files, cfg);
        return json({ started: true, count: files.length, precache: st });
      }

      if (pathname.startsWith('/api/audio/') && req.method === 'GET') {
        const audioName = decodeURIComponent(pathname.slice('/api/audio/'.length));
        return serveAudio(audioName, req);
      }

      if (pathname === '/api/notes') {
        if (req.method === 'GET') {
          const relFile = url.searchParams.get('file');
          if (!relFile) throw new HttpError(400, 'Missing file');
          resolveDraftPath(relFile);
          const notesPath = getNotesFilePath(relFile);
          return json({
            chapter: getChapterKey(relFile),
            notesFile: relative(REPO_ROOT, notesPath),
            notes: parseNotesFile(notesPath),
          });
        }

        if (req.method === 'POST') {
          const body = (await req.json()) as {
            file?: string;
            lineNo?: number | null;
            quote?: string;
            comment?: string;
          };
          if (!body.file) throw new HttpError(400, 'Missing file');
          resolveDraftPath(body.file);
          const notes = appendNote(
            body.file,
            body.lineNo ?? null,
            body.quote ?? '',
            body.comment ?? '',
          );
          return json({ notes }, 201);
        }

        if (req.method === 'PATCH') {
          const body = (await req.json()) as {
            file?: string;
            raw?: string;
            done?: boolean;
            comment?: string;
          };
          if (!body.file || !body.raw) throw new HttpError(400, 'Missing file or raw');
          resolveDraftPath(body.file);
          const notes = updateNote(body.file, body.raw, {
            done: body.done,
            comment: body.comment,
          });
          return json({ notes });
        }

        if (req.method === 'DELETE') {
          const body = (await req.json()) as { file?: string; raw?: string };
          if (!body.file || !body.raw) throw new HttpError(400, 'Missing file or raw');
          resolveDraftPath(body.file);
          const notes = deleteNote(body.file, body.raw);
          return json({ notes });
        }
      }

      return json({ error: 'Not found' }, 404);
    } catch (err) {
      if (err instanceof HttpError) {
        return json({ error: err.message }, err.status);
      }
      console.error('[tts-review]', err);
      return json({ error: err instanceof Error ? err.message : 'Internal server error' }, 500);
    }
  },
});

console.log(`TTS Review server listening at http://${server.hostname}:${server.port}`);
console.log(`Drafts:  ${DRAFTS_DIR} (whole chapters chNN.md)`);
console.log(`Cast:    ${CAST_JSON_PATH}`);
console.log(`Reports: ${REPORTS_DIR}`);
console.log(`Cache:   ${CACHE_DIR}`);
