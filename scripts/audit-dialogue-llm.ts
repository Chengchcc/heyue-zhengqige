#!/usr/bin/env bun
/**
 * 《河岳正气歌》全书台词 DeepSeek 盲审（身份 / 人话 / 性格 / 可认度 / 金庸风）。
 * 只读 drafts/，写 reports/dialogue-llm-{cache.jsonl,audit.json,audit.md}，不改正文。
 * 环境变量：DEEPSEEK_API_KEY（必填，不入库）、DEEPSEEK_BASE_URL、DEEPSEEK_MODEL、REASONING_EFFORT、CONCURRENCY
 * 用法：bun scripts/audit-dialogue-llm.ts [文件...] [--fresh]
 */
import { existsSync, readFileSync, readdirSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '16', 10));
const CACHE = 'reports/dialogue-llm-cache.jsonl';
const OUT_JSON = 'reports/dialogue-llm-audit.json';
const OUT_MD = 'reports/dialogue-llm-audit.md';

const SYSTEM_PROMPT = `你是传统武侠长篇《河岳正气歌》（金庸古白话风，元大德年间，1303–1307）的台词终审官。只审「」内的人物对白。
逐句判断，【宁缺毋滥，只报真问题；一节通常 0~8 条，全通顺则返回空数组】。对白的说话人请你依据上下文自行判断。

四个检验（按重要性）：
A. 身份错位：用词、典故、行话不属于此人的出身与行当。儒生/书院中人可用之乎者也、称引经史，但不说绿林切口；水寨/私盐帮用水路刀酒的行话，不掉书袋；军汉说短令、点名、数字；官员先软后硬、自称下官/本官；僧道自称固定（洒家/贫道/老衲）；医者以症论事；蒙古西域番僧汉话生硬、称谓与句序有别，不能只靠粗口；年龄性别分寸不互换；元代人不说明清现代词。
B. 不是人话（最常见）：口头当场说不出来、只能写出来的台词。表现：一口气超过约 20 字无停顿；连串报时间地点人数银钱；替作者交代前情、设定、人物关系（即使人物该知道也不会对熟人复述）；书面连词堆（然而、因此、倘若、鉴于、悉数、业已）；四字排比连发；当面总结式抒情、自述动机；说明文或公文口吻。
C. 不合性格：对照下列人物卡。
D. 认不出是谁：遮住署名，换成别人说也通，且该人物本该有自己的口头标记。只在明显缺标记且此处本可体现时报，不要滥报。
最后若 A~D 都通过，仅当有「明显更像金庸、且不新增设定」的小改动，才以类型「可优化」报 MED。

人物卡（口吻基准）：
周衡：云台书院出身的左手剑客，端正实诚，对同辈称名/兄/表字，对长者敬称、礼数足，自称周某/我，说话先问后断，不耍贫嘴。
沈荇：太湖东山女刀客，水乡俏皮，爱弯眼打趣、用小事比大事，称周衡为衡哥或周大哥（两者皆合），口气灵动不说教。
耿山：河北真定汉军百户，极简军令句，自称我/耿某，不掉书袋、不长分析，称部下名字或弟兄。
韩青槐（苏合）：南人驱口出身，极轻极淡、话少、尾音冷、点到为止，多风声与防备的意象。
严修明：云台书院山长，中年儒者，温雅端方克制，长者口吻，自称老夫/严某，话里有分寸与留白。
郑思肖：隐居遗民老者，孤峭惜字，自称老夫。
陈不归：太湖老道，微醺诙谐，自称贫道，爱拿酒与道家闲话打趣，骂明觉秃驴。
明觉：铁匠和尚，粗豪，自称洒家，嚷嚷，戒荤酒辛。
卫沧、陆清商：同住山谷的两位隐世老人，彼此不说话，卫沧冷硬、陆清商医痴带笑，自称老夫/老朽。
那顺：蒙古老仆，憨直话多，带草原比喻，称人大哥。
王奎：耿山部下兵卒，粗豪，称耿山百户，自称咱/俺。
林子敬：江南书生，晚辈谦语，称长者世伯/前辈/叔父。
许明昭：平江丝行女掌柜，干练，商贾行话，客气里有算盘。
高承业：河南行省参政，官腔，先软后硬，自称下官/本官，笑里藏刀。
桑吉：番僧，汉话生硬霸道。
贺重：云台武堂师叔，粗豪闷气，称严修明二哥。
冯守拙：棺材匠老汉，刻薄，自称老朽，满口河工木料。
其他人物请按其出身行当自行推断。

豁免：人名与元代专名不改（至元宝钞、中统钞、云都赤、斡耳朵、投下、宣政院、行省、怯薛）；地道古白话（甚么、罢、咱、老朽、登时、莫非）不算问题；对白里的口语省略、倒装、骂辞合理；直角引号规范不报。引号外的旁白一律不审。

改写要求（suggestion）：只改有问题的那一句，保留原意与信息量，不得发明原文没有的内容与设定，不超过原句 1.3 倍，不新增设定，不用网文腔、欧化句与 AI 套词（稳稳、霎时、冷芒、颔首），引号外不使用辈分词。

输出严格为合法 JSON 对象，不附任何解释：
{"issues":[{"line":行号整数,"speaker":"推断说话人","type":"身份错位"|"不是人话"|"不合性格"|"认不出"|"可优化","severity":"HIGH"|"MED","quote":"原文中逐字照抄的台词片段（10~40字，必须在该行精确存在）","reason":"一句话直指病灶（25字内，点明违反哪条）","suggestion":"改写后的整句台词（只含引号内的话）"}]}
HIGH=明显违背身份/只能写不能说/OOC；MED=可顺可不顺。没有真问题返回 {"issues":[]}。`;

