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
const CACHE_PATH = "reports/extras-ellipsis-cache.jsonl";
const REPORT_JSON = "reports/extras-ellipsis-audit.json";
const REPORT_MD = "reports/extras-ellipsis-audit.md";

interface ExtraFinding {
  section: string;
  line?: number;
  severity: "P0" | "P1";
  type: "多余龙套可删" | "多龙套可合并" | "工具人台词臃肿";
  characters: string[];
  issue: string;
  suggestion: string;
}

interface EllipsisFinding {
  section: string;
  line?: number;
  repeated_noun: string;
  quote: string;
  suggestion: string;
}

interface ChapterAudit {
  chapter: string;
  title: string;
  extras: ExtraFinding[];
  ellipsis: EllipsisFinding[];
  prompt_tokens: number;
  completion_tokens: number;
  error?: string;
}

const SYSTEM_PROMPT = `你是顶级金庸武侠小说冷眼总编，专门审读《河岳正气歌》一整回（5 节），只查以下两类结构与笔法冗余：

### 一、龙套角色出场必要性与「收紧开口戏份」（extras）
注意：**背景龙套的人数可以多**（茶寮坐五六个船工、码头挤几十个脚夫、官兵来十几个，这样才有江湖烟火气），但**开口说话、贴独立外貌标签、轮流分摊台词的龙套必须极少**！专门揪出以下 3 类角色臃肿：
1. **多余煽情/过场龙套可删**：为了凑悲情或凑氛围临时硬塞进来、对主线零推动、后续再无下文的过场人物（例如茶寮灶后硬加一个发烧小娃、路边硬插一个只哭两句的孤寡/乞童/闲汉）。
2. **多龙套轮流开口可合并戏份**：同一场茶肆、酒铺、码头、街口、官兵或江湖群戏中，明明 1-2 个发言龙套就能把情报/冲突演透，却硬给 3-5 个脸谱龙套（如「瘦汉」「缺耳汉」「圆脸船工」「胖牙客」「瘦牙客」「老牙客」）各自贴外貌标签并你一言我一语轮流捧哏报情报；应保留人群背景，把开口台词收束合并到 1-2 个有记忆点的龙套身上，其余作沉默背景。
3. **无名小头目/副手台词分散**：同一拨官兵/护卫/盐兵/帮众里分出多个无必要开口的小兵、副手抢戏，可合并给领头一人。

*重要限制*：绝不要建议删减或合并任何**跨回反复登场的核心/重要配角**（如周衡、沈荇、耿山、韩青槐、严修明、宋致远、贺重、严筠、卢怀安、赵元朗、崔伯谦、林子敬、祝烈、陈不归、明觉、樊轻舟、许明昭、甘大成、甘二成、陆大娘、焦怀远、郑思肖、冯守拙、吴守仓、张大河、阿思兰、巴图、沙无尘、阿鲁浑、桑吉、萧铁衣、高承业、白景文、阿兰、李孟、王奎、董彪、郭壮等）。只针对一次性过场龙套、群演群像！

### 二、同句/邻句名词重复、未用「承前省略」（ellipsis）
中文白描（尤其金庸笔法）最讲究「承前省略」：同一个具体名词（如「青团」「茶碗」「铁剑」「弯刀」「木箱」「铁匣」「包袱」「烧饼」「宝钞」「草鞋」「大枪」「马车」「火把」「门帘」等）在**同一句或紧邻的两句内重复出现 3 次及以上**，读起来极其啰嗦。其实第一次点明后，后面直接省略或用「那只/其余/它/此物」即可。
- 只挑最扎眼的同句/邻句高频名词复读（同句或相邻2句内同一名词出现 ≥3 次），给出原文摘录与「承前省略」精简改写！

### 防注水原则
- 如果本回龙套精炼无多余、且无明显同句名词复读，直接返回空数组，绝不硬凑！
- 每回 extras 最多挑最扎眼的 0-5 条，ellipsis 最多挑最扎眼的 0-6 条。

严格输出合法 JSON：
{
  "extras": [
    {
      "section": "chXX-s0Y",
      "line": 12,
      "severity": "P0",
      "type": "多龙套可合并",
      "characters": ["瘦高船夫", "缺耳汉子", "圆脸船工"],
      "issue": "茶寮里五名船工轮流捧哏报封港情报，角色过多稀释焦点",
      "suggestion": "合并为白发老纤夫与一名暴脾气瘦汉二人，其余作沉默背景"
    }
  ],
  "ellipsis": [
    {
      "section": "chXX-s0Y",
      "line": 47,
      "repeated_noun": "青团",
      "quote": "原文15-60字摘录",
      "suggestion": "承前省略后的简净改写"
    }
  ]
}`;

