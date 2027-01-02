#!/usr/bin/env bun
/**
 * 《河岳正气歌》高阶武侠质感三探针深度审计脚本（脚本跨段特征投影降噪 95% + LLM 窄表红队比对）
 *
 * 专抓传统整章通读极易漏检的三类高阶金庸武侠质感内伤：
 *   Probe 1 — 跨场「物理做功 vs 战力阶位」防通胀探针 (`FEAT_TIER_INFLATION` / `POWER_SCALING_INVERSION`)
 *     脚本从全书按角色（含无名外貌标签杂兵如「鹰鼻番人」「红衣悍汉」）抽取两类句子拼成紧凑《单角色做功与战绩卡》：
 *       (a) 内劲与物理做功句（裂/碎/断+石/砖/木/桌/柱、一滴未洒/平平如镜/隔空/掌风/劲气/数百斤/梁灰簌簌）；
 *       (b) 实战交锋结果句（一招/三合/十余合 + 胜负生死与对手），自动贴上 3.0 分阶段战力阶位（无名护卫默认「三阶」）。
 *     LLM 对照硬公秤比对：三阶杂兵严禁使出隔脆器犁硬木而滴酒不洒的宗师微操；高手严禁无合理伤毒/伏击理由反常崩盘。
 *
 *   Probe 2 — 夺宝/追截「反事实路线与补锅时延」红队探针 (`ROUTE_GEOMETRY_ANOMALY` / `LATE_TACTICAL_JUSTIFICATION`)
 *     脚本从全书押运/夺宝/劫囚/截信/追杀章节投影四组硬字段：
 *       (1) 起点→偶遇点→终点（对照地理方位表）；(2) 出发→抵达×交通工具；
 *       (3) 猎手战力 vs 押运队 vs 终点坐镇者；(4) 读者生疑行号到正文解释行号的滞后跨度 ΔL（>50 行自动标红）。
 *     LLM 红队核验马速/路线几何（识破绕路送情报）与反事实最优策略/延迟补锅。
 *
 *   Probe 3 — 同行双人「尊卑主从与杂务分工」时序探针 (`COMPANION_ROLE_OSCILLATION`)
 *     脚本按回识别结伴同行双人组合，剃除全部景物/打斗/闲聊（降噪 >90%），只保留关系定调句与
 *     付账/背箱/撑伞/搀扶/点菜/盘查应答动作句，排成 6~18 行纯动作流水账。
 *     LLM 一眼揪出尊卑主宾倒置、付账权/撑伞权/搀扶方来回横跳与体能礼法倒挂。
 *
 * 用法：
 *   bun scripts/audit-wuxia-craft-deep.ts --self-test
 *   bun scripts/audit-wuxia-craft-deep.ts                                     # 离线全本 60 回特征投影 -> reports/wuxia-craft-deep-cards.json
 *   bun scripts/audit-wuxia-craft-deep.ts --llm [--fresh] [--probes 1,2,3]    # 并发 LLM 窄表红队终审 -> reports/wuxia-craft-deep-audit.{json,md}
 *   bun scripts/audit-wuxia-craft-deep.ts --llm --ch 1,2,9                    # 仅对指定回次运行 LLM 审校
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

export type ProbeId = 1 | 2 | 3;

export type CraftFlawCode =
  | 'FEAT_TIER_INFLATION'
  | 'POWER_SCALING_INVERSION'
  | 'ROUTE_GEOMETRY_ANOMALY'
  | 'LATE_TACTICAL_JUSTIFICATION'
  | 'COMPANION_ROLE_OSCILLATION';

export type PowerTier =
  | '一阶绝顶'
  | '二阶顶'
  | '二阶上'
  | '二阶中'
  | '二阶中下'
  | '二阶下'
  | '三阶'
  | '四阶刺客'
  | '非武人';

export interface SectionLine {
  vol: string;
  chapter: string; // ch01
  chNum: number;
  section: string; // s01
  file: string;
  line: number; // section-local 1-based line
  chLine: number; // chapter-contiguous 1-based prose line
  text: string;
}

export interface ChapterData {
  vol: string;
  chapter: string;
  chNum: number;
  title: string;
  totalLines: number;
  totalCjk: number;
  lines: SectionLine[];
  rawCombined: string;
}

export interface ProjectedLine {
  section: string;
  file: string;
  line: number;
  chLine: number;
  tag: string;
  text: string;
}

export interface FeatTierCard {
  card_id: string;
  chapter: string;
  chNum: number;
  entity_name: string;
  is_unnamed_extra: boolean;
  canonical_tier: PowerTier;
  tier_note: string;
  feat_lines: ProjectedLine[];
  outcome_lines: ProjectedLine[];
  offline_alerts: string[];
  denoising_pct: number;
}

export interface RouteTacticsCard {
  card_id: string;
  chapter: string;
  chNum: number;
  title: string;
  route_lines: ProjectedLine[];
  time_speed_lines: ProjectedLine[];
  combat_disparity_lines: ProjectedLine[];
  explanation_lines: ProjectedLine[];
  max_explanation_lag: number;
  offline_alerts: string[];
  denoising_pct: number;
}

export interface CompanionRoleCard {
  card_id: string;
  chapter: string;
  chNum: number;
  title: string;
  char_a: string;
  char_b: string;
  role_hint: string;
  action_lines: ProjectedLine[];
  denoising_pct: number;
}

export interface ProjectionBundle {
  generated_at: string;
  chapters_scanned: number;
  sections_scanned: number;
  total_cjk: number;
  probe1_cards: FeatTierCard[];
  probe2_cards: RouteTacticsCard[];
  probe3_cards: CompanionRoleCard[];
  stats: {
    probe1_avg_denoising_pct: number;
    probe2_avg_denoising_pct: number;
    probe3_avg_denoising_pct: number;
    probe1_offline_alerts: number;
    probe2_offline_alerts: number;
  };
}

export interface CraftFinding {
  probe: ProbeId;
  code: CraftFlawCode;
  severity: 'HIGH' | 'MED';
  chapter: string;
  chNum: number;
  card_id: string;
  target: string; // entity name / route chain / pair
  locations: string[]; // e.g. ["ch01-s02:L41", "ch01-s04:L29"]
  quotes: string[];
  reason: string;
  fix_suggestion: string;
  verified_quotes: number;
}

interface CacheEntry {
  batch_id: string;
  probe: ProbeId;
  findings: CraftFinding[];
  dropped_unverified: number;
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

// ==========================
// Config & Paths
// ==========================

const OUT_CARDS_JSON = 'reports/wuxia-craft-deep-cards.json';
const OUT_AUDIT_JSON = 'reports/wuxia-craft-deep-audit.json';
const OUT_AUDIT_MD = 'reports/wuxia-craft-deep-audit.md';
const CACHE_JSONL = 'reports/wuxia-craft-deep-cache.jsonl';

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Number(process.env.WUXIA_DEEP_CONCURRENCY || '18');

// ==========================
// 3.0 Canonical Power-Scaling Registry (strictly aligned with STORY_BIBLE 3.0 & 60-chapter arcs)
// ==========================

interface CharacterTierSpec {
  name: string;
  aliases: string[];
  tierByCh: (ch: number) => { tier: PowerTier; note: string };
}

export const CANONICAL_TIER_REGISTRY: CharacterTierSpec[] = [
  {
    name: '阿鲁浑',
    aliases: ['阿鲁浑大法师', '国师'],
    tierByCh: () => ({ tier: '一阶绝顶', note: '藏密大宗师，全书战力天花板之一' }),
  },
  {
    name: '沙无尘',
    aliases: ['皇城暗刀'],
    tierByCh: () => ({ tier: '一阶绝顶', note: '天下第一暗刀，全书战力天花板之一' }),
  },
  {
    name: '卫沧',
    aliases: ['卫老前辈', '卫前辈'],
    tierByCh: () => ({ tier: '一阶绝顶', note: '伏牛山隐世剑道大宗师，沧浪剑法传人' }),
  },
  {
    name: '周衡',
    aliases: ['顾衡', '顾少东', '顾兄'],
    tierByCh: (ch) => {
      if (ch <= 16) return { tier: '二阶下', note: 'Ch01-16初出云台，滑步巧剑见长，内力未深' };
      if (ch <= 34) return { tier: '二阶中下', note: 'Ch17-34历劫重伤游走，Ch32白马寺右腕碎骨' };
      if (ch <= 54) return { tier: '二阶顶', note: 'Ch35-54红枫谷改练左手沧浪剑大成，右腕不可负重' };
      return { tier: '一阶绝顶', note: 'Ch55-60破关大成，可与阿鲁浑/沙无尘决战（右腕仍残）' };
    },
  },
  {
    name: '严修明',
    aliases: ['严山长', '山长'],
    tierByCh: (ch) =>
      ch >= 33
        ? { tier: '二阶上', note: 'Ch32白马寺拼命折寿后内劲渐衰' }
        : { tier: '二阶顶', note: '云台书院山长，正宗名宿，掌剑双绝' },
  },
  {
    name: '无垢禅师',
    aliases: ['无垢方丈', '无垢'],
    tierByCh: () => ({ tier: '二阶顶', note: '大相国寺方丈，中原佛门顶尖宿老' }),
  },
  {
    name: '祁清岳',
    aliases: ['祁掌门'],
    tierByCh: () => ({ tier: '二阶顶', note: '嵩山派掌门，名门大宗宿老' }),
  },
  {
    name: '焦怀远',
    aliases: ['焦老前辈', '焦伯'],
    tierByCh: () => ({ tier: '二阶上', note: '焦山残腿老宿，单腿铁拐可与桑吉死战' }),
  },
  {
    name: '海山',
    aliases: ['怀宁王'],
    tierByCh: () => ({ tier: '二阶上', note: '北疆统帅亲王，悍勇猛将' }),
  },
  {
    name: '阿忽台',
    aliases: [],
    tierByCh: () => ({ tier: '二阶上', note: '朝堂猛将大内高手' }),
  },
  {
    name: '耿山',
    aliases: ['耿百户', '耿兄'],
    tierByCh: (ch) => {
      if (ch <= 26) return { tier: '二阶中下', note: 'Ch18-26真定翼百户，铁枪硬功凶猛' };
      return { tier: '二阶中', note: 'Ch27-57脱甲后稳居二阶中铁血霸枪，Ch43/52左臂有伤阶段' };
    },
  },
  {
    name: '贺重',
    aliases: ['贺老将军'],
    tierByCh: () => ({ tier: '二阶中', note: '宿将硬手' }),
  },
  {
    name: '崔伯谦',
    aliases: ['崔前辈', '崔先生'],
    tierByCh: () => ({ tier: '二阶中下', note: '江南正气盟舵主，寒梅快剑轻灵精妙，内力逊于桑吉' }),
  },
  {
    name: '桑吉',
    aliases: ['桑吉首座', '紫袍番僧'],
    tierByCh: () => ({ tier: '二阶中下', note: '功德寺藏密首座，大力金刚掌刚猛凌厉，内力略高于崔伯谦' }),
  },
  {
    name: '萧铁衣',
    aliases: ['萧副领'],
    tierByCh: () => ({ tier: '二阶中下', note: '云都赤副领，双铁锏刚猛外家高手' }),
  },
  {
    name: '沈荇',
    aliases: ['沈姑娘', '荇儿', '顾娘子'],
    tierByCh: (ch) =>
      ch <= 34
        ? { tier: '三阶', note: 'Ch02-34东山少主，三阶上近二阶下，两尺半《清波刀》奇门轻巧' }
        : { tier: '二阶下', note: 'Ch35-60历练进境至二阶下，仍以灵巧身法快刀为主，非刚猛内功路数' },
  },
  {
    name: '巴图',
    aliases: ['燕帖木儿'],
    tierByCh: () => ({ tier: '二阶下', note: '怯薛悍将，四尺重马刀刚猛劈砍' }),
  },
  {
    name: '祝烈',
    aliases: ['祝寨主', '祝舵主'],
    tierByCh: () => ({ tier: '二阶下', note: '太湖东山寨主，水战刚猛硬功' }),
  },
  {
    name: '陈不归',
    aliases: ['陈道长', '老道'],
    tierByCh: () => ({ tier: '二阶下', note: '全真游方道人，轻功奇门为主，不擅蛮力硬拼' }),
  },
  {
    name: '郝振山',
    aliases: [],
    tierByCh: () => ({ tier: '二阶下', note: '地方悍将/恶霸硬手' }),
  },
  {
    name: '戚猛',
    aliases: [],
    tierByCh: () => ({ tier: '二阶下', note: '官军悍将' }),
  },
  {
    name: '宋致远',
    aliases: ['大师兄', '守矩'],
    tierByCh: () => ({ tier: '三阶', note: '云台大弟子，中规中矩剑法，三阶上' }),
  },
  {
    name: '明觉',
    aliases: ['明觉和尚', '大和尚'],
    tierByCh: () => ({ tier: '三阶', note: '少林出身粗豪僧人，三阶上外家拳棍' }),
  },
  {
    name: '樊轻舟',
    aliases: ['樊兄', '樊公子'],
    tierByCh: () => ({ tier: '三阶', note: '轻功机智折扇点穴，三阶轻巧路数，非硬功' }),
  },
  {
    name: '阿兰',
    aliases: [],
    tierByCh: () => ({ tier: '三阶', note: '女护卫/机警女侠，三阶' }),
  },
  {
    name: '阿思兰',
    aliases: [],
    tierByCh: () => ({ tier: '三阶', note: '蒙古义士军汉，三阶上骑射硬功' }),
  },
  {
    name: '李孟',
    aliases: [],
    tierByCh: () => ({ tier: '三阶', note: '仁宗幕府谋士，略通防身，偏文人' }),
  },
  {
    name: '严筠',
    aliases: ['严师妹'],
    tierByCh: () => ({ tier: '三阶', note: '云台女弟子，三阶中下' }),
  },
  {
    name: '赵元朗',
    aliases: ['六师弟', '小师弟', '元朗'],
    tierByCh: () => ({ tier: '三阶', note: '云台六师弟，三阶中' }),
  },
  {
    name: '王奎',
    aliases: [],
    tierByCh: () => ({ tier: '三阶', note: '真定翼军卒头目，三阶军阵硬功' }),
  },
  {
    name: '常大川',
    aliases: [],
    tierByCh: () => ({ tier: '三阶', note: '真定翼老卒，三阶军汉' }),
  },
  {
    name: '韩青槐',
    aliases: ['苏合'],
    tierByCh: () => ({ tier: '四阶刺客', note: '安西王府暗卫，轻功与近身毒刃见长，正面硬功远逊二阶猛将' }),
  },
  {
    name: '乌斯曼',
    aliases: ['蜡黄瘦汉'],
    tierByCh: () => ({ tier: '四阶刺客', note: '西域用毒细作，正面拼力三阶以下' }),
  },
  {
    name: '林子敬',
    aliases: ['林先生', '子敬'],
    tierByCh: (ch) =>
      ch >= 39
        ? { tier: '非武人', note: '江南儒生无内功，Ch39后右腕废' }
        : { tier: '非武人', note: '江南青衫书生，全无武功内力' },
  },
  {
    name: '吕延年',
    aliases: ['吕先生'],
    tierByCh: () => ({ tier: '非武人', note: '六十岁病弱老儒，全无武功' }),
  },
  {
    name: '郑思肖',
    aliases: ['郑所南', '所南先生'],
    tierByCh: () => ({ tier: '非武人', note: '宋遗民画兰老儒，全无武功' }),
  },
  {
    name: '高承业',
    aliases: ['高总管', '高大人'],
    tierByCh: () => ({ tier: '非武人', note: '元廷文官权臣，无武功' }),
  },
  {
    name: '白景文',
    aliases: ['白主事', '白大人'],
    tierByCh: () => ({ tier: '非武人', note: '大都外馆文官贪吏，无武功' }),
  },
  {
    name: '马合木',
    aliases: ['马掌柜'],
    tierByCh: () => ({ tier: '非武人', note: '色目富商，无高深武功' }),
  },
  {
    name: '陆清商',
    aliases: ['陆大夫', '陆先生'],
    tierByCh: () => ({ tier: '非武人', note: '红枫谷医痴奇人，通药理琴律，非武林斗将' }),
  },
  {
    name: '薛素娘',
    aliases: ['叶夫人'],
    tierByCh: () => ({ tier: '三阶', note: '老辈女眷，略通防身医理' }),
  },
  {
    name: '裴铮',
    aliases: ['裴前辈'],
    tierByCh: () => ({ tier: '非武人', note: '平阳黑坑重伤垂死老囚，昔年好手今已残废' }),
  },
  {
    name: '白条儿',
    aliases: [],
    tierByCh: () => ({ tier: '非武人', note: '市井机灵脚夫/眼线，无内功' }),
  },
  {
    name: '阿贵',
    aliases: ['阿贵哥'],
    tierByCh: () => ({ tier: '非武人', note: '普通船工恶少，无内功' }),
  },
  {
    name: '石祖进',
    aliases: ['祖进', '瘦和尚'],
    tierByCh: () => ({ tier: '非武人', note: '承天/功德寺杂役瘦和尚，无高深武功' }),
  },
  {
    name: '陆大娘',
    aliases: [],
    tierByCh: () => ({ tier: '三阶', note: '太湖东山老船娘，善使水战船篙，非内家高手' }),
  },
  {
    name: '杜松年',
    aliases: ['二师兄', '松年'],
    tierByCh: () => ({ tier: '三阶', note: '云台二师兄，三阶中上' }),
  },
  {
    name: '萨都',
    aliases: ['萨老爷'],
    tierByCh: () => ({ tier: '非武人', note: '京城纨绔勋贵子弟，无武功' }),
  },
  {
    name: '冯守拙',
    aliases: [],
    tierByCh: () => ({ tier: '非武人', note: '书生幕僚，无武功' }),
  },
];

// Unnamed epithet-extra detector (matches recurring unnamed thugs/guards/monks)
const EPITHET_EXTRA_RE =
  /(?:鹰鼻|三角眼|刀疤|独眼|红衣|紫袍|黑衣|灰衣|瘦高|高瘦|矮胖|络腮胡|白面|马脸|阔脸|疤面|秃顶|光头|断指|铁掌|黄衣|青衣|赭袍|灰袍)(?:番人|番卫|番僧|和尚|汉子|壮汉|悍汉|护院|寺兵|头目|头领|首领|死士|刀手|弩手|校尉|百户|管事|武僧|老僧|镖师|押差|官差)/g;

const GENERIC_EXTRA_RE =
  /(?:领头|为首|居中|那名|一名|两个|数名|几名)(?:番人|番卫|番僧|寺兵|护院|死士|刀手|弩手|校尉|悍卒|兵卒|差役|恶霸|打手|帮众|押差)/g;

// ==========================
// Regex Feature Detectors
// ==========================

// Probe 1: Physical / Qi Feats & Combat Outcomes
const FEAT_STRUCTURAL_RE =
  /(?:裂开|震裂|劈裂|砸裂|震碎|粉碎|震断|崩断|崩碎|劈断|削断|拍碎|砸塌|震塌|犁出|抠出|深缝|深坑|裂纹|裂缝|木屑|石屑|碎石|碎瓷|梁灰|积灰)[^。！？]{0,18}(?:石|砖|青石|石碑|石柱|木桌|榆木|桌角|案几|梁|柱|瓦|墙|门板|地砖|酒碗|茶盏|铁|石栏|石阶|板凳)|(?:石碑|石柱|青石|青砖|榆木|木桌|桌角|厚桌|梁柱|房梁|门板|石阶|地砖|石栏|茶盏|酒碗|瓷碗|陶碗|铁锁|铁链|铁栏)[^。！？]{0,20}(?:裂开|裂出|震裂|震碎|砸裂|劈断|崩飞|粉碎|深缝|深沟|深凹|震塌|落灰|积灰|簌簌)/;

const FEAT_DELICATE_QI_RE =
  /一滴未洒|滴酒未洒|平平如镜|水纹不惊|纹丝不晃|隔空|隔着[^，。]{1,8}(?:震|拍|透|裂)|无风自鼓|掌风[^，。]{0,10}(?:扫|震|掀|碎|断)|剑气[^，。]{0,10}(?:裂|断|碎|掀)|劲气[^，。]{0,10}(?:透|震|裂|炸)|真气[^，。]{0,10}(?:逼|震|冲|透)|数百斤|千斤|单手[^，。]{0,10}(?:按稳|提起|拎起|掀翻|举起)|房梁积灰[^，。]{0,6}簌簌|整条[^，。]{1,4}臂[^，。]{0,6}(?:软垂|发麻|脱臼|震断)/;

const OUTCOME_COMBAT_RE =
  /(?:一招|一剑|一刀|一枪|一掌|两招|三招|三合|五招|十合|十余合|二十合|数十合|百余合|未过三招|一个照面|照面之间|弹指间|不消三合|才交三招|只一合)[^。！？]{0,36}(?:秒|斩|劈翻|挑飞|震飞|击倒|放倒|格飞|卸掉|削断|削破|刺穿|倒地|吐血|身死|毙命|重伤|败退|狼狈|不敌|接不住|退了|震退|跌坐|夺下|挑落)|(?:连败|力战|独斗|硬接|接住|硬抗|死战|逼退|击毙|格杀|挑翻)[^。！？]{0,24}(?:掌|招|合|剑|刀|枪|铁锏|大汉|番卫|寺兵|首座|副领|宗师|高手)/;

// Probe 2: Tactical Route / Speed / Disparity / Late Explanation
const TACTICAL_CHAPTER_TRIGGER_RE =
  /押运|押送|提走|护送|劫囚|夺匣|截杀|伏击|埋伏|追杀|追兵|摸进|夜探|潜入|绕道|绕路|铁匣|账册|死契|囚船|囚车|密信|铜印|秘宴|暗探|伏兵/;

const ROUTE_GEO_RE =
  /(?:太仓|盘门|娄门|葑门|胥门|阊门|功德寺|承天寺|东山|太湖|焦山|淮安|盱眙|归德|汴梁|怀州|云台|孟津|洛阳|白马寺|伏牛山|红枫谷|潼关|华山|朝阳峰|风陵渡|平阳|赤岩峡|真定|拒马河|平则门|大都|燕京|居庸关|外馆|西库)[^。！？]{0,24}(?:去|往|赶|赴|入|出|绕|抵|到|走|押|送|追|逃|藏|北上|南下|西去|东去)|(?:绕道|绕路|穿城|改道|改走|折向|借道|官道|驿道|水路|陆路|捷径|抄近路|城东|城西|城南|城北|城外|城中|郊外)/;

const TIME_SPEED_RE =
  /(?:前两夜|前夜|前日|昨夜|今晨|破晓|三日前|五日前|七八日前|半日|一夜|两天|两夜|三日|数日|连夜|赶了|走了|疾驰|奔行|快马|北方大马|健马|健骡|囚船|快船|急行|换马)[^。！？]{0,22}(?:百余里|百里|数十里|二百里|三百里|四百里|五百里|六百里|四更|五更|辰初|辰中|午时|未时|申时|傍晚|黄昏|入夜|才到|抵|赶到|提走|押进|出发|动身)|(?:百余里|百里|二百里|三百里|四百里|五百里|六百里)[^。！？]{0,18}(?:快马|骑马|步|船|半日|一日|两日|三日|数日|夜)/;

const COMBAT_DISPARITY_RE =
  /(?:一招|两招|三招|照面|弹指间|轻易|毫不费力)[^。！？]{0,24}(?:解决|毙命|放倒|斩|杀|击倒|削|刺死|夺)|(?:数十名|百余名|几十名|重兵|强弩|铁骑|大军|合围|围死|死士|埋伏|伏兵|守株待兔|龙潭虎穴|明知山有虎|独闯|硬闯)/;

const LATE_EXPLAIN_RE =
  /(?:原道|不料|没料|本来|原打算|原以为|之所以|只因|怪不得|难怪|竟拖到|才知|这才明白|早先|方才之所以|并非不想|若非|偏偏|无奈|只得|迫不得已)[^。！？]{4,40}/;

// Probe 3: Companion Hierarchy & Chores
const COMPANION_FRAMING_RE =
  /陪着|随行|护送|奉[^，。]{1,8}之命|主仆|主客|东道|表兄|表妹|随从|账房|少东|伙计|领路|带路|同路|结伴|同行|扮作|假扮|化名/;

const COMPANION_CHORE_RE =
  /结账|付钱|结清|付了|赏了|摸出[^，。]{0,8}(?:小钞|铜钱|碎银|银子|宝钞|碎钞)|递过[^，。]{0,6}(?:小钞|钞|银|钱)|书笈|竹箱|包袱|褡裢|行囊|背上|拎起|提着|扛着|撑伞|打伞|接伞|接过伞|油纸伞|油布伞|搀着|搀住|扶着|扶住|挽住|挽稳|背起|牵马|牵缰|喂马|刷马|点菜|叫了[^，。]{0,6}(?:酒|面|茶|饭|菜)|吩咐[^，。]{0,8}(?:伙计|跑堂|船家|车夫)|走罢|起程|住店|投宿|开房|路引|盘查|欠身|开箱|验看|端茶|斟酒|布菜/;

// ==========================
// Loaders & Utilities
// ==========================

function countCjk(s: string): number {
  return (s.match(/[\u4e00-\u9fff]/g) || []).length;
}

function normalizeForQuoteMatch(s: string): string {
  return s.replace(/[\s「」『』“”‘’"'，。！？；：、（）()【】《》—…·\-]/g, '');
}

/**
 * Verifies that an LLM-returned quote appears verbatim (allowing `……` / `...` ellipses) in the source prose.
 */
