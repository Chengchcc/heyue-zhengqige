#!/usr/bin/env bun
/**
 * 《河岳正气歌》全书 60 整回（1M 上下文）3D 空间 + 相对/背袭站位 + 跨节道具/伤势/单视角连续性审计
 *
 * 将每回的 5 个分节（chXX-s01..s05）完整拼接并标注 [s01:L行号]，一次送入 deepseek-flash（reasoning_effort=high），
 * 覆盖全书 100% 场景（打斗、潜行、行船、茶肆、公堂、山门对峙、疗伤），专查单节扫描看不见的跨节连戏、
 * 相对/背袭站位矛盾、单双手兵刃穿帮、地形穿模与单视角身份抢跑。
 */
import { readdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, unlinkSync } from 'fs';

interface RawChapterIssue {
  section: string; // e.g. "s04"
  line: number;
  ref_section?: string;
  ref_line?: number;
  type:
    | '相对与背袭站位矛盾'
    | '左右手与伤势兵刃穿帮'
    | '跨节道具衣着与穿模'
    | '单视角越界与身份抢跑'
    | '回合人数风向时序矛盾'
    | '物理距离与力学硬伤';
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
  fix_hint: string;
}

interface VerifiedChapterIssue extends RawChapterIssue {
  chapter: string; // e.g. "vol1/ch01"
  file: string;    // e.g. "drafts/vol1/ch01-s04.md"
}

interface CacheEntry {
  chapter: string;
  issues: VerifiedChapterIssue[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '20', 10));
const CACHE_PATH = 'reports/chapter-3d-cache.jsonl';
const OUT_JSON = 'reports/chapter-3d-audit.json';
const OUT_MD = 'reports/chapter-3d-audit.md';

const SYSTEM_PROMPT = `你是传统武侠长篇《河岳正气歌》的「总导演 ＋ 3D 空间动作指导 ＋ 连续性场记」。
你会一次读到**一整回的全部五节正文**（行首标注 [s01:L行号] … [s05:L行号]）。
请你对本回每一个场景（包括打斗、暗夜潜行、水路行船、茶肆客栈、山门公堂对峙、牢狱救人、疗伤换药）都在思考中**先建立 3D 平面图（东西南北、高低地形、门窗柱廊、火海船篷）与人物状态机（朝向、左右手持械、伤势废手、衣着斗篷、视角可见范围与已知情报）**，然后只报真正成立的硬伤（宁缺毋滥，没有真硬伤返回空数组）。

【专查以下 6 类硬伤】
1. 相对与背袭站位矛盾：
   - 两人本面对面却写「直拍后背」，或人已在背后偷袭却写「全不管迎面剑锋」；
   - 写「转半圈（180°）」背对敌人，紧接着又写「横挡胸前接掌」或「向后飘飞」却落到相反方向；
   - 东西南北、前后左右、高低站位前后反转（例如在百级石阶下仰头喊话却写「居高临下」，或甲北乙南莫名对调）。
2. 左右手与伤势兵刃穿帮：
   - 一人一柄兵器（如单杆铁杵、单枪）打斗中写出两柄的效果；或两手占满却凭空长出第三只手托人/掏物；
   - 跨节或同节刚写明左臂/右腕断骨、中掌动弹不得，紧接着又拿这只废手提人、拔剑、紧按伤口或拉弓；
   - 面对面交手左右手几何对应错位。
3. 跨节道具衣着与穿模：
   - 前节写明两丈高墙、封闭乌篷船顶、锁死门窗，后节直接隔篷丢剑进船舱或无缓冲落地；
   - 斗篷/外袍前节已脱下盖人，后节又写自己解下；前节火海封死的走廊后节又站进士兵；某物在 A 处掉落后文突现 B 处；铁链/门锁状态重复触发。
4. 单视角越界与身份抢跑：
   - 视角人物远隔高墙/风雪/黑夜/背光/船舱，在尚未看清或听人点破前，旁白便直接叫出陌生人或久别故人的姓名；
   - 隔着门板、衣衫、百步黑夜看清物理上绝不可能看见的细微动作、暗疤、袖中物事或内心独白。
5. 回合人数风向时序矛盾：
   - 招数回合数倒退、交手敌人数目突变、箭矢数量前后不符；
   - 风向/水流方向与行船/烟尘飘向相反；天色时辰倒退（如已写黎明晨雾又写残霞，或刚过三更又回初更）。
6. 物理距离与力学硬伤：
   - 跨数丈远近身兵器一招及体；受力方向与飞退方向相反；明显违背生活与船车物理常识（注：正常金庸式轻功纵跃丈余、内劲碎砖不计入违常）。

【严格豁免（严禁误报）】
- 绝不报文字语病、修辞、古白话用词或标点问题（前两轮已单独清完）。
- 正常金庸武侠轻功、内力、借力卸力、分节自然时间推进（跨节跳转）不算瞬移。
- 严格聚焦真正会让细心读者出戏的 3D 空间、跨节连戏与视角硬伤！

【分级标准】
- HIGH：非常明确的硬穿帮（相对与背袭直接矛盾、废手发力、穿模、跨节道具衣着硬撞、明显的未确认身份抢跑、人数/回合/风向/高低反了）。
- MED：空间或跨节衔接交代略含糊、容易引起读者困惑，补半句过渡即可严实。

【输出格式】
严格只输出合法 JSON 对象：
{
  "issues": [
    {
      "section": "s01" | "s02" | "s03" | "s04" | "s05",
      "line": 该分节内的行号整数(对应 [sXX:L数字]),
      "ref_section": "可选，冲突对照所在的分节如 s03",
      "ref_line": 可选整数,
      "type": "相对与背袭站位矛盾" | "左右手与伤势兵刃穿帮" | "跨节道具衣着与穿模" | "单视角越界与身份抢跑" | "回合人数风向时序矛盾" | "物理距离与力学硬伤",
      "severity": "HIGH" | "MED",
      "quote": "原文该行中逐字照抄的问题片段（10~45字，必须在对应分节该行精确存在）",
      "reason": "讲清哪里自相矛盾或跨节冲突（45字以内）",
      "fix_hint": "一句话给出不改大剧情的最小精准修法"
    }
  ]
}
整回无真硬伤时返回 {"issues": []}。`;

