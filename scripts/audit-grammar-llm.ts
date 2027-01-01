#!/usr/bin/env bun
/**
 * 《河岳正气歌》全本 DeepSeek API 并发语病精校脚本
 *
 * 环境变量：
 *   DEEPSEEK_API_KEY   必填（绝不写入仓库）
 *   DEEPSEEK_BASE_URL  可选，默认 https://api.deepseek.com
 *   DEEPSEEK_MODEL     可选，默认 deepseek-chat
 *   CONCURRENCY        可选，默认 16
 *
 * 用法：
 *   DEEPSEEK_API_KEY=sk-... bun scripts/audit-grammar-llm.ts                  # 全书 300 节并发精校（支持断点续跑）
 *   DEEPSEEK_API_KEY=sk-... bun scripts/audit-grammar-llm.ts drafts/vol1/ch01-s01.md
 *   DEEPSEEK_API_KEY=sk-... bun scripts/audit-grammar-llm.ts --fresh          # 清空缓存重跑
 */
import { readdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, unlinkSync } from 'fs';

interface RawIssue {
  line: number;
  type: '语病' | '主语偷换' | '搭配不当' | '语义重复' | '错别字漏字' | '现代腔';
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
  suggestion: string;
}

interface VerifiedIssue extends RawIssue {
  file: string;
}

interface CacheEntry {
  file: string;
  issues: VerifiedIssue[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'max';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '20', 10));
const CACHE_PATH = 'reports/grammar-llm-cache.jsonl';
const OUT_JSON = 'reports/grammar-llm-audit.json';
const OUT_MD = 'reports/grammar-llm-audit.md';

const SYSTEM_PROMPT = `你是传统武侠长篇《河岳正气歌》（金庸古白话风、元大德年间历史背景）的文字终审校对官。
你的任务是逐行精读给定的一节正文，**宁缺毋滥，只揪出真正让读者卡壳或出戏的语言硬伤**，绝不对地道古白话、元代史实和正常文风吹毛求疵。

【只报以下 6 类真问题（每节通常 0~4 条，若全节通顺则返回空数组）】
1. 语病：句子残缺、成分杂糅（「被…所…」「因为…的缘故」「由于…导致…」）、否定说反、明显语序不通或动作物理矛盾（如「赤着双脚踏着旧布鞋」「步战写坠马」「晨雾写残霞」）。
2. 主语偷换：长流水句中途主语从局部器物/气象（如船艏、弯刀、剑光、袖口、火光）滑移到人或整物动作却未补主语，造成明显断裂（如「弯刀如银鱼跃水，挥刀扫向…」）。
3. 搭配不当：动宾/动补/定中/量词硬错（如静态旗面/碑面误用动态补语「旗心绣出三个字」应为「绣着」；「站在门栓正中」应为「站在铁门正中」）。
4. 语义重复：概数叠加（「约莫六十上下」）、叠床架屋（「清清楚楚亲眼目睹」）、同句短距不必要同词撞车（「拿蜡纸包得方正的沉实纸包」「船头…船艏…船速」）。
5. 错别字漏字：明显的错字、别字、多字、漏字、「的/地/得」硬错（如「飘在船侧」应为「漂」、「熬过余动」应为「余震」、「碳脸」应为「炭脸」、「冷晒」应为「冷哂」、「楞」应为「愣」）。
6. 现代腔：出戏的现代工程/公文/外交/说明文词汇（如「船艏、船速、车速、语速、速度、最后通牒、幅度、力度、呈现、进行、加以、予以、导致、造成、不仅如此」）。

【严格豁免（严禁误报，动笔思考时务必逐项核对）】
- 人名与元代专名绝不擅改：如「甘大成、甘二成、沈荇、周衡、耿山、真定翼（元代万户府军制正称，绝不能改为明代真定卫）、至元宝钞、中统钞、云都赤、斡耳朵、投下、宣政院、行省、怯薛、海青圆牌」。
- 地道古汉语与北方/江南古白话绝不误报：如「甚么、罢、倒也不碍事、却见、直抢上来、使得动、了了这约、自便便是、大伙儿、咱、老朽、小老儿、登时、顷刻、须臾、且慢、莫非、端的是、颔下、发足、打桥南（北方方言打=从）、四十来岁、不答反动」，以及「叫」字表被动（「叫冷风一吹」「叫竹皮磨得发红」）。
- 人物对话中自然的口语省略、倒装、俚语骂辞，以及刻意营造节奏的拟声叠词（「噗通、噗通」「一步一步」）。
- 符合人体常识的跨侧动作（如「右手按左袖」）和正确计数（如百户本人+92名部下=93骑）绝不误报。
- 直角引号「」『』是本书统一规范，绝不报标点格式。
- 你的修改建议必须保持地道金庸古白话，严禁引入现代词或「稳稳、指腹、眼底、霎时、冷芒、颔首」等 AI 套词。

【分级标准】
- HIGH：实打实的错别字漏字、物理/常识硬伤、刺眼现代工程外交词、明显句式残缺/语义叠加。
- MED：读着略拗口、轻度主语滑移或同句用词重赘，修一下更顺滑。

【输出格式】
严格只输出合法 JSON 对象，不要附加 markdown 代码块或额外解释：
{
  "issues": [
    {
      "line": 行号整数(对应输入中的 L数字),
      "type": "语病" | "主语偷换" | "搭配不当" | "语义重复" | "错别字漏字" | "现代腔",
      "severity": "HIGH" | "MED",
      "quote": "原文中逐字照抄的问题片段（10~40字，必须在原文该行精确存在）",
      "reason": "一句话直指病灶（18字以内）",
      "suggestion": "保持金庸古白话韵味的最小改动替换句"
    }
  ]
}
没有真问题时返回 {"issues": []}。`;

