#!/usr/bin/env bun
/**
 * 《河岳正气歌》遮名对白「声纹盲测」双模引擎（Engine 3）
 *
 * 目标：落实 style/motifs-and-voices.md「去人名台词盲测辨识度 ≥ 75%」硬标准。
 *   - 离线模式（零 API）：全书 60 回 300 节抽取多人物连续对白块（≥3 轮、≥2 名具名角色），
 *     剥离全部叙述/神态/动作标签与台词内人名/别名泄漏，生成无分组暗示的逐行匿名盲测题包，
 *     统计全书对白块数、盲测句数及各角色对白覆盖度。
 *   - LLM 盲测模式（--llm）：
 *       Pass A（遮名盲猜）：仅向模型提供洗牌后的候选人池与纯匿名逐行对白（[L1] [说话人1]：「…」），
 *         绝不提供人名、动作标签与同人分组编号，由模型纯靠人物声线与口癖盲猜说话人；本地脚本用真值判分。
 *       Pass B（声纹锐化）：仅对盲猜失误（guessed !== ground_truth）或低置信可互换台词
 *         （interchangeable && confidence < 0.75）揭晓真值，按 style/motifs-and-voices.md 声线卡与
 *         3.0 红线给出立即可替换的金庸式声纹锐化改写建议。
 *
 * 用法：
 *   bun scripts/audit-voice-blindtest.ts --self-test
 *   bun scripts/audit-voice-blindtest.ts [files...]
 *   CONCURRENCY=25 bun scripts/audit-voice-blindtest.ts --llm [--fresh] [--limit N] [--chapters vol1/ch01,...]
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  clearUnnamedContext,
  createPronounContext,
  isFemaleCharacter,
  recordPronounSubject,
  resetPronounContext,
  resolveSpeakerFromClause,
  selfNamedSpeaker,
  speakerAddressedAtStart,
  stripObjectPhrases,
  type OocCanonState,
  type OocCharacterSpec,
  type PronounContext,
} from './audit-character-ooc.ts';

// ==========================
// Types
// ==========================

export interface AliasEntry {
  alias: string;
  charId: string;
}

export interface CastRegistry {
  namedIds: Set<string>;
  namedAliases: AliasEntry[];
  archAliases: AliasEntry[];
  femaleAliases: AliasEntry[];
  femaleIdSet: Set<string>;
  elderIdSet: Set<string>;
  aliasesByChar: Map<string, string[]>;
  aliasToCanonical: Map<string, string>;
  displayNameByChar: Map<string, string>;
  coreVoiceCast: Set<string>;
}

export interface ExtractedTurn {
  turnIndex: number; // 1-based within block
  sourceLine: number; // 1-based line in section file
  speaker: string; // canonical charId
  rawText: string; // original spoken dialogue (narration tags stripped)
  anonymizedText: string; // candidate names/aliases masked
  charCount: number;
}

export interface DialogueBlock {
  blockId: string; // e.g. vol1/ch02-s02#b1
  chapter: string; // e.g. vol1/ch02
  section: string; // e.g. vol1/ch02-s02
  file: string; // relative path drafts/vol1/ch02-s02.md
  sceneSetting: string; // non-identifying setting label (zero speaker names)
  startLine: number;
  endLine: number;
  speakers: string[]; // canonical distinct speakers in block
  shuffledCandidates: string[]; // deterministically shuffled display names
  turns: ExtractedTurn[];
  richnessScore: number;
}

export interface BlindPrediction {
  line: number; // 1-based turnIndex inside block
  guessed_speaker: string;
  confidence_0_to_1: number;
  interchangeable: boolean;
  why: string;
}

export interface ScoredTurnResult {
  turnIndex: number;
  sourceLine: number;
  groundTruth: string;
  groundTruthDisplay: string;
  guessedRaw: string;
  guessedCanonical: string | null;
  correct: boolean;
  confidence: number;
  interchangeable: boolean;
  why: string;
  flag: 'PASS' | 'MED' | 'HIGH';
  rawText: string;
  anonymizedText: string;
  rewriteSuggestion?: string;
  rewriteNote?: string;
}

export interface BlockAuditEntry {
  blockId: string;
  chapter: string;
  section: string;
  file: string;
  startLine: number;
  endLine: number;
  candidates: string[];
  totalTurns: number;
  correctTurns: number;
  accuracyPct: number;
  highFlags: number;
  medFlags: number;
  turns: ScoredTurnResult[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

export interface CharacterRecognitionStats {
  character: string;
  displayName: string;
  totalLines: number;
  correctLines: number;
  accuracyPct: number;
  interchangeableLines: number;
  highFlags: number;
  medFlags: number;
  avgConfidence: number;
  confusedWith: Record<string, number>;
}

// ==========================
// Constants & Cast Registry
// ==========================

const GENERIC_NON_NAMED_IDS = new Set([
  '老船老大',
  '红衣武僧',
  '河南巡河捕头',
  '江淮破乡塾女主人',
  '破乡塾先生',
  '白衫童子',
  '江淮老舵主',
]);

const EXTRA_NAMED_CAST: Record<
  string,
  { aliases: string[]; age: number; gender?: 'female' | 'male' }
> = {
  无垢禅师: {
    aliases: ['无垢禅师', '无垢大师', '无垢老僧', '白眉老僧', '无垢'],
    age: 75,
    gender: 'male',
  },
  祁清岳: {
    aliases: ['祁清岳', '祁老道', '祁道长', '全真老道'],
    age: 72,
    gender: 'male',
  },
  叶夫人: {
    aliases: ['叶夫人', '青衣妇人'],
    age: 55,
    gender: 'female',
  },
  桑吉: {
    aliases: ['桑吉', '桑吉大喇嘛', '桑吉上师', '番僧桑吉'],
    age: 45,
    gender: 'male',
  },
};

const DISPLAY_NAME_OVERRIDES: Record<string, string> = {
  苏合: '韩青槐（苏合）',
};

const CORE_VOICE_CAST = new Set([
  '周衡',
  '沈荇',
  '耿山',
  '苏合',
  '严修明',
  '沙无尘',
  '阿鲁浑',
  '祝烈',
  '陈不归',
  '明觉',
  '无垢禅师',
  '祁清岳',
  '叶夫人',
  '崔伯谦',
  '郑思肖',
  '焦怀远',
  '樊轻舟',
  '严筠',
  '贺重',
  '冯守拙',
  '巴图',
  '阿思兰',
  '李孟',
  '高承业',
  '阿兰',
  '桑吉',
]);

// Extra short/colloquial vocative & courtesy-name variants to mask when that character is in the candidate pool
const EXTRA_MASK_ALIASES: Record<string, string[]> = {
  周衡: ['衡儿', '周三', '周师弟', '周师兄', '周小友', '周小哥', '姓周的'],
  沈荇: ['沈小姐', '沈丫头', '沈家丫头', '沈家姑娘', '沈师妹'],
  耿山: ['耿兄', '耿兄弟', '耿大哥', '耿老弟', '姓耿的'],
  苏合: ['韩姑娘', '韩小娘子', '苏合姑娘', '小书办', '青槐姑娘'],
  严修明: ['修明', '严先生', '严山长', '严二哥', '严师父', '严兄', '严掌门'],
  沙无尘: ['沙勒曼', '沙兄', '沙先生', '沙刀客'],
  阿鲁浑: ['阿鲁浑宗师', '阿鲁浑师伯'],
  祝烈: ['祝兄', '祝老哥', '祝老大', '祝舵主', '祝大哥'],
  陈不归: ['不归', '陈兄', '陈先生', '陈道爷', '陈老'],
  明觉: ['明觉和尚', '明觉师父', '明觉禅师'],
  焦怀远: ['怀远', '焦长老', '焦前辈', '焦老前辈', '焦爷', '焦伯'],
  崔伯谦: ['伯谦', '崔叔父', '崔伯父', '崔先生', '崔兄', '崔前辈'],
  郑思肖: ['所南兄', '所南先生', '所南', '思肖', '郑老', '郑公', '郑兄'],
  樊轻舟: ['轻舟', '樊公子', '樊老弟', '樊少侠'],
  许明昭: ['明昭', '许掌柜', '许姑娘', '许小姐'],
  游通: ['游前辈', '游老'],
  严筠: ['严姑娘', '筠师妹'],
  贺重: ['贺兄', '贺老弟', '贺师伯', '贺叔'],
  宋致远: ['守矩', '宋师兄', '宋兄'],
  杜松年: ['杜师兄', '杜兄', '松年'],
  赵元朗: ['赵元朗师弟', '赵师弟', '元朗'],
  卢怀安: ['卢师兄', '卢师弟', '怀安'],
  冯守拙: ['守拙', '冯先生', '冯师傅', '冯老伯', '冯老'],
  高承业: ['承业', '高大人', '高同知', '高老爷', '高公', '高兄'],
  李孟: ['李大人', '李学士', '道复'],
  巴图: ['燕帖木儿', '巴图小哥', '巴图将军'],
  阿思兰: ['阿思兰小哥', '阿思兰兄弟'],
  白景文: ['景文', '白先生', '白爷', '白兄'],
  程顺: ['程大人', '程公'],
  张瑄: ['张大人', '张公', '张老'],
  朱清: ['朱大人', '朱公', '朱老'],
  廉明远: ['明远', '廉大人', '廉兄', '廉公子'],
  吕延年: ['延年', '吕世伯', '吕老', '吕兄', '吕先生', '吕伯'],
  林子敬: ['子敬', '林贤侄', '林兄', '林公子', '林少侠'],
  陆清商: ['清商', '陆老', '陆兄', '陆伯'],
  萧铁衣: ['铁衣', '萧兄', '萧前辈', '萧老'],
  裴铮: ['裴兄', '裴老', '裴前辈', '裴大叔'],
};

const SKIP_SURNAME_EXPANSION = new Set([
  '苏合',
  '明觉',
  '沙无尘',
  '阿鲁浑',
  '阿思兰',
  '阿兰',
  '阿里木',
  '乌斯曼',
  '巴图',
  '桑吉',
  '无垢禅师',
  '迦难上师',
  '爱育黎拔力八达',
  '白玛',
  '叶夫人',
  '陆大娘',
  '秦伯',
]);

const SURNAME_HONORIFICS = [
  '世伯',
  '叔父',
  '伯父',
  '前辈',
  '先生',
  '大人',
  '公子',
  '姑娘',
  '小姐',
  '少侠',
  '老哥',
  '老弟',
  '大哥',
  '师父',
  '师兄',
  '师弟',
  '师妹',
  '师叔',
  '师伯',
  '道长',
  '大师',
  '掌柜',
  '东家',
  '贤侄',
  '小友',
];

const KNOWN_FEMALE_IDS = new Set([
  '沈荇',
  '苏合',
  '许明昭',
  '严筠',
  '薛素娘',
  '陆大娘',
  '阿兰',
  '白玛',
  '叶夫人',
]);

const NON_HUMAN_BOAT_BOW_RE =
  /船头(?:黑漆漆|微微|轻|稳|砰|一|翘|泊|挑|挂|点|立|上|下|甲板|木板|破|撞)/g;
const CROWD_NPC_RE = /(?:人群|众人|尖厉惨呼|凄厉惨呼|远处传来)/;
const NEW_NPC_RE =
  /(?:跳起|闪出|钻出|冲出|探出|走出|走进|走来|进来|闯进|站起|站出|踏出|赶来|迎上|上前|出现|立着|坐着|跪着)[^，。：！？]{0,4}一[条个位名][^，。：！？]{0,12}?(?:汉子|老者|老人|老汉|大汉|悍将|将官|管事|乐户|少年|青年|妇人|女子|姑娘|僧人|道人|伙计|后生|村夫|船家|军汉|番卫|军卒)/;
const UNNAMED_DEM_NPC_RE =
  /^(?:这|那|一[名个位条])[^，。：！？「」]{0,10}?(?:悍将|将官|管事|汉子|大汉|乐户|老妇|妇人|青年|男子|番卫|军卒|骑将|马弁|书吏|差役|衙役|船夫|船户|掌柜|伙计|道人|僧人|和尚|头目|伏哨)/;
const MEMORY_THOUGHT_RE = /^(?:又?想起|脑中|心中|心下|心头|回忆|记得|耳畔)/;

export function buildCastRegistry(state: OocCanonState): CastRegistry {
  const namedIds = new Set<string>();
  const namedAliases: AliasEntry[] = [];
  const archAliases: AliasEntry[] = [];
  const aliasesByChar = new Map<string, string[]>();
  const aliasToCanonical = new Map<string, string>();
  const displayNameByChar = new Map<string, string>();
  const femaleIdSet = new Set<string>(KNOWN_FEMALE_IDS);
  const elderIdSet = new Set<string>();

  const registerNamed = (
    charId: string,
    aliases: string[],
    age: number,
    gender?: 'female' | 'male',
  ) => {
    namedIds.add(charId);
    const display = DISPLAY_NAME_OVERRIDES[charId] ?? charId;
    displayNameByChar.set(charId, display);
    if (gender === 'female') femaleIdSet.add(charId);
    if (age >= 55) elderIdSet.add(charId);

    const allAliases = new Set<string>([charId, ...aliases]);
    for (const a of allAliases) {
      namedAliases.push({ alias: a, charId });
      aliasToCanonical.set(a, charId);
    }
    aliasToCanonical.set(display, charId);

    // Mask list includes canon aliases + colloquial vocatives + dynamic surname honorifics
    const maskSet = new Set<string>([...allAliases, ...(EXTRA_MASK_ALIASES[charId] ?? [])]);
    if (!SKIP_SURNAME_EXPANSION.has(charId) && /^[\u4e00-\u9fa5]{2,3}$/.test(charId)) {
      const surname = charId[0]!;
      for (const h of SURNAME_HONORIFICS) {
        maskSet.add(`${surname}${h}`);
      }
    }
    aliasesByChar.set(
      charId,
      [...maskSet].filter((s) => s.length >= 2).sort((a, b) => b.length - a.length),
    );
  };

  for (const [charId, spec] of Object.entries(state.characters)) {
    if (GENERIC_NON_NAMED_IDS.has(charId)) {
      for (const alias of spec.aliases) archAliases.push({ alias, charId });
      continue;
    }
    registerNamed(charId, spec.aliases, spec.age ?? 30, spec.gender);
  }

  for (const [archId, spec] of Object.entries(state.archetypes ?? {})) {
    const isGeneric = archId.startsWith('龙套') || GENERIC_NON_NAMED_IDS.has(archId);
    if (isGeneric) {
      for (const alias of spec.aliases) archAliases.push({ alias, charId: archId });
    } else {
      registerNamed(archId, spec.aliases, spec.age ?? 35, spec.gender);
    }
  }

  for (const [extraId, extra] of Object.entries(EXTRA_NAMED_CAST)) {
    if (!namedIds.has(extraId)) {
      registerNamed(extraId, extra.aliases, extra.age, extra.gender);
    }
  }

  namedAliases.sort((a, b) => b.alias.length - a.alias.length);
  archAliases.sort((a, b) => b.alias.length - a.alias.length);
  const femaleAliases = namedAliases.filter((e) => femaleIdSet.has(e.charId));

  return {
    namedIds,
    namedAliases,
    archAliases,
    femaleAliases,
    femaleIdSet,
    elderIdSet,
    aliasesByChar,
    aliasToCanonical,
    displayNameByChar,
    coreVoiceCast: CORE_VOICE_CAST,
  };
}

// ==========================
// Anonymization & Leak Guard
// ==========================

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Masks all candidate speaker names & identifying aliases inside a spoken quote,
 * ensuring ZERO speaker-name leaks remain anywhere in the blindtest prompt body.
 */
