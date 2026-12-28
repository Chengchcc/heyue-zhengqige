#!/usr/bin/env bun
/**
 * 《河岳正气歌》全本「装备名 ＋ 色彩／体型固定标签」脱帽去复读精修脚本
 *
 * 自动识别全书 300 节中：
 *   1. 单节 2-4 字装备/兵刃/物件名出现 >= 7 次（或 3+ 字全称装备名 >= 4 次）
 *   2. 单节 4 字固定修饰标签（乌青右爪、高瘦护卫、矮壮牌头、青灰大石等）>= 4 次
 *   3. 单节 2 字色彩/材质/体型修饰词（乌青、矮壮、漆黑、冰冷、沾血、焦黑等）>= 6 次
 *
 * 采用「首现定形、后文金庸式脱帽轮换」原则，由 deepseek-flash（30 并发）生成最小精准替换，
 * 并经本地严密护栏（不改左/右方位、不新增3.0禁词/被/顺手顺势、引号闭合、不超字数墙）落盘。
 */
import { readdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, unlinkSync } from 'fs';

interface HotspotTerm {
  term: string;
  count: number;
  targetMax: number;
  lines: number[];
}

interface PatchItem {
  line: number;
  old_text: string;
  new_text: string;
}

interface CacheEntry {
  file: string;
  patches: PatchItem[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '30', 10));
const CACHE_PATH = 'reports/epithet-dedupe-cache.jsonl';
const OUT_APPLIED = 'reports/epithet-dedupe-applied.json';
const SKIP_FILES = new Set(['drafts/vol1/ch01-s04.md']);

const GEAR2 = [
  '古剑', '细剑', '铁剑', '钢剑', '长剑', '宝剑', '断剑',
  '弯刀', '钢刀', '单刀', '重刀', '马刀', '大刀', '短刀', '长刀', '腰刀', '鬼头刀', '清波刀',
  '大枪', '长枪', '铁枪', '断枪', '白蜡大枪',
  '铁杵', '大杵', '钢杵', '降魔杵',
  '重锏', '双锏', '铜锏', '铁锏',
  '钢鞭', '铁鞭', '竹节钢鞭',
  '禅杖', '铁杖', '短杖', '竹杖', '铁拐', '断拐', '长棍', '木棍',
  '铁叉', '铁钩', '双钩', '短匕', '铜匕', '铁镐', '矿镐', '长矛', '铁矛', '铁斧', '短斧', '柴斧',
  '强弩', '劲弩', '硬弩', '硬弓', '短弓', '冷箭', '火箭', '官箭', '破甲短矢',
  '漆鞘', '剑鞘', '皮鞘', '旧鞘', '黑鞘',
  '铁匣', '黑匣', '木箱', '木匣', '紫檀匣', '铜筒', '军牌', '铜牌', '木牌', '红牌', '竹哨', '勘合',
  '斗篷', '棉袄', '皮袄', '羊皮袄', '棉袍', '布袍', '灰袍', '青袍', '儒袍', '短袄', '短褂', '僧袍', '铁甲', '官甲', '油布', '药包', '包袱', '包裹',
  '青霜剑', '黑铁匣', '吴绫勘合', '粗灰单衣', '旧铁剑', '厚背单刀', '铁木长棍', '铁军牌', '短弯刀', '判官笔',
];

const EXT_MOD =
  '(?:乌青|乌黑|漆黑|雪亮|雪白|苍白|惨白|暗红|猩红|橘红|昏黄|青灰|深青|粗灰|素白|素褐|洗旧|半旧|宽大|瘦削|枯瘦|干瘦|粗糙|微凉|温热|滚烫|冰冷|沉重|沉黑|锋利|细窄|厚重|破旧|残破|发黄|泛黄|黝黑|紫褐|花白|霜白|斑白|焦黑|泥污|沾血|染血|渗血|滴血|冻硬|干枯|枯黄|灰暗|灰蒙|阴冷|森寒|精钢|熟铁|熟铜|黄铜|黑铁|生铁|红漆|朱漆|白蜡|月牙|宽厚|消瘦|高瘦|矮壮|黑脸|枯黑|暗紫|深蓝|玄黑|驼毛|干裂|血红|黑褐|淡青|灰蓝|深褐|灰褐|灰白|银白)';
