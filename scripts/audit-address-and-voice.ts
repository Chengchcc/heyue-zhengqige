#!/usr/bin/env bun
/**
 * 《河岳正气歌》Engine 1：称谓矩阵与阵营政治口风审计引擎
 *
 * 依据 `wiki/relationships/forms-of-address.md`（3.0 全书 60 回封卷定稿称谓规范）构建双模审计：
 *   Mode 1（离线确定性扫描 · 零 API 成本）：
 *     - 硬红线校验（仅扫 `「...」` 对白层）：
 *       1) 全书禁词「东家」（含「少东家」等，逐条报告 file:line + 原文片段）
 *       2) 明觉自称「老衲」（全书须自称「洒家」；排除无垢禅师/扫地老僧等他僧误报）
 *       3) 「荇儿 / 衡哥」在 Ch35-s04 伏牛定情前抢跑（排除祝烈/薛素娘长辈唤「荇儿」）
 *       4) 全书禁词「坛主」；耿山/贺重自称「俺」（须自称「我 / 耿某 / 贺某」）
 *     - 全量提取所有包含以下要素的 `「...」` 对白行并输出紧凑离线汇总 `reports/address-voice-offline.json`：
 *       (a) `大都`（阵营地理与政权口风分流）
 *       (b) 帝王年号（`大德|至元|至大|延祐|景定|咸淳|德祐|祥兴`）
 *       (c) 跨辈分/官职/江湖称谓（`大人|参政|百户|千户|万户|山长|道长|大师|前辈|老爷子|姑娘|小姐|公子|东家|世伯|叔父|师兄|师妹|师父`）
 *
 *   Mode 2（LLM 语境深审 · `--llm [--fresh]`）：
 *     - 聚焦全量 `大都` 对白 + 全量帝王年号对白 + 全量 `东家`/硬红线对白 + 高危可疑称谓对白；
 *     - 按回/8~12 条分批，每条附前后 ±2 非空段上下文，断点续传缓存至 `reports/address-voice-cache.jsonl`；
 *     - 精审耿山 Ch27-s04 脱甲前后口风、对正气盟遗民裴铮口吻、伪装/公文引述豁免、师门随称与信息边界；
 *     - 生成按严重度排序的 `reports/address-voice-audit.json` 与 `reports/address-voice-audit.md`。
 *
 * 用法：
 *   bun scripts/audit-address-and-voice.ts --self-test
 *   bun scripts/audit-address-and-voice.ts [files...]
 *   CONCURRENCY=25 bun scripts/audit-address-and-voice.ts --llm [--fresh]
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

// ==========================
// Types
// ==========================

export type ExtractionCategory = 'dadu' | 'reign' | 'dongjia' | 'title' | 'hard_flag';
export type Verdict = 'OK' | 'VIOLATION' | 'SOFT_WARN';
export type Severity = 'HIGH' | 'MED' | 'LOW';

export interface DeterministicViolation {
  rule:
    | 'FORBIDDEN_DONGJIA'
    | 'MINGJUE_LAONA'
    | 'PREMATURE_INTIMATE_ADDRESS'
    | 'FORBIDDEN_TANZHU'
    | 'GENG_HE_SELF_AN';
  severity: 'HIGH' | 'MED';
  file: string;
  chapter: string;
  chNum: number;
  secNum: number;
  line: number;
  quote: string;
  snippet: string;
  reason: string;
  fix: string;
}

export interface ExtractedDialogueItem {
  key: string; // `${file}:L${line}`
  file: string;
  chapter: string;
  chNum: number;
  secNum: number;
  line: number;
  chapterTitle: string;
  quotes: string[];
  rawLine: string;
  context: string;
  categories: ExtractionCategory[];
  matchedTokens: string[];
  llmPriority: boolean;
  llmReason: string;
}

export interface AuditedItemResult {
  file: string;
  line: number;
  quote: string;
  speaker: string;
  listener: string;
  is_disguise_or_official_quote: boolean;
  verdict: Verdict;
  severity: Severity;
  reason: string;
  fix: string;
  categories?: ExtractionCategory[];
  matched_tokens?: string[];
  source?: 'llm' | 'deterministic' | 'both';
}

interface BatchCacheEntry {
  batch_id: string;
  items_count: number;
  results: AuditedItemResult[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

// ==========================
// Regex & Constants
// ==========================

export const REIGN_RE = /(?:大德|至元|至大|延祐|景定|咸淳|德祐|祥兴)/g;
export const TITLE_RE =
  /(?:大人|参政|百户|千户|万户|山长|道长|大师|前辈|老爷子|姑娘|小姐|公子|东家|世伯|叔父|师兄|师妹|师父)/g;
const DIALOGUE_RE = /「([^」]+)」/g;

const OTHER_MONK_RE = /(?:无垢|扫地老僧|老僧|枯荣|方丈|禅师|丹增|贡嘎|番僧|红袍僧|老和尚)/;
const ELDER_XINGER_SPEAKER_RE = /(?:祝烈|薛素娘|严修明|陆大娘|义父)/;
const GENG_HE_RE = /(?:耿山|贺重|耿百户|贺师叔)/;
const OTHER_AN_SPEAKER_RE = /(?:王奎|董彪|村汉|庄稼汉|赵铁|老汉|汉子|兵卒|军汉|脚夫|车夫|伙计|铁匠|老农)/;

const CACHE_PATH = 'reports/address-voice-cache.jsonl';
const OFFLINE_JSON = 'reports/address-voice-offline.json';
const OUT_JSON = 'reports/address-voice-audit.json';
const OUT_MD = 'reports/address-voice-audit.md';

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '25', 10));

// ==========================
// Helpers
// ==========================

export function parseFileMeta(file: string): { vol: string; chapter: string; chNum: number; secNum: number } {
  const vm = file.match(/(vol\d+)\/(ch(\d+))-s(\d+)\.md$/);
  if (vm) {
    return {
      vol: vm[1],
      chapter: `${vm[1]}/${vm[2]}`,
      chNum: parseInt(vm[3], 10),
      secNum: parseInt(vm[4], 10),
    };
  }
  const cm = file.match(/ch(\d+)(?:-s(\d+))?/);
  return {
    vol: 'vol0',
    chapter: cm ? `ch${cm[1]}` : file,
    chNum: cm ? parseInt(cm[1], 10) : 0,
    secNum: cm && cm[2] ? parseInt(cm[2], 10) : 0,
  };
}

export function extractDialoguesFromLine(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(DIALOGUE_RE)) {
    const q = m[1].trim();
    if (q) out.push(q);
  }
  return out;
}

function getNonEmptyParagraphs(lines: string[]): { lineNum: number; text: string }[] {
  const out: { lineNum: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#') || t === '* * *') continue;
    out.push({ lineNum: i + 1, text: t });
  }
  return out;
}

export function buildContextWindow(
  nonEmpty: { lineNum: number; text: string }[],
  idxInNonEmpty: number,
  radius = 2
): string {
  const start = Math.max(0, idxInNonEmpty - radius);
  const end = Math.min(nonEmpty.length - 1, idxInNonEmpty + radius);
  const parts: string[] = [];
  for (let i = start; i <= end; i++) {
    const mark = i === idxInNonEmpty ? '>>>' : '   ';
    parts.push(`${mark} [L${nonEmpty[i].lineNum}] ${nonEmpty[i].text}`);
  }
  return parts.join('\n');
}

function getNarrationOutsideQuotes(line: string): string {
  return line.replace(DIALOGUE_RE, ' ');
}

function loadChapterTitleMap(): Map<string, string> {
  const map = new Map<string, string>();
  for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    const dir = `drafts/${vol}`;
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!/^ch\d\d\.md$/.test(f)) continue;
      const ch = f.replace('.md', '');
      const firstLine = (readFileSync(`${dir}/${f}`, 'utf8').split('\n')[0] || '').replace(/^#\s*/, '').trim();
      map.set(`${vol}/${ch}`, firstLine);
    }
  }
  return map;
}

