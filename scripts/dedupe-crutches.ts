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
const CACHE_PATH = "reports/crutches-dedupe-cache.jsonl";
const REPORT_PATH = "reports/crutches-dedupe-applied.json";

interface Rule {
  label: string;
  re: RegExp;
  threshold: number;
  guidance: string;
}

const RULES: Rule[] = [
  // Global AI-signature crutches (trigger at >=1 per section)
  { label: "橘红", re: /橘红/g, threshold: 1, guidance: "全书过多，尽量换作暗红/赤红/红光/火光/暖红或删去色号" },
  { label: "干爽", re: /干爽/g, threshold: 1, guidance: "全书过多，尽量换作干燥/干洁/干处/干草/洁净/清爽" },
  { label: "清越", re: /清越/g, threshold: 1, guidance: "全书过多，换作清亮/悠长/铮鸣/脆响/剑吟" },
  { label: "话音未落/刚落/落地", re: /话音未落|话音刚落|话音落地/g, threshold: 1, guidance: "全书162次，尽量直接切动作或换作「刚说到这里」「才吐出这句」「语声未绝」" },
  { label: "纹丝不动", re: /纹丝不动/g, threshold: 1, guidance: "全书57次，尽量换作屹立不动/一动不动/立在原地/稳住身形/不挪半步" },
  { label: "悄无声息", re: /悄无声息/g, threshold: 1, guidance: "全书50次，尽量换作无声无息/轻手轻脚/默然/不发一声" },
  { label: "沙沙作响/咯吱作响", re: /沙沙作响|咯吱作响/g, threshold: 1, guidance: "换作沙沙轻响/簌簌响/发出轻响/微响或删去" },
  { label: "居高临下", re: /居高临下/g, threshold: 1, guidance: "换作俯瞰/自上而下/高踞其上/俯视" },
  { label: "不疾不徐/不紧不慢/慢条斯理", re: /不疾不徐|不紧不慢|慢条斯理/g, threshold: 1, guidance: "换作从容/徐徐/不慌不忙/缓步/悠然" },
  { label: "六大AABB叠词", re: /清清楚楚|端端正正|干干净净|结结实实|严严实实|跌跌撞撞/g, threshold: 2, guidance: "同节不要堆叠AABB，改用简净二字词（如分明/齐整/尽数/实实/紧严/踉跄）" },
  // 2-char and 4-char density spikes (trigger when repeated in the same section)
  { label: "反手", re: /反手/g, threshold: 2, guidance: "全书288次，同节最多留1处，其余换作回手/抬手/顺臂/抄起/直接写动作" },
  { label: "深吸一口/吐出一口", re: /深吸一口|吐出一口|长吐一口|一口浊气/g, threshold: 2, guidance: "同节最多留1处，删去机械深呼吸动作" },
  { label: "咬紧牙关", re: /咬紧牙关/g, threshold: 2, guidance: "同节最多留1处，换作咬牙/牙关紧咬/强忍剧痛" },
  { label: "利落", re: /利落/g, threshold: 2, guidance: "同节最多留1处，换作麻利/干脆/爽快/迅疾" },
  { label: "粗糙", re: /粗糙/g, threshold: 2, guidance: "同节最多留1处，换作粗硬/老茧/粗布/毛糙或删定语" },
  { label: "斜斜", re: /斜斜/g, threshold: 2, guidance: "同节最多留1处，换作斜里/侧身/横斜/斜削" },
  { label: "沉稳", re: /沉稳/g, threshold: 2, guidance: "同节最多留1处，换作稳重/从容/沉静/踏实" },
  { label: "昏黄", re: /昏黄/g, threshold: 2, guidance: "同节最多留1处，换作微黄/暗淡/豆大灯火/昏暗" },
  { label: "刹那", re: /刹那/g, threshold: 2, guidance: "同节最多留1处，换作转眼/弹指间/刚一/便在此时" },
  { label: "牢牢", re: /牢牢/g, threshold: 2, guidance: "同节最多留1处，换作紧扣/死按/扣实/紧攥" },
  { label: "急促", re: /急促/g, threshold: 2, guidance: "同节最多留1处，换作紧促/疾骤/连串/越发急" },
  { label: "滚烫", re: /滚烫/g, threshold: 2, guidance: "同节最多留1处，换作烫手/炙热/发烫/滚热" },
  { label: "湿滑", re: /湿滑/g, threshold: 2, guidance: "同节最多留1处，换作溜滑/沾水/泥滑/发滑" },
  { label: "诡异/诡奇/刁钻", re: /诡异|诡奇|刁钻/g, threshold: 2, guidance: "同节最多留1处，改写具体招式角度或奇变" },
  { label: "冰冷/冰凉", re: /冰冷|冰凉/g, threshold: 3, guidance: "同节冷感词过密，压至1-2处，换作寒凉/冷硬/沁凉或删定语" },
  { label: "漆黑/乌黑/雪亮", re: /漆黑|乌黑|雪亮/g, threshold: 3, guidance: "同节色光词过密，压至1-2处，换作墨黑/暗沉/明晃晃/寒光或删定语" },
  { label: "沉重", re: /沉重/g, threshold: 3, guidance: "同节最多留1处，换作沉甸甸/发沉/笨重/压手" },
  { label: "指尖", re: /指尖/g, threshold: 3, guidance: "同节最多留1处，换作手指/五指/拇指/手掌" },
  { label: "足尖/脚尖", re: /足尖|脚尖/g, threshold: 3, guidance: "同节最多留1处，换作双足/脚跟/靴底/踏地" },
  { label: "一声X响(拟声扎堆)", re: /一声(?:闷响|脆响|轻响|清越|沉闷|清脆)|两声脆响/g, threshold: 3, guidance: "同节拟声结构过密，压掉半数，直接写器物撞击/动作结果" },
  { label: "立时/随即/此刻/片刻/转眼/方才", re: /立时|随即|此刻|片刻|转眼|方才/g, threshold: 7, guidance: "同节时间连接词过密，压掉2-3处，让句子直接衔接更利落" },
];

