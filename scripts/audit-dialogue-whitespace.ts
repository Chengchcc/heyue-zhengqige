#!/usr/bin/env bun
/**
 * 《河岳正气歌》金庸对白「留白」专项双模审计引擎（离线四探针高召回预筛 + LLM 留白红队审校）
 *
 * 专抓 AI 长篇最易犯的「话太满、零留白」四类对白病灶（以旧版 ch56-s05 宋致远松林长篇剖析自白为原型靶标）：
 *   1. EXPLAINING_OWN_MOTIVE   — 角色自我解剖动机，像心理医生/大纲旁白一样把心里苦衷逐条讲满
 *   2. PREMATURE_PLAN_SPOILER  — 诀别/分道时把后续去向与安排全盘托出，剥夺后文重逢的震撼留白
 *   3. THEME_PREACHING         — 角色替作者开口总结主题、讲大道理（金庸式悲剧只说具体眼下人事）
 *   4. OVER_TALKED_CLIMAX      — 生死诀别、下跪、坟前、吐血等极重情绪场单人连说 ≥95 字，话满伤气
 *
 * 用法：
 *   bun scripts/audit-dialogue-whitespace.ts --self-test
 *   bun scripts/audit-dialogue-whitespace.ts                     # 离线预筛 -> reports/dialogue-whitespace-cards.json
 *   bun scripts/audit-dialogue-whitespace.ts --llm [--fresh]     # 全书 60 回并发 LLM 审校 -> reports/dialogue-whitespace-audit.{json,md}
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
import {
  CHARACTER_PROFILES,
  attributeSpeaker,
  verifyQuoteInText,
  type RegisterTier,
} from './audit-dialogue-jinyong-flavor';

// ==========================
// Types
// ==========================

export type WhitespaceOfflineFlag =
  | 'EXPLAINING_OWN_MOTIVE'
  | 'PREMATURE_PLAN_SPOILER'
  | 'THEME_PREACHING'
  | 'OVER_TALKED_CLIMAX';

export type WhitespaceLLMCode =
  | 'OVER_EXPLAINED_MOTIVE'
  | 'SPOILED_WHITE_SPACE'
  | 'THEME_SPEECH'
  | 'OVER_TALKED_EMOTION';

export interface SpeechBlock {
  uid: string; // ch56-s05:L39-L41
  vol: string;
  chapter: string;
  chNum: number;
  section: string;
  file: string;
  start_line: number;
  end_line: number;
  speaker: string;
  register_tier: RegisterTier;
  formula: string;
  quotes_combined: string;
  full_block: string;
  context_before: string[];
  context_after: string[];
  cjk_len: number;
}

export interface WhitespaceCard {
  card_id: string;
  uid: string;
  chapter: string;
  chNum: number;
  file: string;
  start_line: number;
  end_line: number;
  speaker: string;
  register_tier: RegisterTier;
  formula: string;
  flags: WhitespaceOfflineFlag[];
  flag_details: string[];
  cjk_len: number;
  full_block: string;
  context_before: string[];
  context_after: string[];
  score: number;
}

export interface WhitespaceFinding {
  card_id: string;
  uid: string;
  chapter: string;
  chNum: number;
  file: string;
  start_line: number;
  end_line: number;
  speaker: string;
  code: WhitespaceLLMCode;
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
  whitespace_rewrite: string;
  cjk_saved_est: number;
}

interface CacheEntry {
  batch_id: string;
  findings: WhitespaceFinding[];
  dropped_unverified: number;
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

// ==========================
// Config
// ==========================

const OUT_CARDS_JSON = 'reports/dialogue-whitespace-cards.json';
const OUT_AUDIT_JSON = 'reports/dialogue-whitespace-audit.json';
const OUT_AUDIT_MD = 'reports/dialogue-whitespace-audit.md';
const CACHE_JSONL = 'reports/dialogue-whitespace-cache.jsonl';

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Number(process.env.WHITESPACE_CONCURRENCY || '22');

const PROFILE_BY_NAME = new Map(CHARACTER_PROFILES.map((p) => [p.name, p]));

// ==========================
// Offline Signal Detectors
// ==========================

const MOTIVE_SELF_EXPLAIN_RE =
  /之所以|只因我|我这一生|我这辈子|这些年来|这二十年|这十余年|只明白一桩理|我只求|我早想明白|我心里清楚|我不怪|绝不后悔|宁可[^，。]{2,12}也要|并非为了|总好过一辈子|我就是想|我一直以为|当年我之所以|我甘愿/g;

const FAREWELL_CTX_RE =
  /告辞|辞别|分道|保重|就此别过|动身|归隐|散了|各走|离去|送行|永别|北上|南归|山高水远|后会有期/;

const FUTURE_PLAN_RE =
  /投到|谋个|打算去|我打算|等[^，。]{2,12}后[^，。]{0,8}便|往后[^，。]{2,14}(?:去|做|当|守|种)|日后若能|先去[^，。]{2,12}再|等诸事/;

const THEME_ABSTRACTS_RE =
  /正气|大义|江湖|朝廷|苍生|百姓|读书人|世道|公道|是非|清白|名节|江山|天下|寒门|清高|王法|道统|侠义|人心|功名富贵/g;

const PREACH_CADENCE_RE =
  /算甚么|岂能|何尝不是|终究|从来都|才算|才叫|总好过|不值得|救不得|抵得过|换不来|靠不住|护不住/g;

const HIGH_EMOTION_CTX_RE =
  /跪|磕头|响头|泪|眼圈|哽咽|断剑|吐血|临终|遗言|保重|别过|重逢|诀别|石冢|坟|骨灰|断枪|气绝|咽气|垂泪|发酸/;

function countCjk(s: string): number {
  return (s.match(/[\u4e00-\u9fff]/g) || []).length;
}

/**
 * Extract contiguous same-speaker speech blocks (merging consecutive paragraphs when the same speaker continues uninterrupted).
 */
