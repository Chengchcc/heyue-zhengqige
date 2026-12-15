#!/usr/bin/env bun
/**
 * 《河岳正气歌》五轴情景与角色量化审计脚本（确定性硬门禁）
 *
 * 检查五大确定性维度：
 * 1. 信息溯源与四级秘密锁（S0-S3 / 人物姓名解锁 / 旁白防提前泄名）
 * 2. 角色见识上限、口径禁忌与武阶感官排序
 * 3. 光照/时段物理矩阵（L0-L3）
 * 4. 镜头朝向、遮挡透视、单镜头防读心、防齐声与外语意译锁
 * 5. 地理禁忌（太湖淡水禁海礁）与随身器物状态机（缠布铁剑禁乌木鞘）
 *
 * 用法：
 *   bun scripts/audit-epistemic.ts                   # 扫描全库 drafts/vol{1..5}/ch*-s*.md
 *   bun scripts/audit-epistemic.ts drafts/vol1/ch06-s01.md ...
 *   bun scripts/audit-epistemic.ts --self-test       # 运行 12 项历史真实缺陷回归变异测试
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

// 说话人归属用的对象短语剥离表与人物闸门共用一份（两套闸门对同一句台词的说话人判定必须一致）
import { stripObjectPhrases, selfNamedSpeaker, speakerAddressedAtStart } from './audit-character-ooc.ts';

export interface ForbiddenDialogueRule {
  regex: string;
  reason: string;
  until?: string;
}

export interface CharacterSpec {
  aliases: string[];
  martialTier: number;
  age: number;
  originTier: string;
  forbiddenDialogue: ForbiddenDialogueRule[];
  gender?: 'female' | 'male';
}

export interface SecretSpec {
  id: string;
  label: string;
  tier: 'S1' | 'S2' | 'S3';
  pattern: string;
  allowInNarration: boolean;
  initialKnownBy: string[];
  unlocks: Record<string, string>;
}

export interface GeographyTaboo {
  id: string;
  triggerRegex: string;
  forbiddenRegex: string;
  reason: string;
}

export interface PropConstraint {
  id: string;
  owner: string;
  from: string;
  to: string;
  forbiddenRegex: string;
  reason: string;
}

export interface CanonState {
  version: string;
  povRanges: Array<{ from: string; to: string; pov: string }>;
  characters: Record<string, CharacterSpec>;
  archetypes?: Record<string, CharacterSpec>;
  secrets: SecretSpec[];
  geographyTaboos: GeographyTaboo[];
  propConstraints: PropConstraint[];
}

export interface EpistemicIssue {
  code:
    | 'SECRET_LEAK'
    | 'NARRATOR_OMNISCIENCE'
    | 'VOICE_CEILING'
    | 'SENSORY_TIER'
    | 'LIGHTING_CONFLICT'
    | 'CAMERA_BACK_FACE'
    | 'OCCLUSION_XRAY'
    | 'POV_DUAL_UNISON'
    | 'POV_MINDREAD'
    | 'LANG_TRANSLATE_LEAK'
    | 'GEO_TABOO'
    | 'PROP_DRIFT'
    | 'WEAPON_ROLLCALL';
  line: number;
  match: string;
  detail: string;
}

interface Coord {
  vol: number;
  ch: number;
  sec: number;
  line: number;
}

function parseCoord(spec: string, fallbackLine = 1, fallbackSec = 1): Coord {
  const m = spec.match(/vol(\d+)\/ch(\d+)-s(\d+)(?::(\d+))?/);
  if (m) {
    return {
      vol: Number(m[1]),
      ch: Number(m[2]),
      sec: Number(m[3]),
      line: m[4] ? Number(m[4]) : fallbackLine,
    };
  }
  const chM = spec.match(/vol(\d+)\/ch(\d+)(?:\.md)?(?::(\d+))?/);
  if (chM) {
    return {
      vol: Number(chM[1]),
      ch: Number(chM[2]),
      sec: fallbackSec,
      line: chM[3] ? Number(chM[3]) : fallbackLine,
    };
  }
  return { vol: 99, ch: 99, sec: 99, line: fallbackLine };
}

function compareCoord(a: Coord, b: Coord): number {
  if (a.vol !== b.vol) return a.vol - b.vol;
  if (a.ch !== b.ch) return a.ch - b.ch;
  if (a.sec !== b.sec) return a.sec - b.sec;
  return a.line - b.line;
}

export function loadCanonState(rootDir: string): CanonState {
  const p = join(rootDir, 'wiki', 'state', 'canon-state.json');
  return JSON.parse(readFileSync(p, 'utf8')) as CanonState;
}

function getPovForCoord(coord: Coord, state: CanonState): string {
  for (const r of state.povRanges) {
    const from = parseCoord(r.from, 1);
    const to = parseCoord(r.to, 999999);
    if (compareCoord(coord, from) >= 0 && compareCoord(coord, to) <= 0) {
      return r.pov;
    }
  }
  return '周衡';
}

interface AliasEntry {
  alias: string;
  charId: string;
}

function buildAliasTable(state: CanonState): AliasEntry[] {
  const list: AliasEntry[] = [];
  for (const [charId, spec] of Object.entries(state.characters)) {
    for (const alias of spec.aliases) {
      list.push({ alias, charId });
    }
  }
  return list.sort((a, b) => b.alias.length - a.alias.length);
}

function buildArchetypeAliasTable(state: CanonState): AliasEntry[] {
  const list: AliasEntry[] = [];
  for (const [archId, spec] of Object.entries(state.archetypes ?? {})) {
    for (const alias of spec.aliases) {
      list.push({ alias, charId: archId });
    }
  }
  return list.sort((a, b) => b.alias.length - a.alias.length);
}

function matchFirstAlias(text: string, list: AliasEntry[]): { charId: string; pos: number } | null {
  let bestChar: string | null = null;
  let bestPos = 9999;
  for (const { alias, charId } of list) {
    const idx = text.indexOf(alias);
    if (idx !== -1 && idx < bestPos) {
      bestPos = idx;
      bestChar = charId;
    }
  }
  return bestChar ? { charId: bestChar, pos: bestPos } : null;
}

function matchLastAlias(text: string, list: AliasEntry[]): { charId: string; pos: number } | null {
  let bestChar: string | null = null;
  let bestPos = -1;
  for (const { alias, charId } of list) {
    const idx = text.lastIndexOf(alias);
    if (idx !== -1 && idx > bestPos) {
      bestPos = idx;
      bestChar = charId;
    }
  }
  return bestChar ? { charId: bestChar, pos: bestPos } : null;
}

/**
 * Resolve speaker from surrounding narration clause around a spoken dialogue quote.
 * Strips preposition-addressee clauses (冲X / 朝X / 对X / 望向X ...) so `周衡冲祝烈道` resolves to 周衡.
 * Falls back to 6 social archetypes for unnamed extras/minor NPCs before inheriting prevSpeaker.
 */
