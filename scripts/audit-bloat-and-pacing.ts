#!/usr/bin/env bun
/**
 * 《河岳正气歌》全书「三层九类注水」双模审计脚本（离线确定性雷达 + 60 回并发 LLM 深度扫描）
 *
 * 严格按用户审定之「三层九类注水」定义执行（并内置金庸式慢呼吸五类白名单防误杀）：
 *
 *   一、描写与修辞层面的注水
 *     1. 套路化环境与外貌描写（堆砌无特色套话景物、CAD 建筑参数、流水账五官穿搭）
 *     2. 慢动作拆解简单动作（喝水/开门/包扎/行礼/解衣/捆包袱等简单动作强拆连串细节）
 *     3. 废话式心理独白（行动前长篇内心纠结、反复权衡显而易见的利弊、动作后多余总结）
 *
 *   二、叙事结构与节奏层面的注水
 *     4. 多视角重复同一事件（换视角原样重演已知事件而零新增信息量）
 *     5. 无限套娃式冲突（同类低级敌手/同构小冲突循环排队送人头、主线原地踏步）
 *     6. 强行开新地图/换体系（无因果硬插游离副本/新势力/重置已有进展）
 *     7. 无意义的赶路与日常（身负急事却塞入无关偶发过场、闲聊杂务、包扎熬汤马具流水账）
 *
 *   三、信息与设定层面的注水
 *     8. 复读机式前情提要（章首或对话大段重播前节/前几回读者已看过的剧情与时间线）
 *     9. 掉书袋与百科搬运（生硬搬运史料/官制/诗词/物理力学工程讲义/危急关头背设定集）
 *
 * 用法：
 *   bun scripts/audit-bloat-and-pacing.ts --self-test
 *   bun scripts/audit-bloat-and-pacing.ts [files...]                # 离线确定性雷达（零 API）
 *   CONCURRENCY=30 bun scripts/audit-bloat-and-pacing.ts --llm [--fresh] [--chapters vol1/ch01,...]
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';

// ==========================
// Types
// ==========================

export type BloatTier = '一、描写与修辞层面' | '二、叙事结构与节奏层面' | '三、信息与设定层面';

export type BloatCategory =
  | '套路化环境与外貌描写'
  | '慢动作拆解简单动作'
  | '废话式心理独白'
  | '多视角重复同一事件'
  | '无限套娃式冲突'
  | '强行开新地图/换体系'
  | '无意义的赶路与日常'
  | '复读机式前情提要'
  | '掉书袋与百科搬运';

export const CATEGORY_TIER: Record<BloatCategory, BloatTier> = {
  套路化环境与外貌描写: '一、描写与修辞层面',
  慢动作拆解简单动作: '一、描写与修辞层面',
  废话式心理独白: '一、描写与修辞层面',
  多视角重复同一事件: '二、叙事结构与节奏层面',
  无限套娃式冲突: '二、叙事结构与节奏层面',
  '强行开新地图/换体系': '二、叙事结构与节奏层面',
  无意义的赶路与日常: '二、叙事结构与节奏层面',
  复读机式前情提要: '三、信息与设定层面',
  掉书袋与百科搬运: '三、信息与设定层面',
};

export interface OfflineBloatHit {
  file: string;
  line: number;
  category: BloatCategory;
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
}

export interface RawBloatIssue {
  section: string;
  line: number;
  end_line?: number;
  category: BloatCategory;
  severity: 'HIGH' | 'MED';
  est_cut_chars: number;
  quote: string;
  reason: string;
  trim_hint: string;
}

export interface VerifiedBloatIssue extends RawBloatIssue {
  chapter: string;
  file: string;
}

export interface ChapterBloatCacheEntry {
  chapter: string;
  title: string;
  bloat_score_0_100: number;
  est_total_cut_chars: number;
  summary: string;
  issues: VerifiedBloatIssue[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

// ==========================
// Mode 1: Deterministic Offline Bloat Radar + Self-Test
// ==========================

const RECAP_RE =
  /(一五一十(?:地|将|把)?(?:说|讲|道|叙|禀)|原原本本(?:地|将|把)?(?:说|讲|道|叙)|从头到尾(?:说|讲|复述)|将方才.{0,12}(?:经过|变故|情由).{0,6}(?:说了一遍|细说|道出)|和盘托出|又把.{0,10}(?:重说|复述|讲了一遍))/;

// 慢动作拆解简单动作（单句/邻句过度拆解端杯喝茶/推门/解衣缠布）
const SLOWMO_DRINK_RE =
  /(?:端起|举起|提起).{0,10}(?:茶碗|酒碗|酒盏|水囊).{0,25}(?:凑到|送到|递到)(?:唇边|嘴边).{0,25}(?:抿了一口|咽下|吞下|喉结)/;
const SLOWMO_DOOR_RE =
  /(?:伸手|抬手).{0,8}(?:搭上|按住|握住).{0,8}(?:门环|门栓|木门).{0,20}(?:轻轻|缓缓|慢慢).{0,8}(?:一拉|一推|抽开).{0,20}(?:迈步|跨过门槛)/;

// 废话式心理独白（连续内心纠结/权衡）
const MONOLOGUE_CUE_RE = /(暗想|心想|心下盘算|心中权衡|暗自思量|暗忖|心念电转|寻思道|转念一想|倘若.*岂不是.*可若.*又怕)/;

// 掉书袋/百科搬运与力学科普
const ENCYCLOPEDIA_CUE_RE =
  /(?:原是前朝|按大元制度|须知这.{0,8}乃是由|借着.{0,8}杠杆|受冷变脆|风向.{0,8}配重|据旧志记载|自古兵法有云)/;
const MOVE_COUNT_RE = /第[一二三四五六七八九十百零两\d]{1,4}合/g;

// 无意义的赶路与日常（连续后勤包扎/汤药/干粮/马具堆叠且无对白推进）
const CHORE_TOKENS = [
  /撕(?:下|开|了).{0,8}布条/,
  /(?:缠牢|裹紧|扎紧|打了个.{0,3}结)/,
  /(?:温盐水|生姜汤|老山姜|熬药|热粥|干粮|麦饼|锅盔|水囊)/,
  /(?:擦净|擦拭|洗净|敷上|换药|金疮药)/,
  /(?:捆上鞍|绑紧马|包袱|褡裢|紧了紧腰带)/,
];

// 套路化环境与外貌/CAD 测绘堆叠
const CAD_MEAS_RE =
  /([一二三四五六七八九十百两半\d]+(?:丈|尺|寸|步|级石阶|根.{0,4}柱|扇.{0,4}门)|两指粗|碗口粗|儿臂粗|合抱粗|厚.{0,3}尺|宽仅.{0,4}[丈尺]|高约.{0,4}[丈尺])/g;
const APPEARANCE_LIST_RE =
  /(?:头戴|身披|身穿|腰系|足蹬|眉如|眼若|面如|鼻梁|薄唇)/g;

export function scanSectionBloatOffline(file: string, content: string): OfflineBloatHit[] {
  const lines = content.split('\n');
  const hits: OfflineBloatHit[] = [];

  const nonEmpty: { line: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#') || t === '* * *') continue;
    nonEmpty.push({ line: i + 1, text: t });
  }

  // 1. 复读机式前情提要
  for (const row of nonEmpty) {
    const m = row.text.match(RECAP_RE);
    if (m) {
      hits.push({
        file,
        line: row.line,
        category: '复读机式前情提要',
        severity: 'HIGH',
        quote: m[0],
        reason: `出现显性前情复述套话「${m[0]}」，疑似重播读者已知剧情。`,
      });
    }
  }

  // 2. 慢动作拆解简单动作
  for (const row of nonEmpty) {
    const m = row.text.match(SLOWMO_DRINK_RE) || row.text.match(SLOWMO_DOOR_RE);
    if (m) {
      hits.push({
        file,
        line: row.line,
        category: '慢动作拆解简单动作',
        severity: 'MED',
        quote: m[0].slice(0, 36),
        reason: `将喝水/开门等简单动作连环拆解为多步微观过程，疑失张力。`,
      });
    }
  }

  // 3. 废话式心理独白（连续 2 段均含长心理权衡且无对话与实打动作）
  for (let i = 0; i < nonEmpty.length - 1; i++) {
    const a = nonEmpty[i];
    const b = nonEmpty[i + 1];
    const noDlg = !/[「」]/.test(a.text) && !/[「」]/.test(b.text);
    if (noDlg && MONOLOGUE_CUE_RE.test(a.text) && MONOLOGUE_CUE_RE.test(b.text) && a.text.length + b.text.length >= 110) {
      hits.push({
        file,
        line: a.line,
        category: '废话式心理独白',
        severity: 'MED',
        quote: a.text.slice(0, 34),
        reason: `连续两段（共 ${a.text.length + b.text.length} 字）纯心理推演/权衡且零对话与动作推进，疑似废话式心理独白。`,
      });
      i++;
    }
  }

  // 4. 掉书袋与百科搬运 / 机械报合数
  const moveLines: { line: number; token: string }[] = [];
  for (const row of nonEmpty) {
    const em = row.text.match(ENCYCLOPEDIA_CUE_RE);
    if (em) {
      hits.push({
        file,
        line: row.line,
        category: '掉书袋与百科搬运',
        severity: 'HIGH',
        quote: em[0],
        reason: `出现显性百科/制度/力学科普腔「${em[0]}」。`,
      });
    }
    for (const m of row.text.matchAll(MOVE_COUNT_RE)) {
      moveLines.push({ line: row.line, token: m[0] });
    }
  }
  if (moveLines.length >= 3) {
    hits.push({
      file,
      line: moveLines[0].line,
      category: '掉书袋与百科搬运',
      severity: moveLines.length >= 4 ? 'HIGH' : 'MED',
      quote: moveLines.map((x) => x.token).slice(0, 5).join(' / '),
      reason: `单节连报 ${moveLines.length} 次「第X合」，疑似体育解说式流水报招。`,
    });
  }

  // 5. 无意义的赶路与日常（连续后勤家务堆叠）
  for (let i = 0; i < nonEmpty.length; i++) {
    const win = nonEmpty.slice(i, i + 6);
    const joined = win.map((w) => w.text).join('\n');
    const matchedKinds = CHORE_TOKENS.filter((re) => re.test(joined)).length;
    const dlgQuotes = (joined.match(/「[^」]+」/g) || []).length;
    if (matchedKinds >= 4 && dlgQuotes <= 1) {
      hits.push({
        file,
        line: win[0].line,
        category: '无意义的赶路与日常',
        severity: 'MED',
        quote: win[0].text.slice(0, 32),
        reason: `连续 ${win.length} 段集中堆叠 ${matchedKinds} 类包扎/汤药/干粮/捆扎日常动作且无对白推进。`,
      });
      i += 5;
    }
  }

  // 6. 套路化环境与外貌描写（CAD 尺寸堆叠或单段五官穿搭清单 >=5 项）
  for (let i = 0; i < nonEmpty.length; i++) {
    const row = nonEmpty[i];
    const appHits = [...row.text.matchAll(APPEARANCE_LIST_RE)].map((m) => m[0]);
    if (appHits.length >= 5) {
      hits.push({
        file,
        line: row.line,
        category: '套路化环境与外貌描写',
        severity: 'MED',
        quote: row.text.slice(0, 36),
        reason: `单段堆叠 ${appHits.length} 项头戴/身穿/腰系/足蹬式流水外貌穿搭清单。`,
      });
    }
    const win = nonEmpty.slice(i, i + 3);
    const joined = win.map((w) => w.text).join(' ');
    const meas = [...joined.matchAll(CAD_MEAS_RE)].map((m) => m[0]);
    if (meas.length >= 6) {
      hits.push({
        file,
        line: win[0].line,
        category: '套路化环境与外貌描写',
        severity: meas.length >= 8 ? 'HIGH' : 'MED',
        quote: meas.slice(0, 6).join('、'),
        reason: `连续 3 段密集堆叠 ${meas.length} 处尺寸/建筑量词，疑似 CAD 测绘式置景。`,
      });
      i += 2;
    }
  }

  return hits;
}

function runSelfTest(): void {
  const cases: {
    name: string;
    text: string;
    expectCategory?: BloatCategory;
    expectZero?: boolean;
  }[] = [
    {
      name: '1. [复读机式前情提要] 一五一十说了一遍',
      text: `他坐下喝了口茶，把方才茶棚里打斗的前后经过一五一十地讲了一遍。`,
      expectCategory: '复读机式前情提要',
    },
    {
      name: '2. [慢动作拆解简单动作] 端杯凑唇咽下连环慢放',
      text: `他缓缓端起桌上的粗瓷茶碗，稳稳送到唇边，轻轻抿了一口，喉结微动方才咽下。`,
      expectCategory: '慢动作拆解简单动作',
    },
    {
      name: '3. [废话式心理独白] 连续两段长内心纠结零对白',
      text: `他站在门口暗想：倘若此时闯进去，岂不是打草惊蛇，惊动后院护卫，连累身后同门一并遭殃？可若就此退去，这一趟岂不是白跑，明日再想进院便难如登天，思来想去左右为难。\n转念一想，又心下盘算：不如先等半炷香瞧瞧动静，若是里头熄了灯便动手，若是不熄灯再另做打算，如此进退两便，倒也稳妥。`,
      expectCategory: '废话式心理独白',
    },
    {
      name: '4. [无意义的赶路与日常] 无对白包扎熬汤塞干粮绑马具链',
      text: `他端来温盐水替对方洗净伤口，敷上金疮药。\n又撕下白布条仔细缠牢，打了个平结。\n转身去灶上盛了碗生姜汤喂下，再把干粮塞进包袱。\n最后牵出马匹捆上鞍桥，紧了紧腰带。`,
      expectCategory: '无意义的赶路与日常',
    },
    {
      name: '5. [套路化环境与外貌描写] 流水账五官穿搭清单',
      text: `来人头戴青布巾，身穿藏青绸袍，外罩鼠皮坎肩，腰系玉带，足蹬皂靴，生得眉如卧蚕、眼若朗星、鼻梁高挺。`,
      expectCategory: '套路化环境与外貌描写',
    },
    {
      name: '6. [掉书袋与百科搬运] 生硬制度科普与连报四次合数',
      text: `按大元制度，宣政院统领全国释教与吐蕃军民之政。\n拆到第五合，刀光一闪。\n转眼第十一合。\n及至第十八合。\n到第二十四合方分胜负。`,
      expectCategory: '掉书袋与百科搬运',
    },
    {
      name: '7. [白名单保护] 金庸式雪夜空镜与利落交手不误报',
      text: `大雪纷纷落入黑水，西山梅影在风里轻轻摇曳。\n青衫人斜步一错，细剑化作寒星直刺左肘。\n「好快的剑！」对面番僧沉喝一声，右爪已迎面压落。`,
      expectZero: true,
    },
    {
      name: '8. [白名单保护] 藏机锋对白的疗伤戏不误报',
      text: `他端来温盐水洗净伤口，顺手撕下布条缠牢。\n「这伤是云台剑路罢？」对方冷冷发问。\n「认错了人，老夫只管治伤，不管来路。」他把干粮往案上一推，「吃不吃随你。」`,
      expectZero: true,
    },
  ];

  let passed = 0;
  for (const tc of cases) {
    const hits = scanSectionBloatOffline('synthetic.md', tc.text);
    const ok = tc.expectZero
      ? hits.length === 0
      : hits.some((h) => h.category === tc.expectCategory);
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${tc.name} -> hits=${hits.map((x) => x.category).join(',') || 'NONE'}`);
    if (ok) passed++;
  }
  console.log(`\nBLOAT AUDIT SELF-TEST SUMMARY: ${passed}/${cases.length} passed`);
  if (passed !== cases.length) process.exit(1);
}

// ==========================
// Mode 2: 60-Chapter Concurrent LLM Bloat Auditor
// ==========================

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '30', 10));

const CACHE_PATH = 'reports/bloat-audit-cache.jsonl';
const OUT_JSON = 'reports/bloat-audit.json';
const OUT_MD = 'reports/bloat-audit.md';

const BLOAT_SYSTEM_PROMPT = `你是传统金庸式武侠长篇《河岳正气歌》的「冷眼去水总编」。
你会一次读到**一整回的全部五节正文**（行首标注 [s01:L行号] … [s05:L行号]）。

### 总判准（四问法）
去水不是追求字数越少越好，而是揪出一切**「零信息增量、零关系推进、零张力变化、零韵味沉淀」**的废肉。
若一段文字删压后：①剧情因果与空间硬锁不断、②人物关系与潜台词不薄、③现场紧张感不降、④古典韵味留白不伤，便是真注水。

### 严格按以下「三层九类注水」标尺逐回审校（宁缺毋滥，没有真水返回空数组！）

#### 一、描写与修辞层面的注水
1. **套路化环境与外貌描写**：每当出现新场景或新角色，堆砌毫无特色的套话景物、CAD 测绘式建筑尺寸/级数/陈设清单，或流水账式五官穿搭描写，对氛围营造与人物刻画毫无帮助。
2. **慢动作拆解简单动作**：把喝水、开门、行礼、解衣、包扎、捆包袱、擦刃等一两秒或一句带过的简单动作，强行拆解成抬手、握杯、凑唇、吞咽、打结等一连串毫无张力的琐碎细节。
3. **废话式心理独白**：角色在行动前长篇大论内心纠结，把读者一眼看穿的利弊反复权衡、自问自答；或动作/台词已演透后，旁白再跳出来写直白总结与「补丁科普句」。

#### 二、叙事结构与节奏层面的注水
4. **多视角重复同一事件**：先用 A 视角完整演完一件事，紧接着切换到 B 视角（或下节/下段）把刚才发生的事原封不动再演一遍，却未提供任何新信息量（含同场动作重影）。
5. **无限套娃式冲突**：同类低级敌手/同构小冲突循环排队送人头（如打完一波又来一波同款杂兵、同构茶棚试探/尾随/混城门桥段反复演），看似热闹实则主线原地踏步。
6. **强行开新地图/换体系**：无因果铺垫硬插游离主线的独立副本、新势力或重置已有推进，把演过的套路重走一遍。
7. **无意义的赶路与日常**：主角身负急事，却一路塞入毫不相干的偶发过场、闲聊物价杂事、买办雇车或无冲突的包扎熬汤烤馍马具整备流水账。

#### 三、信息与设定层面的注水
8. **复读机式前情提要**：章首旁白或角色对话大段总结上一回、前几节乃至几十回前读者刚刚看过的剧情（含反派临战背诵全书时间线、重逢同伴轮流汇报已知旧案）。
9. **掉书袋与百科搬运**：生硬塞入大段历史资料、官制制度、科学/力学工程原理（如金属脆裂、杠杆配重、风向几何讲义）、体育解说式连报第 N 合，或危急关头大段背诵设定集。

### 有效细节的四大核心功能（铁律保护，凡命中任一条绝不可误判为注水！误伤视为严重失职）
1. **立人设（折射人物性格与心理）**：不直写“紧张/节俭/克制”，而是以具体小动作或反差穿搭折射性格（如“白裙洗得发灰、袖口打细密补丁，鞋尖却擦得一尘不染”；“谈判桌表面镇定，桌下手指撕碎纸巾”）。
2. **推剧情（推动剧情与埋下伏笔 · 契诃夫之枪）**：看似不经意的日常物品/动作在后文成为破局关键（如红梅、安生泥草鞋、黄蜂蜡参桂固气丸、焦怀远酒壶、阿宁青竹哨、缺角军牌、奴牌短匕、借火折/系马绳伏笔）。
3. **造环境（构建真实感与沉浸氛围）**：用有感官冲击力的局部具体物象替代笼统形容词（如“油腻桌面粘着半只死苍蝇，墙角蛛网在穿堂风里像破布晃荡”；江南暮雪、太湖烟波、1303 平阳震毁、黄河蒲口溃堤、江南海溢荒年民生白描）。
4. **控节奏（制造冲突与拉高张力）**：在危机生死关头放慢节奏、以高密度细节放大压迫感或武打实感（如“拳擦耳畔削断几根发丝，在身后青石板砸出浅坑”；书眼大章的关键变招、高张力潜台词对白博弈与奇人怪癖喜剧）。

### 「注水」vs「有效细节」直观判准标尺
- **外貌描写**：
  - 注水（必抓）：套话五官穿搭堆砌（“水灵灵大眼睛、高挺鼻梁、美得不可方物”）或无意义的头戴/身穿/腰系/足蹬流水清单；
  - 有效（必保）：带反差与人物经历的局部特征（洗发灰的衣襟、磨损剑柄、旧伤疤、鞋尖一尘不染）。
- **打斗过程**：
  - 注水（必抓）：空洞威势形容＋旁观人群震惊议论水、机械连报「第X合」、停下来科普力学杠杆；
  - 有效（必保）：拳锋削断发丝、青石砸出浅坑等具体物理受力与关键变招。
- **日常吃饭 / 包扎 / 赶路**：
  - 注水（必抓）：拿起筷子→夹肉→放嘴里→嚼了嚼→咽下→觉得不错→又夹一块（无张力慢放流水账）；
  - 有效（必保）：盯着肉吞口水却只夹边上一块肥肉迅速扒拉半碗白饭（瞬间立住窘迫/隐忍性格或暗藏试探）。

### 分级与估算标准
- \`HIGH\`：明显拖垮阅读快感的真水（单处可安全精简 ≥150 字，或极刺眼的复读机前情/慢放流水账/废话独白/百科搬运/多视角重演）；
- \`MED\`：局部偏啰嗦、压紧后节奏明显更脆的中小水段（单处可安全精简 50–180 字）。
- \`est_cut_chars\`：保守估算在不伤任何剧情硬事实、空间硬锁与情感余韵前提下可安全精简的净字数（整数）。
- \`bloat_score_0_100\`：本回注水度（0–20 极紧致，21–40 偏紧偶有局部微水，41–65 有明显可压水段，66–100 严重注水）。

【严格输出合法 JSON（不要 Markdown 代码块外多余文字）】：
{
  "bloat_score_0_100": 25,
  "summary": "一句话总评本回紧凑度与主要注水类型（40字以内）",
  "issues": [
    {
      "section": "s01",
      "line": 15,
      "end_line": 25,
      "category": "套路化环境与外貌描写" | "慢动作拆解简单动作" | "废话式心理独白" | "多视角重复同一事件" | "无限套娃式冲突" | "强行开新地图/换体系" | "无意义的赶路与日常" | "复读机式前情提要" | "掉书袋与百科搬运",
      "severity": "HIGH" | "MED",
      "est_cut_chars": 160,
      "quote": "原文该起始行中逐字照抄的片段（12~45字，必须在原文精确存在）",
      "reason": "讲清触犯九类中哪一条、为何删压绝不伤白名单（55字以内）",
      "trim_hint": "一句话给出保留硬信息与韵味、最利落的瘦身改法"
    }
  ]
}`;

function loadChapter(vol: string, ch: string) {
  const chFile = `drafts/${vol}/${ch}.md`;
  const title = existsSync(chFile)
    ? (readFileSync(chFile, 'utf8').split('\n')[0] || '').replace(/^#\s*/, '').trim()
    : `${vol}/${ch}`;
  const secFiles = readdirSync(`drafts/${vol}`)
    .filter((f) => new RegExp(`^${ch}-s\\d+\\.md$`).test(f))
    .sort();
  const sections = new Map<string, { file: string; lines: string[] }>();
  const chunks: string[] = [];

  for (const f of secFiles) {
    const m = f.match(/-(s\d+)\.md$/);
    if (!m) continue;
    const sec = m[1];
    const file = `drafts/${vol}/${f}`;
    const lines = readFileSync(file, 'utf8').split('\n');
    sections.set(sec, { file, lines });
    const numbered: string[] = [`=== ${sec} (${file}) ===`];
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t || t.startsWith('#') || t === '* * *') continue;
      numbered.push(`[${sec}:L${i + 1}] ${t}`);
    }
    chunks.push(numbered.join('\n'));
  }
  return { title, text: chunks.join('\n\n'), sections };
}

