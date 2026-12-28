#!/usr/bin/env bun
import fs from "fs";
import path from "path";

const API_KEY = process.env.DEEPSEEK_API_KEY;
if (!API_KEY) {
  console.error("Missing DEEPSEEK_API_KEY");
  process.exit(1);
}

const MODEL = process.env.DEEPSEEK_MODEL || "deepseek-flash";
const REASONING_EFFORT = process.env.REASONING_EFFORT || "high";
const CONCURRENCY = Number(process.env.CONCURRENCY || 30);
const FRESH = process.argv.includes("--fresh");
const CACHE_PATH = "reports/chapter-logic-cache.jsonl";
const REPORT_MD = "reports/chapter-logic-audit.md";
const REPORT_JSON = "reports/chapter-logic-audit.json";

interface Finding {
  section: string;
  line?: number;
  severity: "P0" | "P1";
  category:
    | "时间静止与延迟反应"
    | "伤情与肢体状态穿帮"
    | "道具衣着载具断链"
    | "环境更次与常识漏洞"
    | "认知与行为逻辑短路";
  quote: string;
  issue: string;
  suggestion: string;
}

interface ChapterResult {
  chapter: string;
  title: string;
  findings: Finding[];
  prompt_tokens: number;
  completion_tokens: number;
  model_used: string;
  error?: string;
}

const SYSTEM_PROMPT = `你是顶级长篇武侠小说《河岳正气歌》的冷眼逻辑审稿编辑（只看硬逻辑与常识连续性，不评文风修辞）。
你将通读一整回（含五个小节，每行已标行号 L1、L2...）。请以严苛但公正的挑刺读者视角，专门揪出以下 5 类【确凿硬伤】：

1. 【时间静止与延迟反应】：人物在逃亡、赶路、潜行、坐船、骑马数里乃至数十里期间形同静止——例如受了重伤却等船停了/进城了才开始止血包扎或吐血调息；同行一路默不作声到落脚才突然问出最紧要的问题；追兵已在门口或火已烧身却原地长篇叙旧。
2. 【伤情与肢体状态穿帮】：左臂/左肩受重创或动弹不得，却仍用左手发力、按左肩、攀爬或双持重兵；刚重伤失血/中寒毒，下一节无过渡就健步如飞或徒手翻高墙；伤口左右侧、部位、包扎状态跨节莫名变来变去或凭空消失。
3. 【道具衣着载具断链】：剑鞘已炸裂后文却「还剑入鞘」；严冬落水湿透衣衫一夜无火烤也毫无冻僵反应；手里/怀里/马鞍上的关键物件、马匹、船只凭空出现或消失；同一物件的材质、数量、封缄状态前后打架。
4. 【环境更次与常识漏洞】：黑夜无灯却看清远处人脸细节或小字；逃亡藏身时该避光却乱点火、或明明安全有条件却硬熬；昼夜更次、天气季节、行军里数与耗时明显自相矛盾；船舱/室内/马背动作违背基本物理常识。
5. 【认知与行为逻辑短路】：人物明明已亲眼见过/听过某事，后文却表现得毫不知情；或尚未获知信息却提前说出（全知透视）；或面对明摆着的简单合理选择视而不见，强行降智。

【严禁凑数与误报规则】：
- 传统金庸式武侠的内力、轻功、点穴、暗器合理艺术夸张，绝不是 bug，不要乱报！
- 绝不要报语病、用词、修辞、节奏快慢或主观写作建议！
- 只报有明确前后文对照、读者读到会明显出戏的硬逻辑裂缝：
  - P0：明显自相矛盾、物理/解剖不可能、跨节大穿帮、严重时间静止；
  - P1：较明显的常识疏漏、过渡缺失、小道具/伤情前后不一致。
- 如果本回逻辑严密没有硬伤，请直接返回 {"findings": []}，不要硬找！
- 每条 finding 的 quote 必须是原文中能直接搜到的短摘录（12-40字），并标明所属小节（如 ch01-s05）与大约行号。

必须严格输出合法 JSON（不要 Markdown 代码块外的多余文字）：
{
  "findings": [
    {
      "section": "chXX-s0Y",
      "line": 123,
      "severity": "P0",
      "category": "时间静止与延迟反应",
      "quote": "原文短摘录",
      "issue": "一句话讲清前后矛盾或常识漏洞在哪里",
      "suggestion": "最小成本修补方案"
    }
  ]
}`;