function resolveSpeakerFromClause(
  clause: string,
  aliases: AliasEntry[],
  archAliases: AliasEntry[],
  fallbackSpeaker: string | null,
  femaleAliases: AliasEntry[] = [],
): string | null {
  if (!clause.trim()) return fallbackSpeaker;
  // 前文若有别的台词，只搜引号之外的叙述与标签：引号里对听话人的称呼（如「周小哥果然是读书人」）不是说话人
  clause = clause.replace(/「[^「」]*」/g, '」');

  // Focus on the last sentence of the lead-in clause before the quote
  const parts = clause.split(/[。！？]/).filter((s) => s.trim().length > 0);
  let target = parts[parts.length - 1] ?? clause;

  // Strip addressee & object phrases (shared table with audit-character-ooc.ts)
  target = stripObjectPhrases(target);

  const namedHit = matchLastAlias(target, aliases);
  const archHit = matchLastAlias(target, archAliases);
  const crowdMatch = target.match(/(?:人群|众人)/);
  const crowdPos = crowdMatch?.index ?? -1;
  // 话前句里现冒出一个不带名字的人物开口（「忽然跳起一条精瘦汉子，拍着大腿大笑」）：说话人未具名，不沿用上一个说话人
  const newNpc = target.match(/(?:跳起|闪出|钻出|冲出|探出|走出|走进|进来|闯进|站起|站出|赶来|迎上|上前|出现)一[条个位名][^，。：！？]{0,8}?(?:汉子|老者|老人|老汉|大汉|少年|妇人|女子|姑娘|僧人|道人|伙计|后生|村夫|船家|军汉)/);
  const newNpcPos = newNpc?.index ?? -1;
  if (crowdPos > (namedHit?.pos ?? -1) && crowdPos > (archHit?.pos ?? -1)) return null;
  if (newNpcPos > (namedHit?.pos ?? -1) && newNpcPos > (archHit?.pos ?? -1)) return null;
  if (namedHit && (!archHit || namedHit.pos >= archHit.pos)) return namedHit.charId;
  if (archHit) return archHit.charId;


  // Check whole paragraph before quote if last sentence used pronoun (他/她/老人/老者/汉子)
  if (/(?:他|她|老人|那老者|这人|对方|老汉)/.test(target)) {
    const fullClean = stripObjectPhrases(clause);
    // 「她」回指话前文里最近的女角（性别取自 canon-state 的 gender 字段）
    if (/她/.test(target) && femaleAliases.length) {
      const femaleHit = matchLastAlias(fullClean, femaleAliases);
      if (femaleHit) return femaleHit.charId;
    }
    // 代词主语回指：取首个主语句的主语；紧跟在「」」之后的句子是上一句台词的标签，不作主语句
    let si = 0;
    while (si < parts.length && (parts[si] ?? '').trimStart().startsWith('」')) si++;
    const firstSent = stripObjectPhrases(parts[si] ?? clause);
    const firstNamed = matchFirstAlias(firstSent, aliases);
    const firstArch = matchFirstAlias(firstSent, archAliases);
    if (firstNamed && (!firstArch || firstNamed.pos <= firstArch.pos)) return firstNamed.charId;
    if (firstArch) return firstArch.charId;
    const fbNamed = matchLastAlias(fullClean, aliases);
    const fbArch = matchLastAlias(fullClean, archAliases);
    if (fbNamed && (!fbArch || fbNamed.pos >= fbArch.pos)) return fbNamed.charId;
    if (fbArch) return fbArch.charId;
  }

  return fallbackSpeaker;
}

interface ParsedSegment {
  kind: 'narration' | 'dialogue';
  text: string;
  speaker: string | null;
}

