#!/usr/bin/env bun
/**
 * 《河岳正气歌》Engine 5：存量 MED 报告与「隔衣跨距报穴位」对抗式收割引擎
 *
 * 四模式架构：
 *   1. 自测模式（零 API 消耗，确定性单元测试，任一失败退出码 1）：
 *      bun scripts/triage-med-candidates.ts --self-test
 *
 *   2. 离线候选盘点模式（默认，零 API 消耗）：
 *      bun scripts/triage-med-candidates.ts [--chapters vol1/ch01,vol3/ch32]
 *      - 读取 reports/director-logic-audit.json 与 reports/bloat-audit.json 中的全部 MED 条目
 *      - 逐条校验 quote 是否仍逐字存在于 drafts/（过滤已解决条目）
 *      - 扫描全书 300 节正文执行「隔衣/跨距报穴位雷达」（Acupoint Radar）
 *      - 为每条存活候选切片 ±2 行正文 + 加载对应回空间图谱硬锁节选
 *      - 输出精确存活统计（director MED、bloat MED、acupoint hits）
 *
 *   3. 对抗式红蓝终审模式（仅生成干跑报告，绝不改写 drafts/）：
 *      bun scripts/triage-med-candidates.ts --llm [--fresh] [--chapters vol1/ch01,...]
 *      - 明确向 DeepSeek 预警约 40% MED 条目为过度苛责误报
 *      - 仅在同时满足 (a) 真实光学/物理/冗余/隔衣报穴硬伤 (b) 手术刀级微创替换
 *        (c) 零触碰空间/道具/动机硬锁且零引入 3.0 禁词 时核准 action:"FIX"，否则 SKIP
 *      - 逐条经过本地确定性校验（verbatim 存在性 + 3.0 禁词 + 旁白感叹号 + 改幅限制 + 引号配对）
 *      - 输出 reports/med-triage-audit.json 与 reports/med-triage-audit.md
 *
 *   4. 审定落盘与三闸门自动回滚模式（人工审批报告后执行）：
 *      bun scripts/triage-med-candidates.ts --apply [--chapters vol1/ch01,...]
 *      - 按回（chapter）原子应用 APPROVED_FIX、重装 chXX.md
 *      - 立刻运行 verify-chapters.ts、audit-epistemic.ts 与 audit-director-logic.ts --check-closed
 *      - 任一闸门返回非零即整回自动回滚至修改前快照并记录回滚账单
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
import { join, resolve } from 'node:path';

// ==========================
// Constants & Paths
// ==========================

const ROOT = resolve(import.meta.dir, '..');
const DIRECTOR_REPORT_PATH = join(ROOT, 'reports/director-logic-audit.json');
const BLOAT_REPORT_PATH = join(ROOT, 'reports/bloat-audit.json');
const TRIAGE_CACHE_PATH = join(ROOT, 'reports/med-triage-cache.jsonl');
const OUT_TRIAGE_JSON = join(ROOT, 'reports/med-triage-audit.json');
const OUT_TRIAGE_MD = join(ROOT, 'reports/med-triage-audit.md');
const OUT_APPLY_LOG = join(ROOT, 'reports/med-triage-apply-log.json');

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '20', 10));

const VOL_ATLAS_MAP: Record<string, string> = {
  vol1: 'wiki/locations/spatial-atlas/vol1-ch01-12.md',
  vol2: 'wiki/locations/spatial-atlas/vol2-ch13-24.md',
  vol3: 'wiki/locations/spatial-atlas/vol3-ch25-36.md',
  vol4: 'wiki/locations/spatial-atlas/vol4-ch37-48.md',
  vol5: 'wiki/locations/spatial-atlas/vol5-ch49-60.md',
};

// 绝对禁止由替换新引入的 3.0 封禁词（镜像 apply-grammar-fixes.ts + 增补高频防线）
export const FORBIDDEN_NEW_RE =
  /指腹|稳稳|眼底|霎时|瞬间|冷芒|颔首|兵卡|暗记|暗桩|暗礁|礁石|素手|纤手|眸|瞳|一丝|一抹|一缕|并非|并不|反倒|非但|岂不是|不仅|而且|并且|致使|导致|造成|使得|呈现|速度|船速|车速|语速|船艏|船艉|近距|全程|排山倒海|泰山压顶|皮笑肉不笑|狞笑|横肉|视线|本能|动脉|肺叶|与此同时|硬生生|赫然|犹自|斑驳|细碎|促狭|捉狭|虎目|虎躯|魂飞天外|魂飞魄散|亡魂皆冒|电光石火|鸦雀无声|面无人色|目眦欲裂|心胆俱裂|喇嘛|本座|坛主|最后通牒|真定卫|十指紧扣|十指轻扣|冷笑/;

export const PROTECTED_CANON_TOKENS = ['真定翼', '甘二成', '沈荇', '周衡'];

// 古典穴位名雷达词表
export const ACUPOINT_RE =
  /肩井|气海|膻中|檀中|章门|期门|风池|百会|命门|曲池|合谷|内关|神门|玉枕|哑门|涌泉|大椎|天突|廉泉|神阙|关元|中脘|极泉|灵台|至阳|中府|云门|环跳|委中|承山|太冲/g;

// 非穴位熟语/比喻排除模式（结合命中词局部窗口判断）
const NON_ACUPOINT_IDIOM_RE: Record<string, RegExp> = {
  太冲: /(?:瘟气|臭气|腥气|酒气|火气|药气|烟气|味儿?|气味|煞气|脾气)太冲/,
  命门: /(?:的|之|其|官|库|案|勾结|转运|死穴|生意|漕运|盐务)命门|(?:攥着|捏着|握着|装着|掐住).{0,18}命门/,
  云门: /(?:青|白|黑|乌|石|木|城|山|古|铁)云门|云门(?:寺|山|关|峡|渡|镇)/,
  灵台: /灵台(?:清明|一片清明|微明|守定|方寸|一震|空明)/,
};

// 近身贴体救治 / 拆衣拔针封毒 / 自行盘膝疗伤豁免线索
const INTIMATE_HEALING_RE =
  /拔针|挤血|锁毒|封毒|毒脉|解毒|敷药|金疮药|止血|包扎|疗伤|运功疗伤|点穴封血|点穴封毒|封穴|扯开.{0,10}(?:破衣|衣领|衣襟|袖口|肩头)|褪下衣衫|解开衣襟|袒开|贴近.{0,6}疗|替.{0,6}(?:点穴|封穴|止血|逼毒|锁毒|拔针)|导引真气|气沉(?:丹田|气海)|盘膝.{0,12}(?:运功|调息|归入气海)|自封.{0,6}穴|自点.{0,6}穴/;

// 隔衣/跨距/第三人称施暴或远处目击高危信号
const DISTANCE_OR_ROBE_CUE_RE =
  /按住|扣住|点中|击中|戳向|刺向|切向|拍向|震碎|猛力一震|隔着|隔空|顺着桌面|台侧|阶下|高台|十丈|数丈|数步|黑袍|长袍|僧袍|锦袍|华袍|棉袄|大步上前|执法僧|黑衣|披甲/;

// ==========================
// Types
// ==========================

export type CandidateSource = 'director' | 'bloat' | 'acupoint';

export interface TriageCandidate {
  id: string;
  source: CandidateSource;
  chapter: string; // e.g. "vol3/ch32"
  vol: string;     // e.g. "vol3"
  ch: string;      // e.g. "ch32"
  section: string; // e.g. "s05"
  file: string;    // relative path e.g. "drafts/vol3/ch32-s05.md"
  line: number;    // 1-based resolved current line number
  orig_line: number;
  category: string;
  severity: 'MED';
  quote: string;
  reason: string;
  hint: string;
  est_cut_chars?: number;
  matched_acupoints?: string[];
  context_lines: Array<{ line: number; text: string }>;
  atlas_excerpt: string;
}

export interface InventoryStats {
  director_raw_med: number;
  director_resolved_filtered: number;
  director_surviving: number;
  bloat_raw_med: number;
  bloat_resolved_filtered: number;
  bloat_surviving: number;
  acupoint_hits: number;
  total_surviving: number;
}

export interface RawLlmVerdict {
  id: string;
  action: 'FIX' | 'SKIP';
  old_text: string;
  new_text: string;
  reason: string;
}

export interface ChapterTriageCacheEntry {
  chapter: string;
  verdicts: RawLlmVerdict[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

export interface EvaluatedTriageItem {
  id: string;
  source: CandidateSource;
  chapter: string;
  file: string;
  line: number;
  category: string;
  orig_quote: string;
  orig_reason: string;
  status: 'APPROVED_FIX' | 'SKIPPED_FP';
  llm_action: 'FIX' | 'SKIP' | 'MISSING';
  old_text: string;
  new_text: string;
  delta_chars: number;
  triage_reason: string;
  guard_rejected?: boolean;
  guard_reason?: string;
}

export interface GuardResult {
  ok: boolean;
  reason?: string;
  resolvedLine?: number;
  deltaChars?: number;
}

// ==========================
// Pure Helpers (Exported for Unit Tests)
// ==========================

export function stripDialogue(line: string): string {
  return line.replace(/「[^」]*」/g, ' ').replace(/『[^』]*』/g, ' ');
}

export function quotesBalanced(s: string): boolean {
  const c1 = (s.match(/「/g) || []).length === (s.match(/」/g) || []).length;
  const c2 = (s.match(/『/g) || []).length === (s.match(/』/g) || []).length;
  return c1 && c2;
}

export function outsideBangCount(s: string): number {
  const stripped = stripDialogue(s);
  return (stripped.match(/！/g) || []).length;
}

export function maxSentenceLen(s: string): number {
  let max = 0;
  for (const part of s.split(/[。！？]/)) {
    const cjk = (part.match(/[\u4e00-\u9fff，、：；「」『』]/g) || []).length;
    if (cjk > max) max = cjk;
  }
  return max;
}

export function countCjk(s: string): number {
  return (s.match(/[\u4e00-\u9fff]/g) || []).length;
}

/**
 * 确定性校验某条 quote 是否仍逐字存在于目标正文中，并定位当前精确行号（1-based）。
 * 若已改写/消失则返回 -1。
 */