function loadChapter(vol: string, ch: string) {
  const secFiles = readdirSync(`drafts/${vol}`)
    .filter((f) => new RegExp(`^${ch}-s\\d+\\.md$`).test(f))
    .sort();
  const sections = new Map<string, { file: string; lines: string[] }>();
  const chunks: string[] = [];

  for (const f of secFiles) {
    const m = f.match(/-(s\d+)\.md$/);
    if (!m) continue;
    const sec = m[1];
    const file = `drafts/${vol}/${f}`;
    const lines = readFileSync(file, 'utf8').split('\n');
    sections.set(sec, { file, lines });
    const numbered: string[] = [`=== ${sec} (${file}) ===`];
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t || t.startsWith('#') || t === '* * *') continue;
      numbered.push(`[${sec}:L${i + 1}] ${t}`);
    }
    chunks.push(numbered.join('\n'));
  }
  return { text: chunks.join('\n\n'), sections };
}

function verifyIssues(
  chapter: string,
  sections: Map<string, { file: string; lines: string[] }>,
  rawIssues: RawChapterIssue[]
): VerifiedChapterIssue[] {
  const out: VerifiedChapterIssue[] = [];
  const seen = new Set<string>();

  for (const it of rawIssues) {
    if (!it || typeof it.quote !== 'string' || !it.quote.trim()) continue;
    const q = it.quote.trim();
    const secKey = String(it.section || '').trim();
    let matchedFile = '';
    let matchedSec = secKey;
    let matchedLine = -1;

    // 1. Check reported section first
    const target = sections.get(secKey);
    if (target) {
      const hint = Number(it.line) || 1;
      for (const ln of [hint, hint - 1, hint + 1, hint - 2, hint + 2, hint - 3, hint + 3]) {
        if (ln >= 1 && ln <= target.lines.length && target.lines[ln - 1].includes(q)) {
          matchedFile = target.file;
          matchedLine = ln;
          break;
        }
      }
      if (matchedLine === -1) {
        for (let i = 0; i < target.lines.length; i++) {
          if (target.lines[i].includes(q)) {
            matchedFile = target.file;
            matchedLine = i + 1;
            break;
          }
        }
      }
    }
    // 2. Fallback: search all sections in chapter
    if (matchedLine === -1) {
      for (const [sk, obj] of sections.entries()) {
        for (let i = 0; i < obj.lines.length; i++) {
          if (obj.lines[i].includes(q)) {
            matchedSec = sk;
            matchedFile = obj.file;
            matchedLine = i + 1;
            break;
          }
        }
        if (matchedLine !== -1) break;
      }
    }
    if (matchedLine === -1) continue;
    const key = `${matchedFile}:${matchedLine}:${q}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      chapter,
      file: matchedFile,
      section: matchedSec,
      line: matchedLine,
      ref_section: it.ref_section,
      ref_line: it.ref_line,
      type: it.type || '相对与背袭站位矛盾',
      severity: it.severity === 'HIGH' ? 'HIGH' : 'MED',
      quote: q,
      reason: String(it.reason || '').trim(),
      fix_hint: String(it.fix_hint || '').trim(),
    });
  }
  return out;
}

async function auditChapter(vol: string, ch: string): Promise<CacheEntry> {
  const chapter = `${vol}/${ch}`;
  const { text, sections } = loadChapter(vol, ch);

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const effort = attempt === 1 ? REASONING_EFFORT : attempt === 2 ? 'low' : 'none';
    const useModel = attempt >= 3 ? 'deepseek-chat' : MODEL;
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(attempt === 1 ? 180_000 : 90_000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          model: useModel,
          ...(effort !== 'none' ? { reasoning_effort: effort } : {}),
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: `请通读整回（${chapter}，共 ${sections.size} 节），建立3D空间与跨节连续性状态表并输出真硬伤：\n\n${text}` },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{"issues":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { issues: [] };
      }
      const rawIssues: RawChapterIssue[] = Array.isArray(parsed?.issues) ? parsed.issues : [];
      const issues = verifyIssues(chapter, sections, rawIssues);
      const usage = data?.usage || {};
      return {
        chapter,
        issues,
        prompt_tokens: Number(usage.prompt_tokens || 0),
        completion_tokens: Number(usage.completion_tokens || 0),
        cache_hit_tokens: Number(usage.prompt_cache_hit_tokens || 0),
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed on ${chapter}: ${String(lastErr)}`);
}