function parseLineSegments(
  line: string,
  aliases: AliasEntry[],
  archAliases: AliasEntry[],
  prevLineSpeaker: string | null,
  femaleAliases: AliasEntry[],
  povSpeaker: string | null,
  selfNameAliases: AliasEntry[],
): { segments: ParsedSegment[]; lastSpeaker: string | null } {
  const segments: ParsedSegment[] = [];
  const quoteRe = /「([^」]*)」/g;
  let cursor = 0;
  let currentSpeaker: string | null = prevLineSpeaker;
  let match: RegExpExecArray | null;

  const rawMatches: Array<{ start: number; end: number; content: string }> = [];
  while ((match = quoteRe.exec(line)) !== null) {
    rawMatches.push({ start: match.index, end: match.index + match[0].length, content: match[1] ?? '' });
  }

  for (let idx = 0; idx < rawMatches.length; idx++) {
    const m = rawMatches[idx]!;
    const before = line.slice(cursor, m.start);
    const fullBefore = line.slice(0, m.start);
    const after = line.slice(m.end, rawMatches[idx + 1]?.start ?? line.length);

    if (before.length > 0) {
      segments.push({ kind: 'narration', text: before, speaker: null });
    }

    // Determine whether 「…」 is true spoken dialogue or inline sound/quoted term
    const endsWithColon = /[：:]\s*$/.test(before);
    const endsWithSayVerb = /(?:道|说|喊|喝|叫|嘀咕|骂|笑|叹|问|写着|写的是|嘀咕了一句|嘀咕了一声)[，,]?\s*$/.test(before);
    // 「……」他说，「……」一句拆两截：引号前是逗号的仍是台词，不得因标点漏检（说话人解析不出时沿用本行上一句）
    const continuesSpeech = m.start !== 0 && /[，,]\s*$/.test(before);
    const startsParaDialogue = m.start === 0 && (m.content.length >= 6 || /[，。！？]/.test(m.content));
    const isQuotedTerm =
      !endsWithColon &&
      !startsParaDialogue &&
      !endsWithSayVerb &&
      (m.content.length <= 7 ||
        /^(?:的一声|一声|二字|三字|四字|五个字|六个字|的后劲|的老字号|字样)/.test(after) ||
        /(?:写着|唤作|叫作|提过的|那句|听见|看见|四个字|三个字|两个字|所谓|这|那)$/.test(before));

    if (!isQuotedTerm && (endsWithColon || startsParaDialogue || endsWithSayVerb || continuesSpeech)) {
      let speaker: string | null = null;
      if (m.start === 0) {
        // Opening quote: look at the tag immediately after 」 first
        const afterTag = after.split(/[。]/)[0] ?? after;
        speaker = resolveSpeakerFromClause(afterTag, aliases, archAliases, prevLineSpeaker, femaleAliases);
      } else {
        // 拆句后半截（引号前只是逗号）只看两个引号之间的标签
        speaker = resolveSpeakerFromClause(
          continuesSpeech && !endsWithColon && !endsWithSayVerb ? before : fullBefore,
          aliases,
          archAliases,
          currentSpeaker,
          femaleAliases,
        );
      }
      const selfNamed = selfNamedSpeaker(m.content, selfNameAliases);
      if (selfNamed) speaker = selfNamed;
      else if (speaker && speakerAddressedAtStart(m.content, speaker, aliases)) speaker = null;
      // 整段以「他／她」起头、去掉宾语后段内无人名、段前没有别的台词：单视角一节里，这个代词多半就是本节视角人物
      const lead = fullBefore.trim();
      if (
        !speaker &&
        m.start !== 0 &&
        /^[他她]/.test(lead) &&
        !/[「」]/.test(fullBefore) &&
        povSpeaker &&
        !matchFirstAlias(stripObjectPhrases(fullBefore), selfNameAliases)
      ) {
        if ((lead[0] === '她') === femaleAliases.some((e) => e.charId === povSpeaker)) speaker = povSpeaker;
      }
      currentSpeaker = speaker;
      segments.push({ kind: 'dialogue', text: m.content, speaker });
    } else {
      // Inline quoted term / onomatopoeia belongs to narration
      segments.push({ kind: 'narration', text: `「${m.content}」`, speaker: null });
    }

    cursor = m.end;
  }

  if (cursor < line.length) {
    segments.push({ kind: 'narration', text: line.slice(cursor), speaker: null });
  }

  return { segments, lastSpeaker: currentSpeaker };
}

function charKnowsSecret(
  charId: string,
  secret: SecretSpec,
  coord: Coord,
  beforeQuoteOnSameLine = false,
): boolean {
  if (secret.initialKnownBy.includes(charId)) return true;
  const globalUnlock = secret.unlocks['*'];
  if (globalUnlock) {
    const cmp = compareCoord(coord, parseCoord(globalUnlock, 1));
    if (cmp > 0 || (cmp === 0 && !beforeQuoteOnSameLine)) return true;
  }
  const u = secret.unlocks[charId];
  if (!u) return false;
  const unlockCoord = parseCoord(u, 1);
  const cmp = compareCoord(coord, unlockCoord);
  if (cmp > 0) return true;
  if (cmp === 0 && !beforeQuoteOnSameLine) return true;
  return false;
}

