#!/usr/bin/env bun
/**
 * Six-Gate Verifier for《河岳正气歌》(v6 — Zero-Bloat Hygiene + Craft + Era + Epistemic + OOC + Pacing).
 *
 * Runs six quantitative gates on every section/chapter (NO rigid word-count/comma/sensory Goodhart quotas):
 *   1. Anti-AI / Anti-Westernized-CN & Old-Vernacular Hygiene Gate (STYLE_OVER)
 *   2. Writing-Craft & Anti-Goodhart Gate (CRAFT_OVER)
 *   3. Yuan-Era Lexicon + Anti-Web-Wuxia + Canon Firewall Gate (ERA_OVER)
 *   4. Epistemic / Secret-Tier / Lighting / Camera / Voice Gate (EPISTEMIC_OVER)
 *   5. Character Behavioral Telemetry & Dynamic-Threshold OOC Gate (OOC_OVER)
 *   6. Pacing & Momentum Friction Gate (PACE_OVER)
 *
 * Usage:
 *   bun scripts/verify-chapters.ts [drafts/vol1/ch01-s01.md ...] [--write-telemetry]
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { auditEpistemicText, loadCanonState } from './audit-epistemic.ts';
import {
  auditCharacterOocText,
  summarizeVoiceProfiles,
  type CharacterSectionTelemetry,
  type DyadicTelemetry,
  type VoiceSample,
} from './audit-character-ooc.ts';
import { auditPacingText } from './audit-pacing.ts';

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
    } else if (/^ch\d+-s\d+\.md$/.test(entry)) {
      out.push(full);
    }
  }
  return out.sort();
}

function extractNarrativeNGrams(narrative: string, n: number): Set<string> {
  const skip = [
    '周衡',
    '沈荇',
    '耿山',
    '韩青槐',
    '苏合',
    '严修明',
    '严筠',
    '宋矩',
    '赵坦',
    '薛素娘',
    '樊轻舟',
    '智光长老',
    '沙无尘',
    '渡严大师',
    '焦怀远',
    '祝烈',
    '陈不归',
    '明觉',
    '陆大娘',
    '许明昭',
    '崔伯谦',
    '郑思肖',
    '石祖进',
    '裴铮',
    '贺重',
    '冯守拙',
    '廉明远',
    '高承业',
    '阿兰',
    '马合木',
    '巴图',
    '阿里木',
    '乌斯曼',
    '阿思兰',
    '陆清商',
    '卫沧',
    '杜直',
    '卢复',
    '阿鲁浑',
    '桑吉',
    '燕帖木儿',
    '秦伯',
    '甘大',
    '甘二成',
    '爱育黎拔力八达',
    '云台派',
    '云台山庄',
    '云台书院',
    '南枝会',
    '太湖',
    '黄河',
    '少林寺',
    '沧浪剑法',
    '燕云大枪',
    '大摔碑手',
    '青霜剑',
    '正气歌',
    '平江路总管府',
    '怀孟路总管府',
    '河南江北行省',
    '不到一盏茶工夫',
    '不过一盏茶工夫',
    '二十七八岁年纪',
    '五十来岁年纪',
    '四十来岁年纪',
    '低头看了一眼',
    '抬眼看了一眼',
    '不偏不倚',
    '至元十九年',
    '大德七年',
    '大德八年',
    '大德九年',
    '大德十年',
    '大德十一年',
  ];
  const segs = narrative
    .replace(/[^\u4e00-\u9fff]+/g, ' ')
    .trim()
    .split(/\s+/);
  const out = new Set<string>();
  for (const seg of segs) {
    if (seg.length < n) continue;
    for (let i = 0; i <= seg.length - n; i++) {
      const g = seg.slice(i, i + n);
      if (skip.some((s) => g.includes(s))) continue;
      out.add(g);
    }
  }
  return out;
}

function mergeOverlappingGrams(gramsInOrder: string[]): string[] {
  const kept: string[] = [];
  for (const g of gramsInOrder) {
    if (
      kept.some(
        (k) =>
          k === g ||
          k.includes(g.slice(0, 4)) ||
          k.includes(g.slice(-4)) ||
          g.includes(k.slice(0, 4)) ||
          g.includes(k.slice(-4)),
      )
    ) {
      continue;
    }
    kept.push(g);
  }
  return kept;
}

function getChapterChronoYear(chNum: number): number {
  if (chNum <= 1) return 1302;
  if (chNum <= 24) return 1303;
  if (chNum <= 35) return 1304;
  if (chNum <= 38) return 1305;
  if (chNum <= 45) return 1306;
  return 1307;
}

function checkRelativeChronology(chNum: number, lines: string[]): Hit[] {
  if (chNum <= 0) return [];
  const chYear = getChapterChronoYear(chNum);
  const timeRe =
    /(?<![一二三四五六七八九十百千廿卅\d])(?:(?:[一二三四五六七八九十百千廿卅]+个?月前)|(?:(?:二十|三十|十)?[一二三四五六七八九]?年前)|去年|去岁|前年|今岁|今年|今日|此刻|眼下)/g;
  const offsetMap: Record<string, number> = {
    去年: -1,
    去岁: -1,
    前年: -2,
    三年前: -3,
    四年前: -4,
    五年前: -5,
  };
  const eventRe = /白马寺|太华|华山|朝阳峰|断官碑|芦花渡|丹河/g;
  const eventYear: Record<string, number> = {
    白马寺: 1304,
    太华: 1305,
    华山: 1305,
    朝阳峰: 1305,
    断官碑: 1305,
    芦花渡: 1305,
    丹河: 1306,
  };
  const hits: Hit[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line || line.startsWith('#') || isSceneBreak(line)) continue;
    for (const sent of line.split(/[。！？\n]/)) {
      const times: Array<{ pos: number; word: string }> = [];
      for (const m of sent.matchAll(timeRe)) {
        if (m.index !== undefined) times.push({ pos: m.index, word: m[0] });
      }
      if (times.length === 0) continue;
      for (const em of sent.matchAll(eventRe)) {
        if (em.index === undefined) continue;
        const epos = em.index;
        const eword = em[0];
        let nearest: { pos: number; word: string } | null = null;
        for (const t of times) {
          if (t.pos < epos) nearest = t;
          else break;
        }
        if (!nearest) continue;
        const off = offsetMap[nearest.word];
        if (off === undefined || epos - nearest.pos > 40) continue;
        const eyr = eventYear[eword];
        if (eyr !== undefined && chYear + off !== eyr) {
          hits.push({
            line: i + 1,
            match: `${nearest.word}(${chYear + off})≠${eword}(${eyr})`,
          });
        }
      }
    }
  }
  return hits;
}

const root = resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
const writeTelemetry = args.includes('--write-telemetry');
const fileArgs = args.filter((a) => !a.startsWith('--'));

const draftsDir = join(root, 'drafts');
const allDraftFiles = collectDraftFiles(draftsDir);
const targetFiles = fileArgs.length > 0 ? fileArgs.map((f) => resolve(root, f)) : allDraftFiles;

if (targetFiles.length === 0) {
  console.log('SUMMARY: FILES=0 | TOTAL_WORDS=0 | STYLE_OVER=0 | CRAFT_OVER=0 | ERA_OVER=0 | EPISTEMIC_OVER=0 | OOC_OVER=0 | PACE_OVER=0');
  process.exit(0);
}

const canonState = existsSync(join(root, 'wiki', 'state', 'canon-state.json'))
  ? loadCanonState(root)
  : null;

let totalWords = 0;
let totalStyleOver = 0;
let totalCraftOver = 0;
let totalEraOver = 0;
let totalEpistemicOver = 0;
let totalOocOver = 0;
let totalPaceOver = 0;
const allCharTelemetry: CharacterSectionTelemetry[] = [];
const allDyadicTelemetry: DyadicTelemetry[] = [];
const allVoiceSamples: VoiceSample[] = [];

interface ChapterRollup {
  chNum: number;
  files: string[];
  cjk: number;
  dengShi: number;
  lengXiao: number;
  stageVoice: number;
  westernEthnic: number;
  crutchWords: number;
  narExclam: number;
  totExclam: number;
  quotes125: number;
  spokenDialogTotal: number;
  nakedOrMidDialog: number;
  maxConsecNameStart: number;
  niqiu: number;
  shunShouShi: number;
  chippedBowl: number;
  darkRed: number;
  fadedRobe: number;
  fixedSfx: number;
  npcTagCounts: Map<string, number>;
}
const chapterRollups = new Map<number, ChapterRollup>();

const KNOWN_CHAR_PREFIX_RE =
  /^(?:周衡|沈荇|耿山|韩青槐|苏合|严修明|严筠|宋矩|杜直|卢复|赵坦|秦伯|薛素娘|贺重|樊轻舟|焦怀远|祝烈|陈不归|明觉|陆大娘|许明昭|甘大|甘二成|崔伯谦|郑思肖|吕延年|林子敬|石祖进|游通|裴铮|廉明远|高承业|阿鲁浑|桑吉|燕帖木儿|沙无尘|巴图|阿里木|乌斯曼|马合木|阿兰|阿思兰|冯守拙|陆清商|卫沧|程顺|朱清|张瑄)/;

for (const full of targetFiles) {
  const relPath = relative(root, full);
  const fileName = basename(full);
  const chNum = Number((fileName.match(/ch(\d+)/) ?? [])[1] ?? 0);
  const secNum = Number((fileName.match(/-s(\d+)/) ?? [])[1] ?? 0);
  const isCh60 = /ch60(?:[-.]|$)/.test(fileName);
  const isFullChFile = /^ch\d+\.md$/.test(fileName);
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
  const pureDialogRe = /^(?:「[^」]+」|“[^”]+”)$/;
  const pureDialogPct =
    (bodyLines.filter((p) => pureDialogRe.test(p)).length * 100) /
    Math.max(1, bodyLines.length);
  let maxConsecPureDialog = 0;
  let consecPureDialog = 0;
  for (const p of bodyLines) {
    if (pureDialogRe.test(p)) {
      consecPureDialog++;
      if (consecPureDialog > maxConsecPureDialog) maxConsecPureDialog = consecPureDialog;
    } else {
      consecPureDialog = 0;
    }
  }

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
    steel: (body.match(/长枪|铁甲|强弓|狼符|断剑|剑脊|铁链|旧伤|马蹄|风雪|剑锋|峨眉刺|双刺|折扇/g) ?? [])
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

  // Gate 1: Jin Yong Empirical Style, 8-Category Constitution & Anti-Westernized-CN (v8 — 2.0 Overhaul)
  const cap = (per10k: number, floor: number): number =>
    Math.max(floor, Math.ceil((per10k * totalChars) / 10000));

  const jiuDao = scan(/久到/, false);
  const dangShi = scan(/当[^，。！？\n]{2,16}(?:的时候|时)/, true);
  const falseLimbs = scan(
    /(?:进行|做出|作出|展开|实施|存在着|具有着|某种程度上|一定程度上|可读性|灵活性|前瞻性|知名度)/,
    true,
  );
  // 似乎/仿佛 moved out of 0-tolerance into healthy density cap (authentic Jin Yong cadence)
  const bannedAi = scan(
    /硬生生|硬是|生生|莫名地?|一丝|一抹|一缕|某种说不出的|空气仿佛凝固|嘴角勾起一抹弧度|瞳孔猛地一缩|眼神闪过一丝精光|命运的齿轮|他不知道的是|内心深处|仿佛整个世界|这一刻|那一幕|这一幕|欲知后事|且听下回|列位看官|上回说到/,
    false,
  );
  // Category 1: Short-drama laughs/faces, exaggerated crowd clichés & stage roars
  const shortDramaFace = scan(
    /狞笑|嗤笑|讥笑|怒笑|惨笑|狂笑|怒极反笑|不怒反笑|气极反笑|仰天大笑|仰天狂笑|仰天嗤笑|皮笑肉不笑|似笑非笑|冷哼|鼻孔里哼|斜睨|斜乜|脸色铁青|面色铁青|脸色煞白|面无人色|脸色骤变|脸色大变|面色骤变|面色大变|面如土色|面如死灰/,
    false,
  );
  const shortDramaCrowd = scan(
    /鸦雀无声|死寂|倒抽一口[凉冷]?气|倒吸一口[凉冷]?气|脸色齐变|齐退三步|炸了窝|轰然哗变|魂飞魄散|七窍生烟|目瞪口呆|心头剧震|浑身一震|咬牙切齿|杀气腾腾|青筋暴跳|双目充血|四目相锁|压低气音|难以置信/,
    false,
  );
  const bannedRoars = scan(/暴喝|厉喝|狂吼/, false);
  const lengXiao = scan(/冷笑/, false);
  const stageVoiceTags = scan(/朗声|沉声|一字一顿|斩钉截铁|厉声|怒喝|大喝|冷喝|嘶声|暴怒/, true);
  const doublePunc = scan(/？！|！？/, false);

  // Category 2: AI micro-expressions, Westernized templates, modern clinical terms & crutch words
  const aiMicroExpr = scan(
    /(?:闪过|掠过|浮起|浮现|勾起|泛起|漾起)(?:一丝|一抹|一缕)|微微一怔|微一怔|唇角微[弯扬勾]|嘴角微[勾起扬弯]|眼底|眸子|眸色|薄唇|瞳孔|瞳仁|骨节分明|低沉磁性|不易察觉|微不可察|难以言喻|涌上心头|五味杂陈|百感交集|压迫感|时间仿佛|仿佛静止|似在诉说|无声的叹息|如坠冰[窟窖]|斑驳|细碎|交织着|的尽头，是|恍惚间|呼吸一滞|不自禁|淡淡体温/,
    false,
  );
  const westernRhetoric = scan(
    /(?:并非|绝非)[^。！？\n]{1,28}(?:分明|倒是)|(?:不仅|不但)[^。！？\n]{1,36}(?:而且|并且)|一方面[^。！？\n]{1,42}另一方面|我不是[^」”！？。\n]{1,20}，我只是/,
    false,
  );
  const modernClinical = scan(
    /下意识|无意识|(?<!原)本能(?!够)|习惯性|惯性|冷空气|(?<![破御凌])空气|肌肉|视线|视野|弧度|(?<!的)确认(?!得|出|识)|气氛|情绪|脑海|伴随着|与此同时|的同时|它们|被迫|不受控|试图|感受到|意味着|瞬间|(?<![鞋靴纳针布衣袋])底线(?!头|脚|绳)|细节|迹象|(?<![牌主客座高正空灵神摊船])位置(?!于|了|着)|石英|有效杀伤|射程|角度|纤维|概率|频率|条件反射|逻辑|暗桩/,
    false,
  );
  const crutchWords = scan(
    /半步|半寸|半分|半点|轻轻|重重|稳稳|死死|猛地|蓦地|骤然|陡然|霍然|一息|半息|两息/,
    true,
  );
  const dengShi = scan(/登时/, false);

  // Category 3: Storyteller pointers, stale wuxia clichés & cinema hard-cuts
  const storytellerPointers = scan(
    /却说|且说|但见|只见那|再看那|定睛一[看瞧]|分明是|赫然|(?:哪是|哪里是)[^。！？\n]{1,24}分明|岂是[^。！？\n]{1,24}(?:只因|分明)|岂容|岂料|孰料|殊不知|更不迟疑|不言而喻|可想而知|一字一句/,
    true,
  );
  const staleWuxia = scan(
    /虎目|虎躯|犹自|电光石火|电光火石|那厮(?!杀|打|斗|拼|混)|休要|(?<![正恰刚偏只幸])好生(?!火|气|事|疑|根|长|出|产|病|疮|锈)|莫教|时维|攒簇|死死锁在|死死盯/,
    false,
  );
  const cinemaHardCuts = scan(/同一时刻|时光倒回|一路无话/, true);
  const bannedTibetanTags = scan(
    /萨迦|迦难|丹增|贡嘎|喇嘛|法王|武僧|氆氇|吹螺|大上师|吐蕃上师|酥油茶/,
    false,
  );
  const antiGuouCliches = scan(
    /潋滟|氤氲|风华绝代|绝代风华|睥睨天下|凤眸|凛冽的?寒气|一生一世一双人|人人平等|月光如水|花瓣飘落|衣袂翩翩|睫毛颤动|清冷谪仙|如谪仙|腹黑王爷|邪魅|绝世容颜|倾国倾城|倾城倾国|墨发飞扬|薄唇轻启|眸若星辰/,
    false,
  );
  const coinedAnNouns = scan(
    /(?<![昏幽黑灰乌阴明发转渐最更甚微半])暗(?:港|埠|水埠|渡口?|木栈|栈|弯|湾|岸|滩|坞|卡|角|桌|凳|草|苇|芦|林|坡|崖|壁|檐|柱|桥|径|路|街|巷|弄|洼|埂|水|河|雾|沟|汊|洞|口|门洞?|牢|冰|渠|槽|仓|库|房|室|屋|厅|堂|院|棚|廊|梯|阶|墙|窗|铺|馆|驿|船|舟|艇|舱|阁|楼|桩|线|脉|图|影|信|血|火|灯|潮|浪|痣|泽|色|物|刃|刀|结|注|牌|册|账|簿|印|袖|箱|袋|扣|簧|锁|钮|纹|云纹|记|格|匣|盒|囊|兜|哨|探|卫|招|手|夜|金|涌)|(?:水下|浅苇|地底|秘密|秘)暗道|(?:漆黑|深黑|幽黑)暗影/,
    false,
  );
  const coinedAiAndModernWords = scan(
    /秘结|玄匣|悍卫|(?:水|兵|官|巡|封)卡(?!得|死|在|住|着|进|入|子)|血弧|弯弧|弓弧|折弧|弧光|弧线|弧顶|刀芒|亮芒|冷芒|雪刃|硬刃|剑寒(?!光)|削锋|拳锋|湿沉|湿雾|雾风|湿风|湿意|暮雾|火风|毒风|泥雨|惨响|碎响|沉响|低响|木响|哗响|白槽|剑槽|死铁|残亭|微碾|骤(?:窒|盛|偏|感|转|热)|闷沉沉|潮腐|腥湿|腥冷|僵冷|枯硬|焦硬|精准|中线|手感|潜入路线|铁血悍气|废弃的?废渠|咽喉喉结|往湿水里|柳枝巷水巷|(?<!乌|浑)黑墨|一星火星/,
    false,
  );
  const combatHammerBan = scan(
    /(?<!小)铁锤|重锤|铁骨朵|熟铁骨朵|铜锤|双锤|流星锤|瓜锤|大锤|六十斤.{0,3}锤/,
    false,
  );
  const narrKinshipVocative = scan(/(?<![那这其家两众诸])(?:世伯|叔父)/, true);
  const negTransitionClauses = scan(
    /(?:不是|并非|绝非)[^。！？\n]{1,28}而是|并非|并不|反倒|非但|岂不是|这就是说/,
    false,
  );
  const banned30HardWords = scan(
    /霎时|瞬间|暗礁|礁石|暴涨|暴喝|暴吼|暴突|坛主|本座/,
    false,
  );
  const midDialogueDashExplain = scan(/「[^」\n]*——[^」\n]+」/, false);
  const antiTropeNpcFaces = scan(/疤脸|刀疤|疤老五|旧剑疤|满脸横肉|鼠须|山羊胡|八字胡/, false);
  const niqiuHits = scan(/泥鳅/, false);
  const shunShouShiHits = scan(/顺手|顺势/, false);
  const chippedBowlHits = scan(/缺口|粗瓷/, false);
  const darkRedHits = scan(/暗红/, false);
  const fadedRobeHits = scan(/洗得发白|洗得泛白|半旧青衫/, false);

  // Category 4 & 2.0 Rules: Camera continuity, existential English clauses, crowd-reaction water, narrator explaining, naming & entry discipline
  const bareLimbAfterQuote = scan(/」\s*(?:手腕|右手|左手|双掌|五指|脚尖|足尖|身形|剑尖|刀锋|铁拐)/, false);
  const lightShadowActor = scan(
    /(?:一道|一条|一团|半道)?[白青黑红灰蓝黄紫暗绿]影[^，。！？\n]{0,14}(?:笑道|喝道|说道|冷笑道|道|合拢|接过|拔出|挥剑|出剑|连点|一挥|一晃|闪身|欺身|伸手|探手|抬手|转身|纵身)/,
    true,
  );
  const passiveHijack = scan(
    /[^，。！？\n]{1,12}(?:被|叫)[^，。！？\n]{1,12}(?:踢翻|踹翻|震退|撞翻|抽翻|打翻)，(?:拔刀|掣刀|挺剑|跃起|喝道|骂道)/,
    true,
  );
  const existentialDressClause = scan(
    /(?:走来|坐着|站着|立着|蹲着|缩着|躺着|跨进|钻进|走出|迈出)(?:一[个名位条]|两[个名位条]|几[个名位])?[^，。！？\n「」]{1,18}，(?:身穿|穿件|穿着|身披|披着|头戴|腰悬|腰挂|腰间|脚踏|足踏|手里|手执|手提|怀里|背上|肩头|高鼻|须发|满脸)/,
    true,
  );
  const translationTheOne = scan(/(?:方才|先前|昨日|适才)[^，。！？\n「」]{1,16}的那[位个名]/, true);
  const crowdReactionWater = scan(
    /掉进泥水，连看都没|一口(?:茶|酒|水)险些喷|半天合不拢嘴|下巴险些掉/,
    true,
  );
  const narratorSubtextExplain = scan(
    /半点不摆[^，。]{0,8}架子|这回没耍滑头|没有愣头愣脑|没做[^，。]{1,8}蠢事|不摆堂堂正正/,
    true,
  );
  // Naming discipline (FORBIDDEN_NARR_POV + surname+job/rank) & Anti-Resume Entry Discipline
  const forbiddenNarrPov = scan(
    /沈姑娘|许姑娘|严姑娘|韩姑娘|耿大哥|周大哥|祝大哥|裴大哥|那木匠|那铁匠|那船夫|青槐姐姐|明昭姐姐|明昭姐|许姐姐|周小哥|周小子|焦老伯|焦老哥|祝大当家|祝当家|祝坛主|杜师兄|宋师兄|卢师弟|廉御史|高参政|陈道长|明觉大师|许东家|许掌柜|郑老先生|崔先生/,
    true,
  );
  const surnameJobLabel = scan(
    /(?<![老小众诸各一二三四五六七八九十百千])(?!马车夫)[赵钱孙李周吴郑王冯陈卫蒋沈韩杨朱秦许何吕张孔曹严华金魏陶姜谢苏范彭鲁韦袁唐廉薛贺罗顾孟黄萧汪宋祝杜郭梅徐蔡田樊胡卢丁邓崔程裴陆焦甘刘耿](?:木匠|铁匠|石匠|船夫|船工|纤夫|小账房|大账房|大掌柜|小掌柜|脚夫|盐户|车夫|皮匠|泥瓦匠|樵夫|渔夫|十夫长|百夫长|千夫长|万夫长|书吏)|[赵钱孙李周吴郑王冯陈卫蒋沈韩杨朱秦许何吕张严魏马巴乌阿高宋杜卢祝樊崔程石游甘陆廉](?:御史|参政|总管|主簿|判官|押司|书办|百户|千户|万户)大人/,
    false,
  );
  const resumeBioDump = scan(
    /此人姓[^，。]{1,10}，年(?:方|过|近|逾)|这(?:人|管事|老者|汉子|书生|道人|和尚|乞丐|少年|女子)姓[^，。]{1,8}，(?:[二三四五六七]十多岁|年过|年方|年近|年逾|乃是|原是|本是|在[^，。]{2,10}当)|俗名[^，。]{2,5}。他早年|他(?:本是|原是)前宋|年长(?:者乃|的)是[^。！？\n]{2,20}，年轻(?:者则|的)是|精擅[^，。]{2,12}(?:绝学|剑法|刀法|掌法)|平素为人/,
    true,
  );
  const narratorTraitAppraisal = scan(
    /城府极深|城府颇深|侠肝义胆|狡黠灵动|温润如玉|心地善良|为人阴鸷|阴鸷狠辣|生性凉薄|生性多疑|老谋深算|心狠手辣/,
    true,
  );

  // Category 8: Straight/curly quotes & horizontal rule ---
  const badPunctAndHr = scan(/["“”]|^---+$/, false);
  const siHuFangFu = scan(/似乎|仿佛/, true);
  const scriptJargon = scan(
    /(?:大特写|特写镜头|特写里|中近景|中景|近景|远景|全景镜头|景别|运镜|画外音|画框外|切镜|Shot\s*\d)/i,
    true,
  );
  // Exclude common nouns (棉被/被褥/火把/一把/把舵/把风) so regex never forces awkward 叫/将 workarounds
  const bei = scan(/(?<![棉破旧湿单锦盖掀卷叠])被(?!褥|窝|卷|面|单|子|套|服|盖)[\u4e00-\u9fff]/, true);
  const jiaoPassive = scan(
    /(?<![大高低尖惨狂呼嚎惊怪直乱吵名唤笑怒急哭嘶痛干哀连齐暗声发一两几三])叫(?!道|好|化|花|喊|骂|嚷|唤|嚣|门|阵|板|屈|苦|痛|疼|破|停|住|醒|起|来|去|进|出|回|作|做|甚|什|谁|啥|声|卖|号|了|着|得|不|他|她|我|你|您|咱)[\u4e00-\u9fff]/,
    true,
  );
  const ta = scan(/它们?/, true);
  const ba = scan(
    /(?<![一两三四五六七八九十几数火单双满左正半])把(?!式|风|柄|戏|守|舵|关|势|门|头|玩|持|握|酒|茶|脉|子|儿|稳|牢)[\u4e00-\u9fff]/,
    true,
  );
  const jiangDisposal = scan(
    /(?<![猛悍大主副偏骁宿老武降败战名残边行即麻])将(?!军|领|士|官|佐|来|近|要|欲|绝|熄|亮|黑|明|暮|晚|尽|息|就|错|才|将|校|卒|门|台|帅|印|令)[\u4e00-\u9fff]/,
    true,
  );
  const doubleDeRaw = scan(/[^，。！？\n「」、]{2,14}的[^，。！？\n「」、]{2,14}的/, true);
  const doubleDe = doubleDeRaw.filter(
    (h) =>
      !/好好的|慢慢的|轻轻的|静静的|远远的|悄悄的|稳稳的|狠狠的|死死的|淡淡的|冷冷的|的是|[与和同]/.test(
        h.match,
      ) && !/^(.{1,2})的\1/.test(h.match),
  );
  // Catch English-style stacked pre-nominal "的" clauses (both with 、 and >=16-char clause-like relative modifiers)
  const longPreMod = scan(
    /(?:[这那每某]|(?:一|两|三|四|五|几|十|数十|百|千)(?:个|名|位|双|只|条|柄|把|根|截|块|张|页|封|阵|股|道|声|口|座|排|间|扇|领|袭|身|件|顶|匹|辆|艘|盏|支|簇|缕|片|圈|串))[^，。！？；：「」\n]{3,22}、[^，。！？；：「」\n]{4,22}的[\u4e00-\u9fff]{1,5}/,
    true,
  );
  const longRelPreModRaw = scan(
    /(?:^|[，。！？：；\n])([^，。！？：；「」\n]{16,45})的[\u4e00-\u9fff]{1,5}/,
    true,
  );
  const longRelPreMod = longRelPreModRaw.filter((h) => {
    const mod = h.match.replace(/^[，。！？：；\n]/, '').split('的')[0] ?? '';
    return mod.length >= 20 || /[叫被时着过曾刚与和并将把却以]/.test(mod);
  });
  const apposBio = scan(
    /(?:坐着|立着|站着|俗名|名叫)[^，。！？\n「」]{1,12}，(?:前宋|原是|本是|早年|自幼|昔年|曾任)[^。！？\n「」]{10,80}/,
    true,
  );
  const weirdArchaicWords = scan(
    /短打|短褐|双短刺|短刺|铁短杵|(?<!铁)短杵|薄匕|噤声|甫一|兀自|颔首|明眸|眼眸|凝眸|回眸|双眸|眸[光色中]|纤手|纤指|眼波|侧颊|衣袂|微蹙|软糯|底盘|遗体|实权大上师|冷酷威仪|[一二三四五六七八九]号(?:船|渔舟|尾舟|平底渔舟)|噗叽|脆利干脆|满打满算|得了吧|倒吸一口冷气/,
    false,
  );
  // Dialogue allowed for natural debate; restrict AI antithesis/transition in narration only
  const jiBuAntithesis = scan(
    /既(?:不|非|未|无|没)[^。！？\n]{1,32}[也亦](?:不|非|未|无|没)/,
    true,
  );
  const buShiErShi = scan(
    /(?:不是|并非|绝非|原非|本非)[^。！？\n]{1,36}而是/,
    true,
  );
  const namedCharLongPreMod = scan(
    /(?:(?:正是|乃是|却是|竟是|便是|看着|望着|盯着|瞧着|望向|转向|看向|瞥向|迎向|扑向|冲着|扶住|拦住|抓着|扛着|护着|救下|丢给|递给|簇拥着|挨着|对准|扫中|盖住|拽住|离|冲|朝|向|与|和|同)|^|[，。！？：；\n])([^，。！？：；「」\n]{5,24})的(?:周衡|沈荇|耿山|韩青槐|苏合|严修明|贺重|宋矩|严筠|高承业|阿鲁浑|桑吉|卫沧|陆清商|冯守拙|赵坦|廉明远|燕帖木儿|巴图|乌斯曼|马合木|阿思兰|祝烈|崔伯谦|裴铮|焦怀远|游通|樊轻舟|许明昭|程顺|朱清|郑思肖|石祖进|阿里木|甘大|甘二成)/,
    true,
  );
  // 2nd-gen AI over-polishing, compensation-cluster & robotic NPC naming gates (density-normalized)
  const mengDi = scan(/猛地/, false);
  const henHen = scan(/狠狠/, false);
  const siSi = scan(/死死/, false);
  const strongAdverbTotal = mengDi.length + henHen.length + siSi.length;
  // Natural soft adverbs (缓缓/慢慢/轻轻/静静/微微) allowed up to density cap; forbid double-stacking in same sentence
  const softAdverbs = scan(/缓缓|慢慢|轻轻|静静|微微/, true);
  const softDoubleStack = scan(/(?:缓缓|慢慢|轻轻|静静|微微)[^。！？\n]{0,20}(?:缓缓|慢慢|轻轻|静静|微微)/, true);
  const jiAdjComp = scan(/极轻|极快|极稳|极细|极慢|极低/, true);
  const quantEmotionComp = scan(/[几三半七]分(?:笑意|冷意|暖意|兴味|深意|骄气|英气|倔劲|亲近|克制|缓|软|沉|醒|怯意|寒意|敬意|迟疑)|(?:缓|沉|软|醒|放低|压低)了[几三半七]分/, true);
  const eyeVerbComp = scan(/(?:眼底|神色|目光|眉梢)[^，。！？\n]{0,6}(?:透出|浮出|浮起|掠过|泛起|泛出|涌起|流露)/, true);
  const jumpAdverbCluster = scan(/骤然|陡然|登时|刹那|顿时|立时/, true);
  const globalQuotedSfx = scan(/「[呛啷啪咔嚓噼哗啦扑通噗咯嘎当咚滋呼呜叮砰嗡嗤]{1,4}」/, false);
  const negParallelNar = scan(
    /(?:^|[，。！？：；\n])[^，。！？：；\n]{0,8}(?:无(?!论|非|奈|人|声|数|边|尽|法|力|妨|须|需|意|心|关|异|恙|暇|踪|影|事)|没有|没(?!完|入|过|了|落|顶|膝|腰|踝|胫)|并未|未曾|未(?!免|必|尝|及|料|定|几|婚|亮|明|落|散|歇|绝|毕|完|稳|寒|干|冷|暖|尽)|绝不|并不|不再|不复|不曾|不(?!归|过|知|多|由|禁|管|顾|料|觉|敢|住|消|待|等|论|其然|仅|但|止|只|少|算|必|然|如|久|远|错|断|时|免|惜|甘|堪|忍|舍|幸|顺|绝|歇|停|息|散|灭|弱|俗|凡|菲|浅|小|大|高|低|长|短|早|晚|慢|快|轻|重|难|易|亏|负|疑|怕|急|慌|乱|亢|卑|及|足|够|成|行|妥|妙|平|安|稳|满|对|像|似|同|合|分|离|开|下|起|出|了|得|着|到|见|动))[^，。！？：；\n]{1,14}，[^，。！？：；\n]{0,6}(?:也|亦)(?:不|无|没|未)[^，。！？：；\n]{1,16}/,
    true,
  );
  const archaicStiffWords = scan(/(?:叩首|连叩[一二三]首|步到|步至|步入|步出|垂眸|抬眸|旋即|潜邸)/, false);
  const yiJinTic = scan(/[\u4e00-\u9fff]{1,3}一紧/, false);
  const laoJobNpc = scan(
    /老(?:木匠|河工|铁匠|牧人|牧伯伯|盐户|狱卒|乳母|账房|行刑手|商客)/,
    false,
  );
  const dashuNar = scan(/(?:[王张李赵陈冯陆孙周吴刘马沈严高]大叔|冯老爹)/, true);
  const emDash = scan(/——/, false);
  const secondGenSynesthesia = scan(
    /得人[^，。！？\n]{1,8}发[疼麻凉寒酸]|得[^，。！？\n]{1,8}喘不过气|声音[^，。]{0,6}撕扯|撕扯[^，。]{0,6}声音|眼神[^，。]{0,4}软了下来|字字[砸撞]|冻彻骨髓/,
    true,
  );
  const dashSlogan = scan(/——[^。！？\n]{0,16}(?:不是|并非)[^。！？\n]{1,16}，(?:只|就)?是/, false);
  const reentryCardDump =
    chNum >= 11
      ? scan(
          /(?:(?:来人|此人|那人|打头|领头|当先|案后)[^。！？\n]{0,28}正是[^。！？\n]{0,16}(?:周衡|沈荇|耿山|苏合|严修明|宋矩|严筠|赵坦|贺重|薛素娘|冯守拙|高承业|马合木|乌斯曼|阿兰|祝烈|崔伯谦|陈不归|明觉|陆大娘|许明昭|甘大|甘二成|巴图|燕帖木儿|阿鲁浑|桑吉|廉明远|韩青槐|裴铮|沙无尘|卫沧|那顺|哑嗓子|王老汉|张四)|正是(?:怀州云台山庄掌门|云台二弟子|行省参政|许氏丝行女掌柜|太行白陉口交过手的|回回火药匠|隔壁竹庐那位怪老头|五十岁的|归德一带跑惯河工的|甘大与甘二成)|正是(?:周衡|沈荇|祝烈|崔伯谦|许明昭|苏合|赵坦|贺重|宋矩|高承业|冯守拙|卫沧)(?=[，。！？；\n])|(?:五十岁的(?:老武夫|北方老武夫|铁汉)|贺重今年五十岁|五十五岁的冯守拙))/,
          true,
        )
      : [];
  const modernAdverbs = scan(/非常|立刻|必须|假如|知晓|恁地/, true);
  // Vol 5 (Ch49–60 in 2.0) anti-theatrical, anti-modern-jargon & anti-weather-opener gates
  const vol5ModernToxic =
    chNum >= 49
      ? scan(
          /(?:白手套|错峰|合法驳船|发力支点|平准支点|重心尽失|右后盲区|权力交接|避风港|核销|仓容|旧班底|高坡破局|窒息般的压迫感|账外刀鞘|探路活饵|条分缕析|扫净手尾|朝局一触即燃)/,
          false,
        )
      : [];
  const vol5StageQiQi = chNum >= 49 ? scan(/齐齐/, false) : [];
  const vol5Stopwatch =
    chNum >= 49
      ? scan(/(?:停顿了?|僵立了?|沉吟了?|足足|不过)?(?:半息|三息|三四息|五六息|七八息|十来息|十余息)/, false)
      : [];
  const vol5VoiceTag = chNum >= 49 ? scan(/[沉冷哑脆瓮平]声道/, false) : [];
  const idolNick = scan(/周大侠|呆书生/, false);
  const firstBodyLine = lines.find((l) => l.trim().length > 0 && !l.trim().startsWith('#'))?.trim() ?? '';
  const vol5WeatherOpener =
    chNum >= 49 &&
    secNum >= 2 &&
    /^(?:朔风|寒风|北风|雪风|大雪|腊月|五更|四更|三更|暮色|寒夜|寒雾|连下了)/.test(firstBodyLine);
  const lexiconDrift = scan(/什么|(?<![酒茶饭])吧(?=[」”！？。，、大哥兄弟姐妹你我他])/, false);
  const daoCount = (body.match(/道[：:]/g) ?? []).length;
  const shuoColonCount = (body.match(/(?<!说)说[：:]/g) ?? []).length;

  // Stitching, multi-speaker brick, face-to-face clothing epithet & extreme run-on guardrails
  const gluedParas: Hit[] = [];
  const multiSpeakerBricks: Hit[] = [];
  const dialogClothingEpithets: Hit[] = [];
  const extremeRunOnSents: Hit[] = [];
  const dialogClothRe =
    /(?:青衫|青衣|蓝衣|白衫|白衣|黑甲|素衣|素袍|灰袍|灰衫|红袍|绯袍)(?:青年|少年|书生|小子|客|汉子|女子|少女|丫头|姑娘|百户|武僧|番僧|和尚|老者|男子|公子)/g;
  for (let i = 0; i < lines.length; i++) {
    const cur = (lines[i] ?? '').trim();
    const next = (lines[i + 1] ?? '').trim();
    if (
      cur &&
      next &&
      !cur.startsWith('#') &&
      !next.startsWith('#') &&
      !isSceneBreak(cur) &&
      !isSceneBreak(next)
    ) {
      gluedParas.push({ line: i + 1, match: `${cur.slice(-8)}↵${next.slice(0, 8)}` });
    }
    if (cur && !cur.startsWith('#') && !isSceneBreak(cur)) {
      const spokenQuotes = [...cur.matchAll(/[：:]「[^」]{6,}」/g)];
      if (spokenQuotes.length >= 3) {
        multiSpeakerBricks.push({ line: i + 1, match: `${spokenQuotes.length}段台词焊成一段` });
      }
      for (const qm of cur.matchAll(/「([^」]+)」|“([^”]+)”/g)) {
        const q = qm[1] ?? qm[2] ?? '';
        for (const em of q.matchAll(dialogClothRe)) {
          dialogClothingEpithets.push({ line: i + 1, match: em[0] });
        }
      }
      const narOnly = cur.replace(/「[^」]*」|“[^”]*”/g, '〖D〗');
      for (const part of narOnly.split(/[。！？!?]+/)) {
        if (part.includes('〖D〗')) continue;
        const commas = (part.match(/，/g) ?? []).length;
        const cjk = countCjk(part);
        if (commas >= 5 && cjk >= 65) {
          extremeRunOnSents.push({ line: i + 1, match: `${commas}逗${cjk}字「${part.trim().slice(0, 14)}…」` });
        }
      }
    }
  }

  // Sliding-window (±5 chapters) 10-gram copy-paste dedup, excluding same-chapter self-collision
  const isSectionFile = /-s\d+\.md$/.test(fileName);
  const curGrams = extractNarrativeNGrams(narrative, 10);
  const prevCounts = new Map<string, string[]>();
  for (const f of allDraftFiles) {
    if (f === full) continue;
    const otherCh = Number((basename(f).match(/ch(\d+)/) ?? [])[1] ?? 0);
    if (!isSectionFile && otherCh === chNum) continue;
    if (chNum > 0 && otherCh > 0 && Math.abs(otherCh - chNum) > 5) continue;
    const otherNar = readFileSync(f, 'utf8').replace(/「[^」]*」|“[^”]*”/g, '');
    const otherGrams = extractNarrativeNGrams(otherNar, 10);
    for (const g of curGrams) {
      if (otherGrams.has(g)) {
        const arr = prevCounts.get(g) ?? [];
        arr.push(basename(f, '.md'));
        prevCounts.set(g, arr);
      }
    }
  }
  const rawRepeatGrams = [...prevCounts.entries()]
    .filter(([, cs]) => cs.length >= 1)
    .map(([g]) => g);
  const mergedRepeats = mergeOverlappingGrams(rawRepeatGrams);
  const repeatPhrases = mergedRepeats.map((g) => `「${g}」(${(prevCounts.get(g) ?? []).slice(0, 3).join(',')})`);

  const beiCap = cap(15, 5);
  const jiaoCap = cap(10, 3);
  const taCap = cap(10, 4);
  const baCap = cap(35, 14);
  const jiangCap = cap(32, 12);
  const doubleDeCap = cap(8, 3);
  const siHuCap = cap(8, 3);
  const longRelCap = cap(3, 1);
  const strongEachCap = cap(8, 3);
  const strongTotCap = cap(16, 6);
  const softCap = cap(25, 9);
  const jiAdjCap = cap(8, 3);
  const quantCap = cap(18, 6);
  const eyeVerbCap = cap(10, 3);
  const jumpCap = cap(28, 9);
  const quotedSfxCap = cap(10, 3);
  const emDashCap = cap(4, 1);
  const extremeRunOnCap = cap(18, 10);

  // Consecutive character-name paragraph starters & naked/mid-action dialogue telemetry
  let consecNameRun = 0;
  let maxConsecNameStart = 0;
  let spokenDialogTotal = 0;
  let nakedOrMidDialog = 0;
  for (const bl of bodyLines) {
    if (KNOWN_CHAR_PREFIX_RE.test(bl)) {
      consecNameRun++;
      if (consecNameRun > maxConsecNameStart) maxConsecNameStart = consecNameRun;
    } else {
      consecNameRun = 0;
    }
    for (const qm of bl.matchAll(/「([^」]+)」/g)) {
      const inner = qm[1] ?? '';
      const idx = qm.index ?? 0;
      const before = bl.slice(Math.max(0, idx - 6), idx);
      const isSpoken = /[。！？…，、—]$/.test(inner) || /[：:，]\s*$/.test(before);
      if (!isSpoken) continue;
      spokenDialogTotal++;
      const hasStandardColonTag = /[道说问喝骂叹笑答喊叫嚷哼劝斥禀应吟唱念咕囔][：:]\s*$/.test(before);
      if (!hasStandardColonTag) {
        nakedOrMidDialog++;
      }
    }
  }

  const dengShiSecCap = isFullChFile ? 5 : 2;
  const lengXiaoSecCap = isFullChFile ? 2 : 1;
  const stageVoiceSecCap = isFullChFile ? 5 : 2;
  const crutchSecCap = isFullChFile ? 30 : Math.max(10, Math.ceil((24 * totalChars) / 10000));

  const styleChecks = [
    { name: 'H1/小标题结构', pass: h1s === 1 && subs === 0, detail: `H1=${h1s}, sub=${subs}` },
    { name: '标点与分隔线红线(禁弯直引号与---)', pass: badPunctAndHr.length === 0 && doublePunc.length === 0, detail: `badPunct=${badPunctAndHr.length}, ?!= ${doublePunc.length}` },
    { name: '无空行粘连段(==0)', pass: gluedParas.length === 0, detail: `${gluedParas.length}/0 ${gluedParas.slice(0, 3).map((h) => `L${h.line}「${h.match}」`).join(',')}` },
    { name: '单段多说话人硬焊(>=3段台词==0)', pass: multiSpeakerBricks.length === 0, detail: `${multiSpeakerBricks.length}/0 ${multiSpeakerBricks.slice(0, 3).map((h) => `L${h.line}`).join(',')}` },
    {
      name: '对话内禁喊衣着代称(==0)',
      pass: dialogClothingEpithets.length === 0,
      detail: `${dialogClothingEpithets.length}/0 ${dialogClothingEpithets.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `极端五逗超长难句护栏(>=5逗>=65字<=${extremeRunOnCap})`,
      pass: extremeRunOnSents.length <= extremeRunOnCap,
      detail: `${extremeRunOnSents.length}/${extremeRunOnCap} ${extremeRunOnSents.slice(0, 3).map((h) => `L${h.line}:${h.match}`).join(',')}`,
    },
    {
      name: '短剧脸谱冷笑怒笑脸色词清零(==0)',
      pass: shortDramaFace.length === 0 && bannedRoars.length === 0,
      detail: `${shortDramaFace.length + bannedRoars.length}/0 ${[...shortDramaFace, ...bannedRoars].slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '短剧夸张群演与情绪词清零(==0)',
      pass: shortDramaCrowd.length === 0,
      detail: `${shortDramaCrowd.length}/0 ${shortDramaCrowd.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `低限额「冷笑」(<=${lengXiaoSecCap})`,
      pass: lengXiao.length <= lengXiaoSecCap,
      detail: `${lengXiao.length}/${lengXiaoSecCap} ${lengXiao.map((h) => `L${h.line}`).join(',')}`,
    },
    {
      name: `舞台式说话标签限额(<=${stageVoiceSecCap})`,
      pass: stageVoiceTags.length <= stageVoiceSecCap,
      detail: `${stageVoiceTags.length}/${stageVoiceSecCap} ${stageVoiceTags.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: 'AI微表情与强行抒情清零(==0)',
      pass: aiMicroExpr.length === 0,
      detail: `${aiMicroExpr.length}/0 ${aiMicroExpr.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '欧化转折/递进/端水句清零(==0)',
      pass: westernRhetoric.length === 0,
      detail: `${westernRhetoric.length}/0 ${westernRhetoric.slice(0, 3).map((h) => `L${h.line}「${h.match.slice(0, 18)}…」`).join(',')}`,
    },
    {
      name: '现代词与科技术语清零(==0)',
      pass: modernClinical.length === 0,
      detail: `${modernClinical.length}/0 ${modernClinical.slice(0, 5).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `机械拐杖词限额(<=${crutchSecCap})`,
      pass: crutchWords.length <= crutchSecCap,
      detail: `${crutchWords.length}/${crutchSecCap} ${crutchWords.slice(0, 5).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `低限额「登时」(<=${dengShiSecCap})`,
      pass: dengShi.length <= dengShiSecCap,
      detail: `${dengShi.length}/${dengShiSecCap} ${dengShi.map((h) => `L${h.line}`).join(',')}`,
    },
    {
      name: '评书指路词/陈词/影视空切清零(==0)',
      pass: storytellerPointers.length === 0 && staleWuxia.length === 0 && cinemaHardCuts.length === 0,
      detail: `${storytellerPointers.length + staleWuxia.length + cinemaHardCuts.length}/0 ${[...storytellerPointers, ...staleWuxia, ...cinemaHardCuts].slice(0, 5).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '反龙套外貌工厂清零(禁疤脸/刀疤/满脸横肉/鼠须/山羊胡/八字胡==0)',
      pass: antiTropeNpcFaces.length === 0,
      detail: `${antiTropeNpcFaces.length}/0 ${antiTropeNpcFaces.slice(0, 5).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '镜头主语红线(禁裸肢体/光影代人/被动抢主语)',
      pass: bareLimbAfterQuote.length === 0 && lightShadowActor.length === 0 && passiveHijack.length === 0,
      detail: `${bareLimbAfterQuote.length + lightShadowActor.length + passiveHijack.length}/0 ${[...bareLimbAfterQuote, ...lightShadowActor, ...passiveHijack].slice(0, 3).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '反存现句逗号挂穿戴与翻译腔那位(==0)',
      pass: existentialDressClause.length === 0 && translationTheOne.length === 0,
      detail: `${existentialDressClause.length + translationTheOne.length}/0 ${[...existentialDressClause, ...translationTheOne].slice(0, 3).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '反群演反应水文与旁白贴人设解释(==0)',
      pass: crowdReactionWater.length === 0 && narratorSubtextExplain.length === 0 && idolNick.length === 0,
      detail: `${crowdReactionWater.length + narratorSubtextExplain.length + idolNick.length}/0 ${[...crowdReactionWater, ...narratorSubtextExplain, ...idolNick].slice(0, 3).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '称呼纪律(禁旁白串腔FORBIDDEN_NARR_POV与姓+职业/官衔大人==0)',
      pass: forbiddenNarrPov.length === 0 && surnameJobLabel.length === 0,
      detail: `${forbiddenNarrPov.length + surnameJobLabel.length}/0 ${[...forbiddenNarrPov, ...surnameJobLabel].slice(0, 5).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '人物出场纪律(禁户口本简历与旁白品格鉴定词==0)',
      pass: resumeBioDump.length === 0 && narratorTraitAppraisal.length === 0,
      detail: `${resumeBioDump.length + narratorTraitAppraisal.length}/0 ${[...resumeBioDump, ...narratorTraitAppraisal].slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '连续人名起段护栏(<=6)',
      pass: maxConsecNameStart <= 6,
      detail: `maxConsec=${maxConsecNameStart}/6`,
    },
    { name: '久到翻译体', pass: jiuDao.length === 0, detail: `${jiuDao.length}/0` },
    {
      name: '禁用AI/说书词',
      pass: bannedAi.length === 0,
      detail: `${bannedAi.length}/0 ${bannedAi.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `「似乎/仿佛」自然密度(<=${siHuCap})`,
      pass: siHuFangFu.length <= siHuCap,
      detail: `${siHuFangFu.length}/${siHuCap}`,
    },
    { name: '剧本腔术语', pass: scriptJargon.length === 0, detail: `${scriptJargon.length}/0` },
    { name: '当…的时候/时', pass: dangShi.length === 0, detail: `${dangShi.length}/0` },
    { name: '虚义动词/伪术语', pass: falseLimbs.length === 0, detail: `${falseLimbs.length}/0` },
    { name: `叙述段「被」(<=${beiCap})`, pass: bei.length <= beiCap, detail: `${bei.length}/${beiCap}` },
    {
      name: `叙述段「叫」被动防代偿(<=${jiaoCap})`,
      pass: jiaoPassive.length <= jiaoCap,
      detail: `${jiaoPassive.length}/${jiaoCap} ${jiaoPassive.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    { name: `叙述段「它/它们」(<=${taCap})`, pass: ta.length <= taCap, detail: `${ta.length}/${taCap}` },
    { name: `叙述段「把」(<=${baCap})`, pass: ba.length <= baCap, detail: `${ba.length}/${baCap}` },
    { name: `叙述段「将」处置防过载(<=${jiangCap})`, pass: jiangDisposal.length <= jiangCap, detail: `${jiangDisposal.length}/${jiangCap}` },
    { name: `「的…的」双层定语(<=${doubleDeCap})`, pass: doubleDe.length <= doubleDeCap, detail: `${doubleDe.length}/${doubleDeCap}` },
    {
      name: '反欧化顿号长前置定语(==0)',
      pass: longPreMod.length === 0,
      detail: `${longPreMod.length}/0 ${longPreMod.slice(0, 3).map((h) => `L${h.line}「${h.match.slice(0, 18)}…」`).join(',')}`,
    },
    {
      name: `反欧化无顿号从句长定语[软提示](<=${longRelCap})`,
      pass: true,
      detail: `${longRelPreMod.length}/${longRelCap} ${longRelPreMod.slice(0, 3).map((h) => `L${h.line}「${h.match.slice(0, 22)}…」`).join(',')}`,
    },
    {
      name: '反欧化同位语人物简历(==0)',
      pass: apposBio.length === 0,
      detail: `${apposBio.length}/0 ${apposBio.slice(0, 2).map((h) => `L${h.line}「${h.match.slice(0, 18)}…」`).join(',')}`,
    },
    {
      name: '去怪词/伪古文/古偶/现代毒词(==0)',
      pass: weirdArchaicWords.length === 0,
      detail: `${weirdArchaicWords.length}/0 ${weirdArchaicWords.slice(0, 5).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '去叙述层AI排比(既不…也不…)(==0)',
      pass: jiBuAntithesis.length === 0,
      detail: `${jiBuAntithesis.length}/0 ${jiBuAntithesis.slice(0, 3).map((h) => `L${h.line}「${h.match.slice(0, 18)}…」`).join(',')}`,
    },
    {
      name: '去叙述层AI转折(不是…而是…)(==0)',
      pass: buShiErShi.length === 0,
      detail: `${buShiErShi.length}/0 ${buShiErShi.slice(0, 3).map((h) => `L${h.line}「${h.match.slice(0, 18)}…」`).join(',')}`,
    },
    {
      name: '去冗长前置定语修饰具名人物[软提示]',
      pass: true,
      detail: `${namedCharLongPreMod.length}/0 ${namedCharLongPreMod.slice(0, 3).map((h) => `L${h.line}「${h.match.slice(0, 20)}…」`).join(',')}`,
    },
    {
      name: `强副词去过载(各<=${strongEachCap}合<=${strongTotCap})`,
      pass:
        mengDi.length <= strongEachCap &&
        henHen.length <= strongEachCap &&
        siSi.length <= strongEachCap &&
        strongAdverbTotal <= strongTotCap,
      detail: `猛地=${mengDi.length},狠狠=${henHen.length},死死=${siSi.length}(合=${strongAdverbTotal}/${strongTotCap})`,
    },
    {
      name: `软副词自然使用防堆叠(<=${softCap}且同句零双叠)`,
      pass: softAdverbs.length <= softCap && softDoubleStack.length === 0,
      detail: `${softAdverbs.length}/${softCap}, 双叠=${softDoubleStack.length}`,
    },
    {
      name: `「极轻/极快」避词代偿上限(<=${jiAdjCap})`,
      pass: jiAdjComp.length <= jiAdjCap,
      detail: `${jiAdjComp.length}/${jiAdjCap} ${jiAdjComp.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `量化情绪代偿上限(几/三分<=${quantCap})`,
      pass: quantEmotionComp.length <= quantCap,
      detail: `${quantEmotionComp.length}/${quantCap} ${quantEmotionComp.slice(0, 3).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `五官虚浮动词上限(眼底透出/浮起<=${eyeVerbCap})`,
      pass: eyeVerbComp.length <= eyeVerbCap,
      detail: `${eyeVerbComp.length}/${eyeVerbCap} ${eyeVerbComp.slice(0, 3).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `瞬时副词簇上限(登时/立时/顿时/骤然<=${jumpCap})`,
      pass: jumpAdverbCluster.length <= jumpCap,
      detail: `${jumpAdverbCluster.length}/${jumpCap}`,
    },
    {
      name: `全书引号拟声防广播剧轰炸(<=${quotedSfxCap})`,
      pass: globalQuotedSfx.length <= quotedSfxCap,
      detail: `${globalQuotedSfx.length}/${quotedSfxCap}`,
    },
    {
      name: '去叙述层否定并列(==0)',
      pass: negParallelNar.length === 0,
      detail: `${negParallelNar.length}/0 ${negParallelNar.slice(0, 3).map((h) => `L${h.line}「${h.match.slice(0, 20)}…」`).join(',')}`,
    },
    {
      name: '去生硬「老+职业」NPC标签(==0)',
      pass: laoJobNpc.length === 0,
      detail: `${laoJobNpc.length}/0 ${laoJobNpc.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '去旁白「某大叔/冯老爹」(==0)',
      pass: dashuNar.length === 0,
      detail: `${dashuNar.length}/0 ${dashuNar.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `破折号去过载(<=${emDashCap})`,
      pass: emDash.length <= emDashCap,
      detail: `${emDash.length}/${emDashCap}`,
    },
    {
      name: '对话内禁破折号解说或转述引语(==0)',
      pass: midDialogueDashExplain.length === 0,
      detail: `${midDialogueDashExplain.length}/0 ${midDialogueDashExplain.slice(0, 3).map((h) => `L${h.line}「${h.match.slice(0, 22)}…」`).join(',')}`,
    },
    {
      name: '俗套藏传标签与旧名迦难清零(保留番僧/密宗/降魔杵==0)',
      pass: bannedTibetanTags.length === 0,
      detail: `${bannedTibetanTags.length}/0 ${bannedTibetanTags.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '3.0严禁古偶风辞藻与现代悬浮价值观(==0)',
      pass: antiGuouCliches.length === 0,
      detail: `${antiGuouCliches.length}/0 ${antiGuouCliches.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '3.0全书严禁生造「暗xx」名词(==0)',
      pass: coinedAnNouns.length === 0,
      detail: `${coinedAnNouns.length}/0 ${coinedAnNouns.slice(0, 6).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '3.0全书严禁AI生造词/现代词与病句重词(==0)',
      pass: coinedAiAndModernWords.length === 0,
      detail: `${coinedAiAndModernWords.length}/0 ${coinedAiAndModernWords.slice(0, 6).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '3.0作战兵刃100%禁锤与铁骨朵(仅允小铁锤==0)',
      pass: combatHammerBan.length === 0,
      detail: `${combatHammerBan.length}/0 ${combatHammerBan.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '3.0引号外禁世伯/叔父辈分代称(==0)',
      pass: narrKinshipVocative.length === 0,
      detail: `${narrKinshipVocative.length}/0 ${narrKinshipVocative.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '3.0禁否定转折独立词与说教句(并非/并不/反倒/非但/岂不是/这就是说/不是而是==0)',
      pass: negTransitionClauses.length === 0,
      detail: `${negTransitionClauses.length}/0 ${negTransitionClauses.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '3.0零容忍硬禁词(霎时/瞬间/暗礁/礁石/暴涨/暴喝/暴吼/暴突/坛主/本座==0)',
      pass: banned30HardWords.length === 0,
      detail: `${banned30HardWords.length}/0 ${banned30HardWords.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '去二代AI硬通感与替读者演感受(==0)',
      pass: secondGenSynesthesia.length === 0 && dashSlogan.length === 0,
      detail: `${secondGenSynesthesia.length + dashSlogan.length}/0 ${[...secondGenSynesthesia, ...dashSlogan].slice(0, 3).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '跨卷旧人重逢去立绘卡/正是XXX(==0)',
      pass: reentryCardDump.length === 0,
      detail: `${reentryCardDump.length}/0 ${reentryCardDump.slice(0, 3).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '通俗化去刻意仿古词(叩首/步到入出/垂抬眸/旋即==0)',
      pass: archaicStiffWords.length === 0,
      detail: `${archaicStiffWords.length}/0 ${archaicStiffWords.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '去AI紧张口癖(xxx一紧==0)',
      pass: yiJinTic.length === 0,
      detail: `${yiJinTic.length}/0 ${yiJinTic.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    { name: '防砖块段均(<=160)', pass: avgPara <= 160, detail: `${avgPara.toFixed(1)}` },
    {
      name: '反纯聊天刷屏(纯对话独段<=42%且连段<=4)',
      pass: pureDialogPct <= 42 && maxConsecPureDialog <= 4,
      detail: `${pureDialogPct.toFixed(1)}%, 连段=${maxConsecPureDialog}/4`,
    },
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
    ...(chNum >= 49
      ? [
          {
            name: '卷五去现代/力学/政经毒词(==0)',
            pass: vol5ModernToxic.length === 0,
            detail: `${vol5ModernToxic.length}/0 ${vol5ModernToxic.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
          },
          {
            name: '卷五去舞台方阵词「齐齐」(==0)',
            pass: vol5StageQiQi.length === 0,
            detail: `${vol5StageQiQi.length}/0 ${vol5StageQiQi.slice(0, 4).map((h) => `L${h.line}`).join(',')}`,
          },
          {
            name: '卷五去秒表停顿(三息/五六息==0)',
            pass: vol5Stopwatch.length === 0,
            detail: `${vol5Stopwatch.length}/0 ${vol5Stopwatch.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
          },
          {
            name: '卷五限说话情绪标签(沉/冷/哑/脆/瓮声道<=1)',
            pass: vol5VoiceTag.length <= 1,
            detail: `${vol5VoiceTag.length}/1`,
          },
          {
            name: '卷五去天气风雪时辰模板开篇(s02-s05禁直起)',
            pass: !vol5WeatherOpener,
            detail: vol5WeatherOpener ? `首句撞模板「${firstBodyLine.slice(0, 14)}…」` : 'OK',
          },
        ]
      : []),
    {
      name: '近邻(±5回)10-gram照抄复读(<=2)',
      pass: repeatPhrases.length <= 2,
      detail: `${repeatPhrases.length} ${repeatPhrases.slice(0, 4).join('、')}`,
    },
  ];

  // Gate 2: Writing-Craft & Anti-Goodhart (Wuxia-calibrated)
  const narExclam = scan(/！|!/, true);
  const totExclam = scan(/！|!/, false);
  const quotes125: Hit[] = [];
  const stiffDialogVocatives: Hit[] = [];
  const stiffVocRe =
    /(?:[赵钱孙李周吴郑王冯陈杨朱秦许何吕张严魏马巴乌阿高宋杜卢祝樊崔程石游甘陆]百夫长|[赵钱孙李周吴郑王冯陈孙高程]书吏|周大账房|周小账房|周大掌柜|冯木匠)/g;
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
  const fixedSfxHits = scan(
    /[当啪嗤咔砰呛噗叮轰咣哐哗嗡铮咚嚓]{1,2}的一声|一声(?:脆|闷|轻|巨|大|清|裂|爆|低)响|发出一声/,
    true,
  );
  const fixedSfxCap = isFullChFile ? 8 : 2;
  const bareAdjacentQuotes = scan(/」\s*「|”\s*“/, false);

  const dialogIThink: Hit[] = [];
  const asYouKnowBob: Hit[] = [];
  const longQuotes: Hit[] = [];
  const longSents: Hit[] = [];
  const acousticConflicts: Hit[] = [];
  const prosodyConflicts: Hit[] = [];
  const flatShoutQuotes: Hit[] = [];
  const freezeFrameCaptions: Hit[] = [];
  const industrialCliches = scan(
    /眼神[微一]凝|眉峰[微一]凛|瞳孔.{0,3}缩|指节.{0,4}[泛发]白|[嗓语]音发冷|脊背挺得笔直|空气登时一静|空气一静|场中登时一静|竟连半[点分星]/,
    true,
  );
  const openingTimestampRe =
    /^(?:(?:转眼|又过|过了)[^，。]{0,6}[，,]?\s*)?(?:(?:大德|至元)[一二三四五六七八九十百廿卅\d]+年|(?:次日)?[正二三四五六七八九十冬腊]{1,2}月(?:[初十廿卅一二三四五六七八九]+日?|上旬|中旬|下旬)|初[一二三四五六七八九十](?:日|夜|清晨|拂晓|黎明|午后|傍晚|申时|辰时|巳时|未时)|[子丑寅卯辰巳午未申酉戌亥]时(?:初|末|正)?[，,])/;
  const openingTimestamps: Hit[] = [];
  let checkedFirstBodyLine = false;

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line || line.startsWith('#') || isSceneBreak(line)) continue;
    if (!checkedFirstBodyLine) {
      checkedFirstBodyLine = true;
      const om = line.match(openingTimestampRe);
      if (om) openingTimestamps.push({ line: i + 1, match: om[0] });
    }
    for (const part of line.split(/[。！？!?…]+/)) {
      const cjk = countCjk(part);
      if (cjk > 140) longSents.push({ line: i + 1, match: `${cjk}字` });
    }
    // Preserve 1-4 char onomatopoeia quotes like 「啪」, strip only actual dialogue quotes!
    const narKeepOno = line
      .replace(/[：:]「[^」]*」|[：:]“[^”]*”/g, '：〖DLG〗')
      .replace(/「[^」]{5,}」|“[^”]{5,}”/g, '〖DLG〗');
    for (const cl of narKeepOno.split(/[。！？；]/)) {
      if (
        /(?:慢吞吞|缓缓|慢慢|轻轻|悄无声息|无声|悄然|静静)[^，]{0,10}(?:「?(?:啪|砰|轰|哐啷|咔嚓|呛啷|当啷|哗啦)」?(?:地|的一声)|一声巨响)/.test(
          cl,
        ) ||
        /[「“]?啪[」”]?(?:地|的一声)?[^，]{0,8}(?:合上|翻开|放下)[^，]{0,8}(?:书|卷|册|经)|「?啪」?地滑落|跌落泥水，摔作两半|(?:踹|推开|撞开)[^，]{0,14}(?:拍在|撞在)门框/.test(
          cl,
        )
      ) {
        acousticConflicts.push({ line: i + 1, match: cl.trim().slice(0, 18) });
      }
    }
    const ffc = narKeepOno.match(
      /(?:瞥|看|扫|望)了?一眼[^，。〖〗]{7,24}的[\u4e00-\u9fff]{1,6}|犹自轻晃|犹自嗡嗡|仍在嗡嗡/,
    );
    if (ffc) {
      freezeFrameCaptions.push({ line: i + 1, match: ffc[0] });
    }
    for (const tm of line.matchAll(
      /((?:淡淡|平淡|平静|低声|轻声|柔声|温言|缓声|随口|慢吞吞|脆声|压低嗓子|压低嗓音|压低声)[^，。：「”]{0,8}道)[：:]「([^」]+)」/g,
    )) {
      const tag = tm[1] ?? '';
      const q = tm[2] ?? '';
      const exclams = (q.match(/！|!/g) ?? []).length;
      const isCalmTag = /淡淡|平淡|平静|温言|缓声|随口|慢吞吞/.test(tag);
      if (
        (isCalmTag && exclams >= 1) ||
        (!isCalmTag && exclams >= 2) ||
        (/脆声/.test(tag) && exclams >= 1 && q.length > 35)
      ) {
        prosodyConflicts.push({ line: i + 1, match: `${tag}(${exclams}!)` });
      }
    }
    for (const sm of line.matchAll(
      /(?:骂道|吼道|大喝道?|厉声喝道|厉声道|嘶声道)[：:]「([^」]+)」/g,
    )) {
      const q = sm[1] ?? '';
      if (!q.includes('！') && !q.includes('？') && q.includes('。')) {
        flatShoutQuotes.push({ line: i + 1, match: q.slice(0, 18) });
      }
    }
    for (const m of line.matchAll(/「([^」]+)」|“([^”]+)”/g)) {
      const q = m[1] ?? m[2] ?? '';
      const qLen = countCjk(q);
      if (qLen >= 175) longQuotes.push({ line: i + 1, match: `${qLen}字` });
      if (qLen >= 125) quotes125.push({ line: i + 1, match: `${qLen}字` });
      for (const svm of q.matchAll(stiffVocRe)) {
        stiffDialogVocatives.push({ line: i + 1, match: svm[0] });
      }
      if (/我认为|我觉得|依我看|在我看来/.test(q)) {
        dialogIThink.push({ line: i + 1, match: '我认为/觉得' });
      }
      if (/如你所知|你应该清楚|众所周知|别忘了我们|你也知道我们/.test(q)) {
        asYouKnowBob.push({ line: i + 1, match: '共识科普' });
      }
    }
  }

  const narExclamCap = 0;
  const totExclamCap = isFullChFile ? 85 : Math.max(20, Math.ceil((55 * totalChars) / 10000));
  const quotes125Cap = isFullChFile ? 4 : 2;
  const semiCap = cap(3, 2);
  const craftChecks = [
    { name: `叙述层感叹号(<=${narExclamCap})`, pass: narExclam.length <= narExclamCap, detail: `${narExclam.length}/${narExclamCap} ${narExclam.map((h) => `L${h.line}`).join(',')}` },
    { name: `全篇总感叹号(<=${totExclamCap})`, pass: totExclam.length <= totExclamCap, detail: `${totExclam.length}/${totExclamCap}` },
    {
      name: '吼骂台词缺情绪标点(==0)',
      pass: flatShoutQuotes.length === 0,
      detail: `${flatShoutQuotes.length}/0 ${flatShoutQuotes.slice(0, 3).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    { name: '动机含糊词(==0)', pass: vagueMotif.length === 0, detail: `${vagueMotif.length}/0` },
    { name: '空洞程度词(==0)', pass: hollowInt.length === 0, detail: `${hollowInt.length}/0` },
    { name: 'POV自视表情(==0)', pass: povSelfFace.length === 0, detail: `${povSelfFace.length}/0` },
    {
      name: '台词弱化/科普腔/生硬职衔称呼(==0)',
      pass: dialogIThink.length === 0 && asYouKnowBob.length === 0 && stiffDialogVocatives.length === 0,
      detail: `${dialogIThink.length + asYouKnowBob.length + stiffDialogVocatives.length}/0 ${stiffDialogVocatives.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    { name: '单句台词红线(<175字且>=125字受控)', pass: longQuotes.length === 0 && quotes125.length <= quotes125Cap, detail: `>=175:${longQuotes.length}/0, >=125:${quotes125.length}/${quotes125Cap}` },
    { name: '零现代自造对话标签', pass: badModernTags.length === 0, detail: `${badModernTags.length}/0` },
    { name: `金庸弃分号(<=${semiCap})`, pass: semicolons.length <= semiCap, detail: `${semicolons.length}/${semiCap}` },
    { name: '无标签裸引号粘连(==0)', pass: bareAdjacentQuotes.length === 0, detail: `${bareAdjacentQuotes.length}/0` },
    { name: '超长句墙(>140字==0)', pass: longSents.length === 0, detail: `${longSents.length}/0` },
    {
      name: '声动物理冲突(==0)',
      pass: acousticConflicts.length === 0,
      detail: `${acousticConflicts.length}/0 ${acousticConflicts.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '标签语气与感叹号冲突(==0)',
      pass: prosodyConflicts.length === 0,
      detail: `${prosodyConflicts.length}/0 ${prosodyConflicts.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '动作帧总结长定语/超时震颤[软提示]',
      pass: true,
      detail: `${freezeFrameCaptions.length}/0 ${freezeFrameCaptions.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '节首禁用日志时间戳(==0)',
      pass: openingTimestamps.length === 0,
      detail: `${openingTimestamps.length}/0 ${openingTimestamps.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '工业化情绪套话清零(==0)',
      pass: industrialCliches.length === 0,
      detail: `${industrialCliches.length}/0 ${industrialCliches.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `去广播剧固定拟声模板(<=${fixedSfxCap})`,
      pass: fixedSfxHits.length <= fixedSfxCap,
      detail: `${fixedSfxHits.length}/${fixedSfxCap} ${fixedSfxHits.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
  ];

  // Gate 3: Yuan-Era Lexicon + Mongol Live-Title Rule + Anti-Web-Wuxia + Canon Firewall + 2.0 De-Accounting
  const anachronismKeju = scan(/进士|举人|考秀才|童生|八股|状元郎|乡试|会试/, false);
  const narrativeXiucai = scan(/秀才/, true);
  const anachronismGov = scan(
    /巡抚|总督|(?<![不深明早岂焉未知])知府(?!上|中|里|内|外|门)|把总(?!簿|册|账|单|纲|根|揽|持|握)|按察司|按察使|锦衣卫|东厂|西厂|内阁|布政使|总兵|什长|排军|银票|票号|钱庄|旱烟|烟袋|烟锅|(?<![青炊香云雾黑白浓淡])烟丝(?!丝)|辣椒|(?:盐水|油炸|炒|生)花生|(?<![梅桃杏梨芦浪灯火水雪霜])花生(?!出|长|根)|白薯|甘薯|山芋|玉米|包谷|红薯|番薯|土豆|马铃薯|番茄|玻璃|西洋|茶晶|琉璃厂|烧刀子|金属|钢铁|线装|《四书》|太师椅|水银镜|金华府|红泥暖炕|御林军|大内侍卫|九门提督|奉天承运|元成宗|成宗皇帝|元武宗|武宗皇帝|元仁宗|仁宗皇帝|元英宗|元顺帝|前朝旧儒衫|前朝旧儒袍|前朝旧长衫|前朝宽袖旧布儒袍|前朝读书人[^，。]{0,6}长衫|窄袖[^，。]{0,6}前朝/,
    false,
  );
  const obscureYuanTerms = scan(
    /阿速|钦察|康里|畏兀儿|质孙|熟铁骨朵|羊羔|斡脱|诡寄|为驱|氆氇|牙人|牙行|牙婆|驱口|达鲁花赤/,
    false,
  );
  const westernEthnicTags = scan(/色目|回回|波斯|西域|八思巴/, false);
  const westernEthnicSecCap = isFullChFile ? 4 : 2;
  const narrativeDahan = scan(/(?<!满头|一身|满身|豆)大汗(?!淋漓|珠)/, true);
  const copperCoinHits = chNum === 48 ? [] : scan(/铜钱/, false);
  const prematureSpouseHits = chNum < 59 && chNum !== 17 ? scan(/内子|内人|我夫妻|夫妻二人/, false) : [];
  const purged20Gimmicks = scan(
    /平准九剑|权衡剑法|正气导引法|四柱清册|算盘|周小账房|周大掌柜|周账房|小妖女|促狭|噗嗤|噗哧|梨涡|花枝乱颤|眼珠一转|刀痴|见猎心喜|吕梁四匠|柳巷二丑|阿棘/,
    false,
  );
  const modernLaoXiaoAddress = scan(
    /(?<![长元父族乡遗一二三四五六七八九十百千匹头条棵株座间辆])(?:老|小)(?:赵|钱(?!财|钞|袋|庄|串|粮|银)|孙(?!子|女|儿)|李|周(?!遭|围|身|边)|吴|郑|王(?!法|爷|府|妃|八)|冯|陈(?!年|旧)|卫(?!兵|士)|蒋|沈|韩|杨(?!家|柳|树)|朱(?!漆|红|印|砂|门)|秦|许(?!多|久|是)|何(?!必|苦|况|曾|尝|须|处|人|事|物|等|止|以)|吕|张(?!口|嘴|望|扬|灯|弦|罗)|曹|严(?!厉|密|肃|重|冬|寒|词|令|格)|华|魏|陶(?!碗|罐|盆|勺|窑)|姜|谢(?!过|礼|恩|绝)|苏(?!州)|潘|范|彭|鲁|韦|马(?!车|匹|队|军|弁|刀|蹄|哨|鞭|夫|鞍|厩|步|掌)|袁|唐|费|廉|薛|雷|贺|罗|傅|余(?!烬|光|音|下|党|波|韵|势|威|生)|顾|孟|黄(?!牛|酒|铜|土|纸|昏|布|绸|袍|沙|河)|萧|尹|姚|汪|宋(?!朝|代|人|室)|戴|庞|熊|祝|董|梁|杜|阮|贾|郭|梅(?!林|花|枝)|徐|邱|蔡|田(?!埂|地|产|碑|亩|畔)|樊|胡(?!子|须|人|服|话|商|官|僧|骑|闹|乱|说|扯)|卢|莫(?!非|要|怪|急|怕|不是|管)|丁|邓|崔|程|裴|陆(?!续|路|地)|焦(?!急|躁|黑|烟|痕|香|裂|灼|糊|硬|炭)|甘(?!心|愿)|刘|詹|黎|赖|乔|谭|耿)(?![大伯叔婶娘姑婆爷哥弟兄嫂妹丈公老夫妇汉婆道僧师尼掌柜管事东家账房船夫官差捕快军卒])/,
    false,
  );
  const webWuxia = scan(
    /系统|宿主|面板|升级|元婴|筑基|先天境|宗师境|大宗师境|后天境|化劲期|大圆满|突破境界|战力榜|气息碾压|恐怖如斯|倒吸一口凉气|恐怖的威压|丹田气海轰然|扮猪吃虎|降维打击|区区废物|地面龟裂如蛛网/,
    false,
  );
  const explicitJinYongProps = isCh60
    ? scan(/郭破虏|玄铁|叫花鸡|泥浆烤|老顽童|玉镯|酒葫芦|糟鹅|洁癖|峨眉派|灭绝|风陵渡|风陵老尼|骰子/, false)
    : scan(/郭破虏|玄铁|武林至尊|叫花鸡|泥浆烤|老顽童|玉镯|酒葫芦|糟鹅|洁癖|峨眉派|灭绝|风陵渡|风陵老尼|骰子/, false);
  const canonLeak = isCh60
    ? scan(/乾坤大挪移|九阳神功|太极拳|张无忌|赵敏|周芷若|杨逍|谢逊|灭绝师太/, false)
    : scan(/屠龙|倚天|乾坤大挪移|九阳神功|太极拳|张无忌|赵敏|周芷若|杨逍|谢逊|灭绝师太/, false);

  const relChronoHits = checkRelativeChronology(chNum, lines);

  const eraChecks = [
    {
      name: '跨回相对纪年算术门禁(去年/前年/三年前×白马寺/太华/芦花渡/丹河==0)',
      pass: relChronoHits.length === 0,
      detail: `${relChronoHits.length}/0 ${relChronoHits.slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '元代无科举红线(禁明清功名/叙述秀才)',
      pass: anachronismKeju.length === 0 && narrativeXiucai.length === 0,
      detail: `${anachronismKeju.length + narrativeXiucai.length}/0 ${[...anachronismKeju, ...narrativeXiucai].map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '元代官制/器物/作物/铜钱红线',
      pass: anachronismGov.length === 0 && copperCoinHits.length === 0 && narrativeDahan.length === 0,
      detail: `gov=${anachronismGov.length}, 铜钱=${copperCoinHits.length}, 旁白大汗=${narrativeDahan.length} ${[...anachronismGov, ...copperCoinHits, ...narrativeDahan].slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: `生僻元代音译清零与色目词限额(<=${westernEthnicSecCap})`,
      pass: obscureYuanTerms.length === 0 && westernEthnicTags.length <= westernEthnicSecCap,
      detail: `生僻=${obscureYuanTerms.length}/0, 色目回回波斯西域=${westernEthnicTags.length}/${westernEthnicSecCap} ${[...obscureYuanTerms, ...westernEthnicTags].slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '2.0去算账/去油滑网文梗/去超前称谓(==0)',
      pass: purged20Gimmicks.length === 0 && prematureSpouseHits.length === 0,
      detail: `${purged20Gimmicks.length + prematureSpouseHits.length}/0 ${[...purged20Gimmicks, ...prematureSpouseHits].slice(0, 4).map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '现代称呼红线(禁老/小+姓氏)',
      pass: modernLaoXiaoAddress.length === 0,
      detail: `${modernLaoXiaoAddress.length}/0 ${modernLaoXiaoAddress.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '反网文武侠/玄幻境界词',
      pass: webWuxia.length === 0,
      detail: `${webWuxia.length}/0 ${webWuxia.map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
    {
      name: '《倚天》防火墙与金庸显性名物禁令(Ch60留奇谣)',
      pass: canonLeak.length === 0 && explicitJinYongProps.length === 0,
      detail: `${canonLeak.length + explicitJinYongProps.length}/0 ${[...canonLeak, ...explicitJinYongProps].map((h) => `L${h.line}「${h.match}」`).join(',')}`,
    },
  ];

  // Accumulate per-chapter rollup (prefer section files if present, or full chapter file if passed directly)
  if (chNum > 0 && (isSectionFile || !targetFiles.some((tf) => basename(tf).startsWith(`ch${String(chNum).padStart(2, '0')}-s`)))) {
    const prev = chapterRollups.get(chNum) ?? {
      chNum,
      files: [],
      cjk: 0,
      dengShi: 0,
      lengXiao: 0,
      stageVoice: 0,
      westernEthnic: 0,
      crutchWords: 0,
      narExclam: 0,
      totExclam: 0,
      quotes125: 0,
      spokenDialogTotal: 0,
      nakedOrMidDialog: 0,
      maxConsecNameStart: 0,
      niqiu: 0,
      shunShouShi: 0,
      chippedBowl: 0,
      darkRed: 0,
      fadedRobe: 0,
      fixedSfx: 0,
      npcTagCounts: new Map<string, number>(),
    };
    prev.files.push(fileName);
    prev.cjk += totalChars;
    prev.dengShi += dengShi.length;
    prev.lengXiao += lengXiao.length;
    prev.stageVoice += stageVoiceTags.length;
    prev.westernEthnic += westernEthnicTags.length;
    prev.crutchWords += crutchWords.length;
    prev.narExclam += narExclam.length;
    prev.totExclam += totExclam.length;
    prev.quotes125 += quotes125.length;
    prev.spokenDialogTotal += spokenDialogTotal;
    prev.nakedOrMidDialog += nakedOrMidDialog;
    if (maxConsecNameStart > prev.maxConsecNameStart) prev.maxConsecNameStart = maxConsecNameStart;
    prev.niqiu += niqiuHits.length;
    prev.shunShouShi += shunShouShiHits.length;
    prev.chippedBowl += chippedBowlHits.length;
    prev.darkRed += darkRedHits.length;
    prev.fadedRobe += fadedRobeHits.length;
    prev.fixedSfx += fixedSfxHits.length;
    const npcTagRe =
      /(?:鹰鼻|阔肩|黑瘦|高颧骨|尖下巴|宽脸|白发|瘦高|灰布衫|灰衣|络腮胡|缺牙|黄脸|塌鼻|圆脸|矮胖|细眼|麻脸|疤面|独眼|驼背|瘦削|紫面|红脸|大胡子|秃顶|光头)(?:老|瘦|胖|矮|高)?(?:番人|番卫|番僧|和尚|逃僧|汉僧|汉子|船夫|船工|纤夫|水手|水工|盐兵|军卒|军头|头目|班头|牌头|巡丁|巡头|什长|排军|牙客|客商|护院|管事|渔家|老者|老汉|少年|青年|男子|书生|道人|乞丐|跛丐)/g;
    for (const m of narrative.matchAll(npcTagRe)) {
      const tag = m[0];
      prev.npcTagCounts.set(tag, (prev.npcTagCounts.get(tag) ?? 0) + 1);
    }
    chapterRollups.set(chNum, prev);
  }

  // Gate 4: Epistemic, Secret-Tier, Lighting, Camera & Voice Quantified Audit
  const epistemicIssues = canonState ? auditEpistemicText(relPath, raw, canonState) : [];

  // Gate 5: Character 4-Axis Behavioral Telemetry & Dynamic-Threshold OOC Audit
  const oocRes = canonState
    ? auditCharacterOocText(relPath, raw, canonState)
    : { issues: [], telemetry: [], dyadicTelemetry: [], voiceSamples: [] };
  allCharTelemetry.push(...oocRes.telemetry);
  allDyadicTelemetry.push(...oocRes.dyadicTelemetry);
  allVoiceSamples.push(...oocRes.voiceSamples);

  // Gate 6: Pacing & Momentum Friction Audit
  const paceIssues = auditPacingText(relPath, raw);

  const styleOver = styleChecks.filter((c) => !c.pass);
  const craftOver = craftChecks.filter((c) => !c.pass);
  const eraOver = eraChecks.filter((c) => !c.pass);
  totalStyleOver += styleOver.length;
  totalCraftOver += craftOver.length;
  totalEraOver += eraOver.length;
  totalEpistemicOver += epistemicIssues.length;
  totalOocOver += oocRes.issues.length;
  totalPaceOver += paceIssues.length;

  console.log(
    `[${relPath}] 字数=${totalChars} | 段均=${avgPara.toFixed(1)} | 句长=${avgSent.toFixed(1)}±${stdSent.toFixed(1)} | 逗号=${commaPer1k.toFixed(1)}/k | 独白段=${pureDialogPct.toFixed(1)}% | styleOver=${styleOver.length} | craftOver=${craftOver.length} | eraOver=${eraOver.length} | epistemicOver=${epistemicIssues.length} | oocOver=${oocRes.issues.length} | paceOver=${paceIssues.length}`,
  );
  for (const f of styleOver) console.log(`  [STYLE OVER] ${f.name}: ${f.detail}`);
  for (const f of craftOver) console.log(`  [CRAFT OVER] ${f.name}: ${f.detail}`);
  for (const f of eraOver) console.log(`  [ERA OVER] ${f.name}: ${f.detail}`);
  for (const e of epistemicIssues) {
    console.log(`  [EPISTEMIC ${e.code}] L${e.line} ${e.match} — ${e.detail}`);
  }
  for (const o of oocRes.issues) {
    console.log(
      `  [${o.code}] L${o.line} ${o.character}.${o.axis}=${o.score} [${o.band[0]}..${o.band[1]}] 「${o.match}」 — ${o.detail}`,
    );
  }
  for (const p of paceIssues) {
    console.log(`  [${p.code}] L${p.line} ${p.match} — ${p.detail}`);
  }
}

// Chapter-level 2.0 Rollup Gate (runs whenever a full chapter file or all 5 sections of chXX are verified)
for (const [chNum, r] of [...chapterRollups.entries()].sort((a, b) => a[0] - b[0])) {
  const isCompleteChapter = r.files.some((f) => /^ch\d+\.md$/.test(f)) || r.files.length === 5;
  if (!isCompleteChapter) continue;
  const nakedPct = (r.nakedOrMidDialog * 100) / Math.max(1, r.spokenDialogTotal);
  const chIssues: string[] = [];
  if (r.cjk < 13500) chIssues.push(`单回纯汉字不足(${r.cjk}<13500)`);
  if (r.dengShi > 5) chIssues.push(`整回「登时」超限(${r.dengShi}>5)`);
  if (r.lengXiao > 2) chIssues.push(`整回「冷笑」超限(${r.lengXiao}>2)`);
  if (r.stageVoice > 5) chIssues.push(`整回舞台说话标签超限(${r.stageVoice}>5)`);
  if (r.westernEthnic > 4) chIssues.push(`整回色目/回回/波斯/西域词超限(${r.westernEthnic}>4)`);
  if (r.crutchWords > 30) chIssues.push(`整回机械拐杖词超限(${r.crutchWords}>30)`);
  if (r.narExclam > 0) chIssues.push(`整回旁白感叹号超限(${r.narExclam}>0)`);
  if (r.totExclam > 85) chIssues.push(`整回总感叹号超限(${r.totExclam}>85)`);
  if (r.quotes125 > 4) chIssues.push(`整回>=125字长对白超限(${r.quotes125}>4)`);
  if (r.spokenDialogTotal >= 10 && nakedPct < 18) {
    chIssues.push(`整回裸对白+中插动作占比不足(${nakedPct.toFixed(1)}%<18%)`);
  }
  if (r.niqiu > 1) chIssues.push(`整回「泥鳅」超限(${r.niqiu}>1)`);
  if (r.shunShouShi > 8) chIssues.push(`整回「顺手/顺势」超限(${r.shunShouShi}>8)`);
  if (r.chippedBowl > 3) chIssues.push(`整回「缺口/粗瓷」超限(${r.chippedBowl}>3)`);
  if (r.darkRed > 4) chIssues.push(`整回「暗红」超限(${r.darkRed}>4)`);
  if (r.fadedRobe > 1) chIssues.push(`整回「洗白/半旧青衫」超限(${r.fadedRobe}>1)`);
  if (r.fixedSfx > 8) chIssues.push(`整回广播剧固定拟声模板超限(${r.fixedSfx}>8)`);
  const overNpcTags = [...r.npcTagCounts.entries()].filter(([, cnt]) => cnt > 3);
  if (overNpcTags.length > 0) {
    chIssues.push(
      `整回NPC外貌+身份标签复读超限(>3): ${overNpcTags.map(([t, c]) => `${t}=${c}`).join('、')}`,
    );
  }
  console.log(
    `[CHAPTER ch${String(chNum).padStart(2, '0')} ROLLUP] 纯汉字=${r.cjk} | 裸对白+中插=${nakedPct.toFixed(1)}%(${r.nakedOrMidDialog}/${r.spokenDialogTotal}) | 登时=${r.dengShi}/5 | 冷笑=${r.lengXiao}/2 | 舞台标签=${r.stageVoice}/5 | 色目词=${r.westernEthnic}/4 | 拐杖词=${r.crutchWords}/30 | 旁白!=${r.narExclam}/0 | 总!=${r.totExclam}/85 | 连名起段=${r.maxConsecNameStart}/6 | issues=${chIssues.length}`,
  );
  for (const ci of chIssues) {
    console.log(`  [CHAPTER OVER] ch${String(chNum).padStart(2, '0')}: ${ci}`);
    totalStyleOver++;
  }
}

console.log(
  `\nSUMMARY: FILES=${targetFiles.length} | TOTAL_WORDS=${totalWords} | STYLE_OVER=${totalStyleOver} | CRAFT_OVER=${totalCraftOver} | ERA_OVER=${totalEraOver} | EPISTEMIC_OVER=${totalEpistemicOver} | OOC_OVER=${totalOocOver} | PACE_OVER=${totalPaceOver}`,
);

if (writeTelemetry && existsSync(draftsDir)) {
  mkdirSync(join(root, 'reports'), { recursive: true });
  writeFileSync(
    join(root, 'reports', 'style-telemetry.json'),
    `${JSON.stringify({ updatedAt: new Date().toISOString(), filesCount: allDraftFiles.length, totalWords }, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    join(root, 'reports', 'character-telemetry.json'),
    `${JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        records: allCharTelemetry,
        dyadic: allDyadicTelemetry,
        voiceProfiles: summarizeVoiceProfiles(allVoiceSamples),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}

if (
  totalStyleOver > 0 ||
  totalCraftOver > 0 ||
  totalEraOver > 0 ||
  totalEpistemicOver > 0 ||
  totalOocOver > 0 ||
  totalPaceOver > 0
) {
  process.exit(1);
}