export function verifyQuoteInText(quote: string, sourceText: string): boolean {
  const cleaned = quote.trim();
  if (!cleaned) return false;
  const normSrc = normalizeForQuoteMatch(sourceText);
  const parts = cleaned
    .split(/……|\.\.\.|…/)
    .map((p) => normalizeForQuoteMatch(p))
    .filter((p) => p.length >= 5);
  if (parts.length === 0) {
    const whole = normalizeForQuoteMatch(cleaned);
    return whole.length >= 4 && normSrc.includes(whole);
  }
  return parts.every((p) => normSrc.includes(p));
}

export function loadAllChapters(): { chapters: ChapterData[]; sectionsScanned: number; totalCjk: number } {
  const chaptersMap = new Map<number, ChapterData>();
  let sectionsScanned = 0;
  let totalCjk = 0;

  for (let v = 1; v <= 5; v++) {
    const vol = `vol${v}`;
    const dir = `drafts/${vol}`;
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir)
      .filter((f) => /^ch\d{2}-s\d{2}\.md$/.test(f))
      .sort();

    for (const fname of files) {
      const m = fname.match(/^ch(\d{2})-(s\d{2})\.md$/);
      if (!m) continue;
      const chNum = Number(m[1]);
      const chapter = `ch${m[1]}`;
      const section = m[2]!;
      const filePath = `${dir}/${fname}`;
      const raw = readFileSync(filePath, 'utf8');
      sectionsScanned++;
      totalCjk += countCjk(raw);

      if (!chaptersMap.has(chNum)) {
        const heading =
          raw
            .split(/\r?\n/)
            .find((l) => l.startsWith('# '))
            ?.replace(/^#\s+/, '')
            .trim() || chapter;
        chaptersMap.set(chNum, {
          vol,
          chapter,
          chNum,
          title: heading,
          totalLines: 0,
          totalCjk: 0,
          lines: [],
          rawCombined: '',
        });
      }
      const chData = chaptersMap.get(chNum)!;
      chData.totalCjk += countCjk(raw);

      const rawLines = raw.split(/\r?\n/);
      for (let i = 0; i < rawLines.length; i++) {
        const text = (rawLines[i] ?? '').trim();
        if (!text || text.startsWith('#') || /^(?:-\s*){3,}|(?:\*\s*){3,}$/.test(text)) continue;
        chData.totalLines++;
        chData.lines.push({
          vol,
          chapter,
          chNum,
          section,
          file: filePath,
          line: i + 1,
          chLine: chData.totalLines,
          text,
        });
      }
    }
  }

  const chapters = [...chaptersMap.values()].sort((a, b) => a.chNum - b.chNum);
  for (const ch of chapters) {
    ch.rawCombined = ch.lines.map((l) => l.text).join('\n');
  }
  return { chapters, sectionsScanned, totalCjk };
}