/**
 * Determine whether a `title`-only dialogue item is high-signal / suspicious enough
 * to include in the LLM deep audit batch (avoiding noise on routine benign titles).
 */
export function evaluateSuspiciousTitle(
  chNum: number,
  secNum: number,
  dialogueJoined: string,
  rawLine: string,
  context: string,
  titleTokens: string[]
): { suspicious: boolean; reason: string } {
  const tokens = new Set(titleTokens);

  // 1. 东家 is always sent
  if (tokens.has('东家')) {
    return { suspicious: true, reason: '禁词「东家」需核验语境与替代称谓' };
  }

  // 2. 小姐 / 世伯 / 叔父 — rare/register-sensitive cross-generation or gentry terms
  if (tokens.has('小姐') || tokens.has('世伯') || tokens.has('叔父')) {
    return { suspicious: true, reason: '罕见/跨辈分或官宦家称（小姐/世伯/叔父）需核验户籍语感' };
  }

  // 3. 大师 — check Mingjue vs Tibetan lamas (贡嘎/丹增须称大上师/上师，不可称大师)
  if (tokens.has('大师') && /(?:丹增|贡嘎|番僧|明觉|上师)/.test(context)) {
    return { suspicious: true, reason: '「大师」涉及藏密上师或明觉称谓边界' };
  }

  // 4. 师兄 / 师妹 — check Beggars' Sect (丐帮禁互称师兄师弟), Chen/Mingjue, or YunTai rank errors
  if (tokens.has('师兄') || tokens.has('师妹')) {
    if (/(?:丐帮|焦怀远|游通|长老|陈不归|明觉|二师兄|二师弟)/.test(context)) {
      return { suspicious: true, reason: '「师兄/师妹」涉及丐帮/僧道/云台排行红线' };
    }
  }

  // 5. 师父 — check Shen Xing calling Yan Xiuming before Ch35-s04, or Funiu Three Hermits boundary
  if (tokens.has('师父')) {
    if ((chNum < 35 || (chNum === 35 && secNum < 4)) && /(?:沈荇|严修明|严山长)/.test(context)) {
      return { suspicious: true, reason: '定情前「师父」称谓需核验沈荇是否抢跑唤严山长' };
    }
    if (/(?:陆清商|卫沧|那顺|三隐)/.test(context)) {
      return { suspicious: true, reason: '伏牛三隐边界：不可乱攀师徒称谓' };
    }
  }

  // 6. 姑娘 — check post-Ch09 Zhou->Shen regression, post-Ch27-s05 Geng->Han regression, Ch57 Wang Kui boundary
  if (tokens.has('姑娘')) {
    if (
      (chNum >= 10 && /(?:周衡|沈姑娘)/.test(rawLine) && /沈姑娘/.test(dialogueJoined)) ||
      (chNum >= 28 && /(?:耿山|韩姑娘)/.test(context) && /韩姑娘/.test(dialogueJoined)) ||
      (chNum === 57 && /韩姑娘/.test(dialogueJoined))
    ) {
      return { suspicious: true, reason: '「姑娘」涉及周沈/耿韩称谓晋阶或退行边界' };
    }
  }

  // 7. 公子 — check post-Ch09 Shen->Zhou regression or Suhe/Han Qinghuai cross-dressing boundary
  if (tokens.has('公子') && chNum >= 10 && /(?:沈荇|周公子|苏合|阿思兰)/.test(context)) {
    return { suspicious: true, reason: '「公子」涉及卷二后周沈称谓演化或苏合身份边界' };
  }

  // 8. 百户 / 千户 / 万户 / 参政 / 大人 — check Geng Shan post-Ch27-s04 renunciation, Yan/Gao/Lian/Batu register
  if (tokens.has('百户') && chNum >= 28 && /(?:耿山|韩青槐|青槐|周衡|沈荇)/.test(context)) {
    return { suspicious: true, reason: 'Ch27-s04 脱甲辞官后「百户」称谓需核验说话人立场与信息边界' };
  }
  if ((tokens.has('参政') || tokens.has('大人')) && /(?:严修明|高承业|廉明远|陛下|总督|巡抚|知府|知县)/.test(context)) {
    return { suspicious: true, reason: '高官面称「大人/参政」需核验严修明不卑不亢与元代官制' };
  }

  // 9. 山长 / 道长 / 前辈 / 老爷子 — check post-Ch35-s04 cross-sect shift or Qin Bo / Feng Shouzhuo / Zheng Sixiao
  if (
    (tokens.has('山长') || tokens.has('道长') || tokens.has('前辈')) &&
    ((chNum >= 37 && /(?:周衡|沈荇|严修明|祝烈|陈不归|明觉|贺重)/.test(context)) ||
      /(?:秦伯|秦老哥|冯守拙|郑思肖)/.test(context))
  ) {
    return { suspicious: true, reason: '卷四五跨师门改口或长辈称谓需核验是否遗漏晋阶/越辈' };
  }

  return { suspicious: false, reason: '' };
}

// ==========================
// Mode 1: Offline Deterministic Scanner
// ==========================