export function findVerbatimQuoteLine(lines: string[], quote: string, hintLine: number): number {
  if (!quote || !quote.trim()) return -1;
  const q = quote.trim();
  const fullText = lines.join('\n');
  if (!fullText.includes(q)) return -1;

  const hintIdx = Math.max(0, Math.min(lines.length - 1, (hintLine || 1) - 1));
  // Search nearest lines around hint first
  for (let delta = 0; delta <= 15; delta++) {
    for (const idx of delta === 0 ? [hintIdx] : [hintIdx - delta, hintIdx + delta]) {
      if (idx >= 0 && idx < lines.length && lines[idx].includes(q)) {
        return idx + 1;
      }
    }
  }
  // Fall back to full single-line scan
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(q)) return i + 1;
  }
  // Multi-line quote match: find line where quote starts
  const pos = fullText.indexOf(q);
  if (pos >= 0) {
    return fullText.slice(0, pos).split('\n').length;
  }
  return -1;
}

/**
 * 切片目标行前后 ±radius 行非空上下文（含准确行号）。
 */
export function sliceContextLines(
  lines: string[],
  centerLine: number,
  radius = 2,
): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  const start = Math.max(1, centerLine - radius);
  const end = Math.min(lines.length, centerLine + radius);
  for (let ln = start; ln <= end; ln++) {
    const t = lines[ln - 1];
    if (ln === centerLine || t.trim().length > 0) {
      out.push({ line: ln, text: t });
    }
  }
  return out;
}

/**
 * 「隔衣/跨距报穴位」雷达：扫描单节正文所有旁白行。
 * - 自动剥离对白（「…」『…』）
 * - 排除非穴位熟语（如「瘟气太冲」「勾结的命门」「云门寺」「灵台清明」）
 * - 放行近身拆衣救治/拔针封毒/自行盘膝疗伤等合理场景（如 ch51-s05 替韩青槐点穴封毒）
 * - 捕获旁白中隔衣/跨距/第三人称点出精确古典穴位名者（如 ch32-s05 按住桑吉肩井与气海）
 */
export function scanSectionAcupoints(
  lines: string[],
): Array<{ line: number; acupoints: string[]; quote: string; reason: string }> {
  const hits: Array<{ line: number; acupoints: string[]; quote: string; reason: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed === '* * *') continue;

    const narration = stripDialogue(trimmed);
    const re = new RegExp(ACUPOINT_RE.source, 'g');
    const found: string[] = [];
    let m: RegExpExecArray | null;

    while ((m = re.exec(narration)) !== null) {
      const term = m[0];
      const idiomRe = NON_ACUPOINT_IDIOM_RE[term];
      if (idiomRe) {
        const winStart = Math.max(0, m.index - 18);
        const winEnd = Math.min(narration.length, m.index + term.length + 12);
        const windowStr = narration.slice(winStart, winEnd);
        if (idiomRe.test(windowStr)) continue;
      }
      if (!found.includes(term)) found.push(term);
    }

    if (found.length === 0) continue;

    // Inspect local ±2 non-empty context for close-up healing / self-treatment exemption
    const ctxWindow = sliceContextLines(lines, i + 1, 2)
      .map((x) => x.text)
      .join('\n');

    if (INTIMATE_HEALING_RE.test(ctxWindow)) {
      continue;
    }

    // Extract concise verbatim quote centered on the first acupoint hit inside the raw line
    const firstTerm = found[0];
    const idxInRaw = trimmed.indexOf(firstTerm);
    const qStart = Math.max(0, idxInRaw - 24);
    const qEnd = Math.min(trimmed.length, idxInRaw + firstTerm.length + 28);
    // Snap to sentence punctuation if nearby to keep verbatim quote crisp
    let quote = trimmed.slice(qStart, qEnd);
    const sentenceParts = trimmed.split(/(?<=[。！？])/);
    const containingSent = sentenceParts.find((s) => s.includes(firstTerm));
    if (containingSent && containingSent.length <= 90) {
      quote = containingSent.trim();
    }

    const cues = ctxWindow.match(new RegExp(DISTANCE_OR_ROBE_CUE_RE.source, 'g')) || [];
    const uniqCues = [...new Set(cues)].slice(0, 4);
    const cueNote =
      uniqCues.length > 0
        ? `（伴随隔衣/跨距/动作线索：${uniqCues.join('、')}）`
        : '（非近身拆衣疗伤或自行运功语境）';

    hits.push({
      line: i + 1,
      acupoints: found,
      quote,
      reason: `旁白直报精确古典穴位「${found.join('、')}」${cueNote}，疑为隔衣或跨距透视报穴，须核查视点人物是否可能亲见辨穴`,
    });
  }

  return hits;
}

/**
 * 校验单条 LLM 建议补丁是否通过全部本地硬闸门：
 * - old_text 逐字唯一存在于原文目标行（或 ±2 行内）
 * - 零新增 3.0 封禁词
 * - 零新增引号外旁白感叹号
 * - 引号成对闭合、不拉长成段墙或超长句、不误伤正史/人物专名
 * - 改幅门禁：director/acupoint 精准修补 |Δ| <= 35 字且 old_text <= 120 字；
 *             bloat 精简不得反向注水（new <= old + 10）且单条删减 <= 160 字
 */
