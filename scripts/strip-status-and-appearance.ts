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
const CACHE_PATH = "reports/status-appearance-cache.jsonl";
const REPORT_PATH = "reports/status-appearance-applied.json";

// Target overused status/impact & appearance cliche words with per-book keep rules
const TARGET_WORDS: { word: string; re: RegExp; keepRule: string; secThreshold: number }[] = [
  { word: "蒲扇", re: /蒲扇/g, keepRule: "全书极少留(仅初次出场写贺重/祝烈大掌时偶留1次)，其余一律改为大掌/巨掌/宽厚手掌或删比喻", secThreshold: 1 },
  { word: "铜铃", re: /铜铃/g, keepRule: "仅首次出场定形偶留1次，其余一律改为浓眉大眼/圆眼/双目圆睁/瞪大双眼等，绝不连续贴标签", secThreshold: 1 },
  { word: "铁塔", re: /铁塔/g, keepRule: "全书极少留(每人物仅首见偶留)，其余改为高大汉子/壮汉/巍然立定/如巨石压下等，绝不单节连刷", secThreshold: 1 },
  { word: "虎口", re: /虎口/g, keepRule: "保留崔伯谦「虎口旧剑痕」等关键身份印记及华山/涿州关键震裂各1处；其余常规拼招一律改写成腕骨发震/剑身嗡鸣/震退半步/掌心生疼/指节发白等多样化金庸受击描写", secThreshold: 1 },
  { word: "精瘦", re: /精瘦/g, keepRule: "同一节最多留1次，已定形或同节重复一律脱帽改为瘦长/精干/汉子/人名", secThreshold: 2 },
  { word: "瘦削", re: /瘦削/g, keepRule: "全书过于泛滥，非首次定形尽量脱帽改为清瘦/清癯/削瘦/人名或删去", secThreshold: 2 },
  { word: "浓眉", re: /浓眉/g, keepRule: "全书高达百余次，非首次定形尽量改为眉峰/双眉/眉头一皱或直接删定语", secThreshold: 2 },
  { word: "宽厚", re: /宽厚/g, keepRule: "非必要处改为厚实/阔大/沉实/大掌或直接删定语", secThreshold: 2 },
  { word: "魁梧", re: /魁梧/g, keepRule: "已相熟人物（耿山/祝烈/贺重/巴图等）后文脱帽，改写动作气势或直接用人名", secThreshold: 2 },
  { word: "青筋", re: /青筋/g, keepRule: "全书过多，常规发力/动怒可改写为指节发白/腮帮紧咬/下颌绷紧/手背筋骨突出", secThreshold: 2 },
  { word: "发麻/震麻/酸麻", re: /发麻|震麻|酸麻/g, keepRule: "减少重复受击模板，改用臂沉/腕震/兵器险些脱手/退了半步等具体物理反馈", secThreshold: 2 },
  { word: "微颤", re: /微颤/g, keepRule: "删去无必要的高频体态贴纸，改用微顿/一滞/指尖微收/停了一停等变化描写", secThreshold: 2 },
  { word: "糙掌/糙手", re: /糙掌|糙手/g, keepRule: "改为大手/掌心/厚茧手掌/双手等，避免反复刷糙掌", secThreshold: 1 },
  { word: "两鬓", re: /两鬓/g, keepRule: "已定形的老辈人物（严修明/崔伯谦/郑思肖）不必每回重报两鬓霜白/银丝，脱帽直写神色", secThreshold: 1 },
  { word: "清癯", re: /清癯/g, keepRule: "仅首次亮相保留，后文脱帽", secThreshold: 1 },
  { word: "枯瘦", re: /枯瘦/g, keepRule: "仅首次亮相保留，后文脱帽", secThreshold: 1 },
  { word: "冷峻", re: /冷峻/g, keepRule: "仅极少关键处留，其余改写神态动作（如眉目微冷/沉默不语/面无表情）", secThreshold: 1 },
  { word: "喉头一甜/腥甜", re: /喉头一甜|腥甜/g, keepRule: "减少通用内伤模板，改用咽下血气/胸口一窒/面色转白/闷哼一声等变化", secThreshold: 1 },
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
  /[（()）]/,
];

const KINSHIP_OUTSIDE_Q = /(?:师父|恩师|师叔|师兄|师弟|师妹|师姐|师娘|义父|先山长)/;