const RE_MOD4 = new RegExp(`${EXT_MOD}[\\u4e00-\\u9fff]{2}`, 'g');
const RE_MOD2 = new RegExp(EXT_MOD, 'g');

const FORBIDDEN_NEW_RE =
  /指腹|稳稳|眼底|霎时|瞬间|冷芒|颔首|兵卡|暗记|暗沟|暗桩|暗礁|礁石|素手|纤手|眸|瞳|一丝|一抹|一缕|并非|并不|反倒|非但|岂不是|不仅|而且|并且|致使|导致|造成|使得|呈现|船速|车速|语速|船艏|船艉|排山倒海|泰山压顶|皮笑肉不笑|狞笑|横肉|视线|本能|动脉|肺叶|与此同时|硬生生|赫然|犹自|斑驳|细碎|促狭|捉狭|虎目|虎躯|魂飞天外|魂飞魄散|亡魂皆冒|电光石火|鸦雀无声|面无人色|目眦欲裂|心胆俱裂|喇嘛|本座|坛主|最后通牒|真定卫|十指紧扣|十指轻扣|那厮|算盘|蓦地一紧|兀自|冷笑|大喝|厉喝/;

function detectHotspots(file: string): HotspotTerm[] {
  const lines = readFileSync(file, 'utf8').split('\n');
  const txt = lines.join('\n');
  const found = new Map<string, HotspotTerm>();

  const recordLines = (term: string) => {
    const lns: number[] = [];
    lines.forEach((l, i) => {
      if (l.includes(term)) lns.push(i + 1);
    });
    return lns;
  };

  // 1. Gear terms
  for (const t of GEAR2) {
    const c = txt.split(t).length - 1;
    const thresh = t.length >= 3 ? 4 : 7;
    if (c >= thresh) {
      const targetMax = t.length >= 3 ? 2 : Math.min(5, Math.ceil(c * 0.45));
      found.set(t, { term: t, count: c, targetMax, lines: recordLines(t) });
    }
  }

  // 2. 4-char modifier+noun epithets (>=4x)
  const m4 = new Map<string, number>();
  for (const m of txt.matchAll(RE_MOD4)) {
    const w = m[0];
    if (/^(?:青石板|青石阶|青石坪|青石桥|青石砖|青石墩|青石碾|青石亭|朱漆大门|红漆大门|白蜡杆|熟铁链|黑铁甲)/.test(w)) continue;
    m4.set(w, (m4.get(w) || 0) + 1);
  }
  for (const [w, c] of m4) {
    if (c >= 4 && !found.has(w)) {
      found.set(w, { term: w, count: c, targetMax: 2, lines: recordLines(w) });
    }
  }

  // 3. 2-char color/body/material modifier prefixes (>=6x)
  const m2 = new Map<string, number>();
  for (const m of txt.matchAll(RE_MOD2)) {
    const w = m[0];
    if (w === '青石' || w === '熟铁' || w === '白蜡' || w === '朱漆') continue;
    m2.set(w, (m2.get(w) || 0) + 1);
  }
  for (const [w, c] of m2) {
    if (c >= 6 && !found.has(w)) {
      found.set(w, { term: w, count: c, targetMax: 3, lines: recordLines(w) });
    }
  }

  return [...found.values()].sort((a, b) => b.count - a.count);
}