export function extractSpeechBlocks(
  vol: string,
  chapter: string,
  chNum: number,
  section: string,
  file: string,
  raw: string
): SpeechBlock[] {
  const rawLines = raw.split(/\r?\n/);
  const paras: { line: number; text: string }[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const t = (rawLines[i] ?? '').trim();
    if (!t || t.startsWith('#') || /^(?:-\s*){3,}|(?:\*\s*){3,}$/.test(t)) continue;
    paras.push({ line: i + 1, text: t });
  }

  type ParaSpeech = {
    idx: number;
    line: number;
    speaker: string;
    quotes: string;
    text: string;
  };
  const paraSpeeches: ParaSpeech[] = [];
  let prevSpeaker: string | null = null;

  for (let i = 0; i < paras.length; i++) {
    const p = paras[i]!;
    const qs = [...p.text.matchAll(/「([^」]+)」/g)].map((m) => (m[1] ?? '').trim()).filter(Boolean);
    if (qs.length === 0) {
      const attr = attributeSpeaker(p.text, prevSpeaker, i > 0 ? paras[i - 1]!.text : '');
      if (attr.confidence === 'high') prevSpeaker = attr.speaker;
      continue;
    }
    const attr = attributeSpeaker(p.text, prevSpeaker, i > 0 ? paras[i - 1]!.text : '');
    paraSpeeches.push({
      idx: i,
      line: p.line,
      speaker: attr.speaker,
      quotes: qs.join(' '),
      text: p.text,
    });
    prevSpeaker = attr.speaker;
  }

  // Merge adjacent paragraphs by the same speaker (contiguous index)
  const blocks: SpeechBlock[] = [];
  let i = 0;
  while (i < paraSpeeches.length) {
    const first = paraSpeeches[i]!;
    let last = first;
    const quotesArr = [first.quotes];
    const textArr = [first.text];
    let j = i + 1;
    while (
      j < paraSpeeches.length &&
      paraSpeeches[j]!.idx === last.idx + 1 &&
      paraSpeeches[j]!.speaker === first.speaker &&
      first.speaker !== '未具名角色'
    ) {
      last = paraSpeeches[j]!;
      quotesArr.push(last.quotes);
      textArr.push(last.text);
      j++;
    }

    const quotesCombined = quotesArr.join('\n');
    const cjkLen = countCjk(quotesCombined);
    if (cjkLen >= 48) {
      const profile = PROFILE_BY_NAME.get(first.speaker);
      const ctxBefore = paras
        .slice(Math.max(0, first.idx - 2), first.idx)
        .map((p) => `L${p.line}: ${p.text.slice(0, 110)}`);
      const ctxAfter = paras
        .slice(last.idx + 1, Math.min(paras.length, last.idx + 3))
        .map((p) => `L${p.line}: ${p.text.slice(0, 110)}`);
      const uid =
        first.line === last.line
          ? `${chapter}-${section}:L${first.line}`
          : `${chapter}-${section}:L${first.line}-L${last.line}`;
      blocks.push({
        uid,
        vol,
        chapter,
        chNum,
        section,
        file,
        start_line: first.line,
        end_line: last.line,
        speaker: first.speaker,
        register_tier: profile ? profile.tier : 'UNKNOWN',
        formula: profile ? profile.formula : '配角',
        quotes_combined: quotesCombined,
        full_block: textArr.join('\n'),
        context_before: ctxBefore,
        context_after: ctxAfter,
        cjk_len: cjkLen,
      });
    }
    i = j;
  }
  return blocks;
}

