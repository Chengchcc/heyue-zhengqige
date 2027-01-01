#!/usr/bin/env bun
/**
 * 《河岳正气歌》全本语病终审复核与安全落盘脚本
 *
 * 读取 reports/grammar-llm-audit.json（1,342 条候选），按文件聚合，
 * 仅截取每条问题所在行及前后各 1 行上下文，交由 deepseek-flash（high 思考）
 * 逐条「终审复核（踢掉误报 + 输出严守 3.0 禁词的最小精准替换）」，
 * 再经本地确定性校验后写入 drafts/volN/chXX-s0Y.md，并输出完整修改账单 reports/grammar-fixes-applied.json。
 */
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, unlinkSync } from 'fs';

interface AuditIssue {
  file: string;
  line: number;
  type: string;
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
  suggestion: string;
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
const CACHE_PATH = 'reports/grammar-patch-cache.jsonl';
const OUT_APPLIED = 'reports/grammar-fixes-applied.json';

// 绝对禁止由替换新引入的 3.0 封禁词
const FORBIDDEN_NEW_RE =
  /指腹|稳稳|眼底|霎时|瞬间|冷芒|颔首|兵卡|暗记|暗桩|暗礁|礁石|素手|纤手|眸|瞳|一丝|一抹|一缕|并非|并不|反倒|非但|岂不是|不仅|而且|并且|致使|导致|造成|使得|呈现|船速|车速|语速|船艏|船艉|排山倒海|泰山压顶|皮笑肉不笑|狞笑|横肉|视线|本能|动脉|肺叶|与此同时|硬生生|赫然|犹自|斑驳|细碎|促狭|捉狭|虎目|虎躯|魂飞天外|魂飞魄散|亡魂皆冒|电光石火|鸦雀无声|面无人色|目眦欲裂|心胆俱裂|喇嘛|本座|坛主|最后通牒|真定卫|十指紧扣|十指轻扣/;

const SYSTEM_PROMPT = `你是传统武侠长篇《河岳正气歌》的终审大总编。
你面前的是一节正文中初筛标出的若干处「疑似语病／错别字／搭配不当／现代腔」及其所在完整行与前后上下文。
请以极高的古白话鉴赏力逐条复核：

【判断原则：真病必修，误报坚决 SKIP】
1. 必须 SKIP（不改）的情况：
   - 初筛误读断句或常识错误（例如把「云台山长青灰布袍」误读成「云台山长青」、把「九十三骑（百户+92部下）」误判算术错、把「右手按左袖」误判方位错）。
   - 改动了正史专名或人物本名（绝不能把元代「真定翼」改「真定卫」、绝不能改人名如甘大成/甘二成/沈荇/周衡等，除非确凿是同音打字错如「余动→余震」「冷晒→冷哂」「拔马→拨马」「碳脸→炭脸」「飘在船侧→漂在船侧」「楞→愣」「栓→拴」「驼着→驮着」「分辨→分辩」）。
   - 原文已是地道流畅的金庸古白话、口语或有意为之的短促武打节奏（如「打桥南」「发足」「颔下」「自便便是」「不答反动」「叫…一擦」），改了反而失味或变成现代书面腔。
   - 若某条标出的逻辑冲突需跨段改剧情事实（如推翻前文已发生的打斗招数或道具状态），除非能在该句内自然微调且不违背上下文，否则 SKIP 并在 note 标明。
2. 必须 FIX（精准微创修复）的情况：
   - 确凿的错别字、多字、漏字、标点漏逗号（如「油泥身子」→「油泥，身子」、「五个黑字」数错实为「六个黑字」、「冷火」→「柴火」、「赤着双脚踏着旧布鞋」→「趿着旧布鞋」、「半尺深血口」→「半尺长血口」、「枪杆背」→「枪杆」）。
   - 确凿的语病、句式杂糅、主语断裂、动作物理矛盾、比喻冲突（如「铁墙蜂拥」、「炸响了一阵…铜铃大作」、「仰身后仰」、「右锏空门大开」、「沉气坠马」步战写坠马）。
   - 确凿的语义重复（如「约莫六十上下」、「清清楚楚亲眼目睹」、「不过五招…竟在五招之内」、「莫单独…落单」、「丝毫未损对方分毫」）。
   - 确凿的现代词／网络俚语（如「船艏、车速、语速、速度、高速、近距、高企、到极致、全程、最后通牒、怼、呈现、不仅」等）。

【修改铁律（100% 严守，违者废票）】
- old_text 必须是原文该行中**逐字完全一致的唯一子串**（通常 8~35 字，足够定位即可，尽量不要抄整行 150 字）。
- 同一行若有多条问题相互重叠，合并成一条最简洁的 FIX，其余重叠条标 SKIP。
- new_text 必须地道金庸古白话，**严禁**引入任何以下词：指腹、稳稳、眼底、霎时、瞬间、冷芒、颔首、兵卡、暗记、暗桩、暗礁、礁石、素手、纤手、眸、瞳、一丝、一抹、一缕、并非、并不、反倒、非但、岂不是、不仅、而且、并且、致使、导致、造成、使得、呈现、速度、车速、语速、船速、船艏、排山倒海、泰山压顶、皮笑肉不笑、狞笑、横肉、视线、本能、动脉、肺叶、与此同时、硬生生、赫然、犹自、斑驳、细碎、虎目、冷笑（避免新增「冷笑」防超整回上限）。
- 引号外严禁新增感叹号「！」；直角引号「」『』必须成对闭合；单句切勿拉长超过 90 字；整段切勿超过 215 字。

【输出格式】
严格输出合法 JSON：
{
  "patches": [
    {
      "line": 原行号整数,
      "action": "FIX" | "SKIP",
      "old_text": "原文精确子串（SKIP 时留空字符串）",
      "new_text": "替换后文本（SKIP 时留空字符串）",
      "note": "极简理由（12字以内）"
    }
  ]
}`;

function buildPrompt(file: string, lines: string[], issues: AuditIssue[]): string {
  const needed = new Set<number>();
  for (const it of issues) {
    for (let d = -1; d <= 1; d++) {
      const ln = it.line + d;
      if (ln >= 1 && ln <= lines.length && lines[ln - 1].trim()) needed.add(ln);
    }
  }
  const sortedLines = [...needed].sort((a, b) => a - b);
  const ctx = sortedLines.map((ln) => `L${ln}: ${lines[ln - 1]}`).join('\n');
  const issueList = issues
    .map(
      (it, idx) =>
        `${idx + 1}. [${it.severity}/${it.type}] L${it.line} | 病灶: ${it.reason}\n   原片段: ${it.quote}\n   初筛建议: ${it.suggestion}`
    )
    .join('\n');
  return `文件：${file}\n\n【相关正文及上下文】\n${ctx}\n\n【待复核初筛清单（共 ${issues.length} 条）】\n${issueList}`;
}

async function reviewFile(file: string, issues: AuditIssue[]): Promise<FilePatchResult> {
  const lines = readFileSync(file, 'utf8').split('\n');
  const userPrompt = buildPrompt(file, lines, issues);

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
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
  throw new Error(`Failed review on ${file}: ${String(lastErr)}`);
}

function quotesBalanced(s: string): boolean {
  const c1 = (s.match(/「/g) || []).length === (s.match(/」/g) || []).length;
  const c2 = (s.match(/『/g) || []).length === (s.match(/』/g) || []).length;
  return c1 && c2;
}

function outsideBangCount(s: string): number {
  const stripped = s.replace(/「[^」]*」/g, '').replace(/『[^』]*』/g, '');
  return (stripped.match(/！/g) || []).length;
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
  const dryRun = process.argv.includes('--dry-run');
  const auditData = JSON.parse(readFileSync('reports/grammar-llm-audit.json', 'utf8'));
  const byFile = new Map<string, AuditIssue[]>();
  for (const it of auditData.issues as AuditIssue[]) {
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
  console.log(`REVIEW_START model=${MODEL} effort=${REASONING_EFFORT} concurrency=${CONCURRENCY} files=${files.length} cached=${files.length - todo.length} todo=${todo.length}`);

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
      if (done % 30 === 0 || done === files.length) {
        console.log(`PROGRESS ${done}/${files.length}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, todo.length)) }, () => worker()));

  // Apply validated patches deterministically
  let appliedCount = 0;
  let skippedCount = 0;
  let rejectedGuardCount = 0;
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
        skippedCount++;
        continue;
      }
      // Find target line (exact or +/-2)
      let targetIdx = -1;
      const hint = Number(p.line) - 1;
      for (const cand of [hint, hint - 1, hint + 1, hint - 2, hint + 2]) {
        if (cand >= 0 && cand < lines.length && lines[cand].includes(p.old_text)) {
          targetIdx = cand;
          break;
        }
      }
      if (targetIdx === -1) {
        rejectedGuardCount++;
        logRejected.push({ file: f, line: p.line, reason: 'old_text not found', p });
        continue;
      }
      const origLine = lines[targetIdx];
      // Must occur once on that line
      if (origLine.split(p.old_text).length - 1 !== 1) {
        rejectedGuardCount++;
        logRejected.push({ file: f, line: targetIdx + 1, reason: 'ambiguous old_text', p });
        continue;
      }
      // Check newly introduced forbidden words
      const oldBad = new Set((origLine.match(new RegExp(FORBIDDEN_NEW_RE.source, 'g')) || []));
      const newLine = origLine.replace(p.old_text, p.new_text);
      const newBad = (newLine.match(new RegExp(FORBIDDEN_NEW_RE.source, 'g')) || []).filter((w) => !oldBad.has(w));
      if (newBad.length > 0) {
        rejectedGuardCount++;
        logRejected.push({ file: f, line: targetIdx + 1, reason: `introduced forbidden: ${newBad.join(',')}`, p });
        continue;
      }
      // Check quotes balanced, no new outside bangs, paragraph <= 220 CJK, sentence <= 95
      if (!quotesBalanced(newLine)) {
        rejectedGuardCount++;
        logRejected.push({ file: f, line: targetIdx + 1, reason: 'unbalanced quotes', p });
        continue;
      }
      if (outsideBangCount(newLine) > outsideBangCount(origLine)) {
        rejectedGuardCount++;
        logRejected.push({ file: f, line: targetIdx + 1, reason: 'new outside bang', p });
        continue;
      }
      const newLen = (newLine.match(/[\u4e00-\u9fff]/g) || []).length;
      const oldLen = (origLine.match(/[\u4e00-\u9fff]/g) || []).length;
      if (newLen > 218 && newLen > oldLen) {
        rejectedGuardCount++;
        logRejected.push({ file: f, line: targetIdx + 1, reason: `para wall ${newLen}`, p });
        continue;
      }
      if (maxSentenceLen(newLine) > 94 && maxSentenceLen(newLine) > maxSentenceLen(origLine)) {
        rejectedGuardCount++;
        logRejected.push({ file: f, line: targetIdx + 1, reason: `long sentence ${maxSentenceLen(newLine)}`, p });
        continue;
      }
      // Protect canon names from accidental corruption
      if (origLine.includes('真定翼') && !newLine.includes('真定翼')) {
        rejectedGuardCount++;
        logRejected.push({ file: f, line: targetIdx + 1, reason: 'protected 真定翼', p });
        continue;
      }
      if (origLine.includes('甘二成') && !newLine.includes('甘二成')) {
        rejectedGuardCount++;
        logRejected.push({ file: f, line: targetIdx + 1, reason: 'protected 甘二成', p });
        continue;
      }

      lines[targetIdx] = newLine;
      fileChanged = true;
      appliedCount++;
      logApplied.push({ file: f, line: targetIdx + 1, old: p.old_text, new: p.new_text, note: p.note });
    }

    if (fileChanged) {
      touchedFiles.push(f);
      if (!dryRun) writeFileSync(f, lines.join('\n'), 'utf8');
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
          applied: appliedCount,
          skipped_by_editor: skippedCount,
          rejected_by_guard: rejectedGuardCount,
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
    `PATCH_DONE reviewed=${files.length} modified_files=${touchedFiles.length} applied=${appliedCount} skipped=${skippedCount} guard_rejected=${rejectedGuardCount} est_rmb=${estRmb.toFixed(2)}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