const BANNED_PATTERNS: RegExp[] = [
  /[锤捶]/,
  /暗桩|暗礁|礁石|暗夜|暗哨|暗记|暗沟|暗槽|暗影|暗芒|暗劲/,
  /雪刃|冷芒|兀自|颔首|兵卡|眼底|皮笑肉不笑|那厮|算盘|蓦地一紧|指腹|稳稳/,
  /霎时|瞬间|素手|纤手|一丝|一抹|一缕|暴喝|暴吼|暴涨|暴突|暴凸|暴起|暴燃/,
  /排山倒海|泰山压顶|魂飞天外|魂飞魄散|亡魂皆冒|电光石火|鸦雀无声|面无人色/,
  /目眦欲裂|心胆俱裂|赫然|犹自|斑驳|细碎|硬生生|狞笑|横肉|虎目|虎躯/,
  /视线|本能|动脉|肺叶|压迫感|与此同时|毫秒|抛物线|潋滟|满打满算|十指紧扣|十指轻扣|小额/,
  /并非|并不|反倒|非但|岂不是|这就是说/,
  /指节泛白|指节发白|指节一紧|心头一紧/,
  /[（()）]/,
];

const KINSHIP_OUTSIDE_Q = /(?:师父|恩师|师叔|师兄|师弟|师妹|师姐|师娘|义父|先山长)/;
const SOFT_ADV_RE = /微微|略略|轻轻|淡淡|隐隐|缓缓|悄悄|慢慢/g;
const STRONG_ADV_RE = /猛地|狠狠|死死/g;

interface Replacement {
  line: number;
  label: string;
  old_text: string;
  new_text: string;
}

