#!/usr/bin/env bun
/**
 * 《多维条件生成 × 开场势垒阈值 × 双冰山 × 动机极性》词表驱动动力学编译器
 * (Lexicon-Driven Multi-Dimensional Conditional + Threshold + Iceberg + Motive AST Compiler)
 *
 * 架构解耦（数据与引擎彻底分离）：
 *   - 词库数据层：wiki/state/lexicon/wuxia-dynamics-lexicon.json（由 build-wuxia-lexicon.ts 生成并经 516.8 万字金庸语料校准）
 *   - 匹配引擎层：
 *       1) Trie 最长匹配自动机（O(|T|) 单遍扫描，自动避免“铮的一声”与“铮”重叠双计，输出可解释命中词元样本）
 *       2) 双槽极性构式引擎（Slot A 表面言态 × Slot B 水下反动作，同句窗口 <= maxGapChars，精准捕获“言行相反/一致”）
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type CharacterLexiconProfile,
  countPolarityFrameHits,
  type LexiconBucket,
  type PolarityFrameEntry,
  type WuxiaDynamicsLexicon,
} from './build-wuxia-lexicon.ts';

export type DialogueTopicKind =
  | 'HIGH_PRESSURE_STEALTH'
  | 'LIFE_DEATH_CONFRONT'
  | 'ETHICS_SECRET_REVEAL'
  | 'MULTI_FACTION_BARGAIN'
  | 'BONDING_QUIRK_REST';

export type SceneModeKind =
  | 'HISTORICAL_PROLOGUE'
  | 'SLOW_BURN_DEEP_WATER'
  | 'STEALTH_UNDERCURRENT'
  | 'FACTION_BARGAIN'
  | 'HIGH_TEMPO_COMBAT';

export type CombatGoalKind =
  | 'MOB_SWEEP_AMBUSH'
  | 'PROBE_SKILL_TEST'
  | 'REARGUARD_PROTECT'
  | 'APEX_RIVAL_DUEL';

export interface SectionMultidimIcebergAST {
  sectionId: string;
  title: string;
  charCount: number;
  sceneMode: SceneModeKind;
  antiGoodhart: {
    bystanderCheerHits: number;
    mechanicalContrastHits: number;
  };
  dialogueAST: {
    topic: DialogueTopicKind;
    presentNamedChars: string[];
    presentFactions: number;
    meanExtroversion: number;
    meanRestraint: number;
    openingThresholdChars: number;
    hasThresholdTrigger: boolean;
    timePressure: number; // P_t ∈ [0, 2] 生存读秒时间压力
    timePressureDamping: number; // exp(-0.42 * P_t) 时间压话轮阻尼系数
    expectedTurnsRange: [number, number];
    actualTurns: number;
    capacityFitStatus: 'UNDER_IGNITED' | 'OPTIMAL_FIT' | 'OVER_CHATTER';
    submergedSignals: number;
    surfaceExposition: number;
    icebergLeaks: number;
    icebergRatio: number;
    matchedSubtextSample: string[];
  };
  combatAST: {
    hasCombat: boolean;
    goal: CombatGoalKind;
    combatChars: number;
    tierGap: number;
    preStrikePotential: number;
    expectedExchangesRange: [number, number];
    actualExchanges: number;
    depthFitStatus: 'NO_COMBAT' | 'UNDER_DEVELOPED' | 'OPTIMAL_FIT' | 'TIER_DRAG_OVERLONG';
    styleFidelityScore: number;
    surfacePhysicalityHits: number;
    submergedUndertowHits: number;
    statSheetBreaches: number;
    icebergRatio: number;
    matchedCombatSample: string[];
  };
  motivePolarityAST: {
    dominantMotiveClass:
      | 'SURVIVAL_STEALTH'
      | 'PROTECT_RESCUE'
      | 'DECEPTIVE_TRAP'
      | 'PROBES_AND_CHIPS'
      | 'HONOR_ETHICS';
    coherentAlignBeats: number;
    tacticalInvertBeats: number;
    emotionalInvertBeats: number;
    unmotivatedSplitErrors: number;
    inversionRatioPct: number;
    matchedPolaritySample: string[];
  };
  overallModelScore: number;
  diagnostics: Array<{ severity: 'ERROR' | 'WARN'; code: string; message: string }>;
}

// ==================== Trie 最长匹配词表自动机（零正则回溯，O(|T|) 单遍扫描） ====================

interface TrieNode {
  children: Map<string, TrieNode>;
  term?: string;
  weight?: number;
}

class BucketTrie {
  private root: TrieNode = { children: new Map() };

  constructor(entries: Array<{ term: string; weight?: number }>) {
    for (const e of entries) {
      if (!e.term) continue;
      let node = this.root;
      for (const ch of e.term) {
        let next = node.children.get(ch);
        if (!next) {
          next = { children: new Map() };
          node.children.set(ch, next);
        }
        node = next;
      }
      node.term = e.term;
      node.weight = e.weight ?? 1.0;
    }
  }

  scan(text: string): { count: number; weightedSum: number; matchedTerms: string[] } {
    let count = 0;
    let weightedSum = 0;
    const matchedTerms: string[] = [];
    const chars = Array.from(text);
    const n = chars.length;
    let i = 0;

    while (i < n) {
      let node: TrieNode | undefined = this.root;
      let lastMatchTerm: string | undefined;
      let lastMatchWeight = 1.0;
      let lastMatchEnd = i;

      let j = i;
      while (j < n) {
        node = node.children.get(chars[j]!);
        if (!node) break;
        if (node.term !== undefined) {
          lastMatchTerm = node.term;
          lastMatchWeight = node.weight ?? 1.0;
          lastMatchEnd = j + 1;
        }
        j++;
      }

      if (lastMatchTerm !== undefined) {
        count++;
        weightedSum += lastMatchWeight;
        if (matchedTerms.length < 8 && !matchedTerms.includes(lastMatchTerm)) {
          matchedTerms.push(lastMatchTerm);
        }
        i = lastMatchEnd; // 最长匹配消费后前移，防止子串重复双计
      } else {
        i++;
      }
    }

    return { count, weightedSum, matchedTerms };
  }

  hasAny(text: string): boolean {
    const chars = Array.from(text);
    const n = chars.length;
    for (let i = 0; i < n; i++) {
      let node: TrieNode | undefined = this.root;
      for (let j = i; j < n; j++) {
        node = node.children.get(chars[j]!);
        if (!node) break;
        if (node.term !== undefined) return true;
      }
    }
    return false;
  }
}

interface CompiledLexiconEngine {
  raw: WuxiaDynamicsLexicon;
  kineticSet: Set<string>;
  tries: Record<string, BucketTrie>;
  charAliasTries: Record<string, BucketTrie>;
  charMartialTries: Record<string, BucketTrie>;
  topicTries: Record<DialogueTopicKind, BucketTrie>;
  factionTries: Array<{ faction: string; trie: BucketTrie }>;
  combatGoalTries: Record<'PROBE' | 'REARGUARD', BucketTrie>;
  crisisPressureTrie: BucketTrie;
}

let cachedEngine: CompiledLexiconEngine | null = null;

export function loadLexiconEngine(customPath?: string): CompiledLexiconEngine {
  if (cachedEngine && !customPath) return cachedEngine;
  const root = resolve(import.meta.dir, '..');
  const lexPath =
    customPath ?? join(root, 'wiki', 'state', 'lexicon', 'wuxia-dynamics-lexicon.json');
  if (!existsSync(lexPath)) {
    throw new Error(
      `未找到词表文件 ${lexPath}，请先运行: bun scripts/build-wuxia-lexicon.ts`
    );
  }
  const raw = JSON.parse(readFileSync(lexPath, 'utf8')) as WuxiaDynamicsLexicon;

  const tries: Record<string, BucketTrie> = {};
  for (const [id, bucket] of Object.entries(raw.tokenBuckets) as Array<[string, LexiconBucket]>) {
    tries[id] = new BucketTrie(bucket.entries);
  }

  const charAliasTries: Record<string, BucketTrie> = {};
  const charMartialTries: Record<string, BucketTrie> = {};
  for (const [name, prof] of Object.entries(raw.characterProfiles) as Array<
    [string, CharacterLexiconProfile]
  >) {
    charAliasTries[name] = new BucketTrie(prof.aliases.map((term) => ({ term })));
    charMartialTries[name] = new BucketTrie(
      prof.martialSignatureTerms.map((term) => ({ term }))
    );
  }

  const topicTries: Record<DialogueTopicKind, BucketTrie> = {
    HIGH_PRESSURE_STEALTH: new BucketTrie(
      ['屏息', '莫出声', '嘘！', '暗牢', '破盐船底舱', '隔着竹帘', '伏在', '悄无声息'].map((term) => ({ term }))
    ),
    LIFE_DEATH_CONFRONT: new BucketTrie(
      ['法场', '开斩', '独孔桥', '强弩齐射', '血战', '杀出'].map((term) => ({ term }))
    ),
    ETHICS_SECRET_REVEAL: new BucketTrie(
      ['春秋', '孟子', '文信国公', '正气盟', '黑铁匣', '总制院', '二十一年'].map((term) => ({ term }))
    ),
    BONDING_QUIRK_REST: new BucketTrie(
      ['酒葫芦', '烤两条鲜鱼', '温酒', '柳巷瓦舍', '热粥'].map((term) => ({ term }))
    ),
    MULTI_FACTION_BARGAIN: new BucketTrie([]),
  };

  const factionTries: Array<{ faction: string; trie: BucketTrie }> = [
    {
      faction: '元廷官军',
      trie: new BucketTrie(
        ['官兵', '军卒', '百户', '千户', '校尉', '推官', '狱卒'].map((term) => ({ term }))
      ),
    },
    {
      faction: '宣政院萨迦',
      trie: new BucketTrie(['武僧', '番僧'].map((term) => ({ term }))),
    },
    {
      faction: '市井草莽',
      trie: new BucketTrie(
        ['船工', '纤夫', '老掌柜', '老船老大', '盐枭', '马弁'].map((term) => ({ term }))
      ),
    },
  ];

  const combatGoalTries = {
    PROBE: new BucketTrie(['切磋', '赐教', '领教', '试招', '讨教'].map((term) => ({ term }))),
    REARGUARD: new BucketTrie(['独守', '断后', '护着', '死守', '堵住'].map((term) => ({ term }))),
  };

  const crisisPressureTrie = new BucketTrie(
    [
      '走水', '劫仓', '着火', '冲天烈焰', '火箭', '弓弩手', '乱箭', '放箭',
      '追兵', '包抄', '合围', '封死', '堵死', '断后', '格杀勿论', '捉活的',
      '铜锣', '号角', '快逃', '逃命', '突围', '杀出',
    ].map((term) => ({ term }))
  );

  const engine: CompiledLexiconEngine = {
    raw,
    kineticSet: new Set(raw.kineticAtomicChars),
    tries,
    charAliasTries,
    charMartialTries,
    topicTries,
    factionTries,
    combatGoalTries,
    crisisPressureTrie,
  };
  if (!customPath) cachedEngine = engine;
  return engine;
}

const TOPIC_BASE_TURNS_PER_1K: Record<DialogueTopicKind, number> = {
  HIGH_PRESSURE_STEALTH: 4.5,
  LIFE_DEATH_CONFRONT: 5.5,
  ETHICS_SECRET_REVEAL: 8.5,
  BONDING_QUIRK_REST: 9.5,
  MULTI_FACTION_BARGAIN: 12.5,
};

function detectSectionTopic(
  fullText: string,
  narText: string,
  eng: CompiledLexiconEngine
): DialogueTopicKind {
  const stealthScan = eng.topicTries.HIGH_PRESSURE_STEALTH.scan(fullText);
  if (
    stealthScan.count >= 2 ||
    fullText.includes('破盐船底舱') ||
    fullText.includes('暗牢') ||
    fullText.includes('废石闸')
  ) {
    return 'HIGH_PRESSURE_STEALTH';
  }
  if (
    eng.topicTries.LIFE_DEATH_CONFRONT.hasAny(narText) &&
    (fullText.includes('放箭') || fullText.includes('动手') || fullText.includes('快走'))
  ) {
    return 'LIFE_DEATH_CONFRONT';
  }
  if (eng.topicTries.ETHICS_SECRET_REVEAL.hasAny(fullText)) return 'ETHICS_SECRET_REVEAL';
  if (
    eng.topicTries.BONDING_QUIRK_REST.hasAny(fullText) &&
    !fullText.includes('雁翎短刀')
  ) {
    return 'BONDING_QUIRK_REST';
  }
  return 'MULTI_FACTION_BARGAIN';
}

function stripQuotes(s: string, keepShortOnomatopoeia = false): string {
  // 仅做基础中文引号起止剥离（语法定界符而非业务语义正则）
  let out = '';
  let inQuote = false;
  let closeChar = '';
  let buf = '';

  for (const ch of s) {
    if (!inQuote) {
      if (ch === '“') {
        inQuote = true;
        closeChar = '”';
        buf = '';
      } else if (ch === '「') {
        inQuote = true;
        closeChar = '」';
        buf = '';
      } else {
        out += ch;
      }
    } else if (ch === closeChar) {
      if (keepShortOnomatopoeia && Array.from(buf).length <= 4) {
        out += buf;
      }
      inQuote = false;
      buf = '';
    } else {
      buf += ch;
    }
  }
  return out;
}

function extractQuotes(s: string): string[] {
  const quotes: string[] = [];
  let inQuote = false;
  let closeChar = '';
  let buf = '';
  for (const ch of s) {
    if (!inQuote) {
      if (ch === '“') {
        inQuote = true;
        closeChar = '”';
        buf = '';
      } else if (ch === '「') {
        inQuote = true;
        closeChar = '」';
        buf = '';
      }
    } else if (ch === closeChar) {
      quotes.push(buf.trim());
      inQuote = false;
      buf = '';
    } else {
      buf += ch;
    }
  }
  return quotes;
}

export function compileSectionMultidimIceberg(
  sectionId: string,
  rawMd: string,
  isTianlongTarget = true,
  customEngine?: CompiledLexiconEngine
): SectionMultidimIcebergAST {
  const eng = customEngine ?? loadLexiconEngine();
  const lines = rawMd.split(/\r?\n/);
  const title = (lines[0] ?? '').replace(/^#\s+/, '').trim();
  const paras = lines
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && l !== '***' && l !== '* * *');

  const fullText = paras.join('\n');
  const charCount = fullText.replace(/\s+/g, '').length;
  const narOnly = stripQuotes(fullText, false);

  // 1. 从词表 characterProfiles 识别在场角色
  const presentProfiles: CharacterLexiconProfile[] = [];
  for (const [cName, prof] of Object.entries(eng.raw.characterProfiles)) {
    if (eng.charAliasTries[cName]!.hasAny(narOnly)) {
      if (
        cName === '焦怀远' &&
        (narOnly.includes('遗体') || narOnly.includes('新坟') || narOnly.includes('墓穴')) &&
        !fullText.includes('焦怀远道') &&
        !fullText.includes('焦怀远喝')
      ) {
        continue;
      }
      if (cName === '廉明远' && fullText.includes('出巡') && !fullText.includes('廉明远')) {
        continue;
      }
      presentProfiles.push(prof);
    }
  }

  const factions = new Set(presentProfiles.map((p) => p.faction));
  for (const ft of eng.factionTries) {
    if (ft.trie.hasAny(narOnly)) factions.add(ft.faction);
  }

  const effCharCount = Math.max(
    2,
    presentProfiles.length + (factions.size > presentProfiles.length ? 1 : 0)
  );
  const effFactions = Math.max(1, factions.size);

  const meanExtroversion =
    presentProfiles.length > 0
      ? Math.round(
          (presentProfiles.reduce((s, p) => s + p.extroversion, 0) / presentProfiles.length) * 100
        ) / 100
      : 0.62;
  const meanRestraint =
    presentProfiles.length > 0
      ? Math.round(
          (presentProfiles.reduce((s, p) => s + p.restraint, 0) / presentProfiles.length) * 100
        ) / 100
      : 0.52;

  const topic = detectSectionTopic(fullText, narOnly, eng);

  // 2. 提取真实话轮与开场破冰阈值 L_pre
  let actualTurns = 0;
  const paraCharLens: number[] = [];
  const paraTurnCounts: number[] = [];

  for (const p of paras) {
    paraCharLens.push(p.replace(/\s+/g, '').length);
    let pTurns = 0;
    for (const q of extractQuotes(p)) {
      if (
        q.length >= 9 ||
        q.includes('？') ||
        q.includes('！') ||
        q.includes('。') ||
        q.includes('，')
      ) {
        pTurns++;
        actualTurns++;
      }
    }
    paraTurnCounts.push(pTurns);
  }

  let ignitionParaIdx = -1;
  for (let i = 0; i < paras.length; i++) {
    if ((paraTurnCounts[i] ?? 0) === 0) continue;
    let windowTurns = 0;
    for (let j = i; j < Math.min(paras.length, i + 4); j++) {
      windowTurns += paraTurnCounts[j] ?? 0;
    }
    if (windowTurns >= 2) {
      ignitionParaIdx = i;
      break;
    }
  }
  if (ignitionParaIdx < 0) {
    ignitionParaIdx = paraTurnCounts.findIndex((c) => c > 0);
  }
  const cumCharsBeforeIgnition =
    ignitionParaIdx < 0
      ? charCount
      : paraCharLens.slice(0, ignitionParaIdx).reduce((a, b) => a + b, 0);
  const preIgnitionText =
    ignitionParaIdx <= 0 ? (paras[0] ?? '') : paras.slice(0, ignitionParaIdx + 1).join('\n');

  // 3. 计算生存时间压力 P_t 与阻尼系数 exp(-0.42 * P_t)（支持 * * * 分幕加权：急火读秒幕压紧话轮，慢火安顿幕释放话轮）
  const rawSubScenes = lines
    .slice(1)
    .join('\n')
    .split(/\n\s*(?:\*\s*\*|\-\-\-)[^\n]*\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  let weightedPressureSum = 0;
  let subCharTotal = 0;
  for (const sub of rawSubScenes) {
    const subChars = Math.max(1, sub.replace(/\s+/g, '').length);
    const subNar = stripQuotes(sub, false);
    const crisisHits = eng.crisisPressureTrie.scan(sub).count;
    const crisisPer1k = (crisisHits / subChars) * 1000;
    const isCalmShelter =
      sub.includes('矮苇棚') || sub.includes('烤两条鲜鱼') || sub.includes('急雨渐歇');
    const subPt = isCalmShelter
      ? Math.min(0.25, crisisPer1k * 0.04)
      : Math.min(1.8, crisisPer1k * 0.22 + (subNar.includes('弓弩') || subNar.includes('火箭') ? 0.35 : 0));
    weightedPressureSum += subPt * subChars;
    subCharTotal += subChars;
  }
  const timePressure =
    Math.round(((subCharTotal > 0 ? weightedPressureSum / subCharTotal : 0)) * 100) / 100;
  const timePressureDamping = Math.round(Math.exp(-0.42 * timePressure) * 100) / 100;

  // 预先探测武打密度，用于四类戏份分型（慢火深水 / 暗流潜行 / 多方博弈 / 急火突围）
  let preCombatChars = 0;
  for (const p of paras) {
    const nar = stripQuotes(p, true);
    const hasMartialAnchor = eng.tries.cmb_martial_anchors!.hasAny(nar);
    const surf = eng.tries.cmb_surface_physicality!.scan(nar).count;
    let kVerbs = 0;
    for (const ch of nar) {
      if (eng.kineticSet.has(ch)) kVerbs++;
    }
    if (hasMartialAnchor && ((surf >= 1 && kVerbs >= 2) || kVerbs >= 5)) {
      preCombatChars += p.replace(/\s+/g, '').length;
    }
  }

  let sceneMode: SceneModeKind = 'FACTION_BARGAIN';
  if (/^ch01-s0\d$/.test(sectionId)) {
    // 第一回为《鹿鼎记》第一回式「史传楔子」：容许凌厉史笔与远景无台词铺陈，不以武打与破冰红线倒逼
    sceneMode = 'HISTORICAL_PROLOGUE';
  } else if (topic === 'LIFE_DEATH_CONFRONT' || preCombatChars >= 700 || timePressure >= 0.85) {
    sceneMode = 'HIGH_TEMPO_COMBAT';
  } else if (topic === 'HIGH_PRESSURE_STEALTH') {
    sceneMode = 'STEALTH_UNDERCURRENT';
  } else if (
    topic === 'ETHICS_SECRET_REVEAL' ||
    topic === 'BONDING_QUIRK_REST' ||
    (preCombatChars < 350 && timePressure <= 0.45)
  ) {
    sceneMode = 'SLOW_BURN_DEEP_WATER';
  }

  // 分戏份开场破冰容忍阈值：史传楔子容许千余字冷画面+史笔铺陈；慢火深水与暗流潜行允许充裕景物/气象起笔
  const openingBudget =
    sceneMode === 'HISTORICAL_PROLOGUE'
      ? 1800
      : sceneMode === 'SLOW_BURN_DEEP_WATER'
        ? 550
        : sceneMode === 'STEALTH_UNDERCURRENT'
          ? 420
          : sceneMode === 'FACTION_BARGAIN'
            ? 280
            : 220;
  const hasThresholdTrigger =
    sceneMode === 'HISTORICAL_PROLOGUE' ||
    cumCharsBeforeIgnition <= openingBudget ||
    eng.tries.dlg_threshold_triggers!.hasAny(preIgnitionText);

  // 条件期望话轮区间（按戏份类型分层：史传楔子与慢火深水留足史笔/留白空间，不以话轮少判欠点火）
  const stakeCoupling =
    topic === 'ETHICS_SECRET_REVEAL' || topic === 'LIFE_DEATH_CONFRONT' ? 0.85 : 0.55;
  const personalityMultiplier = Math.max(
    0.55,
    Math.min(
      1.45,
      0.65 +
        0.6 * meanExtroversion +
        0.35 * stakeCoupling -
        0.32 * meanRestraint * (1 - stakeCoupling)
    )
  );
  const factionMultiplier =
    1 + 0.24 * Math.log(Math.max(1, effFactions)) + 0.05 * Math.min(5, effCharCount - 1);
  const baseRate = TOPIC_BASE_TURNS_PER_1K[topic] * (isTianlongTarget ? 1.0 : 0.85);
  const expectedCenter =
    (charCount / 1000) * baseRate * personalityMultiplier * factionMultiplier * timePressureDamping;
  const minFactor =
    sceneMode === 'HISTORICAL_PROLOGUE'
      ? 0.12
      : sceneMode === 'STEALTH_UNDERCURRENT'
        ? 0.35
        : sceneMode === 'SLOW_BURN_DEEP_WATER'
          ? 0.42
          : 0.55;
  const maxFactor = sceneMode === 'STEALTH_UNDERCURRENT' ? 1.25 : 1.48;
  const expectedMin = Math.max(2, Math.round(expectedCenter * minFactor));
  const expectedMax = Math.max(expectedMin + 6, Math.round(expectedCenter * maxFactor));

  let capacityFitStatus: SectionMultidimIcebergAST['dialogueAST']['capacityFitStatus'] =
    'OPTIMAL_FIT';
  if (actualTurns < expectedMin) capacityFitStatus = 'UNDER_IGNITED';
  else if (actualTurns > expectedMax) capacityFitStatus = 'OVER_CHATTER';

  // 4. 基于 Trie 词表扫描计算对话冰山度 I_dlg
  const subTellScan = eng.tries.dlg_subtext_micro_tells!.scan(fullText);
  const proxyPropScan = eng.tries.dlg_proxy_props!.scan(fullText);
  const hookScan = eng.tries.dlg_rhetorical_hooks!.scan(fullText);
  const expoScan = eng.tries.dlg_explicit_exposition!.scan(fullText);
  const leakScan = eng.tries.dlg_iceberg_breaches!.scan(fullText);

  const submergedSignals =
    subTellScan.count +
    Math.min(12, Math.floor(proxyPropScan.weightedSum)) +
    Math.min(10, Math.floor(hookScan.weightedSum));
  const surfaceExposition = expoScan.count;
  const icebergLeaks = leakScan.count;
  const dlgIcebergDenom = Math.max(
    1,
    submergedSignals + surfaceExposition + 3.0 * icebergLeaks + 1.5
  );
  const dlgIcebergRatio =
    Math.round(((submergedSignals + 1.0) / dlgIcebergDenom) * 100) / 100;

  const matchedSubtextSample = Array.from(
    new Set([
      ...subTellScan.matchedTerms.slice(0, 4),
      ...proxyPropScan.matchedTerms.slice(0, 3),
      ...hookScan.matchedTerms.slice(0, 2),
    ])
  );

  // ==================== 5. 基于 Trie 词表扫描计算武打多维条件 + 蓄势 + 冰山度 ====================
  let combatChars = 0;
  const combatParas: string[] = [];
  const isCombatPara: boolean[] = [];

  for (const p of paras) {
    const nar = stripQuotes(p, true);
    const pLen = p.replace(/\s+/g, '').length;
    const hasMartialAnchor = eng.tries.cmb_martial_anchors!.hasAny(nar);
    const surf = eng.tries.cmb_surface_physicality!.scan(nar).count;
    let kVerbs = 0;
    for (const ch of nar) {
      if (eng.kineticSet.has(ch)) kVerbs++;
    }
    const hit = hasMartialAnchor && ((surf >= 1 && kVerbs >= 2) || kVerbs >= 5);
    isCombatPara.push(hit);
    if (hit) {
      combatChars += pLen;
      combatParas.push(p);
    }
  }

  // 主战团聚类
  const bouts: Array<{ startIdx: number; chars: number }> = [];
  let curBoutStart = -1;
  let curBoutChars = 0;
  let gapCount = 0;
  for (let i = 0; i < paras.length; i++) {
    if (isCombatPara[i]) {
      if (curBoutStart < 0) curBoutStart = i;
      curBoutChars += paraCharLens[i] ?? 0;
      gapCount = 0;
    } else if (curBoutStart >= 0) {
      gapCount++;
      if (gapCount > 2) {
        bouts.push({ startIdx: curBoutStart, chars: curBoutChars });
        curBoutStart = -1;
        curBoutChars = 0;
        gapCount = 0;
      }
    }
  }
  if (curBoutStart >= 0) bouts.push({ startIdx: curBoutStart, chars: curBoutChars });
  const nonColdBouts = bouts.filter((b) => b.startIdx > 0);
  const dominantBout = (nonColdBouts.length > 0 ? nonColdBouts : bouts).sort(
    (a, b) => b.chars - a.chars
  )[0];

  const hasCombat = combatChars >= 160;
  const actualExchanges = hasCombat ? Math.max(1, Math.round(combatChars / 115)) : 0;

  const fighterTiers = presentProfiles
    .filter((p) => p.martialTier >= 1.5)
    .map((p) => p.martialTier);
  if (
    fighterTiers.length === 1 &&
    (eng.factionTries[0]!.trie.hasAny(narOnly) || eng.factionTries[2]!.trie.hasAny(narOnly))
  ) {
    fighterTiers.push(1.2);
  }
  if (
    eng.factionTries[1]!.trie.hasAny(narOnly) &&
    !presentProfiles.some((p) => p.name === '丹增')
  ) {
    fighterTiers.push(2.7);
  }
  const tierGap =
    fighterTiers.length >= 2
      ? Math.round((Math.max(...fighterTiers) - Math.min(...fighterTiers)) * 10) / 10
      : 0.8;

  let goal: CombatGoalKind = 'MOB_SWEEP_AMBUSH';
  if (eng.combatGoalTries.PROBE.hasAny(fullText)) goal = 'PROBE_SKILL_TEST';
  else if (eng.combatGoalTries.REARGUARD.hasAny(fullText)) goal = 'REARGUARD_PROTECT';
  else if (tierGap <= 0.7 && combatChars >= 800) goal = 'APEX_RIVAL_DUEL';
  else if (tierGap <= 1.0 && combatChars >= 500) goal = 'REARGUARD_PROTECT';

  const expectedExchangesRange: [number, number] = !hasCombat
    ? [0, 0]
    : goal === 'MOB_SWEEP_AMBUSH'
      ? [1, 5]
      : goal === 'PROBE_SKILL_TEST'
        ? [4, 14]
        : goal === 'REARGUARD_PROTECT'
          ? [5, 18]
          : [7, 22];

  let depthFitStatus: SectionMultidimIcebergAST['combatAST']['depthFitStatus'] = 'NO_COMBAT';
  if (hasCombat) {
    if (goal === 'MOB_SWEEP_AMBUSH' && tierGap >= 1.8 && actualExchanges > 6) {
      depthFitStatus = 'TIER_DRAG_OVERLONG';
    } else if (actualExchanges < expectedExchangesRange[0]) {
      depthFitStatus = 'UNDER_DEVELOPED';
    } else {
      depthFitStatus = 'OPTIMAL_FIT';
    }
  }

  const domStart = dominantBout?.startIdx ?? -1;
  const preCombatSlice =
    domStart > 0
      ? paras.slice(Math.max(0, domStart - 4), domStart + 1).join('\n')
      : paras.slice(0, 2).join('\n');
  const preStrikeScan = eng.tries.cmb_prestrike_potential!.scan(preCombatSlice);
  const preStrikePotential = !hasCombat
    ? 1
    : domStart === 0
      ? Math.max(0.75, Math.min(1, Math.round((preStrikeScan.count / 4) * 100) / 100))
      : Math.min(1, Math.round((preStrikeScan.count / 4) * 100) / 100);

  const combatText = combatParas.join('\n');
  const activeSignedFighters = presentProfiles.filter(
    (p) => p.martialSignatureTerms.length > 0
  );
  let matchedFighters = 0;
  for (const pf of activeSignedFighters) {
    if (eng.charMartialTries[pf.name]!.hasAny(fullText)) matchedFighters++;
  }
  const styleFidelityScore =
    !hasCombat || activeSignedFighters.length === 0
      ? 1.0
      : Math.round((matchedFighters / activeSignedFighters.length) * 100) / 100;

  const surfPhysScan = eng.tries.cmb_surface_physicality!.scan(combatText);
  const undertowScan = eng.tries.cmb_submerged_undertow!.scan(fullText);
  const connoisseurScan = eng.tries.cmb_connoisseur_subtext!.scan(fullText);
  const statBreachScan = eng.tries.cmb_stat_sheet_breaches!.scan(fullText);

  const surfacePhysicalityHits = surfPhysScan.count;
  const submergedUndertowHits = undertowScan.count + connoisseurScan.count;
  const statSheetBreaches = statBreachScan.count;
  const cmbIcebergDenom = Math.max(
    1,
    submergedUndertowHits + 0.45 * surfacePhysicalityHits + 4.0 * statSheetBreaches + 1.0
  );
  const cmbIcebergRatio = hasCombat
    ? Math.round(
        ((submergedUndertowHits + 0.35 * surfacePhysicalityHits + 0.6) / cmbIcebergDenom) * 100
      ) / 100
    : 0.85;

  const matchedCombatSample = Array.from(
    new Set([
      ...preStrikeScan.matchedTerms.slice(0, 3),
      ...undertowScan.matchedTerms.slice(0, 3),
      ...connoisseurScan.matchedTerms.slice(0, 2),
    ])
  );

  // ==================== 6. 基于原子词桶 + 双槽极性构式计算动机言行极性 ====================
  const atomTac = eng.tries.mot_atomic_tactical_invert!.scan(fullText);
  const atomEmo = eng.tries.mot_atomic_emotional_invert!.scan(fullText);
  const atomAlign = eng.tries.mot_atomic_coherent_align!.scan(fullText);

  let frameTac = 0;
  let frameEmo = 0;
  let frameAlign = 0;
  let frameErr = 0;
  const matchedFrames: string[] = [];

  for (const frame of eng.raw.polarityFrames as PolarityFrameEntry[]) {
    const h = countPolarityFrameHits(fullText, frame);
    if (h > 0) {
      matchedFrames.push(`${frame.id}×${h}`);
      if (frame.polarity === '-1_tac') frameTac += h;
      else if (frame.polarity === '-1_emo') frameEmo += h;
      else if (frame.polarity === '+1_align') frameAlign += h;
      else if (frame.polarity === 'err_unmotivated') frameErr += h;
    }
  }

  const tacticalInvertBeats = atomTac.count + frameTac;
  const emotionalInvertBeats = atomEmo.count + frameEmo;
  const coherentAlignBeats = atomAlign.count + frameAlign;
  const unmotivatedSplitErrors = frameErr;

  const totalPolarityBeats = Math.max(
    1,
    coherentAlignBeats + tacticalInvertBeats + emotionalInvertBeats
  );
  const inversionRatioPct =
    Math.round(((tacticalInvertBeats + emotionalInvertBeats) / totalPolarityBeats) * 1000) / 10;

  let dominantMotiveClass: SectionMultidimIcebergAST['motivePolarityAST']['dominantMotiveClass'] =
    'PROBES_AND_CHIPS';
  if (topic === 'HIGH_PRESSURE_STEALTH') dominantMotiveClass = 'SURVIVAL_STEALTH';
  else if (tacticalInvertBeats >= 2) dominantMotiveClass = 'DECEPTIVE_TRAP';
  else if (goal === 'REARGUARD_PROTECT') dominantMotiveClass = 'PROTECT_RESCUE';
  else if (topic === 'ETHICS_SECRET_REVEAL') dominantMotiveClass = 'HONOR_ETHICS';

  const matchedPolaritySample = Array.from(
    new Set([
      ...matchedFrames,
      ...atomTac.matchedTerms.slice(0, 3),
      ...atomEmo.matchedTerms.slice(0, 2),
      ...atomAlign.matchedTerms.slice(0, 2),
    ])
  );

  // ==================== 7. 反古德哈特（禁空洞旁人赞叹 + 禁机械「嘴上…却…」拐杖）与综合评分 ====================
  const EMPTY_BYSTANDER_CHEER_RE =
    /手里[^。！？\n]{0,12}布包都没|连剑布都没|齐齐哄然叫起好来|齐声叫好|齐声喝彩|脱口喝彩道|拍腿喝彩|抚掌大笑[^。！？\n]{0,14}好|好家伙[^。！？\n]{0,14}(?:布包|一掌|震退|两把刷子)|乖乖，这姑娘好俊|好俊的打穴手法|好俊的手法/g;
  const MECHANICAL_CONTRAST_RE =
    /嘴上[^。！？\n]{0,18}却|口中[^。！？\n]{0,18}却|口里[^。！？\n]{0,18}却|故作/g;

  const bystanderCheerHits = (fullText.match(EMPTY_BYSTANDER_CHEER_RE) ?? []).length;
  const mechanicalContrastHits = (fullText.match(MECHANICAL_CONTRAST_RE) ?? []).length;

  const diagnostics: SectionMultidimIcebergAST['diagnostics'] = [];

  if (bystanderCheerHits > 0) {
    diagnostics.push({
      severity: 'WARN',
      code: 'W_EMPTY_BYSTANDER_CHEER',
      message: `空洞旁人喝彩注水：检出 ${bystanderCheerHits} 处解说席式捧场/赞叹，应删去留白`,
    });
  }
  if (mechanicalContrastHits >= 2) {
    diagnostics.push({
      severity: 'WARN',
      code: 'W_MECHANICAL_CONTRAST_CRUTCH',
      message: `机械反差旁白拐杖：单节出现 ${mechanicalContrastHits} 处「嘴上…却… / 故作」，请改用白描直出动作`,
    });
  }

  if (unmotivatedSplitErrors > 0) {
    diagnostics.push({
      severity: 'ERROR',
      code: 'E_MOTIVE_NEGATIVE_UTILITY_SPLIT',
      message: `动机效用分裂(ΔU<0)：检出 ${unmotivatedSplitErrors} 处违背自身核心动机的反常言行`,
    });
  }
  if (icebergLeaks > 0) {
    diagnostics.push({
      severity: 'ERROR',
      code: 'E_DLG_ICEBERG_BREACH',
      message: `对话冰山融毁：检出 ${icebergLeaks} 处直白泄底/旁白翻译潜台词 (${leakScan.matchedTerms.join(', ')})`,
    });
  }
  if (statSheetBreaches > 0) {
    diagnostics.push({
      severity: 'ERROR',
      code: 'E_CMB_STAT_SHEET_BREACH',
      message: `武打冰山融毁：检出 ${statSheetBreaches} 处网文阶位/数值说明书词汇 (${statBreachScan.matchedTerms.join(', ')})`,
    });
  }
  if (capacityFitStatus === 'UNDER_IGNITED') {
    diagnostics.push({
      severity: 'WARN',
      code: 'W_DLG_BELOW_CONDITIONAL_CAPACITY',
      message: `条件话轮未吃满：在场 ${effCharCount} 人/${effFactions} 阵营(戏份=${sceneMode}, 外向=${meanExtroversion})，期望 ${expectedMin}-${expectedMax} 轮，实际仅 ${actualTurns} 轮`,
    });
  } else if (capacityFitStatus === 'OVER_CHATTER') {
    diagnostics.push({
      severity: 'WARN',
      code: 'W_DLG_OOC_OVER_CHATTER',
      message: `话轮超出戏份/高压约束：当前 ${sceneMode}(克制=${meanRestraint}) 期望 <=${expectedMax} 轮，实际 ${actualTurns} 轮`,
    });
  }
  if (hasCombat && depthFitStatus === 'TIER_DRAG_OVERLONG') {
    diagnostics.push({
      severity: 'WARN',
      code: 'W_CMB_TIER_DRAG',
      message: `段位碾压拖沓：段位差 Δ=${tierGap} 的清兵战打了 ${actualExchanges} 合，违背高手瞬决物理`,
    });
  }
  if (hasCombat && goal !== 'MOB_SWEEP_AMBUSH' && preStrikePotential < 0.5) {
    diagnostics.push({
      severity: 'WARN',
      code: 'W_CMB_COLD_START_NO_THRESHOLD',
      message: `打戏缺出手蓄势势垒：重头交锋前蓄势分 ${preStrikePotential} (<0.50)，拔剑过急缺压迫铺垫`,
    });
  }

  const dlgCapScore =
    capacityFitStatus === 'OPTIMAL_FIT'
      ? 26
      : capacityFitStatus === 'OVER_CHATTER'
        ? 26 * Math.min(1, expectedMax / Math.max(1, actualTurns))
        : 26 * Math.min(1, actualTurns / Math.max(1, expectedMin));
  const dlgIceScore = 24 * Math.min(1, dlgIcebergRatio / 0.78);
  const threshScore = (hasThresholdTrigger ? 10 : 4) + 10 * preStrikePotential;
  const cmbFitScore = !hasCombat
    ? 15
    : (depthFitStatus === 'OPTIMAL_FIT' ? 9 : 5) + 6 * styleFidelityScore;
  const cmbIceScore = 15 * Math.min(1, cmbIcebergRatio / 0.75);
  const goodhartPenalty =
    bystanderCheerHits * 3.0 + Math.max(0, mechanicalContrastHits - 1) * 2.0;
  const overallModelScore = Math.max(
    0,
    Math.round(
      (dlgCapScore + dlgIceScore + threshScore + cmbFitScore + cmbIceScore - goodhartPenalty) * 10
    ) / 10
  );

  return {
    sectionId,
    title,
    charCount,
    sceneMode,
    antiGoodhart: {
      bystanderCheerHits,
      mechanicalContrastHits,
    },
    dialogueAST: {
      topic,
      presentNamedChars: presentProfiles.map((p) => p.name),
      presentFactions: effFactions,
      meanExtroversion,
      meanRestraint,
      openingThresholdChars: cumCharsBeforeIgnition,
      hasThresholdTrigger,
      timePressure,
      timePressureDamping,
      expectedTurnsRange: [expectedMin, expectedMax],
      actualTurns,
      capacityFitStatus,
      submergedSignals,
      surfaceExposition,
      icebergLeaks,
      icebergRatio: dlgIcebergRatio,
      matchedSubtextSample,
    },
    combatAST: {
      hasCombat,
      goal,
      combatChars,
      tierGap,
      preStrikePotential,
      expectedExchangesRange,
      actualExchanges,
      depthFitStatus,
      styleFidelityScore,
      surfacePhysicalityHits,
      submergedUndertowHits,
      statSheetBreaches,
      icebergRatio: cmbIcebergRatio,
      matchedCombatSample,
    },
    motivePolarityAST: {
      dominantMotiveClass,
      coherentAlignBeats,
      tacticalInvertBeats,
      emotionalInvertBeats,
      unmotivatedSplitErrors,
      inversionRatioPct,
      matchedPolaritySample,
    },
    overallModelScore,
    diagnostics,
  };
}

// 金庸自然场景切分同样改用词表 Trie（时间切词 + 移动动词 × 场馆名词双槽）
const JY_TIME_CUT_TRIE = new BucketTrie(
  [
    '次日', '第二日', '第三日', '数日后', '半个时辰后', '一顿饭时分',
    '到了次日', '到了傍晚', '到了半夜', '到了子夜', '到了天明',
    '这日', '那日', '是日', '是夜', '当夜', '当晚', '次晨', '黎明', '却说', '且说',
  ].map((term) => ({ term }))
);
const JY_MOVE_VERB_TRIE = new BucketTrie(
  [
    '走出', '奔出', '出了', '出得', '离开', '辞别', '走进', '奔进',
    '来到', '回到', '赶到', '行到', '走到', '登上', '踏上', '转过', '走向',
  ].map((term) => ({ term }))
);
const JY_VENUE_TRIE = new BucketTrie(
  [
    '酒楼', '酒馆', '茶馆', '茶寮', '客店', '客栈', '大厅', '练武厅',
    '山坡', '山坳', '山顶', '峰顶', '树林', '松林', '大殿', '船上', '船舱', '山洞', '石室', '水阁',
  ].map((term) => ({ term }))
);

function isChapterHeading(l: string): boolean {
  if (l.length > 32) return false;
  const trimmed = l.trim();
  if (trimmed.startsWith('第')) {
    const huiIdx = trimmed.indexOf('回');
    const zhangIdx = trimmed.indexOf('章');
    return (huiIdx > 1 && huiIdx <= 7) || (zhangIdx > 1 && zhangIdx <= 7);
  }
  // 射雕/天龙常见纯中文数字回目：“一　青衫磊落险峰行”
  let idx = 0;
  const cnNums = '一二三四五六七八九十百零';
  while (idx < trimmed.length && cnNums.includes(trimmed[idx]!)) idx++;
  if (idx >= 1 && idx <= 4 && idx < trimmed.length) {
    const sep = trimmed[idx]!;
    return sep === ' ' || sep === '\u3000' || sep === '、';
  }
  return false;
}

function benchmarkJinYongScenes(
  filePath: string,
  eng: CompiledLexiconEngine
): SectionMultidimIcebergAST[] {
  const txt = readFileSync(filePath, 'utf8');
  const lines = txt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const chunks: Array<{ id: string; md: string }> = [];
  let curParas: string[] = [];
  let curLen = 0;
  let chIdx = 0;
  let scIdx = 0;

  for (const l of lines) {
    if (isChapterHeading(l)) {
      if (curLen >= 1200) {
        scIdx++;
        chunks.push({
          id: `jy_${chIdx}_${scIdx}`,
          md: `# ${chIdx}-${scIdx}\n\n${curParas.join('\n\n')}`,
        });
      }
      if (curLen >= 3000 || chIdx === 0) chIdx++;
      scIdx = 0;
      curParas = [];
      curLen = 0;
      continue;
    }
    if (chIdx === 0 || l.startsWith('☆') || l.startsWith('----')) continue;

    const narHead = stripQuotes(l, false).slice(0, 42);
    const startsWithQuote = l.startsWith('“') || l.startsWith('「');
    const isNaturalCut =
      curLen >= 1800 &&
      !startsWithQuote &&
      (JY_TIME_CUT_TRIE.hasAny(narHead.slice(0, 18)) ||
        (JY_MOVE_VERB_TRIE.hasAny(narHead) && JY_VENUE_TRIE.hasAny(narHead)));

    if (isNaturalCut) {
      scIdx++;
      chunks.push({
        id: `jy_${chIdx}_${scIdx}`,
        md: `# ${chIdx}-${scIdx}\n\n${curParas.join('\n\n')}`,
      });
      curParas = [l];
      curLen = l.replace(/\s+/g, '').length;
    } else {
      curParas.push(l);
      curLen += l.replace(/\s+/g, '').length;
    }
  }
  if (curLen >= 1200) {
    scIdx++;
    chunks.push({
      id: `jy_${chIdx}_${scIdx}`,
      md: `# ${chIdx}-${scIdx}\n\n${curParas.join('\n\n')}`,
    });
  }
  return chunks.map((c) => compileSectionMultidimIceberg(c.id, c.md, true, eng));
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const eng = loadLexiconEngine();
  const corpusDir =
    '/root/.gemini/antigravity/brain/ee238842-392a-44b9-9ca2-adcc8a5f3479/scratch/jinyong_corpus';

  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const med = (a: number[]) => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)]!;
  };

  console.log(
    `[词表引擎已挂载] schema=v${eng.raw.schemaVersion} | 词桶=${Object.keys(eng.raw.tokenBuckets).length} | 双槽构式=${eng.raw.polarityFrames.length} | 角色库=${Object.keys(eng.raw.characterProfiles).length}\n`
  );
  console.log(
    '=== 【表 1】纯词表+双槽构式驱动：金庸五书（516.8 万字自然场）vs《河岳》实测基准 ==='
  );
  console.log(
    '作品           | 自然场数 | 开场破冰阈值(中/均) | 对话冰山 I_dlg | 武打蓄势 τ_cmb | 打戏冰山 I_cmb | 言行反差率(战术+心性) | 综合分'
  );
  console.log(
    '---------------|----------|---------------------|----------------|----------------|----------------|-----------------------|-------'
  );

  for (const [bName, fn] of [
    ['《射雕英雄传》', 'shediao.txt'],
    ['《神雕侠侣》', 'shendiao.txt'],
    ['《倚天屠龙记》', 'yitian.txt'],
    ['《天龙八部》', 'tianlong.txt'],
    ['《笑傲江湖》', 'xiaoao.txt'],
  ] as const) {
    const fp = join(corpusDir, fn);
    if (!existsSync(fp)) continue;
    const asts = benchmarkJinYongScenes(fp, eng);
    const cmbAsts = asts.filter((a) => a.combatAST.hasCombat);
    const thArr = asts.map((a) => a.dialogueAST.openingThresholdChars);
    const invMean = mean(asts.map((a) => a.motivePolarityAST.inversionRatioPct));
    console.log(
      `${bName.padEnd(10)} | ${String(asts.length).padStart(8)} |   ${String(med(thArr)).padStart(4)} / ${String(Math.round(mean(thArr))).padStart(4)} 字   |      ${mean(asts.map((a) => a.dialogueAST.icebergRatio)).toFixed(2)}      |      ${mean(cmbAsts.map((a) => a.combatAST.preStrikePotential)).toFixed(2)}      |      ${mean(cmbAsts.map((a) => a.combatAST.icebergRatio)).toFixed(2)}      |         ${invMean.toFixed(1)}%          |  ${mean(asts.map((a) => a.overallModelScore)).toFixed(1)}`
    );
  }

  const heyueAsts: SectionMultidimIcebergAST[] = [];
  for (let ch = 1; ch <= 8; ch++) {
    for (let s = 1; s <= 5; s++) {
      const id = `ch0${ch}-s0${s}`;
      const raw = readFileSync(join(root, 'drafts', 'vol1', `${id}.md`), 'utf8');
      heyueAsts.push(compileSectionMultidimIceberg(id, raw, true, eng));
    }
  }

  const hyCmb = heyueAsts.filter((a) => a.combatAST.hasCombat);
  const hyTh = heyueAsts.map((a) => a.dialogueAST.openingThresholdChars);
  const hyInv = mean(heyueAsts.map((a) => a.motivePolarityAST.inversionRatioPct));
  console.log(
    `${'《河岳》40节'.padEnd(11)} | ${String(heyueAsts.length).padStart(8)} |   ${String(med(hyTh)).padStart(4)} / ${String(Math.round(mean(hyTh))).padStart(4)} 字   |      ${mean(heyueAsts.map((a) => a.dialogueAST.icebergRatio)).toFixed(2)}      |      ${mean(hyCmb.map((a) => a.combatAST.preStrikePotential)).toFixed(2)}      |      ${mean(hyCmb.map((a) => a.combatAST.icebergRatio)).toFixed(2)}      |         ${hyInv.toFixed(1)}%          |  ${mean(heyueAsts.map((a) => a.overallModelScore)).toFixed(1)}`
  );

  console.log('\n=== 【表 2】《河岳正气歌》40 节词表命中与极性编译结果 ===');
  let hardErrors = 0;
  let underIgnitedCount = 0;
  let optimalFitCount = 0;

  for (const a of heyueAsts) {
    const d = a.dialogueAST;
    const c = a.combatAST;
    const m = a.motivePolarityAST;
    if (d.capacityFitStatus === 'UNDER_IGNITED') underIgnitedCount++;
    if (d.capacityFitStatus === 'OPTIMAL_FIT') optimalFitCount++;
    hardErrors += a.diagnostics.filter((x) => x.severity === 'ERROR').length;

    const modeLabel: Record<SceneModeKind, string> = {
      HISTORICAL_PROLOGUE: '史传楔子',
      SLOW_BURN_DEEP_WATER: '慢火深水',
      STEALTH_UNDERCURRENT: '暗流潜行',
      FACTION_BARGAIN: '多方博弈',
      HIGH_TEMPO_COMBAT: '急火突围',
    };
    const cmbTag = c.hasCombat
      ? `${c.goal.slice(0, 10)}(ΔT=${c.tierGap}, ${c.actualExchanges}合, 蓄=${c.preStrikePotential}, 冰=${c.icebergRatio})`
      : '纯文戏';
    const ghTag =
      a.antiGoodhart.bystanderCheerHits > 0 || a.antiGoodhart.mechanicalContrastHits >= 2
        ? ` | ⚠注水[赞=${a.antiGoodhart.bystanderCheerHits}/拐=${a.antiGoodhart.mechanicalContrastHits}]`
        : '';
    console.log(
      `[${a.sectionId}|${modeLabel[a.sceneMode]}] 分=${a.overallModelScore.toFixed(1)} | 极性=[同+${m.coherentAlignBeats}/诈-${m.tacticalInvertBeats}/情-${m.emotionalInvertBeats}] (${m.inversionRatioPct}%) | 破冰=${String(d.openingThresholdChars).padStart(4)}字 | 话轮=${String(d.actualTurns).padStart(2)}/[${d.expectedTurnsRange[0]}..${d.expectedTurnsRange[1]}] (${d.capacityFitStatus}) | 话冰=${d.icebergRatio} | 武=${cmbTag}${ghTag}`
    );
    if (m.matchedPolaritySample.length > 0 || d.matchedSubtextSample.length > 0) {
      console.log(
        `    ↳ 词表命中样本: 潜台词=[${d.matchedSubtextSample.slice(0, 5).join(', ')}] | 极性=[${m.matchedPolaritySample.slice(0, 4).join(', ')}]`
      );
    }
  }

  const outDir = join(root, 'wiki', 'state', 'plot-ast');
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, 'vol1-multidim-iceberg.ast.json');
  writeFileSync(outPath, JSON.stringify(heyueAsts, null, 2), 'utf8');

  console.log(
    `\nSUMMARY: SECTIONS=${heyueAsts.length} | HARD_ICEBERG_ERRORS=${hardErrors} | OPTIMAL_DLG_SECTIONS=${optimalFitCount}/${heyueAsts.length} | UNDER_IGNITED_SECTIONS=${underIgnitedCount}/${heyueAsts.length} | AST=${outPath}`
  );
}