export function scanSectionAddressOffline(
  file: string,
  content: string,
  chapterTitle = ''
): {
  hardViolations: DeterministicViolation[];
  extractedItems: ExtractedDialogueItem[];
} {
  const meta = parseFileMeta(file);
  const lines = content.split('\n');
  const nonEmpty = getNonEmptyParagraphs(lines);

  const hardViolations: DeterministicViolation[] = [];
  const extractedItems: ExtractedDialogueItem[] = [];

  for (let idx = 0; idx < nonEmpty.length; idx++) {
    const row = nonEmpty[idx];
    const quotes = extractDialoguesFromLine(row.text);
    if (quotes.length === 0) continue;

    const joinedQuotes = quotes.join(' ｜ ');
    const narration = getNarrationOutsideQuotes(row.text);
    const context = buildContextWindow(nonEmpty, idx, 2);
    const prevText = idx > 0 ? nonEmpty[idx - 1].text : '';

    const categories = new Set<ExtractionCategory>();
    const matchedTokens = new Set<string>();
    let hasHardFlag = false;

    // --- Hard Check 1: 东家 (全书禁词) ---
    if (joinedQuotes.includes('东家')) {
      hasHardFlag = true;
      categories.add('dongjia');
      categories.add('hard_flag');
      matchedTokens.add('东家');
      const hitQuote = quotes.find((q) => q.includes('东家')) || joinedQuotes;
      hardViolations.push({
        rule: 'FORBIDDEN_DONGJIA',
        severity: 'HIGH',
        file,
        chapter: meta.chapter,
        chNum: meta.chNum,
        secNum: meta.secNum,
        line: row.lineNum,
        quote: hitQuote,
        snippet: row.text.slice(0, 120),
        reason: '《forms-of-address.md》铁律：全书禁用「东家」（含「少东家」），商户主仆应称「掌柜的 / 许掌柜 / 马掌柜 / 主家 / 少掌柜 / 少主」。',
        fix: '按具体商号与主仆关系改作「掌柜的 / XX掌柜 / 主家 / 少主」。',
      });
    }

    // --- Hard Check 2: 明觉自称「老衲」 ---
    if (joinedQuotes.includes('老衲')) {
      const sameLineMingjue = narration.includes('明觉');
      const sameLineOtherMonk = OTHER_MONK_RE.test(narration);
      const ctxMingjue = /明觉/.test(context) && !OTHER_MONK_RE.test(context);
      const prevMingjue = prevText.includes('明觉') && !sameLineOtherMonk && !OTHER_MONK_RE.test(prevText);
      if (sameLineMingjue || (!sameLineOtherMonk && (ctxMingjue || prevMingjue))) {
        hasHardFlag = true;
        categories.add('hard_flag');
        matchedTokens.add('老衲(明觉)');
        const hitQuote = quotes.find((q) => q.includes('老衲')) || joinedQuotes;
        hardViolations.push({
          rule: 'MINGJUE_LAONA',
          severity: 'HIGH',
          file,
          chapter: meta.chapter,
          chNum: meta.chNum,
          secNum: meta.secNum,
          line: row.lineNum,
          quote: hitQuote,
          snippet: row.text.slice(0, 120),
          reason: '《forms-of-address.md》铁律：明觉全书一律自称「洒家」，严禁混出「老衲」。',
          fix: '将「老衲」改为「洒家」。',
        });
      }
    }

    // --- Hard Check 3: 「荇儿 / 衡哥」在 Ch35-s04 伏牛定情前抢跑 ---
    const isBeforeBetrothal = meta.chNum > 0 && (meta.chNum < 35 || (meta.chNum === 35 && meta.secNum < 4));
    if (isBeforeBetrothal) {
      if (joinedQuotes.includes('衡哥')) {
        hasHardFlag = true;
        categories.add('hard_flag');
        matchedTokens.add('衡哥(Ch35前)');
        const hitQuote = quotes.find((q) => q.includes('衡哥')) || joinedQuotes;
        hardViolations.push({
          rule: 'PREMATURE_INTIMATE_ADDRESS',
          severity: 'HIGH',
          file,
          chapter: meta.chapter,
          chNum: meta.chNum,
          secNum: meta.secNum,
          line: row.lineNum,
          quote: hitQuote,
          snippet: row.text.slice(0, 120),
          reason: `Ch35-s04 伏牛互许终身前（当前 ${meta.chapter}-s0${meta.secNum}）严禁出现「衡哥」，定情前沈荇应称「周衡 / 周公子 / 呆书生 / 周大哥」。`,
          fix: '按阶段改回「周大哥」或「周衡」。',
        });
      }
      if (joinedQuotes.includes('荇儿')) {
        // 祝烈/薛素娘等长辈唤「荇儿」合法；其余（尤其周衡或未归属长辈者）在 Ch35-s04 前属抢跑违例
        const elderSpeaker =
          ELDER_XINGER_SPEAKER_RE.test(narration) ||
          (!narration.includes('周衡') && ELDER_XINGER_SPEAKER_RE.test(prevText));
        if (!elderSpeaker) {
          hasHardFlag = true;
          categories.add('hard_flag');
          matchedTokens.add('荇儿(Ch35前)');
          const hitQuote = quotes.find((q) => q.includes('荇儿')) || joinedQuotes;
          hardViolations.push({
            rule: 'PREMATURE_INTIMATE_ADDRESS',
            severity: 'HIGH',
            file,
            chapter: meta.chapter,
            chNum: meta.chNum,
            secNum: meta.secNum,
            line: row.lineNum,
            quote: hitQuote,
            snippet: row.text.slice(0, 120),
            reason: `Ch35-s04 伏牛互许终身前（当前 ${meta.chapter}-s0${meta.secNum}）非长辈严禁唤「荇儿」，周衡 Ch09 起至定情前应唤「阿荇」。`,
            fix: '改为「阿荇」（或对外引荐用「沈姑娘」）。',
          });
        }
      }
    }

    // --- Hard Check 4 (Bonus from forms-of-address.md): 坛主 ---
    if (joinedQuotes.includes('坛主')) {
      hasHardFlag = true;
      categories.add('hard_flag');
      matchedTokens.add('坛主');
      const hitQuote = quotes.find((q) => q.includes('坛主')) || joinedQuotes;
      hardViolations.push({
        rule: 'FORBIDDEN_TANZHU',
        severity: 'HIGH',
        file,
        chapter: meta.chapter,
        chNum: meta.chNum,
        secNum: meta.secNum,
        line: row.lineNum,
        quote: hitQuote,
        snippet: row.text.slice(0, 120),
        reason: '《forms-of-address.md》铁律：3.0 定稿全书禁用「坛主」，太湖明教基层称「祝大哥 / 分坛大哥」。',
        fix: '改为「祝大哥 / 分坛大哥 / 当家」。',
      });
    }

    // --- Hard Check 5 (Bonus from forms-of-address.md): 耿山 / 贺重自称「俺」 ---
    if (joinedQuotes.includes('俺')) {
      const sameLineGengHe = GENG_HE_RE.test(narration);
      const sameLineOther = OTHER_AN_SPEAKER_RE.test(narration);
      if (sameLineGengHe && !sameLineOther) {
        hasHardFlag = true;
        categories.add('hard_flag');
        matchedTokens.add('俺(耿山/贺重)');
        const hitQuote = quotes.find((q) => q.includes('俺')) || joinedQuotes;
        hardViolations.push({
          rule: 'GENG_HE_SELF_AN',
          severity: 'HIGH',
          file,
          chapter: meta.chapter,
          chNum: meta.chNum,
          secNum: meta.secNum,
          line: row.lineNum,
          quote: hitQuote,
          snippet: row.text.slice(0, 120),
          reason: '《forms-of-address.md》铁律：耿山、贺重一律自称「我 / 耿某 / 贺某」，严禁自称「俺」。',
          fix: '将「俺」改为「我 / 耿某 / 贺某」。',
        });
      }
    }

    // --- Extraction (a): 大都 ---
    if (joinedQuotes.includes('大都')) {
      categories.add('dadu');
      matchedTokens.add('大都');
    }

    // --- Extraction (b): Imperial reign titles ---
    for (const m of joinedQuotes.matchAll(REIGN_RE)) {
      categories.add('reign');
      matchedTokens.add(m[0]);
    }

    // --- Extraction (c): Cross-generation / official titles ---
    const titleHits: string[] = [];
    for (const m of joinedQuotes.matchAll(TITLE_RE)) {
      categories.add('title');
      matchedTokens.add(m[0]);
      titleHits.push(m[0]);
    }

    if (categories.size > 0) {
      let llmPriority = false;
      const llmReasons: string[] = [];
      if (categories.has('dadu')) {
        llmPriority = true;
        llmReasons.push('含「大都」政权/阵营口风');
      }
      if (categories.has('reign')) {
        llmPriority = true;
        llmReasons.push('含帝王年号');
      }
      if (categories.has('dongjia') || hasHardFlag) {
        llmPriority = true;
        llmReasons.push('命中硬红线（东家/老衲/抢跑称谓等）');
      }
      if (!llmPriority && categories.has('title')) {
        const susp = evaluateSuspiciousTitle(
          meta.chNum,
          meta.secNum,
          joinedQuotes,
          row.text,
          context,
          titleHits
        );
        if (susp.suspicious) {
          llmPriority = true;
          llmReasons.push(susp.reason);
        }
      }

      extractedItems.push({
        key: `${file}:L${row.lineNum}`,
        file,
        chapter: meta.chapter,
        chNum: meta.chNum,
        secNum: meta.secNum,
        line: row.lineNum,
        chapterTitle,
        quotes,
        rawLine: row.text,
        context,
        categories: [...categories],
        matchedTokens: [...matchedTokens],
        llmPriority,
        llmReason: llmReasons.join('；'),
      });
    }
  }

  return { hardViolations, extractedItems };
}