export function resolveCharacterTier(name: string, chNum: number): { tier: PowerTier; note: string; isNamed: boolean } {
  for (const spec of CANONICAL_TIER_REGISTRY) {
    if (spec.name === name || spec.aliases.includes(name)) {
      const r = spec.tierByCh(chNum);
      return { ...r, isNamed: true };
    }
  }
  return { tier: '三阶', note: '无名外貌标签护卫/杂兵（默认三阶）', isNamed: false };
}

function findMentionedCharactersInText(text: string): string[] {
  const found: string[] = [];
  for (const spec of CANONICAL_TIER_REGISTRY) {
    if (text.includes(spec.name) || spec.aliases.some((a) => a.length >= 2 && text.includes(a))) {
      found.push(spec.name);
    }
  }
  return found;
}

function findMentionedExtrasInText(text: string): string[] {
  const set = new Set<string>();
  for (const m of text.matchAll(EPITHET_EXTRA_RE)) {
    const token = m[0];
    if (token === '紫袍番僧') continue; // alias of 桑吉
    if (token === '蜡黄瘦汉') continue; // alias of 乌斯曼
    set.add(token);
  }
  return [...set];
}

function clipText(t: string, max = 140): string {
  return t.length <= max ? t : t.slice(0, max) + '…';
}

// ==========================
// Probe 1 Projector: Feat vs Tier Cards
// ==========================