export function anonymizeQuoteText(
  rawQuote: string,
  candidateCharIds: string[],
  registry: CastRegistry,
): string {
  const maskTokens = new Set<string>();
  for (const cid of candidateCharIds) {
    maskTokens.add(cid);
    const disp = registry.displayNameByChar.get(cid);
    if (disp) maskTokens.add(disp);
    for (const a of registry.aliasesByChar.get(cid) ?? []) {
      maskTokens.add(a);
    }
  }

  const ordered = [...maskTokens]
    .filter((t) => t.trim().length >= 2)
    .sort((a, b) => b.length - a.length);

  let out = rawQuote.trim();
  for (const tok of ordered) {
    const re = new RegExp(escapeRegExp(tok), 'g');
    out = out.replace(re, '[某人]');
  }
  // Collapse redundant adjacent masks like [某人][某人]
  out = out.replace(/(?:\[某人\]){2,}/g, '[某人]');
  return out;
}

/**
 * Verifies ZERO candidate speaker names or aliases leak into the anonymized prompt body
 * (excluding the explicit candidate pool header line).
 */
export function findSpeakerNameLeaks(
  anonymizedBody: string,
  candidateCharIds: string[],
  registry: CastRegistry,
): string[] {
  const leaks: string[] = [];
  const checked = new Set<string>();
  for (const cid of candidateCharIds) {
    const tokens = [cid, ...(registry.aliasesByChar.get(cid) ?? [])];
    for (const tok of tokens) {
      if (tok.length < 2 || checked.has(tok)) continue;
      checked.add(tok);
      if (anonymizedBody.includes(tok)) {
        leaks.push(`${cid}:${tok}`);
      }
    }
  }
  return leaks;
}

/**
 * Deterministic Fisher-Yates shuffle seeded by blockId so candidate order never reveals speaker order.
 */