// ==========================
// Self-Test Suite (>= 6 tests)
// ==========================

function runSelfTest(): void {
  const results: { name: string; pass: boolean; detail: string }[] = [];

  // Test 1: Dialogue extraction ignores narration outside 「...」 and handles multiple quotes + nested 『...』
  {
    const sample =
      '耿山走出大都南门，冷笑道：「『至元宝钞』我认得，但东家这笔账算错了。」「走罢！」';
    const qs = extractDialoguesFromLine(sample);
    const pass =
      qs.length === 2 &&
      qs[0].includes('『至元宝钞』') &&
      qs[0].includes('东家') &&
      !qs.join('').includes('大都');
    results.push({
      name: '1. 对白提取：仅取「...」内文字，保留嵌套『...』，不误抓旁白「大都」',
      pass,
      detail: `quotes=${JSON.stringify(qs)}`,
    });
  }

  // Test 2: 东家 hard check catches dialogue occurrence & ignores narration
  {
    const text = [
      '旁白里的东家不算对白。',
      '周衡躬身笑道：「东家息怒，小的这不是来了么？」',
    ].join('\n');
    const { hardViolations, extractedItems } = scanSectionAddressOffline('drafts/vol1/ch09-s02.md', text);
    const pass =
      hardViolations.length === 1 &&
      hardViolations[0].rule === 'FORBIDDEN_DONGJIA' &&
      hardViolations[0].line === 2 &&
      extractedItems.length === 1 &&
      extractedItems[0].llmPriority;
    results.push({
      name: '2. 硬红线「东家」：精准命中对白行 L2，忽略旁白 L1',
      pass,
      detail: `violations=${hardViolations.length}, line=${hardViolations[0]?.line}`,
    });
  }

  // Test 3: 明觉「老衲」caught while 无垢禅师/扫地老僧 not falsely flagged
  {
    const text = [
      '明觉大步迈出，合掌大笑道：「老衲今夜偏要尝尝这坛女儿红！」',
      '无垢禅师长眉一抖，哼道：「老衲在华阴镇才端起一碗汤面，便被锁进冷窟窿。」',
      '扫地老僧忙抢前半步打圆场：「阿弥陀佛，老衲管他两顿稀粥。」',
    ].join('\n');
    const { hardViolations } = scanSectionAddressOffline('drafts/vol3/ch36-s01.md', text);
    const pass =
      hardViolations.length === 1 &&
      hardViolations[0].rule === 'MINGJUE_LAONA' &&
      hardViolations[0].line === 1;
    results.push({
      name: '3. 硬红线明觉「老衲」：命中明觉 L1，绝不误伤无垢禅师与扫地老僧',
      pass,
      detail: `violations=${hardViolations.map((v) => `${v.rule}@L${v.line}`).join(',')}`,
    });
  }

  // Test 4: 「荇儿 / 衡哥」before Ch35-s04 caught, allowed at Ch35-s04+, elder 祝烈 calling 荇儿 allowed
  {
    const preBad = scanSectionAddressOffline(
      'drafts/vol2/ch20-s02.md',
      [
        '周衡轻声道：「荇儿，快跟我走。」',
        '沈荇拉住他袖口：「衡哥，小心暗箭！」',
      ].join('\n')
    );
    const preElderOk = scanSectionAddressOffline(
      'drafts/vol1/ch08-s02.md',
      '祝烈摸了摸她头顶，温声道：「荇儿，这趟北上莫逞强。」'
    );
    const postOk = scanSectionAddressOffline(
      'drafts/vol3/ch35-s04.md',
      [
        '沈荇轻声叮嘱：「衡哥，往后休再独自涉险。」',
        '周衡郑重点头：「荇儿，我记牢了。」',
      ].join('\n')
    );
    const pass =
      preBad.hardViolations.filter((v) => v.rule === 'PREMATURE_INTIMATE_ADDRESS').length === 2 &&
      preElderOk.hardViolations.length === 0 &&
      postOk.hardViolations.length === 0;
    results.push({
      name: '4. 硬红线「荇儿/衡哥」：Ch35-s04 前周沈抢跑必捕，祝烈唤荇儿与 Ch35-s04 起放行',
      pass,
      detail: `preBad=${preBad.hardViolations.length}, preElder=${preElderOk.hardViolations.length}, postOk=${postOk.hardViolations.length}`,
    });
  }

  // Test 5: 耿山/贺重自称「俺」caught while 王奎/村汉 allowed
  {
    const text = [
      '耿山一拍枪杆，粗声道：「俺今日绝不退半步！」',
      '王奎热泪滚落，哽咽道：「百户，俺们拼死也要护你出城！」',
    ].join('\n');
    const { hardViolations } = scanSectionAddressOffline('drafts/vol2/ch21-s05.md', text);
    const pass =
      hardViolations.length === 1 &&
      hardViolations[0].rule === 'GENG_HE_SELF_AN' &&
      hardViolations[0].line === 1;
    results.push({
      name: '5. 硬红线耿山/贺重自称「俺」：命中耿山 L1，放行王奎 L2',
      pass,
      detail: `violations=${hardViolations.map((v) => `${v.rule}@L${v.line}`).join(',')}`,
    });
  }

  // Test 6: Multi-category extraction & deduplication (大都 + 帝王年号 + 官职称谓 on same line)
  {
    const text = [
      '耿山低声道：「廉大人，自大德七年起大都外馆便暗换了至元宝钞底册。」',
      '崔伯谦冷笑道：「景定咸淳旧事，岂容尔等妄议！」',
    ].join('\n');
    const { extractedItems } = scanSectionAddressOffline('drafts/vol3/ch33-s04.md', text);
    const first = extractedItems[0];
    const second = extractedItems[1];
    const pass =
      extractedItems.length === 2 &&
      first.categories.includes('dadu') &&
      first.categories.includes('reign') &&
      first.categories.includes('title') &&
      first.matchedTokens.includes('大都') &&
      first.matchedTokens.includes('大德') &&
      first.matchedTokens.includes('至元') &&
      first.matchedTokens.includes('大人') &&
      second.categories.includes('reign') &&
      second.matchedTokens.includes('景定') &&
      second.matchedTokens.includes('咸淳');
    results.push({
      name: '6. 多维对白提取与去重：同句命中大都+年号+官称合并为单条并全量留痕',
      pass,
      detail: `firstCats=${first?.categories.join(',')}, secondTokens=${second?.matchedTokens.join(',')}`,
    });
  }

  // Test 7: Context window captures ±2 non-empty paragraphs skipping headings and dividers
  {
    const text = [
      '# 第一节',
      '第一段铺垫。',
      '',
      '* * *',
      '第二段上文。',
      '耿山沉声问：「你在大都深院见过旧档？」',
      '第四段下文。',
      '第五段后文。',
      '第六段超出窗口。',
    ].join('\n');
    const { extractedItems } = scanSectionAddressOffline('drafts/vol3/ch27-s05.md', text);
    const ctx = extractedItems[0]?.context || '';
    const pass =
      ctx.includes('第一段铺垫') &&
      ctx.includes('第二段上文') &&
      ctx.includes('>>> [L6]') &&
      ctx.includes('第四段下文') &&
      ctx.includes('第五段后文') &&
      !ctx.includes('第六段超出窗口') &&
      !ctx.includes('# 第一节');
    results.push({
      name: '7. 上下文窗口：准确抓取 ±2 非空段，跳过标题与分隔线',
      pass,
      detail: `linesInCtx=${ctx.split('\n').length}`,
    });
  }

  // Test 8: Suspicious title prioritization (丐帮互称师兄 flagged; benign 师父 outside boundary skipped)
  {
    const badBeggar = scanSectionAddressOffline(
      'drafts/vol1/ch07-s03.md',
      '游通冷冷盯着焦怀远道：「焦师兄，丐帮自有帮规。」'
    );
    const benignRoutine = scanSectionAddressOffline(
      'drafts/vol1/ch02-s01.md',
      '周衡垂手立在廊下，低声道：「师父，药炉火候已足。」'
    );
    const pass =
      badBeggar.extractedItems.length === 1 &&
      badBeggar.extractedItems[0].llmPriority === true &&
      benignRoutine.extractedItems.length === 1 &&
      benignRoutine.extractedItems[0].llmPriority === false;
    results.push({
      name: '8. 高危称谓筛选：丐帮互称师兄入 LLM 精审队列，常规周衡唤严修明师父免噪',
      pass,
      detail: `beggarPriority=${badBeggar.extractedItems[0]?.llmPriority}, routinePriority=${benignRoutine.extractedItems[0]?.llmPriority}`,
    });
  }

  let passed = 0;
  for (const r of results) {
    console.log(`  [${r.pass ? 'PASS' : 'FAIL'}] ${r.name} (${r.detail})`);
    if (r.pass) passed++;
  }
  console.log(`\nADDRESS_VOICE_SELF_TEST: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

// ==========================
// Mode 2: LLM System Prompt & Batched Execution
// ==========================

const ADDRESS_VOICE_SYSTEM_PROMPT = `你是传统金庸式武侠长篇《河岳正气歌》的「称谓矩阵与阵营政治口风总审」。
你将批量收到从 60 回正文中抽出的若干条对白（每条附精确文件、行号、章节回次、±2 段上下文）。请逐条对照以下《河岳正气歌》3.0 定稿铁律精审，绝不漏杀真违例，也绝不误杀伪装戏与公文引述！

### 核心铁律精要（源自 wiki/relationships/forms-of-address.md）

#### 一、阵营地理与政权口风分流（「燕京」vs「大都」）
1. **不向元廷的遗民与江湖人**（郑思肖、崔伯谦、林子敬、祝烈、焦怀远、沈荇、周衡、陈不归、明觉、陆大娘、裴铮、韩青槐觉醒后等）日常口风一律称**「燕京」**，严禁自然脱口叫「大都」。
2. **仅元廷官吏、现役军卒、色目胡商与大都本地差役**称**「大都」**（如廉明远、高承业、马合木、阿里木、阿兰、阿思兰、巴图、萨都、官军兵卒、外馆管事、城门官差等）。
3. **伪装 / 公文转述豁免**（必须标记 \`is_disguise_or_official_quote: true\` 且判 \`OK\`）：
   - 江湖人乔装元廷差役、官军或商行伙计，当着官府/色目人/外馆面演戏套话时称「大都」→ 属合理伪装！
   - 逐字念读元廷公文、账册、官印、路引，或转述元廷官员原话时称「大都」→ 属合理引述！
   - 但江湖人**私下对己方同伴**说话时，不可顺口叫「大都」。
4. **耿山关键时间线分流（极重点！）**：
   - **Ch27-s04 血村脱甲辞官前**（Ch15–Ch27-s03）：耿山系现役河北汉军百户，对部下/官吏/公事称「大都」属军户本色（\`OK\`）；但**面对正气盟前辈遗民裴铮**（如 Ch22-s02 问及文丞相柴市与正气盟旧事）时，若屡屡在遗民语境下顺口称「大都」而不改口或无反差铺垫，至少标 \`SOFT_WARN\`（提示可改「燕京」或保留一次军户惯口即可）。
   - **Ch27-s04 血村怒杀监军、脱甲绝官后**（\`ch27-s04\` 起至终局，如 \`ch27-s05\`、\`ch33-s04\` 等）：耿山已自绝元廷、与韩青槐及反元同道同行，私下再顺口把京城叫作「大都」属阵营口风滞后违例 → 判 \`VIOLATION\`（\`HIGH\` 或 \`MED\`，建议改「燕京」，若是「大都外馆」亦建议江湖私语改称「燕京外馆」或「北边外馆」）。

#### 二、武林人物去背帝王年号
1. 江湖人日常对话**不顺口背诵**「至元十九年」「大德七年」「至大」「延祐」「景定」「咸淳」「德祐」「祥兴」等帝王年号，改用干支（「壬午冬」「丁未岁」）或相对时间（「二十年前」「前年」「开春」）。
2. **合法豁免**（标 \`is_disguise_or_official_quote: true\` 且判 \`OK\`）：
   - **法定货币/器物专名**：「至元宝钞」「中统钞」「至元钞」是元代通用钞票名称，任何人（含江湖人、百姓）说「至元宝钞」均完全合法！
   - 官府公文、契纸、铭款、墓碑、官吏办案公堂用语、或乔装商贾报账核验钞版年份。
3. **绝对禁区**：前宋孤儒**郑思肖**纯用干支，口中绝不可出元廷年号（\`HIGH\` \`VIOLATION\`）；江湖草莽闲谈顺口报元廷年号（如「大德七年」「至元某年」）判 \`VIOLATION\` 或 \`SOFT_WARN\`。
4. **复杂政治口吻**：**严修明**认中原大统不卑屈，称元廷「朝廷 / 宫里」，不呼「陛下」亦不骂「鞑子」；**李孟** Ch58 登基后称海山「新君」、称爱育黎拔力八达「怀州旧主」。

#### 三、禁词、自称与门派称谓铁律
1. **「东家」全书禁用**（无论伪装与否，商号一律称「掌柜的 / 许掌柜 / 马掌柜 / 主家 / 少掌柜 / 少主」，不可用「东家 / 少东家」面称）→ \`HIGH\` \`VIOLATION\`。
2. **「坛主」全书禁用**（太湖明教称「祝大哥 / 分坛大哥」）。
3. **明觉**全书自称「洒家」，严禁「老衲」（无垢禅师、扫地老僧称「老衲」为 \`OK\`）。
4. **耿山、贺重**自称「我 / 耿某 / 贺某」，严禁「俺」（王奎、董彪、普通村汉说「俺」为 \`OK\`）。
5. **丐帮**非师徒门派，长老互称「焦长老 / 游长老」，严禁互称「师兄 / 师弟」；焦怀远自称「老叫化 / 我 / 老头子」不以「老九」自称。**陈不归与明觉**绝不互称师兄师弟。
6. **藏密萨迦派**：贡嘎称「大上师」、丹增称「上师」（不混称中原「大师」）。
7. **元代户籍与官制**：严禁明清官名（巡抚/总督/知府/知县/进士/举人/秀才等）；严格区分蒙古人/色目人/北方汉人/江南南人语感。

#### 四、称谓动态演化与信息边界
1. **周衡 ↔ 沈荇**：Ch09 破冰前称「沈姑娘 / 周公子 / 呆书生」；Ch09–Ch35-s03 周日常唤「阿荇」（外人引荐可称「沈姑娘」，私下不可倒退）、沈唤「周大哥」；**Ch35-s04 伏牛定情起**人前人后一律晋阶互唤「荇儿」↔「衡哥」（定情前严禁周沈互唤「荇儿/衡哥」；祝烈唤养女「荇儿」为 \`OK\`）。
2. **耿山 ↔ 韩青槐（苏合）**：Ch19–Ch27-s04 男装期耿唤「苏合」，苏合称「百户 / 耿百户 / 你」；Ch27-s05 现女儿身交付本名，耿初惊唤一声「韩姑娘」，次日起至终局直唤「青槐」（不唤「槐儿」）；Ch36-s05 起韩青槐晋阶唤「山哥」（平常仍可与「耿山」并用）。
3. **云台师门排行（定盘谱系 3-3-2-2-3-3）**：大师兄宋致远（字守矩）、二师兄杜松年（Ch04 殉难）、三师兄周衡（字叔平）、四师妹严筠、五师弟卢怀安、六师弟赵元朗（Ch28 殉堤）。江湖与书院一律直呼本名或师门排行（清零老三/老五绿林称呼），唯 Ch58-s05 李孟在官场语境下唤入幕皂吏宋致远冠礼表字「守矩」；严修明对周衡永远直呼「周衡」（不称字、不骂逆徒），周衡对严修明永远称「师父」；严修明称秦伯「秦老哥」不随晚辈称「秦伯」。
4. **跨师门随称边界**：定情前（Ch35-s03 前）沈荇礼称严修明「严山长」（严禁提前唤师父）、宋致远「宋师兄」、贺重「贺前辈」；卷四五定情重返师门后随周衡改口「师父 / 大师兄 / 贺师叔」，宋致远改口「三弟妹」，严筠互唤「筠姐↔阿荇」；东山方外客卿陈不归、明觉全书一律尊称「陈道长 / 明觉大师」（清零陈师叔/明觉师叔）。伏牛三隐（陆清商、卫沧、那顺）终生执晚辈礼，不乱攀师徒称谓。
5. **信息边界铁律**：阿思兰终身只称「苏合」不知「韩青槐」；巴图终身称「耿百户」「小书办」不知韩青槐女身与真名；Ch57 沙河王奎唤「韩姑娘」零「嫂子」。

### 输出规范（严格输出合法 JSON 对象，禁止 Markdown 包裹外多余文字）
对输入列表中的**每一条**（按相同 \`id\` 一一对应返回，不可遗漏）：
{
  "results": [
    {
      "id": 0,
      "speaker": "说话人姓名（或身份，如 耿山 / 门卒 / 周衡(乔装伙计)）",
      "listener": "听话人姓名或群体（如 韩青槐 / 裴铮 / 众盐户）",
      "is_disguise_or_official_quote": false,
      "verdict": "OK" | "VIOLATION" | "SOFT_WARN",
      "severity": "HIGH" | "MED" | "LOW",
      "reason": "简明扼要讲清判定依据（45字以内）",
      "fix": "若为 OK 填 \"\"；若为 VIOLATION/SOFT_WARN 给出最小侵入精确改法"
    }
  ]
}
注：verdict 为 "OK" 时 severity 填 "LOW"；VIOLATION 按触犯硬律程度填 "HIGH" 或 "MED"；SOFT_WARN 填 "MED" 或 "LOW"。`;

function createBatches(items: ExtractedDialogueItem[], targetSize = 10, maxSize = 12): { id: string; items: ExtractedDialogueItem[] }[] {
  const batches: { id: string; items: ExtractedDialogueItem[] }[] = [];
  let current: ExtractedDialogueItem[] = [];

  // Group by chapter first to preserve narrative coherence within a batch
  const byChapter = new Map<string, ExtractedDialogueItem[]>();
  for (const it of items) {
    const arr = byChapter.get(it.chapter) || [];
    arr.push(it);
    byChapter.set(it.chapter, arr);
  }

  let seq = 1;
  const flush = () => {
    if (current.length === 0) return;
    const firstCh = current[0].chapter.replace('/', '-');
    const lastCh = current[current.length - 1].chapter.replace('/', '-');
    const id = `b${String(seq++).padStart(3, '0')}_${firstCh === lastCh ? firstCh : `${firstCh}..${lastCh}`}`;
    batches.push({ id, items: current });
    current = [];
  };

  for (const [, chItems] of [...byChapter.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (chItems.length > maxSize) {
      flush();
      for (let i = 0; i < chItems.length; i += targetSize) {
        current = chItems.slice(i, i + targetSize);
        flush();
      }
      continue;
    }
    if (current.length > 0 && current.length + chItems.length > maxSize) {
      flush();
    }
    current.push(...chItems);
    if (current.length >= targetSize) {
      flush();
    }
  }
  flush();
  return batches;
}

function normalizeVerdict(v: unknown): Verdict {
  if (v === 'VIOLATION' || v === 'SOFT_WARN' || v === 'OK') return v;
  return 'OK';
}

function normalizeSeverity(s: unknown, verdict: Verdict): Severity {
  if (verdict === 'OK') return 'LOW';
  if (s === 'HIGH' || s === 'MED' || s === 'LOW') return s;
  return verdict === 'VIOLATION' ? 'MED' : 'LOW';
}

async function auditBatchLLM(batchId: string, items: ExtractedDialogueItem[]): Promise<BatchCacheEntry> {
  const userPayload = items
    .map((it, idx) => {
      const chHeader = it.chapterTitle ? `${it.chapter}（${it.chapterTitle}）` : it.chapter;
      return [
        `--- [ID=${idx}] ${it.file}:L${it.line} | ${chHeader} | 第${it.chNum}回第${it.secNum}节 ---`,
        `触发标签: ${it.categories.join(', ')} | 命中词: ${it.matchedTokens.join('、')} | 审重点: ${it.llmReason}`,
        `目标对白: ${it.quotes.map((q) => `「${q}」`).join(' ')}`,
        `上下文 (±2段):\n${it.context}`,
      ].join('\n');
    })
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
            { role: 'system', content: ADDRESS_VOICE_SYSTEM_PROMPT },
            {
              role: 'user',
              content: `请逐条审校以下 ${items.length} 条对白（严格按 id=0..${items.length - 1} 返回完整 JSON）：\n\n${userPayload}`,
            },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{"results":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { results: [] };
      }

      const rawList: any[] = Array.isArray(parsed?.results) ? parsed.results : [];
      const byId = new Map<number, any>();
      for (const r of rawList) {
        if (r && typeof r.id === 'number') byId.set(r.id, r);
      }

      const results: AuditedItemResult[] = items.map((it, idx) => {
        const r = byId.get(idx) || rawList[idx] || {};
        const verdict = normalizeVerdict(r.verdict);
        const severity = normalizeSeverity(r.severity, verdict);
        const quote = it.quotes.map((q) => `「${q}」`).join(' ');
        return {
          file: it.file,
          line: it.line,
          quote,
          speaker: String(r.speaker || '未明').trim(),
          listener: String(r.listener || '未明').trim(),
          is_disguise_or_official_quote: Boolean(r.is_disguise_or_official_quote),
          verdict,
          severity,
          reason: String(r.reason || '').trim(),
          fix: verdict === 'OK' ? '' : String(r.fix || '').trim(),
          categories: it.categories,
          matched_tokens: it.matchedTokens,
          source: 'llm',
        };
      });

      return {
        batch_id: batchId,
        items_count: items.length,
        results,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        cache_hit_tokens: data?.usage?.prompt_cache_hit_tokens || 0,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed auditing batch ${batchId}: ${String(lastErr)}`);
}

// ==========================
// Report Writers
// ==========================

const SEVERITY_ORDER: Record<Severity, number> = { HIGH: 0, MED: 1, LOW: 2 };
const VERDICT_ORDER: Record<Verdict, number> = { VIOLATION: 0, SOFT_WARN: 1, OK: 2 };

function mergeAndSortResults(
  llmResults: AuditedItemResult[],
  hardViolations: DeterministicViolation[]
): AuditedItemResult[] {
  const byKey = new Map<string, AuditedItemResult>();
  for (const r of llmResults) {
    byKey.set(`${r.file}:L${r.line}`, r);
  }
  // Ensure every deterministic hard violation is guaranteed to be flagged VIOLATION
  for (const hv of hardViolations) {
    const key = `${hv.file}:L${hv.line}`;
    const existing = byKey.get(key);
    if (existing) {
      if (existing.verdict !== 'VIOLATION') {
        existing.verdict = 'VIOLATION';
        existing.severity = 'HIGH';
        existing.reason = `[硬红线:${hv.rule}] ${hv.reason}${existing.reason ? `（LLM注：${existing.reason}）` : ''}`;
        existing.fix = existing.fix || hv.fix;
      }
      existing.source = 'both';
    } else {
      byKey.set(key, {
        file: hv.file,
        line: hv.line,
        quote: `「${hv.quote}」`,
        speaker: '见上下文',
        listener: '见上下文',
        is_disguise_or_official_quote: false,
        verdict: 'VIOLATION',
        severity: hv.severity,
        reason: `[硬红线:${hv.rule}] ${hv.reason}`,
        fix: hv.fix,
        categories: ['hard_flag'],
        matched_tokens: [hv.rule],
        source: 'deterministic',
      });
    }
  }

  return [...byKey.values()].sort((a, b) => {
    const vDiff = VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict];
    if (vDiff !== 0) return vDiff;
    const sDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sDiff !== 0) return sDiff;
    const fDiff = a.file.localeCompare(b.file);
    if (fDiff !== 0) return fDiff;
    return a.line - b.line;
  });
}

function writeLLMReports(
  allResults: AuditedItemResult[],
  offlineStats: {
    files_scanned: number;
    dadu_lines: number;
    reign_lines: number;
    dongjia_lines: number;
    title_lines: number;
    llm_audited_items: number;
    hard_violations: number;
  }
): void {
  mkdirSync('reports', { recursive: true });

  const violations = allResults.filter((r) => r.verdict === 'VIOLATION');
  const softWarns = allResults.filter((r) => r.verdict === 'SOFT_WARN');
  const oks = allResults.filter((r) => r.verdict === 'OK');
  const highCount = allResults.filter((r) => r.verdict !== 'OK' && r.severity === 'HIGH').length;
  const medCount = allResults.filter((r) => r.verdict !== 'OK' && r.severity === 'MED').length;
  const lowCount = allResults.filter((r) => r.verdict !== 'OK' && r.severity === 'LOW').length;
  const disguiseExemptCount = oks.filter((r) => r.is_disguise_or_official_quote).length;

  writeFileSync(
    OUT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        summary: {
          ...offlineStats,
          total_results: allResults.length,
          violations: violations.length,
          soft_warns: softWarns.length,
          ok: oks.length,
          disguise_or_official_exempt: disguiseExemptCount,
          by_severity_flagged: { HIGH: highCount, MED: medCount, LOW: lowCount },
        },
        items: allResults,
      },
      null,
      2
    )
  );

  const md: string[] = [
    '# 《河岳正气歌》称谓矩阵与阵营政治口风审计报告',
    '',
    `> 扫描节数：**${offlineStats.files_scanned} 节**｜进入深审：**${allResults.length} 条**｜\`VIOLATION=${violations.length}\`｜\`SOFT_WARN=${softWarns.length}\`｜\`OK=${oks.length}\`（其中伪装/公文/钞名豁免 **${disguiseExemptCount}** 条）`,
    `> 违例/预警分级：**HIGH=${highCount}**｜**MED=${medCount}**｜**LOW=${lowCount}**`,
    '',
    '## 一、问题清单（按 Verdict → Severity 排序）',
    '',
  ];

  const flagged = allResults.filter((r) => r.verdict !== 'OK');
  if (flagged.length === 0) {
    md.push('全书零违例、零软预警。', '');
  } else {
    for (const it of flagged) {
      const tag = `[${it.verdict}][${it.severity}]`;
      const disguise = it.is_disguise_or_official_quote ? '是（伪装/公文引述）' : '否';
      const cats = (it.categories || []).join(',');
      md.push(
        `- **${tag}** \`${it.file}:L${it.line}\` （${it.speaker} → ${it.listener}｜伪装/引述：${disguise}${cats ? `｜类目：${cats}` : ''}）`,
        `  - 原文：${it.quote}`,
        `  - 判定：${it.reason}`,
        `  - 改法：${it.fix || '（视上下文微调）'}`
      );
    }
    md.push('');
  }

  md.push('## 二、核验通过项概览（OK）', '');
  md.push(`共 **${oks.length}** 条对白核验通过（含 **${disguiseExemptCount}** 条伪装/公文/法定钞名豁免）。完整明细见 \`${OUT_JSON}\`。`, '');

  // List up to 40 notable disguise/official OKs for transparency
  const notableOks = oks.filter((r) => r.is_disguise_or_official_quote);
  if (notableOks.length > 0) {
    md.push('### 伪装 / 公文 / 钞名豁免明细', '');
    for (const it of notableOks) {
      md.push(
        `- **[OK][豁免]** \`${it.file}:L${it.line}\`（${it.speaker} → ${it.listener}）：${it.quote.slice(0, 70)}${it.quote.length > 70 ? '…' : ''} —— ${it.reason}`
      );
    }
    md.push('');
  }

  writeFileSync(OUT_MD, md.join('\n'));
  console.log(
    `\nADDRESS_VOICE_LLM_DONE items=${allResults.length} VIOLATION=${violations.length} SOFT_WARN=${softWarns.length} OK=${oks.length} (HIGH=${highCount} MED=${medCount} LOW=${lowCount})`
  );
  console.log(`Wrote ${OUT_MD} & ${OUT_JSON}`);
}

// ==========================
// Corpus Discovery & CLI
// ==========================

function collectSectionFiles(cliPaths: string[]): string[] {
  if (cliPaths.length > 0) return cliPaths.filter((p) => existsSync(p));
  const files: string[] = [];
  for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    const dir = `drafts/${vol}`;
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      if (/^ch\d\d-s\d\d\.md$/.test(f)) files.push(`${dir}/${f}`);
    }
  }
  return files;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const isLLM = args.includes('--llm');
  const fresh = args.includes('--fresh');
  const fileArgs = args.filter((a) => !a.startsWith('--'));
  const files = collectSectionFiles(fileArgs);
  const titleMap = loadChapterTitleMap();

  const allHardViolations: DeterministicViolation[] = [];
  const allExtracted: ExtractedDialogueItem[] = [];

  for (const f of files) {
    const meta = parseFileMeta(f);
    const content = readFileSync(f, 'utf8');
    const { hardViolations, extractedItems } = scanSectionAddressOffline(
      f,
      content,
      titleMap.get(meta.chapter) || ''
    );
    allHardViolations.push(...hardViolations);
    allExtracted.push(...extractedItems);
  }

  const daduItems = allExtracted.filter((x) => x.categories.includes('dadu'));
  const reignItems = allExtracted.filter((x) => x.categories.includes('reign'));
  const dongjiaItems = allExtracted.filter((x) => x.categories.includes('dongjia'));
  const titleItems = allExtracted.filter((x) => x.categories.includes('title'));
  const llmQueue = allExtracted.filter((x) => x.llmPriority);

  const offlineStats = {
    files_scanned: files.length,
    total_extracted_lines: allExtracted.length,
    dadu_lines: daduItems.length,
    reign_lines: reignItems.length,
    dongjia_lines: dongjiaItems.length,
    title_lines: titleItems.length,
    llm_audited_items: llmQueue.length,
    hard_violations: allHardViolations.length,
    hard_by_rule: {
      FORBIDDEN_DONGJIA: allHardViolations.filter((v) => v.rule === 'FORBIDDEN_DONGJIA').length,
      MINGJUE_LAONA: allHardViolations.filter((v) => v.rule === 'MINGJUE_LAONA').length,
      PREMATURE_INTIMATE_ADDRESS: allHardViolations.filter((v) => v.rule === 'PREMATURE_INTIMATE_ADDRESS').length,
      FORBIDDEN_TANZHU: allHardViolations.filter((v) => v.rule === 'FORBIDDEN_TANZHU').length,
      GENG_HE_SELF_AN: allHardViolations.filter((v) => v.rule === 'GENG_HE_SELF_AN').length,
    },
  };

  if (!isLLM) {
    mkdirSync('reports', { recursive: true });
    writeFileSync(
      OFFLINE_JSON,
      JSON.stringify(
        {
          generated_at: new Date().toISOString(),
          stats: offlineStats,
          hard_violations: allHardViolations,
          llm_priority_preview: llmQueue.map((x) => ({
            file: x.file,
            line: x.line,
            chapter: x.chapter,
            categories: x.categories,
            matched_tokens: x.matchedTokens,
            llm_reason: x.llmReason,
            quote: x.quotes.map((q) => `「${q}」`).join(' ').slice(0, 100),
          })),
        },
        null,
        2
      )
    );

    if (allHardViolations.length > 0) {
      console.log('=== 硬红线检出明细 ===');
      for (const hv of allHardViolations) {
        console.log(
          `[${hv.severity}][${hv.rule}] ${hv.file}:L${hv.line} — 「${hv.quote.slice(0, 60)}」 | ${hv.snippet.slice(0, 60)}`
        );
      }
      console.log('');
    }
    console.log(
      `ADDRESS_VOICE_OFFLINE files=${offlineStats.files_scanned} hard=${offlineStats.hard_violations} (dongjia=${offlineStats.hard_by_rule.FORBIDDEN_DONGJIA}, mingjue_laona=${offlineStats.hard_by_rule.MINGJUE_LAONA}, premature_intimate=${offlineStats.hard_by_rule.PREMATURE_INTIMATE_ADDRESS}, tanzhu=${offlineStats.hard_by_rule.FORBIDDEN_TANZHU}, geng_he_an=${offlineStats.hard_by_rule.GENG_HE_SELF_AN})`
    );
    console.log(
      `EXTRACTED total=${offlineStats.total_extracted_lines} dadu=${offlineStats.dadu_lines} reign=${offlineStats.reign_lines} dongjia=${offlineStats.dongjia_lines} titles=${offlineStats.title_lines} llm_queue=${offlineStats.llm_audited_items}`
    );
    console.log(`Saved offline summary -> ${OFFLINE_JSON}`);
    return;
  }

  // --- Mode 2: LLM Deep Audit ---
  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY for --llm mode');
    process.exit(1);
  }

  mkdirSync('reports', { recursive: true });
  if (fresh && existsSync(CACHE_PATH)) {
    unlinkSync(CACHE_PATH);
  }

  const cache = new Map<string, BatchCacheEntry>();
  if (existsSync(CACHE_PATH)) {
    for (const ln of readFileSync(CACHE_PATH, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const entry = JSON.parse(ln) as BatchCacheEntry;
        if (entry.batch_id) cache.set(entry.batch_id, entry);
      } catch {
        // ignore partial line
      }
    }
  }

  const batches = createBatches(llmQueue, 10, 12);
  const pending = batches.filter((b) => fresh || !cache.has(b.id));

  console.log(
    `Starting Address & Voice Audit (--llm): total_items=${llmQueue.length}, batches=${batches.length}, pending=${pending.length}, cached=${cache.size}, concurrency=${CONCURRENCY}, model=${MODEL}`
  );

  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < pending.length) {
      const cur = pending[idx++];
      const entry = await auditBatchLLM(cur.id, cur.items);
      cache.set(cur.id, entry);
      appendFileSync(CACHE_PATH, JSON.stringify(entry) + '\n');
      done++;
      const vCount = entry.results.filter((r) => r.verdict === 'VIOLATION').length;
      const wCount = entry.results.filter((r) => r.verdict === 'SOFT_WARN').length;
      console.log(
        `[${done}/${pending.length}] ${cur.id} (items=${entry.items_count}): VIOLATION=${vCount} SOFT_WARN=${wCount} (tok=${entry.prompt_tokens}+${entry.completion_tokens})`
      );
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, pending.length)) }, () => worker()));

  const allLLMResults: AuditedItemResult[] = [];
  for (const b of batches) {
    const entry = cache.get(b.id);
    if (entry) allLLMResults.push(...entry.results);
  }
  const merged = mergeAndSortResults(allLLMResults, allHardViolations);
  writeLLMReports(merged, offlineStats);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