export function projectProbe1ForChapter(ch: ChapterData): FeatTierCard[] {
  type Bucket = {
    name: string;
    isUnnamed: boolean;
    feats: ProjectedLine[];
    outcomes: ProjectedLine[];
  };
  const buckets = new Map<string, Bucket>();
  const getBucket = (name: string, isUnnamed: boolean): Bucket => {
    if (!buckets.has(name)) {
      buckets.set(name, { name, isUnnamed, feats: [], outcomes: [] });
    }
    return buckets.get(name)!;
  };

  let lastNamedSubject: string[] = [];
  let lastExtraSubject: string[] = [];

  for (const sl of ch.lines) {
    const namedHere = findMentionedCharactersInText(sl.text);
    const extrasHere = findMentionedExtrasInText(sl.text);

    const isStructural = FEAT_STRUCTURAL_RE.test(sl.text);
    const isDelicate = FEAT_DELICATE_QI_RE.test(sl.text);
    const isOutcome = OUTCOME_COMBAT_RE.test(sl.text);

    if (isStructural || isDelicate || isOutcome) {
      const targetNamed = namedHere.length > 0 ? namedHere : lastNamedSubject.slice(0, 1);
      const targetExtras = extrasHere.length > 0 ? extrasHere : lastExtraSubject.slice(0, 1);

      // If unnamed extra appears in same line with feat/outcome, prioritize attaching to that extra
      for (const ex of targetExtras) {
        const b = getBucket(ex, true);
        if (isStructural || isDelicate) {
          b.feats.push({
            section: sl.section,
            file: sl.file,
            line: sl.line,
            chLine: sl.chLine,
            tag: isDelicate ? 'FEAT_DELICATE_QI' : 'FEAT_STRUCTURAL',
            text: clipText(sl.text, 180),
          });
        }
        if (isOutcome) {
          b.outcomes.push({
            section: sl.section,
            file: sl.file,
            line: sl.line,
            chLine: sl.chLine,
            tag: 'COMBAT_OUTCOME',
            text: clipText(sl.text, 180),
          });
        }
      }

      for (const nm of targetNamed) {
        const b = getBucket(nm, false);
        if (isStructural || isDelicate) {
          b.feats.push({
            section: sl.section,
            file: sl.file,
            line: sl.line,
            chLine: sl.chLine,
            tag: isDelicate ? 'FEAT_DELICATE_QI' : 'FEAT_STRUCTURAL',
            text: clipText(sl.text, 180),
          });
        }
        if (isOutcome) {
          b.outcomes.push({
            section: sl.section,
            file: sl.file,
            line: sl.line,
            chLine: sl.chLine,
            tag: 'COMBAT_OUTCOME',
            text: clipText(sl.text, 180),
          });
        }
      }

      // Also catch generic unnamed extra feats with delicate qi when no epithet matched
      if (targetExtras.length === 0 && targetNamed.length === 0 && isDelicate) {
        const gm = sl.text.match(GENERIC_EXTRA_RE);
        if (gm) {
          const b = getBucket(gm[0], true);
          b.feats.push({
            section: sl.section,
            file: sl.file,
            line: sl.line,
            chLine: sl.chLine,
            tag: 'FEAT_DELICATE_QI',
            text: clipText(sl.text, 180),
          });
        }
      }
    }

    if (namedHere.length > 0) lastNamedSubject = namedHere;
    if (extrasHere.length > 0) lastExtraSubject = extrasHere;
    else if (namedHere.length > 0 && !sl.text.includes('番人') && !sl.text.includes('汉子')) {
      lastExtraSubject = [];
    }
  }

  const cards: FeatTierCard[] = [];
  for (const b of buckets.values()) {
    const resolved = resolveCharacterTier(b.name, ch.chNum);
    const totalSignals = b.feats.length + b.outcomes.length;
    if (totalSignals === 0) continue;

    // Select high-signal cards:
    // - Any Tier-3 / Non-martial / Tier-4 / Unnamed extra with >= 1 FEAT (or >=2 signals)
    // - Any Tier-2 character with >= 1 FEAT AND >= 1 OUTCOME, or >= 1 FEAT_DELICATE_QI
    // - Any Tier-1 character with >= 2 signals
    const hasDelicate = b.feats.some((f) => f.tag === 'FEAT_DELICATE_QI');
    const isLowTier =
      b.isUnnamed ||
      resolved.tier === '三阶' ||
      resolved.tier === '四阶刺客' ||
      resolved.tier === '非武人';
    const shouldEmit =
      (isLowTier && (b.feats.length >= 1 || b.outcomes.length >= 2)) ||
      (!isLowTier && ((b.feats.length >= 1 && b.outcomes.length >= 1) || hasDelicate || totalSignals >= 3));

    if (!shouldEmit) continue;

    const offlineAlerts: string[] = [];
    if (isLowTier && hasDelicate) {
      offlineAlerts.push('DELICATE_QI_OVER_TIER: 三阶/非武人/无名配角触发高精微内劲或超常力学特征');
    }
    if (isLowTier && b.feats.length >= 1 && b.outcomes.length >= 1) {
      offlineAlerts.push('EXTRA_FEAT_VS_OUTCOME_PAIR: 杂兵/低阶角色同回兼有物理做功与实战结果，需核对是否越阶或秒躺反差');
    }
    if (resolved.tier === '非武人' && b.feats.length >= 1) {
      offlineAlerts.push('NON_MARTIAL_FEAT: 非武人段落命中物理破坏/内劲句，核对是否为他人施为或越界');
    }

    const projectedCjk = [...b.feats, ...b.outcomes].reduce((acc, l) => acc + countCjk(l.text), 0);
    const denoisingPct = ch.totalCjk > 0 ? Math.max(0, Math.round((1 - projectedCjk / ch.totalCjk) * 1000) / 10) : 0;

    cards.push({
      card_id: `P1-${ch.chapter}-${b.name}`,
      chapter: ch.chapter,
      chNum: ch.chNum,
      entity_name: b.name,
      is_unnamed_extra: b.isUnnamed,
      canonical_tier: resolved.tier,
      tier_note: resolved.note,
      feat_lines: b.feats.slice(0, 10),
      outcome_lines: b.outcomes.slice(0, 10),
      offline_alerts: offlineAlerts,
      denoising_pct: denoisingPct,
    });
  }

  return cards;
}

// ==========================
// Probe 2 Projector: Route Geometry & Late Tactical Justification
// ==========================

export function projectProbe2ForChapter(ch: ChapterData): RouteTacticsCard | null {
  if (!TACTICAL_CHAPTER_TRIGGER_RE.test(ch.rawCombined)) return null;

  const routeLines: ProjectedLine[] = [];
  const timeSpeedLines: ProjectedLine[] = [];
  const disparityLines: ProjectedLine[] = [];
  const explanationLines: ProjectedLine[] = [];

  for (const sl of ch.lines) {
    if (ROUTE_GEO_RE.test(sl.text)) {
      routeLines.push({
        section: sl.section,
        file: sl.file,
        line: sl.line,
        chLine: sl.chLine,
        tag: 'ROUTE_GEO',
        text: clipText(sl.text, 170),
      });
    }
    if (TIME_SPEED_RE.test(sl.text)) {
      timeSpeedLines.push({
        section: sl.section,
        file: sl.file,
        line: sl.line,
        chLine: sl.chLine,
        tag: 'TIME_SPEED',
        text: clipText(sl.text, 170),
      });
    }
    if (COMBAT_DISPARITY_RE.test(sl.text)) {
      disparityLines.push({
        section: sl.section,
        file: sl.file,
        line: sl.line,
        chLine: sl.chLine,
        tag: 'DISPARITY',
        text: clipText(sl.text, 170),
      });
    }
    if (LATE_EXPLAIN_RE.test(sl.text) && /(?:道|路|追|赶|等|截|抢|闯|进|藏|拖|慢|晚|绕|兵|马|船|匣|账|信|印|寺|楼|城|关)/.test(sl.text)) {
      explanationLines.push({
        section: sl.section,
        file: sl.file,
        line: sl.line,
        chLine: sl.chLine,
        tag: 'EXPLANATION',
        text: clipText(sl.text, 170),
      });
    }
  }

  const nonEmptyBuckets =
    (routeLines.length > 0 ? 1 : 0) +
    (timeSpeedLines.length > 0 ? 1 : 0) +
    (disparityLines.length > 0 ? 1 : 0) +
    (explanationLines.length > 0 ? 1 : 0);

  const totalSignals = routeLines.length + timeSpeedLines.length + disparityLines.length + explanationLines.length;
  if (nonEmptyBuckets < 2 || totalSignals < 4) return null;

  // Compute ΔL: max lag between an earlier combat-disparity/encounter line and a later tactical explanation line
  let maxLag = 0;
  const offlineAlerts: string[] = [];

  if (disparityLines.length > 0 && explanationLines.length > 0) {
    for (const exp of explanationLines) {
      // Find closest preceding disparity line
      const preceding = disparityLines.filter((d) => d.chLine < exp.chLine);
      if (preceding.length > 0) {
        const nearest = preceding[preceding.length - 1]!;
        const delta = exp.chLine - nearest.chLine;
        if (delta > maxLag) maxLag = delta;
      }
    }
  }
  if (maxLag > 50) {
    offlineAlerts.push(`LATE_JUSTIFICATION_LAG: 冲突触发行至事后战术解释行跨度 ΔL=${maxLag} 行 (>50)`);
  }

  // Check explicit slow-horse speed red flags
  for (const ts of timeSpeedLines) {
    if (/前两夜|两天两夜|两日两夜/.test(ts.text) && /马|百里|百余里|太仓/.test(ts.text)) {
      offlineAlerts.push(`SPEED_ANOMALY_CANDIDATE: [${ts.section}:L${ts.line}] 疑似百里快马耗时过长`);
    }
  }

  // Deduplicate and cap lines for crisp LLM focus
  const rCap = routeLines.slice(0, 10);
  const tCap = timeSpeedLines.slice(0, 8);
  const dCap = disparityLines.slice(0, 8);
  const eCap = explanationLines.slice(0, 8);

  const projectedCjk = [...rCap, ...tCap, ...dCap, ...eCap].reduce((acc, l) => acc + countCjk(l.text), 0);
  const denoisingPct = ch.totalCjk > 0 ? Math.max(0, Math.round((1 - projectedCjk / ch.totalCjk) * 1000) / 10) : 0;

  return {
    card_id: `P2-${ch.chapter}`,
    chapter: ch.chapter,
    chNum: ch.chNum,
    title: ch.title,
    route_lines: rCap,
    time_speed_lines: tCap,
    combat_disparity_lines: dCap,
    explanation_lines: eCap,
    max_explanation_lag: maxLag,
    offline_alerts: offlineAlerts,
    denoising_pct: denoisingPct,
  };
}

// ==========================
// Probe 3 Projector: Companion Hierarchy & Chores
// ==========================

const KNOWN_PAIR_HINTS: Record<string, string> = {
  '吕延年+林子敬': '六十岁病弱正使（吕） vs 二十五岁随侍年轻弟子（林）',
  '周衡+沈荇': '东山女侠/伪装表妹东家（沈） vs 云台劣徒/伪装随从顾少东（周）；注意 Ch33+ 周衡右腕碎骨不可负重',
  '严修明+周衡': '云台严师（严） vs 劣徒（周）',
  '严修明+宋致远': '云台山长（严） vs 大弟子（宋）',
  '耿山+韩青槐': '真定翼百户/铁血悍将（耿） vs 神秘同伴苏合/暗卫（韩）',
  '耿山+王奎': '真定翼百户上官（耿） vs 亲随老卒部下（王）',
  '耿山+阿思兰': '汉人铁血将领（耿） vs 蒙古义士兄弟（阿思兰）',
  '崔伯谦+林子敬': '江南舵主前辈（崔） vs 书生晚辈（林）',
  '周衡+樊轻舟': '平辈侠友（周+樊）',
  '周衡+陈不归': '前辈道人（陈） vs 晚辈（周）',
  '周衡+明觉': '平辈义兄（明觉） vs 义弟（周）',
  '周衡+林子敬': '武人侠友（周） vs 书生（林，Ch39+右腕废）',
  '林子敬+郑思肖': '遗民老前辈（郑） vs 晚辈书生（林）',
  '沈荇+阿兰': '东山少主（沈） vs 女伴/护卫（阿兰）',
};

function pairKey(a: string, b: string): [string, string, string] {
  const sorted = [a, b].sort((x, y) => x.localeCompare(y, 'zh'));
  return [sorted[0]!, sorted[1]!, `${sorted[0]}+${sorted[1]}`];
}

