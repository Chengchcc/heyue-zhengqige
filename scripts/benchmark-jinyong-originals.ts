#!/usr/bin/env bun
/**
 * 金庸五部经典原著（210回 · 525万字）vs《河岳正气歌》v5 叙事镜头与三模态节奏全量评测器
 *
 * 原则：
 *   1. 100% 真实精校原著正文（《射雕》《神雕》《倚天》《天龙》《笑傲》），严禁 AI 伪造摘录；
 *   2. 零偏袒同尺对标：将金庸每回按自然段落与时空转场切分为与《河岳》单节同尺度的 ~2,600 字场景单元，
 *      并与《河岳》前六回 30 节跑在同一套通用武侠场景图编译器 + auditSceneGraph (v5) + 三模态节奏引擎上；
 *   3. 忠于真相：既输出金庸领先的硬指标，也如实暴露金庸部分文戏/传功回与单镜头规则的张力或模型盲区。
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  auditSceneGraph,
  type BridgeKind,
  type CameraStep,
  type CutVelocityGear,
  type LightingLevel,
  type SceneAuditResult,
  type SceneGraphSpec,
  type SceneNode,
  type ShotScaleName,
  type SpaceEdge,
  type SpillEdge,
} from './audit-scene-graph.ts';

interface ContainerRule {
  id: string;
  label: string;
  aperture: number;
  opaque: boolean;
  defaultLighting?: LightingLevel;
  anchorMatch: RegExp;
}

// 通用武侠五级空间容器体系（不绑定任何单书地名）
const UNIVERSAL_CONTAINER_RULES: ContainerRule[] = [
  {
    id: 'CONT_TIGHT_DARK',
    label: '密室/底舱/暗穴/帷帐逼仄容器',
    aperture: 1.2,
    opaque: true,
    defaultLighting: 1,
    anchorMatch:
      /(?:钻进|躲入|藏在|走入|进入|来到|身处|困在)[^，。]{0,10}(?:底舱|船舱|暗舱|密室|暗室|地牢|铁牢|石棺|棺中|帷帐|帘后|树洞|墓穴)|底舱里|密室中|石墓内|船舱里|花轿中/,
  },
  {
    id: 'CONT_CAVE_SHED',
    label: '山洞/古庙/草棚/茶寮半封闭容器',
    aperture: 1.75,
    opaque: true,
    defaultLighting: 2,
    anchorMatch:
      /(?:转入|走进|奔进|钻进|来到|坐在|立在|进了)[^，。]{0,10}(?:山洞|岩洞|石洞|石室|破庙|古庙|铁枪庙|土地庙|祠堂|草棚|茶寮|茶摊|茅屋|小茅屋|柴房|马厩|砖窑|船棚)|山洞中|石室里|庙内|破庙里|茶寮里|茅屋中/,
  },
  {
    id: 'CONT_HALL_INN',
    label: '酒楼/客店/厅堂/禅房室内容器',
    aperture: 2.15,
    opaque: true,
    defaultLighting: 2,
    anchorMatch:
      /(?:走进|迈进|踏入|登上|来到|坐在|进了|奔进|闯进)[^，。]{0,12}(?:酒楼|酒店|酒肆|小酒肆|小酒馆|酒馆|客店|客栈|老店|厅堂|大厅|正厅|花厅|大殿|禅房|偏寮|方丈室|书房|卧房|内室|闺房|账房|灶房|厨房|水阁|厢房|群玉院)|酒楼上|酒肆中|酒肆里|小酒馆中|客店里|大厅上|大殿中|厅堂内|房中|屋内|店堂里/,
  },
  {
    id: 'CONT_COURT_BRIDGE',
    label: '庭院/山门/石桥/甲板/街巷过渡容器',
    aperture: 3.0,
    opaque: false,
    anchorMatch:
      /(?:走出|跨出|跃出|奔出|来到|立在|踏上|到了)[^，。]{0,12}(?:院子|天井|庭院|中庭|后院|山门|广场|小巷|暗巷|石桥|拱桥|船头|甲板|山腰|凉亭|水关)|院子里|天井中|甲板上|石桥上/,
  },
  {
    id: 'CONT_OPEN_LAND',
    label: '江湖水泽/荒山松林/长街官道开阔容器',
    aperture: 3.8,
    opaque: false,
    anchorMatch:
      /(?:来到|奔出|走出|行到|驰入|立在)[^，。]{0,10}(?:江边|江岸|江面|湖面|太湖|海面|大海|荒山|山顶|峰顶|少室山|光明顶|松林|杏子林|树林|竹林|长街|大街|官道|山道|渡口|码头|旷野|草原|大漠|雪地)/,
  },
];

const GENERIC_ROLE_ALIASES: Array<[string, RegExp]> = [
  ['老者老妇', /老者|老翁|老汉|老头|老妇|老婆婆|老太太|老先生|老儒/],
  ['少女少妇', /少女|姑娘|女子|少妇|妇人|女郎|丫鬟|婢女/],
  ['少年书生', /少年|公子|书生|儒生|相公|青年/],
  ['僧人喇嘛', /老僧|和尚|僧人|方丈|首座|番僧|喇嘛|武僧|沙弥/],
  ['道人尼姑', /道人|老道|道长|道士|道姑|老尼|尼姑|师太/],
  ['江湖汉子', /大汉|壮汉|汉子|莽汉|大胡子|镖师|趟子手|武师/],
  ['市井伙计', /店小二|小二|酒保|掌柜|店家|茶博士|船夫|梢公|水手|车夫|伙计/],
  ['官兵卫士', /官兵|军士|兵丁|军卒|武士|卫士|侍卫|捕快|差役|校尉|百户|千户/],
  ['乞丐帮众', /乞丐|老丐|叫化|老叫化|丐帮弟子|帮众/],
];

const NON_NAME_STOPWORDS = new Set([
  '不知', '只见', '却见', '但见', '忽见', '只听', '忽听', '却听', '忽然', '突然',
  '当下', '原来', '此时', '这时', '这人', '那人', '一人', '众人', '二人', '三人',
  '四人', '大家', '他们', '自己', '心中', '心下', '心里', '口中', '脸上', '手上',
  '脚下', '身子', '目光', '眼神', '微微', '哈哈', '呵呵', '嘿嘿', '冷冷', '淡淡',
  '轻轻', '慢慢', '缓缓', '朗声', '大声', '低声', '厉声', '齐声', '柔声', '沉声',
  '跟着', '随即', '当即', '登时', '立刻', '不禁', '不由', '一面', '一边', '果然',
  '其实', '只是', '不过', '虽然', '倘若', '若是', '甚么', '什么', '怎么', '如此',
  '今日', '明日', '昨日', '方才', '适才', '一声', '一言', '一笑', '一怔', '一惊',
  '大喜', '大怒', '大惊', '暗暗', '连忙', '急忙', '转身', '抬头', '低头', '伸手',
  '摇头', '点头', '叹了', '笑了', '喝了', '听了', '见了', '看了', '想了', '说了',
]);

// 从整回文本中无监督提取高频活跃人物名（对话归属 + 感知主体双锚定）
function discoverChapterCharacters(chapterText: string): string[] {
  const counts = new Map<string, number>();
  const narOnly = chapterText.replace(/「[^」]*」|“[^”]*”/g, '〖Q〗');
  const rx =
    /(?:^|[，。！？\s\u3000])([\u4e00-\u9fff]{2,3}?)(?:笑道|喝道|叫道|说道|问道|怒道|冷笑道|奇道|叹道|答道|低声道|沉声道|大声道|朗声道|颤声道|道：|心想|寻思|暗想|心道|只见|一见|只觉|听得)/g;
  for (const m of narOnly.matchAll(rx)) {
    const cand = (m[1] ?? '').trim();
    if (cand.length < 2 || cand.length > 3) continue;
    if (NON_NAME_STOPWORDS.has(cand)) continue;
    if (/^[一二三四五六七八九十百千万半两几那这某各众诸男女老小第]/.test(cand)) continue;
    if (/[的了着过得地和与及或便就却也又都只更最很太真好大]$/.test(cand)) continue;
    counts.set(cand, (counts.get(cand) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, c]) => c >= 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([name]) => name);
}

// 检测本节主限知观察者（用于 POV 观察前缀消歧）及全节独立内视角人物数（衡量金庸接力限知率）
function analyzeSectionPov(
  sectionText: string,
  chapterChars: string[]
): { primaryPov: string; interiorHolders: string[] } {
  const narOnly = sectionText.replace(/「[^」]*」|“[^”]*”/g, '〖Q〗');
  const povScores = new Map<string, number>();
  const interiorSet = new Set<string>();

  for (const name of chapterChars) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const intHits = (
      narOnly.match(
        new RegExp(`${escaped}[^，。]{0,6}?(?:心想|寻思|暗想|心道|心中|心下|暗叫|忖道|只觉|暗自)`, 'g')
      ) ?? []
    ).length;
    const perHits = (
      narOnly.match(
        new RegExp(`${escaped}[^，。]{0,8}?(?:只见|只听|瞧见|看见|瞥见|望去|看去|听见|忽听)`, 'g')
      ) ?? []
    ).length;
    if (intHits > 0) interiorSet.add(name);
    const score = intHits * 2 + perHits;
    if (score > 0) povScores.set(name, score);
  }

  let primaryPov = chapterChars[0] ?? '主角';
  let best = -1;
  for (const [k, v] of povScores.entries()) {
    if (v > best) {
      best = v;
      primaryPov = k;
    }
  }
  return { primaryPov, interiorHolders: [...interiorSet] };
}

const CONCRETE_ENTITY_GROUPS: Array<{
  prefix: string;
  kind: 'body_or_weapon' | 'prop' | 'terrain';
  mobile: boolean;
  scale: ShotScaleName;
  regex: RegExp;
}> = [
  {
    prefix: 'WPN',
    kind: 'body_or_weapon',
    mobile: true,
    scale: 'CU',
    regex:
      /长剑|铁剑|古剑|木剑|软剑|短剑|重剑|倚天剑|剑鞘|剑柄|剑尖|剑锋|单刀|宝刀|屠龙刀|戒刀|金刀|弯刀|短刀|腰刀|柴刀|铁枪|长枪|长矛|判官笔|铁牌|铁杖|禅杖|打狗棒|青竹杖|竹棒|断铁拐|铁拐|铁杵|木棍|齐眉棍|长鞭|软鞭|拂尘|折扇|铁扇|短刺|匕首|袖箭|飞刀|毒针|铁莲子|暗器|强弩|弓箭|长弓|羽箭|铁桶|铁琴|瑶琴/g,
  },
  {
    prefix: 'PROP',
    kind: 'prop',
    mobile: false,
    scale: 'CU',
    regex:
      /茶碗|酒碗|瓷碗|酒杯|玉杯|犀角杯|青铜爵|夜光杯|金杯|酒壶|酒坛|酒缸|酒葫芦|瓦壶|算盘|算珠|毛笔|秃笔|浓墨|纸笺|书信|账册|底册|经书|剑谱|包裹|包袱|银子|碎银|银两|金元宝|铜钱|宝钞|骰子|竹笠|斗笠|草帽|佛珠|香炉|蜡烛|烛台|灯笼|铁链|铁锁|钥匙|手帕|锦帕|玉佩|戒指|药丸|瓷瓶/g,
  },
  {
    prefix: 'GEAR',
    kind: 'prop',
    mobile: false,
    scale: 'MS',
    regex:
      /小舟|扁舟|快舟|乌篷船|大船|海船|渔船|货船|盐船|船板|船舷|船桅|风帆|竹篙|木桨|船橹|马车|骏马|青骢马|黄马|白马|驴子|火把|风灯|油灯|篝火|火堆|炭盆|泥炉|铁锅|棺材/g,
  },
  {
    prefix: 'TERR',
    kind: 'terrain',
    mobile: false,
    scale: 'MS',
    regex:
      /拱桥|石桥|木桥|石阶|台阶|青石|岩石|山石|巨石|悬崖|峭壁|山崖|泥水|湿泥|烂泥|积雪|白雪|雪地|冰块|芦苇|竹林|青竹|松树|松针|桃树|杏树|梅花|草地|木桌|八仙桌|桌案|长案|木椅|太师椅|长凳|柜台|屋顶|屋檐|瓦片|房梁|院墙|短墙|石柱|廊柱|屏风|坟墓|新坟|土穴/g,
  },
];

const BOUNDARY_PORTALS: Array<[string, string, RegExp]> = [
  ['BND_FOG_SNOW', '风雪/浓雾/夜雨介质边界', /风雪|大雪|暴雪|浓雾|白雾|大雾|晨雾|雨幕|大雨|暴雨|黑雨|狂风/],
  [
    'BND_PORTAL',
    '窗格/门缝/竹帘/院墙/船缝门户',
    /木窗|窗格|窗户|窗外|纸窗|门缝|门口|门外|大门|店门|门帘|竹帘|帐帘|船缝|板缝|墙外|院外|林外|洞口|洞外/,
  ],
];

const TEMPORAL_CUT_RE =
  /^(?:十余日后|数日后|三日后|次日|第二日|到了次日|过了半晌|半个时辰后|约莫半个时辰|一顿饭时分|到了五更|是夜|这日清晨|那日午后|过了数月|转眼间)/;
const EXPAND_APERTURE_RE =
  /宽阔|高敞|浩渺|一望无际|漫山遍野|十余丈外|数十丈|百余丈|千军万马|漫天|整条长街|广场上/;
const SHRINK_APERTURE_RE =
  /高不足五尺|长不过丈余|宽不足一丈|仅容一人|仅容一榻|逼仄|狭小|斗室|三步之内|贴身/;

const JUMP_ADVERB_RE = /骤然|陡然/;
const FREEZE_CLICHE_RE =
  /静了半息|静了一息|静了三息|死一般的寂静|鸦雀无声|陡然一静|骤然一静|空气仿佛凝固/;

const MICRO_PHYSICS_RE =
  /(?:水珠|雨珠|雪花|积雪|血珠|鲜血|酒水|茶水|浓墨|火星|火苗|烛火|青烟|松针|落叶|泥水|碎石|木屑|瓦片|衣袖|衣角|衣衫|胡须|长剑|刀锋|酒杯|茶碗)[^，。！？]{0,14}(?:震落|溅起|飞溅|洒出|滴落|滚落|滑落|飘落|摇晃|晃动|颤动|作响|碎裂|折断|渗出|湿透|染红|拂过|掀动)/g;

const SENSORY_ROOT_RE =
  /冰冷|湿冷|寒冷|冰凉|寒气|冷风|冷汗|漆黑|黑漆漆|昏黑|乌黑|血红|鲜血|血腥|湿滑|泥泞|浓雾|白雾|风雪|大雪|滚烫|灼热|刺骨|酸麻|发麻|嘶哑|清脆|刺耳|轰隆|喀喇|咔嚓|啪嗒|哗啦|沙沙|簌簌|吱呀|叮当|嗤的一声|铮的一声/g;

const VIS_RE = /红|白|青|黄|绿|紫|灰|黑|亮|光|影|火|灯|烛|雾|烟|雪|霜|血|闪|映/g;
const POSITIVE_VIS_DETAIL_RE =
  /(?:看清|瞥见|瞧见|只见|映出)[^。]{0,18}(?:红|白|青|黄|绿|紫|眉|眼|脸|纹|字)|(?:雪白|惨白|血红|青灰|鹅黄|碧绿)/;
const NEGATED_DARK_RE = /伸手不见五指|黑漆漆|半点光亮也无|漆黑一团|摸索/;
const LIGHT_SPILL_IN_DARK_RE = /灯笼|火把|火光|烛光|油灯|火苗|火星|微光|月光|星光/;

const AUD_RE =
  /声|响|嗡|铮|铿|啪|砰|咚|嗤|喀|哗啦|沙沙|簌簌|呼啸|锣|鼓|号角|梆子|犬吠|马嘶|呐喊|喝|叫|笑|叹|咳|喘|脚步|蹄声|叮当/g;
const TAC_RE = /冷|寒|凉|冰|热|烫|温|湿|滑|黏|糙|硬|软|痛|麻|汗|泥|冻|痒/g;
const OLF_RE = /腥|臭|香|焦|霉|酒气|酒香|茶香|药气|血腥|花香/g;
const KIN_RE =
  /震|踉跄|沉|晃|拧|踏|滑|弹|飞|撞|掀|扑|跃|纵|滚|劈|刺|挑|格|架|削|砍|砸|扫|踢|踹|抓|扣|拿|推|拉|跪/g;

const SPILL_TIER3_CAUSAL_RE =
  /(?:隔着[^，。]{1,14}|门外|窗外|墙外|院外|庄外|林外|洞外|帐外|舱外|船外|屋外|店外|酒肆外|庙外|寺外|桥外|外面|浓雾里|风雪中|黑暗中|远处|半空|屋顶上)[^。！？]{0,38}(?:脚步|马蹄|蹄声|马嘶|兵刃|刀剑|呐喊|喝道|叫声|惨叫|哭声|笑声|冷笑|口哨|号角|梆子|锣声|火光|火把|黑影|人影|箭风|破空|传来|响起|寂然无声|声息全无|突然住口)/;
const SPILL_TIER2_SOCIAL_RE =
  /(?:街上|邻桌|隔座|店外|酒肆外|码头上|江面上|山下|寺外|庄外|远处)[^。！？]{0,28}(?:行人|酒客|喧哗|叫卖|更鼓|鸡鸣|犬吠|钟声|桨声|号子|说话)/;
const SPILL_TIER1_WEATHER_RE =
  /(?:窗外|门外|洞外|林外|店外|庙外|檐外|天边|空中)[^。！？]{0,22}(?:风|雪|雨|月色|暮色|晨光|松涛|江涛|波浪)/;

const BRIDGE_EYELINE_RE =
  /望去|看去|瞥见|瞧见|看见|只见|眼见|扫过|目光|眼光|视线|转头|回首|回头|抬头|低头|凝视|打量|向[^，。]{1,8}望|朝[^，。]{1,8}看/;
const BRIDGE_SOUND_RE = /循声|忽听|只听|却听|但听|耳听|听见|听得|传来|响起/;
const BRIDGE_ACTION_RE =
  /顺势|跟着|随即|当即|借着|迎着|飞身|纵身|抢步|退后|跨出|迈步|转身|奔|走|追|扑|跃|提起|伸手|拔出|挥起|举起/;

const TRUE_ENV_PROP_STAGING_RE =
  /桌|案|碗|杯|壶|坛|灯|烛|窗|门|帘|桥|船|桨|橹|马|水|泥|雪|石|墙|瓦|阶|树|松|竹|火|炉|炭|算盘|笔|墨|纸|剑|刀|杖|棍|扇|椅|凳|拍案|端起|举杯|放下|拔出|收入|推开|掩上|跨过|跃上|蹲下|坐下|站起|一掌|双掌|左掌|右掌|一拳|双拳|退了[一二三四五数两]步|踏上一步|纵身|闪身/;

const HOSTILE_ENGAGE_RE =
  /(?:挺剑|挥剑|拔剑|挥刀|拔刀|出掌|拍出|劈面|直刺|斜刺|横削|猛击|恶斗|激战|围攻|格开|架住|拆了[^，。]{1,6}招|斗了[^，。]{1,6}合)/;

const BG_ENTITY_RE =
  /朝廷|官府|皇帝|大宋|大金|蒙古|大元|契丹|辽国|大理|西夏|吐蕃|少林|武当|峨嵋|昆仑|崆峒|华山|青城|恒山|衡山|泰山|五岳剑派|丐帮|全真|古墓|桃花岛|明教|日月神教|星宿|逍遥|姑苏慕容|福威镖局|辟邪剑法|九阴真经|九阳真经|降龙十八掌|打狗棒法|六脉神剑|凌波微步|独孤九剑|太极拳|乾坤大挪移|数十年前|二十年前|十余年前|百余年前|当年|昔年|祖师|掌门|帮规|门规|行省|御史台|盐引|海漕|太学/g;

const COGNITIVE_OPERATOR_RE =
  /心想|寻思|暗想|心道|心知|忖道|暗自|暗叫|明白|省得|原来|想必|只怕|多半|莫非|难道|素来|向来|平日/g;

const RECAP_SUMMARY_RE =
  /和盘托出|一五一十[^。]{0,12}(?:说|讲|告)|将[^，。]{2,18}(?:经过|变故|来龙去脉|始末)[^。]{0,12}(?:说|讲|告知|禀|述说)/;

const PHANTOM_OFFSTAGE_ACTION_RE =
  /冲进|砸烂|活活打死|绑在|押进|调兵|抄了|搜了一整天|连夜偷偷|放火烧|杀得血流成河|围攻[^，。]{2,8}山/g;

const SYNTACTIC_CUT_PARTICLE_RE =
  /只见|却见|但见|忽见|只听|忽听|却听|但听|循声|望去|看去|瞥见|瞧见|看见|眼见|扫过|转眼|抬眼|回首|回头|低头|闻言|听罢|听见|听得|听他|见他|见她|见这|见那|见状|话音未落|话音刚落|一言甫毕|说罢|说到这里|说完|这时|此时|便在这时|正在此时|突然|忽然|忽地|跟着|随即|当即|登时|不料|谁知|岂料|原来|一旁|身旁|对面/;

const UNIVERSAL_HUMAN_RE =
  /他|她|你|我|自己|那人|这人|众人|二人|三人|群雄|群豪|老者|老翁|老妇|少女|姑娘|女子|少妇|妇人|少年|公子|书生|道人|老道|道长|和尚|老僧|僧人|番僧|师太|大汉|壮汉|汉子|镖师|店小二|小二|酒保|掌柜|船夫|水手|官兵|军士|乞丐|叫化/;

function splitParagraphQuoteAware(text: string): Array<{ raw: string; nar: string; dlg: string }> {
  const out: Array<{ raw: string; nar: string; dlg: string }> = [];
  let quoteDepth = 0;
  let rawBuf = '';
  let narBuf = '';
  let dlgBuf = '';

  const flush = () => {
    const r = rawBuf.trim();
    if (r.replace(/\s+/g, '').length >= 3) {
      out.push({ raw: r, nar: narBuf.trim(), dlg: dlgBuf.trim() });
    }
    rawBuf = '';
    narBuf = '';
    dlgBuf = '';
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '「' || ch === '“') {
      quoteDepth++;
      rawBuf += ch;
      continue;
    }
    if (ch === '」' || ch === '”') {
      quoteDepth = Math.max(0, quoteDepth - 1);
      rawBuf += ch;
      const prev = i > 0 ? text[i - 1]! : '';
      if (/[。！？!?…]/.test(prev)) flush();
      continue;
    }
    rawBuf += ch;
    if (quoteDepth > 0) dlgBuf += ch;
    else narBuf += ch;

    if (/[。！？!?…]/.test(ch)) {
      const next = i + 1 < text.length ? text[i + 1]! : '';
      if (/[。！？!?…」”]/.test(next)) continue;
      flush();
    }
  }
  flush();
  return out;
}

function normalizeNounKey(word: string): string {
  if (/剑/.test(word)) return '长剑';
  if (/刀/.test(word)) return '刀刃';
  if (/枪|矛/.test(word)) return '枪矛';
  if (/杖|棒|棍|拐/.test(word)) return '杖棒';
  if (/杯|爵|碗/.test(word)) return '杯碗';
  if (/壶|坛|缸|葫芦/.test(word)) return '酒壶';
  if (/舟|船|乌篷/.test(word)) return '舟船';
  if (/马|驴/.test(word)) return '坐骑';
  if (/桌|案/.test(word)) return '桌案';
  if (/椅|凳/.test(word)) return '椅凳';
  if (/雪/.test(word)) return '风雪';
  if (/泥/.test(word)) return '湿泥';
  return word;
}

function detectMetonymySubjectDrop(nar: string, humanRx: RegExp): boolean {
  if (!nar || nar.length < 8) return false;
  const clauses = nar.split(/[，,]/).map((c) => c.trim()).filter(Boolean);
  if (clauses.length < 2) return false;
  const first = clauses[0]!;
  const startsWithWearableOrProp =
    /^(?:窗边|案后|门外|门口|身旁|对面|檐下|暗处|船头)?(?:那顶|这顶|一顶|那双|那袭|那件|那柄|那只)?[^，。]{0,6}(?:竹笠|斗笠|笠檐|草帽|布鞋|草鞋|铁靴|衣袖|儒衫|折扇|茶碗|酒杯|铁盔)/.test(
      first
    ) && !humanRx.test(first);
  if (!startsWithWearableOrProp) return false;
  for (let i = 1; i < clauses.length; i++) {
    const cl = clauses[i]!;
    if (humanRx.test(cl)) return false;
    if (
      /(?:端起|捧起|拿起|抓起|握住|按住|拔出|摸出|抿了|喝了|挡住[^，。]{0,5}嘴|迈步|跨出|转身|低声|轻声|笑道|喝道|叹道|瞥了|望向)/.test(
        cl
      )
    ) {
      return true;
    }
  }
  return false;
}

export function compileUniversalWuxiaSection(
  secId: string,
  title: string,
  raw: string,
  chapterChars: string[]
): { graph: SceneGraphSpec; primaryPov: string; interiorHolders: string[] } {
  const lines = raw.split(/\r?\n/);
  const bodyParas: Array<{ paraIdx: number; lineNo: number; text: string; cutBefore: boolean }> = [];
  let pCounter = 0;
  let pendingSceneCut = false;

  for (let i = 0; i < lines.length; i++) {
    const t = (lines[i] ?? '').trim();
    if (!t || t.startsWith('#')) continue;
    if (/^(?:-\s*){3,}|(?:\*\s*){3,}$/.test(t)) {
      pendingSceneCut = true;
      continue;
    }
    pCounter++;
    const hasTemporalJump = pCounter > 1 && TEMPORAL_CUT_RE.test(t);
    bodyParas.push({
      paraIdx: pCounter,
      lineNo: i + 1,
      text: t,
      cutBefore: pendingSceneCut || hasTemporalJump,
    });
    pendingSceneCut = false;
  }

  const fullBody = bodyParas.map((p) => p.text).join('\n');
  const charCount = fullBody.replace(/\s+/g, '').length;
  const { primaryPov, interiorHolders } = analyzeSectionPov(fullBody, chapterChars);

  const escapedChars = chapterChars.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const dynamicHumanRx =
    escapedChars.length > 0
      ? new RegExp(`${UNIVERSAL_HUMAN_RE.source}|${escapedChars.join('|')}`)
      : UNIVERSAL_HUMAN_RE;
  const povEscaped = primaryPov.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const povPrefixRx = new RegExp(
    `^(?:${povEscaped}[^，。]{0,10}?(?:望去|看去|瞥见|瞧见|看见|只见|眼见|扫过|盯住|打量|凝神|循声|耳听|听见|忽听|心想|暗想|寻思))`
  );

  let baseLighting: LightingLevel = 3;
  if (/夜雨|黑雨|风雪|大雪|深夜|半夜|子夜|黑夜|浓雾|大雾|伸手不见五指/.test(fullBody))
    baseLighting = 1;
  else if (/油灯|烛火|烛光|灯笼|火把|火堆|篝火|暮色|黄昏|山洞|石室|酒楼|客店/.test(fullBody))
    baseLighting = 2;

  const k = Math.max(1, charCount / 1000);
  const hiHits =
    (fullBody.match(/杀|斩|剑|刀|劈|刺|掌|拳|暗器|合围|追兵|血战|恶斗/g) ?? []).length / k;
  const threat = Math.min(3, Math.round((0.12 * hiHits + 0.3) * 100) / 100);

  const nodesMap = new Map<string, SceneNode>();
  const spaceEdges: SpaceEdge[] = [];
  const edgeSet = new Set<string>();
  const spillEdges: SpillEdge[] = [];

  const ensureNode = (node: SceneNode) => {
    if (!nodesMap.has(node.id)) nodesMap.set(node.id, node);
  };
  const ensureEdge = (from: string, to: string, kind: SpaceEdge['kind']) => {
    if (from === to) return;
    const key = [from, to].sort().join('--') + ':' + kind;
    if (!edgeSet.has(key)) {
      edgeSet.add(key);
      spaceEdges.push({ from, to, kind });
    }
  };

  let activeContainer = 'CONT_OPEN_LAND';
  let containerLighting: LightingLevel = baseLighting;
  const openingText = bodyParas.slice(0, 3).map((p) => p.text).join('');
  for (const cr of UNIVERSAL_CONTAINER_RULES) {
    if (cr.anchorMatch.test(openingText)) {
      activeContainer = cr.id;
      containerLighting = cr.defaultLighting ?? baseLighting;
      ensureNode({
        id: cr.id,
        label: cr.label,
        plane: 'in_frame',
        nodeKind: 'container',
        isOpaqueContainer: cr.opaque,
        intrinsicAperture: cr.aperture,
        defaultScale: cr.aperture >= 3.0 ? 'LS' : 'MS',
        mass: 3,
      });
      break;
    }
  }
  if (!nodesMap.has(activeContainer)) {
    ensureNode({
      id: activeContainer,
      label: '当前主场景空间',
      plane: 'in_frame',
      nodeKind: 'container',
      isOpaqueContainer: false,
      intrinsicAperture: 2.5,
      defaultScale: 'MS',
      mass: 3,
    });
  }

  const charPatterns: Array<[string, RegExp]> = [
    ...chapterChars.map(
      (name): [string, RegExp] => [name, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))]
    ),
    ...GENERIC_ROLE_ALIASES,
  ];

  const cameraWalk: CameraStep[] = [];
  let lastFocus = activeContainer;
  let lastParaIdx = -1;
  let lastHumanActor = '';
  let lastWasDialogue = false;
  let lastNarLen = 0;
  let stepSeq = 0;

  const stepHostileHit: boolean[] = [];
  const stepContainers: string[] = [];
  const stepIsCut: boolean[] = [];

  for (const para of bodyParas) {
    const segs = splitParagraphQuoteAware(para.text);
    const narPara = segs.map((s) => s.nar).join(' ');

    for (const cr of UNIVERSAL_CONTAINER_RULES) {
      if (cr.id !== activeContainer && cr.anchorMatch.test(narPara)) {
        ensureNode({
          id: cr.id,
          label: cr.label,
          plane: 'in_frame',
          nodeKind: 'container',
          isOpaqueContainer: cr.opaque,
          intrinsicAperture: cr.aperture,
          defaultScale: cr.aperture >= 3.0 ? 'LS' : 'MS',
          mass: 3,
        });
        ensureEdge(activeContainer, cr.id, 'portal');
        activeContainer = cr.id;
        containerLighting = cr.defaultLighting ?? baseLighting;
        break;
      }
    }

    let firstSentInPara = true;
    for (const seg of segs) {
      const sText = seg.raw;
      const nar = seg.nar;
      stepSeq++;
      const stepId = `S${String(stepSeq).padStart(2, '0')}`;
      const isSceneCut = firstSentInPara && para.cutBefore;
      firstSentInPara = false;

      const isDialogue = seg.dlg.length > 0;
      const strippedNar = nar.replace(povPrefixRx, '');

      const externalTargets: string[] = [];
      let povInNar = false;
      const mentionedChars: string[] = [];

      for (const [cName, rx] of charPatterns) {
        if (!rx.test(nar)) continue;
        if (new RegExp(`${cName}[^，。]{0,8}(?:远在|昔年|当年|遗体|墓碑)`).test(nar)) continue;
        mentionedChars.push(cName);
        const cid = `CHAR_${cName}`;
        ensureNode({
          id: cid,
          label: cName,
          plane: 'in_frame',
          nodeKind: 'character',
          isMobile: true,
          parentContainer: activeContainer,
          defaultScale: 'MS',
          mass: cName === primaryPov ? 3 : 4,
        });
        ensureEdge(activeContainer, cid, 'contains');
        if (cName === primaryPov) {
          if (rx.test(strippedNar)) povInNar = true;
        } else if (!externalTargets.includes(cid)) {
          externalTargets.push(cid);
        }
      }

      for (const grp of CONCRETE_ENTITY_GROUPS) {
        const matches = strippedNar.match(grp.regex) ?? [];
        let addedInGroup = 0;
        for (const rawWord of matches) {
          if (addedInGroup >= 2) break;
          const normWord = normalizeNounKey(rawWord);
          const nid = grp.mobile
            ? `${grp.prefix}_${normWord}`
            : `${activeContainer}_${grp.prefix}_${normWord}`;
          ensureNode({
            id: nid,
            label: normWord,
            plane: 'in_frame',
            nodeKind: grp.kind,
            isMobile: grp.mobile,
            parentContainer: activeContainer,
            defaultScale: grp.scale,
            mass: 2,
          });
          ensureEdge(activeContainer, nid, 'contains');
          for (const cn of externalTargets.filter((x) => x.startsWith('CHAR_'))) {
            ensureEdge(cn, nid, grp.kind === 'body_or_weapon' ? 'part_of' : 'interaction');
          }
          if (povInNar) {
            const pid = `CHAR_${primaryPov}`;
            ensureNode({
              id: pid,
              label: primaryPov,
              plane: 'in_frame',
              nodeKind: 'character',
              isMobile: true,
              defaultScale: 'MS',
              mass: 3,
            });
            ensureEdge(pid, nid, grp.kind === 'body_or_weapon' ? 'part_of' : 'interaction');
          }
          if (!externalTargets.includes(nid)) {
            externalTargets.push(nid);
            addedInGroup++;
          }
        }
      }

      // 剥离「如狂风骤雨般/似大雪纷飞一般」等明喻喻体，防止修辞喻体被误实例化为物理环境边界节点
      const literalNar = strippedNar.replace(/(?:便如|犹如|有如|宛如|恰如|如同|好似|似|如)[^，。]{1,12}?(?:一般|似的|般)/g, '');
      for (const [bid, blabel, rx] of BOUNDARY_PORTALS) {
        if (rx.test(literalNar)) {
          ensureNode({
            id: bid,
            label: blabel,
            plane: 'boundary',
            nodeKind: 'boundary_medium',
            isMobile: true,
            defaultScale: 'MS',
            mass: 2,
            visTransmittance: 0.2,
          });
          ensureEdge(activeContainer, bid, 'portal');
          if (!externalTargets.includes(bid)) externalTargets.push(bid);
        }
      }

      const nonCharTargets = externalTargets.filter((x) => !x.startsWith('CHAR_'));
      for (let i = 0; i < nonCharTargets.length; i++) {
        for (let j = i + 1; j < nonCharTargets.length; j++) {
          ensureEdge(nonCharTargets[i]!, nonCharTargets[j]!, 'spatial');
        }
      }

      const litNodes: string[] = [...externalTargets];
      const pid = `CHAR_${primaryPov}`;
      if (povInNar || (litNodes.length === 0 && !isDialogue && dynamicHumanRx.test(nar))) {
        ensureNode({
          id: pid,
          label: primaryPov,
          plane: 'in_frame',
          nodeKind: 'character',
          isMobile: true,
          defaultScale: 'MS',
          mass: 3,
        });
        ensureEdge(activeContainer, pid, 'contains');
        if (!litNodes.includes(pid)) litNodes.push(pid);
      }

      const charNodesInSent = litNodes.filter((x) => x.startsWith('CHAR_'));
      for (let i = 0; i < charNodesInSent.length; i++) {
        for (let j = i + 1; j < charNodesInSent.length; j++) {
          ensureEdge(charNodesInSent[i]!, charNodesInSent[j]!, 'interaction');
        }
      }

      const prevFocus = lastFocus;
      const focusNode = litNodes[0] ?? lastFocus;
      const movedContainer =
        stepContainers.length > 0 && stepContainers[stepContainers.length - 1] !== activeContainer;
      lastFocus = focusNode;

      let stepLighting: LightingLevel = containerLighting;
      if (/伸手不见五指|漆黑一团|半点光亮也无/.test(nar) && !LIGHT_SPILL_IN_DARK_RE.test(nar)) {
        stepLighting = 0;
      } else if (stepLighting === 0 && LIGHT_SPILL_IN_DARK_RE.test(nar)) {
        stepLighting = 1;
      }
      const hasPositiveVisualDetail =
        POSITIVE_VIS_DETAIL_RE.test(nar) &&
        !NEGATED_DARK_RE.test(nar) &&
        !LIGHT_SPILL_IN_DARK_RE.test(nar);

      let scale: ShotScaleName = 'MS';
      if (/胸口一闷|喉头一甜|虎口发麻|背脊发凉|心头一震|内息翻涌/.test(nar)) scale = 'INTERO';
      else if (
        /指尖|虎口|掌心|手腕|袖口|眉|眼|唇|须|血珠|裂纹|杯沿|碗沿|剑尖|刀锋|算珠|雨滴/.test(nar)
      )
        scale = 'CU';
      else if (/江面|湖面|大海|远山|数里|十余丈|数十丈|漫天|整条街|广场|群峰/.test(nar))
        scale = 'LS';

      let bridge: BridgeKind = movedContainer || isSceneCut ? 'relocate' : 'none';
      if (!movedContainer && !isSceneCut) {
        const sharesEdge =
          prevFocus !== focusNode &&
          Array.from(edgeSet).some((ek) =>
            ek.startsWith([prevFocus, focusNode].sort().join('--') + ':')
          );
        if (BRIDGE_EYELINE_RE.test(nar)) bridge = 'eyeline';
        else if (BRIDGE_SOUND_RE.test(nar)) bridge = 'sound_pull';
        else if (BRIDGE_ACTION_RE.test(nar)) bridge = 'follow_action';
        else if (sharesEdge && dynamicHumanRx.test(nar)) bridge = 'zoom';
      }

      const metonymySubjectDrop = detectMetonymySubjectDrop(nar, dynamicHumanRx);
      const hasSyntacticCutCushion =
        !metonymySubjectDrop && SYNTACTIC_CUT_PARTICLE_RE.test(nar);

      let cutGear: CutVelocityGear = 'none';
      if (/忽见|忽听|猛见|猛听|陡见|骤见/.test(nar)) cutGear = 'whip_interrupt';
      else if (/却见|却听|不料|谁知|岂料|闻言|听罢/.test(nar)) cutGear = 'pivot_reverse';
      else if (/但见|但听|放眼望去/.test(nar)) cutGear = 'slow_pan';
      else if (/只见|只听|循声|顺着|望去|看去/.test(nar)) cutGear = 'steady_follow';

      const cutSpeedMismatch =
        (cutGear === 'whip_interrupt' && /慢吞吞|缓缓|慢慢|静静|端坐|纹丝不动/.test(nar)) ||
        (cutGear === 'slow_pan' && /疾射|暴起|扑来|劈头/.test(nar));

      const curHumanActor = mentionedChars[0] ?? (povInNar ? primaryPov : '');
      const startsWithHuman =
        /^(?:[^，]{2,6}，)?(?:他|她|你|我|那|这|众)/.test(nar) ||
        new RegExp(`^(?:${dynamicHumanRx.source})`).test(nar);
      const prevWasBareQuote = lastWasDialogue && lastNarLen === 0;
      // 汉语承前省主语(curHumanActor === '' 且非器物借代句首)属于同一人物连续动作，唯有明确切向另一不同主体且无缓冲才算跨主体干切
      const switchedToUnbuffered =
        para.paraIdx === lastParaIdx &&
        lastWasDialogue &&
        !prevWasBareQuote &&
        Boolean(lastHumanActor) &&
        !startsWithHuman &&
        nar.length >= 6 &&
        Boolean(curHumanActor) &&
        curHumanActor !== lastHumanActor;
      const isCrossAgentBareCut = switchedToUnbuffered && !hasSyntacticCutCushion;

      lastParaIdx = para.paraIdx;
      if (curHumanActor) lastHumanActor = curHumanActor;
      lastWasDialogue = isDialogue;
      lastNarLen = nar.length;

      let apertureOverrideDelta = 0;
      if (EXPAND_APERTURE_RE.test(nar)) apertureOverrideDelta += 0.85;
      if (SHRINK_APERTURE_RE.test(nar)) apertureOverrideDelta -= 0.75;

      const activeSpills: string[] = [];
      let tier: 1 | 2 | 3 | 0 = 0;
      if (SPILL_TIER3_CAUSAL_RE.test(nar)) tier = 3;
      else if (SPILL_TIER2_SOCIAL_RE.test(nar)) tier = 2;
      else if (SPILL_TIER1_WEATHER_RE.test(nar)) tier = 1;

      if (tier > 0) {
        const offId = `OFF_T${tier}`;
        ensureNode({
          id: offId,
          label: tier === 3 ? '画外因果威胁/暗源' : tier === 2 ? '画外市井江湖声息' : '画外风雪天色',
          plane: 'off_screen',
          nodeKind: 'offscreen_source',
          defaultScale: 'LS',
          mass: tier === 3 ? 6 : tier === 2 ? 3 : 1,
        });
        const bndId = nodesMap.has('BND_PORTAL')
          ? 'BND_PORTAL'
          : nodesMap.has('BND_FOG_SNOW')
            ? 'BND_FOG_SNOW'
            : activeContainer;
        const spId = `SP_${stepId}_T${tier}`;
        spillEdges.push({
          id: spId,
          fromOffscreen: offId,
          viaBoundary: bndId,
          channel: /无声|住口/.test(nar)
            ? 'cessation'
            : /光|影|灯|火/.test(nar)
              ? 'optical'
              : /震|风|雪/.test(nar)
                ? 'mechanical'
                : 'acoustic',
          infoTier: tier,
          signal: nar.slice(0, 32),
        });
        activeSpills.push(spId);
      }

      const microHits = (nar.match(MICRO_PHYSICS_RE) ?? []).length;
      const roots = [...(nar.match(SENSORY_ROOT_RE) ?? [])];
      const senses = {
        vis: NEGATED_DARK_RE.test(nar) ? 0 : Math.min(1, (nar.match(VIS_RE) ?? []).length * 0.28),
        aud: Math.min(1, (nar.match(AUD_RE) ?? []).length * 0.35),
        tac: Math.min(1, (nar.match(TAC_RE) ?? []).length * 0.32),
        olf: Math.min(1, (nar.match(OLF_RE) ?? []).length * 0.45),
        kin: Math.min(1, (nar.match(KIN_RE) ?? []).length * 0.28),
      };

      const hasTrueEnvProp = TRUE_ENV_PROP_STAGING_RE.test(nar);
      stepHostileHit.push(HOSTILE_ENGAGE_RE.test(nar) && mentionedChars.length >= 1);
      stepContainers.push(activeContainer);
      stepIsCut.push(isSceneCut);

      const bandwidthNodes = externalTargets.length >= 1 ? externalTargets : litNodes;
      const dialogueChars = seg.dlg.replace(/\s+/g, '').length;
      const narrationChars = nar.replace(/\s+/g, '').length;
      const bgEntityHits = (sText.match(BG_ENTITY_RE) ?? []).length;
      const cognitiveHits = (sText.match(COGNITIVE_OPERATOR_RE) ?? []).length;
      const isRecapSummary = RECAP_SUMMARY_RE.test(nar);
      const phantomHits =
        dialogueChars >= 30 ? (seg.dlg.match(PHANTOM_OFFSTAGE_ACTION_RE) ?? []).length : 0;
      const phantomSceneLoad =
        phantomHits > 0 ? Math.round((0.75 * phantomHits + dialogueChars / 95) * 100) / 100 : 0;

      cameraWalk.push({
        id: stepId,
        para: para.paraIdx,
        line: para.lineNo,
        lighting: stepLighting,
        isSceneCut: isSceneCut || undefined,
        hasPositiveVisualDetail,
        focusNode,
        activeNodes: bandwidthNodes.slice(0, 6),
        activeContainer,
        apertureOverrideDelta: apertureOverrideDelta !== 0 ? apertureOverrideDelta : undefined,
        scale,
        shotKind:
          bridge === 'eyeline' ||
          bridge === 'follow_action' ||
          bridge === 'sound_pull' ||
          bridge === 'relocate'
            ? 'dynamic'
            : 'static',
        cutGear: cutGear !== 'none' ? cutGear : undefined,
        cutSpeedMismatch: cutSpeedMismatch || undefined,
        bridge,
        hasJumpAdverb: JUMP_ADVERB_RE.test(nar),
        hasFreezeCliche: FREEZE_CLICHE_RE.test(nar),
        hasSyntacticCutCushion,
        isCrossAgentBareCut: isCrossAgentBareCut || undefined,
        metonymySubjectDrop: metonymySubjectDrop || undefined,
        isDialogue,
        dialogueChars: dialogueChars > 0 ? dialogueChars : undefined,
        narrationChars: narrationChars > 0 ? narrationChars : undefined,
        bgEntityHits: bgEntityHits > 0 ? bgEntityHits : undefined,
        cognitiveHits: cognitiveHits > 0 ? cognitiveHits : undefined,
        phantomSceneLoad: phantomSceneLoad > 0 ? phantomSceneLoad : undefined,
        isRecapSummary: isRecapSummary || undefined,
        hasPhysicalStaging: hasTrueEnvProp,
        microPhysicsHits: microHits > 0 ? microHits : undefined,
        sensoryRoots: roots.length > 0 ? roots : undefined,
        mentionedCharacters: mentionedChars,
        senses,
        activeSpills: activeSpills.length > 0 ? activeSpills : undefined,
        summary: sText.slice(0, 48),
      });
    }
  }

  for (let i = 0; i < cameraWalk.length; i++) {
    if (!stepHostileHit[i]) continue;
    const c = stepContainers[i];
    for (let j = i + 1; j < Math.min(cameraWalk.length, i + 24); j++) {
      if (stepContainers[j] !== c || stepIsCut[j]) break;
      if (stepHostileHit[j]) {
        for (let m = i; m <= j; m++) {
          cameraWalk[m]!.hostileCombatActive = true;
          cameraWalk[m]!.hostileRefreshed = stepHostileHit[m];
        }
        break;
      }
    }
  }

  return {
    graph: {
      sceneId: secId,
      chapterRef: secId,
      title,
      pov: primaryPov,
      lighting: baseLighting,
      threat,
      charCount,
      nodes: [...nodesMap.values()],
      spaceEdges,
      spillEdges,
      cameraWalk,
    },
    primaryPov,
    interiorHolders,
  };
}

// ============================================================================
// 通用三模态正交耦合评测（与 audit-chapter-pacing.ts 方程完全一致）
// ============================================================================
interface UniversalSectionEval {
  secId: string;
  title: string;
  chars: number;
  primaryPov: string;
  interiorHolderCount: number;
  sceneAudit: SceneAuditResult;
  modeSharePct: { scene: number; dialogue: number; narration: number };
  sceneScore: number;
  dialogueScore: number;
  narrationScore: number;
  pacingScore: number;
  overallScore: number;
  dlgMeanChars: number;
  dlgCV: number;
  dlgClashPct: number;
  dlgBeatPct: number;
  dlgTurns: number;
  velStd: number;
  switchesPer10: number;
}

function std(xs: number[]): number {
  if (xs.length <= 1) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
}

const CLASH_PROBE_RE =
  /？|\?|岂非|莫非|难道|怎知|怎地|何必|何以|敢问|究竟|甚么|什么|是谁|哪儿|哪里|凭甚么|凭什么/;
const CLASH_PRESSURE_RE =
  /滚|住口|胡说|放屁|少废话|休想|交出|拿下|放箭|休怪|还不|断无|绝不|找死|无耻|大胆/;
const PARRY_REVEAL_RE =
  /未必|那又如何|不错|实话告诉你|原来你|好大的口气|来得好|不敢当|正是|不劳/;

export function evaluateUniversalSection(
  secId: string,
  title: string,
  raw: string,
  chapterChars: string[]
): UniversalSectionEval {
  const { graph, primaryPov, interiorHolders } = compileUniversalWuxiaSection(
    secId,
    title,
    raw,
    chapterChars
  );
  const baseSceneAudit = auditSceneGraph(graph);

  const lines = raw.split(/\r?\n/);
  type Mode = 'SCENE' | 'DIALOGUE' | 'NAR_TRANSITION' | 'NAR_LORE' | 'NAR_INTERIOR';
  const modes: Mode[] = [];
  const velocities: number[] = [];
  const threats: number[] = [];
  const reactionBeats: boolean[] = [];
  const propHookedLores: boolean[] = [];
  const overExplains: boolean[] = [];
  const recaps: boolean[] = [];

  const turnLens: number[] = [];
  let clashTurns = 0;
  let beatTurns = 0;
  let messengerTurns = 0;
  let longMonologueTurns = 0;
  let symmetricLongPairs = 0;

  let rollingThreat = 0.4;
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#') || /^(?:-\s*){3,}|(?:\*\s*){3,}$/.test(t)) continue;

    const narOut = t.replace(/「[^」]*」|“[^”]*”/g, '');
    const hasBeat =
      TRUE_ENV_PROP_STAGING_RE.test(narOut) ||
      /冷笑|苦笑|微笑|一笑|怒道|喝道|奇道|叹道|低声|拱手|一揖|摇头|点头|变色|一凛/.test(narOut);

    let prevLen = -1;
    for (const qm of t.matchAll(/「([^」]+)」|“([^”]+)”/g)) {
      const body = (qm[1] ?? qm[2] ?? '').trim();
      if (!body) continue;
      const clen = body.replace(/\s+/g, '').length;
      const sCnt = Math.max(1, (body.match(/[。！？!?]/g) ?? []).length);
      turnLens.push(clen);

      const isMessenger = clen >= 38 && PHANTOM_OFFSTAGE_ACTION_RE.test(body);
      if (isMessenger) messengerTurns++;
      else if (
        CLASH_PRESSURE_RE.test(body) ||
        CLASH_PROBE_RE.test(body) ||
        PARRY_REVEAL_RE.test(body)
      ) {
        clashTurns++;
      }
      if (hasBeat) beatTurns++;
      if (clen > 115 || sCnt >= 4) longMonologueTurns++;
      if (prevLen >= 68 && clen >= 68) symmetricLongPairs++;
      prevLen = clen;
    }

    for (const seg of splitParagraphQuoteAware(t)) {
      const narLen = seg.nar.replace(/\s+/g, '').length;
      const dlgLen = seg.dlg.replace(/\s+/g, '').length;
      const dangerHits = (seg.nar.match(/杀|劈|刺|刀|剑|掌|拳|箭|血|怒喝|厉声/g) ?? []).length;
      rollingThreat = Math.min(3.0, 0.78 * rollingThreat + 0.48 * dangerHits);

      const hasConcrete = TRUE_ENV_PROP_STAGING_RE.test(seg.nar);
      const isTrans = dlgLen === 0 && TEMPORAL_CUT_RE.test(seg.nar);
      const isInt = dlgLen === 0 && COGNITIVE_OPERATOR_RE.test(seg.nar);
      const isLore =
        dlgLen === 0 && !isTrans && !isInt && (BG_ENTITY_RE.test(seg.nar) || (!hasConcrete && narLen >= 18));

      let mode: Mode = 'SCENE';
      if (dlgLen > 0 && dlgLen >= narLen * 0.65) mode = 'DIALOGUE';
      else if (isTrans) mode = 'NAR_TRANSITION';
      else if (isInt) mode = 'NAR_INTERIOR';
      else if (isLore) mode = 'NAR_LORE';
      else if (dlgLen > 0) mode = 'DIALOGUE';

      let vel = 0.95;
      if (mode === 'NAR_TRANSITION') vel = 3.2;
      else if (mode === 'NAR_LORE' || mode === 'NAR_INTERIOR') vel = 0.08;
      else if (mode === 'DIALOGUE') vel = dlgLen <= 20 ? 1.25 : dlgLen <= 48 ? 0.85 : 0.42;
      else {
        const isWhip = /忽见|忽听|猛见|猛听/.test(seg.nar);
        const isPivot = /却见|却听/.test(seg.nar);
        const isSlow = /缓缓|慢慢|但见|凝视/.test(seg.nar);
        const isFast = /飞身|纵身|疾奔|扑上|冲出|掠过/.test(seg.nar);
        vel = isWhip ? 2.05 : isSlow ? 0.25 : isPivot ? 0.78 : isFast ? 1.65 : 0.95;
      }

      modes.push(mode);
      velocities.push(vel);
      threats.push(rollingThreat);
      reactionBeats.push(dlgLen > 0 && narLen >= 6 && hasConcrete);
      propHookedLores.push(mode === 'NAR_LORE' && hasConcrete);
      overExplains.push(/不由得倒吸一口凉气|心中大骇不已/.test(seg.nar));
      recaps.push(RECAP_SUMMARY_RE.test(seg.nar));
    }
  }

  const N = Math.max(1, modes.length);
  const cScene = modes.filter((m) => m === 'SCENE').length;
  const cDlg = modes.filter((m) => m === 'DIALOGUE').length;
  const cTrans = modes.filter((m) => m === 'NAR_TRANSITION').length;
  const cLore = modes.filter((m) => m === 'NAR_LORE').length;
  const cInt = modes.filter((m) => m === 'NAR_INTERIOR').length;

  const sceneScore = baseSceneAudit.compositeScore;

  // M_dlg
  let dialogueScore = 78.0;
  const K = turnLens.length;
  let meanTurn = 0;
  let turnCV = 0;
  if (K > 0) {
    meanTurn = turnLens.reduce((a, b) => a + b, 0) / K;
    turnCV = meanTurn > 0 ? std(turnLens) / meanTurn : 0;
    const clashRate = clashTurns / K;
    const beatRate = beatTurns / K;
    const baseClash = 54 + 38 * Math.min(1, clashRate / 0.72);
    const cadenceBonus =
      (meanTurn <= 44 ? 5.5 : meanTurn > 68 ? -(meanTurn - 68) * 0.28 : 0) +
      (K >= 3 && turnCV >= 0.48 ? Math.min(7.5, (turnCV - 0.48) * 18) : 0);
    const beatBonus = (beatRate - 0.45) * 14;
    const bloatPenalty =
      messengerTurns * 6.5 + longMonologueTurns * 4.2 + symmetricLongPairs * 3.8;
    dialogueScore = Math.max(
      15,
      Math.min(98, Math.round((baseClash + cadenceBonus + beatBonus - bloatPenalty) * 10) / 10)
    );
  }

  // M_nar
  let curLoreRun = 0;
  let maxLoreRun = 0;
  let hiLoreStalls = 0;
  let propLores = 0;
  let overHits = 0;
  let recapHits = 0;
  for (let i = 0; i < modes.length; i++) {
    if (modes[i] === 'NAR_LORE') {
      curLoreRun++;
      if (curLoreRun > maxLoreRun) maxLoreRun = curLoreRun;
      if (threats[i]! >= 1.45) hiLoreStalls++;
      if (propHookedLores[i]) propLores++;
    } else {
      curLoreRun = 0;
    }
    if (overExplains[i]) overHits++;
    if (recaps[i]) recapHits++;
  }
  let narRaw = 84.0;
  if (cTrans >= 1 && cTrans <= 2) narRaw += 3.5;
  if (cTrans >= 4) narRaw -= (cTrans - 3) * 5.0;
  narRaw += Math.min(6.0, propLores * 2.5);
  if (maxLoreRun >= 3) narRaw -= (maxLoreRun - 2) * 6.5;
  narRaw -= hiLoreStalls * 7.5 + overHits * 4.5 + recapHits * 9.5;
  const narrationScore = Math.max(15, Math.min(98, Math.round(narRaw * 10) / 10));

  // R_pacing
  const velStd = std(velocities);
  let modeSwitches = 0;
  let curFlat = 0;
  let maxFlat = 0;
  let phaseInv = 0;
  for (let i = 0; i < modes.length; i++) {
    if (i > 0 && modes[i] !== modes[i - 1]) modeSwitches++;
    if (modes[i] === 'DIALOGUE' && !reactionBeats[i]) {
      curFlat++;
      if (curFlat > maxFlat) maxFlat = curFlat;
    } else {
      curFlat = 0;
    }
    if (threats[i]! >= 1.6 && (modes[i] === 'NAR_LORE' || recaps[i])) phaseInv++;
  }
  const switchesPer10 = (modeSwitches * 10) / N;
  let pacingRaw = 82.0;
  if (velStd >= 0.34) pacingRaw += Math.min(8.5, (velStd - 0.34) * 18);
  else pacingRaw -= (0.34 - velStd) * 32;
  if (switchesPer10 >= 2.2 && switchesPer10 <= 6.2) pacingRaw += 4.5;
  else if (switchesPer10 < 1.6) pacingRaw -= (1.6 - switchesPer10) * 9;
  if (maxFlat >= 7) pacingRaw -= Math.min(18, (maxFlat - 6) * 2.1);
  if (baseSceneAudit.telemetry.hostileFreezeMaxGap >= 8) {
    pacingRaw -= Math.min(15, (baseSceneAudit.telemetry.hostileFreezeMaxGap - 7) * 1.1);
  }
  pacingRaw -= phaseInv * 6.0 + recapHits * 7.0;
  if (baseSceneAudit.telemetry.jumpAdverbPer1k > 0.3) {
    pacingRaw -= Math.min(10, (baseSceneAudit.telemetry.jumpAdverbPer1k - 0.3) * 4.5);
  }
  const dlgRatio = cDlg / N;
  if (dlgRatio >= 0.35 && dialogueScore < 74) {
    pacingRaw -= dlgRatio * (74 - dialogueScore) * 0.62;
  }
  if (baseSceneAudit.telemetry.containerShifts >= 3) {
    pacingRaw -= (baseSceneAudit.telemetry.containerShifts - 2) * 5.5;
  }
  const pacingScore = Math.max(15, Math.min(98, Math.round(pacingRaw * 10) / 10));

  const dlgWeight = K > 0 ? Math.min(0.32, Math.max(0.12, (cDlg / N) * 0.75)) : 0.05;
  const narWeight = 0.16;
  const pacWeight = 0.24;
  const scnWeight = 1.0 - dlgWeight - narWeight - pacWeight;
  const overallScore =
    Math.round(
      (scnWeight * sceneScore +
        dlgWeight * dialogueScore +
        narWeight * narrationScore +
        pacWeight * pacingScore) *
        10
    ) / 10;

  return {
    secId,
    title,
    chars: graph.charCount ?? 0,
    primaryPov,
    interiorHolderCount: interiorHolders.length,
    sceneAudit: baseSceneAudit,
    modeSharePct: {
      scene: Math.round((cScene * 100) / N),
      dialogue: Math.round((cDlg * 100) / N),
      narration: Math.round(((cTrans + cLore + cInt) * 100) / N),
    },
    sceneScore,
    dialogueScore,
    narrationScore,
    pacingScore,
    overallScore,
    dlgMeanChars: Math.round(meanTurn),
    dlgCV: Math.round(turnCV * 100) / 100,
    dlgClashPct: K > 0 ? Math.round((clashTurns * 100) / K) : 0,
    dlgBeatPct: K > 0 ? Math.round((beatTurns * 100) / K) : 0,
    dlgTurns: K,
    velStd: Math.round(velStd * 100) / 100,
    switchesPer10: Math.round(switchesPer10 * 10) / 10,
  };
}

// ============================================================================
// 章节解析、~2600字自然场景切分与宏观语料指纹统计
// ============================================================================
interface ParsedChapter {
  bookId: string;
  bookTitle: string;
  chIndex: number;
  heading: string;
  paras: string[];
  charCount: number;
}

function parseJinYongBook(bookId: string, bookTitle: string, filePath: string): ParsedChapter[] {
  const txt = readFileSync(filePath, 'utf8');
  const rawLines = txt.split(/\r?\n/);
  const chapters: ParsedChapter[] = [];
  const headRx = /^(第[一二三四五六七八九十百零\d]+[章回]|[一二三四五六七八九十百]+[\s\u3000、]+)[^\r\n]{0,28}$/;
  const stopRx = /^(?:（全书完）|\(全书完\)|附录|后记)/;

  let cur: ParsedChapter | null = null;
  for (const rawLine of rawLines) {
    const l = rawLine.trim();
    if (!l) continue;
    if (cur && stopRx.test(l)) {
      break;
    }
    if (l.length <= 32 && headRx.test(l)) {
      cur = {
        bookId,
        bookTitle,
        chIndex: chapters.length + 1,
        heading: l.replace(/\s+/g, ' '),
        paras: [],
        charCount: 0,
      };
      chapters.push(cur);
      continue;
    }
    if (cur) {
      if (/^☆|^----/.test(l)) continue;
      cur.paras.push(l);
      cur.charCount += l.replace(/\s+/g, '').length;
    }
  }
  return chapters;
}

// 按自然段与时间跳切点切分为 ~2,600 字同尺度场景单元（对齐《河岳》每节 ~2,500 字）
function sliceChapterIntoNaturalScenes(paras: string[], targetChars = 2600): string[] {
  const chunks: string[][] = [];
  let buf: string[] = [];
  let bufChars = 0;

  for (const p of paras) {
    const pLen = p.replace(/\s+/g, '').length;
    const isNaturalCut = TEMPORAL_CUT_RE.test(p);
    if ((bufChars >= 1650 && isNaturalCut) || bufChars + pLen > targetChars + 350) {
      if (buf.length > 0) {
        chunks.push(buf);
        buf = [];
        bufChars = 0;
      }
    }
    buf.push(p);
    bufChars += pLen;
  }
  if (buf.length > 0) {
    if (bufChars < 1150 && chunks.length > 0) {
      chunks[chunks.length - 1]!.push(...buf);
    } else {
      chunks.push(buf);
    }
  }
  return chunks.map((ps) => ps.join('\n\n'));
}

interface MacroStyleTelemetry {
  label: string;
  totalChars: number;
  avgParaChars: number;
  pureDialogParaPct: number;
  avgSentChars: number;
  commaPer1k: number;
  semicolonPer10k: number;
  // 切镜虚词四档速度谱 (每万字)
  danJianPer10k: number; // 但见/但听 (0.50 慢速开阔环摇)
  queJianPer10k: number; // 却见/却听 (0.78 顿挫折返正反打)
  zhiJianPer10k: number; // 只见/只听 (1.00 中速平顺跟摇)
  huJianPer10k: number; // 忽见/忽听/猛见/猛听 (2.05 极速抢切打断)
  // 时间突变副词对比 (每万字)
  zhouRanDouRanPer10k: number; // 骤然/陡然 (现代AI/新派高频词)
  tuRanHuRanDengShiPer10k: number; // 突然/忽然/登时/蓦地 (金庸原著主力瞬态词)
  yuanLaiPer10k: number; // 「原来」事后补叙密度
  // 微观物理一致性违例率 (每万字)
  narExclamPer10k: number;
  acousticConflictPer10k: number;
  prosodyConflictPer10k: number;
  freezeFrameCaptionPer10k: number;
}

function measureMacroFingerprint(label: string, allParas: string[]): MacroStyleTelemetry {
  let totalChars = 0;
  let pureDlgParas = 0;
  let totalSentLen = 0;
  let totalSents = 0;
  let commas = 0;
  let semis = 0;
  let danJian = 0;
  let queJian = 0;
  let zhiJian = 0;
  let huJian = 0;
  let zhouDou = 0;
  let tuHuDeng = 0;
  let yuanLai = 0;
  let narExclam = 0;
  let acousticConf = 0;
  let prosodyConf = 0;
  let freezeCap = 0;

  for (const p of allParas) {
    const cleanLen = p.replace(/\s+/g, '').length;
    totalChars += cleanLen;
    if (/^(?:「[^」]+」|“[^”]+”)$/.test(p)) pureDlgParas++;
    commas += (p.match(/，/g) ?? []).length;
    semis += (p.match(/；/g) ?? []).length;

    for (const s of p.split(/[。！？!?]+/)) {
      const sl = s.replace(/\s+/g, '').length;
      if (sl > 0) {
        totalSentLen += sl;
        totalSents++;
      }
    }

    const narOnly = p.replace(/「[^」]*」|“[^”]*”/g, '');
    danJian += (narOnly.match(/但见|但听/g) ?? []).length;
    queJian += (narOnly.match(/却见|却听/g) ?? []).length;
    zhiJian += (narOnly.match(/只见|只听/g) ?? []).length;
    huJian += (narOnly.match(/忽见|忽听|猛见|猛听/g) ?? []).length;
    zhouDou += (narOnly.match(/骤然|陡然/g) ?? []).length;
    tuHuDeng += (narOnly.match(/突然|忽然|登时|蓦地/g) ?? []).length;
    yuanLai += (narOnly.match(/原来/g) ?? []).length;
    narExclam += (narOnly.match(/！|!/g) ?? []).length;

    const narKeepOno = p
      .replace(/[：:]「[^」]*」|[：:]“[^”]*”/g, '：〖DLG〗')
      .replace(/「[^」]{5,}」|“[^”]{5,}”/g, '〖DLG〗');
    for (const cl of narKeepOno.split(/[。！？；]/)) {
      if (
        /(?:慢吞吞|缓缓|慢慢|轻轻|悄无声息|无声|悄然|静静)[^，]{0,10}(?:[「“]?(?:啪|砰|轰|哐啷|咔嚓|呛啷|当啷|哗啦)[」”]?(?:地|的一声)|一声巨响)/.test(
          cl
        ) ||
        /[「“]?啪[」”]?(?:地|的一声)?[^，]{0,8}(?:合上|翻开|放下)[^，]{0,8}(?:书|卷|册|经)/.test(cl)
      ) {
        acousticConf++;
      }
    }
    if (
      /(?:瞥|看|扫|望)了?一眼[^，。〖〗]{7,24}的[\u4e00-\u9fff]{1,6}|犹自轻晃|犹自嗡嗡|仍在嗡嗡/.test(
        narKeepOno
      )
    ) {
      freezeCap++;
    }
    for (const tm of p.matchAll(
      /((?:淡淡|平淡|平静|低声|轻声|柔声|温言|缓声|随口|慢吞吞|脆声|压低嗓子|压低嗓音|压低声)[^，。：「”]{0,8}道)[：:][「“]([^」”]+)[」”]/g
    )) {
      const tag = tm[1] ?? '';
      const q = tm[2] ?? '';
      const exclams = (q.match(/！|!/g) ?? []).length;
      const isCalm = /淡淡|平淡|平静|温言|缓声|随口|慢吞吞/.test(tag);
      if ((isCalm && exclams >= 1) || (!isCalm && exclams >= 2)) {
        prosodyConf++;
      }
    }
  }

  const w10k = Math.max(0.1, totalChars / 10000);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const r2 = (x: number) => Math.round(x * 100) / 100;

  return {
    label,
    totalChars,
    avgParaChars: r1(totalChars / Math.max(1, allParas.length)),
    pureDialogParaPct: r2((pureDlgParas * 100) / Math.max(1, allParas.length)),
    avgSentChars: r1(totalSentLen / Math.max(1, totalSents)),
    commaPer1k: r1((commas * 1000) / Math.max(1, totalChars)),
    semicolonPer10k: r2(semis / w10k),
    danJianPer10k: r2(danJian / w10k),
    queJianPer10k: r2(queJian / w10k),
    zhiJianPer10k: r2(zhiJian / w10k),
    huJianPer10k: r2(huJian / w10k),
    zhouRanDouRanPer10k: r2(zhouDou / w10k),
    tuRanHuRanDengShiPer10k: r2(tuHuDeng / w10k),
    yuanLaiPer10k: r2(yuanLai / w10k),
    narExclamPer10k: r2(narExclam / w10k),
    acousticConflictPer10k: r2(acousticConf / w10k),
    prosodyConflictPer10k: r2(prosodyConf / w10k),
    freezeFrameCaptionPer10k: r2(freezeCap / w10k),
  };
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const w = pos - lo;
  return Math.round(((sorted[lo]! * (1 - w) + sorted[hi]! * w)) * 100) / 100;
}

if (import.meta.main) {
  const corpusDir =
    '/root/.gemini/antigravity/brain/ee238842-392a-44b9-9ca2-adcc8a5f3479/scratch/jinyong_corpus';
  const root = resolve(import.meta.dir, '..');

  const BOOKS = [
    { id: 'shediao', title: '射雕英雄传', file: 'shediao.txt', iconic: [1, 2, 16] },
    { id: 'shendiao', title: '神雕侠侣', file: 'shendiao.txt', iconic: [1, 14, 33] },
    { id: 'yitian', title: '倚天屠龙记', file: 'yitian.txt', iconic: [1, 3, 21] },
    { id: 'tianlong', title: '天龙八部', file: 'tianlong.txt', iconic: [14, 15, 42] },
    { id: 'xiaoao', title: '笑傲江湖', file: 'xiaoao.txt', iconic: [1, 4, 14] },
  ];

  const allJySections: UniversalSectionEval[] = [];
  const allJyParas: string[] = [];
  const bookSummaries: Array<Record<string, unknown>> = [];
  const iconicChapterRows: Array<Record<string, unknown>> = [];
  const chapterArcDeltas: number[] = [];
  const chapterPovCounts: number[] = [];

  console.log(
    '=== 金庸五部经典原著（210回 · ~525万字）v5 场景工作区 + 镜头切镜谱 + 三模态节奏引擎全量实测 ===\n'
  );

  for (const b of BOOKS) {
    const fp = join(corpusDir, b.file);
    if (!existsSync(fp)) {
      console.error(`Missing ${fp}`);
      process.exit(1);
    }
    const chapters = parseJinYongBook(b.id, b.title, fp);
    const bookParas: string[] = [];
    const bookSections: UniversalSectionEval[] = [];

    for (const ch of chapters) {
      bookParas.push(...ch.paras);
      allJyParas.push(...ch.paras);
      const chText = ch.paras.join('\n');
      const chChars = discoverChapterCharacters(chText);
      const { interiorHolders: chInterior } = analyzeSectionPov(chText, chChars);
      chapterPovCounts.push(chInterior.length);

      const slices = sliceChapterIntoNaturalScenes(ch.paras, 2600);
      const chEvals: UniversalSectionEval[] = [];
      for (let idx = 0; idx < slices.length; idx++) {
        const secId = `${b.id}-ch${String(ch.chIndex).padStart(2, '0')}-s${String(idx + 1).padStart(2, '0')}`;
        const ev = evaluateUniversalSection(secId, ch.heading, slices[idx]!, chChars);
        chEvals.push(ev);
        bookSections.push(ev);
        allJySections.push(ev);
      }

      if (chEvals.length >= 3) {
        const splitIdx = Math.max(1, Math.floor(chEvals.length * 0.6));
        const earlyP =
          chEvals.slice(0, splitIdx).reduce((s, x) => s + x.pacingScore, 0) / splitIdx;
        const lateP =
          chEvals.slice(splitIdx).reduce((s, x) => s + x.pacingScore, 0) /
          (chEvals.length - splitIdx);
        chapterArcDeltas.push(lateP - earlyP);
      }

      if (b.iconic.includes(ch.chIndex)) {
        const avg = (fn: (x: UniversalSectionEval) => number) =>
          Math.round((chEvals.reduce((s, x) => s + fn(x), 0) / chEvals.length) * 10) / 10;
        const splitIdx = Math.max(1, Math.floor(chEvals.length * 0.6));
        const earlyP =
          Math.round(
            (chEvals.slice(0, splitIdx).reduce((s, x) => s + x.pacingScore, 0) / splitIdx) * 10
          ) / 10;
        const lateP =
          Math.round(
            (chEvals.slice(splitIdx).reduce((s, x) => s + x.pacingScore, 0) /
              Math.max(1, chEvals.length - splitIdx)) *
              10
          ) / 10;
        iconicChapterRows.push({
          book: b.title,
          chIndex: ch.chIndex,
          heading: ch.heading,
          chars: ch.charCount,
          scenes: chEvals.length,
          povCount: chInterior.length,
          camPct: avg((x) => x.sceneAudit.telemetry.camWorkspacePct),
          dlgPct: avg((x) => x.sceneAudit.telemetry.dlgWorkspacePct),
          bgPct: avg((x) => x.sceneAudit.telemetry.bgWorkspacePct),
          staticPct: avg((x) => x.sceneAudit.telemetry.staticShotPct),
          blackoutPct: avg((x) => x.sceneAudit.telemetry.spatialBlackoutRate),
          unpinnedMax: avg((x) => x.sceneAudit.telemetry.maxUnpinnedAbstractChunks),
          dlgMean: avg((x) => x.dlgMeanChars),
          dlgCV: Math.round((chEvals.reduce((s, x) => s + x.dlgCV, 0) / chEvals.length) * 100) / 100,
          clashPct: avg((x) => x.dlgClashPct),
          S: avg((x) => x.sceneScore),
          D: avg((x) => x.dialogueScore),
          N: avg((x) => x.narrationScore),
          P: avg((x) => x.pacingScore),
          arc: `${earlyP}->${lateP}`,
          overall: avg((x) => x.overallScore),
        });
      }
    }

    const macro = measureMacroFingerprint(b.title, bookParas);
    const avg = (fn: (x: UniversalSectionEval) => number) =>
      Math.round((bookSections.reduce((s, x) => s + fn(x), 0) / bookSections.length) * 10) / 10;

    bookSummaries.push({
      book: b.title,
      chapters: chapters.length,
      scenes: bookSections.length,
      macro,
      camPct: avg((x) => x.sceneAudit.telemetry.camWorkspacePct),
      dlgPct: avg((x) => x.sceneAudit.telemetry.dlgWorkspacePct),
      bgPct: avg((x) => x.sceneAudit.telemetry.bgWorkspacePct),
      staticPct: avg((x) => x.sceneAudit.telemetry.staticShotPct),
      dynamicPct: avg((x) => x.sceneAudit.telemetry.dynamicShotPct),
      blackoutPct: avg((x) => x.sceneAudit.telemetry.spatialBlackoutRate),
      unpinnedMax: avg((x) => x.sceneAudit.telemetry.maxUnpinnedAbstractChunks),
      icebergFluxPct: avg((x) => x.sceneAudit.telemetry.boundaryFluxPct),
      cutShocksPerScene:
        Math.round(
          (bookSections.reduce((s, x) => s + x.sceneAudit.telemetry.syntacticCutShocks, 0) /
            bookSections.length) *
            100
        ) / 100,
      dlgMean: avg((x) => x.dlgMeanChars),
      dlgCV:
        Math.round((bookSections.reduce((s, x) => s + x.dlgCV, 0) / bookSections.length) * 100) /
        100,
      clashPct: avg((x) => x.dlgClashPct),
      S: avg((x) => x.sceneScore),
      D: avg((x) => x.dialogueScore),
      N: avg((x) => x.narrationScore),
      P: avg((x) => x.pacingScore),
      overall: avg((x) => x.overallScore),
    });
  }

  // 对《河岳正气歌》前六回 30 节（v5 修缮后现稿）跑同一套通用编译器
  const heyueParas: string[] = [];
  const heyueSections: UniversalSectionEval[] = [];
  const heyueArcDeltas: number[] = [];
  for (let ch = 1; ch <= 6; ch++) {
    const chTexts: string[] = [];
    for (let s = 1; s <= 5; s++) {
      const raw = readFileSync(join(root, `drafts/vol1/ch0${ch}-s0${s}.md`), 'utf8');
      chTexts.push(raw);
      for (const l of raw.split(/\r?\n/)) {
        const t = l.trim();
        if (t && !t.startsWith('#') && !/^(?:-\s*){3,}|(?:\*\s*){3,}$/.test(t)) heyueParas.push(t);
      }
    }
    const chChars = discoverChapterCharacters(chTexts.join('\n'));
    const chEvs: UniversalSectionEval[] = [];
    for (let s = 1; s <= 5; s++) {
      const ev = evaluateUniversalSection(`ch0${ch}-s0${s}`, `第0${ch}回s0${s}`, chTexts[s - 1]!, chChars);
      heyueSections.push(ev);
      chEvs.push(ev);
    }
    const earlyP = (chEvs[0]!.pacingScore + chEvs[1]!.pacingScore + chEvs[2]!.pacingScore) / 3;
    const lateP = (chEvs[3]!.pacingScore + chEvs[4]!.pacingScore) / 2;
    heyueArcDeltas.push(lateP - earlyP);
  }

  const jyTotalMacro = measureMacroFingerprint('金庸五书总计(210回)', allJyParas);
  const heyueMacro = measureMacroFingerprint('《河岳正气歌》前六回(v5)', heyueParas);

  // 打印一：五书总览表
  console.log('【表 1】金庸五部原著（210回 · 1,900+ 同尺度场景）vs《河岳正气歌》前六回 v5 模型得分总表');
  console.log(
    '书名                 | 回/场数  | 工作区(镜/话/背%) | 静/动镜% | 未锚块 | 黑屏% | 话轮(均/CV/锋%) | 场景S | 对话D | 旁白N | 节奏P | 耦合总分'
  );
  console.log(
    '---------------------|----------|-------------------|----------|--------|-------|-----------------|-------|-------|-------|-------|---------'
  );
  for (const bs of bookSummaries as Array<any>) {
    console.log(
      `${String(bs.book).padEnd(14)} | ${String(bs.chapters).padStart(2)}/${String(bs.scenes).padStart(4)} |     ${bs.camPct.toFixed(0)}/${bs.dlgPct.toFixed(0)}/${bs.bgPct.toFixed(0)}%     | ${bs.staticPct.toFixed(0)}/${bs.dynamicPct.toFixed(0)}%  |  ${bs.unpinnedMax.toFixed(1).padStart(4)}  | ${bs.blackoutPct.toFixed(1).padStart(4)}% |  ${String(Math.round(bs.dlgMean)).padStart(2)}字/${bs.dlgCV.toFixed(2)}/${String(Math.round(bs.clashPct)).padStart(2)}%  | ${bs.S.toFixed(1).padStart(5)} | ${bs.D.toFixed(1).padStart(5)} | ${bs.N.toFixed(1).padStart(5)} | ${bs.P.toFixed(1).padStart(5)} |  ${bs.overall.toFixed(1).padStart(5)}`
    );
  }
  const avgSec = (arr: UniversalSectionEval[], fn: (x: UniversalSectionEval) => number) =>
    arr.reduce((s, x) => s + fn(x), 0) / arr.length;
  console.log(
    `金庸五书全量均值     | 210/${allJySections.length} |     ${avgSec(allJySections, (x) => x.sceneAudit.telemetry.camWorkspacePct).toFixed(0)}/${avgSec(allJySections, (x) => x.sceneAudit.telemetry.dlgWorkspacePct).toFixed(0)}/${avgSec(allJySections, (x) => x.sceneAudit.telemetry.bgWorkspacePct).toFixed(0)}%     | ${avgSec(allJySections, (x) => x.sceneAudit.telemetry.staticShotPct).toFixed(0)}/${avgSec(allJySections, (x) => x.sceneAudit.telemetry.dynamicShotPct).toFixed(0)}%  |  ${avgSec(allJySections, (x) => x.sceneAudit.telemetry.maxUnpinnedAbstractChunks).toFixed(1).padStart(4)}  | ${avgSec(allJySections, (x) => x.sceneAudit.telemetry.spatialBlackoutRate).toFixed(1).padStart(4)}% |  ${String(Math.round(avgSec(allJySections, (x) => x.dlgMeanChars))).padStart(2)}字/${avgSec(allJySections, (x) => x.dlgCV).toFixed(2)}/${String(Math.round(avgSec(allJySections, (x) => x.dlgClashPct))).padStart(2)}%  | ${avgSec(allJySections, (x) => x.sceneScore).toFixed(1).padStart(5)} | ${avgSec(allJySections, (x) => x.dialogueScore).toFixed(1).padStart(5)} | ${avgSec(allJySections, (x) => x.narrationScore).toFixed(1).padStart(5)} | ${avgSec(allJySections, (x) => x.pacingScore).toFixed(1).padStart(5)} |  ${avgSec(allJySections, (x) => x.overallScore).toFixed(1).padStart(5)}`
  );
  console.log(
    `《河岳正气歌》Ch1-6  |  6/  30  |     ${avgSec(heyueSections, (x) => x.sceneAudit.telemetry.camWorkspacePct).toFixed(0)}/${avgSec(heyueSections, (x) => x.sceneAudit.telemetry.dlgWorkspacePct).toFixed(0)}/${avgSec(heyueSections, (x) => x.sceneAudit.telemetry.bgWorkspacePct).toFixed(0)}%     | ${avgSec(heyueSections, (x) => x.sceneAudit.telemetry.staticShotPct).toFixed(0)}/${avgSec(heyueSections, (x) => x.sceneAudit.telemetry.dynamicShotPct).toFixed(0)}%  |  ${avgSec(heyueSections, (x) => x.sceneAudit.telemetry.maxUnpinnedAbstractChunks).toFixed(1).padStart(4)}  | ${avgSec(heyueSections, (x) => x.sceneAudit.telemetry.spatialBlackoutRate).toFixed(1).padStart(4)}% |  ${String(Math.round(avgSec(heyueSections, (x) => x.dlgMeanChars))).padStart(2)}字/${avgSec(heyueSections, (x) => x.dlgCV).toFixed(2)}/${String(Math.round(avgSec(heyueSections, (x) => x.dlgClashPct))).padStart(2)}%  | ${avgSec(heyueSections, (x) => x.sceneScore).toFixed(1).padStart(5)} | ${avgSec(heyueSections, (x) => x.dialogueScore).toFixed(1).padStart(5)} | ${avgSec(heyueSections, (x) => x.narrationScore).toFixed(1).padStart(5)} | ${avgSec(heyueSections, (x) => x.pacingScore).toFixed(1).padStart(5)} |  ${avgSec(heyueSections, (x) => x.overallScore).toFixed(1).padStart(5)}`
  );

  // 打印二：切镜虚词四档体感快门谱与微观物理一致性对比
  console.log('\n【表 2】切镜虚词四档快门速度谱 & 瞬态副词 & 微观物理违例率（每万字频次实测）');
  console.log(
    '语料样本               | 字数    | 但见(0.5) | 却见(0.78) | 只见(1.0) | 忽见(2.05) | 骤然/陡然 | 突然/忽然/登时 | 原来 | 声动冲突 | 标签!冲突 | 帧总结定语'
  );
  console.log(
    '-----------------------|---------|-----------|------------|-----------|------------|-----------|----------------|------|----------|-----------|-----------'
  );
  const macros = [
    ...(bookSummaries as Array<any>).map((b) => b.macro as MacroStyleTelemetry),
    jyTotalMacro,
    heyueMacro,
  ];
  for (const m of macros) {
    console.log(
      `${m.label.padEnd(16)} | ${String(Math.round(m.totalChars / 10000) + '万').padStart(6)} |   ${m.danJianPer10k.toFixed(2).padStart(5)}   |   ${m.queJianPer10k.toFixed(2).padStart(6)}   |  ${m.zhiJianPer10k.toFixed(2).padStart(6)}   |   ${m.huJianPer10k.toFixed(2).padStart(6)}   |   ${m.zhouRanDouRanPer10k.toFixed(2).padStart(5)}   |     ${m.tuRanHuRanDengShiPer10k.toFixed(2).padStart(6)}     | ${m.yuanLaiPer10k.toFixed(1).padStart(4)} |   ${m.acousticConflictPer10k.toFixed(2)}   |   ${m.prosodyConflictPer10k.toFixed(2)}    |   ${m.freezeFrameCaptionPer10k.toFixed(2)}`
    );
  }

  // 打印三：15 个代表性经典原著回目逐回深剖
  console.log('\n【表 3】15 个金庸标志性经典回目深剖（群像酒馆 / 画外冰山 / 夜话讲古 / 文化闲笔 / 大战辩难）');
  console.log(
    '出处与回目                       | 字/场 | 限知人数 | 工作区(镜/话/背) | 未锚块 | 黑屏% | 话轮(均/CV) | 场景S | 对话D | 旁白N | 节奏P(前->尾) | 总分'
  );
  console.log(
    '---------------------------------|-------|----------|------------------|--------|-------|-------------|-------|-------|-------|---------------|------'
  );
  for (const r of iconicChapterRows as Array<any>) {
    const tag = `《${r.book.slice(0, 2)}》${r.heading}`.slice(0, 22);
    console.log(
      `${tag.padEnd(24)} | ${Math.round(r.chars / 1000)}k/${r.scenes} |    ${String(r.povCount).padStart(2)}人  |    ${r.camPct.toFixed(0)}/${r.dlgPct.toFixed(0)}/${r.bgPct.toFixed(0)}%    |  ${r.unpinnedMax.toFixed(1).padStart(4)}  | ${r.blackoutPct.toFixed(1).padStart(4)}% |  ${String(Math.round(r.dlgMean)).padStart(2)}字/${r.dlgCV.toFixed(2)}  | ${r.S.toFixed(1).padStart(5)} | ${r.D.toFixed(1).padStart(5)} | ${r.N.toFixed(1).padStart(5)} | ${r.P.toFixed(1).padStart(5)}(${r.arc}) | ${r.overall.toFixed(1)}`
    );
  }

  // 打印四：分位数区间（供沉淀入金庸 style 定量靶带）
  const dist = (fn: (x: UniversalSectionEval) => number) => {
    const arr = allJySections.map(fn).sort((a, b) => a - b);
    return {
      p10: quantile(arr, 0.1),
      p25: quantile(arr, 0.25),
      p50: quantile(arr, 0.5),
      p75: quantile(arr, 0.75),
      p90: quantile(arr, 0.9),
      mean: Math.round((arr.reduce((s, v) => s + v, 0) / arr.length) * 100) / 100,
    };
  };

  const quantilesSummary = {
    overallScore: dist((x) => x.overallScore),
    sceneScore: dist((x) => x.sceneScore),
    dialogueScore: dist((x) => x.dialogueScore),
    narrationScore: dist((x) => x.narrationScore),
    pacingScore: dist((x) => x.pacingScore),
    camWorkspacePct: dist((x) => x.sceneAudit.telemetry.camWorkspacePct),
    dlgWorkspacePct: dist((x) => x.sceneAudit.telemetry.dlgWorkspacePct),
    bgWorkspacePct: dist((x) => x.sceneAudit.telemetry.bgWorkspacePct),
    staticShotPct: dist((x) => x.sceneAudit.telemetry.staticShotPct),
    maxUnpinnedChunks: dist((x) => x.sceneAudit.telemetry.maxUnpinnedAbstractChunks),
    spatialBlackoutPct: dist((x) => x.sceneAudit.telemetry.spatialBlackoutRate),
    dlgMeanChars: dist((x) => x.dlgMeanChars),
    dlgCV: dist((x) => x.dlgCV),
    dlgClashPct: dist((x) => x.dlgClashPct),
    velStd: dist((x) => x.velStd),
    switchesPer10: dist((x) => x.switchesPer10),
    secInteriorPovs: dist((x) => x.interiorHolderCount),
    chapterArcDeltaMean:
      Math.round((chapterArcDeltas.reduce((a, b) => a + b, 0) / chapterArcDeltas.length) * 100) /
      100,
    chapterArcPositivePct:
      Math.round(
        (chapterArcDeltas.filter((d) => d >= -1.5).length * 1000) / chapterArcDeltas.length
      ) / 10,
    heyueArcDeltaMean:
      Math.round((heyueArcDeltas.reduce((a, b) => a + b, 0) / heyueArcDeltas.length) * 100) / 100,
    chapterPovMean:
      Math.round((chapterPovCounts.reduce((a, b) => a + b, 0) / chapterPovCounts.length) * 100) /
      100,
  };

  console.log('\n【表 4】金庸原著 1,900+ 场景单元核心分位数靶带 (P25 - 中位数 P50 - P75)');
  for (const [k, v] of Object.entries(quantilesSummary)) {
    if (typeof v === 'object' && v !== null && 'p50' in v) {
      console.log(
        `  ${k.padEnd(20)}: P25=${String(v.p25).padStart(6)} | P50=${String(v.p50).padStart(6)} | P75=${String(v.p75).padStart(6)} | Mean=${String(v.mean).padStart(6)} (P10=${v.p10}, P90=${v.p90})`
      );
    } else {
      console.log(`  ${k.padEnd(20)}: ${v}`);
    }
  }

  // 找出金庸原著中得分最高的 Top 8 场景与得分最低的 Bottom 6 场景，诚实剖析模型有效性与边界！
  const sortedSecs = [...allJySections].sort((a, b) => b.overallScore - a.overallScore);
  console.log('\n【表 5】金庸全量原著 Top 8 高分标杆场景 vs Bottom 6 低分场景（检验模型边界与盲区）');
  console.log('  --- Top 8 ---');
  for (const x of sortedSecs.slice(0, 8)) {
    console.log(
      `  [TOP] ${x.secId} (${x.title}) | 总=${x.overallScore} (S=${x.sceneScore} D=${x.dialogueScore} N=${x.narrationScore} P=${x.pacingScore}) | 镜/话/背=${x.sceneAudit.telemetry.camWorkspacePct}/${x.sceneAudit.telemetry.dlgWorkspacePct}/${x.sceneAudit.telemetry.bgWorkspacePct}%`
    );
  }
  console.log('  --- Bottom 6 ---');
  for (const x of sortedSecs.slice(-6)) {
    const vGates = [...new Set(x.sceneAudit.violations.map((v) => v.gate))].join(',');
    console.log(
      `  [LOW] ${x.secId} (${x.title}) | 总=${x.overallScore} (S=${x.sceneScore} D=${x.dialogueScore} N=${x.narrationScore} P=${x.pacingScore}) | 镜/话/背=${x.sceneAudit.telemetry.camWorkspacePct}/${x.sceneAudit.telemetry.dlgWorkspacePct}/${x.sceneAudit.telemetry.bgWorkspacePct}% | 未锚=${x.sceneAudit.telemetry.maxUnpinnedAbstractChunks} 黑屏=${x.sceneAudit.telemetry.spatialBlackoutRate}% | 门禁=${vGates}`
    );
  }

  const outJson =
    '/root/.gemini/antigravity/brain/ee238842-392a-44b9-9ca2-adcc8a5f3479/scratch/jinyong_v5_benchmark_results.json';
  writeFileSync(
    outJson,
    JSON.stringify(
      {
        bookSummaries,
        jyTotalMacro,
        heyueMacro,
        iconicChapterRows,
        quantilesSummary,
      },
      null,
      2
    )
  );
  console.log(`\nSaved full telemetry JSON to ${outJson}`);
}
