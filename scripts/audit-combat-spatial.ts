#!/usr/bin/env bun
/**
 * 《河岳正气歌》全本武打场面「3D 物理空间与动作连续性」DeepSeek 并发审查脚本
 *
 * 自动筛选含实战打斗的分节（或手动指定文件），使用 deepseek-flash（reasoning_effort=high）
 * 逐节构建 3D 平面图与人物朝向矢量，专查：
 *   1. 相对/相反站位反转与东南西北方位漂移
 *   2. 左右手、持械、伤势与受击部位物理矛盾
 *   3. 场景障碍物/建筑/火海/车船凭空长出、瞬移或穿模
 *   4. 招数回合数倒退、人数/兵器突变
 *   5. 高度/距离/力学受力方向违背物理常识
 *
 * 用法：
 *   DEEPSEEK_API_KEY=sk-... bun scripts/audit-combat-spatial.ts drafts/vol1/ch01-s04.md
 *   DEEPSEEK_API_KEY=sk-... bun scripts/audit-combat-spatial.ts --fresh
 */
import { readdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, unlinkSync } from 'fs';

interface SpatialIssue {
  line: number;
  end_line?: number;
  type: '站位方位反转' | '左右手与伤势矛盾' | '场景穿模瞬移' | '力学与物理违常' | '回合人数道具突变';
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
  fix_hint: string;
}

interface VerifiedSpatialIssue extends SpatialIssue {
  file: string;
}

interface CacheEntry {
  file: string;
  issues: VerifiedSpatialIssue[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '30', 10));
const CACHE_PATH = 'reports/combat-spatial-cache.jsonl';
const OUT_JSON = 'reports/combat-spatial-audit.json';
const OUT_MD = 'reports/combat-spatial-audit.md';

const SYSTEM_PROMPT = `你是传统武侠长篇《河岳正气歌》的「邵氏武打动作指导 ＋ 3D 物理空间连续性审校官」。
阅读给定的一节武打正文时，请你**先在脑中画出精确的 3D 场景平面图（东西南北、高低地形、门墙柱廊、火区水面、车船障碍）与每位交手人物的朝向矢量、左右手所持兵刃与伤势状态**，然后严格按物理与空间逻辑逐行核查，**只报真正成立的硬伤（宁缺毋滥，没有真硬伤就返回空数组）**。

【专查以下 5 类武打物理与空间硬伤】
1. 站位方位反转：
   - 两人原本「A北B南」或「A西B东」相对，中途未交代绕位却莫名南北/东西对调；
   - 或写了「斜旋半圈（转180°）」变成背对，紧接着又写「横挡胸前硬接」或「向后飘飞」落到反方向；
   - 或前后左右与东西南北方位几何打架（例如南门与东廊成直角，却写成「前有南门、后有东廊」）。
2. 左右手与伤势矛盾：
   - 两人面对面站立时，甲的右手正对乙的左侧、甲的左手正对乙的右侧；若出现不合几何的跨手受击或无过渡的部位瞬变（如右爪直掏心窝，碰鞘瞬间无过渡变成掌印左肩琵琶骨）；
   - 刚写明左肩/右腕重伤废掉、手里还持着沉重兵器或挟着物事，紧接着又拿这只废手/满手去拉人、接暗器或双手使力而未交代换手/丢械。
3. 场景穿模瞬移：
   - 露天开阔地凭空长出廊柱；人物或兵刃隔着封闭船篷、高墙、人群直接丢物或击中；
   - 前文已烧成丈余火海的走廊，后文又写士兵站进去封路或人物轻松绕过；
   - 未交代跨距移动便从东侧瞬移到西墙。
4. 力学与物理违常：
   - 受力飞退方向与出招方向相反；
   - 高墙/悬崖无借力落差描写、跨数丈远一招斩中咽喉、水底/马背/窄桥上做出违背支点力学的动作。
5. 回合人数道具突变：
   - 刚写「拆了十五六合」，后句倒退成「拆到第十三合」；
   - 交手人数、所剩箭矢/护卫数、兵刃款式（单刀变长剑、空手变持鞘等）前后突变对不上。

【严格豁免（严禁误报）】
- 本书系传统武侠（金庸写实高武，非仙侠），高手轻功纵跃丈余、内劲震裂青砖、借势卸力属正常武侠设定，**不要**拿牛顿力学吹毛求疵武侠轻功与内力。
- 正常的古白话略写、剪辑切镜（如明确用「* * *」换场）不算瞬移。
- 绝不报文字语病或文风问题——本轮**只查空间、站位、方位、左右手、伤势、道具、回合数等物理连续性**！

【分级标准】
- HIGH：读者一细想就会明显卡壳的硬空间穿帮（南北/东西站位反转、火海站人、废手提人、穿模丢物、回合/人数硬撞、受力方向完全反了）。
- MED：方位或左右手衔接交代略含糊、容易引起读者空间困惑，补半句过渡即可彻底严实。

【输出格式】
严格只输出合法 JSON 对象：
{
  "issues": [
    {
      "line": 问题首次暴露的行号整数(对应 L数字),
      "end_line": 相关冲突另一处的行号整数(可选),
      "type": "站位方位反转" | "左右手与伤势矛盾" | "场景穿模瞬移" | "力学与物理违常" | "回合人数道具突变",
      "severity": "HIGH" | "MED",
      "quote": "原文该行中逐字照抄的片段（10~45字，必须在原文精确存在）",
      "reason": "讲清3D空间/左右手/力学究竟哪里打架（40字以内）",
      "fix_hint": "一句话给出不改大剧情的最小走位修补方案"
    }
  ]
}
全节空间与物理逻辑自洽时返回 {"issues": []}。`;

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