function collectChapters(): { chapter: string; vol: string }[] {
  const out: { chapter: string; vol: string }[] = [];
  for (const vol of ["vol1", "vol2", "vol3", "vol4", "vol5"]) {
    const dir = path.join("drafts", vol);
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^ch\d\d\.md$/.test(f))
      .sort();
    for (const f of files) out.push({ chapter: f.replace(".md", ""), vol });
  }
  return out;
}

function buildNumberedChapter(vol: string, chapter: string): { title: string; text: string } {
  const chFile = path.join("drafts", vol, `${chapter}.md`);
  const title = (fs.readFileSync(chFile, "utf8").split("\n")[0] || "").replace(/^#\s*/, "").trim();
  const parts: string[] = [`# ${title}`];
  for (let s = 1; s <= 5; s++) {
    const secName = `${chapter}-s0${s}`;
    const secFile = path.join("drafts", vol, `${secName}.md`);
    if (!fs.existsSync(secFile)) continue;
    parts.push(`\n=== [${secName}] ===`);
    fs.readFileSync(secFile, "utf8")
      .split("\n")
      .forEach((line, idx) => {
        if (line.trim()) parts.push(`L${idx + 1}: ${line}`);
      });
  }
  return { title, text: parts.join("\n") };
}

function parseJsonLoose(raw: string): { extras: ExtraFinding[]; ellipsis: EllipsisFinding[] } {
  let cleaned = raw.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) cleaned = fence[1].trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) cleaned = cleaned.slice(first, last + 1);
  const parsed = JSON.parse(cleaned);
  return {
    extras: Array.isArray(parsed.extras) ? parsed.extras : [],
    ellipsis: Array.isArray(parsed.ellipsis) ? parsed.ellipsis : [],
  };
}

async function callDeepSeek(chapter: string, title: string, text: string): Promise<ChapterAudit> {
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
          { role: "user", content: `请通读以下整回正文，输出龙套合并/删减与同句名词承前省略审计 JSON：\n\n${text}` },
        ],
        response_format: { type: "json_object" },
        max_tokens: 8192,
      };
      if (cfg.effort) body.reasoning_effort = cfg.effort;

      const res = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as any;
      const content = data?.choices?.[0]?.message?.content || "";
      const parsed = parseJsonLoose(content);
      return {
        chapter,
        title,
        extras: parsed.extras,
        ellipsis: parsed.ellipsis,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
      };
    } catch (e: any) {
      lastErr = String(e?.message || e);
      await new Promise((r) => setTimeout(r, 1500 * (a + 1)));
    }
  }
  return {
    chapter,
    title,
    extras: [],
    ellipsis: [],
    prompt_tokens: 0,
    completion_tokens: 0,
    error: lastErr,
  };
}