export function projectProbe3ForChapter(ch: ChapterData): CompanionRoleCard[] {
  // First pass: find all named pairs that co-occur in the same section within a 3-line window
  const pairPresence = new Map<string, { a: string; b: string; coOccurCount: number; sections: Set<string> }>();
  const lineChars = ch.lines.map((l) => findMentionedCharactersInText(l.text));

  for (let i = 0; i < ch.lines.length; i++) {
    const sec = ch.lines[i]!.section;
    const windowChars = new Set<string>(lineChars[i]);
    for (let j = Math.max(0, i - 1); j <= Math.min(ch.lines.length - 1, i + 1); j++) {
      if (ch.lines[j]!.section === sec) {
        for (const c of lineChars[j]!) windowChars.add(c);
      }
    }
    const list = [...windowChars];
    for (let x = 0; x < list.length; x++) {
      for (let y = x + 1; y < list.length; y++) {
        const [a, b, key] = pairKey(list[x]!, list[y]!);
        if (!pairPresence.has(key)) {
          pairPresence.set(key, { a, b, coOccurCount: 0, sections: new Set() });
        }
        const entry = pairPresence.get(key)!;
        entry.coOccurCount++;
        entry.sections.add(sec);
      }
    }
  }

  // Second pass: for each active pair (coOccurCount >= 5), extract ONLY framing + chore/etiquette lines involving either character inside their shared sections
  const cards: CompanionRoleCard[] = [];
  const sortedPairs = [...pairPresence.values()]
    .filter((p) => p.coOccurCount >= 5)
    .sort((a, b) => b.coOccurCount - a.coOccurCount)
    .slice(0, 6); // top 6 active pairs per chapter to avoid combinatorial noise

  for (const p of sortedPairs) {
    const actionLines: ProjectedLine[] = [];
    for (let i = 0; i < ch.lines.length; i++) {
      const sl = ch.lines[i]!;
      if (!p.sections.has(sl.section)) continue;
      const charsHere = lineChars[i]!;
      const hasA = charsHere.includes(p.a);
      const hasB = charsHere.includes(p.b);
      if (!hasA && !hasB) continue;

      const isFraming = COMPANION_FRAMING_RE.test(sl.text);
      const isChore = COMPANION_CHORE_RE.test(sl.text);
      if (!isFraming && !isChore) continue;

      // Require at least one of the two to be present in current line AND the other within ±4 lines of same section
      let partnerNearby = hasA && hasB;
      if (!partnerNearby) {
        for (let j = Math.max(0, i - 4); j <= Math.min(ch.lines.length - 1, i + 4); j++) {
          if (ch.lines[j]!.section !== sl.section) continue;
          const cj = lineChars[j]!;
          if ((hasA && cj.includes(p.b)) || (hasB && cj.includes(p.a))) {
            partnerNearby = true;
            break;
          }
        }
      }
      if (!partnerNearby) continue;

      actionLines.push({
        section: sl.section,
        file: sl.file,
        line: sl.line,
        chLine: sl.chLine,
        tag: isFraming && isChore ? 'FRAME+CHORE' : isFraming ? 'FRAMING' : 'CHORE',
        text: clipText(sl.text, 160),
      });
    }

    if (actionLines.length < 4) continue;

    // Require BOTH characters to appear across the extracted actionLines
    const mentionsA = actionLines.some((l) => findMentionedCharactersInText(l.text).includes(p.a));
    const mentionsB = actionLines.some((l) => findMentionedCharactersInText(l.text).includes(p.b));
    if (!mentionsA || !mentionsB) continue;

    const capped = actionLines.slice(0, 18);
    const projectedCjk = capped.reduce((acc, l) => acc + countCjk(l.text), 0);
    const denoisingPct = ch.totalCjk > 0 ? Math.max(0, Math.round((1 - projectedCjk / ch.totalCjk) * 1000) / 10) : 0;

    const directKey = `${p.a}+${p.b}`;
    const revKey = `${p.b}+${p.a}`;
    const hint =
      KNOWN_PAIR_HINTS[directKey] ||
      KNOWN_PAIR_HINTS[revKey] ||
      `${p.a}(${resolveCharacterTier(p.a, ch.chNum).tier}) 与 ${p.b}(${resolveCharacterTier(p.b, ch.chNum).tier}) 同行`;

    cards.push({
      card_id: `P3-${ch.chapter}-${p.a}_${p.b}`,
      chapter: ch.chapter,
      chNum: ch.chNum,
      title: ch.title,
      char_a: p.a,
      char_b: p.b,
      role_hint: hint,
      action_lines: capped,
      denoising_pct: denoisingPct,
    });
  }

  return cards;
}

// ==========================
// Full Offline Projection Builder
// ==========================

export function buildProjectionBundle(chapters: ChapterData[], sectionsScanned: number, totalCjk: number): ProjectionBundle {
  const probe1_cards: FeatTierCard[] = [];
  const probe2_cards: RouteTacticsCard[] = [];
  const probe3_cards: CompanionRoleCard[] = [];

  for (const ch of chapters) {
    probe1_cards.push(...projectProbe1ForChapter(ch));
    const p2 = projectProbe2ForChapter(ch);
    if (p2) probe2_cards.push(p2);
    probe3_cards.push(...projectProbe3ForChapter(ch));
  }

  const avg = (arr: number[]) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : 0);

  return {
    generated_at: new Date().toISOString(),
    chapters_scanned: chapters.length,
    sections_scanned: sectionsScanned,
    total_cjk: totalCjk,
    probe1_cards,
    probe2_cards,
    probe3_cards,
    stats: {
      probe1_avg_denoising_pct: avg(probe1_cards.map((c) => c.denoising_pct)),
      probe2_avg_denoising_pct: avg(probe2_cards.map((c) => c.denoising_pct)),
      probe3_avg_denoising_pct: avg(probe3_cards.map((c) => c.denoising_pct)),
      probe1_offline_alerts: probe1_cards.filter((c) => c.offline_alerts.length > 0).length,
      probe2_offline_alerts: probe2_cards.filter((c) => c.offline_alerts.length > 0).length,
    },
  };
}

// ==========================
// LLM Prompts & Batch Execution
// ==========================

const PROBE1_SYSTEM_PROMPT = `你是传统金庸武侠长篇《河岳正气歌》的战力标尺与物理做功冷眼审稿官。
你收到的是一批由脚本从原书投影降噪 95% 后生成的《单角色做功与战绩卡》。每张卡已把同一角色在同回不同段落里的【物理/内劲做功句】和【实战交锋结果句】并排放在一起，并标明了该角色在 3.0 权威体系里的战力阶位。

请对照以下硬公秤做严苛比对：
1. 【三阶（江湖杂兵/无名番卫/寺兵/护院/二三流门人）】：
   - 合法：外家硬功直接砸碎脆陶碗、拿铁器/重刀劈裂木桌、硬拗门闩、仗势欺负无武功百姓；
   - 越阶违规（报 FEAT_TIER_INFLATION）：使出「隔着易碎瓷/陶碗把厚硬木桌犁裂而滴酒不洒」「隔空掌风震裂石柱/震落房梁积灰」「无支点单手按稳数百斤狂奔大马」等宗师级精微内劲，尤其是随后又在二阶高手面前一两招秒躺，构成严重战力通胀与落差崩盘！
2. 【二阶（名门高手/大将/舵主/首座/副领）】：
   - 合法：兵刃劈石、刚猛内掌震裂木石、与同阶拆十余至数十合、迅速解决三阶杂兵；
   - 倒挂违规（报 POWER_SCALING_INVERSION）：在无重伤/中毒/暗算/地形/群攻前提下，被三阶轻易压制，或正面单挑轻松碾压一阶绝顶（阿鲁浑、沙无尘、卫沧）。
   - 注意：Ch36 太华绝顶周衡（二阶顶）硬接阿鲁浑（一阶绝顶）三掌借反震断石碑是受内伤险胜，属合法高光，非倒挂！Ch33-60 周衡右腕碎骨，若出现右腕发重劲劈裂硬物则报 HIGH。
3. 【非武人（林子敬、吕延年、白景文、高承业、普通船工等）】：
   - 严禁出现徒手裂木碎石或内劲做功（注意核对句子主语是不是旁边的武人！若主语是旁边的武人，脚本误归到此人卡上，直接判 OK 勿误报！）。

反误报铁律：
- 仔细检查每句的真实施力主语！若卡片里混进了对手或同行高手的做功句，绝不可张冠李戴报误报。
- 传统武侠合理的兵刃削铁、外家重器砸裂木桌、二阶高手掌震青砖、借地形/毒药/伤势翻盘，均属合理，宁缺毋滥，只报真正的战力通胀（FEAT_TIER_INFLATION）或战力倒挂（POWER_SCALING_INVERSION）。

返回严格 JSON：
{
  "findings": [
    {
      "card_id": "必须原样回填输入里的 card_id",
      "code": "FEAT_TIER_INFLATION | POWER_SCALING_INVERSION",
      "severity": "HIGH | MED",
      "target": "角色名或无名标签",
      "locations": ["chXX-s0Y:L行号"],
      "quotes": ["必须从卡片原文一字不差摘录的 1~2 句关键证据"],
      "reason": "简明扼要指出做功与阶位/战绩之间的具体矛盾",
      "fix_suggestion": "给出降维归位或补足合理解释的最小改法"
    }
  ]
}
若本批所有卡片均无真正问题，返回 {"findings": []}。`;

const PROBE2_SYSTEM_PROMPT = `你是传统金庸武侠长篇《河岳正气歌》的战术逻辑、地理脚程与悬念节奏红队审稿官。
你收到的是脚本从各回投影出的《夺宝/追截/押运战术动线与时延卡》。

【元代实测地理与脚程硬尺】
- 平江（苏州）：太仓在平江东偏北约 100 里；功德寺在平江西郊；东山在太湖东南 60-80 里；娄门在城东、盘门在城南、葑门在城东南。
- 淮河—中原—关陕：淮安→归德→汴梁→怀州（云台山）→洛阳（白马寺在城东）→伏牛山→潼关→华山。
- 晋南：真定→平阳→赤岩峡。大都：拒马河在大都西南约 120 里，平则门在西城，外馆在东城，居庸关在西北约 110 里。
- 脚程硬尺：单骑日行 100–150 里，暴雪泥泞减半亦可达 50–80 里（百里路快马绝不至于走「两天两夜」）；急马换乘 200–300 里；步卒 50–70 里/日；顺水船 150–200 里/日，逆水摇橹 30–60 里/日。

请做两项红队挑刺：
1. 【ROUTE_GEOMETRY_ANOMALY（路线几何/马速失真/伪装绕路递情报）】：
   - 押运队、追兵或信使的起终点地理方位明显南辕北辙（例如去城西郊却毫无理由绕进城中心闹市酒铺，只为方便主角撞见），或骑快马百里耗费两天两夜等严重失速算术穿帮。
2. 【LATE_TACTICAL_JUSTIFICATION（反事实最优策略缺口 / 补锅解释严重滞后）】：
   - 猎手或主角团明明具备轻易在半路截杀/夺宝/脱身的战力条件，却硬要放过良机去闯重兵合围的龙潭虎穴，且正文要么完全没交代理由，要么在读者生疑后拖了超过 50 行才马后炮补锅（卡片中 ΔL>50 行时请重点核查）。

反误报铁律：
- 正常的悬疑藏牌（如韩青槐隐瞒暗卫身份、严修明藏起逐徒护徒真心、计策临场亮牌）是极佳叙事手法，绝对不是 bug！
- 若正文在行动前或冲突发生当下已自然交代了绕路/分兵/避眼线/时间差/人质钳制等合理约束，则判 OK，绝不强行挑刺。
- 只报真正让读者出戏的「路线/速度硬伤」或「高手犯蠢/迟来补锅」。

返回严格 JSON：
{
  "findings": [
    {
      "card_id": "原样回填 card_id",
      "code": "ROUTE_GEOMETRY_ANOMALY | LATE_TACTICAL_JUSTIFICATION",
      "severity": "HIGH | MED",
      "target": "具体路线或战术事件短名",
      "locations": ["chXX-s0Y:L行号"],
      "quotes": ["从卡片原文一字不差摘录的 1~2 句证据"],
      "reason": "指出路线/马速/战术选择或解释滞后的具体漏洞",
      "fix_suggestion": "给出压紧时间差、前置交代或修正路线的最小改法"
    }
  ]
}
若无真正问题，返回 {"findings": []}。`;

