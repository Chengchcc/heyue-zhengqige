#!/usr/bin/env bun
/**
 * 《河岳正气歌》全书 60 整回 3D 空间、跨节连戏与单视角硬伤终审复核与安全落盘脚本
 *
 * 读取 reports/chapter-3d-audit.json（162 条），按回聚合，
 * 同时附上问题所在分节（±4行）及对照跨节（ref_section ±3行）上下文，
 * 由 deepseek-flash（reasoning_effort=high，25 并发）逐条终审去误报并输出最小精准替换，
 * 经本地 3.0 禁词/引号/字数墙护栏校验后落盘至对应 drafts/volN/chXX-s0Y.md。
 */
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, unlinkSync } from 'fs';

interface ChapterIssue {
  chapter: string;
  file: string;
  section: string;
  line: number;
  ref_section?: string;
  ref_line?: number;
  type: string;
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
  fix_hint: string;
}

interface ApprovedPatch {
  file: string;
  line: number;
  action: 'FIX' | 'SKIP';
  old_text: string;
  new_text: string;
  note: string;
}

interface ChapterPatchResult {
  chapter: string;
  patches: ApprovedPatch[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '25', 10));
const CACHE_PATH = 'reports/chapter-3d-patch-cache.jsonl';
const OUT_APPLIED = 'reports/chapter-3d-fixes-applied.json';

const FORBIDDEN_NEW_RE =
  /指腹|稳稳|眼底|霎时|瞬间|冷芒|颔首|兵卡|暗记|暗沟|暗桩|暗礁|礁石|素手|纤手|眸|瞳|一丝|一抹|一缕|并非|并不|反倒|非但|岂不是|不仅|而且|并且|致使|导致|造成|使得|呈现|船速|车速|语速|船艏|船艉|排山倒海|泰山压顶|皮笑肉不笑|狞笑|横肉|视线|本能|动脉|肺叶|与此同时|硬生生|赫然|犹自|斑驳|细碎|促狭|捉狭|虎目|虎躯|魂飞天外|魂飞魄散|亡魂皆冒|电光石火|鸦雀无声|面无人色|目眦欲裂|心胆俱裂|喇嘛|本座|坛主|最后通牒|真定卫|十指紧扣|十指轻扣|那厮|算盘|蓦地一紧|兀自/;

const SYSTEM_PROMPT = `你是传统武侠长篇《河岳正气歌》的总编兼 3D 连续性终审官。
你面前的是一回内经整回 3D 连续性审计标出的跨节道具、衣着、伤势、站位、方位、时序与单视角抢跑问题，附带问题所在行及跨节对照行的完整上下文。
请逐条严谨复核：

【判断原则：真穿帮必修，误判坚决 SKIP】
1. 必须 SKIP（不改）的情况：
   - 审计物理推演有误（例如：钢刀自前腹刺入、持刀人在身前攥着刀柄，受伤者「向后退步挣脱」其实是合乎物理的！千万别听审计瞎改成「向前迎刃」）；
   - 原文已合理隐含过渡（例如跨节间正常换装/休整），或改动会破坏既有剧情事实、人物关系与历史年份；
   - 原文单视角在当时的光线/距离下其实说得通。
2. 必须 FIX（最小微创精准修补）的情况：
   - 确凿的跨节道具/衣着/伤势硬撞（如明觉脱衣未穿回又扯衣襟、朝阳连跳三次、两只骨灰坛写成一只、左臂垂晃抬不起又抬左手按伤、院门踹飞后虚掩如初、勘合既在贴胸袋又在提盒、青霜剑斜背变腰悬、斗篷解下两次、银牌既留老掌柜又给周衡、油麻绳分完又出现）；
   - 确凿的方位/风向/时序/居所矛盾（如往东变往南、照壁坪北变坪西、朔风西吹变东吹、十年不见变二十四年、明夜行动写成昨夜、ch52 冯守拙今早出城却称前两日备马、ch54 s04 小客房喝粥与 s05 土炕醒来衔接缝、ch01-s04 L51 东侧仰跌撞阶西石栏）；
   - 确凿的三只手与左右手打架（如两手占满又抄响筒/推门/抽匕、右肩削剑变左肩）；
   - 确凿的单视角身份抢跑（如 ch45-s01 L39 沙无尘未叫破前旁白直呼其名，改为「那灰褐旧氅刀客」或「来人」）。

【修改铁律（100% 严守）】
- file 必须原样填写待修的精确相对路径（如 drafts/vol1/ch01-s04.md）。
- old_text 必须是该文件该行中**逐字完全一致的唯一子串**（通常 10~45 字）；切勿在同一行输出彼此重叠的两条 FIX。
- 绝不篡改大剧情、人物本名、元代官制（真定翼等）；不新增或删除整行。
- new_text 必须地道金庸古白话，**严禁**引入任何 3.0 禁词（指腹、稳稳、眼底、霎时、瞬间、冷芒、颔首、兵卡、暗记、暗沟、暗桩、暗礁、素手、纤手、眸、瞳、一丝、一抹、一缕、并非、并不、反倒、非但、不仅、而且、导致、造成、使得、呈现、速度、车速、语速、船速、船艏、排山倒海、泰山压顶、冷笑、那厮、算盘、蓦地一紧、兀自、高企、近距、高速、全程、怼）。
- 避免新增「顺手/顺势」或「被」字（防超单节/整回限额，优先用主动动词或「叫」表被动）；避免写顿号长前置定语（如「XX、XX的YY」）；引号外严禁新增「！」；直角引号「」『』成对闭合；单句不超 90 字、逗号不超过 4 个；整段不超 215 字。

【输出格式】
严格只输出合法 JSON：
{
  "patches": [
    {
      "file": "drafts/volX/chXX-s0Y.md",
      "line": 行号整数,
      "action": "FIX" | "SKIP",
      "old_text": "原文精确子串（SKIP 留空）",
      "new_text": "替换后文本（SKIP 留空）",
      "note": "极简理由（15字以内）"
    }
  ]
}`;

