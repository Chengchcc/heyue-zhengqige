#!/usr/bin/env bun
/**
 * Engine 4: 《河岳正气歌》3,000 字滑窗「句法微套语脱敏」与评书朗读气口精修引擎
 *
 * 双模审计脚本（离线确定性雷达 + DeepSeek 并发定点改写建议与 3.0 红线核验）：
 *   1. 集成 [S1–S4] 语病/欧化拆句探针（复用自 scripts/probe-syntax-bugs.ts）
 *      - S1: 先动后静（瞬间动作后硬挂局部静态补描）
 *      - S2: 欧化独立主格（身份/年龄句直接硬挂持续态「着」）
 *      - S3: 连缀三个「着」（静态「着」>=2 或清理非体貌词后体貌「着」>=3）
 *      - S4: 物作主语缩句暗换（物/身体部位作主语后无主语直切人体动作/心理）
 *   2. 3,000 汉字连续跨节滑窗微套语碰撞检测（按整回五节连续流扫描，跨节同样捕获）
 *      - Family A (SFX_TEMPLATE):     X的一声脆响/闷响/巨响…（3,000 字窗内 >=3 次 -> 标第 2、3+ 次）
 *      - Family B (HEART_TIC):        心头/心口/心中/胸口 + 猛/陡/微/骤/一 + 沉/凛/震…（>=3 -> 标第 2、3+ 次）
 *      - Family C (BROW_LIP_TIC):     眉梢/眉头/嘴角/眼角/唇角 + 微/轻/一 + 挑/扬/弯…（>=3 -> 标第 2、3+ 次）
 *      - Family D (STORYTELLER_CLICHE): 千钧一发(之际) / 说时迟(，)那时快（全局汇报 + 簇集高亮）
 *   3. 评书/TTS 朗读气口壁垒与长定语检测（仅扫旁白，忽略引号内对白）
 *      - TTS_BREATH_WALL: 单逗号旁白小句 >36 汉字标 HIGH，31..36 汉字标 MED
 *      - TRIPLE_DE:       单旁白整句含 >=3 个「的」（>=4 标 HIGH，3 标 MED）
 *
 * 用法：
 *   bun scripts/audit-prosody-and-cliches.ts --self-test
 *   bun scripts/audit-prosody-and-cliches.ts [files...]
 *   bun scripts/audit-prosody-and-cliches.ts --llm [--fresh] [--chapters vol1/ch01,...]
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
import { basename, dirname, relative, resolve } from 'node:path';

// ==========================
// Types
// ==========================

export type SyntaxCode = 'S1' | 'S2' | 'S3' | 'S4';
export type ClicheFamily = 'SFX_TEMPLATE' | 'HEART_TIC' | 'BROW_LIP_TIC' | 'STORYTELLER_CLICHE';
export type ProsodyKind = 'TTS_BREATH_WALL' | 'TRIPLE_DE';
export type Severity = 'HIGH' | 'MED';

export interface SyntaxHit {
  chapter: string;
  file: string;
  section: string;
  line: number;
  code: SyntaxCode;
  tag: string;
  severity: Severity;
  sentence: string;
  rawLine: string;
}

export interface ClicheOccurrence {
  chapter: string;
  file: string;
  section: string;
  line: number;
  family: ClicheFamily;
  match: string;
  cjkPos: number;
  inDialogue: boolean;
  snippet: string;
  rawLine: string;
}

export interface ClicheCollisionHit extends ClicheOccurrence {
  severity: Severity;
  windowCount: number;
  windowSpanCjk: number;
  ordinalInWindow: number;
  crossSection: boolean;
  isCluster: boolean;
  reason: string;
}

export interface ProsodyHit {
  chapter: string;
  file: string;
  section: string;
  line: number;
  kind: ProsodyKind;
  severity: Severity;
  metric: number;
  clauseOrSentence: string;
  rawLine: string;
  reason: string;
}

export interface SectionInput {
  chapter: string;
  file: string;
  section: string;
  content: string;
}

export interface ChapterOfflineScan {
  chapter: string;
  title: string;
  sections: string[];
  totalCjk: number;
  syntaxHits: SyntaxHit[];
  clicheAllOccurrences: ClicheOccurrence[];
  clicheFlaggedHits: ClicheCollisionHit[];
  prosodyHits: ProsodyHit[];
}

export interface OfflineSummary {
  generated_at: string;
  window_cjk: number;
  chapters_scanned: number;
  sections_scanned: number;
  total_cjk: number;
  syntax: {
    total: number;
    S1: number;
    S2: number;
    S3: number;
    S4: number;
  };
  cliches: {
    raw_total: number;
    flagged_total: number;
    cross_section_flagged: number;
    by_family: Record<
      ClicheFamily,
      { raw: number; flagged: number; cross_section_flagged: number }
    >;
  };
  prosody: {
    total: number;
    tts_breath_wall_total: number;
    tts_breath_wall_high: number;
    tts_breath_wall_med: number;
    triple_de_total: number;
    triple_de_high: number;
    triple_de_med: number;
  };
  llm_eligible_total: number;
}

export interface FlaggedAuditItem {
  id: string;
  chapter: string;
  file: string;
  section: string;
  line: number;
  category: string;
  severity: Severity;
  detail: string;
  rawLine: string;
}

export interface RawRewriteSuggestion {
  item_id?: string;
  section: string;
  line: number;
  category: string;
  old_text: string;
  new_text: string;
  reason: string;
}

export interface VerifiedRewriteSuggestion extends RawRewriteSuggestion {
  chapter: string;
  file: string;
  verified_line: number;
}

export interface RejectedRewriteSuggestion extends RawRewriteSuggestion {
  chapter: string;
  rejection_reasons: string[];
}

export interface ChapterLLMResult {
  chapter: string;
  title: string;
  flagged_count: number;
  accepted: VerifiedRewriteSuggestion[];
  rejected: RejectedRewriteSuggestion[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

// ==========================
// Constants & Patterns
// ==========================

export const SLIDING_WINDOW_CJK = 3000;
export const CLICHE_WINDOW_THRESHOLD = 3;
export const BREATH_WALL_MED_CJK = 30;
export const BREATH_WALL_HIGH_CJK = 36;
export const TRIPLE_DE_THRESHOLD = 3;

const OFFLINE_JSON_PATH = 'reports/prosody-cliches-offline.json';
const CACHE_PATH = 'reports/prosody-cliches-cache.jsonl';
const AUDIT_JSON_PATH = 'reports/prosody-cliches-audit.json';
const AUDIT_MD_PATH = 'reports/prosody-cliches-audit.md';

// --- [S1–S4] Syntax probes integrated directly from scripts/probe-syntax-bugs.ts ---
const ACT_V =
  '(?:靠稳|靠岸|走下|跨进|跨出|迈进|推开|拉开|勒住|停在|落在|跃上|扑到|迎了?上来|迎了出来|站定|坐下|起身|转身|回头|举起|呷了一口|饮了一口|抿了一口|拔出|抽出|接过|放下|递过|捧起|跃下|翻身|闯进|摸进|滑进|勒马|下马|上马)';
const PART_N =
  '(?:船帮|船身|船头|衣襟|衣摆|袖口|袍摆|脸上|面皮|肩头|鬓角|眼角|眉间|靴底|鞋底|刀身|剑身|剑脊|枪杆|马背|马鬃|手里|手中|掌心|怀里|腰间|背上|颈间|胸口|墙上|窗上|门上|檐下|地上|案上|指间|腕上|唇角|嘴角)';
const STATIC_STATE =
  '(?:结着|挂着|沾着|带着|透着|泛着|悬着|插着|裹着|揣着|留着|渗着|滴着|映着|落着|积着|缠着|别着|系着|垂着|结满|沾满|满是)';

const PAT_S1 = new RegExp(`${ACT_V}[^，。！？「」]{0,12}，${PART_N}[^，。！？「」]{0,8}${STATIC_STATE}`);
const PAT_S1_EXEMPT = /(?:只见|但见|瞧见|看见|望见|才见|露出)/;

const PAT_S2 =
  /(?:姓[\u4e00-\u9fff]{1,3}|[二三四五六七八九十]+来?多?岁年纪?|年过[四五六七八]十|年约[二三四五六七八九十]+)[^。！？「」]{0,16}，[^。！？「」]{0,14}(?:裹着|披着|穿着|揣着|挎着|挂着|提着|拎着|拄着|抱着|背着)/;

const STATIC_ZHE =
  /[\u4e00-\u9fff](?:裹|披|穿|戴|揣|挎|挂|悬|插|系|缠|沾|结|落|积|覆|盖|贴|印|刻|绣|留|透|泛|带|堆|摆|搁|架|躺|坐|跪|伏|趴)着/g;

const NON_ASP_ZHE =
  /(?:接着|着实|着落|着急|着火|着凉|着魔|着想|着迷|着紧|着意|着眼|着墨|着笔|着装|着甲|着衣|着地|着手|着令|着人|着数|杀着|奇着|高着|险着|绝着|一着|几着|两着|三着|这着|那着|妙着|狠着|后着|先着|睡着|点着|烧着|找着|摸着|碰着|撞着|遇着|挨着|冻着|饿着|晒着|淋着|砸着|磕着|伤着|防着|护着|挡着|拦着|瞒着|骗着|哄着|由着|凭着|仗着|顺着|沿着|趁着|随着|朝着|向着|对着|借着|迎着|顶着|冒着|贴着|靠着|倚着)/g;

const PAT_S4 =
  /(?:木棍|长剑|铁剑|弯刀|大枪|枪杆|铁枪|刀锋|剑锋|剑光|箭矢|马蹄|冷风|北风|雪片|血沫|鲜血|火光|灯火)[^，。！？「」]{1,12}，(?:痛得|疼得|吓得|气得|急得|惊得|咬牙|皱眉|冷笑|惨叫|大喝|纵身|反手|翻身|抢步|退了)/;

// --- 4 Cliché Families ---
export const CLICHE_FAMILIES: { family: ClicheFamily; label: string; re: RegExp }[] = [
  {
    family: 'SFX_TEMPLATE',
    label: '拟声定式（X的一声Y响）',
    re: /[啪砰轰咔嚓咯吱咚嗤铛哐咣噗扑呼呜当][^，。！？\n]{0,2}的一声(?:脆响|闷响|巨响|轻响|清响|爆响|震响|大响|裂响|锐响)/g,
  },
  {
    family: 'HEART_TIC',
    label: '心绪微套语（心头一沉/凛…）',
    re: /(?:心头|心口|心中|胸口)[猛陡微骤一]{1,2}(?:沉|凛|震|动|紧|跳|惊|缩|凉|热|酸)/g,
  },
  {
    family: 'BROW_LIP_TIC',
    label: '眉唇微套语（眉头微皱/嘴角一挑…）',
    re: /(?:眉梢|眉头|嘴角|眼角|唇角)[微轻一]{1,2}(?:挑|扬|弯|抽|翘|沉|撇|拧|紧|皱)/g,
  },
  {
    family: 'STORYTELLER_CLICHE',
    label: '旧评书套语（千钧一发/说时迟那时快）',
    re: /千钧一发(?:之际)?|说时迟[，,]?那时快/g,
  },
];

// --- Local 3.0 Banned-Word & Hygiene Guard (aligned with style/contract.md & verify-chapters.ts) ---
export const BANNED_30_RULES: { label: string; re: RegExp; narrationOnly?: boolean }[] = [
  { label: '否定转折说教词(并非/并不/反倒/非但/岂不是/这就是说)', re: /并非|并不|反倒|非但|岂不是|这就是说/ },
  { label: '不是…而是句式', re: /(?:不是|绝非)[^。！？\n]{1,28}而是/ },
  { label: '3.0封禁瞬态与量词(霎时/瞬间/一丝/一抹/一缕)', re: /霎时|瞬间|一丝|一抹|一缕/ },
  { label: 'AI微表情与古偶词(瞳孔/瞳仁/眸子/眸色/眼底/薄唇)', re: /瞳孔|瞳仁|眸子|眸色|眼底|薄唇|凤眸|潋滟|氤氲|衣袂翩翩/ },
  { label: 'AI高频套词(硬生生/莫名/指节泛白/心头一紧/指腹/稳稳)', re: /硬生生|硬是|生生|莫名地?|指节泛白|指节发白|指节一紧|心头一紧|指腹|稳稳|斑驳|细碎|赫然|犹自|兀自|颔首/ },
  { label: 'AI现代词与心理词(下意识/本能/视线/压迫感/空气/情绪/氛围)', re: /下意识|无意识|(?<!原)本能(?!够)|视线|视野|压迫感|(?<![破御凌])空气|情绪|氛围|脑海|肌肉|弧度|与此同时|细节|逻辑/ },
  { label: '短剧狂吼与夸张脸谱(暴喝/暴起/狞笑/嗤笑/冷哼/鸦雀无声/死寂)', re: /暴喝|暴吼|暴涨|暴突|暴起|狞笑|嗤笑|冷哼|鸦雀无声|死寂|倒抽一口|倒吸一口|目瞪口呆|魂飞魄散|电光石火|电光火石|虎目|虎躯|那厮|横肉|素手|纤手/ },
  { label: '生造暗X词与现代器物/兵器红线', re: /暗桩|暗礁|礁石|暗夜|暗哨|暗记|暗沟|暗槽|暗影|暗芒|暗劲|雪刃|冷芒|(?<!小)铁锤|重锤|铁骨朵|算盘|坛主|本座/ },
  { label: '评书指路与套语回归', re: /却说|且说|但见|只见那|再看那|定睛一[看瞧]|分明是|千钧一发|说时迟[，,]?那时快/, narrationOnly: true },
  { label: '非法括号或弯引号', re: /[（()）"“”]/ },
  { label: '欧化翻译腔(久到/当…时/进行/做出/作出/实施)', re: /久到|当[^，。！？\n]{2,16}(?:的时候|时)|进行|做出|作出|实施|某种程度上/, narrationOnly: true },
  { label: '现代弱副词(仿佛/似乎)', re: /仿佛|似乎/, narrationOnly: true },
];

// ==========================
// Utilities
// ==========================

export function countCjk(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
}

export function isSceneBreak(trimmed: string): boolean {
  return /^(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}$/.test(trimmed);
}

export function stripQuotesEmpty(text: string): string {
  return text.replace(/「[^」]*」|“[^”]*”/g, '');
}

export function stripQuotesWithBoundary(text: string): string {
  return text.replace(/「[^」]*」|“[^”]*”/g, '｜');
}

function isPosInsideDialogue(line: string, index: number): boolean {
  let depth = 0;
  for (let i = 0; i < index && i < line.length; i++) {
    const ch = line[i];
    if (ch === '「' || ch === '“') depth++;
    else if ((ch === '」' || ch === '”') && depth > 0) depth--;
  }
  return depth > 0;
}

function makeSnippet(line: string, index: number, matchLen: number, radius = 16): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(line.length, index + matchLen + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < line.length ? '…' : '';
  return `${prefix}${line.slice(start, end)}${suffix}`;
}

function countChar(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

// ==========================
// Core Offline Detectors
// ==========================

export function probeSyntaxLine(
  chapter: string,
  file: string,
  section: string,
  lineNum: number,
  rawLine: string
): SyntaxHit[] {
  const hits: SyntaxHit[] = [];
  const nar = stripQuotesEmpty(rawLine);
  const sents = nar.split(/[。！？]+/).filter((s) => s.length >= 10);

  for (const s of sents) {
    if (PAT_S1.test(s) && !PAT_S1_EXEMPT.test(s)) {
      hits.push({
        chapter,
        file,
        section,
        line: lineNum,
        code: 'S1',
        tag: 'S1:先动后静',
        severity: 'HIGH',
        sentence: s,
        rawLine,
      });
    }
    if (PAT_S2.test(s)) {
      hits.push({
        chapter,
        file,
        section,
        line: lineNum,
        code: 'S2',
        tag: 'S2:欧化独立主格',
        severity: 'HIGH',
        sentence: s,
        rawLine,
      });
    }
    const staticZheCount = (s.match(STATIC_ZHE) ?? []).length;
    const aspZheCount = (s.replace(NON_ASP_ZHE, '').match(/着/g) ?? []).length;
    if (staticZheCount >= 2 || aspZheCount >= 3) {
      hits.push({
        chapter,
        file,
        section,
        line: lineNum,
        code: 'S3',
        tag: `S3:连缀三个「着」(静${staticZheCount}/总${aspZheCount})`,
        severity: aspZheCount >= 3 ? 'HIGH' : 'MED',
        sentence: s,
        rawLine,
      });
    }
    if (PAT_S4.test(s)) {
      hits.push({
        chapter,
        file,
        section,
        line: lineNum,
        code: 'S4',
        tag: 'S4:物作主语缩句暗换',
        severity: 'HIGH',
        sentence: s,
        rawLine,
      });
    }
  }
  return hits;
}

export function probeProsodyLine(
  chapter: string,
  file: string,
  section: string,
  lineNum: number,
  rawLine: string
): ProsodyHit[] {
  const hits: ProsodyHit[] = [];
  const narDelimited = stripQuotesWithBoundary(rawLine);

  // 1. TTS Breath-Wall: comma-separated narration clause > 30 CJK (>36 HIGH, 31..36 MED)
  const clauses = narDelimited
    .split(/[，；。！？：｜]+|——+/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  for (const clause of clauses) {
    const cjkLen = countCjk(clause);
    if (cjkLen > BREATH_WALL_MED_CJK) {
      const severity: Severity = cjkLen > BREATH_WALL_HIGH_CJK ? 'HIGH' : 'MED';
      hits.push({
        chapter,
        file,
        section,
        line: lineNum,
        kind: 'TTS_BREATH_WALL',
        severity,
        metric: cjkLen,
        clauseOrSentence: clause,
        rawLine,
        reason: `单逗号旁白气口达 ${cjkLen} 汉字（>${severity === 'HIGH' ? BREATH_WALL_HIGH_CJK : BREATH_WALL_MED_CJK}），评书朗读一口气憋闷。`,
      });
    }
  }

  // 2. TRIPLE_DE: single narration sentence containing >= 3 「的」
  const sentences = narDelimited
    .split(/[。！？｜]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const sent of sentences) {
    const deCount = (sent.match(/的/g) ?? []).length;
    if (deCount >= TRIPLE_DE_THRESHOLD) {
      const severity: Severity = deCount >= 4 ? 'HIGH' : 'MED';
      hits.push({
        chapter,
        file,
        section,
        line: lineNum,
        kind: 'TRIPLE_DE',
        severity,
        metric: deCount,
        clauseOrSentence: sent,
        rawLine,
        reason: `单旁白整句叠用 ${deCount} 个「的」，疑似西化长定语拖沓句。`,
      });
    }
  }

  return hits;
}

export function detectClicheCollisions(
  occurrences: ClicheOccurrence[],
  windowCjk = SLIDING_WINDOW_CJK
): ClicheCollisionHit[] {
  const flaggedMap = new Map<string, ClicheCollisionHit>();

  // Group by family
  const byFamily = new Map<ClicheFamily, ClicheOccurrence[]>();
  for (const occ of occurrences) {
    const arr = byFamily.get(occ.family) ?? [];
    arr.push(occ);
    byFamily.set(occ.family, arr);
  }

  for (const [family, list] of byFamily.entries()) {
    const sorted = [...list].sort((a, b) => a.cjkPos - b.cjkPos);

    if (family === 'STORYTELLER_CLICHE') {
      // Family D: global report + flag every hit, highlighting clusters (>=2 within window or same chapter)
      for (let i = 0; i < sorted.length; i++) {
        const cur = sorted[i];
        const neighbors = sorted.filter((x) => Math.abs(x.cjkPos - cur.cjkPos) <= windowCjk);
        const isCluster = neighbors.length >= 2 || sorted.length >= 2;
        const span =
          neighbors.length >= 2
            ? neighbors[neighbors.length - 1].cjkPos - neighbors[0].cjkPos
            : 0;
        const crossSection = new Set(neighbors.map((x) => x.section)).size > 1;
        const key = `${family}:${cur.file}:${cur.line}:${cur.cjkPos}`;
        flaggedMap.set(key, {
          ...cur,
          severity: isCluster ? 'HIGH' : 'MED',
          windowCount: neighbors.length,
          windowSpanCjk: span,
          ordinalInWindow: neighbors.indexOf(cur) + 1,
          crossSection,
          isCluster,
          reason: isCluster
            ? `旧评书套语「${cur.match}」在本回/3,000字窗内扎堆出现 ${neighbors.length} 次（跨度 ${span} 字），须脱敏改写。`
            : `旧评书套语「${cur.match}」直露老套，建议换作具体动作/声响落笔。`,
        });
      }
      continue;
    }

    // Families A, B, C: >= 3 hits inside a 3,000-CJK sliding window -> flag 2nd & 3rd+ hits
    for (let i = 0; i < sorted.length; i++) {
      let j = i;
      while (j + 1 < sorted.length && sorted[j + 1].cjkPos - sorted[i].cjkPos <= windowCjk) {
        j++;
      }
      const count = j - i + 1;
      if (count >= CLICHE_WINDOW_THRESHOLD) {
        const windowSlice = sorted.slice(i, j + 1);
        const span = sorted[j].cjkPos - sorted[i].cjkPos;
        const crossSection = new Set(windowSlice.map((x) => x.section)).size > 1;

        // Keep 1st hit (index i) as anchor; flag 2nd & 3rd+ hits (i+1 .. j)
        for (let k = i + 1; k <= j; k++) {
          const cur = sorted[k];
          const ord = k - i + 1;
          const key = `${family}:${cur.file}:${cur.line}:${cur.cjkPos}`;
          const existing = flaggedMap.get(key);
          const candidate: ClicheCollisionHit = {
            ...cur,
            severity: count >= 4 ? 'HIGH' : 'MED',
            windowCount: count,
            windowSpanCjk: span,
            ordinalInWindow: ord,
            crossSection,
            isCluster: true,
            reason: `3,000字滑窗内第 ${ord}/${count} 次出现同类微套语「${cur.match}」（窗跨度 ${span} 汉字${crossSection ? '，跨节碰撞' : ''}），须换招脱敏。`,
          };
          if (!existing || candidate.windowCount > existing.windowCount) {
            flaggedMap.set(key, candidate);
          }
        }
      }
    }
  }

  return [...flaggedMap.values()].sort((a, b) => a.cjkPos - b.cjkPos);
}

export function scanChapterSections(
  chapter: string,
  title: string,
  sections: SectionInput[],
  windowCjk = SLIDING_WINDOW_CJK
): ChapterOfflineScan {
  const syntaxHits: SyntaxHit[] = [];
  const clicheAllOccurrences: ClicheOccurrence[] = [];
  const prosodyHits: ProsodyHit[] = [];

  let cjkOffset = 0;

  for (const sec of sections) {
    const lines = sec.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const rawLine = (lines[i] ?? '').trim();
      if (!rawLine || rawLine.startsWith('#') || isSceneBreak(rawLine)) continue;
      const lineNum = i + 1;

      // 1. S1–S4 syntax probes
      syntaxHits.push(...probeSyntaxLine(chapter, sec.file, sec.section, lineNum, rawLine));

      // 2. Cliché occurrences with continuous chapter CJK coordinate
      for (const fam of CLICHE_FAMILIES) {
        const re = new RegExp(fam.re.source, fam.re.flags.includes('g') ? fam.re.flags : `${fam.re.flags}g`);
        for (const m of rawLine.matchAll(re)) {
          if (m.index === undefined) continue;
          const localCjk = countCjk(rawLine.slice(0, m.index));
          clicheAllOccurrences.push({
            chapter,
            file: sec.file,
            section: sec.section,
            line: lineNum,
            family: fam.family,
            match: m[0],
            cjkPos: cjkOffset + localCjk,
            inDialogue: isPosInsideDialogue(rawLine, m.index),
            snippet: makeSnippet(rawLine, m.index, m[0].length),
            rawLine,
          });
        }
      }

      // 3. TTS Breath-Wall & TRIPLE_DE prosody probes
      prosodyHits.push(...probeProsodyLine(chapter, sec.file, sec.section, lineNum, rawLine));

      cjkOffset += countCjk(rawLine);
    }
  }

  const clicheFlaggedHits = detectClicheCollisions(clicheAllOccurrences, windowCjk);

  return {
    chapter,
    title,
    sections: sections.map((s) => s.file),
    totalCjk: cjkOffset,
    syntaxHits,
    clicheAllOccurrences,
    clicheFlaggedHits,
    prosodyHits,
  };
}

export function extractLLMEligibleItems(scan: ChapterOfflineScan): FlaggedAuditItem[] {
  const items: FlaggedAuditItem[] = [];
  let seq = 1;

  for (const h of scan.clicheFlaggedHits) {
    items.push({
      id: `${scan.chapter}#C${seq++}`,
      chapter: scan.chapter,
      file: h.file,
      section: h.section,
      line: h.line,
      category: `CLICHE:${h.family}`,
      severity: h.severity,
      detail: `命中「${h.match}」｜${h.reason}`,
      rawLine: h.rawLine,
    });
  }

  for (const h of scan.syntaxHits) {
    items.push({
      id: `${scan.chapter}#S${seq++}`,
      chapter: scan.chapter,
      file: h.file,
      section: h.section,
      line: h.line,
      category: `SYNTAX:${h.code}`,
      severity: h.severity,
      detail: `[${h.tag}] ${h.sentence.slice(0, 72)}`,
      rawLine: h.rawLine,
    });
  }

  for (const h of scan.prosodyHits) {
    // Only HIGH TTS_BREATH_WALL (>36 CJK) and TRIPLE_DE (>=3 「的」) go to LLM
    if (h.kind === 'TTS_BREATH_WALL' && h.severity !== 'HIGH') continue;
    items.push({
      id: `${scan.chapter}#P${seq++}`,
      chapter: scan.chapter,
      file: h.file,
      section: h.section,
      line: h.line,
      category: `PROSODY:${h.kind}`,
      severity: h.severity,
      detail: `${h.reason}｜片段：「${h.clauseOrSentence.slice(0, 64)}」`,
      rawLine: h.rawLine,
    });
  }

  return items;
}

// ==========================
// Local 3.0 Banned-Word & Rewrite Verifier
// ==========================

export function checkNewTextAgainst30Guard(oldText: string, newText: string): string[] {
  const reasons: string[] = [];
  const trimmedOld = oldText.trim();
  const trimmedNew = newText.trim();

  if (!trimmedNew) {
    reasons.push('new_text 不能为空');
    return reasons;
  }
  if (trimmedOld === trimmedNew) {
    reasons.push('new_text 与 old_text 完全相同（无效替换）');
    return reasons;
  }

  const oldNar = stripQuotesEmpty(trimmedOld);
  const newNar = stripQuotesEmpty(trimmedNew);

  // 1. Narrative exclamation mark ban
  if (/[!！]/.test(newNar)) {
    reasons.push('旁白引入禁用感叹号（！）');
  }

  // 2. Quote pairing / balance preservation
  if (
    countChar(trimmedOld, '「') !== countChar(trimmedNew, '「') ||
    countChar(trimmedOld, '」') !== countChar(trimmedNew, '」')
  ) {
    reasons.push('直角引号「」数量与原文不一致，可能破坏对白边界');
  }

  // 3. Spatial/handedness safety (左/右 must never be flipped or dropped silently)
  if (countChar(trimmedOld, '左') !== countChar(trimmedNew, '左')) {
    reasons.push('改动了「左」字次数，疑似破坏方位/伤手硬锁');
  }
  if (countChar(trimmedOld, '右') !== countChar(trimmedNew, '右')) {
    reasons.push('改动了「右」字次数，疑似破坏方位/伤手硬锁');
  }

  // 4. 3.0 Banned words & patterns check
  for (const rule of BANNED_30_RULES) {
    const target = rule.narrationOnly ? newNar : trimmedNew;
    const m = target.match(rule.re);
    if (m) {
      reasons.push(`触发 3.0 红线【${rule.label}】：命中「${m[0]}」`);
    }
  }

  // 5. Ensure rewrite does not create a brand-new HIGH breath-wall (>36 CJK)
  const newClauses = stripQuotesWithBoundary(trimmedNew)
    .split(/[，；。！？：｜]+|——+/)
    .map((c) => c.trim())
    .filter(Boolean);
  for (const c of newClauses) {
    const len = countCjk(c);
    if (len > BREATH_WALL_HIGH_CJK) {
      reasons.push(`改写后仍含超长旁白气口（${len} 汉字 > ${BREATH_WALL_HIGH_CJK}）`);
      break;
    }
  }

  return reasons;
}

export function verifyChapterRewrites(
  chapter: string,
  sectionFiles: Map<string, { file: string; lines: string[]; fullText: string }>,
  rawSuggestions: RawRewriteSuggestion[]
): { accepted: VerifiedRewriteSuggestion[]; rejected: RejectedRewriteSuggestion[] } {
  const accepted: VerifiedRewriteSuggestion[] = [];
  const rejected: RejectedRewriteSuggestion[] = [];
  const seen = new Set<string>();

  for (const s of rawSuggestions || []) {
    if (!s || typeof s.old_text !== 'string' || typeof s.new_text !== 'string') continue;
    const oldText = s.old_text.trim();
    const newText = s.new_text.trim();
    if (!oldText) continue;

    // 1. Verify old_text exists verbatim in drafts/
    let matchedFile = '';
    let matchedSection = String(s.section || '').trim();
    let matchedLine = -1;

    const preferred = sectionFiles.get(matchedSection);
    if (preferred) {
      const hint = Number(s.line) || 1;
      for (const ln of [hint, hint - 1, hint + 1, hint - 2, hint + 2, hint - 3, hint + 3]) {
        if (ln >= 1 && ln <= preferred.lines.length && preferred.lines[ln - 1].includes(oldText)) {
          matchedFile = preferred.file;
          matchedLine = ln;
          break;
        }
      }
      if (matchedLine === -1) {
        for (let i = 0; i < preferred.lines.length; i++) {
          if (preferred.lines[i].includes(oldText)) {
            matchedFile = preferred.file;
            matchedLine = i + 1;
            break;
          }
        }
      }
    }

    if (matchedLine === -1) {
      for (const [secKey, obj] of sectionFiles.entries()) {
        for (let i = 0; i < obj.lines.length; i++) {
          if (obj.lines[i].includes(oldText)) {
            matchedSection = secKey;
            matchedFile = obj.file;
            matchedLine = i + 1;
            break;
          }
        }
        if (matchedLine !== -1) break;
      }
    }

    const rejectReasons: string[] = [];
    if (matchedLine === -1) {
      rejectReasons.push('old_text 在正文原稿中未逐字匹配（禁止编造/截改原句）');
    }

    // 2. Local 3.0 banned-word & hygiene guard
    rejectReasons.push(...checkNewTextAgainst30Guard(oldText, newText));

    if (rejectReasons.length > 0) {
      rejected.push({
        ...s,
        chapter,
        old_text: oldText,
        new_text: newText,
        rejection_reasons: rejectReasons,
      });
      continue;
    }

    const dedupeKey = `${matchedFile}:${matchedLine}:${oldText}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    accepted.push({
      ...s,
      chapter,
      file: matchedFile,
      section: matchedSection,
      verified_line: matchedLine,
      old_text: oldText,
      new_text: newText,
      reason: String(s.reason || '').trim(),
    });
  }

  return { accepted, rejected };
}

// ==========================
// Corpus Loading
// ==========================

function collectChapterGroups(root: string, cliFiles: string[]): {
  chapter: string;
  title: string;
  sections: SectionInput[];
}[] {
  const groups = new Map<string, { title: string; sections: SectionInput[] }>();

  if (cliFiles.length > 0) {
    for (const arg of cliFiles) {
      const full = resolve(root, arg);
      if (!existsSync(full)) continue;
      const rel = relative(root, full).replace(/\\/g, '/');
      const m = rel.match(/(vol\d+)\/(ch\d+)-(s\d+)\.md$/);
      const chapter = m ? `${m[1]}/${m[2]}` : dirname(rel);
      const section = m ? m[3] : basename(rel, '.md');
      if (!groups.has(chapter)) {
        const chFile = m ? resolve(root, `drafts/${m[1]}/${m[2]}.md`) : '';
        const title =
          chFile && existsSync(chFile)
            ? (readFileSync(chFile, 'utf8').split('\n')[0] || '').replace(/^#\s*/, '').trim()
            : chapter;
        groups.set(chapter, { title, sections: [] });
      }
      groups.get(chapter)!.sections.push({
        chapter,
        file: rel,
        section,
        content: readFileSync(full, 'utf8'),
      });
    }
  } else {
    for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
      const dir = resolve(root, 'drafts', vol);
      if (!existsSync(dir)) continue;
      const entries = readdirSync(dir).sort();
      for (const f of entries) {
        const m = f.match(/^(ch\d+)-(s\d+)\.md$/);
        if (!m) continue;
        const ch = m[1];
        const sec = m[2];
        const chapter = `${vol}/${ch}`;
        if (!groups.has(chapter)) {
          const chFile = resolve(dir, `${ch}.md`);
          const title = existsSync(chFile)
            ? (readFileSync(chFile, 'utf8').split('\n')[0] || '').replace(/^#\s*/, '').trim()
            : chapter;
          groups.set(chapter, { title, sections: [] });
        }
        groups.get(chapter)!.sections.push({
          chapter,
          file: `drafts/${vol}/${f}`,
          section: sec,
          content: readFileSync(resolve(dir, f), 'utf8'),
        });
      }
    }
  }

  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([chapter, v]) => ({
      chapter,
      title: v.title,
      sections: v.sections.sort((a, b) => a.section.localeCompare(b.section)),
    }));
}