export function validateProposedPatch(
  lines: string[],
  hintLine: number,
  source: CandidateSource,
  oldText: string,
  newText: string,
): GuardResult {
  if (!oldText || oldText === newText) {
    return { ok: false, reason: 'empty_or_noop' };
  }

  // Locate target line within ±2 of hintLine
  let targetIdx = -1;
  const hint = Math.max(0, (hintLine || 1) - 1);
  for (const cand of [hint, hint - 1, hint + 1, hint - 2, hint + 2]) {
    if (cand >= 0 && cand < lines.length && lines[cand].includes(oldText)) {
      targetIdx = cand;
      break;
    }
  }
  if (targetIdx === -1) {
    return { ok: false, reason: 'old_text_not_found' };
  }

  const origLine = lines[targetIdx];
  if (origLine.split(oldText).length - 1 !== 1) {
    return { ok: false, reason: 'ambiguous_old_text' };
  }

  const delta = newText.length - oldText.length;

  // Edit-delta length guard
  if (source === 'director' || source === 'acupoint') {
    if (oldText.length > 120) {
      return { ok: false, reason: `old_text_too_long(${oldText.length}>120)` };
    }
    if (Math.abs(delta) > 35) {
      return { ok: false, reason: `edit_delta_exceeded(${delta}, limit ±35)` };
    }
    if (!newText.trim()) {
      return { ok: false, reason: 'precision_fix_cannot_delete_to_empty' };
    }
  } else if (source === 'bloat') {
    if (delta > 10) {
      return { ok: false, reason: `bloat_patch_expanded_text(+${delta}>+10)` };
    }
    if (-delta > 160) {
      return { ok: false, reason: `bloat_trim_too_large(${delta}<-160)` };
    }
  }

  const newLine = origLine.replace(oldText, newText);

  // Prevent malformed punctuation collisions after deletion/replacement
  if (/[。！？]{2}|^[，。、；：！？]/.test(newLine.trim())) {
    return { ok: false, reason: 'malformed_punctuation_after_edit' };
  }

  // 3.0 forbidden-word guard (only newly introduced violations)
  const oldBad = new Set(origLine.match(new RegExp(FORBIDDEN_NEW_RE.source, 'g')) || []);
  const newBad = (newLine.match(new RegExp(FORBIDDEN_NEW_RE.source, 'g')) || []).filter(
    (w) => !oldBad.has(w),
  );
  if (newBad.length > 0) {
    return { ok: false, reason: `introduced_forbidden_3.0(${[...new Set(newBad)].join(',')})` };
  }

  // Quote balance guard (must run before dialogue-stripped checks)
  if (!quotesBalanced(newLine)) {
    return { ok: false, reason: 'unbalanced_quotes' };
  }

  // Narrative exclamation guard
  if (outsideBangCount(newLine) > outsideBangCount(origLine)) {
    return { ok: false, reason: 'introduced_narrative_exclamation' };
  }

  // Paragraph wall & sentence length guard (mirroring apply-grammar-fixes.ts)
  const newCjk = countCjk(newLine);
  const oldCjk = countCjk(origLine);
  if (newCjk > 218 && newCjk > oldCjk) {
    return { ok: false, reason: `para_wall_exceeded(${newCjk}>218)` };
  }
  const newMaxSent = maxSentenceLen(newLine);
  const oldMaxSent = maxSentenceLen(origLine);
  if (newMaxSent > 94 && newMaxSent > oldMaxSent) {
    return { ok: false, reason: `sentence_too_long(${newMaxSent}>94)` };
  }

  // Protected canon tokens guard
  for (const tok of PROTECTED_CANON_TOKENS) {
    if (oldText.includes(tok) && !newText.includes(tok)) {
      return { ok: false, reason: `corrupted_protected_canon(${tok})` };
    }
  }

  return { ok: true, resolvedLine: targetIdx + 1, deltaChars: delta };
}

/**
 * 加载对应回（优先精确到节）的空间定版图谱硬锁节选（精简截断）。
 */
const atlasFileCache = new Map<string, string>();