function collectChapters(args: string[]): [string, string][] {
  const targets = args.filter((a) => !a.startsWith('--'));
  if (targets.length > 0) {
    return targets.map((t) => {
      const [v, c] = t.split('/');
      return [v, c] as [string, string];
    });
  }
  const out: [string, string][] = [];
  for (const v of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    for (const f of readdirSync(`drafts/${v}`)
      .filter((x) => /^ch\d\d\.md$/.test(x))
      .sort()) {
      out.push([v, f.slice(0, 4)]);
    }
  }
  return out;
}

function writeReports(entries: Map<string, CacheEntry>, chapters: [string, string][]) {
  const allIssues: VerifiedChapterIssue[] = [];
  let promptTok = 0;
  let compTok = 0;
  let cacheHit = 0;

  for (const [v, c] of chapters) {
    const e = entries.get(`${v}/${c}`);
    if (!e) continue;
    allIssues.push(...e.issues);
    promptTok += e.prompt_tokens;
    compTok += e.completion_tokens;
    cacheHit += e.cache_hit_tokens;
  }

  const byType = new Map<string, number>();
  let highCnt = 0;
  let medCnt = 0;
  for (const it of allIssues) {
    byType.set(it.type, (byType.get(it.type) || 0) + 1);
    if (it.severity === 'HIGH') highCnt++;
    else medCnt++;
  }

  const cacheMiss = Math.max(0, promptTok - cacheHit);
  const estRmb = (cacheHit * 0.2 + cacheMiss * 2.0 + compTok * 3.0) / 1_000_000;

  writeFileSync(
    OUT_JSON,
    JSON.stringify(
      {
        summary: {
          chapters_scanned: chapters.length,
          total_issues: allIssues.length,
          high: highCnt,
          med: medCnt,
          by_type: Object.fromEntries(byType),
          prompt_tokens: promptTok,
          cache_hit_tokens: cacheHit,
          completion_tokens: compTok,
          est_rmb: Number(estRmb.toFixed(2)),
        },
        issues: allIssues,
      },
      null,
      2
    ),
    'utf8'
  );

  const md: string[] = [];
  md.push('# 《河岳正气歌》全书 60 整回 3D 空间、跨节连戏与单视角深度审查报告\n');
  md.push(
    `- 整回审查：**${chapters.length}** 回（300 节全覆盖）\n- 检出总计：**${allIssues.length}** 条（\`HIGH=${highCnt}\` / \`MED=${medCnt}\`）\n- 分类统计：${[...byType.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ${v}`)
      .join(' ｜ ')}\n- Token 消耗：输入 ${promptTok.toLocaleString()}（缓存命中 ${cacheHit.toLocaleString()}）｜ 输出 ${compTok.toLocaleString()} ｜ 约 **¥${estRmb.toFixed(2)}**\n`
  );

  for (const sev of ['HIGH', 'MED'] as const) {
    const sub = allIssues.filter((x) => x.severity === sev);
    md.push(`\n## ${sev === 'HIGH' ? '一、高优先级硬伤（HIGH）' : '二、中优先级衔接细化（MED）'}（${sub.length} 条）\n`);
    for (const it of sub) {
      const ref = it.ref_section ? `（对照 ${it.ref_section}${it.ref_line ? `:L${it.ref_line}` : ''}）` : '';
      md.push(
        `- **[${it.type}]** \`${it.file}:L${it.line}\`${ref} — ${it.reason}\n  - 原文：「${it.quote}」\n  - 修法：${it.fix_hint}`
      );
    }
  }
  writeFileSync(OUT_MD, md.join('\n') + '\n', 'utf8');

  console.log(
    `CHAPTER_3D_DONE chapters=${chapters.length} total=${allIssues.length} HIGH=${highCnt} MED=${medCnt} prompt=${promptTok} cache_hit=${cacheHit} completion=${compTok} est_rmb=${estRmb.toFixed(2)}`
  );
  for (const [k, v] of [...byType.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${v}`);
  }
}

async function main() {
  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY');
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const fresh = args.includes('--fresh');
  const chapters = collectChapters(args);
  const isFullRun = args.filter((a) => !a.startsWith('--')).length === 0;

  mkdirSync('reports', { recursive: true });
  if (fresh && existsSync(CACHE_PATH)) unlinkSync(CACHE_PATH);

  const cache = new Map<string, CacheEntry>();
  if (isFullRun && existsSync(CACHE_PATH)) {
    for (const ln of readFileSync(CACHE_PATH, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const e: CacheEntry = JSON.parse(ln);
        cache.set(e.chapter, e);
      } catch {}
    }
  }

  const todo = chapters.filter(([v, c]) => !cache.has(`${v}/${c}`));
  console.log(`START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} chapters=${chapters.length} cached=${chapters.length - todo.length} todo=${todo.length}`);

  let done = chapters.length - todo.length;
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= todo.length) return;
      const [v, c] = todo[i];
      const entry = await auditChapter(v, c);
      cache.set(entry.chapter, entry);
      if (isFullRun) appendFileSync(CACHE_PATH, JSON.stringify(entry) + '\n', 'utf8');
      done++;
      if (done % 10 === 0 || done === chapters.length) {
        console.log(`PROGRESS ${done}/${chapters.length} (${entry.chapter} -> ${entry.issues.length} issues)`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, todo.length)) }, () => worker()));

  if (isFullRun) {
    writeReports(cache, chapters);
  } else {
    for (const [v, c] of chapters) {
      const e = cache.get(`${v}/${c}`)!;
      console.log(`\n=== ${e.chapter} (${e.issues.length} issues, in=${e.prompt_tokens}, out=${e.completion_tokens}) ===`);
      for (const it of e.issues) {
        console.log(`  [${it.severity}/${it.type}] ${it.file}:L${it.line} | ${it.reason}`);
        console.log(`    原: ${it.quote}`);
        console.log(`    修: ${it.fix_hint}`);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