function buildOfflineSummary(scans: ChapterOfflineScan[]): OfflineSummary {
  const byFamily: OfflineSummary['cliches']['by_family'] = {
    SFX_TEMPLATE: { raw: 0, flagged: 0, cross_section_flagged: 0 },
    HEART_TIC: { raw: 0, flagged: 0, cross_section_flagged: 0 },
    BROW_LIP_TIC: { raw: 0, flagged: 0, cross_section_flagged: 0 },
    STORYTELLER_CLICHE: { raw: 0, flagged: 0, cross_section_flagged: 0 },
  };

  let totalSections = 0;
  let totalCjk = 0;
  let s1 = 0,
    s2 = 0,
    s3 = 0,
    s4 = 0;
  let rawTotal = 0,
    flaggedTotal = 0,
    crossFlaggedTotal = 0;
  let bwHigh = 0,
    bwMed = 0,
    deHigh = 0,
    deMed = 0;
  let llmEligible = 0;

  for (const sc of scans) {
    totalSections += sc.sections.length;
    totalCjk += sc.totalCjk;
    for (const h of sc.syntaxHits) {
      if (h.code === 'S1') s1++;
      else if (h.code === 'S2') s2++;
      else if (h.code === 'S3') s3++;
      else if (h.code === 'S4') s4++;
    }
    for (const occ of sc.clicheAllOccurrences) {
      rawTotal++;
      byFamily[occ.family].raw++;
    }
    for (const fl of sc.clicheFlaggedHits) {
      flaggedTotal++;
      byFamily[fl.family].flagged++;
      if (fl.crossSection) {
        crossFlaggedTotal++;
        byFamily[fl.family].cross_section_flagged++;
      }
    }
    for (const p of sc.prosodyHits) {
      if (p.kind === 'TTS_BREATH_WALL') {
        if (p.severity === 'HIGH') bwHigh++;
        else bwMed++;
      } else {
        if (p.severity === 'HIGH') deHigh++;
        else deMed++;
      }
    }
    llmEligible += extractLLMEligibleItems(sc).length;
  }

  return {
    generated_at: new Date().toISOString(),
    window_cjk: SLIDING_WINDOW_CJK,
    chapters_scanned: scans.length,
    sections_scanned: totalSections,
    total_cjk: totalCjk,
    syntax: { total: s1 + s2 + s3 + s4, S1: s1, S2: s2, S3: s3, S4: s4 },
    cliches: {
      raw_total: rawTotal,
      flagged_total: flaggedTotal,
      cross_section_flagged: crossFlaggedTotal,
      by_family: byFamily,
    },
    prosody: {
      total: bwHigh + bwMed + deHigh + deMed,
      tts_breath_wall_total: bwHigh + bwMed,
      tts_breath_wall_high: bwHigh,
      tts_breath_wall_med: bwMed,
      triple_de_total: deHigh + deMed,
      triple_de_high: deHigh,
      triple_de_med: deMed,
    },
    llm_eligible_total: llmEligible,
  };
}

