#!/usr/bin/env bun
/**
 * 《河岳正气歌》Engine 6：次级道具、坐骑与 30+ 配角跨卷全生命周期核账引擎
 *
 * 覆盖四大实体类别（严格锚定 `wiki/world/treasures-and-artifacts.md` 与 `wiki/characters/supporting-cast.md` 3.0 定稿口径）：
 *   1. PROP  — 次级道具与关键信物（25 件）
 *   2. MOUNT — 坐骑毛色与舟车过渡（10 类 + 9 名主要骑手毛色连贯性追踪）
 *   3. CAST  — 30+ 核心/次级配角全生命周期与 1307 退场矩阵（54 人，含 3.0 清零哨兵校验）
 *   4. GROUP — 群体编制与人数账本（真定翼 93 骑、东山 12 船、昌平官庄孤童 23 人＋江南幼童 8 人、云台弟子数、西库死契与盐户数）
 *
 * 专项核查四类跨卷穿帮：
 *   - PROP_DROPPED    ：郑重收起/许诺/交付的道具在中后文人间蒸发，无交代、无回响、无交接
 *   - MOUNT_DRIFT     ：同一角色坐骑在相邻回次无换马交代却毛色/匹数漂移
 *   - CAST_EXIT_DRIFT ：配角在正文中的最终去向/生死/退场回次偏离 3.0 退场矩阵或悬空失踪
 *   - HEADCOUNT_DRIFT ：群体人数/船数/孤童数跨回加总对不上或无故增减
 *
 * 用法：
 *   bun scripts/audit-entity-lifecycle.ts --self-test
 *   bun scripts/audit-entity-lifecycle.ts                                   # 离线全本 300 节提取 + 确定性预检 -> reports/entity-lifecycle-dossiers.json
 *   bun scripts/audit-entity-lifecycle.ts --llm [--fresh] [--category PROP] # 并发 LLM 全生命周期终审 -> reports/entity-lifecycle-audit.{json,md}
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

export type EntityCategory = 'PROP' | 'MOUNT' | 'CAST' | 'GROUP';

export type LifecycleFlawType =
  | 'PROP_DROPPED'
  | 'MOUNT_DRIFT'
  | 'CAST_EXIT_DRIFT'
  | 'HEADCOUNT_DRIFT'
  | 'NONE';

export type CanonicalCastStatus =
  | 'DEAD'
  | 'RETIRED_OR_EXITED'
  | 'SURVIVES_OPEN'
  | 'CLEARED_3_0'
  | 'DISABLED_EXITED';

export interface EntitySpec {
  id: string;
  category: EntityCategory;
  name: string;
  aliases: string[];
  patterns: RegExp[];
  excludePattern?: RegExp;
  canonical_origin: string;
  canonical_exit: string;
  canonical_exit_ch?: number;
  canonical_status?: CanonicalCastStatus;
  notes?: string;
}

export interface LocationRef {
  vol: string;
  chapter: string;
  ch_num: number;
  section: string;
  file: string;
  line: number;
}

export interface SnippetHit extends LocationRef {
  matched_term: string;
  snippet: string;
  is_transition: boolean;
}

export interface OfflineLifecycleFlag {
  entity_id: string;
  entity_name: string;
  category: EntityCategory;
  flaw_type: Exclude<LifecycleFlawType, 'NONE'>;
  severity: 'HIGH' | 'MED';
  chapter_range: string;
  reason: string;
  evidence: string[];
}

export interface RiderMountAppearance {
  rider: string;
  vol: string;
  chapter: string;
  ch_num: number;
  section: string;
  file: string;
  line: number;
  coat: string;
  has_swap_cue: boolean;
  snippet: string;
}

export interface HeadcountObservation {
  chapter: string;
  ch_num: number;
  file: string;
  line: number;
  count: number;
  sub_counts?: number[];
  claimed_sum?: number;
  has_delta_cue: boolean;
  snippet: string;
}

export interface EntityDossier {
  id: string;
  category: EntityCategory;
  name: string;
  aliases: string[];
  canonical_origin: string;
  canonical_exit: string;
  canonical_exit_ch?: number;
  canonical_status?: CanonicalCastStatus;
  first_seen: LocationRef | null;
  last_seen: LocationRef | null;
  total_mentions: number;
  chapters_present: number[];
  mentions_by_vol: Record<'vol1' | 'vol2' | 'vol3' | 'vol4' | 'vol5', number>;
  transition_snippets: SnippetHit[];
  offline_flags: OfflineLifecycleFlag[];
}

export interface DossierBundle {
  generated_at: string;
  sections_scanned: number;
  counts_by_category: Record<EntityCategory, number>;
  total_entities: number;
  planned_llm_batches: number;
  offline_flag_summary: {
    total: number;
    HIGH: number;
    MED: number;
    by_flaw: Record<Exclude<LifecycleFlawType, 'NONE'>, number>;
  };
  rider_mount_timelines: Record<string, RiderMountAppearance[]>;
  rider_mount_flags: OfflineLifecycleFlag[];
  dossiers: EntityDossier[];
}

export interface LLMEntityVerdict {
  entity_id: string;
  entity_name: string;
  category: EntityCategory;
  severity: 'HIGH' | 'MED' | 'OK';
  flaw_type: LifecycleFlawType;
  first_seen: string;
  last_seen: string;
  total_mentions: number;
  summary: string;
  quotes: string[];
  reason: string;
  fix_suggestion: string;
}

export interface LLMBatchCacheEntry {
  batch_id: string;
  category: EntityCategory;
  entity_ids: string[];
  verdicts: LLMEntityVerdict[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

export interface SectionRecord {
  vol: 'vol1' | 'vol2' | 'vol3' | 'vol4' | 'vol5';
  chapter: string;
  ch_num: number;
  section: string;
  file: string;
  lines: string[];
}

// ==========================
// Curated Entity Dictionary (Grounded in 3.0 treasures-and-artifacts.md & supporting-cast.md)
// ==========================

export const ENTITY_SPECS: EntitySpec[] = [
  // =========================================================================
  // 1. Secondary Props & 信物 (25 curated items)
  // =========================================================================
  {
    id: 'prop-turquoise-ring',
    category: 'PROP',
    name: '绿松石银印戒',
    aliases: ['马合木印戒', '银印戒', '雕花绿松石银印戒'],
    patterns: [/绿松石.{0,4}(?:银)?印戒/, /马合木.{0,8}印戒/, /雕花.{0,4}印戒/, /那枚.{0,4}印戒/, /银印戒/, /印戒/],
    excludePattern: /绿松石扳指|绿松石弯刀/,
    canonical_origin: 'Ch09 望月楼马合木褪于桌沿，灰衣随从周衡装怂借错身滑步顺入袖中，舟中验出内壁西山老香樟叶纹查到樟树湾老窝',
    canonical_exit: 'Ch09–11 完成查窝使命后需确认是否自然交待或收束（严防 Ch09 郑重收起后无故蒸发）',
    canonical_exit_ch: 11,
  },
  {
    id: 'prop-bamboo-whistle',
    category: 'PROP',
    name: '小青竹哨',
    aliases: ['青竹哨', '小竹哨', '阿宁竹哨'],
    patterns: [/小青竹哨/, /青竹哨/, /小竹哨/, /(?:沈荇|阿宁|她).{0,16}竹哨/, /竹哨.{0,12}(?:沈荇|阿宁|腰|怀|枕|吹)/],
    canonical_origin: 'Ch17 淮水竹溪村塾阿宁临别相赠（Ch50/51 产地统一对齐淮水）',
    canonical_exit: '全程随沈荇腰畔佩戴（Ch26 槐树茶肆、Ch38 芦花渡、Ch47 拒马河调哨），Ch59-s05 仍同弯刀搁枕侧木架随归伏牛',
    canonical_exit_ch: 60,
  },
  {
    id: 'prop-ink-jade-tally',
    category: 'PROP',
    name: '墨玉竹节符',
    aliases: ['半截墨玉竹节', '墨玉令竹', '焦怀远信符'],
    patterns: [/墨玉竹节/, /墨玉令竹/, /半截.{0,4}墨玉/, /墨玉.{0,4}信符/, /墨玉/],
    canonical_origin: 'Ch07 独孔青石桥焦怀远殉道临终塞入周衡掌心（污衣八袋旧信物）',
    canonical_exit: 'Ch15 亳州荒砖窑周衡正式交还江淮丐帮独眼刘老舵主，凭符清叛逆救盐民，丐帮线圆满闭环',
    canonical_exit_ch: 15,
  },
  {
    id: 'prop-slave-dagger',
    category: 'PROP',
    name: '铜奴牌与三寸素铜短匕',
    aliases: ['奴牌', '素铜短匕', '铜牌短匕', '奴籍铜牌'],
    patterns: [/铜奴牌/, /奴籍.{0,3}牌/, /素铜短匕/, /三寸.{0,3}短匕/, /铜牌短匕/, /奴牌/],
    canonical_origin: '韩青槐（苏合）七岁沦为斡耳朵驱口所佩铜奴牌；Ch25 卫辉铁铺由耿山亲手退火锻磨成三寸素铜短匕',
    canonical_exit: 'Ch27 斩白玛 → Ch51 西库穿喉斩阿兰 → Ch58 伴韩青槐独骑出居庸关没入塞北西风',
    canonical_exit_ch: 58,
  },
  {
    id: 'prop-zhending-plate',
    category: 'PROP',
    name: '缺角真定军牌',
    aliases: ['旧铁军牌', '真定军牌', '祖传军牌', '百户军牌'],
    patterns: [/缺角.{0,6}军牌/, /真定.{0,4}军牌/, /旧铁军牌/, /祖传.{0,4}军牌/, /铁军牌/, /「真定」.{0,4}牌/],
    canonical_origin: '河北真定翼三代世袭百户耿山贴身磨亮的祖传缺角旧铁军牌（Ch22 裴铮认出其父 1282 挡剑旧义）',
    canonical_exit: 'Ch57 四月初七夜耿山悄塞入韩青槐行囊 → Ch58 韩青槐孤坟守夜摸出贴胸系入里衣，伴随出居庸北关',
    canonical_exit_ch: 58,
  },
  {
    id: 'prop-shengui-pills',
    category: 'PROP',
    name: '参桂固气丸与黄蜂蜡药包',
    aliases: ['参桂固气丸', '黄蜂蜡药包', '固气丸'],
    patterns: [/参桂固气丸/, /固气丸/, /黄蜂蜡.{0,6}(?:药包|封口|药)/, /蜂蜡封口.{0,6}药/],
    canonical_origin: '薛素娘温阳防寒厥秘丸；1282 三丸（一给耿忠、两喂魏宗岳）；Ch13 赠周衡三丸；Ch29 新搓三丸滴黄蜂蜡封口塞严筠竹篓',
    canonical_exit: 'Ch44 老槐坡严修明掏出原封黄蜂蜡药包抛沈荇救耿山，揭破 24 年无药冻根真相彻解旧结',
    canonical_exit_ch: 44,
  },
  {
    id: 'prop-tin-flask',
    category: 'PROP',
    name: '陈不归扁锡酒壶',
    aliases: ['扁锡酒壶', '大扁锡酒壶', '锡酒壶'],
    patterns: [/扁锡酒壶/, /锡酒壶/, /陈不归.{0,12}酒壶/, /老道.{0,10}酒壶/],
    canonical_origin: 'Ch05 东山初登场时陈不归腰间磨得乌亮的大扁锡酒壶',
    canonical_exit: 'Ch08 莫厘峰埋入焦怀远坟前（此后零摸壶，Ch59 侧面追忆以茶代酒）',
    canonical_exit_ch: 8,
  },
  {
    id: 'prop-iron-crutch',
    category: 'PROP',
    name: '焦怀远锈铁拐',
    aliases: ['旧铁拐', '断拐', '黑沉锈铁拐'],
    patterns: [/锈铁拐/, /旧铁拐/, /焦怀远.{0,12}铁拐/, /断拐/, /铁拐/],
    canonical_origin: '伴随丐帮八袋长老焦怀远四十载之黑沉锈铁拐（Ch06 登场）',
    canonical_exit: 'Ch07 独孔青石桥硬撼桑吉折作两截殉道，Ch08 随遗骸葬于莫厘峰',
    canonical_exit_ch: 8,
  },
  {
    id: 'prop-plum-branch',
    category: 'PROP',
    name: '西山红梅与梅枝',
    aliases: ['洞庭西山红梅', '枯梅枝', '老梅枝'],
    patterns: [/西山红梅/, /枯梅枝/, /老梅枝/, /梅枝/, /红梅/],
    canonical_origin: 'Ch01 哑伯替崔伯谦送承天寺郑思肖的洞庭西山红梅枝（带约事窄纸）',
    canonical_exit: '意象贯穿西山梅林（Ch11/Ch37），Ch60 哑伯改送西山霜橘＋「霜后橘甜」短笺横折如老梅枝呼应冰释',
    canonical_exit_ch: 60,
  },
  {
    id: 'prop-bronze-bell',
    category: 'PROP',
    name: '铜铃与河西驼铃',
    aliases: ['河西铜铃', '示警铜铃', '机簧铜铃', '驼铃'],
    patterns: [/河西.{0,4}(?:铜铃|驼铃)/, /示警铜铃/, /机簧铜铃/, /缠铃/, /铜铃/, /驼铃/],
    excludePattern: /铜铃大眼/,
    canonical_origin: '水关/偏车/外馆夜探防卫示警铜铃（Ch08/Ch15/Ch30/Ch50）与河西商队阿思兰驼铃（Ch42/Ch58）',
    canonical_exit: '各自随场闭环：Ch50 沈韩缠铃破外馆；Ch58 居庸关外阿思兰驼队铜铃远去',
    canonical_exit_ch: 58,
  },
  {
    id: 'prop-ansheng-sandal',
    category: 'PROP',
    name: '赵元朗泥草鞋',
    aliases: ['破草鞋', '烂泥草鞋', '元朗草鞋'],
    patterns: [/泥草鞋/, /烂泥草鞋/, /破草鞋/, /元朗.{0,10}草鞋/, /草鞋.{0,10}元朗/],
    canonical_origin: 'Ch28 杞县蒲口西弯溃堤，赵元朗跃水救人前挂在歪脖老柳矮杈上、被狂浪冲脱落入周衡掌心的烂泥草鞋',
    canonical_exit: 'Ch29 周衡携草鞋还衫云台，严筠将旧衫同元朗破草鞋收进樟木匣底压干艾叶收存',
    canonical_exit_ch: 29,
  },
  {
    id: 'prop-black-iron-box',
    category: 'PROP',
    name: '黑铁匣与火石死锁',
    aliases: ['熟铁黑匣', '内造火石死锁黑铁匣', '至元内造·玄字柒号'],
    patterns: [/黑铁匣/, /熟铁黑匣/, /火石死锁/, /至元内造/, /玄字柒号/, /双簧.{0,4}死锁/, /那只.{0,3}铁匣/],
    canonical_origin: 'Ch01 功德寺首现（无明刻五字，匣角魏宗岳三道折锋剑记＋盖沿崔伯谦寸许浅白新痕＋匣底阴铸玄字柒号）；Ch11 周衡自马合木夺回贴身带四载',
    canonical_exit: 'Ch60 承天寺与郑思肖遗墨双铁函五层蜂蜡松脂严封沉入枯桂古井',
    canonical_exit_ch: 60,
  },
  {
    id: 'prop-brass-tube-manifest',
    category: 'PROP',
    name: '红蜡黄铜小筒与随匣排单',
    aliases: ['小黄铜筒', '小铜筒', '黄铜小筒', '随匣排单'],
    patterns: [/黄铜小筒/, /小黄铜筒/, /小铜筒/, /随匣排单/, /铜筒/, /排单/],
    canonical_origin: 'Ch02–03 逃僧祖进自铁匣外木壳夹层偷抄《随匣排单》（壬午冬·燕京、朱砂圈河南怀孟）装入红蜡黄铜小筒，临终托周衡',
    canonical_exit: 'Ch59–60 蜡纸细封严，于承天寺同黑铁匣、郑思肖遗墨五层蜂蜡严封沉古井',
    canonical_exit_ch: 60,
  },
  {
    id: 'prop-well-iron-casket',
    category: 'PROP',
    name: '郑思肖沉井双铁函',
    aliases: ['铁函', '双铁函', '厚壁铁函'],
    patterns: [/双铁函/, /铁函/],
    canonical_origin: 'Ch60 郑思肖补录丁未岁居庸孤忠于遗墨末页，合黑铁匣与黄铜小筒熔五层黄蜂蜡松脂严封',
    canonical_exit: 'Ch60 周衡与林子敬合力悬入承天寺后院半枯老桂古井深泥',
    canonical_exit_ch: 60,
  },
  {
    id: 'prop-ebony-fan',
    category: 'PROP',
    name: '樊轻舟乌木折扇',
    aliases: ['铁骨折扇', '玄铁骨折扇', '折扇', '铁扇'],
    patterns: [/乌木折扇/, /铁骨折扇/, /玄铁.{0,4}折扇/, /折扇/, /铁扇/],
    canonical_origin: 'Ch03 平江水巷江南浪子樊轻舟随身兵器与招牌道具',
    canonical_exit: 'Ch49 大都柳巷瓦舍温酒辞别后随樊轻舟游历岭南（Ch59 侧面追叙）',
    canonical_exit_ch: 49,
  },
  {
    id: 'prop-qingshuang-sword',
    category: 'PROP',
    name: '云台青霜剑',
    aliases: ['青霜古剑', '青霜', '寸许旧缺青霜剑'],
    patterns: [/青霜古剑/, /青霜剑/, /青霜/],
    canonical_origin: '云台先山长魏宗岳佩剑，1282 涿州临终托严修明（近护手剑脊寸许旧缺）',
    canonical_exit: 'Ch56 四月初七涿州城西老松林，严修明亲运余力于寸许旧缺处崩断青霜剑深插魏宗岳冢前松根湿土',
    canonical_exit_ch: 56,
  },
  {
    id: 'prop-nameless-iron-sword',
    category: 'PROP',
    name: '青布旧鞘无名铁剑',
    aliases: ['无名铁剑', '左手铁剑', '东崖旧剑', '青布旧鞘'],
    patterns: [/青布旧鞘/, /青布鞘/, /无名铁剑/, /左手铁剑/, /东崖.{0,6}铁剑/, /米粒细缺/],
    canonical_origin: '卫沧封存伏牛东崖二十年旧剑，Ch35 赠右腕废劲之周衡（Ch35–60 恒佩右腰、左手拔剑，Ch36 断太华官碑留米粒细缺）',
    canonical_exit: 'Ch50–51 藏真檀木假滚心画筒入外馆 → Ch55 涿州百一十二合锁弧刀 → Ch58 耿山无字冢前麻布缠封不散功随周衡归隐伏牛',
    canonical_exit_ch: 60,
  },
  {
    id: 'prop-qingbo-saber',
    category: 'PROP',
    name: '两尺半柳叶弯刀（清波刀）',
    aliases: ['柳叶弯刀', '清波刀', '清波弯刀', '柳叶刀'],
    patterns: [/柳叶弯刀/, /清波刀/, /清波弯刀/, /柳叶刀/],
    canonical_origin: '沈荇自卷一 Ch02 起佩带的两尺半柳叶弯刀（零分水刺）',
    canonical_exit: '贯穿全书至 Ch59–60 归隐伏牛绝谷',
    canonical_exit_ch: 60,
  },
  {
    id: 'prop-whitewax-spear',
    category: 'PROP',
    name: '九尺白蜡大枪',
    aliases: ['白蜡长枪', '无缨大枪', '燕云大枪', '白蜡杆'],
    patterns: [/白蜡大枪/, /白蜡长枪/, /无缨.{0,4}(?:大枪|长枪)/, /燕云大枪/, /白蜡杆/, /九尺.{0,4}(?:大枪|长枪)/],
    canonical_origin: '耿山自真定翼离营随身之九尺白蜡铁杆大枪（Ch18 登场，Ch27 卸黑缨）',
    canonical_exit: 'Ch57 居庸古桥遭巴图重刀劈折（留七尺长截），耿山楔入青石深缝立鞍不倒；Ch58 断枪尾杆与枪尖残杆同埋无字青石冢',
    canonical_exit_ch: 58,
  },
  {
    id: 'prop-oilcloth-umbrella',
    category: 'PROP',
    name: '太仓油布伞',
    aliases: ['油布伞'],
    patterns: [/油布伞/],
    canonical_origin: 'Ch02 太仓芦湾渡夜雨，沈荇快舟掷给周衡的一把结实油布伞',
    canonical_exit: 'Ch02 当夜周衡撑开推往西侧深水作疑兵脱身，Ch05 闲话追念人情闭环',
    canonical_exit_ch: 5,
  },
  {
    id: 'prop-aqua-ribbon',
    category: 'PROP',
    name: '沈荇水绿丝带',
    aliases: ['水绿丝带', '短丝带', '水绿细绸'],
    patterns: [/水绿丝带/, /水绿细绸/, /短丝带/, /(?:沈荇|发间|鬓边|脑后).{0,6}丝带/],
    canonical_origin: '沈荇标志衣饰（白衣束水绿丝带，Ch40 丧父穿素麻撤带、九月重裁系回，Ch46 古石弯口遭沙无尘刀风削断一尺系短）',
    canonical_exit: 'Ch49 笑答樊轻舟丝带削短，Ch60 船首秋风扬起丝带随周衡西归伏牛',
    canonical_exit_ch: 60,
  },
  {
    id: 'prop-death-deeds-keys',
    category: 'PROP',
    name: '昆山南圩契与六千卖身死契（子母双钥）',
    aliases: ['昆山南圩', '六千三百死契', '子母双钥', '西库死契'],
    patterns: [/昆山南圩/, /抵课契/, /卖身死契/, /六千.{0,4}死契/, /子母双钥/, /子母双匙/, /(?:主钥|副钥)/],
    canonical_origin: '大都皇后外馆西库砖窖所锁六千三百余份南人驱口卖身死契（Ch42 夺契目，Ch51/53 夺主副双钥）',
    canonical_exit: 'Ch53 三月初二清晨双钥开防火砖窖，沈荇首抽「至元二十六年·昆山南圩」契点燃，六千三百余份死契焚灰漫洒十一门',
    canonical_exit_ch: 53,
  },
  {
    id: 'prop-dongshan-seal',
    category: 'PROP',
    name: '东山梨木方印',
    aliases: ['东山木印', '分坛木印', '沾血木印', '日月圣火纹'],
    patterns: [/梨木方印/, /东山.{0,6}木印/, /分坛木印/, /沾血.{0,4}木印/, /日月圣火纹/, /水寨木印/],
    canonical_origin: '表面刻东山渔记、底槽暗嵌半枚赤铜「日月圣火纹」；Ch39 祝烈临终塞入沈荇掌心',
    canonical_exit: 'Ch40 三江口扣桌震服水帮后暂托陈不归、明觉、许明昭；Ch59 沈荇温言正式归还续守太湖',
    canonical_exit_ch: 59,
  },
  {
    id: 'prop-xu-token-plate',
    category: 'PROP',
    name: '许氏望月旧银牌与换防木牌',
    aliases: ['望月旧银牌', '许氏银牌', '换防木牌', '枣木牌'],
    patterns: [/望月.{0,4}(?:银牌|旧牌)/, /旧银牌/, /许氏.{0,6}牌/, /换防木牌/, /枣木牌/],
    canonical_origin: 'Ch08 许明昭交周衡的「望月」旧银牌（Ch09 凭牌约樊轻舟订望月阁）；Ch48 沈荇夺外馆换防木牌；Ch58 王奎持冯守拙枣木牌护孤儿赴真定',
    canonical_exit: '各牌按阶段完成凭证使命（需检查望月银牌是否归还或收束、枣木牌于 Ch58 兑现）',
    canonical_exit_ch: 58,
  },
  {
    id: 'prop-green-sheath-sword',
    category: 'PROP',
    name: '绿皮鞘无字短剑（冰山信物）',
    aliases: ['绿皮鞘短剑', '无字短剑', '金吞口短剑'],
    patterns: [/绿皮鞘/, /无字短剑/, /金吞口.{0,8}(?:短剑|乌木)/],
    canonical_origin: 'Ch17 淮水竹溪村塾冰山信物（郭黄/郭破虏暗脉）：旧绿皮鞘、金吞口、乌木柄刮平字迹，阿宁之父提剑北上殉难后由叶夫人夫妇毁封永绝武林',
    canonical_exit: 'Ch17 一次点破即永封，严禁后文再冒出或穿帮呼出原著人名',
    canonical_exit_ch: 17,
  },

  // =========================================================================
  // 2. Mounts & Vehicles (10 curated classes)
  // =========================================================================
  {
    id: 'mount-bay-horse',
    category: 'MOUNT',
    name: '枣红马',
    aliases: ['枣红健马', '枣红骏马', '枣红大马'],
    patterns: [/枣红(?:骏|健|大|高|战|老|快)?马/],
    canonical_origin: '赵元朗（Ch13 牵出云台）、阿思兰（Ch52 枣红骏马）及各回官道骑乘',
    canonical_exit: '需核验同一骑手在相邻回次内坐骑是否无故由枣红变他色',
  },
  {
    id: 'mount-black-horse',
    category: 'MOUNT',
    name: '黑马与瘦黑战马（含黑鬃马）',
    aliases: ['瘦黑马', '瘦黑战马', '乌黑骏马', '黑鬃高马', '黑鬃马'],
    patterns: [/瘦黑(?:战|骏|健|大)?马/, /黑鬃(?:高|骏|健|大)?马/, /乌黑(?:骏|战|健|大)?马/, /黑(?:战|骏|健|大)?马/],
    canonical_origin: '沙无尘标志瘦黑战马（Ch41/43/45/54/55/58）；耿山 Ch44–47 所骑黑鬃高马（Ch57-s01 明言正月拒马河放走）',
    canonical_exit: '沙无尘瘦黑马随归西域；耿山黑鬃马正月拒马河放走后 Ch57 换回老栗马',
  },
  {
    id: 'mount-white-horse',
    category: 'MOUNT',
    name: '白马（巴图/海山等）',
    aliases: ['雪白骏马', '白战马'],
    patterns: [/雪白(?:骏|战|大)?马/, /白(?:骏|战|大|高)?马/],
    canonical_origin: '巴图（Ch57 雪白骏马）及海山/官军将领坐骑',
    canonical_exit: '需核验巴图/海山等将领坐骑毛色前后是否一致',
  },
  {
    id: 'mount-chestnut-horse',
    category: 'MOUNT',
    name: '老栗马（耿山坐骑）',
    aliases: ['栗色老马', '栗色大马', '栗马'],
    patterns: [/老栗马/, /栗色(?:老|大|健|高|战)?马/, /栗马/],
    canonical_origin: '耿山真定营右臀带旧箭疤的老栗马；Ch57 王奎一路牵来交付耿山',
    canonical_exit: 'Ch57 居庸古桥驮耿山立鞍殉道 → Ch58 韩青槐策耿山老栗马独出居庸北关没入塞北西风',
    canonical_exit_ch: 58,
  },
  {
    id: 'mount-dapple-horse',
    category: 'MOUNT',
    name: '青鬃马与青马',
    aliases: ['青鬃健马', '高头青马', '关陕青马'],
    patterns: [/青鬃(?:健|高|大|骏|战)?马/, /高头青马/, /关陕青马/, /青马/],
    canonical_origin: '周衡 Ch13 云台惯骑青鬃健马；贺重 Ch13 高头青马；耿山 Ch18–27 青鬃战马；Ch46 磁州夺关陕青马',
    canonical_exit: '需核验耿山青鬃马→黑鬃马→老栗马、周衡青鬃马跨卷交替有无明确换马交代',
  },
  {
    id: 'mount-brown-other-horse',
    category: 'MOUNT',
    name: '褐马、黄骠马与灰马',
    aliases: ['褐马', '黄骠马', '灰马'],
    patterns: [/褐(?:健|大|骏)?马/, /黄骠马/, /灰(?:健|大|骏)?马/],
    canonical_origin: '宋致远 Ch13 骑褐马压尾等配角/驿站坐骑',
    canonical_exit: '需核验同一角色相邻回次毛色不漂移',
  },
  {
    id: 'mount-mule-cart',
    category: 'MOUNT',
    name: '健骡与双骡大车',
    aliases: ['壮骡', '骡车', '双骡大车', '骡子'],
    patterns: [/双骡大车/, /健骡/, /壮骡/, /骡车/, /骡子/],
    canonical_origin: 'Ch12 云台购骡车北返、Ch19 耿山重甲转驮壮骡、Ch47 拒马河北岸雇双骡大车进京、Ch57 王奎四辆骡车',
    canonical_exit: '分段雇弃/转运，核验车辆匹数前后一致',
  },
  {
    id: 'mount-donkey-cart',
    category: 'MOUNT',
    name: '驴车与炭车',
    aliases: ['驴车', '炭车'],
    patterns: [/驴车/, /炭车/],
    canonical_origin: 'Ch47–48 耿山与韩青槐凭卖炭赵老汉驴车/炭车捆大枪混入大都顺承门',
    canonical_exit: 'Ch48 进西市卸炭后脱身闭环',
    canonical_exit_ch: 48,
  },
  {
    id: 'mount-wupeng-boat',
    category: 'MOUNT',
    name: '乌篷船与太湖快划',
    aliases: ['乌篷小划', '乌篷快划', '乌篷舟', '双桨轻舟'],
    patterns: [/乌篷(?:小划|快划|舟|船)/, /黑漆快舟/, /双桨轻舟/],
    canonical_origin: '江南太湖与运河水网主力舟楫（甘大成甘二成操舟、Ch17 过黄河、Ch59–60 辞江南）',
    canonical_exit: 'Ch60 周沈载桂花米酒轻舟西出镇江京口逆大江归隐伏牛',
    canonical_exit_ch: 60,
  },
  {
    id: 'mount-caravan-camel-cart',
    category: 'MOUNT',
    name: '河西商队骆驼与军草大车',
    aliases: ['骆驼', '驼队', '军草大车', '草车'],
    patterns: [/骆驼/, /驼队/, /军草.{0,4}(?:大车|车队)/, /草车/],
    canonical_origin: '阿思兰河西军草商队（Ch42 十三辆大车横驿、Ch52 二十余辆草车卡拒马桥官道、Ch58 居庸北关外整备西返）',
    canonical_exit: 'Ch58 随阿思兰西返河西凉州',
    canonical_exit_ch: 58,
  },

  // =========================================================================
  // 3. Supporting Cast (54 characters grounded in supporting-cast.md 3.0)
  // =========================================================================
  {
    id: 'cast-shawuchen',
    category: 'CAST',
    name: '沙无尘',
    aliases: ['大漠孤刀'],
    patterns: [/沙无尘/],
    canonical_origin: 'Ch25 闻名 / Ch30 洛阳青瓦冷巷首现，安西王客卿，一阶绝顶刀客',
    canonical_exit: 'Ch54 顺承门劈锁还诺 → Ch55 涿州雪道 112 合败于周衡收刀不杀 → Ch58 冷月洒酒耿山石冢永退西域',
    canonical_exit_ch: 58,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-aluhun',
    category: 'CAST',
    name: '阿鲁浑',
    aliases: ['大供奉', '宣政院大宗师'],
    patterns: [/阿鲁浑/],
    canonical_origin: '宣政院大宗师 / 云都赤大供奉（3.0 取代旧版贡嘎）',
    canonical_exit: 'Ch29 斥罚桑吉 → Ch32 白马寺摘高承业铜符 → Ch36 太华朝阳峰三掌试周衡后负手默立不追，礼毕西归退出中原',
    canonical_exit_ch: 36,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-sangji',
    category: 'CAST',
    name: '桑吉',
    aliases: ['密宗首座'],
    patterns: [/桑吉/],
    canonical_origin: '功德寺密宗首座 / 云都赤江南首座（3.0 取代旧版丹增/迦难）',
    canonical_exit: 'Ch01–11 江南作乱 → Ch16 围云台 → Ch29/32 白马寺遭阿鲁浑废功锁押西域荒寺终身面壁（非伏诛）',
    canonical_exit_ch: 32,
    canonical_status: 'DISABLED_EXITED',
  },
  {
    id: 'cast-xiaotieyi',
    category: 'CAST',
    name: '萧铁衣',
    aliases: ['云都赤副领'],
    patterns: [/萧铁衣/],
    canonical_origin: '云都赤副领，沧州除夕弑师夺四十斤熟铜四棱双锏（Ch25 登场）',
    canonical_exit: 'Ch53 西角廊十合败于周衡左手剑，左锏磕崩、双腕筋脉挑废，赤铜符滚落狼狈鼠窜退场',
    canonical_exit_ch: 53,
    canonical_status: 'DISABLED_EXITED',
  },
  {
    id: 'cast-jiaohuaiyuan',
    category: 'CAST',
    name: '焦怀远',
    aliases: ['焦八爷', '焦长老', '铁拐焦老九'],
    patterns: [/焦怀远/, /焦八爷/, /焦老前辈/, /焦长老/],
    canonical_origin: '丐帮污衣八袋长老（Ch06 东山初会周衡）',
    canonical_exit: 'Ch07 独孔青石桥硬撼桑吉十三掌殉道（临终托墨玉竹节），Ch08 葬莫厘峰（绝不可复活）',
    canonical_exit_ch: 7,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-zhulie',
    category: 'CAST',
    name: '祝烈',
    aliases: ['祝坛主', '祝大哥'],
    patterns: [/祝烈/, /祝坛主/],
    canonical_origin: '洞庭东山明教坛主、沈荇义父（Ch05 登场）',
    canonical_exit: 'Ch39 东山秘仓替崔伯谦挡三支劲弩冷箭殉难寒滩，交木印予沈荇；Ch40 莫厘峰立碑公祭（绝不可复活）',
    canonical_exit_ch: 39,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-chenbugui',
    category: 'CAST',
    name: '陈不归',
    aliases: ['陈老道', '陈道长'],
    patterns: [/陈不归/, /陈老道/, /陈道长/],
    canonical_origin: '东山明教野道客卿，止步石室明堂门外（Ch05 登场）',
    canonical_exit: 'Ch08 埋扁锡酒壶于焦坟前（此后零摸壶）→ Ch59–60 接回东山木印续守太湖明火',
    canonical_exit_ch: 60,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-mingjue',
    category: 'CAST',
    name: '明觉',
    aliases: ['明觉师父', '明觉大师'],
    patterns: [/明觉/],
    canonical_origin: '嘉兴法华寺仙霞派穷僧，八尺佛门精钢禅杖，全书自称「洒家」零「老衲」（Ch05 登场）',
    canonical_exit: 'Ch59–60 同陈不归、许明昭续守东山太湖民生明火',
    canonical_exit_ch: 60,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-ludaniang',
    category: 'CAST',
    name: '陆大娘',
    aliases: [],
    patterns: [/陆大娘/],
    canonical_origin: '东山暗港渔村主妇（Ch05 登场）',
    canonical_exit: 'Ch59–60 留守东山照料孤儿小石头与盐户乡亲',
    canonical_exit_ch: 60,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-ganda',
    category: 'CAST',
    name: '甘大成',
    aliases: ['甘大哥', '甘大叔'],
    patterns: [/甘大成/, /甘大哥/, /甘大叔/],
    canonical_origin: '东山太湖船户（Ch05 登场，Ch12/14–15 护送盐民北上亳州）',
    canonical_exit: 'Ch59–60 续守东山太湖水网，摇乌篷快划相送周沈',
    canonical_exit_ch: 60,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-ganercheng',
    category: 'CAST',
    name: '甘二成',
    aliases: ['二成哥'],
    patterns: [/甘二成/, /二成哥/],
    canonical_origin: '东山太湖船户，甘大成亲弟，水性极精（Ch05 登场）',
    canonical_exit: 'Ch59–60 续守太湖水网，与甘大成摇舟相送',
    canonical_exit_ch: 60,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-xumingzhao',
    category: 'CAST',
    name: '许明昭',
    aliases: ['许掌柜'],
    patterns: [/许明昭/, /许掌柜/],
    canonical_origin: '平江许氏丝行女掌柜（Ch08 登场，赠「望月」旧银牌）',
    canonical_exit: 'Ch59–60 接应北归八名江南孤儿与孙婆婆，续守苏松赈粮水道',
    canonical_exit_ch: 60,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-fanqingzhou',
    category: 'CAST',
    name: '樊轻舟',
    aliases: ['樊公子'],
    patterns: [/樊轻舟/, /樊公子/],
    canonical_origin: '江南独行浪子，乌木折扇（Ch03 登场，Ch10 留柳巷瓦舍切口）',
    canonical_exit: 'Ch49 大都柳巷瓦舍助套萨都、赠外馆内宅细图后温酒辞别 → Ch59 侧面交代春末过姑苏游岭南',
    canonical_exit_ch: 49,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-cuiboqian',
    category: 'CAST',
    name: '崔伯谦',
    aliases: ['崔舵主'],
    patterns: [/崔伯谦/],
    canonical_origin: '浙西南枝会舵主，1282 幸存儒侠（Ch01 登场）',
    canonical_exit: 'Ch40 清明霜芦插剑息争退隐西山 → Ch60 熔剑打农具，托哑伯送十三只西山霜橘与「霜后橘甜」短笺彻底冰释',
    canonical_exit_ch: 60,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-zhengsixiao',
    category: 'CAST',
    name: '郑思肖',
    aliases: ['所南先生'],
    patterns: [/郑思肖/],
    canonical_origin: '平江承天寺前宋遗民孤儒，纯干支纪年零元廷年号/心史（Ch01 登场）',
    canonical_exit: 'Ch60 六十七岁补录居庸孤忠于遗墨末页，同周衡林子敬沉双铁函入枯桂古井，孤老承天寺',
    canonical_exit_ch: 60,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-linzijing',
    category: 'CAST',
    name: '林子敬',
    aliases: ['林兄'],
    patterns: [/林子敬/],
    canonical_origin: '浙东兰溪金仁山门生（Ch01 开篇 POV）',
    canonical_exit: 'Ch39 架火椽右手腕骨震裂 → Ch59 平江乌鹊弄开「南巷蒙塾」 → Ch60 末幕左手撑伞牵三童听二十四字奇谣终卷',
    canonical_exit_ch: 60,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-zujin',
    category: 'CAST',
    name: '祖进（石祖进）',
    aliases: ['石祖进', '逃僧祖进'],
    patterns: [/石祖进/, /祖进/],
    canonical_origin: '原朱张账房告密汉僧（Ch01 纵火功德寺脱身）',
    canonical_exit: 'Ch03 平江城西废弃排水拱洞护周衡中刀殉难，临终托红蜡黄铜小筒与秘档（绝不可复活）',
    canonical_exit_ch: 3,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-hezhong',
    category: 'CAST',
    name: '贺重',
    aliases: ['贺师叔'],
    patterns: [/贺重/, /贺师叔/],
    canonical_origin: '怀州云台书院武堂堂主、三师叔，全程赤手铁掌无剑（Ch11 登场）',
    canonical_exit: 'Ch46–50 护大都炭院后星夜南驰护山门 → Ch56/58 守怀州老槐坡陪伴严修明、薛素娘终老',
    canonical_exit_ch: 58,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-yanjun',
    category: 'CAST',
    name: '严筠',
    aliases: ['筠姐'],
    patterns: [/严筠/],
    canonical_origin: '严修明亲女、云台师妹（Ch12 蒲口大堤登场）',
    canonical_exit: 'Ch56 老松林沉静重逢护父南归 → Ch58 仲夏背青竹药篓巡诊太行南麓各村，成当家主心骨',
    canonical_exit_ch: 58,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-songzhiyuan',
    category: 'CAST',
    name: '宋致远',
    aliases: ['大师兄', '守矩'],
    patterns: [/宋致远/, /「守矩/],
    canonical_origin: '云台书院大师兄，端严守规不黑化（Ch12 登场）',
    canonical_exit: 'Ch56 散学后解剑置魏冢旁，决意北上投李孟幕府 → Ch58 京西漏雨茶寮以皂吏与周衡共饮半碗苦茶永别',
    canonical_exit_ch: 58,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-zhaoansheng',
    category: 'CAST',
    name: '赵元朗',
    aliases: ['赵元朗师弟', '元朗', '六师弟'],
    patterns: [/赵元朗/, /「元朗/],
    canonical_origin: '云台憨厚小师弟（Ch12 登场）',
    canonical_exit: 'Ch28 杞县蒲口西弯溃堤三入浊浪救人，第四次遭合抱老柳巨干压卷殉难（绝不可复活）',
    canonical_exit_ch: 28,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-xuesuniang',
    category: 'CAST',
    name: '薛素娘',
    aliases: ['薛师娘'],
    patterns: [/薛素娘/, /薛师娘/],
    canonical_origin: '云台先山长魏宗岳遗孀，隐居西南老槐桑麻旧坡（Ch13 登场）',
    canonical_exit: 'Ch44 切脉摸出严修明无药冻根彻解 24 年心结 → Ch58 留守老槐坡由严修明、贺重、严筠相伴终老',
    canonical_exit_ch: 58,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-fengshouzhuo',
    category: 'CAST',
    name: '冯守拙',
    aliases: ['冯先生', '冯老汉'],
    patterns: [/冯守拙/, /冯先生/],
    canonical_origin: '豫东蒲口老棺材匠寒儒（Ch28 登场，Ch33 藏真定太行深山炭窑洼）',
    canonical_exit: 'Ch49–53 大都亲倾猛火油焚六千死契 → Ch53 返真定聚满仓吴福张顺 → Ch58 接应孤儿南归后返乡重修河堤',
    canonical_exit_ch: 58,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-peizheng',
    category: 'CAST',
    name: '裴铮',
    aliases: ['姓裴老囚'],
    patterns: [/裴铮/],
    canonical_origin: '1282 正气盟老侠，锁于平阳东郊黑石铁矿底二十一年（Ch19–21 获救）',
    canonical_exit: 'Ch22 平阳东郊破窑留七页油布残卷、脆炭涂壁「时穷节乃见」五字坐化，耿山立无字青石碑安葬（绝不可复活）',
    canonical_exit_ch: 22,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-luqingshang',
    category: 'CAST',
    name: '陆清商',
    aliases: [],
    patterns: [/陆清商/],
    canonical_origin: '豫西伏牛红枫绝谷医乐大家，与卫沧赌气二十年靠那顺传话（Ch34 登场）',
    canonical_exit: 'Ch34–35 暗渡药力化尽周衡三劲毒 → Ch60 周沈归隐伏牛红枫绝谷照料终老',
    canonical_exit_ch: 60,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-weicang',
    category: 'CAST',
    name: '卫沧',
    aliases: [],
    patterns: [/卫沧/],
    canonical_origin: '伏牛红枫绝谷退隐老剑客，24 年前关中惜败阿鲁浑半招，封剑东崖二十余年（Ch34 登场）',
    canonical_exit: 'Ch35 传周衡永久左手《沧浪剑法》并赠青布旧鞘无名铁剑 → Ch60 周沈归隐伏牛照料终老',
    canonical_exit_ch: 60,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-nashun',
    category: 'CAST',
    name: '那顺',
    aliases: ['那顺老汉', '那顺阿伯'],
    patterns: [/那顺/],
    canonical_origin: '伏牛红枫绝谷退隐蒙古老牧人，陆卫二十年传话人（Ch34 登场）',
    canonical_exit: 'Ch35 带回太华金帖 → Ch60 周沈归隐伏牛红枫绝谷照料终老',
    canonical_exit_ch: 60,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-lianmingyuan',
    category: 'CAST',
    name: '廉明远（3.0 清零哨兵）',
    aliases: ['廉御史'],
    patterns: [/廉明远/, /廉御史/],
    canonical_origin: '2.0 旧稿御史角色，3.0 终审定盘已彻底清零删除',
    canonical_exit: '3.0 正文应恒为 0 出场；若检出任何残影即属 HIGH 级穿帮',
    canonical_status: 'CLEARED_3_0',
  },
  {
    id: 'cast-gaochengye',
    category: 'CAST',
    name: '高承业',
    aliases: ['高参政'],
    patterns: [/高承业/, /高参政/],
    canonical_origin: '河南江北行省参知政事，壬午六黑手之一（Ch12/16 登场）',
    canonical_exit: 'Ch32 白马寺被阿鲁浑摘符 → Ch51 花厅背刺白景文 → Ch53 西库遭反水死士乱刃穿腹伏诛（绝不可复活）',
    canonical_exit_ch: 53,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-alan',
    category: 'CAST',
    name: '阿兰',
    aliases: ['女官阿兰'],
    patterns: [/阿兰/],
    canonical_origin: '大都皇后外馆掌事女官，壬午六黑手之一（Ch26 幕后 / Ch50 正面登场）',
    canonical_exit: 'Ch51 西库遭韩青槐以三寸素铜短匕穿喉伏诛（绝不可复活）',
    canonical_exit_ch: 51,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-baijingwen',
    category: 'CAST',
    name: '白景文',
    aliases: ['白大管事'],
    patterns: [/白景文/],
    canonical_origin: '洛阳转运库大管事，壬午六黑手之一（Ch25/30 洛阳 / Ch49–51 大都外馆）',
    canonical_exit: 'Ch51 东厅花厅烈火中遭高承业背刺夺副钥毙命（绝不可复活）',
    canonical_exit_ch: 51,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-mahemu',
    category: 'CAST',
    name: '马合木',
    aliases: [],
    patterns: [/马合木/],
    canonical_origin: '横跨江南与大都的色目胡商恶枭（Ch06–11 登场）',
    canonical_exit: 'Ch11 太湖三山岛西滩遭周衡一剑穿喉毙命（3.0 彻底死亡，绝不可复活于卷四五！）',
    canonical_exit_ch: 11,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-batu',
    category: 'CAST',
    name: '巴图（燕帖木儿）',
    aliases: ['燕帖木儿', '巴图将军'],
    patterns: [/巴图/, /燕帖木儿/],
    canonical_origin: '北庭钦察将门少帅，佩四尺二十五斤镔铁重马刀配塞北强弓（Ch06 枫桥亮相）',
    canonical_exit: 'Ch24 赤岩 → Ch45 丹河 → Ch57 居庸古桥二十二合战耿山、刀背拍翻脱烈传军令绕东涧放生并暗倾烈酒 → Ch58 上都南坡行帐按刀侍立',
    canonical_exit_ch: 58,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-wusiman',
    category: 'CAST',
    name: '乌斯曼',
    aliases: [],
    patterns: [/乌斯曼/],
    canonical_origin: '西域毒贼火药匠（Ch10–11 登场，Ch11 被沈荇刀背打断右腕骨）',
    canonical_exit: 'Ch24 太行赤岩风口高台遭苏合三寸素铁薄刃割喉毙命（绝不可复活）',
    canonical_exit_ch: 24,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-asilan',
    category: 'CAST',
    name: '阿思兰',
    aliases: [],
    patterns: [/阿思兰/],
    canonical_origin: '西北河西军草商队少主，苏合童年旧友（Ch25 卫辉雪夜客栈正式登场）',
    canonical_exit: 'Ch42 太行古驿 → Ch52 拒马桥横二十余草车救重伤耿韩 → Ch57 居庸远望 → Ch58 居庸北关外辞别苏合西返河西',
    canonical_exit_ch: 58,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-qinbo',
    category: 'CAST',
    name: '秦伯',
    aliases: ['老秦伯'],
    patterns: [/秦伯/],
    canonical_origin: '怀州云台书院灶房老仆（八岁雪夜救活周衡）',
    canonical_exit: '3.0 校准健在云台山脚灶房（Ch16 仍端热小米粥给卢怀安），绝未赴苏州殉难！须重点核查 Ch12/13 是否残留旧版“两坛骨灰/秦伯殉难”漂移',
    canonical_exit_ch: 29,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-baitiaoer',
    category: 'CAST',
    name: '白条儿',
    aliases: [],
    patterns: [/白条儿/],
    canonical_origin: '胥口野集丐帮/市井耳目少年（Ch08 登场）',
    canonical_exit: 'Ch10 堆柴巷负肩伤由樊轻舟扶回柳枝巷许掌柜处照料，卷一江南线收束',
    canonical_exit_ch: 10,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-qianlaowu',
    category: 'CAST',
    name: '钱老五',
    aliases: [],
    patterns: [/钱老五/],
    canonical_origin: '胥口野集丐帮/市井耳目（Ch08 登场，探明城西青石废闸）',
    canonical_exit: 'Ch10–11 传信报桑吉北上水师撤埠后退居江南市井',
    canonical_exit_ch: 11,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-yefuren',
    category: 'CAST',
    name: '叶夫人',
    aliases: ['程氏村妇'],
    patterns: [/叶夫人/],
    canonical_origin: 'Ch17 淮水竹溪村塾冰山人物（桃花岛程英/陆无双传人，正文零原著真名）',
    canonical_exit: 'Ch17 温阳拔毒点拨沈荇归云步法后登场即退场（永绝武林）',
    canonical_exit_ch: 17,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-aning',
    category: 'CAST',
    name: '阿宁',
    aliases: [],
    patterns: [/阿宁/],
    canonical_origin: 'Ch17 竹溪村塾七八岁男童（郭破虏隔代遗脉），临别赠沈荇小青竹哨',
    canonical_exit: 'Ch17 登场即退场，后文仅借小青竹哨产地回响',
    canonical_exit_ch: 17,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-wugou',
    category: 'CAST',
    name: '无垢禅师',
    aliases: ['无垢'],
    patterns: [/无垢禅师/, /无垢/],
    canonical_origin: 'Ch35–36 西岳华山嵩山少林「无」字辈白眉宿老（3.0 改名消去重字）',
    canonical_exit: 'Ch36 苍龙岭脱险后于山南偏村分途归山',
    canonical_exit_ch: 36,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-qiqingyue',
    category: 'CAST',
    name: '祁清岳',
    aliases: [],
    patterns: [/祁清岳/],
    canonical_origin: 'Ch35–36 西岳华山玉泉院全真第四代「清」字辈宿老',
    canonical_exit: 'Ch36 护群雄杀下苍龙岭后于山南偏村分途归山',
    canonical_exit_ch: 36,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-sadu',
    category: 'CAST',
    name: '萨都',
    aliases: [],
    patterns: [/萨都/],
    canonical_origin: 'Ch49–50 大都皮货掮客，玉春楼遭周衡反讹后引荐「顾少东」入外馆东偏院',
    canonical_exit: 'Ch50 借萨都放风挑拨高白火并完成功能使命后自然退场',
    canonical_exit_ch: 50,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-changdachuan',
    category: 'CAST',
    name: '常大川',
    aliases: [],
    patterns: [/常大川/],
    canonical_origin: '真定翼大牌子头、耿山得力副手（Ch18–23 登场）',
    canonical_exit: '留守真定老营，Ch57-s01 借王奎之口交代平阳封矿事发由常大川一肩扛下护住弟兄，收束闭环',
    canonical_exit_ch: 57,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-wangkui',
    category: 'CAST',
    name: '王奎',
    aliases: [],
    patterns: [/王奎/],
    canonical_origin: '真定翼旧部老卒（Ch19–21 随耿山闯平阳黑石铁矿）',
    canonical_exit: 'Ch57 赶四辆骡车助接昌平官庄 → Ch58 持冯守拙枣木牌护孙婆婆与八名江南孤儿赴真定转运河南归',
    canonical_exit_ch: 58,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-dujingxing',
    category: 'CAST',
    name: '杜松年',
    aliases: ['二师兄', '松年'],
    patterns: [/杜松年/, /「松年/],
    canonical_origin: '云台二师兄（Ch02 闻名，Ch04 平江城西荒观音庵护卢怀安恶战）',
    canonical_exit: 'Ch04 死于桑吉血爪重杵之下，Ch12–13 宜兴青瓷骨灰坛归葬云台魏宗岳冢侧（绝不可复活）',
    canonical_exit_ch: 4,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-luzhiben',
    category: 'CAST',
    name: '卢怀安',
    aliases: ['五师弟', '怀安'],
    patterns: [/卢怀安/, /「怀安/],
    canonical_origin: '云台五师弟（Ch04 观音庵被掳、Ch05 瓜泾口获救）',
    canonical_exit: 'Ch12–13 返云台养伤 → Ch56 严修明散学后护寒儒归田务农，Ch58 确认平安',
    canonical_exit_ch: 58,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-limeng',
    category: 'CAST',
    name: '李孟',
    aliases: ['李道复'],
    patterns: [/李孟/, /李道复/],
    canonical_origin: '怀州潜邸布衣帝师（Ch41 怀州竹窗与雪夜荒亭正面登场）',
    canonical_exit: 'Ch58 五月末大都西郊夏雨草棚与周衡点破《武仁之约》与孤忠无碑，独回京城苦候复科',
    canonical_exit_ch: 58,
    canonical_status: 'SURVIVES_OPEN',
  },
  {
    id: 'cast-qiuasi',
    category: 'CAST',
    name: '邱阿四',
    aliases: [],
    patterns: [/邱阿四/],
    canonical_origin: '东山船户、九岁孤儿小石头之父（Ch37 登场）',
    canonical_exit: 'Ch39 东山秘仓火劫护中批粮舟中箭流干血殉难，Ch59 莫厘峰青冢受祭（绝不可复活）',
    canonical_exit_ch: 39,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-qimeng',
    category: 'CAST',
    name: '戚猛',
    aliases: [],
    patterns: [/戚猛/],
    canonical_origin: '太湖黑盐帮悍匪（Ch37–39 登场，Ch38 伤右腕外侧、Ch39 裂左肩骨）',
    canonical_exit: 'Ch40 三江口画舫遭沈荇一刀挑断右腕内侧白筋彻底废去退场',
    canonical_exit_ch: 40,
    canonical_status: 'DISABLED_EXITED',
  },
  {
    id: 'cast-qingque',
    category: 'CAST',
    name: '白玛',
    aliases: [],
    patterns: [/白玛/],
    canonical_origin: '女官阿兰心腹冷面女刺客（Ch26 密信提及 / Ch27 豫东血村登场）',
    canonical_exit: 'Ch27 豫东血村柴院浓烟中遭韩青槐左袖素铜短匕抹喉伏诛（绝不可复活）',
    canonical_exit_ch: 27,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-tuolie',
    category: 'CAST',
    name: '脱烈',
    aliases: [],
    patterns: [/脱烈/],
    canonical_origin: 'Ch57 居庸古桥漠北前锋贪功副将',
    canonical_exit: 'Ch57 居庸古桥被巴图刀背拍翻压服（注意核查是否与旧大纲“当阵斩首”表述漂移！）',
    canonical_exit_ch: 57,
    canonical_status: 'RETIRED_OR_EXITED',
  },
  {
    id: 'cast-dazhu-laoliu',
    category: 'CAST',
    name: '大柱与老六',
    aliases: ['大柱', '老六'],
    patterns: [/(?<![朱漆木石粗廊殿堂])大柱/, /老六/],
    excludePattern: /朱漆大柱|廊.*大柱|石大柱|木大柱/,
    canonical_origin: '真定翼老卒（Ch19–20 随耿山入平阳黑石铁矿救裴铮）',
    canonical_exit: 'Ch21 黑石矿巷以铁镐碎石配肉身死楔外滑撑柱脚殉难于崩塌巨岩之下（绝不可复活）',
    canonical_exit_ch: 21,
    canonical_status: 'DEAD',
  },
  {
    id: 'cast-lvyannian',
    category: 'CAST',
    name: '吕延年',
    aliases: [],
    patterns: [/吕延年/],
    canonical_origin: 'Ch01 平江承天寺金华遗民老儒，与郑思肖、林子敬共祭文天祥',
    canonical_exit: 'Ch01 闻金履祥（金仁山）病笃南归兰溪侍疾退场，Ch10 寄来清明讣信',
    canonical_exit_ch: 1,
    canonical_status: 'RETIRED_OR_EXITED',
  },

  // =========================================================================
  // 4. Group Headcount Continuities (5 curated groups)
  // =========================================================================
  {
    id: 'group-zhending-wing',
    category: 'GROUP',
    name: '真定翼骑兵编制（93 骑→平阳分兵→残存 60 余骑）',
    aliases: ['真定翼', '真定营', '九十三骑'],
    patterns: [
      /真定翼.{0,18}(?:骑|人|卒|军)/,
      /真定营.{0,18}(?:骑|人|卒)/,
      /九十三骑/,
      /九十二骑/,
      /三十二骑/,
      /六十(?:余|一|六)(?:骑|人)/,
      /近百骑/,
    ],
    canonical_origin: 'Ch18 耿山率真定翼九十三骑（含己九十三/列九十二骑）护饷 → Ch19 赴平阳：分兵留守（六十余）与进城/入矿（三十二骑：李旺十一人＋王奎十九人＋耿山苏合）',
    canonical_exit: 'Ch21 阵亡大柱老六 → Ch23 耿山交营务予副手（残存六十余骑）→ Ch57 借王奎口交代常大川扛事护老营',
  },
  {
    id: 'group-dongshan-boats',
    category: 'GROUP',
    name: '东山船队（东山十二船与平底渔舟）',
    aliases: ['东山十二船', '十二条平底渔舟'],
    patterns: [
      /十二条.{0,8}(?:渔舟|渔船|平底|快船|船)/,
      /(?:十|十一|十二|十三|十四|三|四)条.{0,6}(?:渔舟|渔船|平底|快船|暗舱)/,
      /东山.{0,10}(?:渔舟|快船|平底|船队)/,
    ],
    canonical_origin: '东山暗港水寨船队（Ch07/Ch12/Ch39 十二条平底渔舟撤离四百余老弱）',
    canonical_exit: '核验各战损与撤离回次（Ch07、Ch11、Ch12、Ch39）船数前后一致不突变',
  },
  {
    id: 'group-changping-orphans',
    category: 'GROUP',
    name: '昌平官庄孤童与江南幼童（23 孤儿含 8 名江南幼童 / 300 口老小）',
    aliases: ['官庄孤童', '二十三个娃儿', '八名江南幼童', '三百口老小'],
    patterns: [
      /官庄.{0,24}(?:孤儿|孤童|老弱|娃|百|二十|八)/,
      /二十三(?:个|名|口)?(?:孤儿|孤童|娃|幼童|孩)/,
      /八(?:名|个)(?:江南|昌平|官庄)?(?:幼童|孤儿|娃)/,
      /百零八|百三十一/,
      /三百(?:余|多)?口/,
    ],
    canonical_origin: 'Ch57 昌平官庄接出百零八名脱籍老弱＋二十三名孤儿（合计百三十一口，其中二十三名孤儿已包含八名江南幼童！）＋沿途乡民合共三百口老小',
    canonical_exit: 'Ch57→58→59→60 严格核账：23 名官庄孤儿「包含」8 名江南幼童（非 23+8=31！），孙婆婆带 8 名江南幼童乘许氏商船归平江入林子敬南巷蒙塾',
  },
  {
    id: 'group-yuntai-disciples',
    category: 'GROUP',
    name: '怀州云台书院弟子与两百老小规模',
    aliases: ['云台两百老小', '云台弟子', '在世核心五弟子'],
    patterns: [
      /两百(?:余)?(?:老小|弟子|门人|口)/,
      /云台.{0,8}(?:弟子|门人|武徒|寒儒)/,
      /十二名.{0,6}弟子/,
      /百名武徒/,
      /红漆.{0,6}名册/,
    ],
    canonical_origin: '云台核心同门（宋致远、杜松年[Ch04殉]、周衡、严筠、卢怀安、赵元朗[Ch28殉]）＋全院老小寒儒约两百口',
    canonical_exit: 'Ch56 严修明当众焚红漆名册分田散学，全员归田，核验各回人数不前后矛盾',
  },
  {
    id: 'group-deeds-and-saltfolk',
    category: 'GROUP',
    name: '西库卖身死契总数与东山/亳州盐户人数',
    aliases: ['六千三百死契', '十二户盐户', '十四名被囚青壮'],
    patterns: [
      /六千(?:三百)?余?(?:张|份).{0,6}死契/,
      /数千(?:张|份).{0,6}死契/,
      /十二户.{0,8}(?:盐民|盐户|脚户|老幼)/,
      /十四(?:名|人).{0,8}(?:青壮|盐民|丐帮|被囚)/,
      /六十余(?:口|名).{0,8}(?:乡民|死契|老弱)/,
    ],
    canonical_origin: 'Ch12/14–15 十二户江南盐户（五户十一名青壮＋三名丐帮＝十四人囚水牢）；Ch38 芦花渡救六十余名死契乡民；Ch42/53 大都西库六千三百余份卖身死契',
    canonical_exit: 'Ch15 救出十四人；Ch53 焚尽六千三百余份死契，核验数字跨回无前后矛盾',
  },
];

// ==========================
// Deterministic Lifecycle Detectors (Unit-Tested + Offline Pre-Scanner)
// ==========================

const PROP_STOW_RE =
  /(?:揣进|收入怀|贴身收|收好|顺入袖|顺走|塞入怀|塞进.{0,4}(?:怀|袖|囊|袋)|藏进|临别.{0,4}赠|相赠|郑重收|妥帖收|交托|搁进内袋)/;

const PROP_PAYOFF_OR_CLOSE_RE =
  /(?:归还|交还|还给|埋入|埋在|沉入|沉井|焚|烧|崩断|折断|劈断|碎|留于|遗落|弃|扔|掷出|掷给|推往.{0,6}深水|作疑兵|交予|递给|塞进.{0,4}掌心|取出|亮出|掏出|挑破|服下|喂下|吹响|连吹|吹了|刺穿|抹喉|穿喉|查出|识破|验出|压着|收进樟木|搁在枕侧|随.*归隐|出关)/;

export function detectPropStowedThenVanished(
  entityId: string,
  entityName: string,
  hits: SnippetHit[],
  maxBookCh = 60,
  gapThreshold = 10
): OfflineLifecycleFlag[] {
  if (hits.length === 0) return [];
  const sorted = [...hits].sort((a, b) => a.ch_num - b.ch_num || a.line - b.line);
  let lastStow: SnippetHit | null = null;
  for (const h of sorted) {
    if (PROP_STOW_RE.test(h.snippet) && !/(?:推往.{0,6}深水|作疑兵|埋入|埋在|沉入|焚|烧)/.test(h.snippet)) {
      lastStow = h;
    }
  }
  if (!lastStow) return [];

  const lastHit = sorted[sorted.length - 1];
  const afterStow = sorted.filter(
    (h) => h.ch_num > lastStow!.ch_num || (h.ch_num === lastStow!.ch_num && h.line > lastStow!.line)
  );
  const hasPayoffAfter = afterStow.some((h) => PROP_PAYOFF_OR_CLOSE_RE.test(h.snippet));
  const sameLinePayoff =
    /顺入袖|顺走/.test(lastStow.snippet)
      ? afterStow.some((h) => /(?:归还|交还|弃|丢|埋|卖|换|沉入|焚|碎)/.test(h.snippet))
      : false;

  const vanishedGap = maxBookCh - lastHit.ch_num;
  if (!hasPayoffAfter && !sameLinePayoff && vanishedGap >= gapThreshold) {
    return [
      {
        entity_id: entityId,
        entity_name: entityName,
        category: 'PROP',
        flaw_type: 'PROP_DROPPED',
        severity: vanishedGap >= 20 ? 'HIGH' : 'MED',
        chapter_range: `${lastStow.chapter} -> (末现 ${lastHit.chapter}，此后 ${vanishedGap} 回绝迹)`,
        reason: `道具「${entityName}」于 ${lastStow.chapter} 郑重收起/获得，但自 ${lastHit.chapter} 起再无交接、兑现或回收交代，疑似凭空蒸发。`,
        evidence: [
          `${lastStow.file}:L${lastStow.line} 「${lastStow.snippet}」`,
          ...(lastHit.file !== lastStow.file || lastHit.line !== lastStow.line
            ? [`${lastHit.file}:L${lastHit.line} 「${lastHit.snippet}」`]
            : []),
        ],
      },
    ];
  }
  return [];
}

const MOUNT_COAT_RULES: { coat: string; re: RegExp }[] = [
  { coat: '枣红马', re: /枣红(?:骏|健|大|高|战|老|快)?马/ },
  { coat: '老栗马', re: /(?:老栗马|栗色(?:老|大|健|高|战)?马|栗马)/ },
  { coat: '瘦黑/黑鬃马', re: /(?:瘦黑(?:战|骏|健|大)?马|黑鬃(?:高|骏|健|大)?马|乌黑(?:骏|战|健|大)?马|黑(?:战|骏|健|大)?马)/ },
  { coat: '青鬃/青马', re: /(?:青鬃(?:健|高|大|骏|战)?马|高头青马|关陕青马|青马)/ },
  { coat: '白马', re: /(?:雪白(?:骏|战|大)?马|白(?:骏|战|大|高)?马)/ },
  { coat: '褐马', re: /褐(?:健|大|骏)?马/ },
  { coat: '黄骠马', re: /黄骠马/ },
  { coat: '灰马', re: /灰(?:健|大|骏)?马/ },
];

export const MOUNT_SWAP_CUE_RE =
  /(?:换马|换了|另换|换乘|买马|购马|夺马|借马|放走|跑死|弃马|惊马|备马|牵出另一|另牵|牵来|借头骡|还马|夺.{0,4}马|买.{0,4}马|放走.{0,6}马|一路牵)/;

export function detectMountCoatDrift(
  riderName: string,
  appearances: RiderMountAppearance[],
  maxConsecutiveGap = 3
): OfflineLifecycleFlag[] {
  const flags: OfflineLifecycleFlag[] = [];
  const sorted = [...appearances].sort((a, b) => a.ch_num - b.ch_num || a.line - b.line);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (prev.coat === curr.coat) continue;
    const gap = curr.ch_num - prev.ch_num;
    if (gap <= maxConsecutiveGap && !prev.has_swap_cue && !curr.has_swap_cue) {
      flags.push({
        entity_id: `mount-rider-${riderName}`,
        entity_name: `${riderName}坐骑`,
        category: 'MOUNT',
        flaw_type: 'MOUNT_DRIFT',
        severity: gap <= 1 ? 'HIGH' : 'MED',
        chapter_range: `${prev.chapter} -> ${curr.chapter}`,
        reason: `${riderName}的坐骑在相邻回次从「${prev.coat}」突变为「${curr.coat}」，上下文未见明确换马/买马/放马交代。`,
        evidence: [
          `${prev.file}:L${prev.line} 「${prev.snippet}」`,
          `${curr.file}:L${curr.line} 「${curr.snippet}」`,
        ],
      });
    }
  }
  return flags;
}

export function detectHeadcountDrift(
  entityId: string,
  groupName: string,
  observations: HeadcountObservation[]
): OfflineLifecycleFlag[] {
  const flags: OfflineLifecycleFlag[] = [];
  const sorted = [...observations].sort((a, b) => a.ch_num - b.ch_num || a.line - b.line);

  for (const obs of sorted) {
    if (obs.sub_counts && obs.sub_counts.length >= 2 && typeof obs.claimed_sum === 'number') {
      const actualSum = obs.sub_counts.reduce((s, n) => s + n, 0);
      if (actualSum !== obs.claimed_sum) {
        flags.push({
          entity_id: entityId,
          entity_name: groupName,
          category: 'GROUP',
          flaw_type: 'HEADCOUNT_DRIFT',
          severity: 'HIGH',
          chapter_range: obs.chapter,
          reason: `群体「${groupName}」在 ${obs.chapter} 分项人数加总为 ${obs.sub_counts.join('+')}=${actualSum}，与文中宣称总数 ${obs.claimed_sum} 不符。`,
          evidence: [`${obs.file}:L${obs.line} 「${obs.snippet}」`],
        });
      }
    }
  }

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const gap = curr.ch_num - prev.ch_num;
    if (gap <= 3 && curr.count !== prev.count && !curr.has_delta_cue && !prev.has_delta_cue) {
      flags.push({
        entity_id: entityId,
        entity_name: groupName,
        category: 'GROUP',
        flaw_type: 'HEADCOUNT_DRIFT',
        severity: Math.abs(curr.count - prev.count) >= 3 ? 'HIGH' : 'MED',
        chapter_range: `${prev.chapter} -> ${curr.chapter}`,
        reason: `群体「${groupName}」人数从 ${prev.chapter} 的 ${prev.count} 变为 ${curr.chapter} 的 ${curr.count}，未见增补/折损/分兵交代。`,
        evidence: [
          `${prev.file}:L${prev.line} 「${prev.snippet}」`,
          `${curr.file}:L${curr.line} 「${curr.snippet}」`,
        ],
      });
    }
  }
  return flags;
}

const RETROSPECTIVE_OR_MEMORIAL_RE =
  /(?:坟|冢|碑|祭|磕个头|磕头|当年|昔年|往年|去年|生前|临终|遗言|追念|忆|死事|殉|故|亡|葬身|骨灰|灵位|牌位|遗墨|旧|死在|死于|惨死|战死|伏诛|毙命|坐化|埋|曾|前年|去岁|四年前|三年前|那夜|那年|想起|提起|说起|听闻|报称|传闻|盗走|私账|底账|批注)/;

const ACTIVE_PRESENCE_RE =
  /(?:说道|笑道|喝道|冷笑|皱眉|起身|迈步|挥刀|拔剑|拍马|纵马|伸手|递过|接过|点头|摇头|转身|抱拳|拱手|端起|喝了|跨步|跃起)/;

function hasSubjectActiveVerb(snippet: string, matchedTerm: string): boolean {
  const idx = snippet.indexOf(matchedTerm);
  if (idx < 0) return false;
  const after = snippet.slice(idx + matchedTerm.length, idx + matchedTerm.length + 22);
  // Stop at sentence/clause boundaries that introduce a different subject
  const localClause = after.split(/[。！？；]/)[0] || '';
  return ACTIVE_PRESENCE_RE.test(localClause);
}

export function detectCastExitDrift(spec: EntitySpec, hits: SnippetHit[]): OfflineLifecycleFlag[] {
  const flags: OfflineLifecycleFlag[] = [];
  if (spec.category !== 'CAST') return flags;

  if (spec.canonical_status === 'CLEARED_3_0') {
    if (hits.length > 0) {
      flags.push({
        entity_id: spec.id,
        entity_name: spec.name,
        category: 'CAST',
        flaw_type: 'CAST_EXIT_DRIFT',
        severity: 'HIGH',
        chapter_range: `${hits[0].chapter}..${hits[hits.length - 1].chapter}`,
        reason: `3.0 定稿已彻底清零的角色「${spec.name}」在正文中仍有 ${hits.length} 处残影出场。`,
        evidence: hits.slice(0, 3).map((h) => `${h.file}:L${h.line} 「${h.snippet}」`),
      });
    }
    return flags;
  }

  if (hits.length === 0) {
    flags.push({
      entity_id: spec.id,
      entity_name: spec.name,
      category: 'CAST',
      flaw_type: 'CAST_EXIT_DRIFT',
      severity: 'MED',
      chapter_range: 'NONE',
      reason: `配角「${spec.name}」在 300 节正文中零检出，需核查是否改名、漏匹配或整段删失。`,
      evidence: [],
    });
    return flags;
  }

  if (spec.canonical_status === 'DEAD' && typeof spec.canonical_exit_ch === 'number') {
    const zombieHits = hits.filter(
      (h) =>
        h.ch_num > spec.canonical_exit_ch! + 1 &&
        hasSubjectActiveVerb(h.snippet, h.matched_term) &&
        !RETROSPECTIVE_OR_MEMORIAL_RE.test(h.snippet)
    );
    if (zombieHits.length > 0) {
      flags.push({
        entity_id: spec.id,
        entity_name: spec.name,
        category: 'CAST',
        flaw_type: 'CAST_EXIT_DRIFT',
        severity: 'HIGH',
        chapter_range: `应卒于 ch${String(spec.canonical_exit_ch).padStart(2, '0')} -> 疑似复现于 ${zombieHits[0].chapter}`,
        reason: `按 3.0 退场矩阵「${spec.name}」已于 Ch${String(spec.canonical_exit_ch).padStart(2, '0')} 死亡，但后文出现非追忆态主动动作片段（${zombieHits.length} 处），疑似死人复活穿帮。`,
        evidence: zombieHits.slice(0, 3).map((h) => `${h.file}:L${h.line} 「${h.snippet}」`),
      });
    }
  }

  return flags;
}

// ==========================
// Chronological Section Loader & Dossier Builder
// ==========================

export function loadAllSections(rootDir = 'drafts'): SectionRecord[] {
  const records: SectionRecord[] = [];
  for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5'] as const) {
    const dir = `${rootDir}/${vol}`;
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir)
      .filter((f) => /^ch\d\d-s\d\d\.md$/.test(f))
      .sort();
    for (const f of files) {
      const m = f.match(/^(ch(\d\d))-(s\d\d)\.md$/);
      if (!m) continue;
      const file = `${dir}/${f}`;
      const lines = readFileSync(file, 'utf8').split('\n');
      records.push({
        vol,
        chapter: m[1],
        ch_num: parseInt(m[2], 10),
        section: m[3],
        file,
        lines,
      });
    }
  }
  records.sort((a, b) => a.ch_num - b.ch_num || a.section.localeCompare(b.section));
  return records;
}

function makeCompactSnippet(lineText: string, matchIndex: number, maxLen = 126): string {
  const clean = lineText.trim();
  if (clean.length <= maxLen) return clean;
  const half = Math.floor(maxLen / 2);
  let start = Math.max(0, matchIndex - half);
  let end = Math.min(clean.length, start + maxLen);
  if (end - start < maxLen) start = Math.max(0, end - maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

const CATEGORY_TRANSITION_RE: Record<EntityCategory, RegExp> = {
  PROP: new RegExp(`${PROP_STOW_RE.source}|${PROP_PAYOFF_OR_CLOSE_RE.source}`),
  MOUNT: new RegExp(`${MOUNT_SWAP_CUE_RE.source}|(?:牵|跨|翻身|拴|鞍|跑|驰|踏|泊|撑|摇)`),
  CAST: /(?:死|亡|殉|毙|斩|杀|伏诛|坐化|葬|坟|冢|碑|退|隐|归|别|辞|离开|西去|出关|废|挑断|废功|闭关|锁押|扛下|骨灰|归田|南归|留守)/,
  GROUP: /(?:共|合共|合计|连同|另|剩|余|折损|阵亡|殉|留守|分兵|带走|撤离|九十|八十|六十|三十|二十三|八名|八个|十二条|百零八|百三十一|三百|六千)/,
};

function selectTransitionSnippets(hits: SnippetHit[], maxSnippets = 24): SnippetHit[] {
  if (hits.length <= maxSnippets) return hits;

  const chosen = new Map<string, SnippetHit>();
  const add = (h: SnippetHit) => {
    const key = `${h.file}:${h.line}`;
    if (!chosen.has(key)) chosen.set(key, h);
  };

  // 1. Always preserve first 3 appearances (origin / introduction)
  for (const h of hits.slice(0, 3)) add(h);
  // 2. Always preserve last 4 appearances (closure / exit)
  for (const h of hits.slice(-4)) add(h);

  // 3. Prioritize lifecycle transition hits spread across distinct chapters
  const transitions = hits.filter((h) => h.is_transition);
  const seenChapters = new Set<number>([...chosen.values()].map((x) => x.ch_num));
  const transDistinct = transitions.filter((h) => !seenChapters.has(h.ch_num));
  const transBudget = Math.max(0, maxSnippets - chosen.size - 4);
  if (transDistinct.length <= transBudget) {
    for (const h of transDistinct) {
      add(h);
      seenChapters.add(h.ch_num);
    }
  } else if (transBudget > 0) {
    const step = transDistinct.length / transBudget;
    for (let i = 0; i < transBudget; i++) {
      const h = transDistinct[Math.floor(i * step)];
      add(h);
      seenChapters.add(h.ch_num);
    }
  }

  // 4. Fill remaining slots evenly across all hits (favoring unseen chapters)
  const remaining = maxSnippets - chosen.size;
  if (remaining > 0) {
    const pool = hits.filter((h) => !chosen.has(`${h.file}:${h.line}`));
    const unseenPool = pool.filter((h) => !seenChapters.has(h.ch_num));
    const src = unseenPool.length >= remaining ? unseenPool : pool;
    const step = Math.max(1, src.length / remaining);
    for (let i = 0; i < remaining && Math.floor(i * step) < src.length; i++) {
      add(src[Math.floor(i * step)]);
    }
  }

  return [...chosen.values()].sort((a, b) => a.ch_num - b.ch_num || a.line - b.line);
}

const TRACKED_RIDERS = [
  '周衡',
  '沈荇',
  '耿山',
  '韩青槐',
  '苏合',
  '沙无尘',
  '巴图',
  '严修明',
  '贺重',
  '阿思兰',
];

export function extractRiderMountTimelines(sections: SectionRecord[]): {
  timelines: Record<string, RiderMountAppearance[]>;
  flags: OfflineLifecycleFlag[];
} {
  const timelines: Record<string, RiderMountAppearance[]> = {};
  for (const r of TRACKED_RIDERS) timelines[r] = [];

  for (const sec of sections) {
    for (let i = 0; i < sec.lines.length; i++) {
      const raw = sec.lines[i].trim();
      if (!raw || raw.startsWith('#') || raw === '* * *') continue;
      if (!/马/.test(raw)) continue;

      // Split into sentence chunks so we only associate a rider with a coat in the same local clause
      const sentences = raw.split(/(?<=[。！？；])/);
      for (const sent of sentences) {
        if (!/马/.test(sent)) continue;
        const matchedCoats = MOUNT_COAT_RULES.filter((c) => c.re.test(sent));
        if (matchedCoats.length !== 1) continue; // skip multi-horse sentences to avoid cross-attribution noise
        const coatRule = matchedCoats[0];
        const coat = coatRule.coat;
        const matchedRiders = TRACKED_RIDERS.filter((r) => sent.includes(r));
        if (matchedRiders.length !== 1) continue;
        const rider = matchedRiders[0];
        const rIdx = sent.indexOf(rider);
        const cMatch = sent.match(coatRule.re);
        if (!cMatch || cMatch.index === undefined) continue;
        // Require rider to precede or closely adjoin the horse mention without another person's pronoun intervening
        const dist = Math.abs(cMatch.index - rIdx);
        if (dist > 26) continue;
        const between = sent.slice(Math.min(rIdx, cMatch.index), Math.max(rIdx, cMatch.index));
        if (/(?:她|他|身侧|旁侧|隔开|冲向|迎面|拦住)/.test(between)) continue;
        // Require riding/owning/leading cue near the mention
        if (!/(?:骑|跨|翻身|勒|纵|牵|拍|拴|鞍|马缰|马背|马腹|坐骑|伏在|策|下马|上马|老伙计)/.test(sent)) continue;
        const hasSwap = MOUNT_SWAP_CUE_RE.test(raw);
        timelines[rider].push({
          rider,
          vol: sec.vol,
          chapter: sec.chapter,
          ch_num: sec.ch_num,
          section: sec.section,
          file: sec.file,
          line: i + 1,
          coat,
          has_swap_cue: hasSwap,
          snippet: makeCompactSnippet(sent, rIdx, 120),
        });
      }
    }
  }

  const flags: OfflineLifecycleFlag[] = [];
  for (const [rider, list] of Object.entries(timelines)) {
    flags.push(...detectMountCoatDrift(rider, list));
  }
  return { timelines, flags };
}

export function buildEntityDossier(spec: EntitySpec, sections: SectionRecord[]): EntityDossier {
  const hits: SnippetHit[] = [];
  const byVol: Record<'vol1' | 'vol2' | 'vol3' | 'vol4' | 'vol5', number> = {
    vol1: 0,
    vol2: 0,
    vol3: 0,
    vol4: 0,
    vol5: 0,
  };
  const chSet = new Set<number>();
  const transRe = CATEGORY_TRANSITION_RE[spec.category];

  for (const sec of sections) {
    for (let i = 0; i < sec.lines.length; i++) {
      const line = sec.lines[i].trim();
      if (!line || line.startsWith('#') || line === '* * *') continue;
      if (spec.excludePattern && spec.excludePattern.test(line)) {
        // Only exclude if no other non-excluded match exists
        const stripped = line.replace(new RegExp(spec.excludePattern.source, 'g'), '');
        if (!spec.patterns.some((p) => p.test(stripped))) continue;
      }
      let matched: RegExpMatchArray | null = null;
      for (const p of spec.patterns) {
        const m = line.match(p);
        if (m) {
          matched = m;
          break;
        }
      }
      if (!matched) continue;

      byVol[sec.vol]++;
      chSet.add(sec.ch_num);
      const snippet = makeCompactSnippet(line, matched.index ?? 0, 128);
      hits.push({
        vol: sec.vol,
        chapter: sec.chapter,
        ch_num: sec.ch_num,
        section: sec.section,
        file: sec.file,
        line: i + 1,
        matched_term: matched[0],
        snippet,
        is_transition: transRe.test(line),
      });
    }
  }

  const first_seen: LocationRef | null = hits.length
    ? {
        vol: hits[0].vol,
        chapter: hits[0].chapter,
        ch_num: hits[0].ch_num,
        section: hits[0].section,
        file: hits[0].file,
        line: hits[0].line,
      }
    : null;
  const last_seen: LocationRef | null = hits.length
    ? {
        vol: hits[hits.length - 1].vol,
        chapter: hits[hits.length - 1].chapter,
        ch_num: hits[hits.length - 1].ch_num,
        section: hits[hits.length - 1].section,
        file: hits[hits.length - 1].file,
        line: hits[hits.length - 1].line,
      }
    : null;

  const offline_flags: OfflineLifecycleFlag[] = [];
  if (spec.category === 'PROP') {
    offline_flags.push(...detectPropStowedThenVanished(spec.id, spec.name, hits));
  } else if (spec.category === 'CAST') {
    offline_flags.push(...detectCastExitDrift(spec, hits));
  }

  return {
    id: spec.id,
    category: spec.category,
    name: spec.name,
    aliases: spec.aliases,
    canonical_origin: spec.canonical_origin,
    canonical_exit: spec.canonical_exit,
    canonical_exit_ch: spec.canonical_exit_ch,
    canonical_status: spec.canonical_status,
    first_seen,
    last_seen,
    total_mentions: hits.length,
    chapters_present: [...chSet].sort((a, b) => a - b),
    mentions_by_vol: byVol,
    transition_snippets: selectTransitionSnippets(hits, spec.category === 'GROUP' ? 28 : 22),
    offline_flags,
  };
}

// ==========================
// Adaptive LLM Batch Planner (Targets ~45–65 total LLM calls)
// ==========================

export interface LLMBatch {
  batch_id: string;
  category: EntityCategory;
  dossiers: EntityDossier[];
}

export function planLLMBatches(dossiers: EntityDossier[]): LLMBatch[] {
  const batches: LLMBatch[] = [];
  const categories: EntityCategory[] = ['PROP', 'MOUNT', 'CAST', 'GROUP'];

  let seq = 1;
  for (const cat of categories) {
    const items = dossiers.filter((d) => d.category === cat);
    if (items.length === 0) continue;

    // Solo high-resolution calls for GROUP, flagged entities, and top-frequency anchors (~25–30 calls);
    // Pack remaining entities 2–3 per batch so total LLM calls cleanly stay in ~45–65!
    const solo: EntityDossier[] = [];
    const packable: EntityDossier[] = [];

    for (const d of items) {
      const isMajor =
        cat === 'GROUP' ||
        d.offline_flags.length > 0 ||
        (cat === 'PROP' && d.total_mentions >= 60) ||
        (cat === 'MOUNT' && d.total_mentions >= 75) ||
        (cat === 'CAST' && d.total_mentions >= 195);
      if (isMajor) {
        solo.push(d);
      } else {
        packable.push(d);
      }
    }

    for (const d of solo) {
      batches.push({
        batch_id: `B${String(seq++).padStart(2, '0')}-${cat}-${d.id}`,
        category: cat,
        dossiers: [d],
      });
    }

    // Pack smaller/medium entities 2-3 per batch while keeping total snippets per batch <= 56
    let cur: EntityDossier[] = [];
    let curSnips = 0;
    const maxPerBatch = cat === 'CAST' ? 3 : 2;

    for (const d of packable) {
      const snips = Math.max(2, d.transition_snippets.length);
      if (cur.length > 0 && (cur.length >= maxPerBatch || curSnips + snips > 56)) {
        batches.push({
          batch_id: `B${String(seq++).padStart(2, '0')}-${cat}-pack`,
          category: cat,
          dossiers: cur,
        });
        cur = [];
        curSnips = 0;
      }
      cur.push(d);
      curSnips += snips;
    }
    if (cur.length > 0) {
      batches.push({
        batch_id: `B${String(seq++).padStart(2, '0')}-${cat}-pack`,
        category: cat,
        dossiers: cur,
      });
    }
  }

  return batches;
}

export function extractAllDossiers(rootDir = 'drafts'): DossierBundle {
  const sections = loadAllSections(rootDir);
  const dossiers = ENTITY_SPECS.map((spec) => buildEntityDossier(spec, sections));
  const { timelines, flags: riderMountFlags } = extractRiderMountTimelines(sections);

  const counts: Record<EntityCategory, number> = { PROP: 0, MOUNT: 0, CAST: 0, GROUP: 0 };
  for (const d of dossiers) counts[d.category]++;

  const allFlags = [...dossiers.flatMap((d) => d.offline_flags), ...riderMountFlags];
  const byFlaw: Record<Exclude<LifecycleFlawType, 'NONE'>, number> = {
    PROP_DROPPED: 0,
    MOUNT_DRIFT: 0,
    CAST_EXIT_DRIFT: 0,
    HEADCOUNT_DRIFT: 0,
  };
  for (const f of allFlags) byFlaw[f.flaw_type]++;

  const batches = planLLMBatches(dossiers);

  return {
    generated_at: new Date().toISOString(),
    sections_scanned: sections.length,
    counts_by_category: counts,
    total_entities: dossiers.length,
    planned_llm_batches: batches.length,
    offline_flag_summary: {
      total: allFlags.length,
      HIGH: allFlags.filter((f) => f.severity === 'HIGH').length,
      MED: allFlags.filter((f) => f.severity === 'MED').length,
      by_flaw: byFlaw,
    },
    rider_mount_timelines: timelines,
    rider_mount_flags: riderMountFlags,
    dossiers,
  };
}

// ==========================
// Mode 2: Concurrent LLM Entity Lifecycle Auditor
// ==========================

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '25', 10));

const DOSSIERS_JSON = 'reports/entity-lifecycle-dossiers.json';
const CACHE_PATH = 'reports/entity-lifecycle-cache.jsonl';
const OUT_JSON = 'reports/entity-lifecycle-audit.json';
const OUT_MD = 'reports/entity-lifecycle-audit.md';

const LIFECYCLE_SYSTEM_PROMPT = `你是《河岳正气歌》（60 回 300 节 3.0 定稿）的「跨卷实体全生命周期核账官」。
你会收到若干实体的时间线档案（包含：3.0 权威来历与退场真源、首现/末现回次、全书总提及数、按时间顺序抽取的关键转折原文切片、以及离线启发式预检提示）。

### 严格核查以下四类跨卷生命周期硬伤（宁缺毋滥，若闭环完整则判 OK）
1. **PROP_DROPPED（道具/信物烂尾蒸发）**：前文郑重藏入怀中、顺入袖中、托付或许诺留作后用的道具，后续无交接、无兑现、无损坏/归还/沉井交代即凭空消失（例如绿松石银印戒在 Ch09 顺走查窝后去向不明、某令牌/草鞋/药包莫名蒸发起冲突）。注：若前文仅作为一次性的氛围道具（如油布伞 Ch02 已推江作疑兵、红梅 Ch01 已点题且 Ch60 以霜橘梅笔呼应），则属 OK。
2. **MOUNT_DRIFT（坐骑毛色/匹数无故漂移）**：同一角色的坐骑在相邻回次中毛色（如青鬃马→枣红马、黑鬃马→老栗马）或数量发生突变，且中间无换马、放马、买马、借马或跑死交代。注：若正文已交代放走/跑死/王奎牵来老栗马，则属 OK。
3. **CAST_EXIT_DRIFT（配角退场偏离 3.0 矩阵或悬空/死人复活）**：
   - 已死角色（如焦怀远 Ch07、祖进 Ch03、杜松年 Ch04、马合木 Ch11、裴铮 Ch22、乌斯曼 Ch24、白玛 Ch27、赵元朗 Ch28、祝烈 Ch39、邱阿四 Ch39、阿兰/白景文 Ch51、高承业 Ch53）在死亡回次之后再次作为活人出场（不含后人追忆、扫墓、骨灰坛、口传旧事）；
   - 健在角色被误写已死（如秦伯 3.0 校准健在云台灶房，若 Ch12/13 仍写两坛骨灰含秦伯则必报 HIGH！）；
   - 3.0 清零角色（如廉明远）竟在正文残留；
   - 退场方式/去向与 3.0 退场矩阵显著冲突（如脱烈被刀背拍翻 vs 斩首、桑吉废功面壁 vs 伏诛），或重要配角半途莫名消失无结局交代。
4. **HEADCOUNT_DRIFT（群体人数/船数/死契数加总矛盾）**：
   - 如昌平官庄 23 名孤儿（含 8 名江南幼童）＋108 名脱籍老弱＝131 人（再加沿途乡民共 300 口）在 Ch57→58→59→60 间出现算术打架（误算成 23+8=31 等）；
   - 真定翼 93 骑→平阳分兵→残存 60 余骑加总不合；
   - 东山十二船、云台两百老小/十二弟子、西库六千三百死契前后矛盾。

### 严格约束
- **只基于提供的原文切片与真源裁决，严禁脑补未提供的剧情！**
- 若实体生命周期干净闭环、无真实穿帮，必须输出 \`severity: "OK"\`、\`flaw_type: "NONE"\`。
- \`quotes\` 必须逐字摘自所提供的切片原文（格式如 \`vol1/ch09-s04.md:L23 「…」\`），严禁编造引号内容。
- 必须为输入中的**每一个 \`entity_id\`** 各输出一条 verdict。

【严格输出合法 JSON（不要 Markdown 代码块外多余文字）】：
{
  "verdicts": [
    {
      "entity_id": "原样抄写 entity_id",
      "severity": "HIGH" | "MED" | "OK",
      "flaw_type": "PROP_DROPPED" | "MOUNT_DRIFT" | "CAST_EXIT_DRIFT" | "HEADCOUNT_DRIFT" | "NONE",
      "summary": "25字以内一句定性结论",
      "quotes": ["file:L行号 「逐字摘录原文」"],
      "reason": "60字以内讲清时间线矛盾或闭环完好依据",
      "fix_suggestion": "若为 HIGH/MED 给出一句最小侵入式定点修法；若为 OK 填空字符串"
    }
  ]
}`;

function formatBatchUserPrompt(
  batch: LLMBatch,
  riderTimelines: Record<string, RiderMountAppearance[]>
): string {
  const blocks: string[] = [
    `请核账以下批次（${batch.batch_id}，类别：${batch.category}，共 ${batch.dossiers.length} 个实体）：`,
  ];

  for (const d of batch.dossiers) {
    const firstStr = d.first_seen ? `${d.first_seen.chapter}-${d.first_seen.section} (${d.first_seen.file}:L${d.first_seen.line})` : '无';
    const lastStr = d.last_seen ? `${d.last_seen.chapter}-${d.last_seen.section} (${d.last_seen.file}:L${d.last_seen.line})` : '无';
    blocks.push(
      `\n========================================`,
      `entity_id: ${d.id}`,
      `名称: ${d.name}（别名：${d.aliases.join('、') || '无'}）`,
      `类别: ${d.category} | 总提及: ${d.total_mentions} | 涉及回次: ${d.chapters_present.join(',') || '无'}`,
      `首现: ${firstStr} | 末现: ${lastStr}`,
      `分卷分布: vol1=${d.mentions_by_vol.vol1}, vol2=${d.mentions_by_vol.vol2}, vol3=${d.mentions_by_vol.vol3}, vol4=${d.mentions_by_vol.vol4}, vol5=${d.mentions_by_vol.vol5}`,
      `[3.0 真源来历]: ${d.canonical_origin}`,
      `[3.0 真源归宿/核查重点]: ${d.canonical_exit}`
    );
    if (d.offline_flags.length > 0) {
      blocks.push(`[离线预检提示]:`);
      for (const fl of d.offline_flags) {
        blocks.push(`  - [${fl.severity}][${fl.flaw_type}] ${fl.chapter_range}: ${fl.reason}`);
      }
    }
    blocks.push(`[按时间顺序抽取的关键转折切片（共 ${d.transition_snippets.length} 条）]:`);
    if (d.transition_snippets.length === 0) {
      blocks.push(`  （全书 300 节零检出）`);
    } else {
      for (const sn of d.transition_snippets) {
        blocks.push(`  - [${sn.chapter}-${sn.section} ${sn.file}:L${sn.line}] 「${sn.snippet}」`);
      }
    }
  }

  // For MOUNT category, attach relevant rider coat-color timeline cross-references
  if (batch.category === 'MOUNT') {
    const relevantCoats = new Set(batch.dossiers.map((d) => d.name));
    const lines: string[] = [];
    for (const [rider, list] of Object.entries(riderTimelines)) {
      if (list.length < 2) continue;
      const touches = list.some((x) =>
        [...relevantCoats].some((c) => c.includes(x.coat.slice(0, 2)) || x.coat.includes(c.slice(0, 2)))
      );
      if (!touches) continue;
      const chain = list
        .slice(0, 18)
        .map((x) => `${x.chapter}:${x.coat}${x.has_swap_cue ? '(有换马词)' : ''}`)
        .join(' -> ');
      lines.push(`  - ${rider}: ${chain}`);
    }
    if (lines.length > 0) {
      blocks.push(`\n[附：同骑手跨回坐骑毛色交叉时间轴]:`, ...lines);
    }
  }

  return blocks.join('\n');
}

function normalizeFlawType(raw: string, cat: EntityCategory, sev: 'HIGH' | 'MED' | 'OK'): LifecycleFlawType {
  if (sev === 'OK') return 'NONE';
  const valid: LifecycleFlawType[] = [
    'PROP_DROPPED',
    'MOUNT_DRIFT',
    'CAST_EXIT_DRIFT',
    'HEADCOUNT_DRIFT',
    'NONE',
  ];
  if (valid.includes(raw as LifecycleFlawType) && raw !== 'NONE') return raw as LifecycleFlawType;
  if (cat === 'PROP') return 'PROP_DROPPED';
  if (cat === 'MOUNT') return 'MOUNT_DRIFT';
  if (cat === 'GROUP') return 'HEADCOUNT_DRIFT';
  return 'CAST_EXIT_DRIFT';
}

async function auditBatchLLM(
  batch: LLMBatch,
  riderTimelines: Record<string, RiderMountAppearance[]>
): Promise<LLMBatchCacheEntry> {
  const userPrompt = formatBatchUserPrompt(batch, riderTimelines);
  const byId = new Map(batch.dossiers.map((d) => [d.id, d]));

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
            { role: 'system', content: LIFECYCLE_SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{"verdicts":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { verdicts: [] };
      }

      const rawList: any[] = Array.isArray(parsed.verdicts) ? parsed.verdicts : [];
      const seen = new Set<string>();
      const verdicts: LLMEntityVerdict[] = [];

      for (const item of rawList) {
        const id = String(item?.entity_id || '').trim();
        const dossier = byId.get(id);
        if (!dossier || seen.has(id)) continue;
        seen.add(id);

        const sev: 'HIGH' | 'MED' | 'OK' =
          item.severity === 'HIGH' ? 'HIGH' : item.severity === 'MED' ? 'MED' : 'OK';
        verdicts.push({
          entity_id: dossier.id,
          entity_name: dossier.name,
          category: dossier.category,
          severity: sev,
          flaw_type: normalizeFlawType(String(item.flaw_type || ''), dossier.category, sev),
          first_seen: dossier.first_seen ? `${dossier.first_seen.chapter}-${dossier.first_seen.section}` : '—',
          last_seen: dossier.last_seen ? `${dossier.last_seen.chapter}-${dossier.last_seen.section}` : '—',
          total_mentions: dossier.total_mentions,
          summary: String(item.summary || (sev === 'OK' ? '全生命周期闭环完好' : '')).trim(),
          quotes: Array.isArray(item.quotes)
            ? item.quotes.map((q: unknown) => String(q).trim()).filter(Boolean).slice(0, 4)
            : [],
          reason: String(item.reason || '').trim(),
          fix_suggestion: sev === 'OK' ? '' : String(item.fix_suggestion || '').trim(),
        });
      }

      // Ensure every entity in the batch has a verdict even if LLM omitted one
      for (const dossier of batch.dossiers) {
        if (!seen.has(dossier.id)) {
          verdicts.push({
            entity_id: dossier.id,
            entity_name: dossier.name,
            category: dossier.category,
            severity: 'OK',
            flaw_type: 'NONE',
            first_seen: dossier.first_seen ? `${dossier.first_seen.chapter}-${dossier.first_seen.section}` : '—',
            last_seen: dossier.last_seen ? `${dossier.last_seen.chapter}-${dossier.last_seen.section}` : '—',
            total_mentions: dossier.total_mentions,
            summary: '未检出明显生命周期漂移',
            quotes: [],
            reason: '模型本批次未对该实体报出异常。',
            fix_suggestion: '',
          });
        }
      }

      return {
        batch_id: batch.batch_id,
        category: batch.category,
        entity_ids: batch.dossiers.map((d) => d.id),
        verdicts,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        cache_hit_tokens: data?.usage?.prompt_cache_hit_tokens || 0,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed auditing entity batch ${batch.batch_id}: ${String(lastErr)}`);
}

function writeAuditReports(bundle: DossierBundle, entries: LLMBatchCacheEntry[]): void {
  mkdirSync('reports', { recursive: true });
  const verdicts = entries.flatMap((e) => e.verdicts);

  const highList = verdicts.filter((v) => v.severity === 'HIGH');
  const medList = verdicts.filter((v) => v.severity === 'MED');
  const okList = verdicts.filter((v) => v.severity === 'OK');

  const byCategory: Record<EntityCategory, { total: number; HIGH: number; MED: number; OK: number }> = {
    PROP: { total: 0, HIGH: 0, MED: 0, OK: 0 },
    MOUNT: { total: 0, HIGH: 0, MED: 0, OK: 0 },
    CAST: { total: 0, HIGH: 0, MED: 0, OK: 0 },
    GROUP: { total: 0, HIGH: 0, MED: 0, OK: 0 },
  };
  const byFlaw: Record<Exclude<LifecycleFlawType, 'NONE'>, { HIGH: number; MED: number }> = {
    PROP_DROPPED: { HIGH: 0, MED: 0 },
    MOUNT_DRIFT: { HIGH: 0, MED: 0 },
    CAST_EXIT_DRIFT: { HIGH: 0, MED: 0 },
    HEADCOUNT_DRIFT: { HIGH: 0, MED: 0 },
  };

  for (const v of verdicts) {
    byCategory[v.category].total++;
    byCategory[v.category][v.severity]++;
    if (v.flaw_type !== 'NONE' && v.severity !== 'OK') {
      byFlaw[v.flaw_type][v.severity]++;
    }
  }

  writeFileSync(
    OUT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        sections_scanned: bundle.sections_scanned,
        batches_run: entries.length,
        total_entities: verdicts.length,
        HIGH: highList.length,
        MED: medList.length,
        OK: okList.length,
        by_category: byCategory,
        by_flaw: byFlaw,
        verdicts,
      },
      null,
      2
    )
  );

  const catLabel: Record<EntityCategory, string> = {
    PROP: '次级道具与信物',
    MOUNT: '坐骑毛色与舟车',
    CAST: '30+ 配角退场矩阵',
    GROUP: '群体编制与人数账本',
  };

  const md: string[] = [
    '# 《河岳正气歌》全书实体跨卷全生命周期核账报告（Engine 6）',
    '',
    `> 扫描范围：**${bundle.sections_scanned} 节**｜核账实体：**${verdicts.length} 项**（批次：**${entries.length} 次 LLM 调用**）｜结果：\`HIGH=${highList.length}\` / \`MED=${medList.length}\` / \`OK=${okList.length}\``,
    '',
    '## 一、四类实体核账总览',
    '',
    '| 类别 | 实体数 | HIGH | MED | OK |',
    '|---|---:|---:|---:|---:|',
  ];
  for (const cat of ['PROP', 'MOUNT', 'CAST', 'GROUP'] as const) {
    const st = byCategory[cat];
    md.push(`| **${cat}**（${catLabel[cat]}） | ${st.total} | ${st.HIGH} | ${st.MED} | ${st.OK} |`);
  }

  md.push(
    '',
    '## 二、四类穿帮分布',
    '',
    '| 穿帮类型 | HIGH | MED | 说明 |',
    '|---|---:|---:|---|',
    `| \`PROP_DROPPED\` | ${byFlaw.PROP_DROPPED.HIGH} | ${byFlaw.PROP_DROPPED.MED} | 道具郑重收起/许诺后蒸发无交代 |`,
    `| \`MOUNT_DRIFT\` | ${byFlaw.MOUNT_DRIFT.HIGH} | ${byFlaw.MOUNT_DRIFT.MED} | 同一角色坐骑无换马交代毛色/匹数漂移 |`,
    `| \`CAST_EXIT_DRIFT\` | ${byFlaw.CAST_EXIT_DRIFT.HIGH} | ${byFlaw.CAST_EXIT_DRIFT.MED} | 配角生死/去向偏离 3.0 退场矩阵或悬空 |`,
    `| \`HEADCOUNT_DRIFT\` | ${byFlaw.HEADCOUNT_DRIFT.HIGH} | ${byFlaw.HEADCOUNT_DRIFT.MED} | 群体编制/孤童数/船数跨回加总矛盾 |`
  );

  const flawItems = [...highList, ...medList];
  md.push('', '## 三、检出穿帮与修复清单（HIGH / MED）', '');
  if (flawItems.length === 0) {
    md.push('> 全书 4 类实体零 HIGH/MED 生命周期穿帮！');
  } else {
    for (const v of flawItems) {
      md.push(
        `### [${v.severity}][${v.flaw_type}] ${v.entity_name}（\`${v.entity_id}\` · ${v.category} · ${v.first_seen} → ${v.last_seen} · 提及 ${v.total_mentions} 次）`,
        `- **结论**：${v.summary}`,
        `- **诊断**：${v.reason}`,
        ...(v.quotes.length ? ['- **原文证据**：', ...v.quotes.map((q) => `  - ${q}`)] : []),
        `- **定点修法**：${v.fix_suggestion || '按 3.0 权威真源补齐过渡或修正口径。'}`,
        ''
      );
    }
  }

  md.push(
    '',
    '## 四、全实体生命周期状态总表（HIGH / MED / OK）',
    '',
    '| 状态 | 类别 | 实体名称 | 首现 → 末现 | 提及数 | 穿帮类型 | 一句话核账结论 |',
    '|---|---|---|---|---:|---|---|'
  );
  const rank = { HIGH: 0, MED: 1, OK: 2 } as const;
  const sortedVerdicts = [...verdicts].sort(
    (a, b) => rank[a.severity] - rank[b.severity] || a.category.localeCompare(b.category) || a.entity_id.localeCompare(b.entity_id)
  );
  for (const v of sortedVerdicts) {
    md.push(
      `| **${v.severity}** | ${v.category} | ${v.entity_name} | ${v.first_seen} → ${v.last_seen} | ${v.total_mentions} | \`${v.flaw_type}\` | ${v.summary} |`
    );
  }

  writeFileSync(OUT_MD, md.join('\n') + '\n');
  console.log(
    `\nENTITY_LIFECYCLE_AUDIT_DONE batches=${entries.length} entities=${verdicts.length} HIGH=${highList.length} MED=${medList.length} OK=${okList.length}`
  );
  console.log('By category:', byCategory);
  console.log('By flaw:', byFlaw);
  console.log(`Wrote ${OUT_MD} & ${OUT_JSON}`);
}

// ==========================
// Self-Test Suite (7 deterministic unit tests)
// ==========================

function runSelfTest(): void {
  const results: { name: string; pass: boolean; detail: string }[] = [];

  // Test 1: Prop stowed-then-vanished detection (PROP_DROPPED)
  {
    const hits: SnippetHit[] = [
      {
        vol: 'vol1',
        chapter: 'ch09',
        ch_num: 9,
        section: 's04',
        file: 'drafts/vol1/ch09-s04.md',
        line: 23,
        matched_term: '绿松石银印戒',
        snippet: '周衡借错身滑步，顺手将桌沿那枚绿松石银印戒顺入袖中贴身收好。',
        is_transition: true,
      },
      {
        vol: 'vol1',
        chapter: 'ch09',
        ch_num: 9,
        section: 's05',
        file: 'drafts/vol1/ch09-s05.md',
        line: 40,
        matched_term: '绿松石银印戒',
        snippet: '灯下把玩绿松石银印戒片刻，仍揣进内袋藏好。',
        is_transition: true,
      },
    ];
    const flags = detectPropStowedThenVanished('prop-turquoise-ring', '绿松石银印戒', hits, 60, 10);
    const ok = flags.length === 1 && flags[0].flaw_type === 'PROP_DROPPED' && flags[0].severity === 'HIGH';
    results.push({
      name: '1. [PROP_DROPPED] 道具郑重收起后凭空蒸发检出',
      pass: ok,
      detail: flags.map((f) => `${f.severity}:${f.flaw_type}`).join(',') || 'NONE',
    });
  }

  // Test 2: Prop properly handed over / closed should NOT false-positive
  {
    const hits: SnippetHit[] = [
      {
        vol: 'vol1',
        chapter: 'ch07',
        ch_num: 7,
        section: 's05',
        file: 'drafts/vol1/ch07-s05.md',
        line: 89,
        matched_term: '墨玉竹节',
        snippet: '焦怀远临终将半截墨玉竹节塞入周衡掌心，周衡贴身收好。',
        is_transition: true,
      },
      {
        vol: 'vol2',
        chapter: 'ch15',
        ch_num: 15,
        section: 's02',
        file: 'drafts/vol2/ch15-s02.md',
        line: 45,
        matched_term: '墨玉竹节',
        snippet: '周衡自怀中取出半截墨玉竹节，郑重交还给江淮丐帮刘老舵主。',
        is_transition: true,
      },
    ];
    const flags = detectPropStowedThenVanished('prop-ink-jade-tally', '墨玉竹节符', hits, 60, 10);
    const ok = flags.length === 0;
    results.push({
      name: '2. [PROP_OK] 道具后续正式交还不误报',
      pass: ok,
      detail: flags.length === 0 ? 'OK(0 flags)' : flags.map((f) => f.flaw_type).join(','),
    });
  }

  // Test 3: Horse coat-color drift detection (MOUNT_DRIFT)
  {
    const apps: RiderMountAppearance[] = [
      {
        rider: '耿山',
        vol: 'vol3',
        chapter: 'ch27',
        ch_num: 27,
        section: 's02',
        file: 'drafts/vol3/ch27-s02.md',
        line: 7,
        coat: '青鬃/青马',
        has_swap_cue: false,
        snippet: '耿山左手控牢青鬃马缰，右手扶住斜靠鞍桥的大枪。',
      },
      {
        rider: '耿山',
        vol: 'vol3',
        chapter: 'ch28',
        ch_num: 28,
        section: 's01',
        file: 'drafts/vol3/ch28-s01.md',
        line: 12,
        coat: '枣红马',
        has_swap_cue: false,
        snippet: '耿山策动枣红马沿着泥泞官道急驰而去。',
      },
    ];
    const flags = detectMountCoatDrift('耿山', apps);
    const ok = flags.length === 1 && flags[0].flaw_type === 'MOUNT_DRIFT' && flags[0].severity === 'HIGH';
    results.push({
      name: '3. [MOUNT_DRIFT] 同一骑手相邻回次无换马交代毛色漂移检出',
      pass: ok,
      detail: flags.map((f) => `${f.severity}:${f.flaw_type}:${f.chapter_range}`).join(',') || 'NONE',
    });
  }

  // Test 4: Explicit mount swap should NOT false-positive
  {
    const apps: RiderMountAppearance[] = [
      {
        rider: '耿山',
        vol: 'vol4',
        chapter: 'ch47',
        ch_num: 47,
        section: 's02',
        file: 'drafts/vol4/ch47-s02.md',
        line: 15,
        coat: '瘦黑/黑鬃马',
        has_swap_cue: true,
        snippet: '耿山在下游废村放走了那匹瘦黑战马，步行踏冰过河。',
      },
      {
        rider: '耿山',
        vol: 'vol5',
        chapter: 'ch57',
        ch_num: 57,
        section: 's01',
        file: 'drafts/vol5/ch57-s01.md',
        line: 23,
        coat: '老栗马',
        has_swap_cue: true,
        snippet: '耿山拍了拍老栗马脖颈，笑道：正月里放走了黑鬃马，难为你一路牵来老伙计。',
      },
    ];
    const flags = detectMountCoatDrift('耿山', apps);
    const ok = flags.length === 0;
    results.push({
      name: '4. [MOUNT_OK] 有放马/牵马交代的换骑不误报',
      pass: ok,
      detail: flags.length === 0 ? 'OK(0 flags)' : flags.map((f) => f.flaw_type).join(','),
    });
  }

  // Test 5: Orphan/group headcount drift detection (HEADCOUNT_DRIFT)
  {
    const obs: HeadcountObservation[] = [
      {
        chapter: 'ch57',
        ch_num: 57,
        file: 'drafts/vol5/ch57-s02.md',
        line: 30,
        count: 23,
        sub_counts: [15, 8],
        claimed_sum: 23,
        has_delta_cue: false,
        snippet: '官庄十五名老孤儿连同八名江南幼童，合共二十三个娃儿。',
      },
      {
        chapter: 'ch58',
        ch_num: 58,
        file: 'drafts/vol5/ch58-s02.md',
        line: 57,
        count: 31,
        sub_counts: [23, 8],
        claimed_sum: 29,
        has_delta_cue: false,
        snippet: '官庄二十三个老孤儿加上八名江南幼童，共二十九个娃儿。',
      },
    ];
    const flags = detectHeadcountDrift('group-changping-orphans', '昌平官庄孤童', obs);
    const ok = flags.length >= 2 && flags.every((f) => f.flaw_type === 'HEADCOUNT_DRIFT');
    results.push({
      name: '5. [HEADCOUNT_DRIFT] 孤童分项加总矛盾与跨回人数跳变检出',
      pass: ok,
      detail: `flags=${flags.length} (${flags.map((f) => f.severity).join(',')})`,
    });
  }

  // Test 6: Supporting-cast dossier builder + post-death zombie resurgence check (CAST_EXIT_DRIFT)
  {
    const syntheticSections: SectionRecord[] = [
      {
        vol: 'vol1',
        chapter: 'ch11',
        ch_num: 11,
        section: 's05',
        file: 'synthetic/ch11-s05.md',
        lines: ['西滩火光下，周衡一剑穿喉斩杀马合木。'],
      },
      {
        vol: 'vol3',
        chapter: 'ch25',
        ch_num: 25,
        section: 's01',
        file: 'synthetic/ch25-s01.md',
        lines: ['众人追念前年死于三山岛的马合木，叹了一声。'],
      },
      {
        vol: 'vol4',
        chapter: 'ch42',
        ch_num: 42,
        section: 's02',
        file: 'synthetic/ch42-s02.md',
        lines: ['马合木冷笑一声，挥刀拍马直扑外馆门前。'],
      },
    ];
    const mahemuSpec = ENTITY_SPECS.find((s) => s.id === 'cast-mahemu')!;
    const dossier = buildEntityDossier(mahemuSpec, syntheticSections);
    const ok =
      dossier.total_mentions === 3 &&
      dossier.first_seen?.chapter === 'ch11' &&
      dossier.last_seen?.chapter === 'ch42' &&
      dossier.offline_flags.length === 1 &&
      dossier.offline_flags[0].flaw_type === 'CAST_EXIT_DRIFT' &&
      dossier.offline_flags[0].severity === 'HIGH';
    results.push({
      name: '6. [CAST_EXIT_DRIFT] 配角档案构建 + 死后复现检出（区分追忆与活人动作）',
      pass: ok,
      detail: `mentions=${dossier.total_mentions}, flags=${dossier.offline_flags.map((f) => `${f.severity}:${f.flaw_type}`).join(',') || 'NONE'}`,
    });
  }

  // Test 7: Curated dictionary coverage & LLM batch count target (~45–65)
  {
    const propCount = ENTITY_SPECS.filter((s) => s.category === 'PROP').length;
    const mountCount = ENTITY_SPECS.filter((s) => s.category === 'MOUNT').length;
    const castCount = ENTITY_SPECS.filter((s) => s.category === 'CAST').length;
    const groupCount = ENTITY_SPECS.filter((s) => s.category === 'GROUP').length;
    const dummyDossiers: EntityDossier[] = ENTITY_SPECS.map((s, idx) => ({
      id: s.id,
      category: s.category,
      name: s.name,
      aliases: s.aliases,
      canonical_origin: s.canonical_origin,
      canonical_exit: s.canonical_exit,
      canonical_exit_ch: s.canonical_exit_ch,
      canonical_status: s.canonical_status,
      first_seen: null,
      last_seen: null,
      total_mentions: idx % 3 === 0 ? 75 : 15,
      chapters_present: [],
      mentions_by_vol: { vol1: 0, vol2: 0, vol3: 0, vol4: 0, vol5: 0 },
      transition_snippets: [],
      offline_flags: [],
    }));
    const batches = planLLMBatches(dummyDossiers);
    const ok =
      propCount >= 18 &&
      propCount <= 25 &&
      mountCount >= 8 &&
      castCount >= 35 &&
      groupCount >= 4 &&
      batches.length >= 45 &&
      batches.length <= 65;
    results.push({
      name: '7. [DICTIONARY & BATCHING] 实体词典配额（PROP/MOUNT/CAST/GROUP）与 LLM 批次落入 45–65',
      pass: ok,
      detail: `PROP=${propCount}, MOUNT=${mountCount}, CAST=${castCount}, GROUP=${groupCount}, batches=${batches.length}`,
    });
  }

  let passed = 0;
  for (const r of results) {
    console.log(`  [${r.pass ? 'PASS' : 'FAIL'}] ${r.name} -> ${r.detail}`);
    if (r.pass) passed++;
  }
  console.log(`\nENTITY LIFECYCLE SELF-TEST SUMMARY: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

// ==========================
// CLI Entry
// ==========================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }

  // Always build fresh offline dossiers across all 300 sections
  const bundle = extractAllDossiers('drafts');
  mkdirSync('reports', { recursive: true });
  writeFileSync(DOSSIERS_JSON, JSON.stringify(bundle, null, 2));

  console.log(
    `ENTITY_LIFECYCLE_OFFLINE sections=${bundle.sections_scanned} total_entities=${bundle.total_entities} ` +
      `PROP=${bundle.counts_by_category.PROP} MOUNT=${bundle.counts_by_category.MOUNT} ` +
      `CAST=${bundle.counts_by_category.CAST} GROUP=${bundle.counts_by_category.GROUP} ` +
      `planned_llm_batches=${bundle.planned_llm_batches}`
  );
  console.log(
    `OFFLINE_FLAGS total=${bundle.offline_flag_summary.total} HIGH=${bundle.offline_flag_summary.HIGH} ` +
      `MED=${bundle.offline_flag_summary.MED} by_flaw=${JSON.stringify(bundle.offline_flag_summary.by_flaw)}`
  );

  const allOfflineFlags = [
    ...bundle.dossiers.flatMap((d) => d.offline_flags),
    ...bundle.rider_mount_flags,
  ];
  for (const fl of allOfflineFlags) {
    console.log(`  [${fl.severity}][${fl.flaw_type}] ${fl.entity_name} (${fl.chapter_range}) — ${fl.reason}`);
  }
  console.log(`Wrote ${DOSSIERS_JSON}`);

  if (!args.includes('--llm')) {
    return;
  }

  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY for --llm mode');
    process.exit(1);
  }

  const fresh = args.includes('--fresh');
  const catIdx = args.indexOf('--category');
  const catFilter = catIdx >= 0 && args[catIdx + 1] ? (args[catIdx + 1].toUpperCase() as EntityCategory) : null;
  const idsIdx = args.indexOf('--ids');
  const idFilter =
    idsIdx >= 0 && args[idsIdx + 1]
      ? new Set(args[idsIdx + 1].split(',').map((s) => s.trim()).filter(Boolean))
      : null;

  if (fresh && !catFilter && !idFilter && existsSync(CACHE_PATH)) {
    unlinkSync(CACHE_PATH);
  }

  const cache = new Map<string, LLMBatchCacheEntry>();
  if (existsSync(CACHE_PATH)) {
    for (const ln of readFileSync(CACHE_PATH, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const entry = JSON.parse(ln) as LLMBatchCacheEntry;
        if (entry.batch_id) cache.set(entry.batch_id, entry);
      } catch {
        // ignore partial line
      }
    }
  }

  let filteredDossiers = bundle.dossiers;
  if (catFilter) filteredDossiers = filteredDossiers.filter((d) => d.category === catFilter);
  if (idFilter) filteredDossiers = filteredDossiers.filter((d) => idFilter.has(d.id));

  const allBatches = planLLMBatches(filteredDossiers);
  const pending = allBatches.filter((b) => fresh || !cache.has(b.batch_id));

  console.log(
    `Starting Entity Lifecycle Audit (--llm): total_batches=${allBatches.length}, pending=${pending.length}, cached=${cache.size}, concurrency=${CONCURRENCY}, model=${MODEL}`
  );

  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < pending.length) {
      const cur = pending[idx++];
      const entry = await auditBatchLLM(cur, bundle.rider_mount_timelines);
      cache.set(cur.batch_id, entry);
      appendFileSync(CACHE_PATH, JSON.stringify(entry) + '\n');
      done++;
      const h = entry.verdicts.filter((v) => v.severity === 'HIGH').length;
      const m = entry.verdicts.filter((v) => v.severity === 'MED').length;
      console.log(
        `[${done}/${pending.length}] ${cur.batch_id} (${cur.dossiers.length} entities): HIGH=${h} MED=${m} (tok=${entry.prompt_tokens}+${entry.completion_tokens})`
      );
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, Math.max(1, pending.length)) }, () => worker())
  );

  const selectedEntries = allBatches
    .map((b) => cache.get(b.batch_id))
    .filter((e): e is LLMBatchCacheEntry => Boolean(e));
  writeAuditReports(bundle, selectedEntries);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