export function deterministicShuffle<T>(items: T[], seedStr: string): T[] {
  const arr = [...items];
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const nextRand = () => {
    h = (Math.imul(1664525, h) + 1013904223) >>> 0;
    return h / 0x100000000;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

/**
 * Formats the anonymized blindtest body (setting + pure anonymized per-line turns, NO speaker grouping hints).
 */
export function formatBlindtestBody(block: DialogueBlock): string {
  const lines: string[] = [
    `【场次背景】${block.sceneSetting}`,
    `【遮名对白正文】（注：[L1] [说话人1]、[L2] [说话人2]… 仅为逐轮顺序编号，不代表是否同一人）`,
  ];
  for (const t of block.turns) {
    lines.push(`[L${t.turnIndex}] [说话人${t.turnIndex}]：「${t.anonymizedText}」`);
  }
  return lines.join('\n');
}

export function formatBlindtestUserPrompt(block: DialogueBlock): string {
  const body = formatBlindtestBody(block);
  return [
    `【候选人物池（已打乱顺序，共 ${block.shuffledCandidates.length} 人）】`,
    block.shuffledCandidates.join('、'),
    '',
    body,
    '',
    `请逐轮判断 L1～L${block.turns.length} 每一句最可能出自候选人物池中的哪一位，严格按 JSON 返回。`,
  ].join('\n');
}

// ==========================
// Dialogue Block Extractor
// ==========================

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

function findNarrationSubject(
  clause: string,
  registry: CastRegistry,
  prevSubject: string | null,
  ctx: PronounContext,
): string | null {
  const trimmed = clause.trim().replace(NON_HUMAN_BOAT_BOW_RE, '舟艏');
  if (!trimmed || MEMORY_THOUGHT_RE.test(trimmed)) return prevSubject;

  if (/^(?:只见|望见|瞥见|听见|听得|听闻|眼见|只听|忽见|但见|却见)/.test(trimmed)) {
    const afterObs = trimmed.replace(
      /^(?:只见|望见|瞥见|听见|听得|听闻|眼见|只听|忽见|但见|却见)[^，。]{0,4}/,
      '',
    );
    const head = afterObs.slice(0, 14);
    if (CROWD_NPC_RE.test(head) || NEW_NPC_RE.test(trimmed)) return null;
    const namedHit = matchFirstAlias(head, registry.namedAliases);
    const archHit = matchFirstAlias(head, registry.archAliases);
    if (namedHit && (!archHit || namedHit.pos <= archHit.pos)) return namedHit.charId;
    if (archHit) return archHit.charId;
    return null;
  }

  if (/^她(?![们的])/.test(trimmed)) {
    if (ctx.prevFemale) return ctx.prevFemale;
    if (prevSubject && isFemaleCharacter(prevSubject, registry.femaleIdSet)) return prevSubject;
    return null;
  }
  if (/^他(?![们的])/.test(trimmed)) {
    if (ctx.prevMale) return ctx.prevMale;
    if (prevSubject && !isFemaleCharacter(prevSubject, registry.femaleIdSet)) return prevSubject;
    return null;
  }
  if (/^(?:老人|老者|老汉)/.test(trimmed) && ctx.prevElder) {
    return ctx.prevElder;
  }

  const cleaned = stripObjectPhrases(trimmed);
  const namedHit = matchFirstAlias(cleaned, registry.namedAliases);
  const archHit = matchFirstAlias(cleaned, registry.archAliases);
  if ((NEW_NPC_RE.test(trimmed) || UNNAMED_DEM_NPC_RE.test(trimmed)) && !namedHit && !archHit) {
    return null;
  }
  const crowdMatch = cleaned.match(CROWD_NPC_RE);
  if (
    crowdMatch &&
    crowdMatch.index !== undefined &&
    crowdMatch.index < (namedHit?.pos ?? 9999) &&
    crowdMatch.index < (archHit?.pos ?? 9999)
  ) {
    return null;
  }
  if (namedHit && (!archHit || namedHit.pos <= archHit.pos)) return namedHit.charId;
  if (archHit) return archHit.charId;
  if (/^(?:老人|老者|这人|那人|对方)/.test(trimmed)) return prevSubject;
  return prevSubject;
}

function advanceNarrationContext(
  chunk: string,
  registry: CastRegistry,
  pronounCtx: PronounContext,
): void {
  const sentences = chunk.split(/[。！？]/).filter((s) => s.trim().length > 0);
  for (const sent of sentences) {
    if (/想起[^，。]{0,10}那句|脑中回响/.test(sent)) continue;
    const clauses = sent.split(/，/).filter((c) => c.trim().length > 0);
    let localSubj = pronounCtx.prevSubject;
    let sentHasNamed = false;
    for (const cl of clauses) {
      const trimmedCl = cl.trim();
      const cleanClCheck = stripObjectPhrases(trimmedCl);
      if (NEW_NPC_RE.test(trimmedCl) || UNNAMED_DEM_NPC_RE.test(trimmedCl)) {
        if (
          !matchFirstAlias(cleanClCheck, registry.namedAliases) &&
          !matchFirstAlias(cleanClCheck, registry.archAliases)
        ) {
          clearUnnamedContext(pronounCtx, /妇人|老妇|女子|姑娘/.test(trimmedCl));
          localSubj = null;
          continue;
        }
      }
      const nextSubj = findNarrationSubject(cl, registry, localSubj, pronounCtx);
      if (!nextSubj) {
        localSubj = null;
        continue;
      }
      const isNamed = registry.namedIds.has(nextSubj);
      if (!isNamed && sentHasNamed) continue;
      if (isNamed) sentHasNamed = true;
      localSubj = nextSubj;
      recordPronounSubject(pronounCtx, localSubj, registry.femaleIdSet, registry.elderIdSet);
    }
    pronounCtx.prevSubject = localSubj;
    if (
      /(?:唤了一声|喊了一声|叫了一声|低低唤|开口道?|说了一句|回了一句|问道|答道|喝道|笑道|叹道)$/.test(
        sent.trim(),
      )
    ) {
      pronounCtx.prevSpeaker = localSubj;
    }
  }
}

interface RawExtractedTurn {
  sourceLine: number;
  paraIndex: number;
  speaker: string;
  rawText: string;
  charCount: number;
}

const MIN_TURN_HAN_CHARS = 10;
const MAX_PARAGRAPH_GAP = 2; // contiguous within a small paragraph window (<= 2 narration paragraphs between turns)
const MAX_TURNS_PER_BLOCK = 12;
const MIN_TURNS_PER_BLOCK = 3;
const MIN_DISTINCT_SPEAKERS = 2;

const STRONG_VOICE_MARKER_RE =
  /(?:老夫|老朽|老汉|贫道|老道|洒家|老叫花|老婆子|为师|弟子|晚辈|在下|本官|下官|老子|俺|俺们|周某|耿某|贺某|白某|严某|崔某|沙某|老僧|贫僧|奴婢|喽|旱鸭子|刨子|寿材|鲁班尺|水脚|湖丝|卦象|功德|药引|脉案|二哥|义父)/;

const FILLER_TIME_PLACE_RE =
  /^(?:明夜|今夜|明早|五更|三更|四更|子时|卯时|辰时|午时|申时|酉时|戌时|洛水|太行|西郊|城南|城西|城东|城北|平江|怀州|洛阳|燕京|大都|吴江|东山|伏牛)[^，。！？]{0,12}[！。]?$/;

const FILLER_COURTESY_RE =
  /^(?:心里有数|多谢|有劳|请起|不敢|无妨|不妨事|记下了|我知道|我晓得|正是|不错|好说|好罢|罢罢|且慢|住手|莫急|别急|走罢|快走|放心)[^。！？]{0,10}[。！？]?$/;

/**
 * Excludes voice-neutral functional filler turns from the blindtest denominator:
 * 1) < 10 Han chars (short prompts, exclamations, bare orders)
 * 2) 10-14 Han chars pure plot-advancing questions without voice/register markers
 * 3) 10-14 Han chars bare time/place labels or generic courtesy replies
 */
export function isLowSignalFillerTurn(text: string, charCount: number): boolean {
  const clean = text.trim();
  if (charCount < MIN_TURN_HAN_CHARS) return true;
  if (STRONG_VOICE_MARKER_RE.test(clean)) return false;
  if (charCount <= 14) {
    // Pure single-sentence plot-advancing question (e.g. 「后来怎地把你押上船了？」)
    if (/[？?]$/.test(clean) && !/[！!。]/.test(clean.slice(0, -1))) return true;
    // Bare time/place tag or courtesy reply
    if (FILLER_TIME_PLACE_RE.test(clean) || FILLER_COURTESY_RE.test(clean)) return true;
  }
  return false;
}

const UNLISTED_NPC_SPEAKER_RE =
  /(?:常大川|王奎|董彪|郭壮|刘栓|满仓|孙老头|孙驿丞|孙得禄|胡诚|萨都|萨大爷|老萨|刘老舵主|吴秉义|涂百川|张大河|吴守仓|陈柏|李谨|徐渊|陆老汉|老妇|老船夫|老船家|茶客|茶博士|掌柜|小二|书吏|番卫|护卫|差役|管事|船夫|船户|老兵|牌子头|狱卒|老卒|瘦汉|大汉|悍将|汉子|丫头|小厮|门房)[^。「」]{0,18}(?:道|问|笑|叹|喝|叫|答|回|喊|嚷|劝|接|斥|骂|告|引见|惊呼|低呼|急道|颤声|赔笑|插嘴)[^「]{0,4}$/;

const ADDRESSEE_TITLE_BLOCKLIST: Record<string, RegExp> = {
  耿山: /^(?:耿?百户|耿大哥|耿兄|耿兄弟)/,
  严修明: /^(?:严?山长|师父|严师父|二哥)/,
  祝烈: /^(?:义父|祝当家|祝大哥|祝前辈)/,
  贺重: /^(?:贺?师叔|贺前辈|贺兄弟)/,
  沈荇: /^(?:沈姑娘|沈当家|姑娘|阿荇|荇儿|荇妹)/,
  周衡: /^(?:周公子|周兄|周兄弟|周少侠|周师弟|周师兄|三师兄|衡哥)/,
  苏合: /^(?:苏合|苏兄弟|韩姑娘|青槐|青槐姐|青槐姐姐|苏书办)/,
  裴铮: /^(?:裴老丈|裴前辈|裴老)/,
};

function hasExclusiveSelfPronounMismatch(text: string, speaker: string): boolean {
  if (/老叫花/.test(text) && speaker !== '焦怀远') return true;
  if (/老婆子/.test(text) && speaker !== '薛素娘' && speaker !== '陆大娘') return true;
  if (/老朽/.test(text) && speaker !== '冯守拙' && speaker !== '裴铮') return true;
  if (/(?:^|[，。；：、\s])为师/.test(text) && speaker !== '严修明' && speaker !== '祁清岳') return true;
  if (/(?:^|[，。；：、\s])严某/.test(text) && speaker !== '严修明') return true;
  if (/(?:^|[，。；：、\s])贫道|老道/.test(text) && speaker !== '陈不归' && speaker !== '祁清岳') return true;
  if (/洒家/.test(text) && speaker !== '明觉') return true;
  if (/(?:^|[，。；：、\s])俺(?:们)?/.test(text) && ['耿山', '苏合', '周衡', '沈荇', '严修明', '宋致远'].includes(speaker)) return true;
  if (/(?:^|[，。；：、\s])老子/.test(text) && ['沈荇', '苏合', '周衡', '严修明', '宋致远', '许明昭'].includes(speaker)) return true;
  return false;
}

function countSubstantiveChars(text: string): number {
  return text.replace(/[\s，。！？、：；「」『』…—·,.\-!?]/g, '').length;
}

function buildSectionSettingLabel(sectionKey: string, blockNum: number, turnCount: number): string {
  const m = sectionKey.match(/vol(\d+)\/ch(\d+)-s(\d+)/);
  if (m) {
    return `第${Number(m[1])}册 第${Number(m[2])}回 第${Number(m[3])}节（连续对白段 #${blockNum}，共 ${turnCount} 轮）`;
  }
  return `${sectionKey}（连续对白段 #${blockNum}，共 ${turnCount} 轮）`;
}

function computeRichnessScore(
  turns: ExtractedTurn[],
  distinctSpeakers: string[],
  registry: CastRegistry,
): number {
  const avgChars =
    turns.reduce((sum, t) => sum + t.charCount, 0) / Math.max(1, turns.length);
  const coreCount = distinctSpeakers.filter((s) => registry.coreVoiceCast.has(s)).length;
  // Reward multi-speaker richness, balanced speaker distribution, core cast coverage, and substantive lines
  const counts = new Map<string, number>();
  for (const t of turns) counts.set(t.speaker, (counts.get(t.speaker) ?? 0) + 1);
  const minCount = Math.min(...counts.values());
  const balanceBonus = minCount >= 2 ? 15 : 0;

  return Math.round(
    (distinctSpeakers.length * 32 +
      Math.min(turns.length, 10) * 7 +
      Math.min(avgChars, 60) * 0.45 +
      coreCount * 14 +
      balanceBonus) *
      10,
  ) / 10;
}

function finalizeBlock(
  rawTurns: RawExtractedTurn[],
  fileRel: string,
  sectionKey: string,
  chapterKey: string,
  blockSeq: number,
  registry: CastRegistry,
): DialogueBlock | null {
  if (rawTurns.length < MIN_TURNS_PER_BLOCK) return null;
  const distinctSpeakers = [...new Set(rawTurns.map((t) => t.speaker))];
  if (distinctSpeakers.length < MIN_DISTINCT_SPEAKERS) return null;

  // Keep candidate pool crisp (2-5 speakers); if >5 in an edge case, keep the top 5 speakers' turns
  let chosenTurns = rawTurns;
  let speakers = distinctSpeakers;
  if (speakers.length > 5) {
    const freq = new Map<string, number>();
    for (const t of rawTurns) freq.set(t.speaker, (freq.get(t.speaker) ?? 0) + 1);
    const top5 = new Set(
      [...freq.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map((x) => x[0]),
    );
    chosenTurns = rawTurns.filter((t) => top5.has(t.speaker));
    speakers = [...new Set(chosenTurns.map((t) => t.speaker))];
    if (chosenTurns.length < MIN_TURNS_PER_BLOCK || speakers.length < MIN_DISTINCT_SPEAKERS) {
      return null;
    }
  }

  const blockId = `${sectionKey}#b${blockSeq}`;
  const turns: ExtractedTurn[] = chosenTurns.map((rt, idx) => ({
    turnIndex: idx + 1,
    sourceLine: rt.sourceLine,
    speaker: rt.speaker,
    rawText: rt.rawText,
    anonymizedText: anonymizeQuoteText(rt.rawText, speakers, registry),
    charCount: rt.charCount,
  }));

  const displayCandidates = speakers.map((s) => registry.displayNameByChar.get(s) ?? s);
  const shuffledCandidates = deterministicShuffle(displayCandidates, blockId);
  const sceneSetting = buildSectionSettingLabel(sectionKey, blockSeq, turns.length);
  const richnessScore = computeRichnessScore(turns, speakers, registry);

  const block: DialogueBlock = {
    blockId,
    chapter: chapterKey,
    section: sectionKey,
    file: fileRel,
    sceneSetting,
    startLine: turns[0]!.sourceLine,
    endLine: turns[turns.length - 1]!.sourceLine,
    speakers,
    shuffledCandidates,
    turns,
    richnessScore,
  };

  // Strict runtime guard: assert ZERO speaker-name leaks in anonymized body
  const leaks = findSpeakerNameLeaks(formatBlindtestBody(block), speakers, registry);
  if (leaks.length > 0) {
    throw new Error(`Anonymization leak detected in ${blockId}: ${leaks.join(', ')}`);
  }

  return block;
}

export function extractDialogueBlocksFromSection(
  fileRel: string,
  rawText: string,
  registry: CastRegistry,
): DialogueBlock[] {
  const secMatch = fileRel.match(/(vol\d+\/ch\d+-s\d+)/);
  const sectionKey = secMatch ? secMatch[1]! : fileRel.replace(/\.md$/, '');
  const chMatch = sectionKey.match(/(vol\d+\/ch\d+)/);
  const chapterKey = chMatch ? chMatch[1]! : sectionKey;

  const lines = rawText.split(/\r?\n/);
  const selfNameAliases = [...registry.namedAliases, ...registry.archAliases];
  const pronounCtx = createPronounContext();

  const blocks: DialogueBlock[] = [];
  let blockSeq = 0;
  let currentTurns: RawExtractedTurn[] = [];
  let lastTurnParaIdx = -999;
  let paraIndex = 0;

  const flushCurrent = () => {
    if (currentTurns.length >= MIN_TURNS_PER_BLOCK) {
      // Split overly long dialogue stretches cleanly into chunks of <= MAX_TURNS_PER_BLOCK
      for (let offset = 0; offset < currentTurns.length; offset += MAX_TURNS_PER_BLOCK) {
        let slice = currentTurns.slice(offset, offset + MAX_TURNS_PER_BLOCK);
        // Avoid leaving a tiny 1-2 turn tail when splitting
        if (
          currentTurns.length - (offset + MAX_TURNS_PER_BLOCK) > 0 &&
          currentTurns.length - (offset + MAX_TURNS_PER_BLOCK) < MIN_TURNS_PER_BLOCK
        ) {
          slice = currentTurns.slice(offset);
          offset = currentTurns.length;
        }
        const blk = finalizeBlock(
          slice,
          fileRel,
          sectionKey,
          chapterKey,
          blockSeq + 1,
          registry,
        );
        if (blk) {
          blockSeq++;
          blocks.push(blk);
        }
      }
    }
    currentTurns = [];
    lastTurnParaIdx = -999;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    const lineNo = i + 1;
    if (!line || line.startsWith('#')) continue;
    if (/^\*\s*\*\s*\*$/.test(line) || /^---+$/.test(line)) {
      flushCurrent();
      resetPronounContext(pronounCtx);
      continue;
    }

    paraIndex++;
    if (!/^(?:他|她|老人|老者|老汉|这人|那人|对方|「)/.test(line)) {
      pronounCtx.prevSubject = null;
    }

    const quoteRe = /「([^」]*)」/g;
    let cursor = 0;
    let m: RegExpExecArray | null;
    const rawMatches: Array<{ start: number; end: number; content: string }> = [];
    while ((m = quoteRe.exec(line)) !== null) {
      rawMatches.push({ start: m.index, end: m.index + m[0].length, content: m[1] ?? '' });
    }

    if (rawMatches.length === 0) {
      advanceNarrationContext(line, registry, pronounCtx);
      if (currentTurns.length > 0 && paraIndex - lastTurnParaIdx > MAX_PARAGRAPH_GAP) {
        flushCurrent();
      }
      continue;
    }

    // Collect spoken quotes in this paragraph, merging split quotes by the same speaker on the same paragraph
    const paraTurns: Array<{ speaker: string; text: string }> = [];

    for (let idx = 0; idx < rawMatches.length; idx++) {
      const q = rawMatches[idx]!;
      const before = line.slice(cursor, q.start);
      const fullBefore = line.slice(0, q.start);
      const after = line.slice(q.end, rawMatches[idx + 1]?.start ?? line.length);

      const preQuoteCtx: PronounContext = { ...pronounCtx };
      if (before) advanceNarrationContext(before, registry, pronounCtx);

      const endsWithColon = /[：:]\s*$/.test(before);
      const startsPara = q.start === 0 && (q.content.length >= 6 || /[，。！？]/.test(q.content));
      const continuesSpeech = q.start !== 0 && /[，,]\s*$/.test(before);
      const isQuotedTerm =
        !endsWithColon &&
        !startsPara &&
        (q.content.length <= 7 || /^(?:的一声|一声|二字|三字|四字)/.test(after));

      if (!isQuotedTerm && (endsWithColon || startsPara || continuesSpeech)) {
        const speakerFallback =
          /^(?:他|她|老人|老者|老汉|这人|那人)/.test(fullBefore.trim()) && preQuoteCtx.prevSubject
            ? preQuoteCtx.prevSubject
            : preQuoteCtx.prevSpeaker;

        let speaker: string | null =
          q.start === 0
            ? resolveSpeakerFromClause(
                after.split(/[。]/)[0] ?? after,
                registry.namedAliases,
                registry.archAliases,
                preQuoteCtx.prevSpeaker,
                registry.femaleAliases,
                preQuoteCtx,
                registry.elderIdSet,
              )
            : resolveSpeakerFromClause(
                continuesSpeech && !endsWithColon ? before : fullBefore,
                registry.namedAliases,
                registry.archAliases,
                speakerFallback,
                registry.femaleAliases,
                preQuoteCtx,
                registry.elderIdSet,
              );

        // Guard 1: If the immediate pre-quote narration explicitly names an unlisted NPC speaker, do NOT inherit prevSpeaker
        const immediatePre = (continuesSpeech && !endsWithColon ? before : fullBefore).split(/[。」！？]/).pop() ?? '';
        if (q.start > 0 && UNLISTED_NPC_SPEAKER_RE.test(immediatePre)) {
          speaker = null;
        }

        const selfNamed = selfNamedSpeaker(q.content, selfNameAliases);
        if (selfNamed) speaker = selfNamed;
        else if (speaker && speakerAddressedAtStart(q.content, speaker, registry.namedAliases)) {
          speaker = null;
        }

        // Guard 2: If quote opens by addressing `speaker`'s own title/rank, or uses another cast member's exclusive self-pronoun
        if (speaker) {
          const titleRe = ADDRESSEE_TITLE_BLOCKLIST[speaker];
          if (titleRe && titleRe.test(q.content.trim())) {
            speaker = null;
          } else if (hasExclusiveSelfPronounMismatch(q.content, speaker)) {
            speaker = null;
          }
        }

        pronounCtx.prevSpeaker = speaker;
        recordPronounSubject(pronounCtx, speaker, registry.femaleIdSet, registry.elderIdSet);

        if (speaker && registry.namedIds.has(speaker)) {
          const cleanSpeech = q.content.trim();
          const lastInPara = paraTurns[paraTurns.length - 1];
          if (lastInPara && lastInPara.speaker === speaker) {
            lastInPara.text = `${lastInPara.text}${cleanSpeech}`;
          } else {
            paraTurns.push({ speaker, text: cleanSpeech });
          }
        }
      }
      cursor = q.end;
    }

    const tail = line.slice(cursor);
    if (tail) advanceNarrationContext(tail, registry, pronounCtx);

    // Append substantive named turns from this paragraph into the current dialogue block
    let appended = false;
    for (const pt of paraTurns) {
      const charCount = countSubstantiveChars(pt.text);
      if (isLowSignalFillerTurn(pt.text, charCount)) continue;
      if (currentTurns.length > 0 && paraIndex - lastTurnParaIdx > MAX_PARAGRAPH_GAP) {
        flushCurrent();
      }
      currentTurns.push({
        sourceLine: lineNo,
        paraIndex,
        speaker: pt.speaker,
        rawText: pt.text,
        charCount,
      });
      lastTurnParaIdx = paraIndex;
      appended = true;
    }

    if (!appended && currentTurns.length > 0 && paraIndex - lastTurnParaIdx > MAX_PARAGRAPH_GAP) {
      flushCurrent();
    }
  }

  flushCurrent();
  return blocks;
}

/**
 * Selects blocks for full-book --llm scan:
 * If total blocks > 180, selects top 2 richest multi-speaker blocks per chapter (~100-120 blocks).
 */
export function selectBlocksForLLM(blocks: DialogueBlock[], maxThreshold = 180): DialogueBlock[] {
  if (blocks.length <= maxThreshold) return blocks;
  const byChapter = new Map<string, DialogueBlock[]>();
  for (const b of blocks) {
    const arr = byChapter.get(b.chapter) ?? [];
    arr.push(b);
    byChapter.set(b.chapter, arr);
  }
  const selected: DialogueBlock[] = [];
  for (const ch of [...byChapter.keys()].sort()) {
    const top2 = [...(byChapter.get(ch) ?? [])]
      .sort((a, b) => b.richnessScore - a.richnessScore)
      .slice(0, 2)
      .sort((a, b) => a.blockId.localeCompare(b.blockId));
    selected.push(...top2);
  }
  return selected;
}

// ==========================
// Scoring & Canonicalization
// ==========================

export function canonicalizeSpeakerGuess(
  rawGuess: string,
  candidateCharIds: string[],
  registry: CastRegistry,
): string | null {
  const cleaned = rawGuess.trim().replace(/[「」『』【】\s]/g, '');
  if (!cleaned) return null;

  // 1. Direct exact match against alias/display map
  const direct = registry.aliasToCanonical.get(cleaned);
  if (direct) return direct;

  // 2. Strip parenthetical notes e.g. "韩青槐（苏合）" -> check both parts
  const stripped = cleaned.replace(/[（(][^）)]*[）)]/g, '');
  const strippedHit = registry.aliasToCanonical.get(stripped);
  if (strippedHit) return strippedHit;

  // 3. Substring match against candidate speakers' canonical names & aliases
  for (const cid of candidateCharIds) {
    const disp = registry.displayNameByChar.get(cid) ?? cid;
    if (cleaned.includes(cid) || cleaned.includes(disp)) return cid;
    for (const a of registry.aliasesByChar.get(cid) ?? []) {
      if (a.length >= 2 && cleaned.includes(a)) return cid;
    }
  }
  return null;
}

export function scoreBlockPredictions(
  block: DialogueBlock,
  predictions: BlindPrediction[],
  registry: CastRegistry,
): {
  scored: ScoredTurnResult[];
  correctTurns: number;
  accuracyPct: number;
  highFlags: number;
  medFlags: number;
} {
  const byTurn = new Map<number, BlindPrediction>();
  for (let i = 0; i < predictions.length; i++) {
    const p = predictions[i];
    if (!p) continue;
    const ln = Number(p.line);
    if (ln >= 1 && ln <= block.turns.length && !byTurn.has(ln)) {
      byTurn.set(ln, p);
    } else {
      // Fallback: check if model returned original sourceLine instead of turnIndex
      const matchBySource = block.turns.find((t) => t.sourceLine === ln);
      if (matchBySource && !byTurn.has(matchBySource.turnIndex)) {
        byTurn.set(matchBySource.turnIndex, p);
      } else if (!byTurn.has(i + 1) && i + 1 <= block.turns.length) {
        byTurn.set(i + 1, p);
      }
    }
  }

  const scored: ScoredTurnResult[] = [];
  let correctTurns = 0;
  let highFlags = 0;
  let medFlags = 0;

  for (const t of block.turns) {
    const pred = byTurn.get(t.turnIndex);
    const guessedRaw = String(pred?.guessed_speaker ?? '').trim();
    const guessedCanonical = canonicalizeSpeakerGuess(guessedRaw, block.speakers, registry);
    const confidence = Math.max(0, Math.min(1, Number(pred?.confidence_0_to_1 ?? 0) || 0));
    const interchangeable = Boolean(pred?.interchangeable);
    const why = String(pred?.why ?? '').trim();
    const correct = guessedCanonical === t.speaker;

    let flag: 'PASS' | 'MED' | 'HIGH' = 'PASS';
    if (!correct) {
      flag = 'HIGH';
      highFlags++;
    } else if (interchangeable && confidence < 0.75) {
      flag = 'MED';
      medFlags++;
    }
    if (correct) correctTurns++;

    scored.push({
      turnIndex: t.turnIndex,
      sourceLine: t.sourceLine,
      groundTruth: t.speaker,
      groundTruthDisplay: registry.displayNameByChar.get(t.speaker) ?? t.speaker,
      guessedRaw,
      guessedCanonical,
      correct,
      confidence: Math.round(confidence * 100) / 100,
      interchangeable,
      why,
      flag,
      rawText: t.rawText,
      anonymizedText: t.anonymizedText,
    });
  }

  const accuracyPct = block.turns.length
    ? Math.round((correctTurns / block.turns.length) * 1000) / 10
    : 0;

  return { scored, correctTurns, accuracyPct, highFlags, medFlags };
}

export function aggregateCharacterStats(
  entries: BlockAuditEntry[],
  registry: CastRegistry,
): CharacterRecognitionStats[] {
  const acc = new Map<
    string,
    {
      total: number;
      correct: number;
      interchangeable: number;
      highFlags: number;
      medFlags: number;
      confSum: number;
      confusedWith: Record<string, number>;
    }
  >();

  for (const e of entries) {
    for (const t of e.turns) {
      let row = acc.get(t.groundTruth);
      if (!row) {
        row = {
          total: 0,
          correct: 0,
          interchangeable: 0,
          highFlags: 0,
          medFlags: 0,
          confSum: 0,
          confusedWith: {},
        };
        acc.set(t.groundTruth, row);
      }
      row.total++;
      if (t.correct) row.correct++;
      if (t.interchangeable) row.interchangeable++;
      if (t.flag === 'HIGH') row.highFlags++;
      if (t.flag === 'MED') row.medFlags++;
      row.confSum += t.confidence;
      if (!t.correct) {
        const wrongLabel = t.guessedCanonical
          ? registry.displayNameByChar.get(t.guessedCanonical) ?? t.guessedCanonical
          : t.guessedRaw || '未识别';
        row.confusedWith[wrongLabel] = (row.confusedWith[wrongLabel] ?? 0) + 1;
      }
    }
  }

  return [...acc.entries()]
    .map(([character, r]) => ({
      character,
      displayName: registry.displayNameByChar.get(character) ?? character,
      totalLines: r.total,
      correctLines: r.correct,
      accuracyPct: r.total ? Math.round((r.correct / r.total) * 1000) / 10 : 0,
      interchangeableLines: r.interchangeable,
      highFlags: r.highFlags,
      medFlags: r.medFlags,
      avgConfidence: r.total ? Math.round((r.confSum / r.total) * 100) / 100 : 0,
      confusedWith: r.confusedWith,
    }))
    .sort((a, b) => b.totalLines - a.totalLines);
}

// ==========================
// LLM Client & Prompts (--llm mode)
// ==========================

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '25', 10));