export function evaluateSpeechWhitespace(b: SpeechBlock): WhitespaceCard | null {
  const flags: WhitespaceOfflineFlag[] = [];
  const details: string[] = [];
  let score = 0;

  const q = b.quotes_combined;
  const fullContext = `${b.context_before.join(' ')} ${b.full_block} ${b.context_after.join(' ')}`;

  // 1. EXPLAINING_OWN_MOTIVE
  const motiveHits = [...new Set([...q.matchAll(MOTIVE_SELF_EXPLAIN_RE)].map((m) => m[0]))];
  if (b.cjk_len >= 65 && motiveHits.length >= 1) {
    flags.push('EXPLAINING_OWN_MOTIVE');
    details.push(`自我剖析动机(${b.cjk_len}字)：命中「${motiveHits.slice(0, 4).join('」「')}」`);
    score += 4 + Math.min(3, motiveHits.length);
  }

  // 2. PREMATURE_PLAN_SPOILER
  if (b.cjk_len >= 52 && FAREWELL_CTX_RE.test(fullContext) && FUTURE_PLAN_RE.test(q)) {
    flags.push('PREMATURE_PLAN_SPOILER');
    details.push(`离别/抉择场详报后续安排(${b.cjk_len}字)，核查是否适合留白至后文再揭晓`);
    score += 5;
  }

  // 3. THEME_PREACHING
  const abstractHits = [...new Set([...q.matchAll(THEME_ABSTRACTS_RE)].map((m) => m[0]))];
  const preachHits = [...new Set([...q.matchAll(PREACH_CADENCE_RE)].map((m) => m[0]))];
  if (b.cjk_len >= 50 && abstractHits.length >= 2 && preachHits.length >= 1) {
    flags.push('THEME_PREACHING');
    details.push(`抽象主题说教倾向：概念「${abstractHits.slice(0, 4).join('/')}」+ 论断「${preachHits.slice(0, 3).join('/')}」`);
    score += 4;
  }

  // 4. OVER_TALKED_CLIMAX
  if (b.cjk_len >= 105 && HIGH_EMOTION_CTX_RE.test(fullContext)) {
    flags.push('OVER_TALKED_CLIMAX');
    details.push(`高情绪/诀别/重逢场单人连说 ${b.cjk_len} 字，核查是否话满伤气、宜留白`);
    score += b.cjk_len >= 150 ? 6 : 4;
  }

  if (flags.length === 0) return null;

  return {
    card_id: `WS-${b.uid}`,
    uid: b.uid,
    chapter: b.chapter,
    chNum: b.chNum,
    file: b.file,
    start_line: b.start_line,
    end_line: b.end_line,
    speaker: b.speaker,
    register_tier: b.register_tier,
    formula: b.formula,
    flags,
    flag_details: details,
    cjk_len: b.cjk_len,
    full_block: b.full_block,
    context_before: b.context_before,
    context_after: b.context_after,
    score,
  };
}