export function auditEpistemicText(
  relPath: string,
  rawText: string,
  state: CanonState,
): EpistemicIssue[] {
  const issues: EpistemicIssue[] = [];
  const lines = rawText.split(/\r?\n/);
  const fileCoordBase = parseCoord(relPath, 1);
  let pov = getPovForCoord(fileCoordBase, state);
  const aliases = buildAliasTable(state);
  const archAliases = buildArchetypeAliasTable(state);
  const femaleAliases = aliases.filter((e) => state.characters[e.charId]?.gender === 'female');
  // 自称报姓名时，龙套原型（如冯守拙）也要认得
  const selfNameAliases = [...aliases, ...archAliases];
  const buildMindReadRe = (activePov: string) => {
    const nonPovNames = Object.keys(state.characters)
      .filter((c) => c !== activePov)
      .concat(['校尉', '牌子头', '狱卒', '官吏']);
    return new RegExp(
      `(${nonPovNames.join('|')})[^，。！？「」]{0,18}(原本笃定|生平最恨|压根不知|万没料到|心中暗想|心下暗道|只当[^，。]{1,10}能保住|狂喜过望)`,
      'g',
    );
  };

  // 1. Geography taboos (section-level check)
  for (const geo of state.geographyTaboos) {
    if (new RegExp(geo.triggerRegex).test(rawText)) {
      const fRe = new RegExp(geo.forbiddenRegex, 'g');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        if (!line.trim() || line.startsWith('#')) continue;
        for (const m of line.matchAll(fRe)) {
          issues.push({
            code: 'GEO_TABOO',
            line: i + 1,
            match: m[0],
            detail: geo.reason,
          });
        }
      }
    }
  }

  // 2. Prop state constraints (section-range check)
  for (const prop of state.propConstraints) {
    const fromC = parseCoord(prop.from, 1);
    const toC = parseCoord(prop.to, 999999);
    if (compareCoord(fileCoordBase, fromC) >= 0 && compareCoord(fileCoordBase, toC) <= 0) {
      const fRe = new RegExp(prop.forbiddenRegex, 'g');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        if (!line.trim() || line.startsWith('#')) continue;
        for (const m of line.matchAll(fRe)) {
          issues.push({
            code: 'PROP_DRIFT',
            line: i + 1,
            match: m[0],
            detail: prop.reason,
          });
        }
      }
    }
  }

  // Stateful trackers across paragraphs (reset on * * *)
  type LightLevel = 'UNKNOWN' | 'L0' | 'L1' | 'L2' | 'L3';
  let light: LightLevel = 'UNKNOWN';
  let backFacingCountdown = 0;
  let occludedHiding = false;
  let prevSpeaker: string | null = null;

  // Pre-scan characters present per paragraph for martial-tier sensory check
  const presentPerLine: Set<string>[] = lines.map((line) => {
    const set = new Set<string>();
    for (const { alias, charId } of aliases) {
      if (line.includes(alias)) set.add(charId);
    }
    return set;
  });

  // Non-POV characters regex for mind-reading check (rebuilt if line-level povRange switches after * * *)
  let mindReadRe = buildMindReadRe(pov);
  const dualUnisonRe =
    /(?:与|和)[^，。！？「」]{1,6}(?:同时|齐齐)(?:一怔|一震|心头一|心中一|变色急喝)|齐声(?:变色)?急喝/g;
  const langLeakRe = /(?:番语|蒙语)[^，。！？「」]{0,10}(?:怒骂|骂道|喝道)(?:不知|何人|哪路|这帮|汉人|反贼)/g;

  const L0L1VisualRe =
    /弯眉一笑|嘴唇微白|肤白胜雪|面如冠玉|清晰映入眼帘|飞来两粒乌黑|细小暗器|风池穴|捏住铃舌|稳稳捏住铃舌/g;
  const L3NightLampRe = /烛火摇曳|昏黄灯光|油灯下/g;
  const backFaceDetailRe = /面容清冷|两道细眉|面如冠玉|胸侧[^，。]{0,6}暗扣|衣襟前[^，。]{0,8}暗扣/g;
  const xrayOutsideRe = /顺着一看[^，。]{0,12}果见|吓得直哆嗦[^，。]{0,18}指着/g;
  const weaponRollcallRe = /背负[缠裹]布铁剑|紧了紧背上[长铁]?剑|背上斜负长剑/g;
  const peasantLiteraryRe =
    /横征暴敛|非我族类|汉家衣冠|举大事岂能|岂能全无折损|交接换防|保结底册|朱印文书|渔户男丁|盐司小吏|雷霆大怒/g;
  const civilianWeaponLoreRe = /剑格|窄刃古剑|剑光清冽|身法快得|浑厚内劲|脉门/g;
  const civilianPerceptionRe =
    /(?:马弁|打手|船夫|水手|船头|老船头|老汉|百姓|官兵|军卒|狱卒|掌柜|伙计|乡民)[^，。！？「」]{0,12}(?:只觉|看出|认出|瞧出)[^，。！？「」]{0,14}(?:浑厚内劲|中正刚猛|脉门|借力打力|见招拆招|步法破绽|暗器死角)/g;
  const ch01s01End = parseCoord('vol1/ch02-s01:999', 999);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    const line = rawLine.trim();
    const lineNo = i + 1;
    if (!line || line.startsWith('#')) continue;

    // Scene break resets lighting, camera facing, occlusion, and speaker
    if (/^\*\s*\*\s*\*$/.test(line) || /^---+$/.test(line)) {
      light = 'UNKNOWN';
      backFacingCountdown = 0;
      occludedHiding = false;
      prevSpeaker = null;
      continue;
    }

    const isFullChapterFile = /vol\d+\/ch\d+\.md$/.test(relPath);
    const estSec = isFullChapterFile
      ? Math.min(5, Math.max(1, Math.ceil((lineNo / Math.max(1, lines.length)) * 5)))
      : fileCoordBase.sec;
    const lineCoord: Coord = { ...fileCoordBase, sec: estSec, line: lineNo };
    const nextPov = getPovForCoord(lineCoord, state);
    if (nextPov !== pov) {
      pov = nextPov;
      mindReadRe = buildMindReadRe(pov);
    }
    const { segments, lastSpeaker } = parseLineSegments(line, aliases, archAliases, prevSpeaker, femaleAliases, pov, selfNameAliases);
    prevSpeaker = lastSpeaker;

    const narrationOnly = segments
      .filter((s) => s.kind === 'narration')
      .map((s) => s.text)
      .join('');

    // --- Engine 1 & 2: Secret-Tier, Name-Intro & Voice Ceiling ---
    let seenDialogueInLine = false;
    for (const seg of segments) {
      if (seg.kind === 'dialogue') {
        seenDialogueInLine = true;
        const speaker = seg.speaker;
        const charSpec = speaker ? (state.characters[speaker] ?? state.archetypes?.[speaker]) : undefined;
        const isArchetype = Boolean(speaker && !state.characters[speaker] && state.archetypes?.[speaker]);
        if (speaker && charSpec) {
          // 2a. Character / Archetype forbidden dialogue (voice & knowledge ceiling)
          for (const rule of charSpec.forbiddenDialogue) {
            if (rule.until && compareCoord(lineCoord, parseCoord(rule.until, 1)) >= 0) continue;
            const r = new RegExp(rule.regex, 'g');
            for (const m of seg.text.matchAll(r)) {
              issues.push({
                code: 'VOICE_CEILING',
                line: lineNo,
                match: `${speaker}说「${m[0]}」`,
                detail: rule.reason,
              });
            }
          }
          // 2a-tier. Illiterate commoner register & Yuan non-martial weapon connoisseurship guard
          if (charSpec.originTier === '农渔船户' && !isArchetype) {
            for (const m of seg.text.matchAll(peasantLiteraryRe)) {
              issues.push({
                code: 'VOICE_CEILING',
                line: lineNo,
                match: `${speaker}说「${m[0]}」`,
                detail: '底层不识字农渔船户不宜原样复述文言书袋或官衙书面语',
              });
            }
            if (charSpec.martialTier <= 1) {
              for (const m of seg.text.matchAll(civilianWeaponLoreRe)) {
                issues.push({
                  code: 'VOICE_CEILING',
                  line: lineNo,
                  match: `${speaker}说「${m[0]}」`,
                  detail: '元代禁私兵背景下，不通武功的底层百姓不具细辨刀剑工艺或武功身法的见识',
                });
              }
            }
          }
          // 1a. Secret lock for dialogue speaker (also blocks extras from leaking S2/S3 secrets)
          for (const secret of state.secrets) {
            if (isArchetype && secret.tier === 'S1') continue;
            const sRe = new RegExp(secret.pattern, 'g');
            for (const m of seg.text.matchAll(sRe)) {
              if (!charKnowsSecret(speaker, secret, lineCoord, false)) {
                issues.push({
                  code: 'SECRET_LEAK',
                  line: lineNo,
                  match: `${speaker}说出[${secret.tier}]「${m[0]}」`,
                  detail: `角色「${speaker}」在此节点尚未解锁「${secret.label}」`,
                });
              }
            }
          }
        }
      } else {
        // 1b. Secret lock for narration (POV knowledge lock)
        for (const secret of state.secrets) {
          if (secret.allowInNarration) continue;
          const sRe = new RegExp(secret.pattern, 'g');
          for (const m of seg.text.matchAll(sRe)) {
            // If narration appears BEFORE dialogue on the exact unlock line, treat as premature leak!
            const beforeQuote = !seenDialogueInLine;
            if (!charKnowsSecret(pov, secret, lineCoord, beforeQuote)) {
              issues.push({
                code: 'NARRATOR_OMNISCIENCE',
                line: lineNo,
                match: `旁白出现[${secret.tier}]「${m[0]}」`,
                detail: `当前单镜头视角「${pov}」尚未获知「${secret.label}」（${beforeQuote ? '先于同句对话自报' : '尚未解锁'}）`,
              });
            }
          }
        }
      }
    }

    // --- Engine 2b: Martial-Tier Sensory Hierarchy ---
    const sensoryMatch = narrationOnly.match(/([^\s，。！？]{2,4})(?:耳朵最灵|耳力最敏|先一步听见)/);
    if (sensoryMatch) {
      const subjText = sensoryMatch[1] ?? '';
      const subjEntry = aliases.find((a) => subjText.includes(a.alias));
      if (subjEntry) {
        const subjTier = state.characters[subjEntry.charId]?.martialTier ?? 1;
        // Collect allies present in lines [i-3..i+1]
        let maxOtherTier = 0;
        let maxOtherName = '';
        for (let k = Math.max(0, i - 3); k <= Math.min(lines.length - 1, i + 1); k++) {
          for (const cid of presentPerLine[k] ?? []) {
            if (cid === subjEntry.charId) continue;
            const t = state.characters[cid]?.martialTier ?? 1;
            if (t > maxOtherTier) {
              maxOtherTier = t;
              maxOtherName = cid;
            }
          }
        }
        if (maxOtherTier > subjTier) {
          issues.push({
            code: 'SENSORY_TIER',
            line: lineNo,
            match: sensoryMatch[0],
            detail: `武阶感官倒挂：「${subjEntry.charId}」(档${subjTier})耳力不应高过同场「${maxOtherName}」(档${maxOtherTier})`,
          });
        }
      }
    }

    // --- Engine 3: Lighting & Time-of-Day Matrix ---
    const hasLocalLight = /火把|灯笼|炭火|油灯|红光|灯火|火光|亮如白昼|余火|橘红微光|灯影/.test(
      narrationOnly,
    );
    const entersDarkIndoor = /地牢|地窖|密室|暗室|黑洞|洞深/.test(narrationOnly);

    if (/伸手不见五指|黑漆漆连颗星子也无|坠入.*漆黑/.test(narrationOnly)) {
      light = 'L0';
    } else if (/无月无星|一片墨黑|浓黑夜色|暗舱里/.test(narrationOnly) && !hasLocalLight) {
      light = 'L1';
    } else if (/春阳|正午|日头已近午时|午后|亮白|日头照/.test(narrationOnly)) {
      light = 'L3';
    } else if (/暮色|黄昏|入夜|二更|三更|子夜|戌时|亥时/.test(narrationOnly)) {
      light = hasLocalLight ? 'L2' : 'L1';
    } else if (/鱼肚白|清晨|辰时|巳时|晨光|阴云|微弱天光/.test(narrationOnly)) {
      light = 'L2';
    }

    if ((light === 'L0' || light === 'L1') && !hasLocalLight) {
      for (const m of narrationOnly.matchAll(L0L1VisualRe)) {
        issues.push({
          code: 'LIGHTING_CONFLICT',
          line: lineNo,
          match: `[${light}]「${m[0]}」`,
          detail: `暗光环境(${light})下不可写清细微表情、唇色、飞来暗器外形或精准穴位`,
        });
      }
    }
    if (light === 'L3' && !entersDarkIndoor) {
      for (const m of narrationOnly.matchAll(L3NightLampRe)) {
        issues.push({
          code: 'LIGHTING_CONFLICT',
          line: lineNo,
          match: `[L3白昼]「${m[0]}」`,
          detail: '白昼场景不应出现烛火摇曳/昏黄灯光',
        });
      }
    }

    // --- Engine 4a: Camera Facing (Back-to-Camera Window) ---
    const hasTurnAround = /转过身|转回身|回头|侧过半张脸|侧脸|正对着/.test(narrationOnly);
    if (/背对着|背对山径/.test(narrationOnly) && !hasTurnAround) {
      backFacingCountdown = 2;
      for (const m of narrationOnly.matchAll(backFaceDetailRe)) {
        issues.push({
          code: 'CAMERA_BACK_FACE',
          line: lineNo,
          match: m[0],
          detail: '人物尚背对镜头，转身前不可描写正脸五官或胸前暗扣',
        });
      }
    } else if (backFacingCountdown > 0) {
      if (hasTurnAround) {
        // Check only text BEFORE the turn-around phrase
        const turnIdx = narrationOnly.search(/转过身|转回身|回头|侧过半张脸|侧脸/);
        const beforeTurn = turnIdx > 0 ? narrationOnly.slice(0, turnIdx) : '';
        for (const m of beforeTurn.matchAll(backFaceDetailRe)) {
          issues.push({
            code: 'CAMERA_BACK_FACE',
            line: lineNo,
            match: m[0],
            detail: '人物尚背对镜头，转身前不可描写正脸五官或胸前暗扣',
          });
        }
        backFacingCountdown = 0;
      } else {
        for (const m of narrationOnly.matchAll(backFaceDetailRe)) {
          issues.push({
            code: 'CAMERA_BACK_FACE',
            line: lineNo,
            match: m[0],
            detail: '人物尚背对镜头，转身前不可描写正脸五官或胸前暗扣',
          });
        }
        backFacingCountdown--;
      }
    }

    // --- Engine 4b: Occlusion (X-Ray Vision Behind Wall/Curtain) ---
    if (/竹帘暗影|偏寮后间|躲进.*后|藏进.*后/.test(narrationOnly)) {
      occludedHiding = true;
    }
    if (occludedHiding) {
      if (/掀帘走出|迈步现身|步出|跨出/.test(narrationOnly)) {
        occludedHiding = false;
      } else {
        for (const m of narrationOnly.matchAll(xrayOutsideRe)) {
          issues.push({
            code: 'OCCLUSION_XRAY',
            line: lineNo,
            match: m[0],
            detail: '藏身隔墙/竹帘后不可透视墙外画面，须改为听声或缝隙所见',
          });
        }
      }
    }

    // --- Engine 4c: Single-POV Dual-Unison, Mind-Reading & Foreign-Language Lock ---
    for (const m of narrationOnly.matchAll(dualUnisonRe)) {
      issues.push({
        code: 'POV_DUAL_UNISON',
        line: lineNo,
        match: m[0],
        detail: '单镜头严禁二人同时内心一怔/齐声喝出同一句',
      });
    }
    for (const m of narrationOnly.matchAll(mindReadRe)) {
      issues.push({
        code: 'POV_MINDREAD',
        line: lineNo,
        match: m[0],
        detail: '单镜头严禁直读非POV角色脑内盘算，须改用神态动作或台词外显',
      });
    }
    for (const m of narrationOnly.matchAll(langLeakRe)) {
      issues.push({
        code: 'LANG_TRANSLATE_LEAK',
        line: lineNo,
        match: m[0],
        detail: '主角不通番语/蒙语，不可直接意译出对方具体骂词内容',
      });
    }
    for (const m of narrationOnly.matchAll(civilianPerceptionRe)) {
      issues.push({
        code: 'VOICE_CEILING',
        line: lineNo,
        match: m[0],
        detail: '不通高阶武功的龙套/平民视角不可诊断内劲刚猛、脉门或暗器死角',
      });
    }
    if (compareCoord(lineCoord, ch01s01End) > 0) {
      for (const m of narrationOnly.matchAll(weaponRollcallRe)) {
        issues.push({
          code: 'WEAPON_ROLLCALL',
          line: lineNo,
          match: m[0],
          detail: '已登场武林中人默认佩带兵器，过场无需重复报背剑标签',
        });
      }
    }
  }

  return issues;
}