export function loadSpatialAtlasExcerpt(
  vol: string,
  ch: string,
  section?: string,
  maxChars = 1400,
): string {
  const relPath = VOL_ATLAS_MAP[vol];
  if (!relPath) return '';
  const absPath = join(ROOT, relPath);
  if (!existsSync(absPath)) return '';

  let atlasText = atlasFileCache.get(absPath);
  if (atlasText === undefined) {
    atlasText = readFileSync(absPath, 'utf8');
    atlasFileCache.set(absPath, atlasText);
  }

  const chNum = ch.replace(/^ch/i, '');
  const blocks = atlasText.split(/\n(?=###\s)/);
  const chRe = new RegExp(`\\bch${chNum}(?:\\b|-)`, 'i');
  const chMatched = blocks.filter((b) => chRe.test(b.split('\n')[0] || ''));
  if (chMatched.length === 0) return '';

  // Prioritize blocks explicitly mentioning this section (e.g. ch01-s01)
  let ordered = chMatched;
  if (section) {
    const secRe = new RegExp(`ch${chNum}[-_\\s&]*${section}|\\b${section}\\b`, 'i');
    const secFirst = chMatched.filter((b) => secRe.test(b.split('\n')[0] || ''));
    const rest = chMatched.filter((b) => !secRe.test(b.split('\n')[0] || ''));
    ordered = [...secFirst, ...rest];
  }

  // Keep header + ASCII map + hard-lock summary, truncated concisely
  const combined = ordered.join('\n\n').trim();
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, maxChars)}\n…(已截断)`;
}

// ==========================
// Offline Candidate Inventory
// ==========================

function listAllDraftSections(): Array<{ vol: string; ch: string; section: string; file: string }> {
  const out: Array<{ vol: string; ch: string; section: string; file: string }> = [];
  for (let v = 1; v <= 5; v++) {
    const vol = `vol${v}`;
    const dir = join(ROOT, 'drafts', vol);
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir)
      .filter((f) => /^ch\d+-s\d+\.md$/.test(f))
      .sort();
    for (const f of files) {
      const m = f.match(/^(ch\d+)-(s\d+)\.md$/);
      if (!m) continue;
      out.push({
        vol,
        ch: m[1],
        section: m[2],
        file: `drafts/${vol}/${f}`,
      });
    }
  }
  return out;
}

function parseChapterFromRelFile(relFile: string): { vol: string; ch: string; section: string; chapter: string } {
  const m = relFile.match(/drafts\/(vol\d+)\/(ch\d+)-(s\d+)\.md$/);
  if (m) {
    return { vol: m[1], ch: m[2], section: m[3], chapter: `${m[1]}/${m[2]}` };
  }
  return { vol: '', ch: '', section: '', chapter: '' };
}

export function buildCandidateInventory(chapterFilter?: Set<string>): {
  candidates: TriageCandidate[];
  stats: InventoryStats;
} {
  const fileLinesCache = new Map<string, string[]>();
  const getLines = (relFile: string): string[] | null => {
    if (fileLinesCache.has(relFile)) return fileLinesCache.get(relFile)!;
    const abs = join(ROOT, relFile);
    if (!existsSync(abs)) return null;
    const lines = readFileSync(abs, 'utf8').split('\n');
    fileLinesCache.set(relFile, lines);
    return lines;
  };

  const candidates: TriageCandidate[] = [];
  let directorRaw = 0;
  let directorResolved = 0;
  let directorSurviving = 0;
  let bloatRaw = 0;
  let bloatResolved = 0;
  let bloatSurviving = 0;
  let acupointHits = 0;

  // 1. Director-logic MED entries
  if (existsSync(DIRECTOR_REPORT_PATH)) {
    const dirReport = JSON.parse(readFileSync(DIRECTOR_REPORT_PATH, 'utf8')) as {
      chapters?: Array<{ chapter: string; issues?: any[] }>;
    };
    let seq = 0;
    for (const c of dirReport.chapters || []) {
      for (const it of c.issues || []) {
        if (it.severity !== 'MED') continue;
        const meta = parseChapterFromRelFile(it.file || '');
        const chapter = it.chapter || c.chapter || meta.chapter;
        if (chapterFilter && !chapterFilter.has(chapter)) continue;
        directorRaw++;

        const lines = getLines(it.file);
        if (!lines) {
          directorResolved++;
          continue;
        }
        const resolvedLine = findVerbatimQuoteLine(lines, it.quote || '', Number(it.line || 1));
        if (resolvedLine === -1) {
          directorResolved++;
          continue;
        }
        seq++;
        directorSurviving++;
        candidates.push({
          id: `DIR-${String(seq).padStart(3, '0')}`,
          source: 'director',
          chapter,
          vol: meta.vol,
          ch: meta.ch,
          section: it.section || meta.section,
          file: it.file,
          line: resolvedLine,
          orig_line: Number(it.line || resolvedLine),
          category: it.type || '导演逻辑',
          severity: 'MED',
          quote: it.quote,
          reason: it.reason || '',
          hint: it.fix_hint || '',
          context_lines: sliceContextLines(lines, resolvedLine, 2),
          atlas_excerpt: loadSpatialAtlasExcerpt(meta.vol, meta.ch, it.section || meta.section, 1000),
        });
      }
    }
  }

  // 2. Bloat MED entries
  if (existsSync(BLOAT_REPORT_PATH)) {
    const bloatReport = JSON.parse(readFileSync(BLOAT_REPORT_PATH, 'utf8')) as {
      chapters?: Array<{ chapter: string; issues?: any[] }>;
    };
    let seq = 0;
    for (const c of bloatReport.chapters || []) {
      for (const it of c.issues || []) {
        if (it.severity !== 'MED') continue;
        const meta = parseChapterFromRelFile(it.file || '');
        const chapter = it.chapter || c.chapter || meta.chapter;
        if (chapterFilter && !chapterFilter.has(chapter)) continue;
        bloatRaw++;

        const lines = getLines(it.file);
        if (!lines) {
          bloatResolved++;
          continue;
        }
        const resolvedLine = findVerbatimQuoteLine(lines, it.quote || '', Number(it.line || 1));
        if (resolvedLine === -1) {
          bloatResolved++;
          continue;
        }
        seq++;
        bloatSurviving++;
        candidates.push({
          id: `BLT-${String(seq).padStart(3, '0')}`,
          source: 'bloat',
          chapter,
          vol: meta.vol,
          ch: meta.ch,
          section: it.section || meta.section,
          file: it.file,
          line: resolvedLine,
          orig_line: Number(it.line || resolvedLine),
          category: it.category || '节奏注水',
          severity: 'MED',
          quote: it.quote,
          reason: it.reason || '',
          hint: it.trim_hint || '',
          est_cut_chars: Number(it.est_cut_chars || 0),
          context_lines: sliceContextLines(lines, resolvedLine, 2),
          atlas_excerpt: loadSpatialAtlasExcerpt(meta.vol, meta.ch, it.section || meta.section, 1000),
        });
      }
    }
  }

  // 3. Deterministic Through-Robe / Long-Range Acupoint Radar across all 300 sections
  let acuSeq = 0;
  for (const sec of listAllDraftSections()) {
    const chapter = `${sec.vol}/${sec.ch}`;
    if (chapterFilter && !chapterFilter.has(chapter)) continue;
    const lines = getLines(sec.file);
    if (!lines) continue;

    const hits = scanSectionAcupoints(lines);
    for (const h of hits) {
      acuSeq++;
      acupointHits++;
      candidates.push({
        id: `ACU-${String(acuSeq).padStart(3, '0')}`,
        source: 'acupoint',
        chapter,
        vol: sec.vol,
        ch: sec.ch,
        section: sec.section,
        file: sec.file,
        line: h.line,
        orig_line: h.line,
        category: '隔衣跨距报穴位',
        severity: 'MED',
        quote: h.quote,
        reason: h.reason,
        hint: '若属远处旁观或隔着厚袍/长袍且非近身拆衣救治，改用外在可见动作或身体部位（如「肩头与小腹」「心口」），切勿隔衣透视报穴名',
        matched_acupoints: h.acupoints,
        context_lines: sliceContextLines(lines, h.line, 2),
        atlas_excerpt: loadSpatialAtlasExcerpt(sec.vol, sec.ch, sec.section, 1000),
      });
    }
  }

  return {
    candidates,
    stats: {
      director_raw_med: directorRaw,
      director_resolved_filtered: directorResolved,
      director_surviving: directorSurviving,
      bloat_raw_med: bloatRaw,
      bloat_resolved_filtered: bloatResolved,
      bloat_surviving: bloatSurviving,
      acupoint_hits: acupointHits,
      total_surviving: candidates.length,
    },
  };
}

// ==========================
// Adversarial Red/Blue LLM Triage (--llm)
// ==========================

const ADVERSARIAL_SYSTEM_PROMPT = `你是传统武侠长篇《河岳正气歌》的「红蓝对抗终审仲裁庭」（Adversarial Red/Blue Triage Tribunal）。

【重要先验预警】
你面前的是本回从导演逻辑审计（director MED）、节奏冗余审计（bloat MED）与隔衣报穴雷达（acupoint）筛出的中危候选条目。
实测表明：**其中约 40% 的 MED 条目属于过度苛责的误报（False Positive）**——例如：
- 原文其实合乎金庸古白话视角或已有近景锚定，初筛吹毛求疵；
- 所谓「注水」实为必要的人物情绪垫场、动作惯性、因果交代或古白话声韵，硬删反伤神韵；
- 所谓「穴位」若系主角自身切身感应或近身救治，本就合情合理；
- 初筛建议的改法可能悄悄破坏《空间走位定版图谱》硬锁（站位/朝向/风向/手部道具占用/人数守恒）或动机闭环。

【红蓝对抗裁决机制】
对每一条候选，先在内部让：
- **蓝方（辩护人）** 尽力论证原文已光学自洽、物理合理、节奏得当，或与空间/道具/人物动机锁相连，应当 SKIP；
- **红方（微创外科）** 只有在**同时满足以下全部三条铁律**时，才可推翻蓝方并核准 \`action: "FIX"\`：
  (a) **确凿真病**：存在明确可证的光学视距/物理动作穿帮、真实废话/同义复读冗余，或违背视点的隔衣/跨距透视报穴（如隔阶望见黑袍僧隔着僧袍精准按住某穴位名）；
  (b) **手术刀级微创**：替换精准克制——director/acupoint 精准修复的字数改幅必须 <= 35 字且 old_text <= 120 字；bloat 精简必须净缩减（不得越改越长）且不砍伤任何情节锚点、道具状态或句法通顺；
  (c) **零副作用硬锁**：绝不触碰对应《空间走位定版图谱》中的任何方位/道具/伤位/人数/动机硬锁，且绝不引入任何 3.0 封禁词或引号外感叹号「！」。

只要三条中有一条存疑或勉强，一律判 \`action: "SKIP"\`，并给出一句极简犀利的驳回理由（如「误报：近距火光下可辨」「误报：系情绪铺垫不宜硬砍」「存疑：改动恐伤空间道具锁」）。

【3.0 封禁词与文风铁律（100% 严守，违者本地闸门直接废票）】
- old_text 必须是该行正文里**逐字完全一致的唯一子串**（精简定位，勿抄整段 150 字）。
- new_text 须纯正金庸古白话，**绝对禁止新引入**：指腹、稳稳、眼底、霎时、瞬间、冷芒、颔首、兵卡、暗记、暗桩、暗礁、礁石、素手、纤手、眸、瞳、一丝、一抹、一缕、并非、并不、反倒、非但、岂不是、不仅、而且、并且、致使、导致、造成、使得、呈现、速度、船速、车速、语速、船艏、船艉、近距、全程、排山倒海、泰山压顶、皮笑肉不笑、狞笑、横肉、视线、本能、动脉、肺叶、与此同时、硬生生、赫然、犹自、斑驳、细碎、虎目、冷笑。
- 严禁在引号外新增「！」；「」『』必须成对闭合；不得改动「真定翼」「甘二成」「沈荇」「周衡」等正史/人物专名。

【严格输出 JSON】
{
  "verdicts": [
    {
      "id": "候选ID（如 DIR-001 / BLT-003 / ACU-001）",
      "action": "FIX" | "SKIP",
      "old_text": "原文精确唯一子串（SKIP 时留空字符串）",
      "new_text": "微创替换后文本（SKIP 时留空字符串）",
      "reason": "极简裁决理由（25字以内）"
    }
  ]
}`;

function buildChapterTriagePrompt(chapter: string, items: TriageCandidate[]): string {
  const { vol, ch } = items[0];
  const chapterAtlas = loadSpatialAtlasExcerpt(vol, ch, undefined, 2400);

  const blocks = items.map((c, idx) => {
    const ctx = c.context_lines.map((l) => `  L${l.line}: ${l.text}`).join('\n');
    const extra =
      c.source === 'acupoint' && c.matched_acupoints
        ? ` | 命中穴位: ${c.matched_acupoints.join('、')}`
        : c.est_cut_chars
          ? ` | 预估可压: ~${c.est_cut_chars}字`
          : '';
    return [
      `### ${idx + 1}. [${c.id}] (${c.source.toUpperCase()} / ${c.category}${extra})`,
      `- 文件与行号：${c.file}:L${c.line}`,
      `- 初筛片段：「${c.quote}」`,
      `- 初筛理由：${c.reason}`,
      `- 初筛提示：${c.hint}`,
      `- 正文 ±2 行上下文：`,
      ctx,
    ].join('\n');
  });

  return [
    `审校回次：${chapter}（共 ${items.length} 条待红蓝对抗终审）`,
    '',
    '【本回空间走位定版图谱硬锁（绝不可违背）】',
    chapterAtlas || '（本回无额外独立图谱条，仍须严守上下文方位/道具/手部占用/人物动机一致）',
    '',
    '【待终审候选清单】',
    blocks.join('\n\n'),
  ].join('\n');
}

async function callDeepSeekTriage(
  chapter: string,
  items: TriageCandidate[],
): Promise<ChapterTriageCacheEntry> {
  const userPrompt = buildChapterTriagePrompt(chapter, items);
  let lastErr: unknown;

  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          model: MODEL,
          reasoning_effort: REASONING_EFFORT,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: ADVERSARIAL_SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const raw = data?.choices?.[0]?.message?.content || '{"verdicts":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(raw);
      } catch {
        const m = raw.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { verdicts: [] };
      }
      const verdicts: RawLlmVerdict[] = Array.isArray(parsed?.verdicts) ? parsed.verdicts : [];
      const usage = data?.usage || {};
      return {
        chapter,
        verdicts,
        prompt_tokens: Number(usage.prompt_tokens || 0),
        completion_tokens: Number(usage.completion_tokens || 0),
        cache_hit_tokens: Number(usage.prompt_cache_hit_tokens || 0),
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }
  throw new Error(`Failed LLM triage on ${chapter}: ${String(lastErr)}`);
}