interface FileResult {
  file: string;
  replacements: Replacement[];
  prompt_tokens: number;
  completion_tokens: number;
  error?: string;
}

function collectSections(): string[] {
  const out: string[] = [];
  for (const vol of ["vol1", "vol2", "vol3", "vol4", "vol5"]) {
    const dir = path.join("drafts", vol);
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^ch\d\d-s0\d\.md$/.test(f))
      .sort();
    for (const f of files) out.push(path.join(dir, f));
  }
  return out;
}

function stripQuotes(s: string): string {
  return s.replace(/「[^」]*」/g, "").replace(/『[^』]*』/g, "");
}

function countChar(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

function countRe(s: string, re: RegExp): number {
  return (s.match(re) || []).length;
}

const SYSTEM_PROMPT = `你是传统金庸武侠小说《河岳正气歌》的顶级文字精修编辑，专门清理本节中超标的高频口癖与扎堆套词（含二字与四字高频词：橘红、干爽、清越、话音未落/刚落、反手、纹丝不动、悄无声息、六大AABB叠词、利落、粗糙、斜斜、沉稳、昏黄、刹那、牢牢、急促、滚烫、湿滑、深吸/吐气、咬紧牙关、以及同节扎堆的拟声词和冷热色光词）。

【必须死守的 3.0 红线铁律】：
1. **绝不修改「左」「右」二字**，绝不改变方位、伤侧、动作逻辑与人物姓名；
2. **绝不新增任何软副词双叠**（避免在同一句内出现两个 微微/略略/轻轻/淡淡/隐隐/缓缓/悄悄/慢慢），**绝不新增 猛地/狠狠/死死/登时/冷笑/顺手/顺势/被/叫**；
3. **绝不引入任何 3.0 封禁词**：严禁 锤/捶、暗xx（暗夜/暗哨/暗记/暗沟/暗影/暗劲等）、雪刃、冷芒、兀自、颔首、眼底、指腹、稳稳、指节泛白/发白/一紧、心头一紧、霎时、瞬间、素手、一丝/一抹/一缕、暴喝/暴起、赫然、犹自、斑驳、细碎、硬生生、狞笑、横肉、虎目/虎躯、视线、本能、并非/并不/反倒/非但、括号（）；
4. **不在引号外加感叹号或辈分称谓（师父/师兄等）**，保持直角引号配对，不拉长句子，只改旁白不随意改动人物对话；
5. **改法以金庸白描为准**：很多时候直接删去冗余修饰语（如「反手」→直接写动词、「话音未落，」→直接切动作、「橘红火光」→「火光」），比生造同义词更干净传神！

严格输出合法 JSON（每条 old_text 为 8–35 字唯一原文短片段）：
{"replacements": [{"line": 12, "label": "橘红", "old_text": "原句短片段", "new_text": "精炼后片段"}]}`;

function parseJsonLoose(raw: string): Replacement[] {
  let cleaned = raw.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) cleaned = fence[1].trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) cleaned = cleaned.slice(first, last + 1);
  const parsed = JSON.parse(cleaned);
  return Array.isArray(parsed.replacements) ? parsed.replacements : [];
}

async function callDeepSeek(file: string, text: string, hitSummary: string[]): Promise<FileResult> {
  const attempts: { model: string; effort?: string; timeoutMs: number }[] = [
    { model: MODEL, effort: REASONING_EFFORT, timeoutMs: 120_000 },
    { model: MODEL, effort: REASONING_EFFORT, timeoutMs: 120_000 },
    { model: MODEL, effort: "low", timeoutMs: 75_000 },
    { model: "deepseek-chat", timeoutMs: 75_000 },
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
            content: `当前文件：${file}\n本节超标高频词清单：\n${hitSummary.join("\n")}\n\n请审读正文，按规则精准精简压降并输出 JSON：\n\n${text}`,
          },
        ],
        response_format: { type: "json_object" },
        max_tokens: 4096,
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
      return {
        file,
        replacements: parseJsonLoose(content),
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
      };
    } catch (e: any) {
      lastErr = String(e?.message || e);
      await new Promise((r) => setTimeout(r, 1200 * (a + 1)));
    }
  }
  return { file, replacements: [], prompt_tokens: 0, completion_tokens: 0, error: lastErr };
}