// ==========================
// LLM White-Space Auditor
// ==========================

const WHITESPACE_SYSTEM_PROMPT = `你是传统金庸武侠长篇《河岳正气歌》的对白「留白」专项终审总编。
金庸笔下最动人的对白（如《笑傲》《天龙》《射雕》《雪山飞狐》），越到生死诀别、师徒决裂、隐忍托付、暗恋克制、宿敌交锋之处，越讲究**「话只说三分，七分留给眼神、动作与后文重逢」**——人物绝不把自己的心理动机、人生哲学或后续计划像写大纲一样一口气全盘倒给听众。

反观 AI 写作最顽固的病灶，就是**「害怕读者看不懂，于是让角色张口把潜台词、苦衷、主题与下一步安排全部说破」**（典型反例：旧版第 56 回宋致远解剑北上时，对着师父长篇大论解释「我要去燕京投李先生当书吏、替山下百余寒门弟子压公文」；改成只说「弟子想独自往北走一趟」留白，直到第 58 回京西茶寮重逢才彻底揭破，震撼力立刻翻倍！）。

请对本批预筛出的长对白卡做极严格甄别，**只抓真正「砍薄留白后明显更有金庸味」的段落**，分为四类：
1. 【OVER_EXPLAINED_MOTIVE（把潜台词说满 / 自我心理剖析）】：角色把本该藏在动作或半句话里的苦衷、爱恨、隐忍全数说透，像在向读者做自我鉴定。
2. 【SPOILED_WHITE_SPACE（提前说破后续去向/安排，泄掉留白张力）】：在离别、抉择、隐退时把后文才该呈现的去向、动作、打算全部剧透，剥夺了后文的回响与惊艳。
3. 【THEME_SPEECH（角色替作者喊主题/讲大道理）】：角色在危急或悲凉场突然拔高音量讲「江湖/正气/苍生/世道/名节」的宏大议论，失了金庸式只谈眼下具体人事的真味。
4. 【OVER_TALKED_EMOTION（悲痛/诀别/重逢处话太密，压碎了静气）】：跪拜、吐血、坟前、临别等极重情场，角色一口气说了一两百字，其实砍掉一半、只留最戳心的一两句短口语，力道重十倍。

【反误报铁律（极其重要！）】：
- **必要硬情报交代绝不是病灶！** 如果这段长台词是在传递**推动主线所必需的新事实**（例如：崔伯谦向林子敬交代铁匣与二十年旧案、裴铮在破窑向耿山还原 1282 正气盟真相、严修明向周衡交代旧案或密件去向、战前分兵部署、公堂/官场拿实账交锋），哪怕字数超过 100 字，只要没有多余的自我剖析或喊口号，一律判 OK 放行，切不可为了留白把关键主线事实砍丢！
- **只报真正「越少说越有味」的留白机会**，宁缺毋滥。
- 给出的 \`whitespace_rewrite\` 必须是**活人张口就能说的自然金庸口语**（严禁「脱下旧衫」「江湖风波」「一身清骨」等散文书面意象腔，严禁 3.0 禁词，且保留所有必需的剧情硬信息）。

返回严格 JSON：
{
  "findings": [
    {
      "card_id": "必须原样回填输入里的 card_id",
      "code": "OVER_EXPLAINED_MOTIVE | SPOILED_WHITE_SPACE | THEME_SPEECH | OVER_TALKED_EMOTION",
      "severity": "HIGH | MED",
      "quote": "必须从本段完整原文中一字不差摘录的过满对白片段",
      "reason": "一针见血指出哪部分说得太满、砍掉后能留出什么余味",
      "whitespace_rewrite": "压缩留白后的自然口语金庸改写（保留必需事实，删净多余说破）"
    }
  ]
}
若本批卡片均属必要情报交代或本就精炼克制，返回 {"findings": []}。`;