interface Replacement {
  line: number;
  word: string;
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

const SYSTEM_PROMPT = `你是传统金庸武侠小说《河岳正气歌》的顶级文字精修编辑，专门执行「受击状态模板去重（虎口/发麻/腥甜）＋ 外貌体态套话脱帽（蒲扇/铜铃/铁塔/精瘦/瘦削/浓眉/宽厚/魁梧/青筋/微颤/糙掌/两鬓/清癯/枯瘦/冷峻）」：

【核心要求】：
1. **大幅压降比喻性外貌套词**：全书「蒲扇大手」「铜铃大眼」「铁塔般」用得太多，除极少数人物初次登场的惊艳一笔外，其余一律自然改写或删去，绝不在已相熟人物身上反复贴外貌标签！
2. **打破「虎口」单一受击模板**：除非是「崔伯谦虎口旧剑痕」这类重要身份印记，或华山/涿州两场绝战中关键的虎口震裂，否则常规拼招时的「虎口震裂/发麻/生疼」改为金庸式丰富白描（腕骨剧震、剑身嗡嗡轻颤、掌心火辣、双靴擦地滑退半步、臂膀酸沉等）。
3. **单节/跨回高频体貌词脱帽**：同一节里绝不反复刷「精瘦」「铁塔」「铜铃」「浓眉」「宽厚」「魁梧」「瘦削」「青筋」「发麻」「微颤」「糙掌」「两鬓」「清癯」「枯瘦」「冷峻」。
4. **严格遵守 3.0 红线铁律**：
   - **绝不修改「左」「右」二字**，绝不改变方位、伤侧、动作物理与人物姓名；
   - **单视角保护**：若人物尚未报名，绝不可提前剧透真名；
   - **绝不引入任何禁词或现代词**：严禁使用 锤/捶、暗xx（暗夜/暗哨/暗记/暗沟/暗影/暗劲等）、雪刃、冷芒、兀自、颔首、眼底、指腹、稳稳、霎时、瞬间、素手、一丝/一抹/一缕、暴喝/暴起、赫然、犹自、斑驳、细碎、硬生生、狞笑、横肉、虎目/虎躯、视线、本能、并非/并不/反倒/非但、括号（）；
   - **不增加「被」「叫」被动字，不增加「顺手」「顺势」，不在引号外加感叹号或辈分称谓（师父/师兄等），不拉长段落**。

请只输出精准最小替换（old_text 为 8–38 字原文唯一片段，new_text 为自然地道的金庸白描；若某处确实该保留则跳过）。
严格输出合法 JSON：
{"replacements": [{"line": 12, "word": "蒲扇", "old_text": "原句短片段", "new_text": "改后自然片段"}]}`;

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

async function callDeepSeek(
  file: string,
  text: string,
  hitSummary: string[]
): Promise<FileResult> {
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
            content: `当前文件：${file}\n本节命中的高频状态/外貌套词：\n${hitSummary.join("\n")}\n\n请审读正文，按规则精准去重脱帽并输出 JSON：\n\n${text}`,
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
      countRe(newLine, /顺手|顺势/g) > countRe(origLine, /顺手|顺势/g)
    ) {
      rejected.push({ rep: r, reason: "increased 被/叫/顺手/顺势" });
      continue;
    }
    if (r.new_text.length > r.old_text.length + 6) {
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
    const body = fs.readFileSync(f, "utf8").split("\n").slice(1).join("\n");
    const narr = stripQuotes(body);
    const hits: string[] = [];
    let score = 0;
    for (const t of TARGET_WORDS) {
      const n = countRe(narr, t.re);
      if (n >= t.secThreshold) {
        hits.push(`- 「${t.word}」本节 ${n} 次（${t.keepRule}）`);
        score += t.secThreshold === 1 ? n * 2 : n;
      }
    }
    if (score >= 3 || hits.some((h) => /「(?:蒲扇|铜铃|铁塔|虎口)」/.test(h))) {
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
  console.log(`STATUS_APP_START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} targets=${targets.length} cached=${cache.size} todo=${todo.length}`);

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
      if (done % 25 === 0 || done === todo.length) {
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
  console.log(`STATUS_APP_DONE targets=${targets.length} modified=${modifiedFiles} applied=${totalApplied} rejected=${totalRejected} est_rmb=${estRmb}`);
}

main();