function hasSoftAdvDouble(line: string): boolean {
  const sents = stripQuotes(line).split(/[。！？]/);
  for (const s of sents) {
    if ((s.match(SOFT_ADV_RE) || []).length >= 2) return true;
  }
  return false;
}

function validateAndApply(
  file: string,
  reps: Replacement[]
): { applied: Replacement[]; rejected: { rep: Replacement; reason: string }[] } {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const applied: Replacement[] = [];
  const rejected: { rep: Replacement; reason: string }[] = [];

  for (const r of reps) {
    if (!r.old_text || !r.new_text || r.old_text === r.new_text) continue;
    let idx = (r.line || 1) - 1;
    if (idx < 0 || idx >= lines.length || !lines[idx].includes(r.old_text)) {
      idx = lines.findIndex((l) => l.includes(r.old_text));
    }
    if (idx < 1) {
      rejected.push({ rep: r, reason: "old_text not found" });
      continue;
    }
    const origLine = lines[idx];
    const newLine = origLine.replace(r.old_text, r.new_text);

    if (countChar(r.old_text, "左") !== countChar(r.new_text, "左") || countChar(r.old_text, "右") !== countChar(r.new_text, "右")) {
      rejected.push({ rep: r, reason: "altered 左/右" });
      continue;
    }
    let badQ = false;
    for (const [o, c] of [["「", "」"], ["『", "』"]]) {
      if (countChar(newLine, o) !== countChar(newLine, c)) badQ = true;
    }
    if (badQ) {
      rejected.push({ rep: r, reason: "unbalanced quotes" });
      continue;
    }
    if (stripQuotes(newLine).includes("！")) {
      rejected.push({ rep: r, reason: "outside-quote !" });
      continue;
    }
    let hitBan = "";
    for (const bp of BANNED_PATTERNS) {
      if (bp.test(r.new_text) && !bp.test(r.old_text)) {
        hitBan = bp.source;
        break;
      }
    }
    if (hitBan) {
      rejected.push({ rep: r, reason: `new banned: ${hitBan}` });
      continue;
    }
    if (KINSHIP_OUTSIDE_Q.test(stripQuotes(newLine)) && !KINSHIP_OUTSIDE_Q.test(stripQuotes(origLine))) {
      rejected.push({ rep: r, reason: "new outside-quote kinship" });
      continue;
    }
    if (
      countChar(stripQuotes(newLine), "被") > countChar(stripQuotes(origLine), "被") ||
      countChar(stripQuotes(newLine), "叫") > countChar(stripQuotes(origLine), "叫") ||
      countRe(newLine, /顺手|顺势|登时|冷笑/g) > countRe(origLine, /顺手|顺势|登时|冷笑/g) ||
      countRe(stripQuotes(newLine), STRONG_ADV_RE) > countRe(stripQuotes(origLine), STRONG_ADV_RE) ||
      countRe(stripQuotes(newLine), SOFT_ADV_RE) > countRe(stripQuotes(origLine), SOFT_ADV_RE) ||
      (hasSoftAdvDouble(newLine) && !hasSoftAdvDouble(origLine))
    ) {
      rejected.push({ rep: r, reason: "increased gated adverb/passive" });
      continue;
    }
    if (r.new_text.length > r.old_text.length + 4) {
      rejected.push({ rep: r, reason: "bloat length" });
      continue;
    }
    const cjkLen = (newLine.match(/[\u4e00-\u9fff]/g) || []).length;
    if (cjkLen > 218) {
      rejected.push({ rep: r, reason: "para > 218 cjk" });
      continue;
    }

    lines[idx] = newLine;
    applied.push({ ...r, line: idx + 1 });
  }

  if (applied.length > 0) {
    fs.writeFileSync(file, lines.join("\n"), "utf8");
  }
  return { applied, rejected };
}