function collectChapters(): { file: string; chapter: string; vol: string }[] {
  const out: { file: string; chapter: string; vol: string }[] = [];
  for (const vol of ["vol1", "vol2", "vol3", "vol4", "vol5"]) {
    const dir = path.join("drafts", vol);
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^ch\d\d\.md$/.test(f))
      .sort();
    for (const f of files) {
      out.push({ file: path.join(dir, f), chapter: f.replace(".md", ""), vol });
    }
  }
  return out;
}

function buildNumberedChapter(vol: string, chapter: string): { title: string; text: string } {
  const chFile = path.join("drafts", vol, `${chapter}.md`);
  const chLines = fs.readFileSync(chFile, "utf8").split("\n");
  const title = (chLines[0] || "").replace(/^#\s*/, "").trim();

  const parts: string[] = [`# ${title}`];
  for (let s = 1; s <= 5; s++) {
    const secName = `${chapter}-s0${s}`;
    const secFile = path.join("drafts", vol, `${secName}.md`);
    if (!fs.existsSync(secFile)) continue;
    const lines = fs.readFileSync(secFile, "utf8").split("\n");
    parts.push(`\n=== [${secName}] ===`);
    lines.forEach((line, idx) => {
      if (line.trim()) {
        parts.push(`L${idx + 1}: ${line}`);
      }
    });
  }
  return { title, text: parts.join("\n") };
}

function parseJsonLoose(raw: string): { findings: Finding[] } {
  let cleaned = raw.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) cleaned = fence[1].trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) cleaned = cleaned.slice(first, last + 1);
  const parsed = JSON.parse(cleaned);
  if (!Array.isArray(parsed.findings)) return { findings: [] };
  return { findings: parsed.findings };
}