async function runLlmTriage(candidates: TriageCandidate[], stats: InventoryStats, fresh: boolean) {
  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY for --llm mode.');
    process.exit(1);
  }

  mkdirSync(join(ROOT, 'reports'), { recursive: true });
  if (fresh && existsSync(TRIAGE_CACHE_PATH)) {
    unlinkSync(TRIAGE_CACHE_PATH);
  }

  const byChapter = new Map<string, TriageCandidate[]>();
  for (const c of candidates) {
    if (!byChapter.has(c.chapter)) byChapter.set(c.chapter, []);
    byChapter.get(c.chapter)!.push(c);
  }
  const chapters = [...byChapter.keys()].sort();

  const cache = new Map<string, ChapterTriageCacheEntry>();
  if (existsSync(TRIAGE_CACHE_PATH)) {
    for (const ln of readFileSync(TRIAGE_CACHE_PATH, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const entry = JSON.parse(ln) as ChapterTriageCacheEntry;
        if (entry.chapter) cache.set(entry.chapter, entry);
      } catch {}
    }
  }

  const todo = chapters.filter((ch) => !cache.has(ch));
  console.log(
    `TRIAGE_LLM_START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} chapters=${chapters.length} cached=${chapters.length - todo.length} todo=${todo.length} candidates=${candidates.length}`,
  );

  let done = chapters.length - todo.length;
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= todo.length) return;
      const ch = todo[i];
      const res = await callDeepSeekTriage(ch, byChapter.get(ch)!);
      cache.set(ch, res);
      appendFileSync(TRIAGE_CACHE_PATH, `${JSON.stringify(res)}\n`, 'utf8');
      done++;
      if (done % 10 === 0 || done === chapters.length) {
        console.log(`PROGRESS ${done}/${chapters.length}`);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, Math.max(1, todo.length)) }, () => worker()),
  );

  // Evaluate verdicts through local deterministic guardrails (NEVER touching drafts/)
  const fileCache = new Map<string, string[]>();
  const getLines = (relFile: string): string[] => {
    if (!fileCache.has(relFile)) {
      fileCache.set(relFile, readFileSync(join(ROOT, relFile), 'utf8').split('\n'));
    }
    return fileCache.get(relFile)!;
  };

  let promptTok = 0;
  let compTok = 0;
  let cacheHit = 0;
  const verdictById = new Map<string, RawLlmVerdict>();
  for (const ch of chapters) {
    const entry = cache.get(ch);
    if (!entry) continue;
    promptTok += entry.prompt_tokens;
    compTok += entry.completion_tokens;
    cacheHit += entry.cache_hit_tokens;
    for (const v of entry.verdicts || []) {
      if (v && v.id) verdictById.set(v.id, v);
    }
  }

  const approvedFixes: EvaluatedTriageItem[] = [];
  const skippedFps: EvaluatedTriageItem[] = [];
  let guardRejectedCount = 0;

  for (const c of candidates) {
    const v = verdictById.get(c.id);
    if (!v) {
      skippedFps.push({
        id: c.id,
        source: c.source,
        chapter: c.chapter,
        file: c.file,
        line: c.line,
        category: c.category,
        orig_quote: c.quote,
        orig_reason: c.reason,
        status: 'SKIPPED_FP',
        llm_action: 'MISSING',
        old_text: '',
        new_text: '',
        delta_chars: 0,
        triage_reason: 'LLM 未返回该条目裁决，保守跳过',
      });
      continue;
    }

    if (v.action !== 'FIX') {
      skippedFps.push({
        id: c.id,
        source: c.source,
        chapter: c.chapter,
        file: c.file,
        line: c.line,
        category: c.category,
        orig_quote: c.quote,
        orig_reason: c.reason,
        status: 'SKIPPED_FP',
        llm_action: 'SKIP',
        old_text: '',
        new_text: '',
        delta_chars: 0,
        triage_reason: v.reason || '蓝方辩护成立，判定误报',
      });
      continue;
    }

    const lines = getLines(c.file);
    const guard = validateProposedPatch(lines, c.line, c.source, v.old_text || '', v.new_text || '');
    if (!guard.ok) {
      guardRejectedCount++;
      skippedFps.push({
        id: c.id,
        source: c.source,
        chapter: c.chapter,
        file: c.file,
        line: c.line,
        category: c.category,
        orig_quote: c.quote,
        orig_reason: c.reason,
        status: 'SKIPPED_FP',
        llm_action: 'FIX',
        old_text: v.old_text || '',
        new_text: v.new_text || '',
        delta_chars: (v.new_text || '').length - (v.old_text || '').length,
        triage_reason: v.reason || '',
        guard_rejected: true,
        guard_reason: guard.reason,
      });
      continue;
    }

    approvedFixes.push({
      id: c.id,
      source: c.source,
      chapter: c.chapter,
      file: c.file,
      line: guard.resolvedLine || c.line,
      category: c.category,
      orig_quote: c.quote,
      orig_reason: c.reason,
      status: 'APPROVED_FIX',
      llm_action: 'FIX',
      old_text: v.old_text,
      new_text: v.new_text,
      delta_chars: guard.deltaChars ?? v.new_text.length - v.old_text.length,
      triage_reason: v.reason || '红方核准微创修复',
    });
  }

  const cacheMiss = Math.max(0, promptTok - cacheHit);
  const estRmb = (cacheHit * 0.2 + cacheMiss * 2.0 + compTok * 3.0) / 1_000_000;

  const bySource = {
    director: {
      approved: approvedFixes.filter((x) => x.source === 'director').length,
      skipped: skippedFps.filter((x) => x.source === 'director').length,
    },
    bloat: {
      approved: approvedFixes.filter((x) => x.source === 'bloat').length,
      skipped: skippedFps.filter((x) => x.source === 'bloat').length,
    },
    acupoint: {
      approved: approvedFixes.filter((x) => x.source === 'acupoint').length,
      skipped: skippedFps.filter((x) => x.source === 'acupoint').length,
    },
  };

  const jsonPayload = {
    generated_at: new Date().toISOString(),
    dry_run: true,
    model: MODEL,
    reasoning_effort: REASONING_EFFORT,
    inventory: stats,
    summary: {
      total_evaluated: candidates.length,
      approved_fix_count: approvedFixes.length,
      skipped_fp_count: skippedFps.length,
      guard_rejected_count: guardRejectedCount,
      skip_rate_pct:
        candidates.length > 0
          ? Number(((skippedFps.length / candidates.length) * 100).toFixed(1))
          : 0,
      by_source: bySource,
      prompt_tokens: promptTok,
      cache_hit_tokens: cacheHit,
      completion_tokens: compTok,
      est_rmb: Number(estRmb.toFixed(2)),
    },
    approved_fixes: approvedFixes,
    skipped_fps: skippedFps,
  };

  writeFileSync(OUT_TRIAGE_JSON, `${JSON.stringify(jsonPayload, null, 2)}\n`, 'utf8');
  writeFileSync(OUT_TRIAGE_MD, renderTriageMarkdown(jsonPayload), 'utf8');

  console.log(
    `TRIAGE_LLM_DONE evaluated=${candidates.length} APPROVED_FIX=${approvedFixes.length} SKIPPED_FP=${skippedFps.length} (guard_rejected=${guardRejectedCount}) est_rmb=${estRmb.toFixed(2)}`,
  );
  console.log(`Wrote ${OUT_TRIAGE_JSON} and ${OUT_TRIAGE_MD} (dry-run only; drafts/ untouched).`);
}

