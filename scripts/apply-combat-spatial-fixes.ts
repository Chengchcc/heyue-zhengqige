#!/usr/bin/env bun
/**
 * 《河岳正气歌》全本武打 3D 空间物理硬伤终审复核与安全修补脚本
 *
 * 读取 reports/combat-spatial-audit.json（187 条空间/物理/左右手/回合/道具问题），
 * 跳过已手工重写的 drafts/vol1/ch01-s04.md，按文件聚合、给出前后 ±5 行上下文，
 * 由 deepseek-flash（reasoning_effort=high，30 并发）逐条终审去误报并输出最小精准替换，
 * 经本地 3.0 禁词/引号/字数墙护栏校验后落盘至 drafts/volN/chXX-s0Y.md。
 */
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, unlinkSync } from 'fs';

interface SpatialIssue {
  file: string;
  line: number;
  end_line?: number;
  type: string;
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
  fix_hint: string;
}

interface ApprovedPatch {
  line: number;
  action: 'FIX' | 'SKIP';
  old_text: string;
  new_text: string;
  note: string;
}

interface FilePatchResult {
  file: string;
  patches: ApprovedPatch[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '30', 10));
const CACHE_PATH = 'reports/combat-patch-cache.jsonl';
const OUT_APPLIED = 'reports/combat-fixes-applied.json';
const SKIP_FILES = new Set(['drafts/vol1/ch01-s04.md']);

const FORBIDDEN_NEW_RE =
  /指腹|稳稳|眼底|霎时|瞬间|冷芒|颔首|兵卡|暗记|暗沟|暗桩|暗礁|礁石|素手|纤手|眸|瞳|一丝|一抹|一缕|并非|并不|反倒|非但|岂不是|不仅|而且|并且|致使|导致|造成|使得|呈现|船速|车速|语速|船艏|船艉|排山倒海|泰山压顶|皮笑肉不笑|狞笑|横肉|视线|本能|动脉|肺叶|与此同时|硬生生|赫然|犹自|斑驳|细碎|促狭|捉狭|虎目|虎躯|魂飞天外|魂飞魄散|亡魂皆冒|电光石火|鸦雀无声|面无人色|目眦欲裂|心胆俱裂|喇嘛|本座|坛主|最后通牒|真定卫|十指紧扣|十指轻扣|那厮|算盘|蓦地一紧/;

const SYSTEM_PROMPT = `你是传统武侠长篇《河岳正气歌》的「邵氏武打动作总指导 ＋ 终审编辑」。
你面前的是一节武打正文及 3D 空间审计标出的疑似物理／站位／左右手／伤势／回合道具硬伤。
请逐条严谨复核：

【判断原则】
1. 必须 SKIP（不改）的情况：
   - 审计误读了武侠轻功、借力打力或场景切换；
   - 原文动作在 3D 几何与伤势上其实说得通，没必要画蛇添足。
2. 必须 FIX（精准微创修补）的情况：
   - 确凿的左右手打架（如刚写左手握刀、两行后拍中握刀右肘；未换手断拐突现另一手；左臂已废又用左手紧按伤口；两手占满凭空长出第三只手）；
   - 确凿的站位／朝向／受力方向反转（如背靠背成一排却刀捅后心；面北站南岸被北来劲力震得向后摔进北潭；邵敬先在阶下仰头喊却写「居高临下」；马向左偏却用左肩撞右侧敌马；前有敌阵写成「身后」）；
   - 确凿的道具／人数／回合硬撞（如铁链沉底两次；扔掉矿镐未拾回又双手抡镐；右锏同时在假山后与角门石阶；六好手兵器数对不上；前文沙无尘劈箭写成沈荇挑飞）。

【修改铁律（100% 严守）】
- old_text 必须是原文该行**逐字完全一致的唯一子串**（通常 10~45 字）；如同一问题涉及两行（例如前后两处要对齐），可输出两条对应各自 line 的 FIX，但同一行不可重叠。
- 绝不篡改大剧情、人物姓名、年龄、年份与元代官制；不新增或删除整行。
- new_text 必须地道金庸古白话，**严禁**引入任何 3.0 禁词（指腹、稳稳、眼底、霎时、瞬间、冷芒、颔首、兵卡、暗记、暗沟、暗桩、暗礁、素手、纤手、眸、瞳、一丝、一抹、一缕、并非、并不、反倒、非但、不仅、而且、导致、造成、使得、呈现、速度、车速、语速、船速、船艏、排山倒海、泰山压顶、冷笑、那厮、算盘、蓦地一紧、高企、近距、高速、全程、怼）。
- 引号外严禁新增「！」；直角引号「」『』成对闭合；单句不超 90 字；整段不超 215 字。

【输出格式】
严格输出合法 JSON：
{
  "patches": [
    {
      "line": 原行号整数,
      "action": "FIX" | "SKIP",
      "old_text": "原文精确子串（SKIP 留空）",
      "new_text": "替换后文本（SKIP 留空）",
      "note": "极简理由（15字以内）"
    }
  ]
}`;

