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
const DRY_RUN = process.argv.includes("--dry-run");
const CACHE_PATH = "reports/strip-hats-cache.jsonl";
const REPORT_PATH = "reports/strip-hats-applied.json";

const MOD_PREFIX =
  "(?:半旧|洗旧|洗白|磨毛|残破|褪色|沾血|焦黑|乌黑|乌沉|漆黑|雪白|素白|月白|苍白|灰白|花白|青灰|粗灰|灰蓝|深青|墨绿|暗紫|绛红|朱红|暗红|褐红|枣红|土黄|鹅黄|熟铁|生铁|精钢|镔铁|白蜡|乌木|枣木|榆木|杉木|紫檀|赤铜|黄铜|青铜|乌铜|素铜|墨玉|绿松石|红蜡|朱封|双鱼|回锋|岁贡|吴绫|双层|三层|厚实|桐油|牛油|油布|油纸|羊皮|牛皮|黑熊皮|紫貂|鲨鱼皮|麻绳|粗麻|细麻|青布|灰布|黑布|白布|粗布|细布|棉布|蓝布|灰毡|黑毡|白眉|白发|紫面|鹰鼻|麻脸|黑脸|方脸|阔脸|圆脸|光头|枯瘦|高瘦|矮壮|缺角|柳叶|小青|三尺|两尺半|九尺|八尺|四尺|三寸|贴身|贴胸|无缨|无名|旧|破|湿|厚|重|短|长|青|白|黑|灰|红|黄|蓝|绿|紫|褐|素|墨)";

const HEAD_NOUNS =
  "(?:禅师|老禅师|番僧|老僧|番人|番卫|百户|跛丐|老丐|少女|文士|书生|老汉|汉子|护卫|武人|弯刀|马刀|重刀|钢刀|腰刀|环刀|铁剑|古剑|长剑|细剑|大枪|长枪|短匕|铜匕|薄刃|重锏|双锏|降魔杵|禅杖|铁拐|铁斧|硬弓|强弓|竹哨|折扇|佛珠|剑鞘|皮鞘|黑鞘|旧鞘|剑柄|缠柄|剑格|枪尖|铁鐏|护绳|黑匣|铁匣|木箱|小筒|铜筒|腰牌|军牌|铁牌|铜牌|木牌|印戒|火漆|秘押|勘合|油布包|布包|油纸包|水囊|皮囊|布囊|包袱|褡裢|干粮袋|药包|药囊|药篓|草鞋|麦饼|炒蚕豆|夹衫|单衫|布衫|秋衫|夏衫|长衫|短衫|棉袍|夹袍|僧袍|长袍|布袍|灰袍|短袄|棉袄|夹袄|棉裙|长裙|布裙|斗篷|披风|旧氅|大氅|大马|健马|快舟|小划|柴船|竹笠|布靴)";

const HAT_RE = new RegExp(`${MOD_PREFIX}[\\u4e00-\\u9fff]{0,2}${HEAD_NOUNS}`, "g");

// Common non-hat phrases, institutions, titles, places, or verb phrases to ignore
const STOP_WORDS = new Set([
  "云台书院", "大都外馆", "平江路", "河南行省", "真定万户", "宣政院", "安西王府",
  "太湖东山", "洞庭西山", "功德寺", "承天寺", "白马寺", "老松林", "老槐坡",
  "青石板", "青石阶", "青砖墙", "青砖地", "石板路", "木板门", "马蹄声",
  "大声喝", "低声道", "冷笑道", "抱拳道", "拱手道", "沉声道", "急声道",
  "一人一马", "一左一右", "一前一后", "半个时辰", "一盏茶", "半盏茶",
  "不是人", "什么人", "甚么人", "自己人", "老实人", "读书人", "江湖人",
  "北边人", "江南人", "外乡人", "生意人", "庄稼人", "有心人", "明眼人",
  "年轻人", "中年人", "老年人", "一行人", "两个人", "三个人", "四个人",
  "大队人马", "官府人马", "官军马", "黑压压", "亮晃晃", "沉甸甸",
  "至元宝钞", "中统宝钞", "至元小钞", "中统零钞", // handled contextually, only flag when overly padded
  "云台铁剑", "青霜古剑", "青霜剑", "沧浪剑", "燕云大枪", "归元掌",
  "黑脸百户", // keep in discovery so LLM decides based on whether name is known!
]);