async function main() {
  const files = collectSections();
  const targets: { file: string; hitSummary: string[] }[] = [];

  for (const f of files) {
    const narr = stripQuotes(fs.readFileSync(f, "utf8").split("\n").slice(1).join("\n"));
    const hits: string[] = [];
    let score = 0;
    for (const rule of RULES) {
      const n = countRe(narr, rule.re);
      if (n >= rule.threshold) {
        hits.push(`- 「${rule.label}」本节 ${n} 次（${rule.guidance}）`);
        score += rule.threshold === 1 ? n * 2 : n;
      }
    }
    if (score >= 4) {
      targets.push({ file: f, hitSummary: hits });
    }
  }

  if (FRESH && fs.existsSync(CACHE_PATH)) fs.unlinkSync(CACHE_PATH);
  const cache = new Map<string, FileResult>();
  if (fs.existsSync(CACHE_PATH)) {
    for (const line of fs.readFileSync(CACHE_PATH, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line) as FileResult;
        if (!obj.error) cache.set(obj.file, obj);
      } catch {}
    }
  }

  const todo = targets.filter((t) => !cache.has(t.file));
  console.log(`CRUTCHES_START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} targets=${targets.length} cached=${cache.size} todo=${todo.length}`);

  let done = 0;
  let nextIdx = 0;
  async function worker() {
    while (true) {
      const i = nextIdx++;
      if (i >= todo.length) break;
      const t = todo[i];
      const numbered = fs
        .readFileSync(t.file, "utf8")
        .split("\n")
        .map((l, idx) => (l.trim() ? `L${idx + 1}: ${l}` : ""))
        .filter(Boolean)
        .join("\n");
      const res = await callDeepSeek(t.file, numbered, t.hitSummary);
      cache.set(t.file, res);
      fs.appendFileSync(CACHE_PATH, JSON.stringify(res) + "\n", "utf8");
      done++;
      if (done % 30 === 0 || done === todo.length) {
        console.log(`PROGRESS ${done}/${todo.length}`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length || 1) }, worker));

  let totalApplied = 0;
  let totalRejected = 0;
  let modifiedFiles = 0;
  let totalIn = 0;
  let totalOut = 0;
  const allApplied: { file: string; replacements: Replacement[] }[] = [];
  const allRejected: { file: string; rep: Replacement; reason: string }[] = [];

  for (const t of targets) {
    const res = cache.get(t.file);
    if (!res) continue;
    totalIn += res.prompt_tokens || 0;
    totalOut += res.completion_tokens || 0;
    if (res.replacements.length === 0) continue;
    const { applied, rejected } = validateAndApply(t.file, res.replacements);
    if (applied.length > 0) {
      modifiedFiles++;
      totalApplied += applied.length;
      allApplied.push({ file: t.file, replacements: applied });
    }
    for (const r of rejected) {
      totalRejected++;
      allRejected.push({ file: t.file, ...r });
    }
  }

  fs.writeFileSync(
    REPORT_PATH,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        targets: targets.length,
        modified_files: modifiedFiles,
        applied_count: totalApplied,
        rejected_count: totalRejected,
        applied: allApplied,
        rejected: allRejected,
      },
      null,
      2
    ),
    "utf8"
  );

  if (fs.existsSync(CACHE_PATH)) fs.unlinkSync(CACHE_PATH);
  const estRmb = ((totalIn / 1e6) * 0.5 + (totalOut / 1e6) * 2.0).toFixed(2);
  console.log(`CRUTCHES_DONE targets=${targets.length} modified=${modifiedFiles} applied=${totalApplied} rejected=${totalRejected} est_rmb=${estRmb}`);
}

main();