interface Issue { file: string; line: number; speaker: string; type: string; severity: 'HIGH' | 'MED'; quote: string; reason: string; suggestion: string }
interface Entry { file: string; issues: Issue[]; quotes: number; prompt_tokens: number; completion_tokens: number }

function numbered(content: string) {
  const lines = content.split('\n');
  const out: string[] = [];
  lines.forEach((l, i) => { const t = l.trim(); if (t && !t.startsWith('#') && t !== '* * *') out.push(`L${i + 1}: ${t}`); });
  return { text: out.join('\n'), lines };
}

function verify(file: string, lines: string[], raw: any[]): Issue[] {
  const res: Issue[] = []; const seen = new Set<string>();
  for (const it of raw || []) {
    if (!it || typeof it.quote !== 'string' || !it.quote.trim()) continue;
    const q = it.quote.trim(); const hint = Number(it.line) || 1; let m = -1;
    for (const ln of [hint, hint - 1, hint + 1, hint - 2, hint + 2]) if (ln >= 1 && ln <= lines.length && lines[ln - 1].includes(q)) { m = ln; break; }
    if (m === -1) m = lines.findIndex((l) => l.includes(q)) + 1 || -1;
    if (m === -1) continue;
    // 只审引号内：片段必须落在「」中
    const L = lines[m - 1]; const pos = L.indexOf(q); const before = L.slice(0, pos);
    if ((before.match(/「/g) || []).length <= (before.match(/」/g) || []).length) continue;
    const key = `${m}:${q}`; if (seen.has(key)) continue; seen.add(key);
    res.push({ file, line: m, speaker: String(it.speaker || '?'), type: String(it.type || '不是人话'), severity: it.severity === 'HIGH' ? 'HIGH' : 'MED', quote: q, reason: String(it.reason || '').trim(), suggestion: String(it.suggestion || '').trim() });
  }
  return res;
}

async function one(file: string): Promise<Entry> {
  const content = readFileSync(file, 'utf8');
  const { text, lines } = numbered(content);
  const quotes = (content.match(/「/g) || []).length;
  let last: unknown;
  for (let a = 1; a <= 4; a++) {
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
        body: JSON.stringify({ model: MODEL, reasoning_effort: REASONING_EFFORT, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: `请审以下一节（${file}）的全部对白：\n\n${text}` }] }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
      const data: any = await resp.json();
      const raw = data?.choices?.[0]?.message?.content || '{"issues":[]}';
      let parsed: any; try { parsed = JSON.parse(raw); } catch { const m = raw.match(/\{[\s\S]*\}/); parsed = m ? JSON.parse(m[0]) : { issues: [] }; }
      const u = data?.usage || {};
      return { file, issues: verify(file, lines, parsed?.issues), quotes, prompt_tokens: Number(u.prompt_tokens || 0), completion_tokens: Number(u.completion_tokens || 0) };
    } catch (e) { last = e; await new Promise((r) => setTimeout(r, 1500 * a)); }
  }
  throw new Error(`Failed ${file}: ${String(last)}`);
}