const VERB_PREFIX_RE = /^(?:[他她你我这那哪谁把将被叫让给向往从在到又再也已刚正便就却只还都全皆俱曾未莫别休欲想能可要会须当且或与同和跟并如似若像听见看望瞧盯扫瞄抓握按拍扯拉推拎提举拔抽插收揣塞掏摸藏掖裹缠系捆解脱披穿戴踏踩跨迈走跑冲扑跃翻滚跌倒坐立站靠倚伏蹲跪伸抬垂甩挥劈砍斩刺挑扫砸敲打点扣按住拿起放下取出抽出收回递过接过送来带来拿来走来跑来冲来扑来飞来落上落在落入滑入钻进]+)/;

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
  old_text: string;
  new_text: string;
  hat: string;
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

function discoverHats(files: string[]) {
  const stats = new Map<string, { total: number; chs: Set<string>; firstCh: string; firstFile: string }>();

  for (const f of files) {
    const ch = f.match(/ch\d\d/)![0];
    const lines = fs.readFileSync(f, "utf8").split("\n").slice(1); // skip title line
    for (const line of lines) {
      const narr = stripQuotes(line);
      let m: RegExpExecArray | null;
      HAT_RE.lastIndex = 0;
      while ((m = HAT_RE.exec(narr)) !== null) {
        const w = m[0];
        if (w.length < 4) continue;
        if (STOP_WORDS.has(w)) continue;
        if (VERB_PREFIX_RE.test(w)) continue;
        // Must have a descriptive modifier prefix (color/material/age/shape/size/body/quality)
        if (
          !/^(?:青|白|黑|灰|红|黄|蓝|绿|紫|褐|绛|乌|玄|素|墨|暗|深|浅|淡|旧|新|破|残|烂|湿|干|冷|热|冰|铁|熟|生|精|铜|银|金|木|竹|麻|布|绸|缎|锦|皮|毡|羊|牛|狼|熊|鹿|油|蜡|纸|柳|白蜡|三尺|两尺|九尺|八尺|四尺|三寸|半截|双层|三层|厚|薄|宽|窄|长|短|大|小|粗|细|重|轻|高|矮|瘦|胖|壮|老|少|白发|白眉|花白|紫面|鹰鼻|麻脸|黑脸|方脸|圆脸|阔脸|光头|枯瘦|微白|缺角|双鱼|回锋|赤铜|黄铜|青铜|乌铜|墨玉|绿松|红蜡|朱封|岁贡|吴绫|贴身|贴胸|半旧|洗旧|磨毛)/.test(
            w
          )
        ) {
          continue;
        }
        let rec = stats.get(w);
        if (!rec) {
          rec = { total: 0, chs: new Set(), firstCh: ch, firstFile: f };
          stats.set(w, rec);
        }
        rec.total++;
        rec.chs.add(ch);
      }
    }
  }

  // Keep hats occurring across >= 3 chapters OR >= 6 times total across >= 2 chapters
  const hats = new Map<string, { total: number; chCount: number; firstCh: string }>();
  for (const [w, rec] of stats.entries()) {
    if (rec.chs.size >= 3 || (rec.total >= 6 && rec.chs.size >= 2)) {
      hats.set(w, { total: rec.total, chCount: rec.chs.size, firstCh: rec.firstCh });
    }
  }
  return hats;
}