// ==========================
// Mode 1: Self-Test Suite
// ==========================

function runSelfTest(): void {
  const filler = (n: number) => '秋风卷着残叶掠过青石官道。'.repeat(Math.ceil(n / 13)).slice(0, n);

  const tests: { name: string; run: () => { ok: boolean; detail: string } }[] = [
    {
      name: '1. [S1:先动后静] 捕获欧化先动后静补描，放行「只见」白名单',
      run: () => {
        const hitText = '那汉子勒住马缰，袖口沾着干透的泥浆。';
        const safeText = '那汉子勒住马缰，只见袖口沾着干透的泥浆。';
        const h1 = probeSyntaxLine('test/ch01', 't.md', 's01', 1, hitText);
        const h2 = probeSyntaxLine('test/ch01', 't.md', 's01', 2, safeText);
        const ok = h1.some((x) => x.code === 'S1') && !h2.some((x) => x.code === 'S1');
        return { ok, detail: `hit=${h1.map((x) => x.code).join(',')} | safe=${h2.map((x) => x.code).join(',') || 'NONE'}` };
      },
    },
    {
      name: '2. [S2:欧化独立主格] 捕获身份/年龄句直接硬挂持续态「着」',
      run: () => {
        const text = '这人姓程名顺，四十多岁年纪，裹着羊皮旧袄，揣着一柄短刀。';
        const hits = probeSyntaxLine('test/ch01', 't.md', 's01', 1, text);
        const ok = hits.some((x) => x.code === 'S2');
        return { ok, detail: `codes=${hits.map((x) => x.code).join(',') || 'NONE'}` };
      },
    },
    {
      name: '3. [S3:连缀三个「着」] 捕获多「着」叠床并过滤非体貌词',
      run: () => {
        const badText = '他蹲在屋檐下嚼着干饼盯着巷口数着步子。';
        const cleanText = '他沿着河岸趁着夜色往前走，着实不敢耽搁。';
        const hBad = probeSyntaxLine('test/ch01', 't.md', 's01', 1, badText);
        const hClean = probeSyntaxLine('test/ch01', 't.md', 's01', 2, cleanText);
        const ok = hBad.some((x) => x.code === 'S3') && !hClean.some((x) => x.code === 'S3');
        return { ok, detail: `bad=${hBad.map((x) => x.tag).join(',')} | clean=${hClean.length}` };
      },
    },
    {
      name: '4. [S4:物作主语缩句暗换] 捕获兵器/风雪作主语后无主语切人体心理动作',
      run: () => {
        const text = '一根铁枪扫中左肋，痛得咬牙翻身退了三步。';
        const hits = probeSyntaxLine('test/ch01', 't.md', 's01', 1, text);
        const ok = hits.some((x) => x.code === 'S4');
        return { ok, detail: `codes=${hits.map((x) => x.code).join(',') || 'NONE'}` };
      },
    },
    {
      name: '5. [3,000字滑窗碰撞 >=3 捕获] 跨节连续流中第 2、3 次命中被标出，首条保留',
      run: () => {
        const s1 = `周衡心头一沉，按住剑柄。${filler(900)}他听见脚步声，心口猛震。`;
        const s2 = `${filler(900)}沈荇转过屋角，心中陡凛，顺手灭了油灯。`;
        const scan = scanChapterSections('test/ch02', '测试回', [
          { chapter: 'test/ch02', file: 'ch02-s01.md', section: 's01', content: s1 },
          { chapter: 'test/ch02', file: 'ch02-s02.md', section: 's02', content: s2 },
        ]);
        const heartAll = scan.clicheAllOccurrences.filter((x) => x.family === 'HEART_TIC');
        const heartFlagged = scan.clicheFlaggedHits.filter((x) => x.family === 'HEART_TIC');
        const hasCross = heartFlagged.some((x) => x.crossSection);
        const ok = heartAll.length === 3 && heartFlagged.length === 2 && hasCross;
        return {
          ok,
          detail: `raw=${heartAll.length}, flagged=${heartFlagged.length}, crossSection=${hasCross}`,
        };
      },
    },
    {
      name: '6. [3,000字滑窗边界放行] 窗内仅 2 次（或第 3 次距首条 >3,000 汉字）不误报',
      run: () => {
        const s1 = `木门啪的一声脆响。${filler(1200)}窗框咔嚓的一声裂响。`;
        const s2 = `${filler(2200)}院墙外轰的一声闷响。`;
        // Distances: hit0@~2, hit1@~1208, hit2@~3418 -> hit2-hit0 > 3000, window has max 2 hits
        const scan = scanChapterSections('test/ch03', '测试回', [
          { chapter: 'test/ch03', file: 'ch03-s01.md', section: 's01', content: s1 },
          { chapter: 'test/ch03', file: 'ch03-s02.md', section: 's02', content: s2 },
        ]);
        const sfxAll = scan.clicheAllOccurrences.filter((x) => x.family === 'SFX_TEMPLATE');
        const sfxFlagged = scan.clicheFlaggedHits.filter((x) => x.family === 'SFX_TEMPLATE');
        // Also test BROW_LIP_TIC with exactly 2 hits
        const scan2 = scanChapterSections('test/ch03b', '测试回B', [
          { chapter: 'test/ch03b', file: 'ch03b-s01.md', section: 's01', content: '他眉头微皱，又见来人嘴角一挑。' },
        ]);
        const browFlagged = scan2.clicheFlaggedHits.filter((x) => x.family === 'BROW_LIP_TIC');
        const ok = sfxAll.length === 3 && sfxFlagged.length === 0 && browFlagged.length === 0;
        return {
          ok,
          detail: `sfxRaw=${sfxAll.length}, sfxFlagged=${sfxFlagged.length}, brow2Flagged=${browFlagged.length}`,
        };
      },
    },
    {
      name: '7. [Family D 旧评书套语] 捕获「千钧一发之际」与「说时迟，那时快」及簇集',
      run: () => {
        const text =
          '说时迟，那时快，一柄短刀已刺到咽喉。\n千钧一发之际，周衡横剑格开了来锋。';
        const scan = scanChapterSections('test/ch04', '测试回', [
          { chapter: 'test/ch04', file: 'ch04-s01.md', section: 's01', content: text },
        ]);
        const dHits = scan.clicheFlaggedHits.filter((x) => x.family === 'STORYTELLER_CLICHE');
        const ok = dHits.length === 2 && dHits.every((x) => x.isCluster && x.severity === 'HIGH');
        return {
          ok,
          detail: `hits=${dHits.map((x) => `${x.match}(${x.severity})`).join(', ')}`,
        };
      },
    },
    {
      name: '8. [TTS_BREATH_WALL] >36 标 HIGH、31..36 标 MED、<=30 放行且忽略对白长句',
      run: () => {
        // 39 CJK clause (HIGH)
        const highClause = '那名身着藏青短打的瘦高汉子自墙头翻落之后借着廊柱阴影悄无声息摸到东偏院木窗底下。';
        // 34 CJK clause (MED)
        const medClause = '周衡提着长剑迎着寒风沿着积雪半尺厚的青石小径一步步往后山破庙深处行去。';
        // 30 CJK clause (CLEAN boundary <= 30)
        const cleanClause = '周衡提着长剑沿着积雪半尺厚的青石小径一步步往后山破庙深处行去。';
        // Long dialogue (ignored) + short narration (clean)
        const dlgLine =
          '那老汉叹道：「俺们庄子打从前年发大水之后便颗粒无收如今连官府催粮的差役都不肯进门讨这笔糊涂账了。」说完转身回屋。';
        const hHigh = probeProsodyLine('t', 'f', 's01', 1, highClause);
        const hMed = probeProsodyLine('t', 'f', 's01', 2, medClause);
        const hClean = probeProsodyLine('t', 'f', 's01', 3, cleanClause);
        const hDlg = probeProsodyLine('t', 'f', 's01', 4, dlgLine);
        const ok =
          hHigh.some((x) => x.kind === 'TTS_BREATH_WALL' && x.severity === 'HIGH') &&
          hMed.some((x) => x.kind === 'TTS_BREATH_WALL' && x.severity === 'MED') &&
          hClean.filter((x) => x.kind === 'TTS_BREATH_WALL').length === 0 &&
          hDlg.filter((x) => x.kind === 'TTS_BREATH_WALL').length === 0;
        return {
          ok,
          detail: `high=${hHigh.map((x) => `${x.severity}:${x.metric}`).join(',')} | med=${hMed.map((x) => `${x.severity}:${x.metric}`).join(',')} | clean30=${hClean.length} | dlg=${hDlg.length}`,
        };
      },
    },
    {
      name: '9. [TRIPLE_DE] 捕获单旁白句 >=3 个「的」，放行 2 个「的」及对白内「的」',
      run: () => {
        const bad = '墙角那张缺了腿的破桌上的油灯的火苗晃了晃。';
        const clean = '墙角那张缺腿的破桌上的油灯晃了晃。';
        const dlg = '沈荇笑道：「你的剑、他的刀、咱们的马，哪一样不是旧的？」她收起笑意。';
        const hBad = probeProsodyLine('t', 'f', 's01', 1, bad);
        const hClean = probeProsodyLine('t', 'f', 's01', 2, clean);
        const hDlg = probeProsodyLine('t', 'f', 's01', 3, dlg);
        const ok =
          hBad.some((x) => x.kind === 'TRIPLE_DE' && x.metric === 3) &&
          !hClean.some((x) => x.kind === 'TRIPLE_DE') &&
          !hDlg.some((x) => x.kind === 'TRIPLE_DE');
        return {
          ok,
          detail: `bad=${hBad.map((x) => `${x.kind}:${x.metric}`).join(',')} | clean=${hClean.length} | dlg=${hDlg.length}`,
        };
      },
    },
    {
      name: '10. [本地 3.0 红线守卫] 拦杀并非/霎时/瞳孔/旁白感叹号/左右翻手，放行纯正金庸白描',
      run: () => {
        const r1 = checkNewTextAgainst30Guard('他心头一沉，左手拔剑。', '他并非害怕，霎时瞳孔一缩，左手拔剑！');
        const r2 = checkNewTextAgainst30Guard('他心头一沉，左手拔剑。', '他停住脚步，右手拔剑。');
        const r3 = checkNewTextAgainst30Guard('他心头一沉，左手拔剑。', '他停住脚步，左手掣出长剑。');
        const ok = r1.length >= 3 && r2.length >= 2 && r3.length === 0;
        return {
          ok,
          detail: `badBanned=${r1.length}, flipHand=${r2.length}, clean=${r3.length}`,
        };
      },
    },
  ];

  let passed = 0;
  for (const tc of tests) {
    const res = tc.run();
    console.log(`  [${res.ok ? 'PASS' : 'FAIL'}] ${tc.name} -> ${res.detail}`);
    if (res.ok) passed++;
  }
  console.log(`\nPROSODY & CLICHES SELF-TEST SUMMARY: ${passed}/${tests.length} passed`);
  if (passed !== tests.length) process.exit(1);
}