function formatWithLines(content: string): { text: string; lines: string[] } {
  const lines = content.split('\n');
  const numbered: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#') || t === '* * *') continue;
    numbered.push(`L${i + 1}: ${t}`);
  }
  return { text: numbered.join('\n'), lines };
}

function verifyIssues(file: string, lines: string[], rawIssues: RawIssue[]): VerifiedIssue[] {
  const verified: VerifiedIssue[] = [];
  const seen = new Set<string>();
  for (const it of rawIssues) {
    if (!it || typeof it.quote !== 'string' || !it.quote.trim()) continue;
    const q = it.quote.trim();
    let matchedLine = -1;
    // Check reported line first, then +/- 3 lines, then whole file
    const hint = Number(it.line) || 1;
    const tryLines = [hint, hint - 1, hint + 1, hint - 2, hint + 2, hint - 3, hint + 3];
    for (const ln of tryLines) {
      if (ln >= 1 && ln <= lines.length && lines[ln - 1].includes(q)) {
        matchedLine = ln;
        break;
      }
    }
    if (matchedLine === -1) {
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes(q)) {
          matchedLine = i + 1;
          break;
        }
      }
    }
    if (matchedLine === -1) continue; // Drop hallucinated quote
    const key = `${matchedLine}:${q}`;
    if (seen.has(key)) continue;
    seen.add(key);
    verified.push({
      file,
      line: matchedLine,
      type: it.type || '语病',
      severity: it.severity === 'HIGH' ? 'HIGH' : 'MED',
      quote: q,
      reason: String(it.reason || '').trim(),
      suggestion: String(it.suggestion || '').trim(),
    });
  }
  return verified;
}

async function auditOne(file: string): Promise<CacheEntry> {
  const content = readFileSync(file, 'utf8');
  const { text, lines } = formatWithLines(content);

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
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: `请终审校对以下文件（${file}）：\n\n${text}` },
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
      const rawIssues: RawIssue[] = Array.isArray(parsed?.issues) ? parsed.issues : [];
      const issues = verifyIssues(file, lines, rawIssues);
      const usage = data?.usage || {};
      return {
        file,
        issues,
        prompt_tokens: Number(usage.prompt_tokens || 0),
        completion_tokens: Number(usage.completion_tokens || 0),
        cache_hit_tokens: Number(usage.prompt_cache_hit_tokens || 0),
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }
  throw new Error(`Failed on ${file}: ${String(lastErr)}`);
}

function collectFiles(args: string[]): string[] {
  const targets = args.filter((a) => !a.startsWith('--'));
  if (targets.length > 0) return targets;
  const files: string[] = [];
  for (const v of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    for (const f of readdirSync(`drafts/${v}`)
      .filter((x) => /-s\d+\.md$/.test(x))
      .sort()) {
      files.push(`drafts/${v}/${f}`);
    }
  }
  return files;
}