function renderTriageMarkdown(report: {
  generated_at: string;
  summary: any;
  inventory: InventoryStats;
  approved_fixes: EvaluatedTriageItem[];
  skipped_fps: EvaluatedTriageItem[];
}): string {
  const s = report.summary;
  const lines: string[] = [
    '# 《河岳正气歌》存量 MED 与隔衣报穴对抗式终审报告（Dry-Run）',
    '',
    `> 生成时间：\`${report.generated_at}\` | 模型：\`${MODEL}\`（\`reasoning_effort=${REASONING_EFFORT}\`）| **干跑模式：未修改任何正文**`,
    '',
    '## 总览统计',
    '',
    '| 来源 | 原始 MED / 命中 | 过滤已解决 | 存活候选 | `APPROVED_FIX` | `SKIPPED_FP` |',
    '|---|---:|---:|---:|---:|---:|',
    `| 导演逻辑 (\`director\`) | ${report.inventory.director_raw_med} | ${report.inventory.director_resolved_filtered} | ${report.inventory.director_surviving} | ${s.by_source.director.approved} | ${s.by_source.director.skipped} |`,
    `| 节奏注水 (\`bloat\`) | ${report.inventory.bloat_raw_med} | ${report.inventory.bloat_resolved_filtered} | ${report.inventory.bloat_surviving} | ${s.by_source.bloat.approved} | ${s.by_source.bloat.skipped} |`,
    `| 隔衣报穴雷达 (\`acupoint\`) | ${report.inventory.acupoint_hits} | 0 | ${report.inventory.acupoint_hits} | ${s.by_source.acupoint.approved} | ${s.by_source.acupoint.skipped} |`,
    `| **合计** | **${report.inventory.director_raw_med + report.inventory.bloat_raw_med + report.inventory.acupoint_hits}** | **${report.inventory.director_resolved_filtered + report.inventory.bloat_resolved_filtered}** | **${s.total_evaluated}** | **${s.approved_fix_count}** | **${s.skipped_fp_count}**（含闸门拦截 ${s.guard_rejected_count}） |`,
    '',
    `- 误报/跳过率：**${s.skip_rate_pct}%** | 预估成本：¥${s.est_rmb}`,
    '',
    `## APPROVED_FIX（${report.approved_fixes.length} 条）`,
    '',
  ];

  if (report.approved_fixes.length === 0) {
    lines.push('_无核准修改条目。_', '');
  } else {
    for (const it of report.approved_fixes) {
      lines.push(
        `### \`${it.id}\` · \`${it.file}:L${it.line}\` · [${it.source}/${it.category}]（Δ=${it.delta_chars >= 0 ? '+' : ''}${it.delta_chars}字）`,
        `- **终审理由**：${it.triage_reason}`,
        `- **原串**：\`${it.old_text}\``,
        `- **新串**：\`${it.new_text}\``,
        '',
      );
    }
  }

  lines.push(`## SKIPPED_FP（${report.skipped_fps.length} 条）`, '');
  if (report.skipped_fps.length === 0) {
    lines.push('_无跳过条目。_', '');
  } else {
    lines.push('| ID | 位置 | 来源/分类 | 判定 | 理由 |');
    lines.push('|---|---|---|---|---|');
    for (const it of report.skipped_fps) {
      const tag = it.guard_rejected ? `闸门拦截(${it.guard_reason})` : `LLM_${it.llm_action}`;
      const reasonClean = (it.triage_reason || '').replace(/\|/g, '｜').replace(/\n/g, ' ');
      lines.push(`| \`${it.id}\` | \`${it.file}:L${it.line}\` | ${it.source}/${it.category} | ${tag} | ${reasonClean} |`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

// ==========================
// Transactional Chapter Apply & Auto-Rollback (--apply)
// ==========================

function runGateCommand(args: string[]): { ok: boolean; exitCode: number; output: string } {
  const proc = Bun.spawnSync(args, {
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const out = `${proc.stdout.toString('utf8')}\n${proc.stderr.toString('utf8')}`.trim();
  return { ok: proc.exitCode === 0, exitCode: proc.exitCode, output: out };
}

function runApplyMode(chapterFilter?: Set<string>) {
  if (!existsSync(OUT_TRIAGE_JSON)) {
    console.error(`Missing ${OUT_TRIAGE_JSON}. Run --llm first and review APPROVED_FIX.`);
    process.exit(1);
  }
  const report = JSON.parse(readFileSync(OUT_TRIAGE_JSON, 'utf8')) as {
    approved_fixes: EvaluatedTriageItem[];
  };
  const fixes = (report.approved_fixes || []).filter(
    (x) => x.status === 'APPROVED_FIX' && (!chapterFilter || chapterFilter.has(x.chapter)),
  );

  if (fixes.length === 0) {
    console.log('APPLY_NOOP: 0 APPROVED_FIX patches to apply.');
    return;
  }

  const byChapter = new Map<string, EvaluatedTriageItem[]>();
  for (const fx of fixes) {
    if (!byChapter.has(fx.chapter)) byChapter.set(fx.chapter, []);
    byChapter.get(fx.chapter)!.push(fx);
  }

  const chapters = [...byChapter.keys()].sort();
  const applyLog: Array<{
    chapter: string;
    status: 'COMMITTED' | 'ROLLED_BACK' | 'SKIPPED';
    applied_ids: string[];
    skipped_ids: string[];
    failed_gate?: string;
    gate_excerpt?: string;
  }> = [];

  let totalCommittedChapters = 0;
  let totalRolledBackChapters = 0;
  let totalAppliedPatches = 0;

  for (const chapter of chapters) {
    const [vol, ch] = chapter.split('/');
    const chPatches = byChapter.get(chapter)!;

    // 1. Snapshot all 5 section files + assembled chXX.md
    const secRelFiles: string[] = [];
    for (let s = 1; s <= 5; s++) {
      const rf = `drafts/${vol}/${ch}-s0${s}.md`;
      if (existsSync(join(ROOT, rf))) secRelFiles.push(rf);
    }
    const assembledRel = `drafts/${vol}/${ch}.md`;
    const snapshots = new Map<string, string>();
    for (const rf of [...secRelFiles, assembledRel]) {
      const abs = join(ROOT, rf);
      if (existsSync(abs)) snapshots.set(rf, readFileSync(abs, 'utf8'));
    }

    const rollback = () => {
      for (const [rf, origContent] of snapshots.entries()) {
        writeFileSync(join(ROOT, rf), origContent, 'utf8');
      }
    };

    // Extract existing chapter title for re-assembly
    const assembledOrig = snapshots.get(assembledRel) || '';
    const titleLine = (assembledOrig.split('\n')[0] || '').replace(/^#\s*/, '').trim() || `${vol}/${ch}`;

    // 2. Apply patches within this chapter with live re-validation
    const appliedIds: string[] = [];
    const skippedIds: string[] = [];
    const workingFiles = new Map<string, string[]>();
    for (const rf of secRelFiles) {
      workingFiles.set(rf, (snapshots.get(rf) || '').split('\n'));
    }

    for (const p of chPatches) {
      const lines = workingFiles.get(p.file);
      if (!lines) {
        skippedIds.push(p.id);
        continue;
      }
      const guard = validateProposedPatch(lines, p.line, p.source, p.old_text, p.new_text);
      if (!guard.ok || !guard.resolvedLine) {
        skippedIds.push(`${p.id}(${guard.reason || 'guard_failed'})`);
        continue;
      }
      const idx = guard.resolvedLine - 1;
      lines[idx] = lines[idx].replace(p.old_text, p.new_text);
      appliedIds.push(p.id);
    }

    if (appliedIds.length === 0) {
      applyLog.push({ chapter, status: 'SKIPPED', applied_ids: [], skipped_ids: skippedIds });
      console.log(`[SKIPPED] ${chapter} (no valid patches remained)`);
      continue;
    }

    // Write modified sections
    for (const [rf, lines] of workingFiles.entries()) {
      const nextText = lines.join('\n');
      if (nextText !== snapshots.get(rf)) {
        writeFileSync(join(ROOT, rf), nextText, 'utf8');
      }
    }

    // 3. Re-assemble chapter
    const asm = runGateCommand(['bun', 'scripts/assemble-chapter.ts', vol, ch, titleLine]);
    if (!asm.ok) {
      rollback();
      totalRolledBackChapters++;
      applyLog.push({
        chapter,
        status: 'ROLLED_BACK',
        applied_ids: appliedIds,
        skipped_ids: skippedIds,
        failed_gate: 'assemble-chapter.ts',
        gate_excerpt: asm.output.slice(-600),
      });
      console.log(`[ROLLBACK] ${chapter}: assemble-chapter.ts failed (exit ${asm.exitCode})`);
      continue;
    }

    // 4. Run all three verification gates
    const gates: Array<{ name: string; cmd: string[] }> = [
      { name: 'verify-chapters.ts', cmd: ['bun', 'scripts/verify-chapters.ts', ...secRelFiles] },
      { name: 'audit-epistemic.ts', cmd: ['bun', 'scripts/audit-epistemic.ts', ...secRelFiles] },
      {
        name: 'audit-director-logic.ts --check-closed',
        cmd: ['bun', 'scripts/audit-director-logic.ts', '--check-closed'],
      },
    ];

    let failedGate: { name: string; exitCode: number; output: string } | null = null;
    for (const g of gates) {
      const res = runGateCommand(g.cmd);
      if (!res.ok) {
        failedGate = { name: g.name, exitCode: res.exitCode, output: res.output };
        break;
      }
    }

    if (failedGate) {
      rollback();
      totalRolledBackChapters++;
      applyLog.push({
        chapter,
        status: 'ROLLED_BACK',
        applied_ids: appliedIds,
        skipped_ids: skippedIds,
        failed_gate: `${failedGate.name} (exit ${failedGate.exitCode})`,
        gate_excerpt: failedGate.output.slice(-800),
      });
      console.log(
        `[ROLLBACK] ${chapter}: ${failedGate.name} exited ${failedGate.exitCode}; restored ${snapshots.size} files.`,
      );
    } else {
      totalCommittedChapters++;
      totalAppliedPatches += appliedIds.length;
      applyLog.push({
        chapter,
        status: 'COMMITTED',
        applied_ids: appliedIds,
        skipped_ids: skippedIds,
      });
      console.log(`[COMMITTED] ${chapter}: ${appliedIds.length} patch(es) passed all 3 gates.`);
    }
  }

  writeFileSync(
    OUT_APPLY_LOG,
    `${JSON.stringify(
      {
        applied_at: new Date().toISOString(),
        committed_chapters: totalCommittedChapters,
        rolled_back_chapters: totalRolledBackChapters,
        applied_patches: totalAppliedPatches,
        chapters: applyLog,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  console.log(
    `APPLY_DONE committed_chapters=${totalCommittedChapters} rolled_back_chapters=${totalRolledBackChapters} applied_patches=${totalAppliedPatches} log=${OUT_APPLY_LOG}`,
  );
}

// ==========================
// Deterministic Self-Test Suite (--self-test)
// ==========================

function runSelfTest() {
  let passed = 0;
  let failed = 0;

  function assert(name: string, cond: boolean, detail?: string) {
    if (cond) {
      console.log(`  [PASS] ${name}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
      failed++;
    }
  }

  console.log('Running Engine 5 (triage-med-candidates.ts) deterministic self-tests...');

  // Test 1: Acupoint radar catches long-range/through-robe narration (ch32-s05 「肩井与气海」)
  {
    const lines = [
      '严修明在阶下看得一惊，听见阿鲁浑声音转冷，当众宣示法旨废去桑吉武功。',
      '话音方落，台侧两名黑袍执法僧大步上前，左右按住桑吉肩井与气海猛力一震。桑吉惨哼半声，晦青面皮顷刻失了人色。',
    ];
    const hits = scanSectionAcupoints(lines);
    assert(
      'T1: Acupoint radar catches through-robe/long-range narration (ch32-s05 肩井与气海)',
      hits.length === 1 &&
        hits[0].line === 2 &&
        hits[0].acupoints.includes('肩井') &&
        hits[0].acupoints.includes('气海'),
      `got ${JSON.stringify(hits)}`,
    );
  }

  // Test 2: Acupoint radar allows close-up ally healing (ch51-s05 替韩青槐点穴封毒)
  {
    const lines = [
      '周衡急道：「荇儿帮我挡住廊口片刻，须先替青槐拔针挤血封穴。」',
      '周衡还剑入右腰旧鞘，单以左手飞快扯开韩青槐肩头破衣，指尖一捏已将牛毛毒针拔出掷地。他并指如风，左手连点她左肩肩井、天宗与胸侧膻中边缘三处大穴暂锁毒脉，又以匕尖划开针口将紫黑毒血挤出。',
    ];
    const hits = scanSectionAcupoints(lines);
    assert(
      'T2: Acupoint radar allows close-up ally healing (ch51-s05 替韩青槐点穴封毒)',
      hits.length === 0,
      `expected 0 hits, got ${JSON.stringify(hits)}`,
    );
  }

  // Test 3: Acupoint radar ignores dialogue idioms & self-cultivation
  {
    const lines = [
      '官差颤声劝道：「头儿，这院里瘟气太冲，赶紧撤罢！」',
      '韩青槐吐字清晰：「这一车货却攥着高承业同转运库的命门。」',
      '他盘膝运功导引真气归入气海，半个时辰后脸色方才稍霁。',
      '山径尽头隐约露出云门寺半角青瓦，心中灵台一片清明。',
    ];
    const hits = scanSectionAcupoints(lines);
    assert(
      'T3: Acupoint radar ignores dialogue idioms, metaphors, place names & self-cultivation',
      hits.length === 0,
      `expected 0 hits, got ${JSON.stringify(hits)}`,
    );
  }

  // Test 4: Acupoint radar catches across-desk clothed qi strike naming acupoint (ch50-s04 膻中)
  {
    const lines = [
      '他并未伸手接茶，修长左手却倏地向前平伸出去，指尖拂过案角青瓷笔洗。',
      '屋里不见半点风影，一股寒气却凝而不散，顺着桌面平平切向周衡胸口膻中大穴。',
    ];
    const hits = scanSectionAcupoints(lines);
    assert(
      'T4: Acupoint radar catches across-desk through-robe qi strike (ch50-s04 膻中)',
      hits.length === 1 && hits[0].acupoints.includes('膻中'),
      `got ${JSON.stringify(hits)}`,
    );
  }

  // Test 5: MED candidate verbatim quote-existence filter & shifted-line resolution
  {
    const lines = [
      '第一行无事。',
      '第二行补了新句。',
      '第三行亦已改写。',
      '沿港绵延数里的朱记海运老货栈大门紧闭，木板上交叉贴满雪白官封条。',
    ];
    const foundLine = findVerbatimQuoteLine(
      lines,
      '沿港绵延数里的朱记海运老货栈大门紧闭，木板上交叉贴满雪白官封条',
      1,
    );
    const missingLine = findVerbatimQuoteLine(lines, '早已被前序批次修掉的旧句子', 2);
    assert(
      'T5: Verbatim quote-existence filter keeps shifted live quote & drops resolved quote',
      foundLine === 4 && missingLine === -1,
      `foundLine=${foundLine}, missingLine=${missingLine}`,
    );
  }

  // Test 6: 3.0 forbidden-word & narrative-exclamation guard
  {
    const lines = [
      '两名黑袍执法僧大步上前，左右按住桑吉肩井与气海猛力一震。',
      '他原先眼底已带血丝，此刻只管按刀盯住桥北。',
    ];
    const badWord = validateProposedPatch(
      lines,
      1,
      'acupoint',
      '按住桑吉肩井与气海猛力一震',
      '眼底冷芒一闪，按住桑吉肩腹猛力一震',
    );
    const badBang = validateProposedPatch(
      lines,
      1,
      'acupoint',
      '左右按住桑吉肩井与气海猛力一震。',
      '左右扣住桑吉肩头与小腹猛力一震！',
    );
    const goodFix = validateProposedPatch(
      lines,
      1,
      'acupoint',
      '左右按住桑吉肩井与气海猛力一震',
      '左右扣住桑吉双肩与小腹猛力一震',
    );
    // Pre-existing forbidden word untouched on line 2 should not block unrelated clean edit on line 2
    const keepPreExisting = validateProposedPatch(
      lines,
      2,
      'director',
      '此刻只管按刀盯住桥北',
      '此刻只管按刀望向桥北',
    );
    assert(
      'T6: 3.0 forbidden-word & narrative-! guard blocks new violations, passes clean classical fix',
      !badWord.ok &&
        (badWord.reason || '').includes('introduced_forbidden_3.0') &&
        !badBang.ok &&
        badBang.reason === 'introduced_narrative_exclamation' &&
        goodFix.ok &&
        keepPreExisting.ok,
      JSON.stringify({ badWord, badBang, goodFix, keepPreExisting }),
    );
  }

  // Test 7: Edit-delta length guard & bloat non-expansion guard & quote balance
  {
    const lines = [
      '沿港绵延数里的朱记老货栈大门紧闭，木板上贴满封条。',
      '一人失声叫道：「活见鬼！这是甚么剑法！」个个握刀的手直哆嗦。',
    ];
    const tooLongDelta = validateProposedPatch(
      lines,
      1,
      'director',
      '大门紧闭',
      '大门紧闭得严严实实，里外俱是漆黑一片，连门缝里也透不出半点人声火光，叫周衡隔着十丈看得清清楚楚',
    );
    const bloatExpanded = validateProposedPatch(
      lines,
      2,
      'bloat',
      '个个握刀的手直哆嗦',
      '个个握着厚背钢刀的手掌不住哆嗦发抖，脚下连退三步不敢上前',
    );
    const bloatCleanTrim = validateProposedPatch(
      lines,
      2,
      'bloat',
      '一人失声叫道：「活见鬼！这是甚么剑法！」个个握刀的手直哆嗦。',
      '外围护卫面色骤变，一时不敢上前。',
    );
    const brokenQuotes = validateProposedPatch(
      lines,
      2,
      'bloat',
      '「活见鬼！这是甚么剑法！」',
      '「活见鬼！',
    );
    assert(
      'T7: Edit-delta guard rejects >35 precision drift, bloat expansion & unbalanced quotes; approves clean trim',
      !tooLongDelta.ok &&
        (tooLongDelta.reason || '').includes('edit_delta_exceeded') &&
        !bloatExpanded.ok &&
        (bloatExpanded.reason || '').includes('bloat_patch_expanded_text') &&
        bloatCleanTrim.ok &&
        !brokenQuotes.ok &&
        brokenQuotes.reason === 'unbalanced_quotes',
      JSON.stringify({ tooLongDelta, bloatExpanded, bloatCleanTrim, brokenQuotes }),
    );
  }

  // Test 8: Spatial-atlas chapter excerpt loader & concise truncation
  {
    const excerpt = loadSpatialAtlasExcerpt('vol1', 'ch01', 's01', 900);
    assert(
      'T8: Spatial-atlas loader extracts matching chapter/section hard-lock & respects truncation',
      excerpt.includes('ch01-s01') && excerpt.includes('空间与守恒硬锁') && excerpt.length <= 920,
      `len=${excerpt.length}, preview=${excerpt.slice(0, 80)}`,
    );
  }

  console.log(`\nSELF_TEST_SUMMARY: passed=${passed} failed=${failed}`);
  if (failed > 0) process.exit(1);
}

// ==========================
// CLI Entrypoint
// ==========================

function parseChapterFilter(args: string[]): Set<string> | undefined {
  const idx = args.indexOf('--chapters');
  if (idx === -1 || !args[idx + 1]) return undefined;
  const set = new Set(
    args[idx + 1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return set.size > 0 ? set : undefined;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const chapterFilter = parseChapterFilter(args);

  if (args.includes('--apply')) {
    runApplyMode(chapterFilter);
    return;
  }

  const { candidates, stats } = buildCandidateInventory(chapterFilter);

  if (args.includes('--llm')) {
    const fresh = args.includes('--fresh');
    await runLlmTriage(candidates, stats, fresh);
    return;
  }

  // Default: Offline Candidate Inventory (zero API cost)
  const chapterCount = new Set(candidates.map((c) => c.chapter)).size;
  const withAtlas = candidates.filter((c) => c.atlas_excerpt.length > 0).length;

  console.log('=== 《河岳正气歌》Engine 5：离线候选盘点（Zero API Cost）===');
  console.log(
    `Director MED : raw=${stats.director_raw_med} | resolved_filtered=${stats.director_resolved_filtered} | surviving=${stats.director_surviving}`,
  );
  console.log(
    `Bloat MED    : raw=${stats.bloat_raw_med} | resolved_filtered=${stats.bloat_resolved_filtered} | surviving=${stats.bloat_surviving}`,
  );
  console.log(`Acupoint Hits: surviving=${stats.acupoint_hits} (scanned all 300 sections)`);
  console.log(
    `TOTAL        : surviving=${stats.total_surviving} across ${chapterCount} chapters (spatial-atlas attached: ${withAtlas}/${stats.total_surviving})`,
  );

  const acuCandidates = candidates.filter((c) => c.source === 'acupoint');
  if (acuCandidates.length > 0) {
    console.log('\n--- Acupoint Radar Surviving Hits ---');
    for (const c of acuCandidates) {
      console.log(
        `  [${c.id}] ${c.file}:L${c.line} [${(c.matched_acupoints || []).join(',')}] — 「${c.quote}」`,
      );
    }
  }

  // Show breakdown by volume for quick visibility
  const byVol = new Map<string, { director: number; bloat: number; acupoint: number }>();
  for (const c of candidates) {
    if (!byVol.has(c.vol)) byVol.set(c.vol, { director: 0, bloat: 0, acupoint: 0 });
    byVol.get(c.vol)![c.source]++;
  }
  console.log('\n--- Surviving Breakdown by Volume ---');
  for (const vol of [...byVol.keys()].sort()) {
    const b = byVol.get(vol)!;
    console.log(
      `  ${vol}: director=${b.director} | bloat=${b.bloat} | acupoint=${b.acupoint} | subtotal=${b.director + b.bloat + b.acupoint}`,
    );
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