const PROBE3_SYSTEM_PROMPT = `你是传统金庸武侠长篇《河岳正气歌》的人物礼法、主从分工与肢体状态冷眼审稿官。
脚本已将每回结伴同行双人之间的景物、打斗、闲聊全部剃除，只留下【关系定调句】与【付账/背箱/撑伞/搀扶/点菜/盘查应答】的纯动作时序流水账。

请专门抓以下三类【COMPANION_ROLE_OSCILLATION（同行主次/分工/体能礼法摇摆）】：
1. 【尊卑主从来回横跳】：例如六十岁病弱正使与二十五岁随侍晚辈之间，上一句晚辈背箱搀扶，下一句老病正使突然付账、顶风撑伞并反过来挽扶晚辈，再下一句又变回晚辈结账、老病正使撑伞；或师徒/上官与部下之间无故颠倒主次。
2. 【体能与伤残倒挂】：重伤员、病弱老人、或已知右腕碎骨（周衡 Ch33-60、林子敬 Ch39-60）/左臂重伤（耿山 Ch43-45、Ch52-56）之人，在健康同伴在旁时却反常承担扛重箱、顶风持伞、负重挽缰等粗活，或被同伴交错搀扶得自相矛盾。
3. 【道具交接断链】：同一把伞、同一只箱包/药囊或结账付钞权在连续几行内未经交接就忽左忽右。

反误报铁律：
- 伪装戏里的刻意反串（如 Ch09、Ch49-51 周衡扮顾少东或嘴碎随从与沈荇搭戏、沈荇娇蛮傲气不按常理出牌）只要在伪装口径内自洽，就不是 bug！
- 两人轮流背伤员、有明确「接过伞/递回/卸下」交接动作的正常流转，不是 bug！
- 宁缺毋滥，只报真正读着出戏的主次横跳、体能倒挂或无交接道具瞬移。

返回严格 JSON：
{
  "findings": [
    {
      "card_id": "原样回填 card_id",
      "code": "COMPANION_ROLE_OSCILLATION",
      "severity": "HIGH | MED",
      "target": "人物A + 人物B",
      "locations": ["chXX-s0Y:L行号"],
      "quotes": ["从卡片原文一字不差摘录的 1~2 句证据"],
      "reason": "按时间顺序指出谁在何时做了矛盾的杂务/主从动作",
      "fix_suggestion": "给出理顺主次分工与动作交接的最小改法"
    }
  ]
}
若无真正问题，返回 {"findings": []}。`;

function formatProbe1Batch(cards: FeatTierCard[]): string {
  return cards
    .map((c) => {
      const lines: string[] = [
        `=== 卡片 ${c.card_id} | ${c.chapter} | 角色：${c.entity_name}${c.is_unnamed_extra ? '（无名外貌配角/杂兵）' : ''} | 3.0 阶位：${c.canonical_tier}（${c.tier_note}） ===`,
      ];
      if (c.offline_alerts.length > 0) {
        lines.push(`[脚本预检警报] ${c.offline_alerts.join('；')}`);
      }
      if (c.feat_lines.length > 0) {
        lines.push('[物理/内劲做功句]:');
        for (const l of c.feat_lines) {
          lines.push(`  - [${c.chapter}-${l.section}:L${l.line} (章行${l.chLine})][${l.tag}] ${l.text}`);
        }
      }
      if (c.outcome_lines.length > 0) {
        lines.push('[实战交锋结果句]:');
        for (const l of c.outcome_lines) {
          lines.push(`  - [${c.chapter}-${l.section}:L${l.line} (章行${l.chLine})][${l.tag}] ${l.text}`);
        }
      }
      return lines.join('\n');
    })
    .join('\n\n');
}

function formatProbe2Batch(cards: RouteTacticsCard[]): string {
  return cards
    .map((c) => {
      const lines: string[] = [
        `=== 卡片 ${c.card_id} | ${c.chapter}《${c.title}》| 最大解释滞后 ΔL=${c.max_explanation_lag} 行 ===`,
      ];
      if (c.offline_alerts.length > 0) {
        lines.push(`[脚本预检警报] ${c.offline_alerts.join('；')}`);
      }
      if (c.route_lines.length > 0) {
        lines.push('[路线与起终点方位]:');
        for (const l of c.route_lines) lines.push(`  - [${c.chapter}-${l.section}:L${l.line} (章行${l.chLine})] ${l.text}`);
      }
      if (c.time_speed_lines.length > 0) {
        lines.push('[时间、里程与交通工具]:');
        for (const l of c.time_speed_lines) lines.push(`  - [${c.chapter}-${l.section}:L${l.line} (章行${l.chLine})] ${l.text}`);
      }
      if (c.combat_disparity_lines.length > 0) {
        lines.push('[战力悬殊/敌情/围攻]:');
        for (const l of c.combat_disparity_lines) lines.push(`  - [${c.chapter}-${l.section}:L${l.line} (章行${l.chLine})] ${l.text}`);
      }
      if (c.explanation_lines.length > 0) {
        lines.push('[事后战术解释/补锅句]:');
        for (const l of c.explanation_lines) lines.push(`  - [${c.chapter}-${l.section}:L${l.line} (章行${l.chLine})] ${l.text}`);
      }
      return lines.join('\n');
    })
    .join('\n\n');
}