const SYSTEM_PROMPT = `你是传统武侠长篇《河岳正气歌》的文字精修总编（金庸传统古白话风）。
本节正文中，若干装备名、兵器名或色彩/体型固定修饰标签在一节内反复出现过多（如一节里出现十几次「弯刀」「铁剑」「双锏」「铁匣」「乌青*」「高瘦护卫」「矮壮牌头」），读来有明显复读疲劳感。

【你的唯一任务：首次定形，后文金庸式脱帽轮换】
针对给定清单里的超频词，保留**第 1~2 次出场**的完整定形（以及结尾必要照应），将其余多余的复读改写得灵动自然：
1. **兵器装备脱帽**：
   - 善用单字兵器（剑、刀、枪、锏、杵、杖、棍、鞘、箱、匣、镐、矛）与局部/招势词（剑锋、剑尖、剑脊、寒锋、长锋；刀锋、弧刃、刀背、雪刃、短刃；枪尖、枪杆、枪影；铜棱、杵影、棍影、杖头、长鞘、木鞘、扁箱、黑匣、铁盒、棉衣、行囊）；
   - 当兵器已知在手中，直接省去多余的装备主语（例如「他右手弯刀一挥」→「他挥刀一削」或「他手腕一翻斜削过去」）。
2. **颜色／材质／外貌标签脱帽**：
   - 如「乌青右爪／乌青铁爪」→ 仅首现点明「乌青」，后文换作「右爪、铁爪、五指、利爪、枯掌」；
   - 如「高瘦护卫／矮壮牌头／黑脸军官」→ 首现定貌，后文换作「那护卫、那牌头、对方、那汉子、他」；
   - 如「漆黑／冰冷／沾血／焦黑／沉重／粗糙」连刷 6–7 次 → 删去可有可无的形容词或改用具体触感/动作代替。

【绝对红线（100% 严守）】
1. **严禁改动任何左右手（左/右）与东南西北方位、伤势状态、人数回合数与剧情事实**！保留每一句原有的「左」「右」字样。
2. **严禁新增任何 3.0 禁词**：冷芒、指腹、稳稳、眼底、霎时、瞬间、颔首、兵卡、暗记、暗沟、暗桩、暗礁、素手、纤手、眸、瞳、一丝、一抹、一缕、并非、并不、反倒、非但、不仅、而且、导致、造成、使得、呈现、速度、排山倒海、泰山压顶、冷笑、大喝、厉喝、那厮、算盘、兀自、蓦地一紧。
3. **严禁新增「被」「顺手」「顺势」**（防超整回配额），优先用主动动词或「叫」表被动。
4. **严禁在引号外新增「！」**；不可拆乱直角引号「」『』；尽量让句子比原句更精炼短促（不要拉长句子或段落）。
5. old_text 必须是原文该行**逐字完全一致的唯一子串**（通常 6~30 字），且同一行尽量合并为一条或互不重叠的替换。

【输出格式】
严格输出合法 JSON：
{
  "patches": [
    {
      "line": 行号整数,
      "old_text": "原文精确子串",
      "new_text": "脱帽轮换后的精炼文本"
    }
  ]
}`;

async function dedupeFile(file: string, hotspots: HotspotTerm[]): Promise<CacheEntry> {
  const lines = readFileSync(file, 'utf8').split('\n');
  const neededLines = new Set<number>();
  for (const h of hotspots) {
    for (const ln of h.lines) neededLines.add(ln);
  }
  const sorted = [...neededLines].sort((a, b) => a - b);
  const ctx = sorted.map((ln) => `L${ln}: ${lines[ln - 1]}`).join('\n');
  const list = hotspots
    .map((h) => `- 「${h.term}」：本节出现 ${h.count} 次（建议压至 ≤ ${h.targetMax} 次），位于行：${h.lines.map((x) => `L${x}`).join(',')}`)
    .join('\n');

  const userPrompt = `文件：${file}\n\n【本节超频装备名与固定标签清单】\n${list}\n\n【对应正文行】\n${ctx}`;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const effort = attempt <= 2 ? REASONING_EFFORT : attempt === 3 ? 'low' : 'none';
    const useModel = attempt === 4 ? 'deepseek-chat' : MODEL;
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(attempt <= 2 ? 120_000 : 75_000),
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
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const raw = data?.choices?.[0]?.message?.content || '{"patches":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(raw);
      } catch {
        const m = raw.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { patches: [] };
      }
      const patches: PatchItem[] = Array.isArray(parsed?.patches) ? parsed.patches : [];
      const usage = data?.usage || {};
      return {
        file,
        patches,
        prompt_tokens: Number(usage.prompt_tokens || 0),
        completion_tokens: Number(usage.completion_tokens || 0),
        cache_hit_tokens: Number(usage.prompt_cache_hit_tokens || 0),
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }
  throw new Error(`Failed dedupe on ${file}: ${String(lastErr)}`);
}