function collectDraftSections(draftsDir: string): string[] {
  const out: string[] = [];
  if (!existsSync(draftsDir)) return out;
  for (const vol of readdirSync(draftsDir).sort()) {
    const vd = join(draftsDir, vol);
    if (!statSync(vd).isDirectory()) continue;
    for (const f of readdirSync(vd).sort()) {
      if (/^ch\d+-s\d+\.md$/.test(f)) out.push(join(vd, f));
    }
  }
  return out;
}

function runSelfTests(state: CanonState): boolean {
  const cases: Array<{ name: string; relPath: string; text: string; expectCode: EpistemicIssue['code'] }> = [
    {
      name: '1. 太湖淡水误写礁洞(Ch05)',
      relPath: 'drafts/vol1/ch06-s01.md',
      text: '莫厘峰荒湾里，大伙儿先藏进山脚礁洞深苇里。',
      expectCode: 'GEO_TABOO',
    },
    {
      name: '2. 陈老道越级背诵《亢龙有悔》(Ch04/Ch05)',
      relPath: 'drafts/vol1/ch06-s01.md',
      text: '陈老道低声叹道：「谁承想你老人家手里竟藏着郭大侠残传的『亢龙有悔』！」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '3. 祝烈不对辈分称老先生＋外人知净衣(Ch05)',
      relPath: 'drafts/vol1/ch06-s01.md',
      text: '祝烈冷声道：「老先生好大的架子！怎么不见你们净衣长老来搭把手？」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '4. 周衡旁白提前泄丐帮净衣机密(Ch05)',
      relPath: 'drafts/vol1/ch06-s01.md',
      text: '周衡心头一震，原来眼前这老者便是丐帮净衣一脉的长老。',
      expectCode: 'NARRATOR_OMNISCIENCE',
    },
    {
      name: '5. 游通背对镜头先写正脸与胸侧暗扣(Ch05)',
      relPath: 'drafts/vol1/ch06-s01.md',
      text: '松坪新坟前背对着山径站着一人，面容清冷孤傲，两道细眉微微上挑，胸侧齐齐缀着九枚乌木暗扣。',
      expectCode: 'CAMERA_BACK_FACE',
    },
    {
      name: '6. 沈荇低武阶耳力压过周衡祝烈(Ch05)',
      relPath: 'drafts/vol1/ch06-s02.md',
      text: '周衡与祝烈正说话间，沈荇耳朵最灵，眉梢一挑低声道：「有桨声！」',
      expectCode: 'SENSORY_TIER',
    },
    {
      name: '7. 樊轻舟尚未闻其名却直呼阿荇(Ch05)',
      relPath: 'drafts/vol1/ch06-s02.md',
      text: `${'\n'.repeat(30)}白衫男子冲周衡笑道：「倒是阿荇姑娘换回短打，更见精神。」`,
      expectCode: 'SECRET_LEAK',
    },
    {
      name: '8. 无月墨黑雨夜看清弯眉一笑与水下捏铃舌(Ch05)',
      relPath: 'drafts/vol1/ch06-s03.md',
      text: '四月初七三更，无月无星，把太湖东岸裹成一片墨黑。\n\n沈荇朝闸墩上的周衡弯眉一笑，水下稳稳捏住铃舌。',
      expectCode: 'LIGHTING_CONFLICT',
    },
    {
      name: '9. 甘大面对巡检自报东山底下(Ch05)',
      relPath: 'drafts/vol1/ch06-s04.md',
      text: '甘大满脸堆笑扬声喊道：「老官行行好！咱们是东山底下收湿芦柴的穷苦船户！」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '10. 偏寮后间隔墙透视大殿老僧＋乌木剑鞘突变(Ch06)',
      relPath: 'drafts/vol1/ch07-s04.md',
      text: '周衡紧贴竹帘暗影静立，握紧乌木剑鞘。\n\n大殿阶前老杂役僧吓得直哆嗦，指着东墙头，领头校尉顺着一看果见青苔剥落。',
      expectCode: 'OCCLUSION_XRAY',
    },
    {
      name: '11. 郑思肖自曝《心史》与预告石祖进(Ch06)',
      relPath: 'drafts/vol1/ch07-s04.md',
      text: '郑思肖苦笑道：「这是老夫写进《心史》的悲叹。另外城中官府都在找石祖进。」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '12. 正午白昼东厢房点蜡烛＋番语意译(Ch06)',
      relPath: 'drafts/vol1/ch07-s05.md',
      text: '离开承天寺时日头已近午时初，红衣武僧高声用番语怒骂不知哪路暗鬼搅局。\n\n二人赶回丝行，东厢房内烛火摇曳，映得众人神色骤变。',
      expectCode: 'LIGHTING_CONFLICT',
    },
    {
      name: '13. 过场重复报主角背负缠布铁剑(Ch05/Ch06)',
      relPath: 'drafts/vol1/ch06-s05.md',
      text: '周衡背负缠布铁剑，行至西市告示墙外。',
      expectCode: 'WEAPON_ROLLCALL',
    },
    {
      name: '14. 底层老船老大原样复述文言书袋(Ch05)',
      relPath: 'drafts/vol1/ch06-s05.md',
      text: '老船老大哑声道：「他咬牙说『举大事岂能全无折损，非我族类容不下汉家衣冠』！」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '15. 元代不通武功老船老大细辨窄刃古剑与剑格工艺(Ch05)',
      relPath: 'drafts/vol1/ch06-s05.md',
      text: '老船老大颤声道：「那人手里使一柄窄刃古剑，青铜剑格铸成寒梅，身法快得像阵风！」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '16. 未具名龙套船夫口吐「横征暴敛」并细辨「青铜剑格」(Ch01)',
      relPath: 'drafts/vol1/ch02-s01.md',
      text: '瘦高船夫压低嗓子骂道：「鞑子兵平日横征暴敛，昨儿见个青衫人拿着青铜剑格古剑！」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '17. 龙套马弁在旁白中诊断「中正刚猛的浑厚内劲」(Ch03)',
      relPath: 'drafts/vol1/ch04-s02.md',
      text: '那马弁只觉一股中正刚猛的浑厚内劲顺着刀背直透虎口。',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '18. 一句拆两截：逗号接引号的后半截不得漏检（严修明说市侩腔）',
      relPath: 'drafts/vol2/ch11-s04.md',
      text: '「这雨下得太急了。」严修明并未回头，声音极轻，「水至清则无鱼，人至察则无徒。」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '19. 「他替周衡续茶」说话人是代词主语，不是宾语（沿用上一行说话人）',
      relPath: 'drafts/vol2/ch11-s04.md',
      text: '严修明立在窗边，缓声道：「坐罢。」\n\n他替周衡续了半盏温茶，语声放得愈柔：「水至清则无鱼。」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '20. 自称报姓名：「老朽冯守拙…」说话人就是冯守拙，龙套不得诊断内功',
      relPath: 'drafts/vol2/ch12-s05.md',
      text: '灶旁老者把灯笼往自己脸前一照，嘴角撇着：「老朽冯守拙，他们那一路掌力走的是浑厚内劲，中正刚猛得很。」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '21. 「她」回指女角：丢竹筒的是沈荇，外人口中的丐帮「净衣」派系她不该说破',
      relPath: 'drafts/vol2/ch12-s05.md',
      text: '沈荇站在渡口土坡上。周衡摊开右掌，虎口渗血。她丢过来一只小竹筒：「丐帮净衣、污衣两派的事，你莫再打听。」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '22. 处所宾语：「目光在周衡脸上一扫」的说话人是那大汉，龙套不得口出经义',
      relPath: 'drafts/vol2/ch12-s04.md',
      text: '那大汉止住脚步，目光在周衡脸上一扫，咧嘴笑道：「这社稷苍生的担子，俺替你们挑了。」',
      expectCode: 'VOICE_CEILING',
    },
    {
      name: '23. 整段以「他」起头、段内无人名：说话人回指本节视角人物周衡，Ch04 提前叫出「沈荇」全名',
      relPath: 'drafts/vol1/ch04-s02.md',
      text: '他缓缓起身，朝许明昭深深一躬：「许掌柜端的好算计，沈荇姑娘的事，这回我认了。」',
      expectCode: 'SECRET_LEAK',
    },
  ];

  let passed = 0;
  for (const tc of cases) {
    const hits = auditEpistemicText(tc.relPath, tc.text, state);
    const ok = hits.some((h) => h.code === tc.expectCode);
    if (ok) {
      passed++;
      console.log(`  [PASS] ${tc.name} -> 捕获 ${hits.map((h) => h.code).join(',')}`);
    } else {
      console.log(`  [FAIL] ${tc.name} -> 期望 ${tc.expectCode}，实得 ${hits.map((h) => h.code).join(',') || '无'}`);
    }
  }
  console.log(`\nSELF-TEST SUMMARY: ${passed}/${cases.length} 历史真实缺陷变异测试全部命中`);
  return passed === cases.length;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const state = loadCanonState(root);
  const args = process.argv.slice(2);

  if (args.includes('--self-test')) {
    const ok = runSelfTests(state);
    process.exit(ok ? 0 : 1);
  }

  const draftsDir = join(root, 'drafts');
  const fileArgs = args.filter((a) => !a.startsWith('--'));
  const targets =
    fileArgs.length > 0 ? fileArgs.map((f) => resolve(root, f)) : collectDraftSections(draftsDir);

  let totalOver = 0;
  for (const full of targets) {
    const rel = relative(root, full);
    const text = readFileSync(full, 'utf8');
    const issues = auditEpistemicText(rel, text, state);
    totalOver += issues.length;
    console.log(`[${rel}] epistemicOver=${issues.length}`);
    for (const iss of issues) {
      console.log(`  [EPISTEMIC ${iss.code}] L${iss.line} ${iss.match} — ${iss.detail}`);
    }
  }
  console.log(`\nEPISTEMIC SUMMARY: FILES=${targets.length} | EPISTEMIC_OVER=${totalOver}`);
  process.exit(totalOver > 0 ? 1 : 0);
}