function formatProbe3Batch(cards: CompanionRoleCard[]): string {
  return cards
    .map((c) => {
      const lines: string[] = [
        `=== 卡片 ${c.card_id} | ${c.chapter}《${c.title}》| 组合：${c.char_a} + ${c.char_b}（${c.role_hint}） ===`,
        '[纯动作分工时序流水账]:',
      ];
      for (const l of c.action_lines) {
        lines.push(`  - [${c.chapter}-${l.section}:L${l.line}][${l.tag}] ${l.text}`);
      }
      return lines.join('\n');
    })
    .join('\n\n');
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

async function callDeepSeekBatch(
  batchId: string,
  probe: ProbeId,
  systemPrompt: string,
  userPrompt: string,
  chMap: Map<string, ChapterData>,
  validCardIds: Map<string, { chapter: string; chNum: number; defaultTarget: string }>
): Promise<CacheEntry> {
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
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{"findings":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { findings: [] };
      }

      const rawList: any[] = Array.isArray(parsed.findings) ? parsed.findings : [];
      const findings: CraftFinding[] = [];
      let droppedUnverified = 0;

      const validCodesByProbe: Record<ProbeId, CraftFlawCode[]> = {
        1: ['FEAT_TIER_INFLATION', 'POWER_SCALING_INVERSION'],
        2: ['ROUTE_GEOMETRY_ANOMALY', 'LATE_TACTICAL_JUSTIFICATION'],
        3: ['COMPANION_ROLE_OSCILLATION'],
      };

      for (const item of rawList) {
        const cardId = String(item?.card_id || '').trim();
        const meta = validCardIds.get(cardId);
        if (!meta) continue;
        const ch = chMap.get(meta.chapter);
        if (!ch) continue;

        const rawCode = String(item?.code || '').trim() as CraftFlawCode;
        const code: CraftFlawCode = validCodesByProbe[probe].includes(rawCode)
          ? rawCode
          : validCodesByProbe[probe][0]!;
        const sev: 'HIGH' | 'MED' = item?.severity === 'HIGH' ? 'HIGH' : 'MED';
        const rawQuotes: string[] = Array.isArray(item?.quotes)
          ? item.quotes.map((q: unknown) => String(q).trim()).filter(Boolean)
          : [];

        // Strict verbatim verification against source chapter prose
        const verifiedQuotes = rawQuotes.filter((q) => verifyQuoteInText(q, ch.rawCombined));
        if (rawQuotes.length > 0 && verifiedQuotes.length === 0) {
          droppedUnverified++;
          continue;
        }
        if (rawQuotes.length === 0) {
          droppedUnverified++;
          continue;
        }

        const locations: string[] = Array.isArray(item?.locations)
          ? item.locations.map((x: unknown) => String(x).trim()).filter(Boolean)
          : [];

        findings.push({
          probe,
          code,
          severity: sev,
          chapter: meta.chapter,
          chNum: meta.chNum,
          card_id: cardId,
          target: String(item?.target || meta.defaultTarget).trim(),
          locations,
          quotes: verifiedQuotes.slice(0, 3),
          reason: String(item?.reason || '').trim(),
          fix_suggestion: String(item?.fix_suggestion || '').trim(),
          verified_quotes: verifiedQuotes.length,
        });
      }

      return {
        batch_id: batchId,
        probe,
        findings,
        dropped_unverified: droppedUnverified,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        cache_hit_tokens: data?.usage?.prompt_cache_hit_tokens || 0,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed batch ${batchId}: ${String(lastErr)}`);
}

async function runPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

function writeFinalReports(bundle: ProjectionBundle, entries: CacheEntry[]): void {
  mkdirSync('reports', { recursive: true });
  const allFindings = entries.flatMap((e) => e.findings);
  const droppedTotal = entries.reduce((acc, e) => acc + e.dropped_unverified, 0);

  const sevRank = { HIGH: 0, MED: 1 } as const;
  allFindings.sort(
    (a, b) => sevRank[a.severity] - sevRank[b.severity] || a.probe - b.probe || a.chNum - b.chNum || a.card_id.localeCompare(b.card_id)
  );

  const highCount = allFindings.filter((f) => f.severity === 'HIGH').length;
  const medCount = allFindings.filter((f) => f.severity === 'MED').length;

  const byProbe: Record<string, { HIGH: number; MED: number }> = {
    '1': { HIGH: 0, MED: 0 },
    '2': { HIGH: 0, MED: 0 },
    '3': { HIGH: 0, MED: 0 },
  };
  const byCode: Record<CraftFlawCode, { HIGH: number; MED: number }> = {
    FEAT_TIER_INFLATION: { HIGH: 0, MED: 0 },
    POWER_SCALING_INVERSION: { HIGH: 0, MED: 0 },
    ROUTE_GEOMETRY_ANOMALY: { HIGH: 0, MED: 0 },
    LATE_TACTICAL_JUSTIFICATION: { HIGH: 0, MED: 0 },
    COMPANION_ROLE_OSCILLATION: { HIGH: 0, MED: 0 },
  };

  for (const f of allFindings) {
    byProbe[String(f.probe)]![f.severity]++;
    byCode[f.code][f.severity]++;
  }

  writeFileSync(
    OUT_AUDIT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        chapters_scanned: bundle.chapters_scanned,
        sections_scanned: bundle.sections_scanned,
        batches_run: entries.length,
        dropped_unverified_quotes: droppedTotal,
        HIGH: highCount,
        MED: medCount,
        by_probe: byProbe,
        by_code: byCode,
        projection_stats: {
          probe1_cards: bundle.probe1_cards.length,
          probe2_cards: bundle.probe2_cards.length,
          probe3_cards: bundle.probe3_cards.length,
          ...bundle.stats,
        },
        findings: allFindings,
      },
      null,
      2
    )
  );

  const md: string[] = [
    '# 《河岳正气歌》高阶武侠质感三探针全本审计报告',
    '',
    `> 扫描范围：**${bundle.chapters_scanned} 回 / ${bundle.sections_scanned} 节**（${bundle.total_cjk.toLocaleString()} 字）｜投影卡片：P1=${bundle.probe1_cards.length}（均值降噪 ${bundle.stats.probe1_avg_denoising_pct}%）/ P2=${bundle.probe2_cards.length}（降噪 ${bundle.stats.probe2_avg_denoising_pct}%）/ P3=${bundle.probe3_cards.length}（降噪 ${bundle.stats.probe3_avg_denoising_pct}%）｜LLM 批次：${entries.length}｜原文逐字核验过滤幻觉：${droppedTotal} 条｜检出：**HIGH=${highCount}** / **MED=${medCount}**`,
    '',
    '## 一、三探针检出总览',
    '',
    '| 探针 | 代码 | HIGH | MED | 审计维度 |',
    '|---|---|---:|---:|---|',
    `| Probe 1 | \`FEAT_TIER_INFLATION\` | ${byCode.FEAT_TIER_INFLATION.HIGH} | ${byCode.FEAT_TIER_INFLATION.MED} | 小兵/低阶角色越阶使出宗师精微内劲 |`,
    `| Probe 1 | \`POWER_SCALING_INVERSION\` | ${byCode.POWER_SCALING_INVERSION.HIGH} | ${byCode.POWER_SCALING_INVERSION.MED} | 跨场战绩与 3.0 战力阶位倒挂 |`,
    `| Probe 2 | \`ROUTE_GEOMETRY_ANOMALY\` | ${byCode.ROUTE_GEOMETRY_ANOMALY.HIGH} | ${byCode.ROUTE_GEOMETRY_ANOMALY.MED} | 路线几何绕道递情报 / 马速算术失真 |`,
    `| Probe 2 | \`LATE_TACTICAL_JUSTIFICATION\` | ${byCode.LATE_TACTICAL_JUSTIFICATION.HIGH} | ${byCode.LATE_TACTICAL_JUSTIFICATION.MED} | 反事实最优策略缺口 / 事后补锅滞后 |`,
    `| Probe 3 | \`COMPANION_ROLE_OSCILLATION\` | ${byCode.COMPANION_ROLE_OSCILLATION.HIGH} | ${byCode.COMPANION_ROLE_OSCILLATION.MED} | 同行双人尊卑主从 / 杂务分工 / 体能礼法摇摆 |`,
    '',
  ];

  const probeTitles: Record<ProbeId, string> = {
    1: '二、Probe 1：物理做功 vs 战力阶位防通胀检出',
    2: '三、Probe 2：反事实路线与补锅时延红队检出',
    3: '四、Probe 3：同行双人尊卑主从与杂务分工检出',
  };

  for (const pid of [1, 2, 3] as ProbeId[]) {
    md.push(`## ${probeTitles[pid]}`, '');
    const list = allFindings.filter((f) => f.probe === pid);
    if (list.length === 0) {
      md.push('> 零检出！', '');
      continue;
    }
    for (const f of list) {
      md.push(
        `### [${f.severity}][${f.code}] ${f.chapter} · ${f.target}（\`${f.locations.join(', ') || f.card_id}\`）`,
        `- **诊断**：${f.reason}`,
        `- **原文证据（已逐字核验）**：`,
        ...f.quotes.map((q) => `  - 「${q}」`),
        `- **最小修法**：${f.fix_suggestion}`,
        ''
      );
    }
  }

  writeFileSync(OUT_AUDIT_MD, md.join('\n') + '\n');
  console.log(
    `\nWUXIA_CRAFT_DEEP_DONE batches=${entries.length} HIGH=${highCount} MED=${medCount} dropped_hallucinated=${droppedTotal}`
  );
  console.log('By probe:', byProbe);
  console.log('By code:', byCode);
  console.log(`Wrote ${OUT_AUDIT_MD} & ${OUT_AUDIT_JSON}`);
}

// ==========================
// Self-Test Suite (9 deterministic unit tests)
// ==========================

function makeMockChapter(chNum: number, rawLines: { section: string; line: number; text: string }[]): ChapterData {
  const chapter = `ch${String(chNum).padStart(2, '0')}`;
  const lines: SectionLine[] = rawLines.map((r, idx) => ({
    vol: 'vol1',
    chapter,
    chNum,
    section: r.section,
    file: `drafts/vol1/${chapter}-${r.section}.md`,
    line: r.line,
    chLine: idx + 1,
    text: r.text,
  }));
  const rawCombined = lines.map((l) => l.text).join('\n');
  return {
    vol: 'vol1',
    chapter,
    chNum,
    title: `测试第${chNum}回`,
    totalLines: lines.length,
    totalCjk: countCjk(rawCombined),
    lines,
    rawCombined,
  };
}

function runSelfTest(): void {
  const results: { name: string; pass: boolean; detail: string }[] = [];
  const assert = (name: string, cond: boolean, detail: string) => {
    results.push({ name, pass: cond, detail });
  };

  // T1: Old Ch01 eagle-nosed guard (s02 unspilled-wine oak cracking + s04 1-move KO by Cui Boqian)
  {
    const mock = makeMockChapter(1, [
      {
        section: 's02',
        line: 35,
        text: '那鹰鼻番人单手按稳数百斤大马，冷笑一声，将粗陶酒碗贴着榆木桌面一推，碗里黄酒平平如镜一滴未洒，却将厚榆木桌角震裂两道深缝，阿贵整条左臂软垂撞得房梁积灰簌簌直落。',
      },
      {
        section: 's04',
        line: 42,
        text: '那鹰鼻番人举刀便砍，却在崔伯谦寒梅快剑下走不过两招，一个照面便被削破鼻梁倒地不起。',
      },
    ]);
    const cards = projectProbe1ForChapter(mock);
    const eagle = cards.find((c) => c.entity_name === '鹰鼻番人');
    const ok =
      !!eagle &&
      eagle.canonical_tier === '三阶' &&
      eagle.feat_lines.some((f) => f.tag === 'FEAT_DELICATE_QI') &&
      eagle.outcome_lines.length === 1 &&
      eagle.offline_alerts.some((a) => a.includes('DELICATE_QI_OVER_TIER'));
    assert('T1_old_ch01_eagle_inflation_projected', ok, eagle ? JSON.stringify(eagle.offline_alerts) : 'missing card');
  }

  // T2: Fixed Ch01 eagle-nosed guard (outer-school brute force bowl smash + iron pestle dent) should NOT trigger DELICATE_QI_OVER_TIER
  {
    const mock = makeMockChapter(1, [
      {
        section: 's02',
        line: 35,
        text: '那鹰鼻番人五指如铁钩推过粗陶碗，陶碗撞在阿贵腕骨上啪地碎裂，黄酒泼湿半桌，又拔出精钢降魔杵往榆木桌角重重一顿，震裂桌角一道深缝。',
      },
      {
        section: 's04',
        line: 42,
        text: '那鹰鼻番人被崔伯谦两招挑飞兵刃倒地。',
      },
    ]);
    const cards = projectProbe1ForChapter(mock);
    const eagle = cards.find((c) => c.entity_name === '鹰鼻番人');
    const ok = !!eagle && !eagle.offline_alerts.some((a) => a.includes('DELICATE_QI_OVER_TIER'));
    assert('T2_fixed_ch01_brute_force_no_delicate_alert', ok, eagle ? JSON.stringify(eagle.offline_alerts) : 'no card');
  }

  // T3: Stage-aware tier resolution for Zhou Heng & Shen Xing
  {
    const z1 = resolveCharacterTier('周衡', 5).tier;
    const z2 = resolveCharacterTier('周衡', 36).tier;
    const z3 = resolveCharacterTier('周衡', 58).tier;
    const s1 = resolveCharacterTier('沈荇', 5).tier;
    const s2 = resolveCharacterTier('沈荇', 45).tier;
    const ok = z1 === '二阶下' && z2 === '二阶顶' && z3 === '一阶绝顶' && s1 === '三阶' && s2 === '二阶下';
    assert('T3_staged_tier_resolution', ok, `周衡:${z1}/${z2}/${z3} 沈荇:${s1}/${s2}`);
  }

  // T4: Old Ch01 route speed + ΔL > 50 late justification alert
  {
    const lines: { section: string; line: number; text: string }[] = [
      { section: 's02', line: 10, text: '四名番人骑着北方大马押送铁匣从城东太仓走陆路进平江城中酒铺歇脚，再往城西郊功德寺去。' },
      { section: 's04', line: 20, text: '崔伯谦一个照面便斩杀三名护匣番卫，随后陷入数十名寺兵强弩合围。' },
    ];
    for (let k = 0; k < 55; k++) {
      lines.push({ section: 's04', line: 21 + k, text: '鹅毛大雪纷纷扬扬洒落在青石板与枯树梢头，风声呼啸不止。' });
    }
    lines.push({
      section: 's05',
      line: 80,
      text: '崔伯谦叹道：前两夜我摸进太仓老栈，铁匣已被快马百余里提走，原道早进了功德寺，没料大雪封道竟拖到今儿傍晚才押进城来。',
    });
    const mock = makeMockChapter(1, lines);
    const card = projectProbe2ForChapter(mock);
    const ok =
      !!card &&
      card.max_explanation_lag >= 55 &&
      card.offline_alerts.some((a) => a.includes('LATE_JUSTIFICATION_LAG')) &&
      card.offline_alerts.some((a) => a.includes('SPEED_ANOMALY_CANDIDATE'));
    assert('T4_old_ch01_route_speed_and_lag', ok, card ? `lag=${card.max_explanation_lag} alerts=${card.offline_alerts.join('|')}` : 'null');
  }

  // T5: Fixed Ch01 tighter time & closer justification avoids SPEED_ANOMALY_CANDIDATE
  {
    const mock = makeMockChapter(1, [
      { section: 's02', line: 10, text: '昨夜四更他们从太仓老栈提走铁匣，因城外官道太湖眼线多，改道娄门穿城走街巷往城西功德寺暗送。' },
      { section: 's04', line: 25, text: '崔伯谦原以为快马走城外官道早已入寺，只得提前潜入功德寺，两招击倒番卫后遭数十名强弩合围。' },
    ]);
    const card = projectProbe2ForChapter(mock);
    const ok = !card || (!card.offline_alerts.some((a) => a.includes('SPEED_ANOMALY_CANDIDATE')) && card.max_explanation_lag <= 50);
    assert('T5_fixed_ch01_no_speed_or_lag_alert', ok, card ? `lag=${card.max_explanation_lag} alerts=${card.offline_alerts.join('|')}` : 'clean null');
  }

  // T6: Old Ch01 Lv Yannian + Lin Zijing scenery stripping & 6-line chore ledger
  {
    const lines: { section: string; line: number; text: string }[] = [
      { section: 's01', line: 5, text: '青衫青年林子敬奉病重老师之命，陪着他一辈子知交吕延年冒雪北上。' },
    ];
    for (let k = 0; k < 20; k++) {
      lines.push({ section: 's01', line: 10 + k, text: '江南冬月风雪骤紧，护城运河水色铅灰，两岸芦苇枯黄低伏，远山朦胧不见峰顶。' });
    }
    lines.push(
      { section: 's01', line: 40, text: '水关盘查时，吕延年捂嘴咳嗽，林子敬独力欠身开箱应答。' },
      { section: 's01', line: 45, text: '上岸时林子敬背上包袱拎起竹箱，右手搀住吕延年。' },
      { section: 's01', line: 47, text: '吕延年踏上岸石结清船钱，撑起旧竹骨油纸伞遮住二人头顶，挽稳林子敬右臂北行。' },
      { section: 's02', line: 12, text: '吕延年在桥头咳得直不起腰，林子敬接过伞扶他进酒铺点菜。' },
      { section: 's02', line: 55, text: '吕延年道走罢，林子敬摸出小钞结账，拎起竹箱扶着撑伞的吕延年出门。' }
    );
    const mock = makeMockChapter(1, lines);
    const cards = projectProbe3ForChapter(mock);
    const pair = cards.find((c) => (c.char_a === '吕延年' && c.char_b === '林子敬') || (c.char_a === '林子敬' && c.char_b === '吕延年'));
    const ok = !!pair && pair.action_lines.length === 6 && pair.denoising_pct >= 65;
    assert('T6_old_ch01_companion_ledger_denoised', ok, pair ? `lines=${pair.action_lines.length} denoise=${pair.denoising_pct}%` : 'missing pair');
  }

  // T7: Solo combat chapter does NOT emit spurious Probe 3 companion card
  {
    const mock = makeMockChapter(36, [
      { section: 's02', line: 1, text: '周衡左手拔剑，一剑震飞萧铁衣双锏。' },
      { section: 's02', line: 2, text: '阿鲁浑拍出三掌，周衡借反震之力一剑震断九尺官碑。' },
    ]);
    const cards = projectProbe3ForChapter(mock);
    assert('T7_solo_combat_no_companion_card', cards.length === 0, `cards=${cards.length}`);
  }

  // T8: Verbatim quote verification (accepts exact & ellipsis-bridged; rejects hallucination)
  {
    const src = '那鹰鼻番人五指如铁钩推过粗陶碗，陶碗撞在阿贵腕骨上啪地碎裂，黄酒泼湿半桌。';
    const okExact = verifyQuoteInText('陶碗撞在阿贵腕骨上啪地碎裂', src);
    const okEllipsis = verifyQuoteInText('五指如铁钩推过粗陶碗……黄酒泼湿半桌', src);
    const rejectHallucinated = !verifyQuoteInText('碗里黄酒平平如镜一滴未洒', src);
    assert('T8_verbatim_quote_verifier', okExact && okEllipsis && rejectHallucinated, `exact=${okExact} ell=${okEllipsis} rej=${rejectHallucinated}`);
  }

  // T9: 3.0 Canonical Registry has 3.0 names and zero purged 2.0 names
  {
    const names = new Set(CANONICAL_TIER_REGISTRY.map((c) => c.name));
    const has30 = names.has('阿鲁浑') && names.has('桑吉') && names.has('萧铁衣') && names.has('周衡') && names.has('沈荇') && names.has('耿山');
    const no20 = !names.has('贡嘎') && !names.has('丹增') && !names.has('廉明远');
    assert('T9_registry_3_0_purity', has30 && no20, `has30=${has30} no20=${no20} total=${names.size}`);
  }

  let passed = 0;
  for (const r of results) {
    if (r.pass) passed++;
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name} — ${r.detail}`);
  }
  console.log(`\nSELF_TEST_SUMMARY ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

// ==========================
// Main CLI Entrypoint
// ==========================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const runLLM = args.includes('--llm');
  const fresh = args.includes('--fresh');

  // Optional probe filter: --probes 1,2,3
  let enabledProbes: ProbeId[] = [1, 2, 3];
  const pIdx = args.indexOf('--probes');
  if (pIdx >= 0 && args[pIdx + 1]) {
    enabledProbes = args[pIdx + 1]!
      .split(',')
      .map((s) => Number(s.trim()) as ProbeId)
      .filter((n): n is ProbeId => n === 1 || n === 2 || n === 3);
  }

  // Optional chapter filter: --ch 1,2,9
  let chFilter: Set<number> | null = null;
  const cIdx = args.indexOf('--ch');
  if (cIdx >= 0 && args[cIdx + 1]) {
    chFilter = new Set(
      args[cIdx + 1]!
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= 60)
    );
  }

  const { chapters, sectionsScanned, totalCjk } = loadAllChapters();
  const filteredChapters = chFilter ? chapters.filter((c) => chFilter!.has(c.chNum)) : chapters;
  const bundle = buildProjectionBundle(filteredChapters, sectionsScanned, totalCjk);

  mkdirSync('reports', { recursive: true });
  writeFileSync(OUT_CARDS_JSON, JSON.stringify(bundle, null, 2));

  console.log(
    `OFFLINE_PROJECTION_DONE chapters=${bundle.chapters_scanned} sections=${bundle.sections_scanned} total_cjk=${bundle.total_cjk}`
  );
  console.log(
    `  Probe 1 (Feat vs Tier):     ${bundle.probe1_cards.length} cards | avg denoise=${bundle.stats.probe1_avg_denoising_pct}% | offline_alerts=${bundle.stats.probe1_offline_alerts}`
  );
  console.log(
    `  Probe 2 (Route & Tactics):  ${bundle.probe2_cards.length} cards | avg denoise=${bundle.stats.probe2_avg_denoising_pct}% | offline_alerts=${bundle.stats.probe2_offline_alerts}`
  );
  console.log(
    `  Probe 3 (Companion Roles):  ${bundle.probe3_cards.length} cards | avg denoise=${bundle.stats.probe3_avg_denoising_pct}%`
  );
  console.log(`Wrote ${OUT_CARDS_JSON}`);

  if (!runLLM) {
    // Print top offline alerts for quick inspection
    const p1Hot = bundle.probe1_cards.filter((c) => c.offline_alerts.length > 0).slice(0, 12);
    if (p1Hot.length > 0) {
      console.log('\n[Probe 1 Offline Hot Cards (sample)]:');
      for (const c of p1Hot) {
        console.log(`  - ${c.card_id} (${c.canonical_tier}): ${c.offline_alerts.join(' ; ')}`);
      }
    }
    const p2Hot = bundle.probe2_cards.filter((c) => c.offline_alerts.length > 0).slice(0, 12);
    if (p2Hot.length > 0) {
      console.log('\n[Probe 2 Offline Hot Cards (sample)]:');
      for (const c of p2Hot) {
        console.log(`  - ${c.card_id} (ΔL=${c.max_explanation_lag}): ${c.offline_alerts.join(' ; ')}`);
      }
    }
    return;
  }

  if (!API_KEY) {
    console.error('ERROR: DEEPSEEK_API_KEY is not set.');
    process.exit(1);
  }

  if (fresh && existsSync(CACHE_JSONL)) {
    unlinkSync(CACHE_JSONL);
  }

  const cached = new Map<string, CacheEntry>();
  if (existsSync(CACHE_JSONL)) {
    const raw = readFileSync(CACHE_JSONL, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const entry: CacheEntry = JSON.parse(line);
        cached.set(entry.batch_id, entry);
      } catch {
        // ignore partial line
      }
    }
    console.log(`Loaded ${cached.size} cached batches from ${CACHE_JSONL}`);
  }

  const chMap = new Map(filteredChapters.map((c) => [c.chapter, c]));

  type BatchJob = {
    batchId: string;
    probe: ProbeId;
    systemPrompt: string;
    userPrompt: string;
    validCardIds: Map<string, { chapter: string; chNum: number; defaultTarget: string }>;
  };
  const jobs: BatchJob[] = [];

  if (enabledProbes.includes(1)) {
    const p1Batches = chunkArray(bundle.probe1_cards, 6);
    p1Batches.forEach((cards, idx) => {
      const valid = new Map(
        cards.map((c) => [c.card_id, { chapter: c.chapter, chNum: c.chNum, defaultTarget: c.entity_name }])
      );
      jobs.push({
        batchId: `P1-B${String(idx + 1).padStart(2, '0')}`,
        probe: 1,
        systemPrompt: PROBE1_SYSTEM_PROMPT,
        userPrompt: formatProbe1Batch(cards),
        validCardIds: valid,
      });
    });
  }

  if (enabledProbes.includes(2)) {
    const p2Batches = chunkArray(bundle.probe2_cards, 3);
    p2Batches.forEach((cards, idx) => {
      const valid = new Map(
        cards.map((c) => [c.card_id, { chapter: c.chapter, chNum: c.chNum, defaultTarget: c.title }])
      );
      jobs.push({
        batchId: `P2-B${String(idx + 1).padStart(2, '0')}`,
        probe: 2,
        systemPrompt: PROBE2_SYSTEM_PROMPT,
        userPrompt: formatProbe2Batch(cards),
        validCardIds: valid,
      });
    });
  }

  if (enabledProbes.includes(3)) {
    const p3Batches = chunkArray(bundle.probe3_cards, 4);
    p3Batches.forEach((cards, idx) => {
      const valid = new Map(
        cards.map((c) => [c.card_id, { chapter: c.chapter, chNum: c.chNum, defaultTarget: `${c.char_a}+${c.char_b}` }])
      );
      jobs.push({
        batchId: `P3-B${String(idx + 1).padStart(2, '0')}`,
        probe: 3,
        systemPrompt: PROBE3_SYSTEM_PROMPT,
        userPrompt: formatProbe3Batch(cards),
        validCardIds: valid,
      });
    });
  }

  const todo = jobs.filter((j) => !cached.has(j.batchId));
  console.log(
    `Starting LLM deep craft audit: total_batches=${jobs.length} todo=${todo.length} concurrency=${CONCURRENCY} model=${MODEL} effort=${REASONING_EFFORT}`
  );

  let completed = jobs.length - todo.length;
  await runPool(todo, CONCURRENCY, async (job) => {
    const entry = await callDeepSeekBatch(
      job.batchId,
      job.probe,
      job.systemPrompt,
      job.userPrompt,
      chMap,
      job.validCardIds
    );
    cached.set(entry.batch_id, entry);
    appendFileSync(CACHE_JSONL, JSON.stringify(entry) + '\n');
    completed++;
    const h = entry.findings.filter((f) => f.severity === 'HIGH').length;
    const m = entry.findings.filter((f) => f.severity === 'MED').length;
    console.log(
      `  [${completed}/${jobs.length}] ${entry.batch_id} (Probe ${entry.probe}) -> HIGH=${h} MED=${m} dropped=${entry.dropped_unverified} tok=${entry.prompt_tokens}/${entry.completion_tokens}`
    );
    return entry;
  });

  const finalEntries = jobs.map((j) => cached.get(j.batchId)!).filter(Boolean);
  writeFinalReports(bundle, finalEntries);

  // Clean up resume cache once final reports are written
  if (existsSync(CACHE_JSONL)) {
    unlinkSync(CACHE_JSONL);
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