const CACHE_PATH = 'reports/voice-blindtest-cache.jsonl';
const OUT_JSON = 'reports/voice-blindtest.json';
const OUT_MD = 'reports/voice-blindtest.md';

function buildPassASystemPrompt(voiceBibleText: string): string {
  return `你是传统金庸式武侠长篇《河岳正气歌》的「遮名对白声纹盲测考官」。
你将收到一段已经彻底剥离人名、称谓与神态动作标签的纯对白（每轮用独立顺序编号 [L1] [说话人1]、[L2] [说话人2]… 标注，绝不暗示同人分组），以及打乱顺序的候选人物池。

你的唯一任务：严格依据以下《人物声线盲测圣经》，仅凭台词本身的句式长短、自称口癖、市井/书院/军旅/道门/佛门语域与思维惯性，盲猜每一轮（L1..LN）最可能出自候选人物池中的哪一位，并如实评估置信度与“可互换性”（interchangeable：这句台词若放到同场另一人嘴里是否也毫无违和感）。

=== 人物声线盲测圣经（style/motifs-and-voices.md） ===
${voiceBibleText}
=== 圣经结束 ===

### 盲测纪律
1. \`guessed_speaker\` 必须严格从【候选人物池】中挑选一位（原样填写候选池里的名字）。
2. 不要因为编号不同就强行轮换人物，也不要瞎猜；若台词平庸、换同场另一人说也毫无违和，请如实标 \`"interchangeable": true\` 并给出低置信度（如 0.35–0.65）。
3. \`why\` 用 15–45 字讲清你的声纹线索或为何觉得声线模糊。

【严格输出合法 JSON（不要 Markdown 代码块外多余文字）】：
{
  "predictions": [
    {
      "line": 1,
      "guessed_speaker": "候选池中人名",
      "confidence_0_to_1": 0.85,
      "interchangeable": false,
      "why": "短句军令腔、先看箭程退路，极贴合耿山"
    }
  ]
}`;
}

