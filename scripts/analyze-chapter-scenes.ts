#!/usr/bin/env bun
/**
 * 金庸五部原著（210 回 · 509 万字）vs《河岳正气歌》前七回
 * 「单回物理空间场景数 (Spatial Venue Scenes) × 时间幕数 (Temporal Acts) × 单场驻留字数」实测统计器
 *
 * 严格区分两个维度：
 *   1. 时间幕 (Temporal Act): 发生显式时间跳跃（次日/当晚/过了数日/半个时辰后）或双线「却说」切分；
 *   2. 物理空间场 (Spatial Venue Scene): 发生时间跳跃，或人物离开原场馆进入新物理场馆且驻留 >= 700 字
 *      （如《天龙14》松鹤楼 -> 城外官道茶肆 -> 江南碾坊 = 1个连续白天内的 3 个物理空间场；
 *        《笑傲04》回雁楼 -> 荒野小溪 -> 群玉院 = 3 个物理空间场；
 *        《河岳01》野茶寮 -> 西仓火场 -> 水门栈桥 -> 河湾暗巷 = 同夜 4 个物理空间场）。
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type VenueClass =
  | 'TAVERN_TEASHOP' // 酒楼/酒肆/茶寮/茶馆
  | 'INN_LODGING' // 客店/客栈/老店
  | 'MANOR_HALL_ROOM' // 宅院/山庄/镖局/丝行/厅堂/书房/厢房/闺房/群玉院
  | 'TEMPLE_SHRINE' // 寺庙/大殿/禅院/偏寮/道观/破庙/土地庙/山神庙
  | 'PRISON_GOV_PLAZA' // 大牢/死牢/官衙/公堂/法场/菜市口/校场
  | 'WAREHOUSE_MILL' // 货仓/西仓/盐仓/碾坊/灶房/砖窑/船棚
  | 'CAVE_TOMB_SECRET' // 山洞/石室/古墓/密室/地窖
  | 'BOAT_CABIN_WATER' // 大船/海船/画舫/乌篷船/底舱
  | 'BRIDGE_DOCK_GATE' // 渡口/码头/栈桥/拱桥/水关/盐卡
  | 'STREET_ALLEY' // 长街/大街/暗巷/小巷/市集
  | 'MOUNTAIN_PEAK' // 山顶/峰顶/光明顶/少室山/山道/悬崖
  | 'FOREST_WILD'; // 杏子林/树林/松林/竹林/荒野/大漠/草原/雪地/芦苇滩

const VENUE_DETECTORS: Array<[VenueClass, RegExp]> = [
  ['PRISON_GOV_PLAZA', /死牢|大牢|牢房|监牢|公堂|官衙|府衙|法场|菜市口|高台刑场/],
  ['CAVE_TOMB_SECRET', /山洞|岩洞|石洞|石室|活死人墓|古墓|密室|地牢|铁牢/],
  ['TAVERN_TEASHOP', /酒楼|小酒店|酒肆|小酒肆|小酒馆|酒馆|松鹤楼|回雁楼|醉仙楼|野茶寮|茶寮|茶摊|茶馆/],
  ['INN_LODGING', /客店|客栈|安渡老店|老店|客舍/],
  ['TEMPLE_SHRINE', /少林寺|承天寺|法华寺|铁枪庙|破土地庙|土地庙|山神庙|重阳宫|大禅院|大殿|方丈室|偏寮|破庙|古庙|祠堂/],
  ['WAREHOUSE_MILL', /西仓|大货仓|盐仓|碾坊|水磨坊|大灶房|废砖窑|修船棚/],
  ['BOAT_CABIN_WATER', /海船|双桅大船|船舱|底舱|乌篷船上|小舟上|扁舟|画舫/],
  ['BRIDGE_DOCK_GATE', /水门栈桥|中栈桥|单孔青石拱桥|独孔青石桥|青石拱桥|石驳码头|水关|盐卡|水栅/],
  ['MANOR_HALL_ROOM', /福威镖局|陆家庄|归云庄|绿柳庄|云台山庄|剑湖宫|练武厅|许氏丝行|临河二楼账房|丝行正厅|丝行东厢|群玉院|大厅|花厅|书房|卧房|内室|闺房|东厢房/],
  ['STREET_ALLEY', /石板街|青石长街|丁字暗巷|僻静小巷|窄巷|暗巷|东市|西市/],
  ['MOUNTAIN_PEAK', /光明顶|少室山|华山绝顶|武当山顶|峰顶|山顶|莫厘峰半山|半山松林|西北角的山坡|山坡上|山腰/],
  ['FOREST_WILD', /杏子林|黑松林|树林|松林|梅林|竹林|黑芦暗沟|芦苇荡|荒滩|山坳|乱石之中|乱石堆|雪地|大漠|草原|王盘山岛/],
];

// 首句时间跳切或双线切换（剔除「过了半晌/良久」等同场微停顿，仅统计真实跨时段/跨日跳切与双线切换）
const TIME_OR_LINE_CUT_RE =
  /^(?:[^，。“「]{0,10})?(?:次日|第二日|第三日|第四日|第五日|数日后|几日后|十余日后|十二日|三日后|半月后|数月后|一年后|过了[一二三四五六七八九十百半数几]+(?:日|天|月|年|个?时辰)|半个时辰后|一顿饭时分|到了(?:次日|第二日|傍晚|半夜|子夜|三更|五更|天明|午后|黄昏)|这日(?:清晨|早晨|晌午|午后|傍晚|晚间|夜里)|这一日|那日(?:清晨|午后|傍晚|夜里)|是日|是夜|当夜|当晚|入夜后|次晨|黎明时分|天明时分|天亮后|傍晚时分|黄昏时分|二更时分|三更时分|五更时分|早起|不一日|却说|且说|再说|按下[^，。]{2,8}不表|单表)/;

// 显式空间位移触发词（只有伴随移步/转场动词出现新场馆，才认定为换场，避免台词提及异地名误切！）
const MOVE_TRIGGER_RE =
  /走出|奔出|逃出|冲出|掠出|跨出|出了|出得|离开|辞别|走进|奔进|逃进|冲进|钻进|闪入|潜入|转入|转过|走向|来到|回到|赶到|行到|走到|奔到|驰到|摸到|登上|踏上|拐进|摇进|划入|穿过|绕过|一路|疾行|狂奔|疾奔/;

function detectParagraphVenue(narFirstTwoSents: string): VenueClass | null {
  for (const [vc, rx] of VENUE_DETECTORS) {
    if (rx.test(narFirstTwoSents)) return vc;
  }
  return null;
}

interface ChapterSceneReport {
  book: string;
  chIndex: number;
  heading: string;
  totalChars: number;
  temporalActCount: number; // 时间幕数
  spatialSceneCount: number; // 物理空间实质场数 (>= 750 字)
  transitionCount: number; // < 750 字过场段数
  meanSpatialSceneChars: number; // 物理单场平均字数
  maxSpatialSceneChars: number; // 最大物理主场景字数
  maxSpatialSharePct: number; // 最大物理主场景占比 %
  spatialSceneSizes: number[];
  venuesVisited: VenueClass[];
}

function analyzeChapterScenes(
  book: string,
  chIndex: number,
  heading: string,
  rawParas: string[]
): ChapterSceneReport {
  let temporalActs = 1;
  const rawBlocks: Array<{ chars: number; venue: VenueClass | null }> = [];

  let curChars = 0;
  let curVenue: VenueClass | null = null;
  let pendingVenue: VenueClass | null = null;
  let pendingChars = 0;

  for (const rawP of rawParas) {
    const p = rawP.trim();
    if (!p || p.startsWith('#') || /^(?:-\s*){3,}|(?:\*\s*){3,}$/.test(p)) continue;

    const pChars = p.replace(/\s+/g, '').length;
    const startsWithQuote = /^[“「『]/.test(p);
    const nar = p.replace(/「[^」]*」|“[^”]*”/g, '');
    const headNar = nar.split(/[。！？]/).slice(0, 2).join('。');

    const isTimeJump = !startsWithQuote && curChars > 0 && TIME_OR_LINE_CUT_RE.test(headNar);
    if (isTimeJump) temporalActs++;

    const detectedVenue = detectParagraphVenue(headNar);
    const hasMoveVerb = MOVE_TRIGGER_RE.test(headNar);

    if (curVenue === null && detectedVenue !== null) {
      curVenue = detectedVenue;
    }

    if (isTimeJump) {
      if (pendingChars > 0) {
        curChars += pendingChars;
        pendingChars = 0;
        pendingVenue = null;
      }
      if (curChars > 0) rawBlocks.push({ chars: curChars, venue: curVenue });
      curChars = pChars;
      curVenue = detectedVenue ?? curVenue;
      continue;
    }

    // 检测连续时间内的物理换场：出现移步动词 + 新场馆类别 != 当前场馆类别，且当前场馆已驻留 >= 750 字
    if (
      curChars >= 750 &&
      detectedVenue !== null &&
      curVenue !== null &&
      detectedVenue !== curVenue &&
      hasMoveVerb
    ) {
      if (pendingVenue === detectedVenue) {
        // 连续两段确认留在新场馆 -> 正式切分物理场景！
        rawBlocks.push({ chars: curChars, venue: curVenue });
        curVenue = detectedVenue;
        curChars = pendingChars + pChars;
        pendingVenue = null;
        pendingChars = 0;
      } else {
        // 先挂起一段观察，防止只是路过门口一句带过又回原屋
        if (pendingChars > 0) curChars += pendingChars;
        pendingVenue = detectedVenue;
        pendingChars = pChars;
      }
      continue;
    }

    if (pendingVenue !== null) {
      // 若第二段没有回到旧场馆，确认切入新场馆；若第二段立刻切回旧场馆，则合并回原场！
      if (detectedVenue === curVenue) {
        curChars += pendingChars + pChars;
        pendingVenue = null;
        pendingChars = 0;
      } else {
        rawBlocks.push({ chars: curChars, venue: curVenue });
        curVenue = pendingVenue;
        curChars = pendingChars + pChars;
        pendingVenue = null;
        pendingChars = 0;
      }
      continue;
    }

    curChars += pChars;
  }

  if (pendingChars > 0) curChars += pendingChars;
  if (curChars > 0) rawBlocks.push({ chars: curChars, venue: curVenue });

  const totalChars = rawBlocks.reduce((s, b) => s + b.chars, 0);
  const dramatic = rawBlocks.filter((b) => b.chars >= 750);
  const bridges = rawBlocks.filter((b) => b.chars < 750);
  if (dramatic.length === 0 && totalChars > 0) {
    dramatic.push({ chars: totalChars, venue: curVenue });
  }

  const sizes = dramatic.map((b) => b.chars);
  const maxSc = Math.max(...sizes);
  const sumDram = sizes.reduce((a, b) => a + b, 0);

  return {
    book,
    chIndex,
    heading,
    totalChars,
    temporalActCount: temporalActs,
    spatialSceneCount: dramatic.length,
    transitionCount: bridges.length,
    meanSpatialSceneChars: Math.round(sumDram / dramatic.length),
    maxSpatialSceneChars: maxSc,
    maxSpatialSharePct: Math.round((maxSc * 1000) / Math.max(1, totalChars)) / 10,
    spatialSceneSizes: sizes,
    venuesVisited: dramatic.map((b) => b.venue ?? 'MANOR_HALL_ROOM'),
  };
}

function parseJinYongChapters(
  filePath: string
): Array<{ chIndex: number; heading: string; paras: string[] }> {
  const txt = readFileSync(filePath, 'utf8');
  const lines = txt.split(/\r?\n/);
  const headRx =
    /^(第[一二三四五六七八九十百零\d]+[章回]|[一二三四五六七八九十百]+[\s\u3000、]+)[^\r\n]{0,28}$/;
  const stopRx = /^(?:（全书完）|\(全书完\)|附录|后记)/;

  const out: Array<{ chIndex: number; heading: string; paras: string[] }> = [];
  let cur: { chIndex: number; heading: string; paras: string[] } | null = null;

  for (const rawLine of lines) {
    const l = rawLine.trim();
    if (!l) continue;
    if (cur && stopRx.test(l)) break;
    if (l.length <= 32 && headRx.test(l)) {
      cur = { chIndex: out.length + 1, heading: l.replace(/\s+/g, ' '), paras: [] };
      out.push(cur);
      continue;
    }
    if (cur && !/^☆|^----/.test(l)) cur.paras.push(l);
  }
  return out;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const w = pos - lo;
  return Math.round((sorted[lo]! * (1 - w) + sorted[hi]! * w) * 10) / 10;
}

if (import.meta.main) {
  const corpusDir =
    '/root/.gemini/antigravity/brain/ee238842-392a-44b9-9ca2-adcc8a5f3479/scratch/jinyong_corpus';
  const root = resolve(import.meta.dir, '..');

  const BOOKS = [
    { title: '射雕英雄传', file: 'shediao.txt', iconic: [1, 2, 16] },
    { title: '神雕侠侣', file: 'shendiao.txt', iconic: [1, 14, 33] },
    { title: '倚天屠龙记', file: 'yitian.txt', iconic: [1, 3, 21] },
    { title: '天龙八部', file: 'tianlong.txt', iconic: [14, 15, 42] },
    { title: '笑傲江湖', file: 'xiaoao.txt', iconic: [1, 4, 14] },
  ];

  const allStats: ChapterSceneReport[] = [];
  const iconicStats: ChapterSceneReport[] = [];

  console.log(
    '=== 【表 1】金庸五部原著（210 回 · 509 万字）单回「物理空间场数」与「时间幕数」总表 ==='
  );
  console.log(
    '书名           | 回数 | 回均字数 | 物理空间场/回(均值 / 中位 / P25-P75) | 时间幕/回 | 单场平均字数 | 最大主场占比% | 过场短桥/回'
  );
  console.log(
    '---------------|------|----------|--------------------------------------|-----------|--------------|---------------|------------'
  );

  for (const b of BOOKS) {
    const fp = join(corpusDir, b.file);
    if (!existsSync(fp)) continue;
    const chs = parseJinYongChapters(fp);
    const bStats: ChapterSceneReport[] = [];

    for (const c of chs) {
      const st = analyzeChapterScenes(b.title, c.chIndex, c.heading, c.paras);
      bStats.push(st);
      allStats.push(st);
      if (b.iconic.includes(c.chIndex)) iconicStats.push(st);
    }

    const spSorted = bStats.map((x) => x.spatialSceneCount).sort((a, z) => a - z);
    const avgChars = Math.round(bStats.reduce((s, x) => s + x.totalChars, 0) / bStats.length);
    const avgSp = (bStats.reduce((s, x) => s + x.spatialSceneCount, 0) / bStats.length).toFixed(2);
    const avgTm = (bStats.reduce((s, x) => s + x.temporalActCount, 0) / bStats.length).toFixed(2);
    const avgBr = (bStats.reduce((s, x) => s + x.transitionCount, 0) / bStats.length).toFixed(1);
    const allSizes = bStats.flatMap((x) => x.spatialSceneSizes);
    const meanSize = Math.round(allSizes.reduce((a, z) => a + z, 0) / allSizes.length);
    const avgShare = (
      bStats.reduce((s, x) => s + x.maxSpatialSharePct, 0) / bStats.length
    ).toFixed(1);

    console.log(
      `《${b.title}》`.padEnd(11) +
        ` |  ${String(bStats.length).padStart(2)}  | ${String(avgChars).padStart(7)}字 |       ${avgSp.padStart(4)}场 / ${String(quantile(spSorted, 0.5)).padStart(3)}场 / ${quantile(spSorted, 0.25)}-${quantile(spSorted, 0.75)}场         |   ${avgTm.padStart(4)}幕  |    ${String(meanSize).padStart(6)}字  |     ${avgShare.padStart(5)}%    |    ${avgBr.padStart(4)}段`
    );
  }

  const spAllSorted = allStats.map((x) => x.spatialSceneCount).sort((a, z) => a - z);
  const szAllSorted = allStats.flatMap((x) => x.spatialSceneSizes).sort((a, z) => a - z);
  const totChars = Math.round(allStats.reduce((s, x) => s + x.totalChars, 0) / allStats.length);
  const totSp = (allStats.reduce((s, x) => s + x.spatialSceneCount, 0) / allStats.length).toFixed(2);
  const totTm = (allStats.reduce((s, x) => s + x.temporalActCount, 0) / allStats.length).toFixed(2);
  const totBr = (allStats.reduce((s, x) => s + x.transitionCount, 0) / allStats.length).toFixed(1);
  const totMeanSz = Math.round(szAllSorted.reduce((a, z) => a + z, 0) / szAllSorted.length);
  const totShare = (
    allStats.reduce((s, x) => s + x.maxSpatialSharePct, 0) / allStats.length
  ).toFixed(1);

  console.log(
    `金庸五书汇总   | 210  | ${String(totChars).padStart(7)}字 |       ${totSp.padStart(4)}场 / ${String(quantile(spAllSorted, 0.5)).padStart(3)}场 / ${quantile(spAllSorted, 0.25)}-${quantile(spAllSorted, 0.75)}场         |   ${totTm.padStart(4)}幕  |    ${String(totMeanSz).padStart(6)}字  |     ${totShare.padStart(5)}%    |    ${totBr.padStart(4)}段`
  );

  // 对比《河岳正气歌》前七回
  const hyStats: ChapterSceneReport[] = [];
  for (let ch = 1; ch <= 7; ch++) {
    const raw = readFileSync(join(root, `drafts/vol1/ch0${ch}.md`), 'utf8');
    const lines = raw.split(/\r?\n/);
    const heading = lines.find((l) => l.startsWith('# '))?.replace(/^#\s+/, '') ?? `第0${ch}回`;
    const paras = lines
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !/^(?:-\s*){3,}|(?:\*\s*){3,}$/.test(l));
    hyStats.push(analyzeChapterScenes('河岳正气歌', ch, heading, paras));
  }
  const hySpSorted = hyStats.map((x) => x.spatialSceneCount).sort((a, z) => a - z);
  const hySizes = hyStats.flatMap((x) => x.spatialSceneSizes);
  const hyChars = Math.round(hyStats.reduce((s, x) => s + x.totalChars, 0) / hyStats.length);
  const hySp = (hyStats.reduce((s, x) => s + x.spatialSceneCount, 0) / hyStats.length).toFixed(2);
  const hyTm = (hyStats.reduce((s, x) => s + x.temporalActCount, 0) / hyStats.length).toFixed(2);
  const hyBr = (hyStats.reduce((s, x) => s + x.transitionCount, 0) / hyStats.length).toFixed(1);
  const hyMeanSz = Math.round(hySizes.reduce((a, z) => a + z, 0) / hySizes.length);
  const hyShare = (
    hyStats.reduce((s, x) => s + x.maxSpatialSharePct, 0) / hyStats.length
  ).toFixed(1);
  console.log(
    `《河岳》前七回 |   7  | ${String(hyChars).padStart(7)}字 |       ${hySp.padStart(4)}场 / ${String(quantile(hySpSorted, 0.5)).padStart(3)}场 / ${quantile(hySpSorted, 0.25)}-${quantile(hySpSorted, 0.75)}场         |   ${hyTm.padStart(4)}幕  |    ${String(hyMeanSz).padStart(6)}字  |     ${hyShare.padStart(5)}%    |    ${hyBr.padStart(4)}段`
  );

  // 打印二：金庸 210 回「单回物理空间场数」直方图
  const hist = new Map<number, number>();
  for (const st of allStats) {
    const k = Math.min(10, st.spatialSceneCount);
    hist.set(k, (hist.get(k) ?? 0) + 1);
  }
  console.log('\n=== 【表 2】金庸 210 回「单回物理空间场数」分布直方图 & 单场字数分位数 ===');
  for (let k = 1; k <= 10; k++) {
    const cnt = hist.get(k) ?? 0;
    const pct = ((cnt * 100) / allStats.length).toFixed(1);
    const lbl = k === 10 ? '10+场' : ` ${k} 场`;
    console.log(`  ${lbl}: ${String(cnt).padStart(3)} 回 (${pct.padStart(4)}%) ${'█'.repeat(Math.round(cnt / 2))}`);
  }
  console.log(
    `  金庸单场字数分位数: P10=${quantile(szAllSorted, 0.1)}字 | P25=${quantile(szAllSorted, 0.25)}字 | 中位数P50=${quantile(szAllSorted, 0.5)}字 | P75=${quantile(szAllSorted, 0.75)}字 | P90=${quantile(szAllSorted, 0.9)}字`
  );
  // 归一化指标：每万字空间换场数 (Scenes per 10k chars)
  const jyScenesPer10k = (
    (allStats.reduce((s, x) => s + x.spatialSceneCount, 0) * 10000) /
    allStats.reduce((s, x) => s + x.totalChars, 0)
  ).toFixed(2);
  const hyScenesPer10k = (
    (hyStats.reduce((s, x) => s + x.spatialSceneCount, 0) * 10000) /
    hyStats.reduce((s, x) => s + x.totalChars, 0)
  ).toFixed(2);
  console.log(
    `  每万字物理空间场密度: 金庸五书均值 = ${jyScenesPer10k} 场/万字  vs  《河岳正气歌》前七回 = ${hyScenesPer10k} 场/万字`
  );

  // 打印三：逐回明细验证
  console.log('\n=== 【表 3】《河岳》前七回 vs 金庸 15 个标志性回目 物理空间场切分明细 ===');
  for (const st of hyStats) {
    console.log(
      `  [河岳0${st.chIndex}] ${st.totalChars}字 | ${st.spatialSceneCount}物理场 / ${st.temporalActCount}时间幕 | 场均=${st.meanSpatialSceneChars}字 (最大场占${st.maxSpatialSharePct}%) | 轨迹=[${st.spatialSceneSizes.map((s, i) => `${st.venuesVisited[i]}(${s})`).join(' -> ')}]`
    );
  }
  console.log('');
  for (const st of iconicStats) {
    console.log(
      `  [《${st.book.slice(0, 2)}》${String(st.chIndex).padStart(2, '0')}] ${st.heading.slice(0, 12).padEnd(13)} | ${st.totalChars}字 | ${st.spatialSceneCount}物理场 / ${st.temporalActCount}时间幕 | 场均=${st.meanSpatialSceneChars}字 (最大场占${st.maxSpatialSharePct}%) | 各场=[${st.spatialSceneSizes.join(', ')}]`
    );
  }
}