// ==========================
// Mode 2: DeepSeek Concurrent LLM Audit & Rewrite Generator
// ==========================

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '25', 10));

const LLM_SYSTEM_PROMPT = `你是传统金庸式武侠长篇《河岳正气歌》的「句法微套语脱敏与评书气口精修总编」。
你会收到某一回中**已被离线引擎精确标出的问题清单**（仅限四类：① 3,000 字滑窗内重复碰撞的第 2/3+ 次微套语；② [S1–S4] 欧化/缩句语病；③ >36 汉字的评书憋气长小句；④ 单句 >=3 个「的」的拖沓旁白）。

### 铁律（违背任何一条则整条改写直接作废）：
1. **绝不增删剧情事件，绝不篡改空间坐标、方位（严禁改动「左」「右」二字）、道具数量、人物伤势或状态**；
2. **严禁引入任何 3.0 封禁词与现代/AI/网文腔**：
   - 绝对禁用：并非、并不、反倒、非但、岂不是、这就是说、不是……而是、霎时、瞬间、一丝、一抹、一缕、瞳孔、瞳仁、眸子、眸色、眼底、薄唇、硬生生、硬是、生生、莫名、仿佛、似乎、指节泛白/发白/一紧、心头一紧、指腹、稳稳、赫然、犹自、兀自、颔首、斑驳、细碎、下意识、本能、视线、视野、压迫感、空气、情绪、氛围、暴喝、暴起、狞笑、嗤笑、冷哼、鸦雀无声、死寂、电光石火、虎目、虎躯、那厮、铁锤、铁骨朵、算盘、千钧一发、说时迟那时快、括号（）与弯引号“”；
   - **旁白严禁使用感叹号（！）**，直角引号「」必须严格保持配对不变；
3. **精准脱敏与评书断句**：
   - 滑窗重复的微套语（如「啪的一声脆响」「心头一沉」「眉头微皱」）：删去模板壳子，改落具体动作、器物实态、呼吸停顿或直切下文，使 3,000 字内同类微套语绝不撞车；
   - [S1–S4] 语病：S1 拆成两句或补出目光/转折，S2 把身份句与穿戴句断句重起主语，S3 删去多余「着」改用利落动词，S4 补清主语不暗换；
   - TTS 憋气长句（>36 字）与三「的」句：按评书老先生换气节奏，一刀切成 10–24 字的爽利短小句，把连环「的」字定语拆为先后动作短句，念出来抑扬顿挫、有筋骨有触感；
4. **逐字保真**：每条 \`old_text\` 必须从给定原文行中**逐字原样截取**（10–65 字，尽量覆盖完整需改短句），以便机器精确核验定位。若某条离线候选经判断纯属误报、原文气韵已极佳，可跳过不改。

【严格输出合法 JSON（不要 Markdown 代码块外多余文字）】：
{
  "rewrites": [
    {
      "item_id": "vol1/ch01#C1",
      "section": "s02",
      "line": 18,
      "category": "CLICHE:HEART_TIC",
      "old_text": "原文逐字截取的待改片段",
      "new_text": "脱敏断句后的金庸风精修片段",
      "reason": "一句话说明去套语/修语病/顺气口之理（30字以内）"
    }
  ]
}`;