function quotesBalanced(s: string): boolean {
  return (
    (s.match(/「/g) || []).length === (s.match(/」/g) || []).length &&
    (s.match(/『/g) || []).length === (s.match(/』/g) || []).length
  );
}

function outsideBangCount(s: string): number {
  return (s.replace(/「[^」]*」/g, '').replace(/『[^』]*』/g, '').match(/！/g) || []).length;
}

function maxSentenceLen(s: string): number {
  let max = 0;
  for (const part of s.split(/[。！？]/)) {
    const cjk = (part.match(/[\u4e00-\u9fff，、：；「」『』]/g) || []).length;
    if (cjk > max) max = cjk;
  }
  return max;
}

async function main() {
  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY');
    process.exit(1);
  }
  const fresh = process.argv.includes('--fresh');

  const targets: { file: string; hotspots: HotspotTerm[] }[] = [];
  for (const v of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    for (const f of readdirSync(`drafts/${v}`)
      .filter((x) => /-s\d+\.md$/.test(x))
      .sort()) {
      const p = `drafts/${v}/${f}`;
      if (SKIP_FILES.has(p)) continue;
      const hs = detectHotspots(p);
      if (hs.length > 0) targets.push({ file: p, hotspots: hs });
    }
  }

  mkdirSync('reports', { recursive: true });
  if (fresh && existsSync(CACHE_PATH)) unlinkSync(CACHE_PATH);

  const cache = new Map<string, CacheEntry>();
  if (existsSync(CACHE_PATH)) {
    for (const ln of readFileSync(CACHE_PATH, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const e: CacheEntry = JSON.parse(ln);
        cache.set(e.file, e);
      } catch {}
    }
  }

  const todo = targets.filter((t) => !cache.has(t.file));
  console.log(`DEDUPE_START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} hotspot_files=${targets.length} cached=${targets.length - todo.length} todo=${todo.length}`);

  let done = targets.length - todo.length;
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= todo.length) return;
      const t = todo[i];
      const res = await dedupeFile(t.file, t.hotspots);
      cache.set(t.file, res);
      appendFileSync(CACHE_PATH, JSON.stringify(res) + '\n', 'utf8');
      done++;
      if (done % 20 === 0 || done === targets.length) {
        console.log(`PROGRESS ${done}/${targets.length}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, todo.length)) }, () => worker()));

  let applied = 0;
  let guardRejected = 0;
  let promptTok = 0;
  let compTok = 0;
  let cacheHit = 0;
  const touchedFiles: string[] = [];
  const logApplied: any[] = [];
  const logRejected: any[] = [];

  for (const t of targets) {
    const res = cache.get(t.file);
    if (!res) continue;
    promptTok += res.prompt_tokens;
    compTok += res.completion_tokens;
    cacheHit += res.cache_hit_tokens;

    const lines = readFileSync(t.file, 'utf8').split('\n');
    let changed = false;

    for (const p of res.patches) {
      if (!p.old_text || !p.new_text || p.old_text === p.new_text) continue;
      let targetIdx = -1;
      const hint = Number(p.line) - 1;
      for (const cand of [hint, hint - 1, hint + 1, hint - 2, hint + 2]) {
        if (cand >= 0 && cand < lines.length && lines[cand].includes(p.old_text)) {
          targetIdx = cand;
          break;
        }
      }
      if (targetIdx === -1) {
        guardRejected++;
        logRejected.push({ file: t.file, line: p.line, reason: 'old_text not found', p });
        continue;
      }
      const origLine = lines[targetIdx];
      if (origLine.split(p.old_text).length - 1 !== 1) {
        guardRejected++;
        logRejected.push({ file: t.file, line: targetIdx + 1, reason: 'ambiguous old_text', p });
        continue;
      }
      const oldBad = new Set(origLine.match(new RegExp(FORBIDDEN_NEW_RE.source, 'g')) || []);
      const newLine = origLine.replace(p.old_text, p.new_text);
      const newBad = (newLine.match(new RegExp(FORBIDDEN_NEW_RE.source, 'g')) || []).filter((w) => !oldBad.has(w));
      if (newBad.length > 0) {
        guardRejected++;
        logRejected.push({ file: t.file, line: targetIdx + 1, reason: `forbidden: ${newBad.join(',')}`, p });
        continue;
      }
      // Protect 被 / 顺手 / 顺势 count & left/right orientation
      if ((newLine.match(/被/g) || []).length > (origLine.match(/被/g) || []).length) {
        guardRejected++;
        logRejected.push({ file: t.file, line: targetIdx + 1, reason: 'new 被', p });
        continue;
      }
      if ((newLine.match(/顺手|顺势/g) || []).length > (origLine.match(/顺手|顺势/g) || []).length) {
        guardRejected++;
        logRejected.push({ file: t.file, line: targetIdx + 1, reason: 'new 顺手/顺势', p });
        continue;
      }
      if (
        (newLine.match(/左/g) || []).length !== (origLine.match(/左/g) || []).length ||
        (newLine.match(/右/g) || []).length !== (origLine.match(/右/g) || []).length
      ) {
        guardRejected++;
        logRejected.push({ file: t.file, line: targetIdx + 1, reason: 'altered 左/右', p });
        continue;
      }
      if (!quotesBalanced(newLine) || outsideBangCount(newLine) > outsideBangCount(origLine)) {
        guardRejected++;
        logRejected.push({ file: t.file, line: targetIdx + 1, reason: 'quotes/bang', p });
        continue;
      }
      const newLen = (newLine.match(/[\u4e00-\u9fff]/g) || []).length;
      const oldLen = (origLine.match(/[\u4e00-\u9fff]/g) || []).length;
      if (newLen > 218 && newLen > oldLen) {
        guardRejected++;
        logRejected.push({ file: t.file, line: targetIdx + 1, reason: `para wall ${newLen}`, p });
        continue;
      }
      if (maxSentenceLen(newLine) > 94 && maxSentenceLen(newLine) > maxSentenceLen(origLine)) {
        guardRejected++;
        logRejected.push({ file: t.file, line: targetIdx + 1, reason: `long sentence ${maxSentenceLen(newLine)}`, p });
        continue;
      }

      lines[targetIdx] = newLine;
      changed = true;
      applied++;
      logApplied.push({ file: t.file, line: targetIdx + 1, old: p.old_text, new: p.new_text });
    }

    if (changed) {
      touchedFiles.push(t.file);
      writeFileSync(t.file, lines.join('\n'), 'utf8');
    }
  }

  const cacheMiss = Math.max(0, promptTok - cacheHit);
  const estRmb = (cacheHit * 0.2 + cacheMiss * 2.0 + compTok * 3.0) / 1_000_000;

  writeFileSync(
    OUT_APPLIED,
    JSON.stringify(
      {
        summary: {
          hotspot_files: targets.length,
          modified_files: touchedFiles.length,
          applied,
          guard_rejected: guardRejected,
          prompt_tokens: promptTok,
          cache_hit_tokens: cacheHit,
          completion_tokens: compTok,
          est_rmb: Number(estRmb.toFixed(2)),
        },
        touched_files: touchedFiles,
        applied: logApplied,
        rejected: logRejected,
      },
      null,
      2
    ),
    'utf8'
  );

  console.log(
    `DEDUPE_DONE hotspot_files=${targets.length} modified=${touchedFiles.length} applied=${applied} guard_rejected=${guardRejected} est_rmb=${estRmb.toFixed(2)}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