function collect(args: string[]) {
  const t = args.filter((a) => !a.startsWith('--')); if (t.length) return t;
  const fs: string[] = [];
  for (const v of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) for (const f of readdirSync(`drafts/${v}`).filter((x) => /-s\d+\.md$/.test(x)).sort()) fs.push(`drafts/${v}/${f}`);
  return fs;
}

async function main() {
  if (!API_KEY) { console.error('缺少 DEEPSEEK_API_KEY'); process.exit(1); }
  const args = process.argv.slice(2); const files = collect(args);
  mkdirSync('reports', { recursive: true });
  const cache = new Map<string, Entry>();
  if (!args.includes('--fresh') && existsSync(CACHE)) for (const l of readFileSync(CACHE, 'utf8').split('\n')) { if (!l.trim()) continue; try { const e = JSON.parse(l); cache.set(e.file, e); } catch {} }
  if (args.includes('--fresh')) writeFileSync(CACHE, '');
  const todo = files.filter((f) => !cache.has(f));
  console.error(`共 ${files.length} 节，待审 ${todo.length}，并发 ${CONCURRENCY}，模型 ${MODEL}`);
  let idx = 0, done = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (idx < todo.length) {
      const f = todo[idx++];
      try { const e = await one(f); cache.set(f, e); appendFileSync(CACHE, JSON.stringify(e) + '\n'); } catch (err) { console.error(String(err)); }
      if (++done % 10 === 0) console.error(`进度 ${done}/${todo.length}`);
    }
  }));
  const all: Issue[] = []; let pt = 0, ct = 0, q = 0;
  for (const f of files) { const e = cache.get(f); if (!e) continue; all.push(...e.issues); pt += e.prompt_tokens; ct += e.completion_tokens; q += e.quotes; }
  const byType: Record<string, number> = {}; const bySp: Record<string, Record<string, number>> = {};
  for (const i of all) { byType[i.type] = (byType[i.type] || 0) + 1; (bySp[i.speaker] ||= {})[i.type] = ((bySp[i.speaker] || {})[i.type] || 0) + 1; }
  writeFileSync(OUT_JSON, JSON.stringify({ files: files.length, quotes: q, issues: all }, null, 1));
  const md: string[] = [`# 台词 DeepSeek 盲审报告\n`, `- 审 ${files.length} 节，对白约 ${q} 句，问题 ${all.length} 条（HIGH ${all.filter((i) => i.severity === 'HIGH').length}）`, `- 类型分布：${JSON.stringify(byType)}`, `- tokens：输入 ${pt}，输出 ${ct}\n`, `## 按说话人\n`, `|说话人|合计|明细|`, `|---|---|---|`];
  for (const [s, m] of Object.entries(bySp).sort((a, b) => Object.values(b[1]).reduce((x, y) => x + y, 0) - Object.values(a[1]).reduce((x, y) => x + y, 0)).slice(0, 40)) md.push(`|${s}|${Object.values(m).reduce((x, y) => x + y, 0)}|${JSON.stringify(m)}|`);
  md.push('\n## 逐条（HIGH 在前）\n');
  for (const i of [...all].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'HIGH' ? -1 : 1))) md.push(`- **${i.severity}·${i.type}** ${i.file.replace('drafts/', '')}:L${i.line} [${i.speaker}]\n  - 原：「${i.quote}」\n  - 因：${i.reason}\n  - 改：「${i.suggestion}」`);
  writeFileSync(OUT_MD, md.join('\n') + '\n');
  console.error(`完成：问题 ${all.length} 条 → ${OUT_MD}`);
}
main();