async function auditChapterLLM(
  scan: ChapterOfflineScan,
  items: FlaggedAuditItem[],
  sectionFiles: Map<string, { file: string; lines: string[]; fullText: string }>
): Promise<ChapterLLMResult> {
  const itemBlock = items
    .map(
      (it) =>
        `[${it.id}] (${it.section}:L${it.line}) [${it.severity}][${it.category}]\n  诊断：${it.detail}\n  原文行：${it.rawLine}`
    )
    .join('\n\n');

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const effort = attempt === 1 ? REASONING_EFFORT : attempt === 2 ? 'low' : 'none';
    const useModel = attempt >= 3 ? 'deepseek-chat' : MODEL;
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(attempt === 1 ? 210_000 : 120_000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          model: useModel,
          ...(effort !== 'none' ? { reasoning_effort: effort } : {}),
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: LLM_SYSTEM_PROMPT },
            {
              role: 'user',
              content: `回次：${scan.chapter} · ${scan.title}（共 ${items.length} 处待精修候选）\n\n请逐条审核以下候选，仅对确需脱敏/修语病/顺气口之处给出严格守 3.0 红线的精准改写 JSON：\n\n${itemBlock}`,
            },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{"rewrites":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { rewrites: [] };
      }
      const rawList: RawRewriteSuggestion[] = Array.isArray(parsed.rewrites) ? parsed.rewrites : [];
      const { accepted, rejected } = verifyChapterRewrites(scan.chapter, sectionFiles, rawList);

      return {
        chapter: scan.chapter,
        title: scan.title,
        flagged_count: items.length,
        accepted,
        rejected,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        cache_hit_tokens: data?.usage?.prompt_cache_hit_tokens || 0,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed LLM prosody/cliché audit for ${scan.chapter}: ${String(lastErr)}`);
}

function writeLLMReports(offlineSummary: OfflineSummary, results: ChapterLLMResult[]): void {
  mkdirSync('reports', { recursive: true });
  const sorted = [...results].sort((a, b) => a.chapter.localeCompare(b.chapter));
  const totalFlagged = sorted.reduce((s, r) => s + r.flagged_count, 0);
  const totalAccepted = sorted.reduce((s, r) => s + r.accepted.length, 0);
  const totalRejected = sorted.reduce((s, r) => s + r.rejected.length, 0);

  const byCat: Record<string, { accepted: number; rejected: number }> = {};
  for (const r of sorted) {
    for (const a of r.accepted) {
      byCat[a.category] = byCat[a.category] ?? { accepted: 0, rejected: 0 };
      byCat[a.category].accepted++;
    }
    for (const rej of r.rejected) {
      byCat[rej.category] = byCat[rej.category] ?? { accepted: 0, rejected: 0 };
      byCat[rej.category].rejected++;
    }
  }

  writeFileSync(
    AUDIT_JSON_PATH,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        offline_summary: offlineSummary,
        llm_chapters_processed: sorted.length,
        total_flagged_sent: totalFlagged,
        total_accepted: totalAccepted,
        total_rejected: totalRejected,
        by_category: byCat,
        chapters: sorted,
      },
      null,
      2
    )
  );

  const md: string[] = [
    '# 《河岳正气歌》句法微套语脱敏与评书朗读气口精修审计报告',
    '',
    `> 离线扫描：**${offlineSummary.chapters_scanned} 回 / ${offlineSummary.sections_scanned} 节**（${offlineSummary.total_cjk.toLocaleString()} 汉字）｜送审候选：**${totalFlagged} 处**｜通过本地核验改写：**${totalAccepted} 处**｜守卫拦截驳回：**${totalRejected} 处**`,
    '',
    '## 一、离线扫描与核验总览',
    '',
    '| 维度 | 统计 |',
    '|---|---|',
    `| [S1–S4] 语病探针 | 总计 ${offlineSummary.syntax.total}（S1=${offlineSummary.syntax.S1} / S2=${offlineSummary.syntax.S2} / S3=${offlineSummary.syntax.S3} / S4=${offlineSummary.syntax.S4}） |`,
    `| 3,000 字滑窗微套语（原始 / 标出 / 跨节） | 总计 ${offlineSummary.cliches.raw_total} / ${offlineSummary.cliches.flagged_total} / 跨节 ${offlineSummary.cliches.cross_section_flagged} |`,
    `| — SFX_TEMPLATE（X的一声Y响） | ${offlineSummary.cliches.by_family.SFX_TEMPLATE.raw} / ${offlineSummary.cliches.by_family.SFX_TEMPLATE.flagged} / 跨节 ${offlineSummary.cliches.by_family.SFX_TEMPLATE.cross_section_flagged} |`,
    `| — HEART_TIC（心头一沉/凛…） | ${offlineSummary.cliches.by_family.HEART_TIC.raw} / ${offlineSummary.cliches.by_family.HEART_TIC.flagged} / 跨节 ${offlineSummary.cliches.by_family.HEART_TIC.cross_section_flagged} |`,
    `| — BROW_LIP_TIC（眉头微皱/嘴角一挑…） | ${offlineSummary.cliches.by_family.BROW_LIP_TIC.raw} / ${offlineSummary.cliches.by_family.BROW_LIP_TIC.flagged} / 跨节 ${offlineSummary.cliches.by_family.BROW_LIP_TIC.cross_section_flagged} |`,
    `| — STORYTELLER_CLICHE（千钧一发/说时迟那时快） | ${offlineSummary.cliches.by_family.STORYTELLER_CLICHE.raw} / ${offlineSummary.cliches.by_family.STORYTELLER_CLICHE.flagged} |`,
    `| 评书气口壁垒（TTS_BREATH_WALL） | 总计 ${offlineSummary.prosody.tts_breath_wall_total}（HIGH >36字=${offlineSummary.prosody.tts_breath_wall_high} / MED 31..36字=${offlineSummary.prosody.tts_breath_wall_med}） |`,
    `| 连环「的」字句（TRIPLE_DE >=3） | 总计 ${offlineSummary.prosody.triple_de_total}（HIGH >=4的=${offlineSummary.prosody.triple_de_high} / MED 3的=${offlineSummary.prosody.triple_de_med}） |`,
    '',
    '## 二、逐回核验改写清单',
    '',
  ];

  for (const r of sorted) {
    if (r.accepted.length === 0 && r.rejected.length === 0) continue;
    md.push(
      `### ${r.chapter} · ${r.title}（送审=${r.flagged_count} | 通过=${r.accepted.length} | 拦截=${r.rejected.length}）`,
      ''
    );
    for (const a of r.accepted) {
      md.push(
        `- **[PASS][${a.category}]** \`${a.file}:L${a.verified_line}\``,
        `  - 原文：「${a.old_text}」`,
        `  - 建议：「${a.new_text}」`,
        `  - 理据：${a.reason}`
      );
    }
    for (const rej of r.rejected) {
      md.push(
        `- **[REJECTED][${rej.category}]** \`${rej.section}:L${rej.line}\` — 拦截原因：${rej.rejection_reasons.join('；')}`,
        `  - 原文：「${rej.old_text}」`,
        `  - 驳回稿：「${rej.new_text}」`
      );
    }
    md.push('');
  }

  writeFileSync(AUDIT_MD_PATH, md.join('\n'));
  console.log(
    `\nPROSODY_CLICHES_LLM_DONE chapters=${sorted.length} sent=${totalFlagged} accepted=${totalAccepted} rejected=${totalRejected}`
  );
  console.log(`Wrote ${AUDIT_JSON_PATH} & ${AUDIT_MD_PATH}`);
}