function buildPassBSystemPrompt(voiceBibleText: string): string {
  return `你是传统金庸式武侠长篇《河岳正气歌》的「人物声纹锐化精修编辑」。
刚才的遮名声纹盲测中，本场对白有若干句未能凭声线认出说话人（或声线趋同、可互换度过高）。
现在揭晓每句的真实说话人与原台词。请你**仅针对指定的待锐化行（flagged lines）**，在不改变剧情硬事实、不改动信息量、不违背元代 1303–1307 年背景与 3.0 内容红线的前提下，重写为「去人名也能一眼认出是谁在说话」的纯正金庸式台词！

=== 人物声线盲测圣经（style/motifs-and-voices.md） ===
${voiceBibleText}
=== 圣经结束 ===

### 3.0 绝对不可逾越的改写红线
1. **周衡**：清正工整、带北方书院礼数与实诚底气（危急转极短硬句，偶有市井机变），绝不喊「苍生/直脊梁/硬骨头/正气」大口号，不向元廷日常称「燕京」。
2. **沈荇**：清甜轻快、带太湖水乡灵气与暖侠巧思，大词换小事；绝不毒舌挖苦、绝不喊口号。
3. **耿山**：极简军令短句、河北糙劲，一律自称「我 / 耿某」，**严禁自称「俺」**，绝不掉书袋。
4. **韩青槐（苏合）**：极柔极轻、语速缓、越狠越淡，绝不喊复仇宣言。
5. **明觉**：粗豪实在、禅机俚语，**全书自称「洒家」，严禁「老衲」**。
6. **陈不归**：微醺诙谐、顺口道门闲话；**沙无尘**：极简冷峻、**严禁「有点意思」**。
7. **崔伯谦 / 郑思肖**：绝不称「大元/元廷/大都」，一律称「胡虏/燕京」或干支纪年。
8. 严禁明清穿帮词（进士、举人、巡抚、总督、银票、钱庄、锦衣卫）与现代网文翻译腔。
9. 保留原有字数体量（不可注水拉长），只改引号内台词正文，不加旁白标签。

【严格输出合法 JSON（不要 Markdown 代码块外多余文字）】：
{
  "rewrites": [
    {
      "line": 2,
      "rewrite": "改写后的纯台词正文（不含外层「」括号与说话人标签）",
      "note": "一句话说明注入了哪条招牌声纹特征（30字以内）"
    }
  ]
}`;
}