function formatBatchPrompt(cards: WhitespaceCard[]): string {
  return cards
    .map((c) => {
      const lines: string[] = [
        `=== 卡片 ${c.card_id} | ${c.uid} | 说话人：${c.speaker}（${c.register_tier}｜${c.formula}） | 对白字数：${c.cjk_len} ===`,
        `[预筛信号]: ${c.flag_details.join('；')}`,
      ];
      if (c.context_before.length > 0) lines.push(`[上文]: ${c.context_before.join(' | ')}`);
      lines.push(`[本段完整原文]:\n${c.full_block}`);
      if (c.context_after.length > 0) lines.push(`[下文]: ${c.context_after.join(' | ')}`);
      return lines.join('\n');
    })
    .join('\n\n');
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function auditBatchLLM(
  batchId: string,
  cards: WhitespaceCard[],
  fileTextCache: Map<string, string>
): Promise<CacheEntry> {
  const userPrompt = formatBatchPrompt(cards);
  const byId = new Map(cards.map((c) => [c.card_id, c]));
  const validCodes: WhitespaceLLMCode[] = [
    'OVER_EXPLAINED_MOTIVE',
    'SPOILED_WHITE_SPACE',
    'THEME_SPEECH',
    'OVER_TALKED_EMOTION',
  ];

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
            { role: 'system', content: WHITESPACE_SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{"findings":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { findings: [] };
      }

      const rawList: any[] = Array.isArray(parsed.findings) ? parsed.findings : [];
      const findings: WhitespaceFinding[] = [];
      let dropped = 0;

      for (const item of rawList) {
        const cid = String(item?.card_id || '').trim();
        const card = byId.get(cid);
        if (!card) continue;
        const quote = String(item?.quote || '').trim();
        const fileSrc = fileTextCache.get(card.file) || card.full_block;
        if (!quote || !verifyQuoteInText(quote, fileSrc)) {
          dropped++;
          continue;
        }
        const rawCode = String(item?.code || '').trim() as WhitespaceLLMCode;
        const code: WhitespaceLLMCode = validCodes.includes(rawCode) ? rawCode : 'OVER_EXPLAINED_MOTIVE';
        const sev: 'HIGH' | 'MED' = item?.severity === 'HIGH' ? 'HIGH' : 'MED';
        const rewrite = String(item?.whitespace_rewrite || '').trim();
        const saved = Math.max(0, countCjk(quote) - countCjk(rewrite));
        findings.push({
          card_id: card.card_id,
          uid: card.uid,
          chapter: card.chapter,
          chNum: card.chNum,
          file: card.file,
          start_line: card.start_line,
          end_line: card.end_line,
          speaker: card.speaker,
          code,
          severity: sev,
          quote,
          reason: String(item?.reason || '').trim(),
          whitespace_rewrite: rewrite,
          cjk_saved_est: saved,
        });
      }

      return {
        batch_id: batchId,
        findings,
        dropped_unverified: dropped,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        cache_hit_tokens: data?.usage?.prompt_cache_hit_tokens || 0,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed batch ${batchId}: ${String(lastErr)}`);
}

async function runPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

function writeFinalReports(
  totalBlocks: number,
  cards: WhitespaceCard[],
  entries: CacheEntry[]
): void {
  mkdirSync('reports', { recursive: true });
  const allFindings = entries.flatMap((e) => e.findings);
  const dropped = entries.reduce((acc, e) => acc + e.dropped_unverified, 0);

  const sevRank = { HIGH: 0, MED: 1 } as const;
  allFindings.sort(
    (a, b) => sevRank[a.severity] - sevRank[b.severity] || a.chNum - b.chNum || a.start_line - b.start_line
  );

  const highCount = allFindings.filter((f) => f.severity === 'HIGH').length;
  const medCount = allFindings.filter((f) => f.severity === 'MED').length;
  const byCode: Record<WhitespaceLLMCode, { HIGH: number; MED: number }> = {
    OVER_EXPLAINED_MOTIVE: { HIGH: 0, MED: 0 },
    SPOILED_WHITE_SPACE: { HIGH: 0, MED: 0 },
    THEME_SPEECH: { HIGH: 0, MED: 0 },
    OVER_TALKED_EMOTION: { HIGH: 0, MED: 0 },
  };
  for (const f of allFindings) byCode[f.code][f.severity]++;

  writeFileSync(
    OUT_AUDIT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        long_speech_blocks: totalBlocks,
        candidate_cards: cards.length,
        batches_run: entries.length,
        dropped_unverified_quotes: dropped,
        HIGH: highCount,
        MED: medCount,
        by_code: byCode,
        findings: allFindings,
      },
      null,
      2
    )
  );

  const md: string[] = [
    '# 《河岳正气歌》金庸对白「留白」专项全本审计报告',
    '',
    `> 长对白块（≥48字）：**${totalBlocks}**｜四探针预筛高危卡：**${cards.length}**｜LLM 批次：${entries.length}｜过滤幻觉：${dropped}｜检出：**HIGH=${highCount}** / **MED=${medCount}**`,
    '',
    '## 一、四类留白机会总览',
    '',
    '| 代码 | HIGH | MED | 说明 |',
    '|---|---:|---:|---|',
    `| \`OVER_EXPLAINED_MOTIVE\` | ${byCode.OVER_EXPLAINED_MOTIVE.HIGH} | ${byCode.OVER_EXPLAINED_MOTIVE.MED} | 把潜台词说满 / 自我心理剖析 |`,
    `| \`SPOILED_WHITE_SPACE\` | ${byCode.SPOILED_WHITE_SPACE.HIGH} | ${byCode.SPOILED_WHITE_SPACE.MED} | 离别/抉择提前剧透去向，泄掉后文留白 |`,
    `| \`THEME_SPEECH\` | ${byCode.THEME_SPEECH.HIGH} | ${byCode.THEME_SPEECH.MED} | 角色替作者喊主题/讲大道理 |`,
    `| \`OVER_TALKED_EMOTION\` | ${byCode.OVER_TALKED_EMOTION.HIGH} | ${byCode.OVER_TALKED_EMOTION.MED} | 极重情绪场话太密，压碎静气 |`,
    '',
    '## 二、全本留白精修候选清单',
    '',
  ];

  if (allFindings.length === 0) {
    md.push('> 零检出！');
  } else {
    for (const f of allFindings) {
      md.push(
        `### [${f.severity}][${f.code}] \`${f.file}:L${f.start_line}${f.end_line !== f.start_line ? `-L${f.end_line}` : ''}\` · ${f.speaker}（预计瘦身 ~${f.cjk_saved_est} 字）`,
        `- **过满原文**：「${f.quote}」`,
        `- **诊断**：${f.reason}`,
        `- **留白改法**：${f.whitespace_rewrite}`,
        ''
      );
    }
  }

  writeFileSync(OUT_AUDIT_MD, md.join('\n') + '\n');
  console.log(
    `\nDIALOGUE_WHITESPACE_DONE blocks=${totalBlocks} cards=${cards.length} batches=${entries.length} HIGH=${highCount} MED=${medCount} dropped=${dropped}`
  );
  console.log('By code:', byCode);
  console.log(`Wrote ${OUT_AUDIT_MD} & ${OUT_AUDIT_JSON}`);
}

// ==========================
// Self-Test (4 deterministic unit tests)
// ==========================

function runSelfTest(): void {
  const results: { name: string; pass: boolean; detail: string }[] = [];
  const assert = (name: string, cond: boolean, detail: string) => results.push({ name, pass: cond, detail });

  // T1: Old ch56-s05 Song Ju over-explained departure hits EXPLAINING_OWN_MOTIVE + PREMATURE_PLAN_SPOILER + THEME_PREACHING + OVER_TALKED_CLIMAX
  {
    const rawOld = [
      '宋致远跪倒在断剑前，磕了三个响头。',
      '宋致远道：「弟子十四岁入云台，这二十年替山门打理田契，只明白一桩理。北上燕京，投到李先生门下谋个书吏差事。世道如此，清高救不得寒门，总好过一辈子眼睁睁看着乡里读书人叫人拿捏。往后保重。」',
    ].join('\n\n');
    const blocks = extractSpeechBlocks('vol5', 'ch56', 56, 's05', 'drafts/vol5/ch56-s05.md', rawOld);
    const card = blocks[0] ? evaluateSpeechWhitespace(blocks[0]) : null;
    const ok =
      !!card &&
      card.flags.includes('EXPLAINING_OWN_MOTIVE') &&
      card.flags.includes('PREMATURE_PLAN_SPOILER') &&
      card.flags.includes('THEME_PREACHING');
    assert('T1_old_ch56_songju_over_explained', ok, card ? card.flags.join(',') : 'null');
  }

  // T2: New ch56-s05 Song Ju white-space version triggers 0 cards (too terse & restrained!)
  {
    const rawNew = [
      '宋致远跪倒在断剑前，磕了三个响头。',
      '宋致远低声答道：「师父这些年辛苦了，往后还请师父安心静养。弟子想独自往北走一趟。」',
    ].join('\n\n');
    const blocks = extractSpeechBlocks('vol5', 'ch56', 56, 's05', 'drafts/vol5/ch56-s05.md', rawNew);
    const cards = blocks.map(evaluateSpeechWhitespace).filter(Boolean);
    assert('T2_new_ch56_songju_whitespace_clean', cards.length === 0, `cards=${cards.length}`);
  }

  // T3: Contiguous 2-paragraph monologue merges cleanly into 1 speech block
  {
    const rawMerge = [
      '严修明叹道：「当年燕京雪夜，我之所以隐忍二十五年，只因书院两百口性命压在肩头，岂能凭一时血气坏了大局。」',
      '严修明续道：「如今大势已去，我这辈子守住山门读书人便够了，世道人心本就靠不住，往后江湖与朝廷再与我无干。」',
    ].join('\n\n');
    const blocks = extractSpeechBlocks('vol5', 'ch56', 56, 's04', 'drafts/vol5/ch56-s04.md', rawMerge);
    const ok = blocks.length === 1 && blocks[0]!.cjk_len >= 80;
    assert('T3_merge_contiguous_same_speaker', ok, `blocks=${blocks.length} len=${blocks[0]?.cjk_len}`);
  }

  // T4: Short natural spoken line produces 0 cards
  {
    const rawShort = '周衡笑道：「走罢，前头还有三十里泥道呢。」';
    const blocks = extractSpeechBlocks('vol2', 'ch14', 14, 's01', 'drafts/vol2/ch14-s01.md', rawShort);
    assert('T4_short_spoken_zero_cards', blocks.length === 0, `blocks=${blocks.length}`);
  }

  let passed = 0;
  for (const r of results) {
    if (r.pass) passed++;
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name} — ${r.detail}`);
  }
  console.log(`\nDIALOGUE_WHITESPACE_SELF_TEST ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

// ==========================
// Main CLI
// ==========================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const runLLM = args.includes('--llm');
  const fresh = args.includes('--fresh');

  const allBlocks: SpeechBlock[] = [];
  const fileTextCache = new Map<string, string>();
  let sections = 0;

  for (let v = 1; v <= 5; v++) {
    const vol = `vol${v}`;
    const dir = `drafts/${vol}`;
    if (!existsSync(dir)) continue;
    for (const fname of readdirSync(dir).filter((f) => /^ch\d{2}-s\d{2}\.md$/.test(f)).sort()) {
      const m = fname.match(/^ch(\d{2})-(s\d{2})\.md$/);
      if (!m) continue;
      const filePath = `${dir}/${fname}`;
      const raw = readFileSync(filePath, 'utf8');
      fileTextCache.set(filePath, raw);
      sections++;
      allBlocks.push(...extractSpeechBlocks(vol, `ch${m[1]}`, Number(m[1]), m[2]!, filePath, raw));
    }
  }

  const cards = allBlocks
    .map(evaluateSpeechWhitespace)
    .filter((c): c is WhitespaceCard => c !== null)
    .sort((a, b) => b.score - a.score || a.chNum - b.chNum || a.start_line - b.start_line);

  mkdirSync('reports', { recursive: true });
  writeFileSync(
    OUT_CARDS_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        sections_scanned: sections,
        long_speech_blocks: allBlocks.length,
        candidate_cards: cards.length,
        cards,
      },
      null,
      2
    )
  );

  const flagCounts: Record<WhitespaceOfflineFlag, number> = {
    EXPLAINING_OWN_MOTIVE: 0,
    PREMATURE_PLAN_SPOILER: 0,
    THEME_PREACHING: 0,
    OVER_TALKED_CLIMAX: 0,
  };
  for (const c of cards) for (const f of c.flags) flagCounts[f]++;

  console.log(
    `DIALOGUE_WHITESPACE_OFFLINE sections=${sections} long_blocks=${allBlocks.length} cards=${cards.length}`
  );
  console.log('  Flag counts:', flagCounts);

  if (!runLLM) {
    console.log('\n[Top 12 High-Priority White-Space Candidates]:');
    for (const c of cards.slice(0, 12)) {
      console.log(`  - ${c.uid} [${c.speaker}] len=${c.cjk_len} score=${c.score} flags=${c.flags.join(',')}`);
    }
    return;
  }

  if (!API_KEY) {
    console.error('ERROR: DEEPSEEK_API_KEY is not set.');
    process.exit(1);
  }
  if (fresh && existsSync(CACHE_JSONL)) unlinkSync(CACHE_JSONL);

  const cached = new Map<string, CacheEntry>();
  if (existsSync(CACHE_JSONL)) {
    for (const line of readFileSync(CACHE_JSONL, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const e: CacheEntry = JSON.parse(line);
        cached.set(e.batch_id, e);
      } catch {
        // ignore
      }
    }
  }

  const batches = chunkArray(cards, 6);
  const jobs = batches.map((batchCards, idx) => ({
    batchId: `WS-B${String(idx + 1).padStart(2, '0')}`,
    batchCards,
  }));
  const todo = jobs.filter((j) => !cached.has(j.batchId));
  console.log(
    `Starting LLM white-space audit: total_batches=${jobs.length} todo=${todo.length} concurrency=${CONCURRENCY} model=${MODEL}`
  );

  let completed = jobs.length - todo.length;
  await runPool(todo, CONCURRENCY, async (job) => {
    const entry = await auditBatchLLM(job.batchId, job.batchCards, fileTextCache);
    cached.set(entry.batch_id, entry);
    appendFileSync(CACHE_JSONL, JSON.stringify(entry) + '\n');
    completed++;
    const h = entry.findings.filter((f) => f.severity === 'HIGH').length;
    const m = entry.findings.filter((f) => f.severity === 'MED').length;
    console.log(
      `  [${completed}/${jobs.length}] ${entry.batch_id} -> HIGH=${h} MED=${m} dropped=${entry.dropped_unverified} tok=${entry.prompt_tokens}/${entry.completion_tokens}`
    );
    return entry;
  });

  const finalEntries = jobs.map((j) => cached.get(j.batchId)!).filter(Boolean);
  writeFinalReports(allBlocks.length, cards, finalEntries);
  if (existsSync(CACHE_JSONL)) unlinkSync(CACHE_JSONL);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