function normalizeCategory(raw: string): BloatCategory {
  if (raw in CATEGORY_TIER) return raw as BloatCategory;
  if (/外貌|环境|测绘|置景/.test(raw)) return '套路化环境与外貌描写';
  if (/慢动作|简单动作|拆解/.test(raw)) return '慢动作拆解简单动作';
  if (/独白|心理|议论/.test(raw)) return '废话式心理独白';
  if (/多视角|重复同一/.test(raw)) return '多视角重复同一事件';
  if (/套娃|冲突/.test(raw)) return '无限套娃式冲突';
  if (/新地图|体系/.test(raw)) return '强行开新地图/换体系';
  if (/赶路|日常|后勤|家务/.test(raw)) return '无意义的赶路与日常';
  if (/复读|前情|提要/.test(raw)) return '复读机式前情提要';
  return '掉书袋与百科搬运';
}

function verifyIssues(
  chapter: string,
  sections: Map<string, { file: string; lines: string[] }>,
  rawIssues: RawBloatIssue[]
): VerifiedBloatIssue[] {
  const out: VerifiedBloatIssue[] = [];
  const seen = new Set<string>();

  for (const it of rawIssues || []) {
    if (!it || typeof it.quote !== 'string' || !it.quote.trim()) continue;
    const q = it.quote.trim();
    const secKey = String(it.section || '').trim();
    let matchedFile = '';
    let matchedSec = secKey;
    let matchedLine = -1;

    const target = sections.get(secKey);
    if (target) {
      const hint = Number(it.line) || 1;
      for (const ln of [hint, hint - 1, hint + 1, hint - 2, hint + 2, hint - 3, hint + 3]) {
        if (ln >= 1 && ln <= target.lines.length && target.lines[ln - 1].includes(q)) {
          matchedFile = target.file;
          matchedLine = ln;
          break;
        }
      }
      if (matchedLine === -1) {
        for (let i = 0; i < target.lines.length; i++) {
          if (target.lines[i].includes(q)) {
            matchedFile = target.file;
            matchedLine = i + 1;
            break;
          }
        }
      }
    }
    if (matchedLine === -1) {
      for (const [sk, obj] of sections.entries()) {
        for (let i = 0; i < obj.lines.length; i++) {
          if (obj.lines[i].includes(q)) {
            matchedSec = sk;
            matchedFile = obj.file;
            matchedLine = i + 1;
            break;
          }
        }
        if (matchedLine !== -1) break;
      }
    }
    if (matchedLine === -1) continue;
    const key = `${matchedFile}:${matchedLine}:${q}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      chapter,
      file: matchedFile,
      section: matchedSec,
      line: matchedLine,
      end_line: it.end_line,
      category: normalizeCategory(String(it.category || '')),
      severity: it.severity === 'HIGH' ? 'HIGH' : 'MED',
      est_cut_chars: Math.max(0, Math.round(Number(it.est_cut_chars) || 0)),
      quote: q,
      reason: String(it.reason || '').trim(),
      trim_hint: String(it.trim_hint || '').trim(),
    });
  }
  return out;
}

async function auditChapterBloatLLM(vol: string, ch: string): Promise<ChapterBloatCacheEntry> {
  const chapter = `${vol}/${ch}`;
  const { title, text, sections } = loadChapter(vol, ch);

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const effort = attempt === 1 ? REASONING_EFFORT : attempt === 2 ? 'low' : 'none';
    const useModel = attempt >= 3 ? 'deepseek-chat' : MODEL;
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(attempt === 1 ? 210_000 : 120_000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          model: useModel,
          ...(effort !== 'none' ? { reasoning_effort: effort } : {}),
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: BLOAT_SYSTEM_PROMPT },
            {
              role: 'user',
              content: `请通读整回（${chapter} · ${title}，共 ${sections.size} 节），严格按「三层九类注水」标尺并严守金庸味白名单，揪出真水段落并估算可安全精简字数：\n\n${text}`,
            },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{"bloat_score_0_100":0,"summary":"","issues":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { bloat_score_0_100: 0, summary: '', issues: [] };
      }
      const verified = verifyIssues(chapter, sections, parsed.issues || []);
      const estTotal = verified.reduce((s, x) => s + x.est_cut_chars, 0);
      return {
        chapter,
        title,
        bloat_score_0_100: Math.max(0, Math.min(100, Math.round(Number(parsed.bloat_score_0_100) || 0))),
        est_total_cut_chars: estTotal,
        summary: String(parsed.summary || '').trim(),
        issues: verified,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        cache_hit_tokens: data?.usage?.prompt_cache_hit_tokens || 0,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed auditing bloat for ${chapter}: ${String(lastErr)}`);
}