function buildPrompt(chapter: string, issues: ChapterIssue[]): string {
  const [vol, ch] = chapter.split('/');
  const fileMap = new Map<string, Set<number>>();
  const addLines = (file: string, center: number, pad: number) => {
    if (!existsSync(file)) return;
    if (!fileMap.has(file)) fileMap.set(file, new Set());
    const total = readFileSync(file, 'utf8').split('\n').length;
    for (let d = -pad; d <= pad; d++) {
      const ln = center + d;
      if (ln >= 1 && ln <= total) fileMap.get(file)!.add(ln);
    }
  };

  for (const it of issues) {
    addLines(it.file, it.line, 4);
    if (it.ref_section && it.ref_line) {
      const refFile = `drafts/${vol}/${ch}-${it.ref_section}.md`;
      addLines(refFile, Number(it.ref_line), 3);
    }
  }

  const ctxParts: string[] = [];
  for (const [f, set] of [...fileMap.entries()].sort()) {
    const lines = readFileSync(f, 'utf8').split('\n');
    const sorted = [...set].sort((a, b) => a - b);
    const body = sorted
      .filter((ln) => lines[ln - 1].trim())
      .map((ln) => `L${ln}: ${lines[ln - 1]}`)
      .join('\n');
    ctxParts.push(`=== ${f} ===\n${body}`);
  }

  const list = issues
    .map(
      (it, i) =>
        `${i + 1}. [${it.severity}/${it.type}] ${it.file}:L${it.line}${
          it.ref_section ? ` (对照 ${it.ref_section}:L${it.ref_line || ''})` : ''
        } | ${it.reason}\n   原: ${it.quote}\n   建议: ${it.fix_hint}`
    )
    .join('\n');

  return `回次：${chapter}\n\n【相关正文及跨节对照上下文】\n${ctxParts.join('\n\n')}\n\n【待复核清单（${issues.length} 条）】\n${list}`;
}