async function callDeepSeek(
  chapter: string,
  title: string,
  text: string
): Promise<ChapterResult> {
  const attempts: { model: string; effort?: string; timeoutMs: number }[] = [
    { model: MODEL, effort: REASONING_EFFORT, timeoutMs: 150_000 },
    { model: MODEL, effort: REASONING_EFFORT, timeoutMs: 150_000 },
    { model: MODEL, effort: "low", timeoutMs: 90_000 },
    { model: "deepseek-chat", timeoutMs: 90_000 },
  ];

  let lastErr = "";
  for (let a = 0; a < attempts.length; a++) {
    const cfg = attempts[a];
    try {
      const body: Record<string, unknown> = {
        model: cfg.model,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: `请通读以下整回正文（已按节拆分并标注各节行号），找出所有确凿的 P0/P1 硬逻辑漏洞并输出 JSON：\n\n${text}`,
          },
        ],
        response_format: { type: "json_object" },
        max_tokens: 8192,
      };
      if (cfg.effort) {
        body.reasoning_effort = cfg.effort;
      }
      const res = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });

      if (!res.ok) {
        const errTxt = await res.text();
        throw new Error(`HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
      }
      const data = (await res.json()) as any;
      const content = data?.choices?.[0]?.message?.content || "";
      const parsed = parseJsonLoose(content);
      return {
        chapter,
        title,
        findings: parsed.findings,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        model_used: cfg.effort ? `${cfg.model}(${cfg.effort})` : cfg.model,
      };
    } catch (e: any) {
      lastErr = String(e?.message || e);
      await new Promise((r) => setTimeout(r, 1500 * (a + 1)));
    }
  }

  return {
    chapter,
    title,
    findings: [],
    prompt_tokens: 0,
    completion_tokens: 0,
    model_used: "FAILED",
    error: lastErr,
  };
}

async function main() {
  const chapters = collectChapters();
  if (FRESH && fs.existsSync(CACHE_PATH)) {
    fs.unlinkSync(CACHE_PATH);
  }

  const cache = new Map<string, ChapterResult>();
  if (fs.existsSync(CACHE_PATH)) {
    for (const line of fs.readFileSync(CACHE_PATH, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line) as ChapterResult;
        if (!obj.error) cache.set(obj.chapter, obj);
      } catch {}
    }
  }

  const todo = chapters.filter((c) => !cache.has(c.chapter));
  console.log(
    `LOGIC_AUDIT_START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} total=${chapters.length} cached=${cache.size} todo=${todo.length}`
  );

  let done = 0;
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= todo.length) break;
      const item = todo[idx];
      const { title, text } = buildNumberedChapter(item.vol, item.chapter);
      const res = await callDeepSeek(item.chapter, title, text);
      cache.set(item.chapter, res);
      fs.appendFileSync(CACHE_PATH, JSON.stringify(res) + "\n", "utf8");
      done++;
      if (done % 10 === 0 || done === todo.length) {
        console.log(`PROGRESS ${done}/${todo.length} (${item.chapter}: ${res.findings.length} findings${res.error ? " ERR=" + res.error : ""})`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length || 1) }, worker));

  const results = chapters.map((c) => cache.get(c.chapter)!);
  let totalP0 = 0;
  let totalP1 = 0;
  let totalIn = 0;
  let totalOut = 0;
  let failed = 0;
  const byCat: Record<string, number> = {};

  for (const r of results) {
    totalIn += r.prompt_tokens || 0;
    totalOut += r.completion_tokens || 0;
    if (r.error) failed++;
    for (const f of r.findings) {
      if (f.severity === "P0") totalP0++;
      else totalP1++;
      byCat[f.category] = (byCat[f.category] || 0) + 1;
    }
  }

  fs.writeFileSync(
    REPORT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        model: `${MODEL}(${REASONING_EFFORT})`,
        chapters: results.length,
        failed,
        total_p0: totalP0,
        total_p1: totalP1,
        by_category: byCat,
        results,
      },
      null,
      2
    ),
    "utf8"
  );

  const md: string[] = [];
  md.push(`# 《河岳正气歌》全书 60 回深层逻辑与常识连续性审计报告`);
  md.push("");
  md.push(`- 模型：\`${MODEL}\`（\`reasoning_effort=${REASONING_EFFORT}\`）`);
  md.push(`- 覆盖范围：全书 60 回（300 节），失败回次：${failed}`);
  md.push(`- 检出统计：**P0 严重硬伤 ${totalP0} 处**，**P1 明显瑕疵 ${totalP1} 处**，合计 **${totalP0 + totalP1} 处**`);
  md.push(
    `- 分类分布：` +
      Object.entries(byCat)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k} ${v}`)
        .join(" / ")
  );
  md.push("");

  md.push(`## 一、P0 严重硬伤总表（${totalP0} 处）`);
  md.push("");
  for (const r of results) {
    const p0s = r.findings.filter((f) => f.severity === "P0");
    if (!p0s.length) continue;
    md.push(`### ${r.chapter} ${r.title}`);
    for (const f of p0s) {
      md.push(`- **[${f.category}]** \`${f.section}${f.line ? `:L${f.line}` : ""}\``);
      md.push(`  - 原文：「${f.quote}」`);
      md.push(`  - 问题：${f.issue}`);
      md.push(`  - 建议：${f.suggestion}`);
    }
    md.push("");
  }

  md.push(`## 二、P1 明显瑕疵总表（${totalP1} 处）`);
  md.push("");
  for (const r of results) {
    const p1s = r.findings.filter((f) => f.severity === "P1");
    if (!p1s.length) continue;
    md.push(`### ${r.chapter} ${r.title}`);
    for (const f of p1s) {
      md.push(`- **[${f.category}]** \`${f.section}${f.line ? `:L${f.line}` : ""}\``);
      md.push(`  - 原文：「${f.quote}」`);
      md.push(`  - 问题：${f.issue}`);
      md.push(`  - 建议：${f.suggestion}`);
    }
    md.push("");
  }

  fs.writeFileSync(REPORT_MD, md.join("\n"), "utf8");
  const estRmb = ((totalIn / 1e6) * 0.5 + (totalOut / 1e6) * 2.0).toFixed(2);
  console.log(
    `LOGIC_AUDIT_DONE chapters=${results.length} failed=${failed} P0=${totalP0} P1=${totalP1} total=${totalP0 + totalP1} in_tok=${totalIn} out_tok=${totalOut} est_rmb=${estRmb}`
  );
}

main();