const SYSTEM_PROMPT = `你是传统金庸武侠小说《河岳正气歌》的精修编辑，专门执行「首次定形、后文脱帽」润色：
人物、兵器、衣着、信物、容器在全书首次亮相定形后，后文已相熟时若仍反复挂着冗长定语「帽子」（例如「柳叶弯刀」「小青竹哨」「素白夹衫」「熟铁黑匣」「红蜡黄铜小筒」「三层牛油布包」「旧牛皮缠柄」「青布旧鞘」「白蜡大枪」「熟铁鐏」「双鱼火漆」「回锋秘押」「白眉老禅师」「麻脸跛丐」「粗灰旧棉袍」「半旧灰布衫」等），会导致文气匠气。

【必须遵守的保留铁律（绝对不能脱帽的情形）】：
1. **单视角未报名前的外貌代指**：若当前节中该人物尚未报名/未被视角人物认出（如「白衣少女」「黑脸百户」「青衫文士」「紫面番僧」「麻脸跛丐」在初次照面时），**必须保留原样**，绝不可提前剧透真名！
2. **真有剧情辨认/伪装/验物作用**：如凭「双鱼火漆」「回锋秘押」验真假、换装伪装、久别重逢初次辨认，保留！
3. **本回恰为该帽子的首次出场（已在清单标出 firstCh）**：保留至少一处定形，仅脱掉同节后续多余复读。
4. **绝不改「左」「右」二字**，绝不改变方位、伤情、动作逻辑与人物姓名。
5. **绝不引入任何禁词或现代词**：严禁使用 锤/捶、暗xx（暗夜/暗哨/暗记/暗沟/暗影等）、雪刃、冷芒、兀自、颔首、眼底、指腹、稳稳、霎时、瞬间、素手、一丝/一抹/一缕、暴喝/暴起、赫然、犹自、斑驳、细碎、硬生生、狞笑、横肉、视线、本能、并非/并不/反倒/非但、括号（）。
6. **不增加「被」「叫」被动字，不增加「顺手」「顺势」，不在引号外加感叹号或辈分称谓（师父/师兄等），不拉长句子**。
7. 脱帽手法要自然利落：如「柳叶弯刀」→「弯刀」、「小青竹哨」→「竹哨」、「素白夹衫」→「白衫/衣衫」、「熟铁黑匣」→「铁匣/黑匣」、「红蜡黄铜小筒」→「铜筒」、「三层牛油布包」→「油布包/布包」、「旧牛皮缠柄」→「剑柄」、「青布旧鞘」→「剑鞘」、「白蜡大枪」→「大枪」、「粗灰旧棉袍」→「旧棉袍/灰袍」、「半旧灰布衫」→「灰衫」。

请只输出确实应该脱帽的最小精准替换（old_text 为 8–35 字唯一短片段，new_text 为脱帽后的自然替文；若本节无需脱帽则返回 {"replacements": []}）。
严格输出合法 JSON：
{"replacements": [{"line": 12, "hat": "柳叶弯刀", "old_text": "原句短片段", "new_text": "脱帽后片段"}]}`;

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
  ch: string,
  text: string,
  candidateList: string[]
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
            content: `当前文件：${file}（所属回次：${ch}）\n本节命中的跨回高频候选“帽子”：\n${candidateList.join("\n")}\n\n请审读正文，按「首次定形、后文脱帽」原则返回需要脱帽的精准替换 JSON：\n\n${text}`,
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
      const reps = parseJsonLoose(content);
      return {
        file,
        replacements: reps,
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
    // Locate exact line (prefer r.line, fallback nearby)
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

    // Guard 1: Left/Right preservation
    if (countChar(r.old_text, "左") !== countChar(r.new_text, "左") || countChar(r.old_text, "右") !== countChar(r.new_text, "右")) {
      rejected.push({ rep: r, reason: "altered 左/右" });
      continue;
    }
    // Guard 2: Quote balance
    for (const [o, c] of [["「", "」"], ["『", "』"]]) {
      if (countChar(newLine, o) !== countChar(newLine, c)) {
        rejected.push({ rep: r, reason: `unbalanced ${o}${c}` });
        continue;
      }
    }
    // Guard 3: No outside-quote bang
    if (stripQuotes(newLine).includes("！")) {
      rejected.push({ rep: r, reason: "outside-quote !" });
      continue;
    }
    // Guard 4: No new banned words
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
    // Guard 5: No new kinship outside quotes
    if (KINSHIP_OUTSIDE_Q.test(stripQuotes(newLine)) && !KINSHIP_OUTSIDE_Q.test(stripQuotes(origLine))) {
      rejected.push({ rep: r, reason: "new outside-quote kinship" });
      continue;
    }
    // Guard 6: No increase in passive 被/叫 or 顺手/顺势
    if (
      countChar(stripQuotes(newLine), "被") > countChar(stripQuotes(origLine), "被") ||
      countChar(stripQuotes(newLine), "叫") > countChar(stripQuotes(origLine), "叫") ||
      countRe(newLine, /顺手|顺势/g) > countRe(origLine, /顺手|顺势/g)
    ) {
      rejected.push({ rep: r, reason: "increased 被/叫/顺手/顺势" });
      continue;
    }
    // Guard 7: New text shouldn't bloat length
    if (r.new_text.length > r.old_text.length + 2) {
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

  if (applied.length > 0 && !DRY_RUN) {
    fs.writeFileSync(file, lines.join("\n"), "utf8");
  }
  return { applied, rejected };
}

async function main() {
  const files = collectSections();
  const hats = discoverHats(files);
  const sortedHats = [...hats.entries()].sort((a, b) => b[1].total - a[1].total);

  console.log(`DISCOVERED_HATS count=${sortedHats.length}`);
  console.log(
    "TOP_25:",
    sortedHats
      .slice(0, 25)
      .map(([w, info]) => `${w}(${info.total}/${info.chCount}ch,first=${info.firstCh})`)
      .join(", ")
  );

  // Pick target sections containing >= 2 post-first-chapter hat hits
  const targets: { file: string; ch: string; candidates: string[] }[] = [];
  for (const f of files) {
    const ch = f.match(/ch\d\d/)![0];
    const txt = fs.readFileSync(f, "utf8");
    const narr = stripQuotes(txt.split("\n").slice(1).join("\n"));
    const hits: string[] = [];
    let postFirstHits = 0;
    for (const [w, info] of sortedHats) {
      const n = countRe(narr, new RegExp(w, "g"));
      if (n > 0) {
        const isFirst = ch === info.firstCh;
        if (!isFirst || n >= 2) {
          hits.push(`- 「${w}」本节出现${n}次（全书${info.total}次/${info.chCount}回，首次出现=${info.firstCh}${isFirst ? "，本回为首现需保留定形" : "，已定形后文宜脱帽"}）`);
          if (!isFirst) postFirstHits += n;
          else postFirstHits += n - 1;
        }
      }
    }
    if (postFirstHits >= 1) {
      targets.push({ file: f, ch, candidates: hits });
    }
  }

  console.log(`TARGET_SECTIONS=${targets.length} (dry_run=${DRY_RUN})`);
  if (DRY_RUN) return;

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
  console.log(`STRIP_HATS_START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} total=${targets.length} cached=${cache.size} todo=${todo.length}`);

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
      const res = await callDeepSeek(t.file, t.ch, numbered, t.candidates);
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
        discovered_hats_count: sortedHats.length,
        top_hats: sortedHats.slice(0, 60).map(([w, info]) => ({ hat: w, ...info })),
        target_sections: targets.length,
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
  console.log(
    `STRIP_HATS_DONE targets=${targets.length} modified=${modifiedFiles} applied=${totalApplied} rejected=${totalRejected} est_rmb=${estRmb}`
  );
}

main();