function verifyIssues(file: string, lines: string[], rawIssues: SpatialIssue[]): VerifiedSpatialIssue[] {
  const out: VerifiedSpatialIssue[] = [];
  const seen = new Set<string>();
  for (const it of rawIssues) {
    if (!it || typeof it.quote !== 'string' || !it.quote.trim()) continue;
    const q = it.quote.trim();
    let matchedLine = -1;
    const hint = Number(it.line) || 1;
    for (const ln of [hint, hint - 1, hint + 1, hint - 2, hint + 2, hint - 3, hint + 3]) {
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
    if (matchedLine === -1) continue;
    const key = `${matchedLine}:${q}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      file,
      line: matchedLine,
      end_line: it.end_line,
      type: it.type || '站位方位反转',
      severity: it.severity === 'HIGH' ? 'HIGH' : 'MED',
      quote: q,
      reason: String(it.reason || '').trim(),
      fix_hint: String(it.fix_hint || '').trim(),
    });
  }
  return out;
}

async function auditOne(file: string): Promise<CacheEntry> {
  const content = readFileSync(file, 'utf8');
  const { text, lines } = formatWithLines(content);

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(120_000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          model: MODEL,
          ...(REASONING_EFFORT !== 'none' ? { reasoning_effort: REASONING_EFFORT } : {}),
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: `请以3D动作指导视角审查以下武打章节（${file}）：\n\n${text}` },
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
      const rawIssues: SpatialIssue[] = Array.isArray(parsed?.issues) ? parsed.issues : [];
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

function collectCombatFiles(args: string[]): string[] {
  const targets = args.filter((a) => !a.startsWith('--'));
  if (targets.length > 0) return targets;
  const files: string[] = [];
  for (const v of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    for (const f of readdirSync(`drafts/${v}`)
      .filter((x) => /-s\d+\.md$/.test(x))
      .sort()) {
      const p = `drafts/${v}/${f}`;
      const txt = readFileSync(p, 'utf8');
      const hits = (
        txt.match(
          /劈|刺|横扫|斜削|砸落|硬架|磕偏|出鞘|挺枪|挥刀|拍落|一爪|铁杵|双锏|弯刀|硬弩|长矛|拆了|数合|十余合|激战|恶战|交手/g
        ) || []
      ).length;
      if (hits >= 8) files.push(p);
    }
  }
  return files;
}

function writeReports(entries: Map<string, CacheEntry>, files: string[]) {
  const allIssues: VerifiedSpatialIssue[] = [];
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
  const estRmb = (cacheHit * 0.2 + cacheMiss * 2.0 + compTok * 3.0) / 1_000_000;

  writeFileSync(
    OUT_JSON,
    JSON.stringify(
      {
        summary: {
          combat_files_scanned: files.length,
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
  md.push('# 《河岳正气歌》全本武打场面 3D 物理空间连续性审查报告\n');
  md.push(
    `- 审查武打节数：**${files.length}** 节\n- 检出总计：**${allIssues.length}** 条（\`HIGH=${highCnt}\` / \`MED=${medCnt}\`）\n- 分类统计：${[...byType.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ${v}`)
      .join(' ｜ ')}\n- Token 消耗：输入 ${promptTok.toLocaleString()}（缓存命中 ${cacheHit.toLocaleString()}）｜ 输出 ${compTok.toLocaleString()} ｜ 约 **¥${estRmb.toFixed(2)}**\n`
  );

  for (const sev of ['HIGH', 'MED'] as const) {
    const sub = allIssues.filter((x) => x.severity === sev);
    md.push(`\n## ${sev === 'HIGH' ? '一、高优先级空间硬伤（HIGH）' : '二、中优先级走位细化（MED）'}（${sub.length} 条）\n`);
    for (const it of sub) {
      const lnStr = it.end_line && it.end_line !== it.line ? `L${it.line}–L${it.end_line}` : `L${it.line}`;
      md.push(
        `- **[${it.type}]** \`${it.file}:${lnStr}\` — ${it.reason}\n  - 原文：「${it.quote}」\n  - 修法：${it.fix_hint}`
      );
    }
  }
  writeFileSync(OUT_MD, md.join('\n') + '\n', 'utf8');

  console.log(
    `COMBAT_AUDIT_DONE files=${files.length} total=${allIssues.length} HIGH=${highCnt} MED=${medCnt} prompt=${promptTok} cache_hit=${cacheHit} completion=${compTok} est_rmb=${estRmb.toFixed(2)}`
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
  const files = collectCombatFiles(args);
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
  console.log(`START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} combat_files=${files.length} cached=${files.length - todo.length} todo=${todo.length}`);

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
      if (done % 20 === 0 || done === files.length) {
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
        console.log(`    修: ${it.fix_hint}`);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
