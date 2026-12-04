#!/usr/bin/env bun
/**
 * Triple-Gate Verifier for《青衫孤剑录》(v2 — Empirically Calibrated to 10 Jin Yong Novels).
 *
 * Runs three quantitative gates on every section/chapter:
 *   1. Jin Yong Empirical Style & Anti-Westernized-CN Gate (STYLE_OVER)
 *   2. Writing-Craft & Anti-Goodhart Gate (CRAFT_OVER)
 *   3. Yuan-Era Lexicon + Anti-Web-Wuxia + Canon Firewall Gate (ERA_OVER)
 *
 * Usage:
 *   bun scripts/verify-chapters.ts [drafts/vol1/ch01-s01.md ...] [--write-telemetry]
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

interface Hit {
  line: number;
  match: string;
}

function isSceneBreak(trimmed: string): boolean {
  return /^(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}$/.test(trimmed);
}

function countCjk(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
}

function std(vals: number[]): number {
  if (vals.length === 0) return 0;
  const m = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.sqrt(vals.reduce((a, x) => a + (x - m) ** 2, 0) / vals.length);
}

function collectDraftFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectDraftFiles(full));
    } else if (/^ch\d+(?:-s\d+)?\.md$/.test(entry)) {
      out.push(full);
    }
  }
  return out.sort();
}

function extractNarrative6Grams(narrative: string): Set<string> {
  const skip = [
    '周衡',
    '沈荇',
    '段无咎',
    '耿山',
    '严筠',
    '葛知微',
    '樊轻舟',
    '孟鹤年',
    '严修明',
    '寂岩禅师',
    '贡嘎法王',
    '渡严大师',
    '祝烈',
    '崔伯谦',
    '焦大锤',
    '裴铮',
    '都广',
    '雷万钧',
    '陆承宗',
    '沙元庆',
    '闻听雨',
    '冯守拙',
    '云台派',
    '云台山庄',
    '南枝会',
    '太湖',
    '黄河',
    '少林寺',
    '龙门镖局',
    '海沙派',
    '巨鲸帮',
    '平准九剑',
    '寸链散手',
    '枯荣散手',
  ];
  const segs = narrative
    .replace(/[^\u4e00-\u9fff]+/g, ' ')
    .trim()
    .split(/\s+/);
  const out = new Set<string>();
  for (const seg of segs) {
    if (seg.length < 6) continue;
    for (let i = 0; i <= seg.length - 6; i++) {
      const g = seg.slice(i, i + 6);
      if (skip.some((s) => g.includes(s))) continue;
      out.add(g);
    }
  }
  return out;
}

const root = resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
const writeTelemetry = args.includes('--write-telemetry');
const fileArgs = args.filter((a) => !a.startsWith('--'));

const draftsDir = join(root, 'drafts');
const allDraftFiles = collectDraftFiles(draftsDir);
const targetFiles = fileArgs.length > 0 ? fileArgs.map((f) => resolve(root, f)) : allDraftFiles;

if (targetFiles.length === 0) {
  console.log('SUMMARY: FILES=0 | TOTAL_WORDS=0 | STYLE_OVER=0 | CRAFT_OVER=0 | ERA_OVER=0');
  process.exit(0);
}

let totalWords = 0;
let totalStyleOver = 0;
let totalCraftOver = 0;
let totalEraOver = 0;

for (const full of targetFiles) {
  const relPath = relative(root, full);
  const fileName = basename(full);
  const isCh50 = /ch50(?:[-.]|$)/.test(fileName);
  const raw = readFileSync(full, 'utf8');
  const lines = raw.split(/\r?\n/);

  const h1s = lines.filter((l) => /^#\s+/.test(l)).length;
  const subs = lines.filter((l) => /^#{2,6}\s+/.test(l)).length;

  const bodyLines = lines
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#') && !isSceneBreak(l));
  const body = bodyLines.join('\n');
  const totalChars = body.replace(/\s+/g, '').length;
  totalWords += totalChars;

  const paraLens = bodyLines.map((p) => p.replace(/\s+/g, '').length);
  const avgPara = paraLens.reduce((a, b) => a + b, 0) / Math.max(1, paraLens.length);
  const shortParaPct =
    (paraLens.filter((len) => len <= 20).length * 100) / Math.max(1, paraLens.length);
  const pureDialogPct =
    (bodyLines.filter((p) => /^(?:「[^」]+」|“[^”]+”)$/.test(p)).length * 100) /
    Math.max(1, bodyLines.length);

  const sents = body
    .split(/[。！？!?]+/)
    .map((s) => s.replace(/\s+/g, ''))
    .filter((s) => s.length > 0);
  const sentLens = sents.map((s) => s.length);
  const avgSent = sentLens.reduce((a, b) => a + b, 0) / Math.max(1, sentLens.length);
  const stdSent = std(sentLens);
  const commaPer1k = ((body.match(/，/g) ?? []).length * 1000) / Math.max(1, totalChars);

  const narrative = body.replace(/「[^」]*」|“[^”]*”/g, '');
  const narLen = Math.max(1, narrative.replace(/\s+/g, '').length);
  const visual1k =
    ((narrative.match(/[光红绿黑白暗亮灰蓝黄影眼看盯望扫映闪雾火霜雪血]/g) ?? []).length * 1000) /
    narLen;
  const auditory1k =
    ((narrative.match(/声|响|嗡|沙沙|哗啦|铮|铿|啪|咚|笑|喊|咳|哑|啸|鼓|锣|风|嗤|喀/g) ?? [])
      .length *
      1000) /
    narLen;
  const tactile1k =
    ((narrative.match(/[热冷烫凉湿干硬软沉滑震汗抖紧痛发麻黏糙咸寒刺]/g) ?? []).length * 1000) /
    narLen;

  const motifHits = {
    ledger: (body.match(/账本|账册|蓝印|度牒|户帖|算盘|半厘|朱批|折色|空饷|盐引|假账|腰牌/g) ?? [])
      .length,
    water: (body.match(/太湖|芦苇|盐霜|黄河|浊浪|苇束|溃口|河堤|泥浆|渡船|秋雨|江水|盐仓/g) ?? [])
      .length,
    steel: (body.match(/长枪|铁甲|强弓|狼符|断剑|剑脊|铁链|旧伤|马蹄|风雪|剑锋|短刺|折扇/g) ?? [])
      .length,
    plaque: (body.match(/山门|牌匾|香火|俗家|名帖|焚经|无字碑|墨兰|佛珠|达摩洞|门规|辈分/g) ?? [])
      .length,
  };
  const activeMotifs = Object.values(motifHits).filter((v) => v > 0).length;

  const scan = (re: RegExp, narrativeOnly: boolean): Hit[] => {
    const hits: Hit[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = (lines[i] ?? '').trim();
      if (!line || line.startsWith('#') || isSceneBreak(line)) continue;
      const target = narrativeOnly ? line.replace(/「[^」]*」|“[^”]*”/g, '') : line;
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
      for (const m of target.matchAll(g)) {
        hits.push({ line: i + 1, match: m[0] });
      }
    }
    return hits;
  };

  // Gate 1: Jin Yong Empirical Style & Anti-Westernized-CN
  const midDialog = scan(/「[^」]+[，。！？]」[^「。！？\n]{1,6}(?:说|道|问|喊|低声|补|笑)[，,]\s*「/, false);
  const jiuDao = scan(/久到/, false);
  const dangShi = scan(/当[^，。！？\n]{2,16}(?:的时候|时)/, true);
  const falseLimbs = scan(
    /(?:进行|做出|作出|展开|实施|存在着|具有着|某种程度上|一定程度上|可读性|灵活性|前瞻性|知名度)/,
    true,
  );
  const bannedAi = scan(
    /硬生生|硬是|生生|莫名地?|仿佛|似乎|一丝|一抹|一缕|某种说不出的|空气仿佛凝固|嘴角勾起一抹弧度|瞳孔猛地一缩|眼神闪过一丝精光|命运的齿轮|他不知道的是|内心深处|仿佛整个世界|这一刻|那一幕|这一幕|欲知后事|且听下回|列位看官|上回说到/,
    false,
  );
  const scriptJargon = scan(
    /(?:大特写|特写镜头|特写里|中近景|中景|近景|远景|全景镜头|景别|运镜|画外音|画框外|切镜|Shot\s*\d)/i,
    true,
  );
  const bei = scan(/被[\u4e00-\u9fff]/, true);
  const ta = scan(/它们?/, true);
  const ba = scan(/把[\u4e00-\u9fff]/, true);
  const doubleDe = scan(/[^，。！？\n「」]{2,14}的[^，。！？\n「」]{2,14}的/, true);
  const modernAdverbs = scan(/非常|立刻|必须|假如|知晓|恁地/, true);
  const lexiconDrift = scan(/什么|吧[」”！？。]/, false);
  const daoCount = (body.match(/道[：:]/g) ?? []).length;
  const shuoColonCount = (body.match(/(?<!说)说[：:]/g) ?? []).length;

  const curGrams = extractNarrative6Grams(narrative);
  const prevCounts = new Map<string, string[]>();
  for (const f of allDraftFiles) {
    if (f === full) continue;
    const otherNar = readFileSync(f, 'utf8').replace(/「[^」]*」|“[^”]*”/g, '');
    const otherGrams = extractNarrative6Grams(otherNar);
    for (const g of curGrams) {
      if (otherGrams.has(g)) {
        const arr = prevCounts.get(g) ?? [];
        arr.push(basename(f, '.md'));
        prevCounts.set(g, arr);
      }
    }
  }
  const repeatPhrases = [...prevCounts.entries()]
    .filter(([, cs]) => cs.length >= 2)
    .map(([g, cs]) => `「${g}」(${cs.join(',')})`);

  const styleChecks = [
    { name: 'H1/小标题结构', pass: h1s === 1 && subs === 0, detail: `H1=${h1s}, sub=${subs}` },
    { name: '英文中插对话', pass: midDialog.length === 0, detail: `${midDialog.length}/0` },
    { name: '久到翻译体', pass: jiuDao.length === 0, detail: `${jiuDao.length}/0` },
    {
      name: '禁用AI/说书词',
      pass: bannedAi.length === 0,
      detail: `${bannedAi.length}/0 ${bannedAi.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    { name: '剧本腔术语', pass: scriptJargon.length === 0, detail: `${scriptJargon.length}/0` },
    { name: '当…的时候/时', pass: dangShi.length === 0, detail: `${dangShi.length}/0` },
    { name: '虚义动词/伪术语', pass: falseLimbs.length === 0, detail: `${falseLimbs.length}/0` },
    { name: '叙述段「被」(<=4)', pass: bei.length <= 4, detail: `${bei.length}/4` },
    { name: '叙述段「它/它们」(<=4)', pass: ta.length <= 4, detail: `${ta.length}/4` },
    { name: '叙述段「把」(<=10)', pass: ba.length <= 10, detail: `${ba.length}/10` },
    { name: '「的…的」双层定语(<=3)', pass: doubleDe.length <= 3, detail: `${doubleDe.length}/3` },
    { name: '金庸实心段均字数(70-145)', pass: avgPara >= 70 && avgPara <= 145, detail: `${avgPara.toFixed(1)}` },
    { name: '反网文碎段(<=20字 <=10%)', pass: shortParaPct <= 10, detail: `${shortParaPct.toFixed(1)}%` },
    { name: '反一句一段(纯对话独段<=6%)', pass: pureDialogPct <= 6, detail: `${pureDialogPct.toFixed(1)}%` },
    { name: '金庸流水句均值(25-46)', pass: avgSent >= 25 && avgSent <= 46, detail: `${avgSent.toFixed(1)}` },
    { name: '逗号连动密度(55-85/k)', pass: commaPer1k >= 55 && commaPer1k <= 85, detail: `${commaPer1k.toFixed(1)}/k` },
    { name: '句长标准差(>=12)', pass: stdSent >= 12, detail: `${stdSent.toFixed(1)}` },
    { name: '「道」标签主导', pass: daoCount >= shuoColonCount, detail: `道=${daoCount}, 说=${shuoColonCount}` },
    {
      name: '金庸古白话口径(甚么/罢)',
      pass: lexiconDrift.length === 0,
      detail: `${lexiconDrift.length}/0 ${lexiconDrift.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '叙述现代副词清零(非常/立刻/必须/知晓)',
      pass: modernAdverbs.length === 0,
      detail: `${modernAdverbs.length}/0 ${modernAdverbs.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    { name: '听觉感官密度(>=4)', pass: auditory1k >= 4.0, detail: `${auditory1k.toFixed(1)}/k` },
    { name: '触觉感官密度(>=5)', pass: tactile1k >= 5.0, detail: `${tactile1k.toFixed(1)}/k` },
    { name: '武侠母题轴线(>=2/4)', pass: activeMotifs >= 2, detail: `${activeMotifs}/4` },
    {
      name: '跨节6-gram复读',
      pass: repeatPhrases.length <= 2,
      detail: `${repeatPhrases.length} ${repeatPhrases.slice(0, 4).join('、')}`,
    },
  ];

  // Gate 2: Writing-Craft & Anti-Goodhart (Wuxia-calibrated)
  const narExclam = scan(/！|!/, true);
  const vagueMotif = scan(/不知怎的|不知为何|说不清为什么|鬼使神差/, false);
  const hollowInt = scan(/非常|极其|(?<![零一二三四五六七八九十百千万点])十分(?!钟|之)|无比|格外/, false);
  const povSelfFace = scan(
    /我(?:的)?(?:神色|眼神|脸色|表情|目光一凛|嘴角勾起|露出[^\s，。]{0,4}笑)/,
    true,
  );
  // Allow authentic Jin Yong tags (笑道/喝道/冷笑道/怒道/叫道/问道/奇道), ban modern invented tags!
  const badModernTags = scan(
    /(?:开口|回应|反驳|解释|吐槽|回怼|嘲讽|询问|接话|咆哮|低吼)道|地(?:说道|问道|答道|喊道)/,
    true,
  );
  const semicolons = scan(/；/, false);
  const bareAdjacentQuotes = scan(/」\s*「|”\s*“/, false);

  const dialogIThink: Hit[] = [];
  const asYouKnowBob: Hit[] = [];
  const longQuotes: Hit[] = [];
  const longSents: Hit[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line || line.startsWith('#') || isSceneBreak(line)) continue;
    for (const part of line.split(/[。！？!?…]+/)) {
      const cjk = countCjk(part);
      if (cjk > 95) longSents.push({ line: i + 1, match: `${cjk}字` });
    }
    for (const m of line.matchAll(/「([^」]+)」|“([^”]+)”/g)) {
      const q = m[1] ?? m[2] ?? '';
      const qLen = countCjk(q);
      if (qLen > 150) longQuotes.push({ line: i + 1, match: `${qLen}字` });
      if (/我认为|我觉得|依我看|在我看来/.test(q)) {
        dialogIThink.push({ line: i + 1, match: '我认为/觉得' });
      }
      if (/如你所知|你应该清楚|众所周知|别忘了我们|你也知道我们/.test(q)) {
        asYouKnowBob.push({ line: i + 1, match: '共识科普' });
      }
    }
  }

  const craftChecks = [
    { name: '叙述层感叹号(==0)', pass: narExclam.length === 0, detail: `${narExclam.length}/0` },
    { name: '动机含糊词(==0)', pass: vagueMotif.length === 0, detail: `${vagueMotif.length}/0` },
    { name: '空洞程度词(==0)', pass: hollowInt.length === 0, detail: `${hollowInt.length}/0` },
    { name: 'POV自视表情(==0)', pass: povSelfFace.length === 0, detail: `${povSelfFace.length}/0` },
    {
      name: '台词弱化/科普腔(==0)',
      pass: dialogIThink.length === 0 && asYouKnowBob.length === 0,
      detail: `${dialogIThink.length + asYouKnowBob.length}/0`,
    },
    { name: '单段引号独白(<=150字)', pass: longQuotes.length === 0, detail: `${longQuotes.length}/0` },
    { name: '零现代自造对话标签', pass: badModernTags.length === 0, detail: `${badModernTags.length}/0` },
    { name: '金庸弃分号(<=2)', pass: semicolons.length <= 2, detail: `${semicolons.length}/2` },
    { name: '无标签裸引号粘连(==0)', pass: bareAdjacentQuotes.length === 0, detail: `${bareAdjacentQuotes.length}/0` },
    { name: '超长句墙(>95字==0)', pass: longSents.length === 0, detail: `${longSents.length}/0` },
  ];

  // Gate 3: Yuan-Era Lexicon + Anti-Web-Wuxia + Canon Firewall
  const anachronismKeju = scan(/进士|举人|考秀才|童生|八股|状元郎|乡试|会试/, false);
  const narrativeXiucai = scan(/秀才/, true);
  const anachronismGov = scan(/巡抚|总督|锦衣卫|东厂|西厂|内阁|布政使|按察使|总兵|银票|钱庄/, false);
  const webWuxia = scan(
    /系统|宿主|面板|升级|元婴|筑基|先天境|宗师境|大宗师境|后天境|化劲期|大圆满|突破境界|战力榜|气息碾压|恐怖如斯|倒吸一口凉气|恐怖的威压|丹田气海轰然|扮猪吃虎|降维打击|区区废物|地面龟裂如蛛网/,
    false,
  );
  const canonLeak = isCh50
    ? scan(/乾坤大挪移|九阳神功|太极拳|张无忌|赵敏|周芷若|杨逍|谢逊|灭绝师太/, false)
    : scan(/屠龙刀|倚天剑|乾坤大挪移|九阳神功|太极拳|张无忌|赵敏|周芷若|杨逍|谢逊|灭绝师太/, false);

  const eraChecks = [
    {
      name: '元代无科举红线(禁明清功名/叙述秀才)',
      pass: anachronismKeju.length === 0 && narrativeXiucai.length === 0,
      detail: `${anachronismKeju.length + narrativeXiucai.length}/0 ${[...anachronismKeju, ...narrativeXiucai].map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '元代官制与货币红线(禁明清词)',
      pass: anachronismGov.length === 0,
      detail: `${anachronismGov.length}/0 ${anachronismGov.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '反网文武侠/玄幻境界词',
      pass: webWuxia.length === 0,
      detail: `${webWuxia.length}/0 ${webWuxia.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '《倚天》正史防火墙',
      pass: canonLeak.length === 0,
      detail: `${canonLeak.length}/0 ${canonLeak.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
  ];

  const styleOver = styleChecks.filter((c) => !c.pass);
  const craftOver = craftChecks.filter((c) => !c.pass);
  const eraOver = eraChecks.filter((c) => !c.pass);
  totalStyleOver += styleOver.length;
  totalCraftOver += craftOver.length;
  totalEraOver += eraOver.length;

  console.log(
    `[${relPath}] 字数=${totalChars} | 段均=${avgPara.toFixed(1)} | 句长=${avgSent.toFixed(1)}±${stdSent.toFixed(1)} | 逗号=${commaPer1k.toFixed(1)}/k | 独白段=${pureDialogPct.toFixed(1)}% | styleOver=${styleOver.length} | craftOver=${craftOver.length} | eraOver=${eraOver.length}`,
  );
  for (const f of styleOver) console.log(`  [STYLE OVER] ${f.name}: ${f.detail}`);
  for (const f of craftOver) console.log(`  [CRAFT OVER] ${f.name}: ${f.detail}`);
  for (const f of eraOver) console.log(`  [ERA OVER] ${f.name}: ${f.detail}`);
}

console.log(
  `\nSUMMARY: FILES=${targetFiles.length} | TOTAL_WORDS=${totalWords} | STYLE_OVER=${totalStyleOver} | CRAFT_OVER=${totalCraftOver} | ERA_OVER=${totalEraOver}`,
);

if (writeTelemetry && existsSync(draftsDir)) {
  mkdirSync(join(root, 'reports'), { recursive: true });
  writeFileSync(
    join(root, 'reports', 'style-telemetry.json'),
    `${JSON.stringify({ updatedAt: new Date().toISOString(), filesCount: allDraftFiles.length, totalWords }, null, 2)}\n`,
    'utf8',
  );
}

if (totalStyleOver > 0 || totalCraftOver > 0 || totalEraOver > 0) {
  process.exit(1);
}