function buildPrompt(file: string, lines: string[], issues: SpatialIssue[]): string {
  const needed = new Set<number>();
  for (const it of issues) {
    const anchors = [it.line];
    if (it.end_line) anchors.push(it.end_line);
    for (const a of anchors) {
      for (let d = -4; d <= 4; d++) {
        const ln = a + d;
        if (ln >= 1 && ln <= lines.length && lines[ln - 1].trim()) needed.add(ln);
      }
    }
  }
  const sorted = [...needed].sort((a, b) => a - b);
  const ctx = sorted.map((ln) => `L${ln}: ${lines[ln - 1]}`).join('\n');
  const list = issues
    .map(
      (it, i) =>
        `${i + 1}. [${it.severity}/${it.type}] L${it.line}${it.end_line ? `-L${it.end_line}` : ''} | ${it.reason}\n   原: ${it.quote}\n   建议: ${it.fix_hint}`
    )
    .join('\n');
  return `文件：${file}\n\n【相关武打正文及上下文】\n${ctx}\n\n【待复核空间硬伤清单（${issues.length} 条）】\n${list}`;
}

async function reviewFile(file: string, issues: SpatialIssue[]): Promise<FilePatchResult> {
  const lines = readFileSync(file, 'utf8').split('\n');
  const userPrompt = buildPrompt(file, lines, issues);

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
          reasoning_effort: REASONING_EFFORT,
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
  throw new Error(`Failed on ${file}: ${String(lastErr)}`);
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
  const auditData = JSON.parse(readFileSync('reports/combat-spatial-audit.json', 'utf8'));
  const byFile = new Map<string, SpatialIssue[]>();
  for (const it of auditData.issues as SpatialIssue[]) {
    if (SKIP_FILES.has(it.file)) continue;
    if (!byFile.has(it.file)) byFile.set(it.file, []);
    byFile.get(it.file)!.push(it);
  }
  const files = [...byFile.keys()].sort();

  mkdirSync('reports', { recursive: true });
  if (fresh && existsSync(CACHE_PATH)) unlinkSync(CACHE_PATH);

  const cache = new Map<string, FilePatchResult>();
  if (existsSync(CACHE_PATH)) {
    for (const ln of readFileSync(CACHE_PATH, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const e: FilePatchResult = JSON.parse(ln);
        cache.set(e.file, e);
      } catch {}
    }
  }

  const todo = files.filter((f) => !cache.has(f));
  console.log(`COMBAT_PATCH_START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} files=${files.length} cached=${files.length - todo.length} todo=${todo.length}`);

  let done = files.length - todo.length;
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= todo.length) return;
      const f = todo[i];
      const res = await reviewFile(f, byFile.get(f)!);
      cache.set(f, res);
      appendFileSync(CACHE_PATH, JSON.stringify(res) + '\n', 'utf8');
      done++;
      if (done % 15 === 0 || done === files.length) {
        console.log(`PROGRESS ${done}/${files.length}`);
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
  const touchedFiles: string[] = [];
  const logApplied: any[] = [];
  const logRejected: any[] = [];

  for (const f of files) {
    const res = cache.get(f);
    if (!res) continue;
    promptTok += res.prompt_tokens;
    compTok += res.completion_tokens;
    cacheHit += res.cache_hit_tokens;

    const lines = readFileSync(f, 'utf8').split('\n');
    let fileChanged = false;

    for (const p of res.patches) {
      if (p.action !== 'FIX' || !p.old_text || !p.new_text || p.old_text === p.new_text) {
        skipped++;
        continue;
      }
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
      fileChanged = true;
      applied++;
      logApplied.push({ file: f, line: targetIdx + 1, old: p.old_text, new: p.new_text, note: p.note });
    }

    if (fileChanged) {
      touchedFiles.push(f);
      writeFileSync(f, lines.join('\n'), 'utf8');
    }
  }

  const cacheMiss = Math.max(0, promptTok - cacheHit);
  const estRmb = (cacheHit * 0.2 + cacheMiss * 2.0 + compTok * 3.0) / 1_000_000;

  writeFileSync(
    OUT_APPLIED,
    JSON.stringify(
      {
        summary: {
          files_reviewed: files.length,
          files_modified: touchedFiles.length,
          applied,
          skipped,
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
    `COMBAT_PATCH_DONE reviewed=${files.length} modified=${touchedFiles.length} applied=${applied} skipped=${skipped} guard_rejected=${guardRejected} est_rmb=${estRmb.toFixed(2)}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