function writeReports(entries: Map<string, CacheEntry>, files: string[]) {
  const allIssues: VerifiedIssue[] = [];
  let promptTok = 0;
  let compTok = 0;
  let cacheHit = 0;

  for (const f of files) {
    const e = entries.get(f);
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
  // DeepSeek V3 approximate pricing: 0.2 RMB/M cache hit, 2 RMB/M cache miss, 3 RMB/M output
  const estRmb = (cacheHit * 0.2 + cacheMiss * 2.0 + compTok * 3.0) / 1_000_000;

  writeFileSync(
    OUT_JSON,
    JSON.stringify(
      {
        summary: {
          files_scanned: files.length,
          total_issues: allIssues.length,
          high: highCnt,
          med: medCnt,
          by_type: Object.fromEntries(byType),
          prompt_tokens: promptTok,
          cache_hit_tokens: cacheHit,
          completion_tokens: compTok,
          est_rmb: Number(estRmb.toFixed(3)),
        },
        issues: allIssues,
      },
      null,
      2
    ),
    'utf8'
  );

  const md: string[] = [];
  md.push('# 《河岳正气歌》全本 DeepSeek 语病精校报告\n');
  md.push(
    `- 扫描节数：**${files.length}** 节\n- 检出总计：**${allIssues.length}** 条（\`HIGH=${highCnt}\` / \`MED=${medCnt}\`）\n- 分类统计：${[...byType.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ${v}`)
      .join(' ｜ ')}\n- Token 消耗：输入 ${promptTok.toLocaleString()}（缓存命中 ${cacheHit.toLocaleString()}）｜ 输出 ${compTok.toLocaleString()} ｜ 约 **¥${estRmb.toFixed(2)}**\n`
  );

  for (const sev of ['HIGH', 'MED'] as const) {
    const sub = allIssues.filter((x) => x.severity === sev);
    md.push(`\n## ${sev === 'HIGH' ? '一、高优先级硬伤（HIGH）' : '二、中优先级顺句建议（MED）'}（${sub.length} 条）\n`);
    for (const it of sub) {
      md.push(
        `- **[${it.type}]** \`${it.file}:${it.line}\` — ${it.reason}\n  - 原文：「${it.quote}」\n  - 建议：「${it.suggestion}」`
      );
    }
  }
  writeFileSync(OUT_MD, md.join('\n') + '\n', 'utf8');

  console.log(
    `LLM_AUDIT_DONE files=${files.length} total=${allIssues.length} HIGH=${highCnt} MED=${medCnt} prompt=${promptTok} cache_hit=${cacheHit} completion=${compTok} est_rmb=${estRmb.toFixed(2)}`
  );
  for (const [k, v] of [...byType.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${v}`);
  }
}

async function main() {
  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY env var.');
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const fresh = args.includes('--fresh');
  const files = collectFiles(args);
  const isFullRun = args.filter((a) => !a.startsWith('--')).length === 0;

  mkdirSync('reports', { recursive: true });
  if (fresh && existsSync(CACHE_PATH)) unlinkSync(CACHE_PATH);

  const cache = new Map<string, CacheEntry>();
  if (isFullRun && existsSync(CACHE_PATH)) {
    for (const line of readFileSync(CACHE_PATH, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e: CacheEntry = JSON.parse(line);
        cache.set(e.file, e);
      } catch {}
    }
  }

  const todo = files.filter((f) => !cache.has(f));
  console.log(`START model=${MODEL} concurrency=${CONCURRENCY} total_files=${files.length} cached=${files.length - todo.length} todo=${todo.length}`);

  let done = files.length - todo.length;
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const i = nextIdx++;
      if (i >= todo.length) return;
      const f = todo[i];
      const entry = await auditOne(f);
      cache.set(f, entry);
      if (isFullRun) appendFileSync(CACHE_PATH, JSON.stringify(entry) + '\n', 'utf8');
      done++;
      if (done % 25 === 0 || done === files.length) {
        console.log(`PROGRESS ${done}/${files.length} (${f} -> ${entry.issues.length} issues)`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, todo.length)) }, () => worker()));

  if (isFullRun) {
    writeReports(cache, files);
  } else {
    for (const f of files) {
      const e = cache.get(f)!;
      console.log(`\n=== ${f} (${e.issues.length} issues, in=${e.prompt_tokens}, out=${e.completion_tokens}) ===`);
      for (const it of e.issues) {
        console.log(`  [${it.severity}/${it.type}] L${it.line} | ${it.reason}`);
        console.log(`    原: ${it.quote}`);
        console.log(`    改: ${it.suggestion}`);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