// ==========================
// CLI Entry
// ==========================

async function main() {
  const root = resolve(import.meta.dir, '..');
  const args = process.argv.slice(2);

  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const isLLM = args.includes('--llm');
  const fresh = args.includes('--fresh');
  const chArgIdx = args.indexOf('--chapters');
  const filterSet =
    chArgIdx >= 0 && args[chArgIdx + 1]
      ? new Set(args[chArgIdx + 1].split(',').map((s) => s.trim()))
      : null;

  const cliFiles: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--chapters') {
      i++;
      continue;
    }
    if (!a.startsWith('--')) cliFiles.push(a);
  }

  const groups = collectChapterGroups(root, cliFiles);
  const scans: ChapterOfflineScan[] = [];
  for (const g of groups) {
    if (filterSet && !filterSet.has(g.chapter)) continue;
    scans.push(scanChapterSections(g.chapter, g.title, g.sections, SLIDING_WINDOW_CJK));
  }

  const summary = buildOfflineSummary(scans);

  // Always write offline report JSON
  mkdirSync(resolve(root, 'reports'), { recursive: true });
  writeFileSync(
    resolve(root, OFFLINE_JSON_PATH),
    JSON.stringify(
      {
        summary,
        chapters: scans.map((sc) => ({
          chapter: sc.chapter,
          title: sc.title,
          total_cjk: sc.totalCjk,
          syntax_hits: sc.syntaxHits,
          cliche_all_count: sc.clicheAllOccurrences.length,
          cliche_flagged_hits: sc.clicheFlaggedHits,
          prosody_hits: sc.prosodyHits,
          llm_eligible_count: extractLLMEligibleItems(sc).length,
        })),
      },
      null,
      2
    )
  );

  // Print crisp offline summary stats
  console.log('=== PROSODY & CLICHES OFFLINE SCAN ===');
  console.log(
    `Scope: ${summary.chapters_scanned} chapters | ${summary.sections_scanned} sections | ${summary.total_cjk.toLocaleString()} CJK chars | window=${summary.window_cjk} CJK`
  );
  console.log(
    `[Syntax S1-S4]   TOTAL=${summary.syntax.total} (S1=${summary.syntax.S1} | S2=${summary.syntax.S2} | S3=${summary.syntax.S3} | S4=${summary.syntax.S4})`
  );
  console.log(
    `[Cliché 3k-Win]  RAW=${summary.cliches.raw_total} | FLAGGED=${summary.cliches.flagged_total} (cross-section=${summary.cliches.cross_section_flagged})`
  );
  for (const fam of CLICHE_FAMILIES) {
    const st = summary.cliches.by_family[fam.family];
    console.log(
      `  - ${fam.family.padEnd(19)} raw=${String(st.raw).padStart(4)} | flagged=${String(st.flagged).padStart(4)} | cross_sec=${st.cross_section_flagged}`
    );
  }
  console.log(
    `[TTS Prosody]    TOTAL=${summary.prosody.total} | BREATH_WALL=${summary.prosody.tts_breath_wall_total} (HIGH >36=${summary.prosody.tts_breath_wall_high}, MED 31..36=${summary.prosody.tts_breath_wall_med}) | TRIPLE_DE=${summary.prosody.triple_de_total} (HIGH >=4=${summary.prosody.triple_de_high}, MED 3=${summary.prosody.triple_de_med})`
  );
  console.log(`[LLM Eligible]   ${summary.llm_eligible_total} flagged items ready for --llm pass`);

  // Print top 10 hotspot chapters
  const hotspots = [...scans]
    .map((sc) => ({
      chapter: sc.chapter,
      eligible: extractLLMEligibleItems(sc).length,
      syntax: sc.syntaxHits.length,
      cliche: sc.clicheFlaggedHits.length,
      bwHigh: sc.prosodyHits.filter((p) => p.kind === 'TTS_BREATH_WALL' && p.severity === 'HIGH').length,
      tripleDe: sc.prosodyHits.filter((p) => p.kind === 'TRIPLE_DE').length,
    }))
    .sort((a, b) => b.eligible - a.eligible)
    .slice(0, 10);

  console.log('\nTop 10 Hotspot Chapters (LLM-eligible items):');
  for (const h of hotspots) {
    console.log(
      `  ${h.chapter}  total=${String(h.eligible).padStart(3)}  (cliche=${h.cliche}, syntax=${h.syntax}, bwHIGH=${h.bwHigh}, tripleDe=${h.tripleDe})`
    );
  }
  console.log(`\nSaved offline report -> ${OFFLINE_JSON_PATH}`);

  if (!isLLM) return;

  // Mode 2: LLM Pass
  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY for --llm mode');
    process.exit(1);
  }

  const cacheFull = resolve(root, CACHE_PATH);
  if (fresh && !filterSet && existsSync(cacheFull)) {
    unlinkSync(cacheFull);
  }

  const cache = new Map<string, ChapterLLMResult>();
  if (existsSync(cacheFull)) {
    for (const ln of readFileSync(cacheFull, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const entry = JSON.parse(ln) as ChapterLLMResult;
        if (entry.chapter) cache.set(entry.chapter, entry);
      } catch {
        // ignore partial line
      }
    }
  }

  const groupMap = new Map(groups.map((g) => [g.chapter, g]));
  const targets: { scan: ChapterOfflineScan; items: FlaggedAuditItem[] }[] = [];
  for (const sc of scans) {
    const items = extractLLMEligibleItems(sc);
    if (items.length === 0) {
      if (!cache.has(sc.chapter)) {
        cache.set(sc.chapter, {
          chapter: sc.chapter,
          title: sc.title,
          flagged_count: 0,
          accepted: [],
          rejected: [],
          prompt_tokens: 0,
          completion_tokens: 0,
          cache_hit_tokens: 0,
        });
      }
      continue;
    }
    if (!fresh && cache.has(sc.chapter)) continue;
    targets.push({ scan: sc, items });
  }

  console.log(
    `\nStarting Prosody & Clichés Audit (--llm): pending=${targets.length}, cached=${cache.size}, concurrency=${CONCURRENCY}, model=${MODEL}`
  );

  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < targets.length) {
      const cur = targets[idx++];
      const g = groupMap.get(cur.scan.chapter)!;
      const sectionFiles = new Map<string, { file: string; lines: string[]; fullText: string }>();
      for (const s of g.sections) {
        sectionFiles.set(s.section, {
          file: s.file,
          lines: s.content.split(/\r?\n/),
          fullText: s.content,
        });
      }
      const res = await auditChapterLLM(cur.scan, cur.items, sectionFiles);
      cache.set(cur.scan.chapter, res);
      appendFileSync(cacheFull, JSON.stringify(res) + '\n');
      done++;
      console.log(
        `[${done}/${targets.length}] ${cur.scan.chapter}: flagged=${res.flagged_count} accepted=${res.accepted.length} rejected=${res.rejected.length} (tok=${res.prompt_tokens}+${res.completion_tokens})`
      );
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, Math.max(1, targets.length)) }, () => worker())
  );
  writeLLMReports(summary, [...cache.values()]);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