async function reviewChapter(chapter: string, issues: ChapterIssue[]): Promise<ChapterPatchResult> {
  const userPrompt = buildPrompt(chapter, issues);

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const effort = attempt <= 2 ? REASONING_EFFORT : attempt === 3 ? 'low' : 'none';
    const useModel = attempt === 4 ? 'deepseek-chat' : MODEL;
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(attempt <= 2 ? 150_000 : 90_000),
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
      const patches: ApprovedPatch[] = Array.isArray(parsed?.patches) ? parsed.patches : [];
      const usage = data?.usage || {};
      return {
        chapter,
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
  throw new Error(`Failed review on ${chapter}: ${String(lastErr)}`);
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
  const auditData = JSON.parse(readFileSync('reports/chapter-3d-audit.json', 'utf8'));
  const byCh = new Map<string, ChapterIssue[]>();
  for (const it of auditData.issues as ChapterIssue[]) {
    if (!byCh.has(it.chapter)) byCh.set(it.chapter, []);
    byCh.get(it.chapter)!.push(it);
  }
  const chapters = [...byCh.keys()].sort();

  mkdirSync('reports', { recursive: true });
  if (fresh && existsSync(CACHE_PATH)) unlinkSync(CACHE_PATH);

  const cache = new Map<string, ChapterPatchResult>();
  if (existsSync(CACHE_PATH)) {
    for (const ln of readFileSync(CACHE_PATH, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const e: ChapterPatchResult = JSON.parse(ln);
        cache.set(e.chapter, e);
      } catch {}
    }
  }

  const todo = chapters.filter((c) => !cache.has(c));
  console.log(`CH3D_PATCH_START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} chapters=${chapters.length} cached=${chapters.length - todo.length} todo=${todo.length}`);

  let done = chapters.length - todo.length;
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= todo.length) return;
      const ch = todo[i];
      const res = await reviewChapter(ch, byCh.get(ch)!);
      cache.set(ch, res);
      appendFileSync(CACHE_PATH, JSON.stringify(res) + '\n', 'utf8');
      done++;
      if (done % 10 === 0 || done === chapters.length) {
        console.log(`PROGRESS ${done}/${chapters.length}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, todo.length)) }, () => worker()));

  let applied = 0;
  let skipped = 0;
  let guardRejected = 0;
  let promptTok = 0;
  let compTok = 0;
  let cacheHit = 0;
  const touchedFiles = new Set<string>();
  const logApplied: any[] = [];
  const logRejected: any[] = [];

  for (const ch of chapters) {
    const res = cache.get(ch);
    if (!res) continue;
    promptTok += res.prompt_tokens;
    compTok += res.completion_tokens;
    cacheHit += res.cache_hit_tokens;

    // Group patches by file
    const perFile = new Map<string, ApprovedPatch[]>();
    for (const p of res.patches) {
      if (p.action !== 'FIX' || !p.old_text || !p.new_text || p.old_text === p.new_text) {
        skipped++;
        continue;
      }
      if (!p.file || !existsSync(p.file)) {
        guardRejected++;
        logRejected.push({ chapter: ch, reason: 'invalid file', p });
        continue;
      }
      if (!perFile.has(p.file)) perFile.set(p.file, []);
      perFile.get(p.file)!.push(p);
    }

    for (const [f, plist] of perFile.entries()) {
      const lines = readFileSync(f, 'utf8').split('\n');
      let changed = false;

      for (const p of plist) {
        let targetIdx = -1;
        const hint = Number(p.line) - 1;
        for (const cand of [hint, hint - 1, hint + 1, hint - 2, hint + 2, hint - 3, hint + 3]) {
          if (cand >= 0 && cand < lines.length && lines[cand].includes(p.old_text)) {
            targetIdx = cand;
            break;
          }
        }
        if (targetIdx === -1) {
          for (let k = 0; k < lines.length; k++) {
            if (lines[k].includes(p.old_text)) {
              targetIdx = k;
              break;
            }
          }
        }
        if (targetIdx === -1) {
          guardRejected++;
          logRejected.push({ file: f, line: p.line, reason: 'old_text not found', p });
          continue;
        }
        const origLine = lines[targetIdx];
        if (origLine.split(p.old_text).length - 1 !== 1) {
          guardRejected++;
          logRejected.push({ file: f, line: targetIdx + 1, reason: 'ambiguous old_text', p });
          continue;
        }
        const oldBad = new Set(origLine.match(new RegExp(FORBIDDEN_NEW_RE.source, 'g')) || []);
        const newLine = origLine.replace(p.old_text, p.new_text);
        const newBad = (newLine.match(new RegExp(FORBIDDEN_NEW_RE.source, 'g')) || []).filter((w) => !oldBad.has(w));
        if (newBad.length > 0) {
          guardRejected++;
          logRejected.push({ file: f, line: targetIdx + 1, reason: `forbidden: ${newBad.join(',')}`, p });
          continue;
        }
        if (!quotesBalanced(newLine) || outsideBangCount(newLine) > outsideBangCount(origLine)) {
          guardRejected++;
          logRejected.push({ file: f, line: targetIdx + 1, reason: 'quotes/bang', p });
          continue;
        }
        const newLen = (newLine.match(/[\u4e00-\u9fff]/g) || []).length;
        const oldLen = (origLine.match(/[\u4e00-\u9fff]/g) || []).length;
        if (newLen > 218 && newLen > oldLen) {
          guardRejected++;
          logRejected.push({ file: f, line: targetIdx + 1, reason: `para wall ${newLen}`, p });
          continue;
        }
        if (maxSentenceLen(newLine) > 94 && maxSentenceLen(newLine) > maxSentenceLen(origLine)) {
          guardRejected++;
          logRejected.push({ file: f, line: targetIdx + 1, reason: `long sentence ${maxSentenceLen(newLine)}`, p });
          continue;
        }

        lines[targetIdx] = newLine;
        changed = true;
        applied++;
        logApplied.push({ file: f, line: targetIdx + 1, old: p.old_text, new: p.new_text, note: p.note });
      }

      if (changed) {
        touchedFiles.add(f);
        writeFileSync(f, lines.join('\n'), 'utf8');
      }
    }
  }

  const cacheMiss = Math.max(0, promptTok - cacheHit);
  const estRmb = (cacheHit * 0.2 + cacheMiss * 2.0 + compTok * 3.0) / 1_000_000;

  writeFileSync(
    OUT_APPLIED,
    JSON.stringify(
      {
        summary: {
          chapters_reviewed: chapters.length,
          files_modified: touchedFiles.size,
          applied,
          skipped,
          guard_rejected: guardRejected,
          prompt_tokens: promptTok,
          cache_hit_tokens: cacheHit,
          completion_tokens: compTok,
          est_rmb: Number(estRmb.toFixed(2)),
        },
        touched_files: [...touchedFiles].sort(),
        applied: logApplied,
        rejected: logRejected,
      },
      null,
      2
    ),
    'utf8'
  );

  console.log(
    `CH3D_PATCH_DONE chapters=${chapters.length} modified_files=${touchedFiles.size} applied=${applied} skipped=${skipped} guard_rejected=${guardRejected} est_rmb=${estRmb.toFixed(2)}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
