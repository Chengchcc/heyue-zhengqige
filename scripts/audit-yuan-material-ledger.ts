#!/usr/bin/env bun
/**
 * 《河岳正气歌》Engine 2：元代名物钞法、物价购买力与行军里程物理账本审计引擎
 *
 * 双模架构：
 *   1. --self-test
 *      运行确定性单元测试（法定最低面额违法拦截、合法五文小钞放行、纸钞/白银单位混用拦截、
 *      货币物价抽取、行军里程抽取、无误报净文本放行、LLM 幻觉引文剔除校验），任一失败退出码 1。
 *
 *   2. 默认离线模式（零 API，遍历全部 300 节 drafts/vol{1..5}/ch*-s*.md）
 *      - 抽取两大紧凑结构化账本：
 *        (1) Currency & Price Ledger（宝钞/银两/粮石/物价账本）
 *        (2) Travel Distance & Speed Ledger（里程与时间/交通/天候共现物理账本）
 *      - 执行确定性硬校验：
 *        (a) 至元通行宝钞十一等法定面额下限检查：严抓「一文/两文/二文/三文/四文」配「钞/零钞/小钞/宝钞/纸钞等」
 *            （至元宝钞最小面额为五文厘钞，绝无一至四文纸钞！）
 *        (b) 纸钞/白银量词硬伤检查：严抓「贯/文 + 银子/碎银/纹银/盐银」及「两/钱 + 宝钞/至元钞/中统钞/零钞」
 *      - 写出紧凑抽取账本至 reports/yuan-material-ledger-extract.json（目标 ~15–35KB）。
 *
 *   3. --llm [--fresh]
 *      - 读取紧凑抽取账本 + wiki/world/yuan-institutions.md + wiki/world/yuan-officials-and-daily-life.md
 *      - 并发调用 DeepSeek 执行三路聚焦深度审计：
 *        Pass 1: 法定钞法与面额硬伤
 *        Pass 2: 至元钞与中统钞 1:5 购买力跨卷锚定一致性
 *        Pass 3: 跨州县水陆行军「距离÷时辰」物理速度核验
 *      - 对每条 LLM 报告的 quote 做 drafts/ 全文逐字存在性核验（丢弃任何幻觉引文），
 *        合并离线硬命中后写出 reports/yuan-material-ledger.json 与 reports/yuan-material-ledger.md。
 *
 * 用法：
 *   bun scripts/audit-yuan-material-ledger.ts --self-test
 *   bun scripts/audit-yuan-material-ledger.ts [files...]
 *   bun scripts/audit-yuan-material-ledger.ts --llm [--fresh]
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

// ==========================
// Types
// ==========================

export interface CurrencyLedgerEntry {
  file: string;
  line: number;
  ch: string;
  item_snippet: string;
  context: string;
}

export interface TravelLedgerEntry {
  file: string;
  line: number;
  ch: string;
  distance_snippet: string;
  time_transport_weather: string[];
  context: string;
}

export type OfflineRuleId = 'ZHIYUAN_MIN_DENOMINATION' | 'UNIT_MIXUP';

export interface OfflineHardHit {
  file: string;
  line: number;
  ch: string;
  rule: OfflineRuleId;
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
  minimal_fix: string;
}

export interface ExtractedMaterialLedger {
  generated_at: string;
  files_scanned: number;
  summary: {
    currency_entries: number;
    travel_entries: number;
    offline_hard_hits: number;
    offline_high: number;
    offline_med: number;
  };
  offline_hard_hits: OfflineHardHit[];
  currency_ledger: CurrencyLedgerEntry[];
  travel_ledger: TravelLedgerEntry[];
}

export type AuditPassId =
  | 'denomination_and_baochao_law'
  | 'purchasing_power_consistency'
  | 'travel_speed_physics';

export interface RawAuditFinding {
  file: string;
  line: number;
  ch?: string;
  severity: 'HIGH' | 'MED';
  item?: string;
  quote: string;
  rationale: string;
  minimal_fix: string;
}

export interface VerifiedAuditFinding {
  pass: AuditPassId;
  pass_label: string;
  source: 'offline_hard' | 'llm_verified';
  file: string;
  line: number;
  ch: string;
  severity: 'HIGH' | 'MED';
  item: string;
  quote: string;
  rationale: string;
  minimal_fix: string;
}

export interface PassCacheResult {
  pass: AuditPassId;
  pass_label: string;
  summary: string;
  raw_count: number;
  dropped_hallucinated: number;
  findings: VerifiedAuditFinding[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

// ==========================
// Constants & Paths
// ==========================

const EXTRACT_PATH = 'reports/yuan-material-ledger-extract.json';
const LLM_CACHE_PATH = 'reports/yuan-material-ledger-cache.json';
const OUT_JSON = 'reports/yuan-material-ledger.json';
const OUT_MD = 'reports/yuan-material-ledger.md';

const WIKI_INSTITUTIONS_PATH = 'wiki/world/yuan-institutions.md';
const WIKI_DAILY_LIFE_PATH = 'wiki/world/yuan-officials-and-daily-life.md';

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';

const PASS_LABELS: Record<AuditPassId, string> = {
  denomination_and_baochao_law: '一、法定钞法与面额硬伤',
  purchasing_power_consistency: '二、至元钞与中统钞 1:5 购买力跨卷锚定一致性',
  travel_speed_physics: '三、跨州县水陆行军「距离÷时辰」物理速度核验',
};

// ==========================
// Deterministic Regexes & Helpers
// ==========================

// Core currency / silver / grain / weight pattern (strict superset of spec regex on optional noun suffix)
const CURRENCY_RE =
  /[一二三四五六七八九十百千万两半几余\d]+(?:文|贯|锭|两|钱|分|斗|石|斤)(?:至元小钞|至元宝钞|至元钞|中统宝钞|中统钞|封口钞|零钞|小钞|宝钞|官钞|昏钞|干钞|旧钞|新钞|破钞|大钞|纸钞|钞|碎银|纹银|盐银|官银|白银|银子|银两|糙米|陈米|官米|麦子)?/g;

// Travel distance pattern (includes 两/半 so 两千里/两三里/半里 are captured intact)
const DISTANCE_RE = /[一二三四五六七八九十百千两半余\d]+里/g;

// Time / transport / weather co-occurrence tokens
const TTW_RE =
  /日|宿|夜|天|时辰|刻|快马|单骑|健骡|驴车|步卒|步行|摇橹|逆水|顺水|暴雪|大雪|暴雨|伏汛|泥泞/g;

// Hard Check 1: 至元通行宝钞 11 法定面额最低为「五文厘钞」，严禁 1–4 文纸钞
// Boundary guard excludes preceding numerals (e.g. 二十四文宝钞 / 一百零二文钞 / 十四文小钞)
const ILLEGAL_MIN_DENOM_RE =
  /(?:^|[^一二三四五六七八九十百千万零两\d])((?:一|两|二|三|四)文(?:至元|中统|通行)?(?:零|小|宝|纸|官|昏|旧|新|干|破)?钞)/g;

// Hard Check 2: 纸钞论文贯锭、白银论钱两锭，严禁量词混用
const UNIT_MIXUP_RE =
  /([一二三四五六七八九十百千万两半几余\d]+(?:(?:文|贯)(?:碎银|纹银|盐银|官银|白银|银子|银两)|(?:两|钱)(?:至元小钞|至元宝钞|至元钞|中统宝钞|中统钞|零钞|小钞|宝钞|官钞|纸钞)))/g;

// Noise filters to keep the extracted ledger compact and high-signal without losing genuine entries
const FEN_FINANCIAL_CTX_RE = /(?:工墨|利钱|利息|月息|年息|税|折耗|钱粮|厘|平准库|贴补|贴水|银|宝钞|至元钞|中统钞)/;
const FEN_METAPHOR_RE = /^(?:半分|几分|十分|一分|两分|三分|四分|五分|六分|七分|八分|九分)$/;
const FEN_METAPHOR_FOLLOW_RE =
  /^(?:工墨|利|息|税|银|钞|厘|折|钱|重|地|租|佣)/;

const LIANG_NON_WEIGHT_AFTER_RE =
  /^(?:个|声|步|下|天|日|夜|宿|刻|句|口|碗|盏|杯|眼|手|脚|人|名|位|条|艘|只|匹|辆|张|封|卷|页|本|间|座|处|趟|回|次|番|遭|阵|道|股|缕|滴|根|支|把|柄|刀|剑|枪|箭|丈|尺|寸|里|年|月|岁|更|炷|柱|分|成|半|三|四|五|六|七|八|九|十|百|千|万|旁|侧|边|头|端|面|岸|厢|军|家|派|方|路)/;
const LIANG_WEIGHT_CTX_RE =
  /(?:银|金|茶|酒|肉|药|盐|丝|米|麦|秤|戥|买|卖|值|赏|添|抓|称|包|钱|斤|俸|赏格|酬|赔|欠|借|赎)/;

const JIN_WEAPON_OR_BODY_CTX_RE =
  /(?:降魔杵|铁杵|大杵|重杵|铁匣|黑铁匣|匣子|铁钟|青石|巨石|夯木|木夯|柳笼|大笼|铁砣|铁柱|木桶|粗袋|木船|大船|石锁|石碑|大汉|身躯|大马|战马|铁甲|重剑|大刀|铁锤|闸门|城门|千斤坠|气力|臂力|力道|斤两|大斧|铁棒|长枪|铜锤|石磨|铁锚|铁链|巨鼎|大鼎|石柱|巨木|大石|铁门|铁闸|石门|铜钟|铁球|狼牙棒)/;

// Non-travel figurative uses of 天/日/夜/宿/刻 when checking TTW co-occurrence
const NON_TRAVEL_TTW_CONTEXT_RE =
  /^(?:天下|天子|苍天|老天|长生天|天雷|吞天|冲天|漫天|从天而降|天穹|天际|天色|日后|昔日|往日|平日|今日|当日|日光|宿苇|宿怨|宿卫|刻着|刻有|此刻|立刻|即刻|片刻)$/;

export function deriveChapterId(file: string): string {
  const m = file.match(/(vol\d+)\/(ch\d+)/);
  if (m) return `${m[1]}/${m[2]}`;
  const m2 = file.match(/(ch\d+)/);
  return m2 ? m2[1] : file;
}

export function listAllSectionFiles(): string[] {
  const files: string[] = [];
  for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    const dir = `drafts/${vol}`;
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      if (/^ch\d+-s\d+\.md$/.test(f)) {
        files.push(`${dir}/${f}`);
      }
    }
  }
  return files;
}

function sliceCompactContext(line: string, start: number, end: number, before = 16, after = 20): string {
  const s = Math.max(0, start - before);
  const e = Math.min(line.length, end + after);
  return line.slice(s, e).trim();
}

function extractMeaningfulTTWTokens(windowText: string): string[] {
  const found = new Set<string>();
  for (const m of windowText.matchAll(TTW_RE)) {
    const tok = m[0];
    const idx = m.index ?? 0;
    // Skip clearly non-travel compounds for single-char tokens (天/日/宿/刻)
    if (tok.length === 1) {
      const pairBefore = windowText.slice(Math.max(0, idx - 1), idx + 1);
      const pairAfter = windowText.slice(idx, Math.min(windowText.length, idx + 2));
      const quad = windowText.slice(Math.max(0, idx - 2), Math.min(windowText.length, idx + 2));
      if (
        NON_TRAVEL_TTW_CONTEXT_RE.test(pairBefore) ||
        NON_TRAVEL_TTW_CONTEXT_RE.test(pairAfter) ||
        NON_TRAVEL_TTW_CONTEXT_RE.test(quad)
      ) {
        continue;
      }
    }
    found.add(tok);
  }
  return [...found];
}

// ==========================
// Core Deterministic Extractor & Hard Checker
// ==========================

export function scanSectionMaterial(
  file: string,
  content: string
): {
  currency: CurrencyLedgerEntry[];
  travel: TravelLedgerEntry[];
  hardHits: OfflineHardHit[];
} {
  const ch = deriveChapterId(file);
  const lines = content.split('\n');
  const currency: CurrencyLedgerEntry[] = [];
  const travel: TravelLedgerEntry[] = [];
  const hardHits: OfflineHardHit[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line === '* * *') continue;
    const lineNo = i + 1;

    // 1. Offline Hard Check A: 至元通行宝钞最低面额（五文厘钞）硬伤
    for (const m of line.matchAll(ILLEGAL_MIN_DENOM_RE)) {
      const badToken = m[1];
      const matchPos = (m.index ?? 0) + m[0].indexOf(badToken);
      const quote = sliceCompactContext(line, matchPos, matchPos + badToken.length, 6, 10);
      hardHits.push({
        file,
        line: lineNo,
        ch,
        rule: 'ZHIYUAN_MIN_DENOMINATION',
        severity: 'HIGH',
        quote,
        reason: `《至元通行宝钞》十一等法定面额（二贯至五文）最低为「五文厘钞」，大德朝绝无「${badToken}」此等低于五文之纸钞。`,
        minimal_fix: `将「${badToken}」改为合法最小面额「五文小钞」或「五文零钞」（或改写为买数张饼共付五文/十文小钞）。`,
      });
    }

    // 2. Offline Hard Check B: 纸钞/白银量词混用
    for (const m of line.matchAll(UNIT_MIXUP_RE)) {
      const badToken = m[1];
      const matchPos = m.index ?? 0;
      const quote = sliceCompactContext(line, matchPos, matchPos + badToken.length, 6, 10);
      hardHits.push({
        file,
        line: lineNo,
        ch,
        rule: 'UNIT_MIXUP',
        severity: 'HIGH',
        quote,
        reason: `元代币制量词铁律：纸钞论「文、贯、锭」，白银论「钱、两、锭」，出现混用量词「${badToken}」。`,
        minimal_fix: `按实物材质更正量词：纸钞改用「文/贯/锭」，白银改用「钱/两/锭」。`,
      });
    }

    // 3. Currency & Price Ledger Extraction
    const rawCurMatches = [...line.matchAll(CURRENCY_RE)];
    // Merge directly adjacent compound denominations (e.g. 一贯 + 五百文 => 一贯五百文, 二两 + 八钱 => 二两八钱)
    const mergedMatches: { text: string; start: number; end: number }[] = [];
    for (const m of rawCurMatches) {
      const text = m[0];
      const start = m.index ?? 0;
      const end = start + text.length;
      const prev = mergedMatches[mergedMatches.length - 1];
      if (
        prev &&
        prev.end === start &&
        /(?:贯|两|石|斗)$/.test(prev.text) &&
        /(?:文|钱|分|斗|升)/.test(text)
      ) {
        prev.text += text;
        prev.end = end;
      } else {
        mergedMatches.push({ text, start, end });
      }
    }

    for (const item of mergedMatches) {
      const tok = item.text;
      const after = line.slice(item.end, item.end + 4);
      const localCtx = line.slice(Math.max(0, item.start - 14), Math.min(line.length, item.end + 14));
      const parsed = tok.match(/([一二三四五六七八九十百千万两半几余\d]+)(文|贯|锭|两|钱|分|斗|石|斤)(.*)$/);
      if (!parsed) continue;
      const [, , unit, suffix] = parsed;

      // Filter false positives while preserving 100% of currency, silver, price, tax, and grain items
      if (unit === '分' && !suffix) {
        if (FEN_METAPHOR_RE.test(tok) && !FEN_METAPHOR_FOLLOW_RE.test(after)) continue;
        if (!FEN_FINANCIAL_CTX_RE.test(localCtx)) continue;
      }
      if (unit === '两' && !suffix) {
        if (/^(?:一两|三两|余两|两两|几两)$/.test(tok) && LIANG_NON_WEIGHT_AFTER_RE.test(after)) continue;
        if (/^(?:一两|几两|三两|余两|两两)$/.test(tok) && !LIANG_WEIGHT_CTX_RE.test(localCtx)) continue;
      }
      if (unit === '斤' && !suffix) {
        if (JIN_WEAPON_OR_BODY_CTX_RE.test(localCtx)) continue;
      }
      if (unit === '文' && !suffix) {
        // Calendar date like 腊月初九文公
        if (/初[一二三四五六七八九十]文/.test(line.slice(Math.max(0, item.start - 1), item.end))) continue;
      }
      if (unit === '石' && !suffix) {
        // Non-grain stone idiom like 一石一石抢掘
        if (/一石一石/.test(localCtx)) continue;
      }

      currency.push({
        file,
        line: lineNo,
        ch,
        item_snippet: tok,
        context: sliceCompactContext(line, item.start, item.end, 10, 14),
      });
    }

    // 4. Travel Distance & Speed Ledger Extraction
    const distMatches = [...line.matchAll(DISTANCE_RE)];
    if (distMatches.length > 0) {
      for (const m of distMatches) {
        const distTok = m[0];
        const start = m.index ?? 0;
        const end = start + distTok.length;
        // Avoid figurative 里 inside non-distance words (none expected after numeral, guard 里的)
        const winStart = Math.max(0, start - 34);
        const winEnd = Math.min(line.length, end + 34);
        const winText = line.slice(winStart, winEnd);
        const ttw = extractMeaningfulTTWTokens(winText);
        if (ttw.length === 0) continue;

        travel.push({
          file,
          line: lineNo,
          ch,
          distance_snippet: distTok,
          time_transport_weather: ttw,
          context: sliceCompactContext(line, start, end, 12, 16),
        });
      }
    }
  }

  return { currency, travel, hardHits };
}

export function extractAllMaterialLedgers(files: string[]): ExtractedMaterialLedger {
  const currency: CurrencyLedgerEntry[] = [];
  const travel: TravelLedgerEntry[] = [];
  const hardHits: OfflineHardHit[] = [];

  for (const f of files) {
    if (!existsSync(f)) continue;
    const res = scanSectionMaterial(f, readFileSync(f, 'utf8'));
    currency.push(...res.currency);
    travel.push(...res.travel);
    hardHits.push(...res.hardHits);
  }

  return {
    generated_at: new Date().toISOString(),
    files_scanned: files.length,
    summary: {
      currency_entries: currency.length,
      travel_entries: travel.length,
      offline_hard_hits: hardHits.length,
      offline_high: hardHits.filter((h) => h.severity === 'HIGH').length,
      offline_med: hardHits.filter((h) => h.severity === 'MED').length,
    },
    offline_hard_hits: hardHits,
    currency_ledger: currency,
    travel_ledger: travel,
  };
}

// Compact JSON serializer: keeps each ledger record on a single readable line (~15-35KB total)
function serializeCompactLedger(ledger: ExtractedMaterialLedger): string {
  const lines: string[] = [
    '{',
    `  "generated_at": ${JSON.stringify(ledger.generated_at)},`,
    `  "files_scanned": ${ledger.files_scanned},`,
    `  "summary": ${JSON.stringify(ledger.summary)},`,
    '  "offline_hard_hits": [',
    ...ledger.offline_hard_hits.map(
      (x, idx) => `    ${JSON.stringify(x)}${idx < ledger.offline_hard_hits.length - 1 ? ',' : ''}`
    ),
    '  ],',
    '  "currency_ledger": [',
    ...ledger.currency_ledger.map(
      (x, idx) => `    ${JSON.stringify(x)}${idx < ledger.currency_ledger.length - 1 ? ',' : ''}`
    ),
    '  ],',
    '  "travel_ledger": [',
    ...ledger.travel_ledger.map(
      (x, idx) => `    ${JSON.stringify(x)}${idx < ledger.travel_ledger.length - 1 ? ',' : ''}`
    ),
    '  ]',
    '}',
  ];
  return lines.join('\n') + '\n';
}

// ==========================
// Quote Verification (Zero Hallucinated Quotes)
// ==========================

export function loadDraftLinesMap(files: string[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const f of files) {
    if (!existsSync(f)) continue;
    map.set(f, readFileSync(f, 'utf8').split('\n'));
  }
  return map;
}

export function verifyFindingsAgainstDrafts(
  pass: AuditPassId,
  rawFindings: RawAuditFinding[],
  draftLinesMap: Map<string, string[]>
): { verified: VerifiedAuditFinding[]; dropped: number } {
  const verified: VerifiedAuditFinding[] = [];
  let dropped = 0;
  const seen = new Set<string>();

  for (const it of rawFindings || []) {
    if (!it || typeof it.quote !== 'string') {
      dropped++;
      continue;
    }
    const quote = it.quote.trim().replace(/^[「『"']+|[」』"']+$/g, '');
    if (quote.length < 2) {
      dropped++;
      continue;
    }

    let matchedFile = '';
    let matchedLine = -1;
    const hintedFile = String(it.file || '').trim();
    const hintLine = Number(it.line) || 1;

    // 1. Check hinted file near hinted line first
    const hintedLines = draftLinesMap.get(hintedFile);
    if (hintedLines) {
      for (const ln of [hintLine, hintLine - 1, hintLine + 1, hintLine - 2, hintLine + 2, hintLine - 3, hintLine + 3]) {
        if (ln >= 1 && ln <= hintedLines.length && hintedLines[ln - 1].includes(quote)) {
          matchedFile = hintedFile;
          matchedLine = ln;
          break;
        }
      }
      if (matchedLine === -1) {
        for (let i = 0; i < hintedLines.length; i++) {
          if (hintedLines[i].includes(quote)) {
            matchedFile = hintedFile;
            matchedLine = i + 1;
            break;
          }
        }
      }
    }

    // 2. Fallback: search across all drafts/ files in case LLM mis-cited file/line
    if (matchedLine === -1) {
      for (const [f, lines] of draftLinesMap.entries()) {
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].includes(quote)) {
            matchedFile = f;
            matchedLine = i + 1;
            break;
          }
        }
        if (matchedLine !== -1) break;
      }
    }

    if (matchedLine === -1) {
      dropped++;
      continue;
    }

    const dedupKey = `${pass}|${matchedFile}:${matchedLine}|${quote}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    verified.push({
      pass,
      pass_label: PASS_LABELS[pass],
      source: 'llm_verified',
      file: matchedFile,
      line: matchedLine,
      ch: deriveChapterId(matchedFile),
      severity: it.severity === 'HIGH' ? 'HIGH' : 'MED',
      item: String(it.item || '').trim(),
      quote,
      rationale: String(it.rationale || '').trim(),
      minimal_fix: String(it.minimal_fix || '').trim(),
    });
  }

  return { verified, dropped };
}

// ==========================
// Mode 1: Self-Test (8 Unit Tests)
// ==========================

function runSelfTest(): void {
  const results: { name: string; pass: boolean; detail: string }[] = [];

  // Test 1: Legal denomination violation `两文零钞`
  {
    const sample =
      '他在柜台花两文零钞买了两张热葱油烧饼，挑了靠墙角一条空凳坐下，要碗最贱粗茶。';
    const res = scanSectionMaterial('drafts/vol1/ch03-s02.md', sample);
    const caught = res.hardHits.some(
      (h) => h.rule === 'ZHIYUAN_MIN_DENOMINATION' && h.quote.includes('两文零钞') && h.severity === 'HIGH'
    );
    results.push({
      name: '1. [非法面额拦截] 捕获「两文零钞」低于五文厘钞下限',
      pass: caught,
      detail: `hardHits=${res.hardHits.map((h) => `${h.rule}:${h.quote}`).join('; ') || 'NONE'}`,
    });
  }

  // Test 2: Legal denomination violation variants (`一文宝钞`, `三文小钞`, `四文纸钞`) while ignoring `二十四文宝钞`
  {
    const sample =
      '掌柜找回一文宝钞，又补三文小钞与四文纸钞，前桌客人却付了二十四文宝钞。';
    const res = scanSectionMaterial('drafts/vol1/ch04-s01.md', sample);
    const hits = res.hardHits.filter((h) => h.rule === 'ZHIYUAN_MIN_DENOMINATION');
    const pass =
      hits.length === 3 &&
      !hits.some((h) => h.quote.includes('二十四文宝钞'));
    results.push({
      name: '2. [非法面额边界] 拦 1/3/4 文纸钞且不误杀「二十四文宝钞」',
      pass,
      detail: `hits=${hits.length} (${hits.map((h) => h.quote).join(' | ')})`,
    });
  }

  // Test 3: Valid `五文小钞` passes hard check AND is extracted by currency ledger
  {
    const sample =
      '他从怀里摸出一张五文小钞压在碗底，转身跨出门槛。';
    const res = scanSectionMaterial('drafts/vol1/ch05-s01.md', sample);
    const pass =
      res.hardHits.length === 0 &&
      res.currency.some((c) => c.item_snippet === '五文小钞' && c.ch === 'vol1/ch05');
    results.push({
      name: '3. [合法面额放行] 「五文小钞」零硬伤且准确录入货币账本',
      pass,
      detail: `hardHits=${res.hardHits.length}, currency=${res.currency.map((c) => c.item_snippet).join(',')}`,
    });
  }

  // Test 4: Currency & Price extraction (compound amounts + silver + grain + noise suppression)
  {
    const sample = [
      '城西粮铺每斗糙米标价一贯五百文，较往年涨了五倍。',
      '掌柜眼里带着三分玩味，走了三两步，递过两万两盐银与三十石陈米账单。',
    ].join('\n');
    const res = scanSectionMaterial('drafts/vol4/ch38-s02.md', sample);
    const items = res.currency.map((c) => c.item_snippet);
    const pass =
      items.includes('一贯五百文') &&
      items.includes('两万两盐银') &&
      items.includes('三十石陈米') &&
      !items.includes('三分') &&
      !items.includes('三两');
    results.push({
      name: '4. [货币物价抽取] 精确提取复数钞额/盐银/粮石并过滤「三分/三两步」噪声',
      pass,
      detail: `items=[${items.join(', ')}]`,
    });
  }

  // Test 5: Travel-speed extraction (distance + time/transport/weather co-occurrence)
  {
    const sample = [
      '两人顶风策马东行二十余里，入夜大雪封路，半个时辰才赶到驿铺。',
      '平底渔船逆水摇橹三十余里，直到五更才抵岸。',
      '院外十里外有座荒山，山巅青松如盖。',
    ].join('\n');
    const res = scanSectionMaterial('drafts/vol3/ch25-s02.md', sample);
    const pass =
      res.travel.length === 2 &&
      res.travel[0].distance_snippet === '二十余里' &&
      res.travel[0].time_transport_weather.includes('夜') &&
      res.travel[0].time_transport_weather.includes('大雪') &&
      res.travel[0].time_transport_weather.includes('时辰') &&
      res.travel[1].distance_snippet === '三十余里' &&
      res.travel[1].time_transport_weather.includes('逆水') &&
      res.travel[1].time_transport_weather.includes('摇橹');
    results.push({
      name: '5. [行军里程抽取] 精准捕获距离+时辰/交通/天候共现，忽略纯静景「十里外」',
      pass,
      detail: `travel=${res.travel.map((t) => `${t.distance_snippet}[${t.time_transport_weather.join('/')}]`).join('; ')}`,
    });
  }

  // Test 6: Unit mixup deterministic hard check (`五十贯银子` / `十两宝钞`)
  {
    const sample = '那牙人张口便要五十贯银子，又逼他立契补交十两宝钞。';
    const res = scanSectionMaterial('drafts/vol2/ch15-s01.md', sample);
    const mixups = res.hardHits.filter((h) => h.rule === 'UNIT_MIXUP');
    const pass = mixups.length === 2;
    results.push({
      name: '6. [纸钞白银量词硬查] 拦截「五十贯银子」与「十两宝钞」',
      pass,
      detail: `mixups=${mixups.map((m) => m.quote).join(' | ')}`,
    });
  }

  // Test 7: Clean pass (authentic Yuan currency, idioms, and martial prose produce zero hard hits)
  {
    const sample = [
      '他掏出一张十文小钞拍在柜沿，又取五十文宝钞递给渡夫。',
      '老卒厉声喝道：敢取灾民一文钱者，立斩不赦！',
      '青衫人斜步一错，三两招间已迫得番僧连退五步，眼里透出几分凛然。',
    ].join('\n');
    const res = scanSectionMaterial('drafts/vol1/ch07-s03.md', sample);
    const pass = res.hardHits.length === 0 && res.currency.length === 3 && res.travel.length === 0;
    results.push({
      name: '7. [净文本无误报] 合法十文/五十文宝钞与「一文钱」惯用语零硬伤',
      pass,
      detail: `hardHits=${res.hardHits.length}, currency=${res.currency.length}, travel=${res.travel.length}`,
    });
  }

  // Test 8: Quote verifier keeps real quotes and drops hallucinated quotes
  {
    const draftMap = new Map<string, string[]>([
      ['drafts/vol1/ch03-s02.md', ['# 标题', '', '他在柜台花两文零钞买了两张热葱油烧饼。']],
    ]);
    const raw: RawAuditFinding[] = [
      {
        file: 'drafts/vol1/ch03-s02.md',
        line: 3,
        severity: 'HIGH',
        item: '两文零钞',
        quote: '花两文零钞买了两张热葱油烧饼',
        rationale: '低于五文厘钞下限',
        minimal_fix: '改为五文小钞',
      },
      {
        file: 'drafts/vol1/ch03-s02.md',
        line: 3,
        severity: 'HIGH',
        item: '幻觉引文',
        quote: '他在茶楼花三百两黄金买了一匹汗血宝马',
        rationale: '编造内容',
        minimal_fix: '无',
      },
    ];
    const { verified, dropped } = verifyFindingsAgainstDrafts('denomination_and_baochao_law', raw, draftMap);
    const pass = verified.length === 1 && dropped === 1 && verified[0].line === 3;
    results.push({
      name: '8. [反幻觉引文核验] 保留原文实存引文并剔除 LLM 杜撰引文',
      pass,
      detail: `verified=${verified.length}, dropped=${dropped}`,
    });
  }

  let passed = 0;
  for (const r of results) {
    console.log(`  [${r.pass ? 'PASS' : 'FAIL'}] ${r.name} -> ${r.detail}`);
    if (r.pass) passed++;
  }
  console.log(`\nYUAN MATERIAL LEDGER SELF-TEST SUMMARY: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

// ==========================
// Mode 3: 3-Pass Parallel DeepSeek LLM Auditor
// ==========================

interface AuditPassSpec {
  id: AuditPassId;
  systemPrompt: string;
  userPrompt: string;
}

function buildPassSpecs(
  ledger: ExtractedMaterialLedger,
  wikiInstitutions: string,
  wikiDailyLife: string
): AuditPassSpec[] {
  const jsonOutputContract = `【严格输出合法 JSON（禁止 Markdown 代码块外多余文字）】：
{
  "summary": "一句话概括本专项审计结论（60字以内）",
  "findings": [
    {
      "file": "drafts/vol1/ch03-s02.md",
      "line": 5,
      "severity": "HIGH" | "MED",
      "item": "被核查的具体钞额/物价/里程条目（15字以内）",
      "quote": "必须从给定账本 context 中逐字照抄的原文短句（8~30字，严禁改写或杜撰任何一字！）",
      "rationale": "简明硬核的历史法制/换算算术/物理速度推演依据（80字以内）",
      "minimal_fix": "不改动剧情走向的最小字面改法（50字以内）"
    }
  ]
}`;

  const compactCurrencyText = ledger.currency_ledger
    .map((e) => `${e.file}:L${e.line} [${e.item_snippet}] ${e.context}`)
    .join('\n');

  const compactTravelText = ledger.travel_ledger
    .map((e) => `${e.file}:L${e.line} [${e.distance_snippet}|${e.time_transport_weather.join(',')}] ${e.context}`)
    .join('\n');

  const referenceBlock = `### 权威参考设定一：wiki/world/yuan-institutions.md\n${wikiInstitutions}\n\n### 权威参考设定二：wiki/world/yuan-officials-and-daily-life.md\n${wikiDailyLife}`;

  return [
    {
      id: 'denomination_and_baochao_law',
      systemPrompt: `你是元代大德朝（1303—1307）经济史与货币法制终审考据官。
任务：只审查【Pass 1：法定钞法与面额硬伤】，宁缺毋滥，没有真硬伤则返回空数组。

硬判准：
1. 《至元通行宝钞》十一等法定面额（1287 年定型）：**二贯、一贯、五百文、三百文、二百文、一百文、五十文、三十文、二十文、十文、五文**。
   - 凡出现「一文/两文/二文/三文/四文」纸钞/零钞/小钞/宝钞，属绝对 ` + '`HIGH`' + ` 硬伤（最小面额为五文厘钞）；
   - 凡描写「一张四十文宝钞」「一张五贯至元钞」「一张十贯大钞」等不存在的单张非法面额（注意：多张凑齐总价如「掏出四十文宝钞」或「百贯宝钞」泛指总额不判错！唯有明确指**单张票面**为非法面额才判错）。
2. 铜钱禁令与昏钞规矩：大德朝民间（尤江南）严禁流通铜钱，破烂水浸纸钞为「昏钞」须赴平准库贴三分工墨费倒换；若正文出现日常买饼/打酒直接花铜钱或违背昏钞规矩者，标出核查。
3. 纸钞与白银量词红线：纸钞论「文、贯、锭」（1 贯 = 1000 文，50 贯 = 1 锭），白银论「钱、两、锭」；严禁「贯银子」「文银子」「两宝钞」等混用。
4. 惯用虚指白名单：诸如「一文不值」「从不收一文钱」「少一文拿你是问」「一文不少」「一文没花」皆属汉语惯用语，绝不可误报！

引文铁律：\`quote\` 字段必须直接从下方账本行的 context 中逐字截取，严禁篡改、省略中间字或脑补任何未出现文字！

${jsonOutputContract}`,
      userPrompt: `${referenceBlock}\n\n### 全书抽取货币/银两/粮石账本（共 ${ledger.currency_ledger.length} 条）\n${compactCurrencyText}`,
    },
    {
      id: 'purchasing_power_consistency',
      systemPrompt: `你是元代大德朝物价与购买力跨卷精算终审官。
任务：只审查【Pass 2：至元钞与中统钞 1:5 购买力跨卷锚定一致性】，宁缺毋滥，抓出真正破坏全书经济秩序的硬伤，不要吹毛求疵。

锚定基准（《wiki/world/yuan-officials-and-daily-life.md》）：
- 法定折算：**至元钞 1 贯 ＝ 中统钞 5 贯**（1 贯 ＝ 1,000 文；50 贯 ＝ 1 锭）；
- 大德七年（1303）正常年景日常物价：
  - 野茶寮粗茶：5–10 文至元钞；
  - 盐水蚕豆配温酒：20–30 文至元钞；
  - 客栈通铺一夜加糙米饭：30–50 文至元钞；
  - 赔木桌：100–200 文至元钞；
  - 平年米价：每石约 1–2 贯至元钞（1 石 = 10 斗，即每斗 100–200 文）；
  - 大德九至十年（1305–1306）江南海溢大饥荒 + 豪商囤积：米价飙升至数贯乃至十余贯一石（如每斗一贯五百文即每石十五贯，合乎灾荒暴涨逻辑！）；
  - 军卒斩首或缉拿寻常要犯赏格：20–30 贯至元钞（高官/大案重赏数百贯至千贯合情合理）。
- 元代盐引：每引 400 斤；商税法定三十取一（扑买包办豪强盘剥可至十抽二三）。

核查重点：
1. 跨卷（vol1–vol5）同类日常物价（烧饼、粗茶、酒肉、炭薪、麻绳、棺木、船资、封口费、贿金、赏格）是否出现**无灾荒/无钞制（至元 vs 中统）交代的十倍级通胀或通缩倒挂**；
2. 银两与至元宝钞折算比例（元大德年间白银 1 两约折至元钞 2 贯左右，大案巨款以万两/千贯计）是否存在数量级荒谬失衡（如寻常小兵赏格五十两白银 vs 二十贯至元钞的明显跨卷冲突需甄别是否特定高危战功悬赏，唯有真正失衡者标 \`HIGH\`/\`MED\`）；
3. 粮石（石/斗/斤）与人口消耗/船载量是否存在明显算术矛盾（如小破渔船载五百石米等）。

引文铁律：\`quote\` 字段必须直接从下方账本行的 context 中逐字截取，严禁篡改或杜撰！

${jsonOutputContract}`,
      userPrompt: `${referenceBlock}\n\n### 全书抽取货币/物价/粮石账本（共 ${ledger.currency_ledger.length} 条）\n${compactCurrencyText}`,
    },
    {
      id: 'travel_speed_physics',
      systemPrompt: `你是中国古代交通史与军事后勤行军物理终审官。
任务：只审查【Pass 3：跨州县水陆行军「距离÷时辰」物理速度核验】，宁缺毋滥，只抓真正的物理速度超限或同路线距离自相矛盾。

大德朝水陆交通真实物理速度基线（1 古代时辰 = 2 小时，1 元里 ≈ 0.5–0.55 公里）：
- **步卒 / 步行**：平路寻常日行 40–60 里（约 6–8 里/时辰），强行军极速日行 80–100 里；泥泞/大雪/山道折半（3–5 里/时辰，日行 25–45 里）。
- **单骑 / 健马（不换马）**：平路寻常日行 80–120 里，急驰极速日行 150–200 里（短途奔袭 1 时辰 25–40 里）；夜路/风雪山道骤降至 10–15 里/时辰。
- **站赤驿马 / 海青牌昼夜换马**：急报日行 300–400 里，极端八百里加急（短段实测 400–600 里/昼夜）；急递铺步递日行约 300–400 里。
- **驴车 / 骡车 / 押粮大车**：平路日行 40–60 里（约 6–8 里/时辰）；泥泞/暴雪/坡道日行仅 20–35 里。
- **平底木船 / 摇橹**：静水/太湖顺风摇橹约 10–15 里/时辰（一夜 4–5 时辰可摇 30–60 里）；**逆水摇橹**骤降至 4–8 里/时辰；江河顺水快船日行 120–200 里。

核查重点：
1. 明显违背物理极限的「距离 ÷ 时辰 / 日夜」（如步卒一夜赶 150 里、逆水摇橹半个时辰走 50 里、暴雪大车日行百余里、不换马长途日行 400 里）；
2. 同一对地标之间在不同回次给出的里程数字明显自相矛盾（如 A 到 B 前写二十里、后写两百里）；
3. 严禁误杀合理估算或比喻修辞（如「地底百里石脉」「百里狂涛」「声传十余里」「千里黄泛」等非行军位移句一概忽略！）。

引文铁律：\`quote\` 字段必须直接从下方账本行的 context 中逐字截取，严禁篡改或杜撰！

${jsonOutputContract}`,
      userPrompt: `### 全书抽取水陆里程与时间/交通/天候共现账本（共 ${ledger.travel_ledger.length} 条）\n${compactTravelText}`,
    },
  ];
}

async function runSingleLLMPass(
  spec: AuditPassSpec,
  draftLinesMap: Map<string, string[]>
): Promise<PassCacheResult> {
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
            { role: 'system', content: spec.systemPrompt },
            { role: 'user', content: spec.userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{"summary":"","findings":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { summary: '', findings: [] };
      }

      const rawList: RawAuditFinding[] = Array.isArray(parsed.findings) ? parsed.findings : [];
      const { verified, dropped } = verifyFindingsAgainstDrafts(spec.id, rawList, draftLinesMap);

      return {
        pass: spec.id,
        pass_label: PASS_LABELS[spec.id],
        summary: String(parsed.summary || '').trim(),
        raw_count: rawList.length,
        dropped_hallucinated: dropped,
        findings: verified,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        cache_hit_tokens: data?.usage?.prompt_cache_hit_tokens || 0,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed LLM pass ${spec.id}: ${String(lastErr)}`);
}

function mergeOfflineAndLLMFindings(
  offlineHits: OfflineHardHit[],
  passResults: PassCacheResult[]
): VerifiedAuditFinding[] {
  const merged: VerifiedAuditFinding[] = [];
  const seen = new Set<string>();

  // 1. Offline deterministic hard hits first (always mapped to Pass 1)
  for (const h of offlineHits) {
    const key = `${h.file}:${h.line}`;
    seen.add(`${key}|${h.quote}`);
    merged.push({
      pass: 'denomination_and_baochao_law',
      pass_label: PASS_LABELS.denomination_and_baochao_law,
      source: 'offline_hard',
      file: h.file,
      line: h.line,
      ch: h.ch,
      severity: h.severity,
      item: h.rule === 'ZHIYUAN_MIN_DENOMINATION' ? '低于五文非法纸钞' : '纸钞/白银量词混用',
      quote: h.quote,
      rationale: h.reason,
      minimal_fix: h.minimal_fix,
    });
  }

  // 2. Append verified LLM findings across all 3 passes (deduplicating same file+line overlapping quotes in Pass 1)
  for (const pr of passResults) {
    for (const f of pr.findings) {
      const duplicateOffline =
        f.pass === 'denomination_and_baochao_law' &&
        merged.some(
          (m) =>
            m.pass === f.pass &&
            m.file === f.file &&
            m.line === f.line &&
            (m.quote.includes(f.quote) || f.quote.includes(m.quote))
        );
      if (duplicateOffline) continue;
      const key = `${f.pass}|${f.file}:${f.line}|${f.quote}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(f);
    }
  }

  // Sort by pass order, severity (HIGH first), then file & line
  const passRank: Record<AuditPassId, number> = {
    denomination_and_baochao_law: 1,
    purchasing_power_consistency: 2,
    travel_speed_physics: 3,
  };
  merged.sort((a, b) => {
    if (passRank[a.pass] !== passRank[b.pass]) return passRank[a.pass] - passRank[b.pass];
    if (a.severity !== b.severity) return a.severity === 'HIGH' ? -1 : 1;
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    return a.line - b.line;
  });

  return merged;
}

function writeLLMReports(ledger: ExtractedMaterialLedger, passResults: PassCacheResult[]): void {
  mkdirSync('reports', { recursive: true });
  const allFindings = mergeOfflineAndLLMFindings(ledger.offline_hard_hits, passResults);
  const highCount = allFindings.filter((f) => f.severity === 'HIGH').length;
  const medCount = allFindings.filter((f) => f.severity === 'MED').length;
  const totalDropped = passResults.reduce((s, p) => s + p.dropped_hallucinated, 0);

  const byPass: Record<AuditPassId, { label: string; HIGH: number; MED: number; total: number; dropped: number; summary: string }> = {
    denomination_and_baochao_law: { label: PASS_LABELS.denomination_and_baochao_law, HIGH: 0, MED: 0, total: 0, dropped: 0, summary: '' },
    purchasing_power_consistency: { label: PASS_LABELS.purchasing_power_consistency, HIGH: 0, MED: 0, total: 0, dropped: 0, summary: '' },
    travel_speed_physics: { label: PASS_LABELS.travel_speed_physics, HIGH: 0, MED: 0, total: 0, dropped: 0, summary: '' },
  };
  for (const pr of passResults) {
    byPass[pr.pass].dropped = pr.dropped_hallucinated;
    byPass[pr.pass].summary = pr.summary;
  }
  for (const f of allFindings) {
    byPass[f.pass][f.severity]++;
    byPass[f.pass].total++;
  }

  const byVol: Record<string, { HIGH: number; MED: number; total: number }> = {};
  for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    const vf = allFindings.filter((f) => f.ch.startsWith(`${vol}/`));
    byVol[vol] = {
      HIGH: vf.filter((f) => f.severity === 'HIGH').length,
      MED: vf.filter((f) => f.severity === 'MED').length,
      total: vf.length,
    };
  }

  const reportObj = {
    generated_at: new Date().toISOString(),
    files_scanned: ledger.files_scanned,
    extracted_counts: {
      currency_entries: ledger.summary.currency_entries,
      travel_entries: ledger.summary.travel_entries,
      offline_hard_hits: ledger.summary.offline_hard_hits,
    },
    totals: {
      verified_findings: allFindings.length,
      HIGH: highCount,
      MED: medCount,
      dropped_hallucinated_quotes: totalDropped,
    },
    by_pass: byPass,
    by_volume: byVol,
    token_usage: passResults.map((p) => ({
      pass: p.pass,
      prompt_tokens: p.prompt_tokens,
      completion_tokens: p.completion_tokens,
      cache_hit_tokens: p.cache_hit_tokens,
    })),
    findings: allFindings,
  };

  writeFileSync(OUT_JSON, JSON.stringify(reportObj, null, 2) + '\n');

  const md: string[] = [
    '# 《河岳正气歌》元代名物钞法、物价购买力与行军里程物理审计报告',
    '',
    `> 扫描节数：**${ledger.files_scanned} 节**｜抽取账本：货币物价 **${ledger.summary.currency_entries} 条** / 行军里程 **${ledger.summary.travel_entries} 条**｜离线硬命中：**${ledger.summary.offline_hard_hits} 处**｜核验实存问题：**${allFindings.length} 处**（\`HIGH=${highCount}\` / \`MED=${medCount}\`）｜丢弃幻觉引文：**${totalDropped} 条**`,
    '',
    '## 一、三路专项审计总览',
    '',
    '| 专项 | HIGH | MED | 合计 | 剔除幻觉引文 | 结论总评 |',
    '|---|---:|---:|---:|---:|---|',
  ];

  for (const pid of [
    'denomination_and_baochao_law',
    'purchasing_power_consistency',
    'travel_speed_physics',
  ] as AuditPassId[]) {
    const st = byPass[pid];
    md.push(`| ${st.label} | ${st.HIGH} | ${st.MED} | ${st.total} | ${st.dropped} | ${st.summary || '—'} |`);
  }

  md.push('', '## 二、分册问题分布', '', '| 分册 | HIGH | MED | 合计 |', '|---|---:|---:|---:|');
  for (const [vol, st] of Object.entries(byVol)) {
    md.push(`| **${vol.toUpperCase()}** | ${st.HIGH} | ${st.MED} | ${st.total} |`);
  }

  md.push('', '## 三、逐专项核验清单（全部引文均已逐字核验实存于正文）', '');

  const escapeCell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

  for (const pid of [
    'denomination_and_baochao_law',
    'purchasing_power_consistency',
    'travel_speed_physics',
  ] as AuditPassId[]) {
    const list = allFindings.filter((f) => f.pass === pid);
    md.push(`### ${PASS_LABELS[pid]}（共 ${list.length} 处）`, '');
    if (list.length === 0) {
      md.push('> 本专项未检出经原文核验的硬伤。', '');
      continue;
    }
    md.push(
      '| 级别 | 位置 | 来源 | 原文核验引文 | 史实/物理依据 | 最小修法 |',
      '|---|---|---|---|---|---|'
    );
    for (const f of list) {
      const srcTag = f.source === 'offline_hard' ? '离线硬查' : 'LLM核验';
      md.push(
        `| **${f.severity}** | \`${f.file}:L${f.line}\` | ${srcTag} | 「${escapeCell(f.quote)}」 | ${escapeCell(f.rationale)} | ${escapeCell(f.minimal_fix)} |`
      );
    }
    md.push('');
  }

  writeFileSync(OUT_MD, md.join('\n'));
  console.log(
    `\nYUAN_MATERIAL_LEDGER_LLM_DONE findings=${allFindings.length} HIGH=${highCount} MED=${medCount} dropped_hallucinated=${totalDropped}`
  );
  console.log(`Wrote ${OUT_JSON} & ${OUT_MD}`);
}

// ==========================
// CLI Entry
// ==========================

async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const isLLM = args.includes('--llm');
  const fresh = args.includes('--fresh');
  const positionalFiles = args.filter((a) => !a.startsWith('--'));
  const files = positionalFiles.length > 0 ? positionalFiles : listAllSectionFiles();

  // Always run deterministic extraction & offline hard checks
  const ledger = extractAllMaterialLedgers(files);
  mkdirSync('reports', { recursive: true });
  const serialized = serializeCompactLedger(ledger);
  writeFileSync(EXTRACT_PATH, serialized, 'utf8');
  const byteSize = Buffer.byteLength(serialized, 'utf8');

  if (!isLLM) {
    for (const h of ledger.offline_hard_hits) {
      console.log(
        `[${h.severity}][${h.rule}] ${h.file}:L${h.line} (${h.ch}) — 「${h.quote}」 | ${h.reason} => ${h.minimal_fix}`
      );
    }
    console.log(
      `\nYUAN_MATERIAL_LEDGER_OFFLINE files=${ledger.files_scanned} currency=${ledger.summary.currency_entries} travel=${ledger.summary.travel_entries} hard_hits=${ledger.summary.offline_hard_hits} (HIGH=${ledger.summary.offline_high}, MED=${ledger.summary.offline_med}) extract_bytes=${byteSize} (${(byteSize / 1024).toFixed(1)}KB)`
    );
    console.log(`Wrote ${EXTRACT_PATH}`);
    return;
  }

  // LLM mode (--llm [--fresh])
  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY for --llm mode');
    process.exit(1);
  }
  if (!existsSync(WIKI_INSTITUTIONS_PATH) || !existsSync(WIKI_DAILY_LIFE_PATH)) {
    console.error(`Missing reference wiki files: ${WIKI_INSTITUTIONS_PATH} or ${WIKI_DAILY_LIFE_PATH}`);
    process.exit(1);
  }

  if (fresh && existsSync(LLM_CACHE_PATH)) {
    unlinkSync(LLM_CACHE_PATH);
  }

  const cachedMap = new Map<AuditPassId, PassCacheResult>();
  if (!fresh && existsSync(LLM_CACHE_PATH)) {
    try {
      const cachedList = JSON.parse(readFileSync(LLM_CACHE_PATH, 'utf8')) as PassCacheResult[];
      if (Array.isArray(cachedList)) {
        for (const item of cachedList) {
          if (item && item.pass) cachedMap.set(item.pass, item);
        }
      }
    } catch {
      // ignore corrupted cache
    }
  }

  const wikiInstitutions = readFileSync(WIKI_INSTITUTIONS_PATH, 'utf8');
  const wikiDailyLife = readFileSync(WIKI_DAILY_LIFE_PATH, 'utf8');
  const draftLinesMap = loadDraftLinesMap(files);
  const specs = buildPassSpecs(ledger, wikiInstitutions, wikiDailyLife);

  console.log(
    `Starting Yuan Material Ledger Audit (--llm): currency=${ledger.summary.currency_entries}, travel=${ledger.summary.travel_entries}, cached_passes=${cachedMap.size}/3, model=${MODEL}, reasoning_effort=${REASONING_EFFORT}`
  );

  const passResults = await Promise.all(
    specs.map(async (spec) => {
      const existing = cachedMap.get(spec.id);
      if (existing) {
        console.log(`  [CACHE] ${spec.id}: verified=${existing.findings.length}, dropped=${existing.dropped_hallucinated}`);
        return existing;
      }
      console.log(`  [RUN]   ${spec.id} ...`);
      const res = await runSingleLLMPass(spec, draftLinesMap);
      console.log(
        `  [DONE]  ${spec.id}: raw=${res.raw_count}, verified=${res.findings.length}, dropped=${res.dropped_hallucinated}, tokens=${res.prompt_tokens}/${res.completion_tokens}`
      );
      return res;
    })
  );

  writeFileSync(LLM_CACHE_PATH, JSON.stringify(passResults, null, 2) + '\n');
  writeLLMReports(ledger, passResults);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