async function callDeepSeekJson(
  systemPrompt: string,
  userPrompt: string,
  label: string,
): Promise<{
  parsed: any;
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const effort = attempt === 1 ? REASONING_EFFORT : attempt === 2 ? 'low' : 'none';
    const useModel = attempt >= 3 ? 'deepseek-chat' : MODEL;
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(attempt === 1 ? 180_000 : 120_000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          model: useModel,
          ...(effort !== 'none' ? { reasoning_effort: effort } : {}),
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : {};
      }
      return {
        parsed,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        cache_hit_tokens: data?.usage?.prompt_cache_hit_tokens || 0,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed LLM call for ${label}: ${String(lastErr)}`);
}

async function auditBlockLLM(
  block: DialogueBlock,
  registry: CastRegistry,
  passASystemPrompt: string,
  passBSystemPrompt: string,
): Promise<BlockAuditEntry> {
  // Pass A: Blind Guess
  const passAUser = formatBlindtestUserPrompt(block);
  const resA = await callDeepSeekJson(passASystemPrompt, passAUser, `${block.blockId}:PassA`);
  const preds: BlindPrediction[] = Array.isArray(resA.parsed?.predictions)
    ? resA.parsed.predictions
    : [];
  const { scored, correctTurns, accuracyPct, highFlags, medFlags } = scoreBlockPredictions(
    block,
    preds,
    registry,
  );

  let promptTokens = resA.prompt_tokens;
  let completionTokens = resA.completion_tokens;
  let cacheHitTokens = resA.cache_hit_tokens;

  // Pass B: Voice Sharpening ONLY for flagged blur spots
  const flagged = scored.filter((s) => s.flag !== 'PASS');
  if (flagged.length > 0) {
    const contextLines = scored.map(
      (s) =>
        `[L${s.turnIndex} / 原文L${s.sourceLine}] ${s.groundTruthDisplay}${s.flag !== 'PASS' ? `【待锐化:${s.flag}｜盲猜误判为:${s.guessedRaw || '无'}(置信=${s.confidence})】` : ''}：「${s.rawText}」`,
    );
    const passBUser = [
      `【场次】${block.blockId}（${block.file}:L${block.startLine}–L${block.endLine}）`,
      `【揭晓真值之完整对白】`,
      ...contextLines,
      '',
      `请仅为标记【待锐化】的 ${flagged.length} 句（line=${flagged.map((f) => f.turnIndex).join(',')}）给出贴合人物招牌声纹、严守 3.0 红线的金庸式精修改写。`,
    ].join('\n');

    const resB = await callDeepSeekJson(passBSystemPrompt, passBUser, `${block.blockId}:PassB`);
    promptTokens += resB.prompt_tokens;
    completionTokens += resB.completion_tokens;
    cacheHitTokens += resB.cache_hit_tokens;

    const rewrites: Array<{ line: number; rewrite: string; note?: string }> = Array.isArray(
      resB.parsed?.rewrites,
    )
      ? resB.parsed.rewrites
      : [];
    for (const rw of rewrites) {
      const target = scored.find((s) => s.turnIndex === Number(rw.line) && s.flag !== 'PASS');
      if (target && typeof rw.rewrite === 'string' && rw.rewrite.trim()) {
        target.rewriteSuggestion = rw.rewrite.trim().replace(/^「|」$/g, '');
        target.rewriteNote = String(rw.note ?? '').trim();
      }
    }
  }

  return {
    blockId: block.blockId,
    chapter: block.chapter,
    section: block.section,
    file: block.file,
    startLine: block.startLine,
    endLine: block.endLine,
    candidates: block.shuffledCandidates,
    totalTurns: block.turns.length,
    correctTurns,
    accuracyPct,
    highFlags,
    medFlags,
    turns: scored,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    cache_hit_tokens: cacheHitTokens,
  };
}

// ==========================
// Report Writer (--llm mode)
// ==========================

function writeBlindtestReports(
  entries: BlockAuditEntry[],
  totalExtractedBlocks: number,
  totalExtractedLines: number,
  registry: CastRegistry,
): void {
  mkdirSync('reports', { recursive: true });
  const sorted = [...entries].sort((a, b) => a.blockId.localeCompare(b.blockId));

  const totalLines = sorted.reduce((s, e) => s + e.totalTurns, 0);
  const correctLines = sorted.reduce((s, e) => s + e.correctTurns, 0);
  const overallAccuracy = totalLines ? Math.round((correctLines / totalLines) * 1000) / 10 : 0;
  const highCount = sorted.reduce((s, e) => s + e.highFlags, 0);
  const medCount = sorted.reduce((s, e) => s + e.medFlags, 0);

  const totalPromptTok = sorted.reduce((s, e) => s + e.prompt_tokens, 0);
  const totalCompTok = sorted.reduce((s, e) => s + e.completion_tokens, 0);
  const totalCacheTok = sorted.reduce((s, e) => s + e.cache_hit_tokens, 0);

  const perCharacter = aggregateCharacterStats(sorted, registry);

  const byVolume: Record<
    string,
    { blocks: number; lines: number; correct: number; accuracyPct: number; HIGH: number; MED: number }
  > = {};
  for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    const ve = sorted.filter((e) => e.chapter.startsWith(`${vol}/`));
    const vl = ve.reduce((s, e) => s + e.totalTurns, 0);
    const vc = ve.reduce((s, e) => s + e.correctTurns, 0);
    byVolume[vol] = {
      blocks: ve.length,
      lines: vl,
      correct: vc,
      accuracyPct: vl ? Math.round((vc / vl) * 1000) / 10 : 0,
      HIGH: ve.reduce((s, e) => s + e.highFlags, 0),
      MED: ve.reduce((s, e) => s + e.medFlags, 0),
    };
  }

  writeFileSync(
    OUT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        model: MODEL,
        target_accuracy_pct: 75,
        blocks_extracted_total: totalExtractedBlocks,
        lines_extracted_total: totalExtractedLines,
        blocks_audited: sorted.length,
        lines_audited: totalLines,
        correct_lines: correctLines,
        overall_accuracy_pct: overallAccuracy,
        high_flags: highCount,
        med_flags: medCount,
        token_usage: {
          prompt_tokens: totalPromptTok,
          completion_tokens: totalCompTok,
          cache_hit_tokens: totalCacheTok,
        },
        by_volume: byVolume,
        per_character: perCharacter,
        blocks: sorted,
      },
      null,
      2,
    ),
  );

  const statusBadge = overallAccuracy >= 75 ? '达标 (≥75%)' : '低于基准 (<75%)';
  const md: string[] = [
    '# 《河岳正气歌》遮名对白「声纹盲测」全书审计报告',
    '',
    `> 盲测块数：**${sorted.length} 块**（全书共抽取 ${totalExtractedBlocks} 块 / ${totalExtractedLines} 句）｜实测台词：**${totalLines} 句**｜盲测命中：**${correctLines}/${totalLines}（${overallAccuracy}% · ${statusBadge}）**｜声纹模糊告警：\`HIGH=${highCount}\` / \`MED=${medCount}\``,
    '',
    '## 一、分册盲测辨识度总览',
    '',
    '| 分册 | 实测块数 | 实测句数 | 命中句数 | 盲测辨识率 | HIGH（盲猜失误） | MED（低置信趋同） |',
    '|---|---:|---:|---:|---:|---:|---:|',
  ];
  for (const [vol, st] of Object.entries(byVolume)) {
    md.push(
      `| **${vol.toUpperCase()}** | ${st.blocks} | ${st.lines} | ${st.correct} | ${st.accuracyPct}% | ${st.HIGH} | ${st.MED} |`,
    );
  }

  md.push(
    '',
    '## 二、逐角色遮名声纹辨识率排行',
    '',
    '| 人物 | 实测句数 | 盲猜命中 | 辨识率 | 可互换句数 | 均置信度 | 最常混淆对象 |',
    '|---|---:|---:|---:|---:|---:|---|',
  );
  for (const c of perCharacter) {
    const topConfused = Object.entries(c.confusedWith)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, cnt]) => `${name}(${cnt})`)
      .join('、');
    md.push(
      `| **${c.displayName}** | ${c.totalLines} | ${c.correctLines} | ${c.accuracyPct}% | ${c.interchangeableLines} | ${c.avgConfidence.toFixed(2)} | ${topConfused || '—'} |`,
    );
  }

  // Prioritized blur list: HIGH first (lowest accuracy / highest wrong confidence), then MED
  const allFlagged: Array<{ entry: BlockAuditEntry; turn: ScoredTurnResult }> = [];
  for (const e of sorted) {
    for (const t of e.turns) {
      if (t.flag !== 'PASS') allFlagged.push({ entry: e, turn: t });
    }
  }
  allFlagged.sort((a, b) => {
    if (a.turn.flag !== b.turn.flag) return a.turn.flag === 'HIGH' ? -1 : 1;
    if (a.turn.flag === 'HIGH') return b.turn.confidence - a.turn.confidence; // confident misattribution first
    return a.turn.confidence - b.turn.confidence; // lowest confidence MED first
  });

  md.push('', `## 三、声纹模糊句分级清单与锐化改写建议（共 ${allFlagged.length} 处）`, '');
  for (const { entry, turn } of allFlagged) {
    const guessDisp = turn.guessedCanonical
      ? registry.displayNameByChar.get(turn.guessedCanonical) ?? turn.guessedCanonical
      : turn.guessedRaw || '未识别';
    md.push(
      `- **[${turn.flag}]** \`${entry.file}:L${turn.sourceLine}\`（\`${entry.blockId}\` L${turn.turnIndex}｜真值：**${turn.groundTruthDisplay}** vs 盲猜：**${guessDisp}**｜置信=${turn.confidence}｜可互换=${turn.interchangeable ? '是' : '否'}）`,
      `  - 原文台词：「${turn.rawText}」`,
      `  - 盲测诊断：${turn.why || '声纹特征偏弱，易与同场人物混淆'}`,
    );
    if (turn.rewriteSuggestion) {
      md.push(
        `  - 锐化建议：「${turn.rewriteSuggestion}」${turn.rewriteNote ? `（${turn.rewriteNote}）` : ''}`,
      );
    }
  }

  writeFileSync(OUT_MD, md.join('\n') + '\n');
  console.log(
    `\nVOICE_BLINDTEST_DONE blocks=${sorted.length} lines=${totalLines} correct=${correctLines} accuracy=${overallAccuracy}% HIGH=${highCount} MED=${medCount} tokens=${totalPromptTok}+${totalCompTok} (cache_hit=${totalCacheTok})`,
  );
  console.log(`Wrote ${OUT_MD} & ${OUT_JSON}`);
}