async function main() {
  const chapters = collectChapters();
  if (FRESH && fs.existsSync(CACHE_PATH)) fs.unlinkSync(CACHE_PATH);

  const cache = new Map<string, ChapterAudit>();
  if (fs.existsSync(CACHE_PATH)) {
    for (const line of fs.readFileSync(CACHE_PATH, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line) as ChapterAudit;
        if (!obj.error) cache.set(obj.chapter, obj);
      } catch {}
    }
  }

  const todo = chapters.filter((c) => !cache.has(c.chapter));
  console.log(`EXTRAS_ELLIPSIS_START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} total=${chapters.length} cached=${cache.size} todo=${todo.length}`);

  let done = 0;
  let nextIdx = 0;
  async function worker() {
    while (true) {
      const i = nextIdx++;
      if (i >= todo.length) break;
      const c = todo[i];
      const { title, text } = buildNumberedChapter(c.vol, c.chapter);
      const res = await callDeepSeek(c.chapter, title, text);
      cache.set(c.chapter, res);
      fs.appendFileSync(CACHE_PATH, JSON.stringify(res) + "\n", "utf8");
      done++;
      if (done % 10 === 0 || done === todo.length) {
        console.log(`PROGRESS ${done}/${todo.length} (${c.chapter}: extras=${res.extras.length}, ellipsis=${res.ellipsis.length}${res.error ? " ERR=" + res.error : ""})`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length || 1) }, worker));

  const results = chapters.map((c) => cache.get(c.chapter)!);
  let failed = 0, totalExtras = 0, p0Extras = 0, totalEllipsis = 0, totalIn = 0, totalOut = 0;
  for (const r of results) {
    if (r.error) failed++;
    totalExtras += r.extras.length;
    p0Extras += r.extras.filter((e) => e.severity === "P0").length;
    totalEllipsis += r.ellipsis.length;
    totalIn += r.prompt_tokens || 0;
    totalOut += r.completion_tokens || 0;
  }

  fs.writeFileSync(
    REPORT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        model: `${MODEL}(${REASONING_EFFORT})`,
        chapters: results.length,
        failed,
        total_extras: totalExtras,
        p0_extras: p0Extras,
        total_ellipsis: totalEllipsis,
        results,
      },
      null,
      2
    ),
    "utf8"
  );

  const md: string[] = [];
  md.push(`# 《河岳正气歌》全书 60 回「龙套角色精简合并 ＋ 名词承前省略」专项审计报告`);
  md.push("");
  md.push(`- 模型：\`${MODEL}\`（\`reasoning_effort=${REASONING_EFFORT}\`），失败回次：${failed}`);
  md.push(`- 检出统计：龙套精简/合并 **${totalExtras} 处**（其中 P0 严重臃肿 **${p0Extras} 处**），同句/邻句名词重复可承前省略 **${totalEllipsis} 处**`);
  md.push("");
  md.push(`## 一、龙套角色删减与合并建议（${totalExtras} 处）`);
  md.push("");
  for (const r of results) {
    if (!r.extras.length) continue;
    md.push(`### ${r.chapter} ${r.title}`);
    for (const e of r.extras) {
      md.push(`- **[${e.severity} · ${e.type}]** \`${e.section}${e.line ? `:L${e.line}` : ""}\` ｜ 涉及：${(e.characters || []).join("、")}`);
      md.push(`  - 问题：${e.issue}`);
      md.push(`  - 建议：${e.suggestion}`);
    }
    md.push("");
  }

  md.push(`## 二、同句/邻句名词重复（宜用「承前省略」，${totalEllipsis} 处）`);
  md.push("");
  for (const r of results) {
    if (!r.ellipsis.length) continue;
    md.push(`### ${r.chapter} ${r.title}`);
    for (const el of r.ellipsis) {
      md.push(`- **[重复词：「${el.repeated_noun}」]** \`${el.section}${el.line ? `:L${el.line}` : ""}\``);
      md.push(`  - 原文：「${el.quote}」`);
      md.push(`  - 省略改写：${el.suggestion}`);
    }
    md.push("");
  }

  fs.writeFileSync(REPORT_MD, md.join("\n"), "utf8");
  if (failed === 0 && fs.existsSync(CACHE_PATH)) fs.unlinkSync(CACHE_PATH);
  const estRmb = ((totalIn / 1e6) * 0.5 + (totalOut / 1e6) * 2.0).toFixed(2);
  console.log(`EXTRAS_ELLIPSIS_DONE chapters=${results.length} failed=${failed} extras=${totalExtras}(P0=${p0Extras}) ellipsis=${totalEllipsis} est_rmb=${estRmb}`);
}

main();