function writeBloatReports(entries: ChapterBloatCacheEntry[]): void {
  mkdirSync('reports', { recursive: true });
  const sorted = [...entries].sort((a, b) => a.chapter.localeCompare(b.chapter));
  const allIssues = sorted.flatMap((e) => e.issues);
  const highCount = allIssues.filter((i) => i.severity === 'HIGH').length;
  const medCount = allIssues.filter((i) => i.severity === 'MED').length;
  const totalCut = allIssues.reduce((s, i) => s + i.est_cut_chars, 0);
  const avgScore = sorted.length
    ? +(sorted.reduce((s, e) => s + e.bloat_score_0_100, 0) / sorted.length).toFixed(1)
    : 0;

  const byType: Record<string, { tier: BloatTier; HIGH: number; MED: number; cut: number }> = {};
  for (const [cat, tier] of Object.entries(CATEGORY_TIER)) {
    byType[cat] = { tier, HIGH: 0, MED: 0, cut: 0 };
  }
  for (const it of allIssues) {
    byType[it.category][it.severity]++;
    byType[it.category].cut += it.est_cut_chars;
  }

  const byVol: Record<string, { HIGH: number; MED: number; cut: number; avgScore: number }> = {};
  for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    const ve = sorted.filter((e) => e.chapter.startsWith(`${vol}/`));
    const vi = ve.flatMap((e) => e.issues);
    byVol[vol] = {
      HIGH: vi.filter((i) => i.severity === 'HIGH').length,
      MED: vi.filter((i) => i.severity === 'MED').length,
      cut: vi.reduce((s, i) => s + i.est_cut_chars, 0),
      avgScore: ve.length ? +(ve.reduce((s, e) => s + e.bloat_score_0_100, 0) / ve.length).toFixed(1) : 0,
    };
  }

  writeFileSync(
    OUT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        chapters_audited: sorted.length,
        avg_bloat_score: avgScore,
        total_issues: allIssues.length,
        high_issues: highCount,
        med_issues: medCount,
        est_total_cut_chars: totalCut,
        by_type: byType,
        by_volume: byVol,
        chapters: sorted,
      },
      null,
      2
    )
  );

  const md: string[] = [
    '# 《河岳正气歌》全书 60 回「三层九类注水」专项审计报告',
    '',
    `> 审校回次：**${sorted.length} 回**｜全书平均注水度：**${avgScore}/100**｜检出真水段：**${allIssues.length} 处**（\`HIGH=${highCount}\` / \`MED=${medCount}\`）｜预估可安全精简：**约 ${totalCut.toLocaleString()} 字**`,
    '',
    '## 一、分册注水总览',
    '',
    '| 分册 | 平均注水度 | HIGH | MED | 预估安全精简字数 |',
    '|---|---:|---:|---:|---:|',
  ];
  for (const [vol, st] of Object.entries(byVol)) {
    md.push(`| **${vol.toUpperCase()}** | ${st.avgScore} | ${st.HIGH} | ${st.MED} | ~${st.cut.toLocaleString()} 字 |`);
  }

  md.push('', '## 二、三层九类注水分布', '', '| 层级 | 注水类型 | HIGH | MED | 预估可精简字数 |', '|---|---|---:|---:|---:|');
  for (const [cat, st] of Object.entries(byType)) {
    md.push(`| ${st.tier} | ${cat} | ${st.HIGH} | ${st.MED} | ~${st.cut.toLocaleString()} 字 |`);
  }

  const topChapters = [...sorted].sort((a, b) => b.est_total_cut_chars - a.est_total_cut_chars).slice(0, 12);
  md.push('', '## 三、注水最重 Top 12 回次排行', '', '| 回次 | 回目 | 注水度 | HIGH / MED | 预估可精简 | 诊断总评 |', '|---|---|---:|---:|---:|---|');
  for (const c of topChapters) {
    const h = c.issues.filter((i) => i.severity === 'HIGH').length;
    const m = c.issues.filter((i) => i.severity === 'MED').length;
    md.push(`| \`${c.chapter}\` | ${c.title} | ${c.bloat_score_0_100} | ${h} / ${m} | ~${c.est_total_cut_chars} 字 | ${c.summary} |`);
  }

  md.push('', '## 四、逐回真水核验清单', '');
  for (const c of sorted) {
    if (c.issues.length === 0) continue;
    const h = c.issues.filter((i) => i.severity === 'HIGH').length;
    const m = c.issues.filter((i) => i.severity === 'MED').length;
    md.push(`### ${c.chapter} · ${c.title}（注水度=${c.bloat_score_0_100} | HIGH=${h}, MED=${m} | 预估可省 ~${c.est_total_cut_chars} 字）`);
    if (c.summary) md.push(`> ${c.summary}`);
    md.push('');
    const ordered = [...c.issues].sort((a, b) =>
      a.severity === b.severity ? b.est_cut_chars - a.est_cut_chars : a.severity === 'HIGH' ? -1 : 1
    );
    for (const it of ordered) {
      const span = it.end_line && it.end_line > it.line ? `L${it.line}–L${it.end_line}` : `L${it.line}`;
      md.push(
        `- **[${it.severity}][${it.category}][~${it.est_cut_chars}字]** \`${it.file}:${span}\``,
        `  - 原文：「${it.quote}」`,
        `  - 诊断：${it.reason}`,
        `  - 瘦身改法：${it.trim_hint}`
      );
    }
    md.push('');
  }

  writeFileSync(OUT_MD, md.join('\n'));
  console.log(
    `\nBLOAT_AUDIT_DONE chapters=${sorted.length} avg_score=${avgScore} issues=${allIssues.length} HIGH=${highCount} MED=${medCount} est_cut=${totalCut}`
  );
  console.log('By volume:', byVol);
  console.log('By type:', byType);
  console.log(`Wrote ${OUT_MD} & ${OUT_JSON}`);
}