// ==========================
// Self-Test Suite (--self-test)
// ==========================

function runSelfTest(registry: CastRegistry): boolean {
  const results: Array<{ name: string; ok: boolean; detail: string }> = [];

  // Test 1: Extract >=3-turn multi-speaker dialogue block, reject 1-speaker monologue & scene breaks
  const sampleSection = [
    '# 第三回 试剑雪夜（第一节）',
    '',
    '风雪紧了，檐下灯笼左右摇晃。',
    '',
    '周衡拱手微笑，朗声道：「晚辈周衡，敢问沈姑娘今夜为何独行湖畔？」',
    '',
    '沈荇弯起眼角笑道：「周公子真爱多管闲事，东山那几百口老小等着糙米下锅，我不走水路走哪儿？」',
    '',
    '屋角炭火啪地爆了一星。',
    '',
    '耿山按住九尺铁杆大枪，沉声道：「少废话。桥宽不过八尺，追兵半炷香便到，先退东渡口。」',
    '',
    '周衡神色一正，沉声道：「耿百户说得极是，咱们这便动身，莫教阿荇淋坏了身子。」',
    '',
    '* * *',
    '',
    '严修明独自立在窗前，低声叹道：「云台旧册绝不可落入鹰犬之手。」',
    '严修明又轻声道：「徒儿们今夜该已出谷了。」',
    '严修明微微摇头，自语道：「但愿天明前风雪小些。」',
  ].join('\n');

  const extracted = extractDialogueBlocksFromSection(
    'drafts/vol1/ch03-s01.md',
    sampleSection,
    registry,
  );
  const t1Ok =
    extracted.length === 1 &&
    extracted[0]!.turns.length === 4 &&
    extracted[0]!.speakers.length === 3 &&
    extracted[0]!.speakers.includes('周衡') &&
    extracted[0]!.speakers.includes('沈荇') &&
    extracted[0]!.speakers.includes('耿山');
  results.push({
    name: '1. 抽取 ≥3 轮多人物连续对白块并过滤单人独白与分节隔断',
    ok: t1Ok,
    detail: `blocks=${extracted.length}, turns=${extracted[0]?.turns.length ?? 0}, speakers=${extracted[0]?.speakers.join(',') ?? 'none'}`,
  });

  // Test 2: Anonymize speaker names + action tags into [说话人1]/[说话人2]... with per-line IDs and NO grouping hints
  const blk = extracted[0]!;
  const body = formatBlindtestBody(blk);
  const hasActionTagLeak =
    body.includes('拱手微笑') || body.includes('弯起眼角') || body.includes('按住九尺铁杆大枪');
  const hasPerLineTags =
    body.includes('[L1] [说话人1]：「') &&
    body.includes('[L2] [说话人2]：「') &&
    body.includes('[L3] [说话人3]：「') &&
    body.includes('[L4] [说话人4]：「');
  const t2Ok = !hasActionTagLeak && hasPerLineTags;
  results.push({
    name: '2. 剥离全部动作神态标签并生成无分组暗示的 [L1][说话人1]/[L2][说话人2] 盲测格式',
    ok: t2Ok,
    detail: `hasActionTagLeak=${hasActionTagLeak}, hasPerLineTags=${hasPerLineTags}`,
  });

  // Test 3: Verify ZERO speaker-name / alias leaks remain in anonymized prompt body
  const leaks = findSpeakerNameLeaks(body, blk.speakers, registry);
  const rawLeakCheck = ['周衡', '周公子', '沈荇', '沈姑娘', '阿荇', '耿山', '耿百户'].filter((w) =>
    body.includes(w),
  );
  const t3Ok = leaks.length === 0 && rawLeakCheck.length === 0 && body.includes('[某人]');
  results.push({
    name: '3. 严格零人名/别名/称谓泄漏校验（含自报姓名与互称称谓遮罩）',
    ok: t3Ok,
    detail: `leaks=${leaks.length}, rawLeakCheck=${rawLeakCheck.join(',') || 'NONE'}`,
  });

  // Test 4: Deterministic candidate pool shuffle preserves exact candidate set
  const shufA = deterministicShuffle(['周衡', '沈荇', '耿山', '陈不归'], 'vol1/ch03-s01#b1');
  const shufB = deterministicShuffle(['周衡', '沈荇', '耿山', '陈不归'], 'vol1/ch03-s01#b1');
  const t4Ok =
    JSON.stringify(shufA) === JSON.stringify(shufB) &&
    shufA.length === 4 &&
    new Set(shufA).size === 4;
  results.push({
    name: '4. 候选人物池确定性洗牌（不透漏出场顺序且可复现）',
    ok: t4Ok,
    detail: `shuffled=${shufA.join('、')}`,
  });

  // Test 5: Ground-truth vs blind guess scoring + alias canonicalization + HIGH/MED/PASS flagging
  const mockPreds: BlindPrediction[] = [
    { line: 1, guessed_speaker: '周衡', confidence_0_to_1: 0.9, interchangeable: false, why: '书院礼数' },
    { line: 2, guessed_speaker: '沈荇', confidence_0_to_1: 0.62, interchangeable: true, why: '略显平淡' },
    { line: 3, guessed_speaker: '周衡', confidence_0_to_1: 0.78, interchangeable: true, why: '误猜为周衡' },
    { line: 4, guessed_speaker: '周公子', confidence_0_to_1: 0.84, interchangeable: false, why: '别名归一测试' },
  ];
  const scoredRes = scoreBlockPredictions(blk, mockPreds, registry);
  const t5Ok =
    scoredRes.correctTurns === 3 &&
    scoredRes.accuracyPct === 75 &&
    scoredRes.highFlags === 1 &&
    scoredRes.medFlags === 1 &&
    scoredRes.scored[0]!.flag === 'PASS' &&
    scoredRes.scored[1]!.flag === 'MED' &&
    scoredRes.scored[2]!.flag === 'HIGH' &&
    scoredRes.scored[3]!.flag === 'PASS';
  results.push({
    name: '5. 本地真值评分、别名归一与 HIGH/MED/PASS 声纹模糊分级判定',
    ok: t5Ok,
    detail: `correct=${scoredRes.correctTurns}/4 (${scoredRes.accuracyPct}%), HIGH=${scoredRes.highFlags}, MED=${scoredRes.medFlags}`,
  });

  // Test 6: Same-paragraph split quotes by same speaker merge cleanly into 1 turn & 韩青槐/苏合 alias resolution
  const splitQuoteSec = [
    '韩青槐轻声道：「西边的风，吹不到我身上。」',
    '「放屁！」明觉大步跨过门槛，挠头骂道，「洒家不懂你们那些酸词，灶房里半包茴香豆到底谁顺走了？」',
    '陈不归晃着酒葫芦慢悠悠道：「道门讲究因果，半包豆子换你一顿清静，贫道岂不是亏大了？」',
    '苏合眼帘微垂，淡淡道：「二位若再吵嚷，外头巡夜的弓手可就要翻墙进院了。」',
  ].join('\n');
  const splitBlocks = extractDialogueBlocksFromSection(
    'drafts/vol2/ch15-s02.md',
    splitQuoteSec,
    registry,
  );
  const sb = splitBlocks[0];
  const suheCanon = canonicalizeSpeakerGuess('韩青槐', ['苏合', '明觉', '陈不归'], registry);
  const t6Ok =
    splitBlocks.length === 1 &&
    sb!.turns.length === 4 &&
    sb!.turns[1]!.speaker === '明觉' &&
    sb!.turns[1]!.rawText.includes('放屁') &&
    sb!.turns[1]!.rawText.includes('茴香豆') &&
    suheCanon === '苏合';
  results.push({
    name: '6. 同段拆句合并为单轮 + 韩青槐/苏合双向别名归一校验',
    ok: t6Ok,
    detail: `blocks=${splitBlocks.length}, turns=${sb?.turns.length ?? 0}, turn2Speaker=${sb?.turns[1]?.speaker ?? 'none'}, suheCanon=${suheCanon}`,
  });

  // Test 7: Courtesy names & surname-honorific vocatives (所南兄, 吕世伯) are masked with zero leaks
  const courtesySec = [
    '吕延年低声问道：「所南兄，今夜风声不对，那人真要单身闯寺？」',
    '郑思肖缓缓摇头：「他既铁了心去撞南墙，谁也拉不回。」',
    '林子敬急声道：「吕世伯，晚辈这就去河口截住那条船，报完信即刻回来。」',
  ].join('\n');
  const courtesyBlocks = extractDialogueBlocksFromSection(
    'drafts/vol1/ch01-s03.md',
    courtesySec,
    registry,
  );
  const cb = courtesyBlocks[0]!;
  const cbBody = formatBlindtestBody(cb);
  const cbLeaks = findSpeakerNameLeaks(cbBody, cb.speakers, registry);
  const t7Ok =
    courtesyBlocks.length === 1 &&
    cbLeaks.length === 0 &&
    !cbBody.includes('所南') &&
    !cbBody.includes('吕世伯');
  results.push({
    name: '7. 表字与姓氏敬称（所南兄/吕世伯）自动遮罩零泄漏校验',
    ok: t7Ok,
    detail: `leaks=${cbLeaks.length}, maskedPreview=${cb.turns[0]!.anonymizedText.slice(0, 22)}`,
  });

  let passed = 0;
  for (const r of results) {
    console.log(`  [${r.ok ? 'PASS' : 'FAIL'}] ${r.name} -> ${r.detail}`);
    if (r.ok) passed++;
  }
  console.log(`\nVOICE BLINDTEST SELF-TEST SUMMARY: ${passed}/${results.length} passed`);
  return passed === results.length;
}

// ==========================
// File Collection & Main CLI
// ==========================

function collectDraftSections(root: string): string[] {
  const files: string[] = [];
  for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    const dir = join(root, 'drafts', vol);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      if (/^ch\d\d-s\d\d\.md$/.test(f)) {
        files.push(join(dir, f));
      }
    }
  }
  return files;
}

async function main() {
  const root = resolve(import.meta.dir, '..');
  const state = JSON.parse(
    readFileSync(join(root, 'wiki', 'state', 'canon-state.json'), 'utf8'),
  ) as OocCanonState;
  const registry = buildCastRegistry(state);

  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    process.exit(runSelfTest(registry) ? 0 : 1);
  }

  const isLLM = args.includes('--llm');
  const fresh = args.includes('--fresh');

  const limitIdx = args.indexOf('--limit');
  const limitN =
    limitIdx >= 0 && args[limitIdx + 1]
      ? Math.max(1, parseInt(args[limitIdx + 1]!, 10) || 0)
      : 0;

  const chIdx = args.indexOf('--chapters');
  const chapterFilter =
    chIdx >= 0 && args[chIdx + 1]
      ? new Set(args[chIdx + 1]!.split(',').map((s) => s.trim()))
      : null;

  // Collect positional file arguments (excluding flag values)
  const flagValueIndices = new Set<number>();
  if (limitIdx >= 0) flagValueIndices.add(limitIdx + 1);
  if (chIdx >= 0) flagValueIndices.add(chIdx + 1);
  const posFiles = args.filter((a, idx) => !a.startsWith('--') && !flagValueIndices.has(idx));

  const targetFiles =
    posFiles.length > 0 ? posFiles.map((f) => resolve(root, f)) : collectDraftSections(root);

  const allBlocks: DialogueBlock[] = [];
  const chaptersSeen = new Set<string>();
  for (const fullPath of targetFiles) {
    if (!existsSync(fullPath)) continue;
    const rel = relative(root, fullPath).replace(/\\/g, '/');
    const content = readFileSync(fullPath, 'utf8');
    const blocks = extractDialogueBlocksFromSection(rel, content, registry);
    for (const b of blocks) {
      if (chapterFilter && !chapterFilter.has(b.chapter)) continue;
      allBlocks.push(b);
      chaptersSeen.add(b.chapter);
    }
  }

  const totalExtractedLines = allBlocks.reduce((s, b) => s + b.turns.length, 0);
  const selectedBlocks = selectBlocksForLLM(allBlocks, 180);
  const selectedLines = selectedBlocks.reduce((s, b) => s + b.turns.length, 0);

  if (!isLLM) {
    // Offline extractor mode: print summary, per-volume distribution, per-character coverage, and sample anonymized block
    const charTurns = new Map<string, { blocks: number; lines: number }>();
    for (const b of allBlocks) {
      const seenInBlock = new Set<string>();
      for (const t of b.turns) {
        const cur = charTurns.get(t.speaker) ?? { blocks: 0, lines: 0 };
        cur.lines++;
        if (!seenInBlock.has(t.speaker)) {
          cur.blocks++;
          seenInBlock.add(t.speaker);
        }
        charTurns.set(t.speaker, cur);
      }
    }

    const volCounts: Record<string, { blocks: number; lines: number }> = {};
    for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
      const vb = allBlocks.filter((b) => b.chapter.startsWith(`${vol}/`));
      volCounts[vol] = {
        blocks: vb.length,
        lines: vb.reduce((s, b) => s + b.turns.length, 0),
      };
    }

    console.log('=== 《河岳正气歌》遮名对白「声纹盲测」离线抽取汇总 ===');
    console.log(
      `扫描节数=${targetFiles.length} | 命中回次=${chaptersSeen.size}/60 | 抽取多人物对白块=${allBlocks.length} | 盲测总句数=${totalExtractedLines}`,
    );
    console.log(
      `--llm 精选策略（>180 块时每回取最丰富 Top 2 块）：将测试 ${selectedBlocks.length} 块 / ${selectedLines} 句`,
    );
    console.log('\n--- 分册分布 ---');
    for (const [vol, st] of Object.entries(volCounts)) {
      console.log(`  ${vol.toUpperCase()}: blocks=${st.blocks}, lines=${st.lines}`);
    }

    console.log('\n--- 具名角色对白覆盖度（全书盲测语料） ---');
    const rankedChars = [...charTurns.entries()].sort((a, b) => b[1].lines - a[1].lines);
    for (const [cid, st] of rankedChars) {
      const disp = registry.displayNameByChar.get(cid) ?? cid;
      console.log(
        `  ${disp.padEnd(10, '　')} | blocks=${String(st.blocks).padStart(3)} | lines=${String(st.lines).padStart(4)}`,
      );
    }

    if (selectedBlocks.length > 0) {
      const sample = selectedBlocks[0]!;
      console.log(`\n--- 匿名化盲测样例预览（${sample.blockId}，已通过零泄漏校验） ---`);
      console.log(formatBlindtestUserPrompt(sample));
    }

    console.log(
      `\nVOICE_BLINDTEST_OFFLINE files=${targetFiles.length} chapters=${chaptersSeen.size} blocks=${allBlocks.length} lines=${totalExtractedLines} llm_selected_blocks=${selectedBlocks.length} llm_selected_lines=${selectedLines} zero_leaks=OK`,
    );
    return;
  }

  // --llm mode
  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY for --llm mode');
    process.exit(1);
  }

  const voiceBibleText = readFileSync(join(root, 'style', 'motifs-and-voices.md'), 'utf8');
  const passASystemPrompt = buildPassASystemPrompt(voiceBibleText);
  const passBSystemPrompt = buildPassBSystemPrompt(voiceBibleText);

  mkdirSync(join(root, 'reports'), { recursive: true });
  const cacheAbs = join(root, CACHE_PATH);
  if (fresh && !chapterFilter && !limitN && existsSync(cacheAbs)) {
    unlinkSync(cacheAbs);
  }

  const cache = new Map<string, BlockAuditEntry>();
  if (existsSync(cacheAbs) && !fresh) {
    for (const ln of readFileSync(cacheAbs, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const entry = JSON.parse(ln) as BlockAuditEntry;
        if (entry.blockId) cache.set(entry.blockId, entry);
      } catch {
        // ignore truncated cache line
      }
    }
  }

  const runList = limitN > 0 ? selectedBlocks.slice(0, limitN) : selectedBlocks;
  const pending = runList.filter((b) => fresh || !cache.has(b.blockId));

  console.log(
    `Starting Voice Blindtest (--llm): selected=${runList.length} (from ${allBlocks.length} extracted), pending=${pending.length}, cached=${cache.size}, concurrency=${CONCURRENCY}, model=${MODEL}`,
  );

  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < pending.length) {
      const blk = pending[idx++]!;
      const entry = await auditBlockLLM(blk, registry, passASystemPrompt, passBSystemPrompt);
      cache.set(entry.blockId, entry);
      appendFileSync(cacheAbs, JSON.stringify(entry) + '\n');
      done++;
      console.log(
        `[${done}/${pending.length}] ${entry.blockId}: acc=${entry.accuracyPct}% (${entry.correctTurns}/${entry.totalTurns}) HIGH=${entry.highFlags} MED=${entry.medFlags} (tok=${entry.prompt_tokens}+${entry.completion_tokens})`,
      );
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, Math.max(1, pending.length)) }, () => worker()),
  );

  const reportEntries = runList
    .map((b) => cache.get(b.blockId))
    .filter((x): x is BlockAuditEntry => Boolean(x));
  writeBlindtestReports(reportEntries, allBlocks.length, totalExtractedLines, registry);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