// ==========================
// CLI Entry
// ==========================

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }

  if (!args.includes('--llm')) {
    let files = args.filter((a) => !a.startsWith('--'));
    if (files.length === 0) {
      for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
        const dir = `drafts/${vol}`;
        for (const f of readdirSync(dir).sort()) {
          if (/^ch\d\d-s\d\d\.md$/.test(f)) files.push(`${dir}/${f}`);
        }
      }
    }
    const all: OfflineBloatHit[] = [];
    for (const f of files) {
      if (!existsSync(f)) continue;
      all.push(...scanSectionBloatOffline(f, readFileSync(f, 'utf8')));
    }
    const highs = all.filter((x) => x.severity === 'HIGH').length;
    const meds = all.filter((x) => x.severity === 'MED').length;
    for (const h of all) {
      console.log(`[${h.severity}][${h.category}] ${h.file}:L${h.line} — 「${h.quote}」 | ${h.reason}`);
    }
    console.log(`\nBLOAT_OFFLINE_SCAN files=${files.length} total=${all.length} HIGH=${highs} MED=${meds}`);
    return;
  }

  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY for --llm mode');
    process.exit(1);
  }
  const fresh = args.includes('--fresh');
  const chArgIdx = args.indexOf('--chapters');
  const filterSet =
    chArgIdx >= 0 && args[chArgIdx + 1]
      ? new Set(args[chArgIdx + 1].split(',').map((s) => s.trim()))
      : null;

  mkdirSync('reports', { recursive: true });
  if (fresh && !filterSet && existsSync(CACHE_PATH)) {
    unlinkSync(CACHE_PATH);
  }

  const cache = new Map<string, ChapterBloatCacheEntry>();
  if (existsSync(CACHE_PATH)) {
    for (const ln of readFileSync(CACHE_PATH, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const entry = JSON.parse(ln) as ChapterBloatCacheEntry;
        if (entry.chapter) cache.set(entry.chapter, entry);
      } catch {
        // ignore partial
      }
    }
  }

  const targets: { vol: string; ch: string; key: string }[] = [];
  for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    const dir = `drafts/${vol}`;
    const chs = readdirSync(dir)
      .filter((f) => /^ch\d\d\.md$/.test(f))
      .map((f) => f.replace('.md', ''))
      .sort();
    for (const ch of chs) {
      const key = `${vol}/${ch}`;
      if (filterSet && !filterSet.has(key)) continue;
      if (!fresh && cache.has(key)) continue;
      targets.push({ vol, ch, key });
    }
  }

  console.log(
    `Starting Bloat Audit (--llm): pending=${targets.length}, cached=${cache.size}, concurrency=${CONCURRENCY}, model=${MODEL}`
  );

  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < targets.length) {
      const cur = targets[idx++];
      const entry = await auditChapterBloatLLM(cur.vol, cur.ch);
      cache.set(cur.key, entry);
      appendFileSync(CACHE_PATH, JSON.stringify(entry) + '\n');
      done++;
      const h = entry.issues.filter((i) => i.severity === 'HIGH').length;
      const m = entry.issues.filter((i) => i.severity === 'MED').length;
      console.log(
        `[${done}/${targets.length}] ${cur.key}: score=${entry.bloat_score_0_100} HIGH=${h} MED=${m} est_cut=~${entry.est_total_cut_chars} (tok=${entry.prompt_tokens}+${entry.completion_tokens})`
      );
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, targets.length)) }, () => worker()));
  writeBloatReports([...cache.values()]);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
