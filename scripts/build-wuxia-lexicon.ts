#!/usr/bin/env bun
/**
 * 《传统武侠对话/武打冰山与动机极性结构化词表》构建与 509 万字语料实测校准器
 * (Structured Wuxia Dynamics Lexicon Builder & 5.09M-Char Jin Yong Corpus Calibrator)
 *
 * 将原本散落在编译器里的硬编码正则解耦为三层纯声明式词表数据：
 *   Layer 1: tokenBuckets     — 一维原子词元表（含类别、极性权重、金庸五书实测万字词频、天龙万字词频、河岳万字词频）
 *   Layer 2: polarityFrames   — 二维双槽极性构式表（Slot A 表面言态 × Slot B 水下反动作, 跨度 <= maxGap 字，专治「言行相反/一致」）
 *   Layer 3: characterLexicon — 角色性格张量与个人武学动作签名词表（纯词元数组，零内联正则）
 *
 * 输出路径：wiki/state/lexicon/wuxia-dynamics-lexicon.json
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface LexiconTermEntry {
  term: string;
  weight: number;
  note?: string;
  stats?: {
    jyHits: number;
    jyPer10k: number;
    tlHits: number;
    tlPer10k: number;
    hyHits: number;
    hyPer10k: number;
  };
}

export interface LexiconBucket {
  id: string;
  domain: 'dialogue' | 'combat' | 'motive' | 'scene';
  label: string;
  description: string;
  defaultWeight: number;
  entries: LexiconTermEntry[];
  bucketStats?: {
    totalTerms: number;
    activeInJinYong: number;
    jyPer10kTotal: number;
    tlPer10kTotal: number;
    hyPer10kTotal: number;
  };
}

export interface PolarityFrameEntry {
  id: string;
  polarity: '-1_tac' | '-1_emo' | '+1_align' | 'err_unmotivated';
  label: string;
  description: string;
  maxGapChars: number;
  weight: number;
  slotA_surface: string[];
  slotB_undertow: string[];
  stats?: {
    jyHits: number;
    jyPer10k: number;
    tlHits: number;
    tlPer10k: number;
    hyHits: number;
    hyPer10k: number;
  };
}

export interface CharacterLexiconProfile {
  name: string;
  aliases: string[];
  faction: string;
  extroversion: number; // v_i ∈ [0, 1]
  restraint: number; // r_i ∈ [0, 1]
  warmth: number; // w_i ∈ [0, 1]
  martialTier: number; // 0..4
  martialSignatureTerms: string[];
  speechHabitTerms: string[];
}

export interface WuxiaDynamicsLexicon {
  schemaVersion: '1.0.0';
  generatedAt: string;
  corpusCalibration: {
    jinYongBooks: string[];
    jinYongTotalChars: number;
    tianlongTotalChars: number;
    heyueSections: number;
    heyueTotalChars: number;
  };
  kineticAtomicChars: string[];
  tokenBuckets: Record<string, LexiconBucket>;
  polarityFrames: PolarityFrameEntry[];
  characterProfiles: Record<string, CharacterLexiconProfile>;
}

function terms(list: string[], weight = 1.0): LexiconTermEntry[] {
  const uniq = Array.from(new Set(list.map((s) => s.trim()).filter(Boolean)));
  return uniq.map((term) => ({ term, weight }));
}

// ==================== 1. 声明式种子词库（零正则语法，纯词元字符串） ====================

const SEED_BUCKETS: Omit<LexiconBucket, 'bucketStats'>[] = [
  {
    id: 'dlg_threshold_triggers',
    domain: 'dialogue',
    label: '对话开场破冰触发词',
    description: '打破陌生或高压沉默势垒的物理闯入、器物声响或情绪失态事件词元',
    defaultWeight: 1.0,
    entries: terms([
      '推开', '踹开', '撞开', '拍案', '拍响', '摔碎', '嗤的一声', '嗤笑', '冷笑', '失笑',
      '噗嗤', '喝骂', '暴喝', '大喝', '拔剑', '拔刀', '亮出', '忽听', '忽见', '突然间',
      '奔进', '闯入', '抢进', '滚扑', '拦在', '截住', '法螺', '铜锣', '火起', '放箭',
    ]),
  },
  {
    id: 'dlg_subtext_micro_tells',
    domain: 'dialogue',
    label: '对话水下冰山微动作与欲言又止词',
    description: '话锋停顿、视线闪避、肢体微紧绷、压声与顾左右而言他的潜台词载体',
    defaultWeight: 1.0,
    entries: terms([
      '默然', '不语', '半晌', '半晌不语', '良久', '沉吟', '踌躇', '迟疑', '犹豫', '微顿', '一顿',
      '停在半空', '垂眼', '垂下眼', '低头不语', '移开目光', '眼光一转', '眼珠一转', '不动声色',
      '神色不动', '脸色微变', '脸上一红', '眉头微皱', '叹了口气', '叹道', '长叹', '轻叹', '苦笑',
      '欲言又止', '话到嘴边', '咽了回去', '并不答话', '没有接话', '不置可否', '反问道', '岔开',
      '顾左右', '压低嗓', '压低声音', '低声道', '悄声道', '指节发白', '握紧', '按住剑柄',
      '扣住剑柄', '拢入袖中', '拢在袖里', '微微一怔', '心中一凛', '暗暗心惊',
    ]),
  },
  {
    id: 'dlg_proxy_props',
    domain: 'dialogue',
    label: '对话水面托物藏锋日常器物词',
    description: '人物口头谈论或手里把玩的日常器物（水面二成闲话载体，水下八成试探机锋）',
    defaultWeight: 0.6,
    entries: terms([
      '茶碗', '茶杯', '茶壶', '茶盏', '春茶', '酒碗', '酒杯', '酒壶', '酒葫芦', '温酒',
      '算盘', '账册', '借契', '宝钞', '昏钞', '银两', '铜钱', '瓜子', '松子糖', '烤鱼',
      '折扇', '竹笠', '斗笠', '草鞋', '扁担', '棋子', '棋局', '残帖', '字画', '兰草',
      '研墨', '香炉', '烛火', '灯花', '扫帚',
    ], 0.6),
  },
  {
    id: 'dlg_rhetorical_hooks',
    domain: 'dialogue',
    label: '对话半句留白与反诘钩子词',
    description: '话只说三分、以反问或截断逼对方先露底牌的语用钩子',
    defaultWeight: 0.5,
    entries: terms([
      '……', '岂非', '莫非', '难道', '那又如何', '谁知道', '怎见得', '未必', '何必',
      '当真', '也未可知', '却又不然', '那可未必',
    ], 0.5),
  },
  {
    id: 'dlg_explicit_exposition',
    domain: 'dialogue',
    label: '对话水面直白因果说明词',
    description: '直接交代前因后果与计划目的的显性说明词（过高则稀释冰山度）',
    defaultWeight: 1.0,
    entries: terms([
      '因为', '所以', '之所以', '目的是', '计划是', '实话告诉你', '全部真相',
      '来龙去脉', '原原本本', '总而言之', '简而言之',
    ]),
  },
  {
    id: 'dlg_iceberg_breaches',
    domain: 'dialogue',
    label: '对话冰山融毁违例禁词',
    description: '旁白替读者做阅读理解翻译潜台词，或角色无铺垫裸奔泄底的穿帮词',
    defaultWeight: -3.0,
    entries: terms([
      '他这句话其实是', '言下之意是', '潜台词是', '心里其实在想',
      '一五一十地告知', '一五一十讲了', '和盘托出',
    ], -3.0),
  },
  {
    id: 'cmb_martial_anchors',
    domain: 'combat',
    label: '武打真实交锋兵刃与招穴锚定词',
    description: '用于将真武打段落与日常推门走路严格区分开的兵刃、部位、招式锚点',
    defaultWeight: 1.0,
    entries: terms([
      '长剑', '铁剑', '青钢剑', '窄刃', '窄剑', '剑锋', '剑尖', '剑脊', '剑光', '剑招', '剑法', '剑诀',
      '单刀', '弯刀', '大刀', '短刀', '刀锋', '刀光', '刀背', '短刺', '禅杖', '铁拐', '竹杖', '长枪',
      '铁骨折扇', '折扇', '暗器', '铁莲子', '毒针', '短弩', '强弩', '羽箭', '兵刃',
      '掌风', '双掌', '左掌', '右掌', '一掌', '拳风', '一拳', '指风', '点穴', '麻穴', '大穴',
      '脉门', '肩井', '檀中', '风池', '咽喉', '胸口', '肋下', '后心', '顶门', '下盘',
      '硬架', '挡格', '拆了', '拆到', '虚招', '杀招', '变招', '还剑入鞘',
    ]),
  },
  {
    id: 'cmb_prestrike_potential',
    domain: 'combat',
    label: '武打出手前蓄势势垒词',
    description: '交手前兵刃就位、空间静默压迫、步位进逼与言语破闸的三维蓄势词元',
    defaultWeight: 1.0,
    entries: terms([
      '扣住剑柄', '按住剑柄', '握住剑柄', '手按刀柄', '拔剑', '拔出', '掣出', '抽出', '挺剑',
      '各挺', '伸剑', '指向', '横刀', '高举', '剑诀', '凝神', '蓄势', '无风自鼓', '步法',
      '踏上一步', '踏上两步', '踏上半步', '大踏步', '退了半步', '退半步', '后退一步', '欺身',
      '屏息', '死寂', '鸦雀无声', '风声', '飘落', '呛啷', '铮然', '剑吟', '围成', '围住',
      '上弦', '寒芒', '寒光', '青光', '杀气', '冷笑', '脸色一变', '脸色微变', '脸色大变',
      '脸色微沉', '脸皮紫涨', '大怒', '怒道', '喝道', '叱道', '暴喝', '双目一凝', '眼光一转',
      '盯住', '赐教', '领教', '讨教', '比划', '动手', '得罪了',
    ]),
  },
  {
    id: 'cmb_surface_physicality',
    domain: 'combat',
    label: '武打水面四要素声学与物理形变词',
    description: '寸级落点、金铁拟声、兵器震颤与地面器物身体受迫微形变（水面二成白描）',
    defaultWeight: 1.0,
    entries: terms([
      '铮的一声', '铮', '呛啷', '当啷', '叮的一声', '叮', '嗤的一声', '嗤嗤', '喀喇', '咔嚓',
      '啪的一声', '砰的一声', '火花', '火星', '深印', '裂开', '震颤', '嗡嗡', '弯曲',
      '虎口发麻', '发麻', '酸麻', '渗血', '血痕', '脱手', '断折', '断成两截', '连退',
      '踉跄', '倒飞', '水花', '冷灰', '划破', '木屑', '石屑',
    ]),
  },
  {
    id: 'cmb_submerged_undertow',
    domain: 'combat',
    label: '武打水下暗伤、内劲潜流与留手分寸词',
    description: '不写数值只写身体暗亏、巧劲卸力、旧伤牵动与出招分寸的水下八成潜流',
    defaultWeight: 1.0,
    entries: terms([
      '微收半寸', '留了余地', '剑下留情', '手下留情', '不愿伤', '并无伤人之意', '不硬架',
      '并不硬架', '借力', '顺势', '巧劲', '暗劲', '余劲', '后劲', '劲力微吐',
      '旧伤', '结痂', '抽痛', '喉头一甜', '强咽', '气血翻涌', '拢入宽袖', '拢入袖中',
      '微微发颤', '慢了半拍', '滞了半拍', '缓了半拍', '内息', '真气', '听风辨位',
    ]),
  },
  {
    id: 'cmb_connoisseur_subtext',
    domain: 'combat',
    label: '武打行家暗认师承与明攻暗护战术潜台词',
    description: '不自报家门而由对手从招式路数暗认门户，以及声东击西护弱的战术暗线',
    defaultWeight: 1.0,
    entries: terms([
      '认出', '路数', '家数', '一脉', '门下', '眉梢一挑', '眉梢微微一跳', '瞳孔微缩',
      '神色微变', '暗暗心惊', '心中一凛', '暗叫', '虚晃', '声东击西', '围魏救赵',
      '替他挡', '替她挡', '顺手削断', '借着',
    ]),
  },
  {
    id: 'cmb_stat_sheet_breaches',
    domain: 'combat',
    label: '武打冰山融毁数值说明书禁词',
    description: '玄幻仙侠阶位（排除“石阶/案前三阶”建筑台阶义）、网游血条冷却、百丈气浪等禁词',
    defaultWeight: -4.0,
    entries: terms([
      '一阶巅峰', '二阶巅峰', '三阶巅峰', '四阶巅峰', '五阶巅峰', '六阶巅峰', '七阶巅峰', '八阶巅峰', '九阶巅峰',
      '一阶绝顶', '二阶绝顶', '三阶绝顶', '四阶绝顶', '一阶高手', '二阶高手', '三阶高手', '四阶高手',
      '战斗力', '战力值', '经验值', '技能冷却', '百分之五十功力', '百分之八十功力',
      '气浪掀翻十余丈', '空间扭曲', '恐怖如斯',
    ], -4.0),
  },
  {
    id: 'mot_atomic_tactical_invert',
    domain: 'motive',
    label: '动机极性：单点战术言行相反词 (cos θ = -1_tac)',
    description: '角色自身构成欺敌伪装、虚招诱敌、笑里藏刀的单点高确信度词元',
    defaultWeight: 1.0,
    entries: terms([
      '假装', '佯作', '佯装', '假作', '假意', '装作', '装傻', '故作', '扮作', '乔装',
      '皮笑肉不笑', '笑里藏刀', '口蜜腹剑', '虚晃', '虚幌', '虚招', '虚拍', '虚削', '虚点',
      '声东击西', '明修栈道', '诱敌', '示弱', '卖个破绽', '佯败',
    ]),
  },
  {
    id: 'mot_atomic_emotional_invert',
    domain: 'motive',
    label: '动机极性：单点心性言行相反词 (cos θ = -1_emo)',
    description: '角色碍于体面傲骨或伤痛，表面克制冷硬、内里关切隐忍的单点心性反差词元',
    defaultWeight: 1.0,
    entries: terms([
      '嘴硬', '刀子嘴', '口是心非', '欲言又止', '强忍怒气', '强忍泪水', '强忍悲痛',
      '强颜欢笑', '眼圈一红', '故作冷淡', '故作镇定', '故作无事', '故作潇洒',
    ]),
  },
  {
    id: 'mot_atomic_coherent_align',
    domain: 'motive',
    label: '动机极性：单点言行一致亮剑词 (cos θ = +1)',
    description: '信任托付或触碰道义底线时，心口合一、拍案亮剑的同向表达词元',
    defaultWeight: 1.0,
    entries: terms([
      '朗声道', '朗声说道', '沉声道', '厉声道', '厉声喝道', '大声道', '大声说道',
      '正色道', '慨然道', '拱手道', '抱拳道', '斩钉截铁', '郑重抱拳', '深深一揖',
      '毫不迟疑', '半步不退', '寸步不退', '拍案而起', '挺身而出',
    ]),
  },
];

// ==================== 2. 双槽极性构式词表 (2-Slot Relational Frames) ====================
// 彻底替代难维护的长正则：在同句/邻近 maxGapChars 字窗口内，Slot A 先出现、Slot B 后出现即触发！

const SEED_POLARITY_FRAMES: PolarityFrameEntry[] = [
  {
    id: 'FRAME_TAC_SMILE_DAGGER',
    polarity: '-1_tac',
    label: '笑面藏刀 / 恭顺暗算',
    description: '表面微笑赔礼、拱手示弱或神色不动，水下暗扣毒器、乘机发难或滑入死角',
    maxGapChars: 36,
    weight: 1.2,
    slotA_surface: [
      '笑道', '微笑', '赔笑', '陪笑', '满脸堆笑', '笑吟吟', '笑嘻嘻', '拱手', '躬身', '恭谨',
      '神色不动', '不动声色', '故意', '认输', '求饶', '唯唯诺诺',
    ],
    slotB_undertow: [
      '暗中', '暗暗', '暗运', '暗扣', '暗藏', '悄悄', '偷偷', '乘机', '趁机', '突起', '蓦地',
      '骤然', '冷不防', '死角', '滑入', '套话', '毒针', '毒药', '狠声', '杀机', '忽施冷箭',
    ],
  },
  {
    id: 'FRAME_TAC_INNER_VS_FACE',
    polarity: '-1_tac',
    label: '心口相悖 / 明呼暗堵',
    description: '表面言谈礼数或吆喝应承与手脚暗处真实战术动作形成无解说反差（禁用「嘴上…却…」旁白拐杖）',
    maxGapChars: 34,
    weight: 1.2,
    slotA_surface: ['笑道', '赔笑', '拱手', '一揖', '吆喝', '温言', '寒暄', '闲扯', '神色如常', '面不改色'],
    slotB_undertow: [
      '暗中', '暗里', '暗扣', '暗抽', '暗挪', '悄然', '悄悄', '斜横', '堵死',
      '贴紧剑柄', '搭上', '滑向', '摸向', '扣住机括', '不动声色', '偷袭',
    ],
  },
  {
    id: 'FRAME_TAC_COVER_EXPLOIT',
    polarity: '-1_tac',
    label: '借物遮眼 / 乘隙暗进',
    description: '借烟尘、冷灰、宽袖或人群遮蔽对手视线，从盲区递出真实杀着',
    maxGapChars: 20,
    weight: 1.0,
    slotA_surface: ['借着', '趁着', '趁隙', '乘机', '趁机'],
    slotB_undertow: ['遮眼', '遮掩', '掩护', '死角', '恶烟', '迷烟', '冷灰', '暗影'],
  },
  {
    id: 'FRAME_EMO_COLD_SPEECH_WARM_ACT',
    polarity: '-1_emo',
    label: '冷语热肠 / 嘴硬心软',
    description: '言辞责骂、冷哼、嗔怪后直接以动作替对方包扎、挡险、铺毡或塞粮（白描直出，禁用「嘴上…手下却…」）',
    maxGapChars: 42,
    weight: 1.2,
    slotA_surface: [
      '冷哼', '哼了一声', '嗔道', '骂道', '骂了句', '怒道', '喝道', '没好气',
      '瞪眼', '白了他一眼', '算不得甚么', '谁管你', '懒得管', '不干我事', '少来', '酸样',
    ],
    slotB_undertow: [
      '轻轻', '替他', '替她', '护住', '扶住', '递给', '递过', '推过',
      '塞进', '包妥', '包扎', '铺盖', '留了', '抛进', '抛下', '掷给', '披上', '拉紧', '叹了口气', '柔声', '不忍', '心软',
    ],
  },
  {
    id: 'FRAME_EMO_SWALLOW_SUBTEXT',
    polarity: '-1_emo',
    label: '话到唇边咽回',
    description: '真情或痛处涌到嘴边，受制于礼法、骄傲或顾全大局而强行咽回',
    maxGapChars: 18,
    weight: 1.0,
    slotA_surface: ['话到嘴边', '刚要开口', '待要再说', '嘴唇微动', '正要说出'],
    slotB_undertow: ['咽了回去', '咽回', '停住', '忍住', '缩了回去', '终究没说', '化作一声长叹', '叹了口气'],
  },
  {
    id: 'FRAME_ALIGN_SPEECH_TO_BLADE',
    polarity: '+1_align',
    label: '言出法随 / 说罢即动',
    description: '言语宣告与身体行动零延迟同向执行（含金庸高频“说着/一言甫毕/话未说完 + 拔剑纵身”）',
    maxGapChars: 26,
    weight: 1.0,
    slotA_surface: ['说着', '说罢', '言罢', '一言甫毕', '话未说完', '话音才落', '话音刚落', '大喝一声'],
    slotB_undertow: [
      '拔剑', '挺剑', '挥剑', '出剑', '挥刀', '拔刀', '一掌', '拍出', '抢上',
      '迈步', '大步', '冲出', '掠出', '纵身', '跃起', '转身',
    ],
  },
  {
    id: 'FRAME_ERR_UNMOTIVATED_LEAK',
    polarity: 'err_unmotivated',
    label: '无动机自毁泄密/报警',
    description: '违背生存与任务动机向陌生人自曝核心机密，或握必杀暗器不射反先出声提醒敌人',
    maxGapChars: 20,
    weight: -5.0,
    slotA_surface: ['我义父躲在', '大伙儿都藏在', '不射'],
    slotB_undertow: ['太湖', '芦苇荡', '反先怪笑提醒'],
  },
];

// ==================== 3. 角色性格张量与专属动作签名词表 ====================

const CHARACTER_PROFILES: Record<string, CharacterLexiconProfile> = {
  周衡: {
    name: '周衡',
    aliases: ['周衡'],
    faction: '云台山庄',
    extroversion: 0.34,
    restraint: 0.86,
    warmth: 0.72,
    martialTier: 3.2,
    martialSignatureTerms: ['正方步', '云台正步', '中宫', '笔直', '剑诀', '剑脊', '半寸', '端方', '裂帛'],
    speechHabitTerms: ['前辈', '先生', '姑娘', '在下', '不可'],
  },
  沈荇: {
    name: '沈荇',
    aliases: ['沈荇', '阿荇', '蓝衣少女'],
    faction: '太湖明教',
    extroversion: 0.78,
    restraint: 0.38,
    warmth: 0.82,
    martialTier: 2.4,
    martialSignatureTerms: ['短刺', '分水短刺', '碎步', '柳腰', '兰花拂水', '麻穴', '泥鳅', '春燕', '蓝燕', '蚕豆'],
    speechHabitTerms: ['呆子', '喂', '呸', '嘻嘻', '怕甚么'],
  },
  焦怀远: {
    name: '焦怀远',
    aliases: ['焦怀远', '焦老九', '老乞丐'],
    faction: '丐帮污衣',
    extroversion: 0.82,
    restraint: 0.32,
    warmth: 0.76,
    martialTier: 3.8,
    martialSignatureTerms: ['铁拐', '风池', '硬撼', '佝偻', '笔直', '叠浪', '热浪', '亢龙有悔'],
    speechHabitTerms: ['小娃娃', '狗鞑子', '老叫化', '呸', '酒'],
  },
  樊轻舟: {
    name: '樊轻舟',
    aliases: ['樊轻舟', '白衫男子'],
    faction: '江南游侠',
    extroversion: 0.84,
    restraint: 0.62,
    warmth: 0.66,
    martialTier: 3.5,
    martialSignatureTerms: ['铁骨折扇', '折扇', '铁莲子', '宽袖', '飘逸', '轻点', '踏波'],
    speechHabitTerms: ['樊某', '有趣', '好说', '买卖', '交情'],
  },
  陈不归: {
    name: '陈不归',
    aliases: ['陈不归', '清癯老道', '老道'],
    faction: '太湖明教',
    extroversion: 0.80,
    restraint: 0.42,
    warmth: 0.70,
    martialTier: 2.8,
    martialSignatureTerms: ['醉态', '斜步', '酒葫芦', '寻常铁剑', '缰绳'],
    speechHabitTerms: ['贫道', '好酒', '急甚么', '嘿'],
  },
  祝烈: {
    name: '祝烈',
    aliases: ['祝烈'],
    faction: '太湖明教',
    extroversion: 0.58,
    restraint: 0.45,
    warmth: 0.68,
    martialTier: 3.1,
    martialSignatureTerms: ['鬼头短刀', '厚背', '铁塔', '横抹', '木板', '虎吼', '火星'],
    speechHabitTerms: ['弟兄们', '狗官', '动手', '快走'],
  },
  明觉: {
    name: '明觉',
    aliases: ['明觉'],
    faction: '太湖明教',
    extroversion: 0.48,
    restraint: 0.40,
    warmth: 0.74,
    martialTier: 2.9,
    martialSignatureTerms: ['铁禅杖', '禅杖', '横扫', '黑铁旋风', '碗口粗'],
    speechHabitTerms: ['阿弥陀佛', '洒家', '和尚', '护着'],
  },
  许明昭: {
    name: '许明昭',
    aliases: ['许明昭'],
    faction: '姑苏丝商',
    extroversion: 0.56,
    restraint: 0.84,
    warmth: 0.72,
    martialTier: 0.5,
    martialSignatureTerms: [],
    speechHabitTerms: ['许某', '账目', '丝行', '从长计议'],
  },
  崔伯谦: {
    name: '崔伯谦',
    aliases: ['崔伯谦'],
    faction: '南枝会',
    extroversion: 0.64,
    restraint: 0.78,
    warmth: 0.25,
    martialTier: 3.5,
    martialSignatureTerms: ['窄刃古剑', '窄剑', '寒梅', '黏', '引', '不染尘灰', '冷灰', '惊鸿', '孤鹤'],
    speechHabitTerms: ['崔某', '大义', '檄文', '火候尚浅'],
  },
  郑思肖: {
    name: '郑思肖',
    aliases: ['郑思肖'],
    faction: '前宋孤儒',
    extroversion: 0.35,
    restraint: 0.90,
    warmth: 0.45,
    martialTier: 0.2,
    martialSignatureTerms: [],
    speechHabitTerms: ['老夫', '大宋', '无土', '气节'],
  },
  阿里木: {
    name: '阿里木',
    aliases: ['阿里木'],
    faction: '色目马家',
    extroversion: 0.74,
    restraint: 0.35,
    warmth: 0.12,
    martialTier: 2.6,
    martialSignatureTerms: ['短曲刀', '红宝', '指环', '毒针', '矮下', '死角', '贴泥'],
    speechHabitTerms: ['好汉饶命', '小人', '银子', '老爷'],
  },
  丹增: {
    name: '丹增',
    aliases: ['丹增'],
    faction: '宣政院萨迦',
    extroversion: 0.58,
    restraint: 0.55,
    warmth: 0.10,
    martialTier: 3.6,
    martialSignatureTerms: ['无风自鼓', '滚烫', '热风', '燥烈', '焦黑掌印', '红袍'],
    speechHabitTerms: ['施主', '小僧', '上师', '佛法'],
  },
  廉明远: {
    name: '廉明远',
    aliases: ['廉明远'],
    faction: '奉使宣抚',
    extroversion: 0.55,
    restraint: 0.88,
    warmth: 0.58,
    martialTier: 1.0,
    martialSignatureTerms: [],
    speechHabitTerms: ['本官', '朝廷', '法度', '账册'],
  },
  游通: {
    name: '游通',
    aliases: ['游通'],
    faction: '丐帮净衣',
    extroversion: 0.46,
    restraint: 0.85,
    warmth: 0.38,
    martialTier: 3.6,
    martialSignatureTerms: ['青翠老竹杖', '竹杖', '松针'],
    speechHabitTerms: ['帮规', '净衣', '焦师叔', '丐帮'],
  },
  石祖进: {
    name: '石祖进',
    aliases: ['石祖进'],
    faction: '脱逃账僧',
    extroversion: 0.72,
    restraint: 0.15,
    warmth: 0.18,
    martialTier: 0.4,
    martialSignatureTerms: [],
    speechHabitTerms: ['救命', '铁匣', '账本', '饶命'],
  },
  乌斯曼: {
    name: '乌斯曼',
    aliases: ['乌斯曼'],
    faction: '色目马家',
    extroversion: 0.45,
    restraint: 0.50,
    warmth: 0.08,
    martialTier: 2.2,
    martialSignatureTerms: ['短弩', '冷蓝', '黑漆竹筒', '硫磺', '恶烟', '迷烟'],
    speechHabitTerms: ['少主', '小心', '放箭'],
  },
};

const KINETIC_ATOMIC_CHARS = Array.from(
  '闪跃纵抢格架点削劈撩抖按托推抓捏扫翻滚掠刺拍磕震挑拨滑踏蹬拧扣甩掷挡截扑撞避退'
);

// ==================== 4. 纯字符串匹配与双槽构式搜索引擎（零手写正则依赖） ====================

export function countSubstringOccurrences(haystack: string, needle: string): number {
  if (!needle || !haystack) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

export function countPolarityFrameHits(text: string, frame: PolarityFrameEntry): number {
  let hits = 0;
  // 按自然句群切分（句号/叹号/问号/换行），确保双槽落在同一语义句内，不跨段误配
  const clauses = text.split(/[。！？\r\n]+/);
  for (const clause of clauses) {
    if (clause.length < 4) continue;
    let earliestEndA = -1;
    for (const a of frame.slotA_surface) {
      const idx = clause.indexOf(a);
      if (idx !== -1) {
        const endA = idx + a.length;
        if (earliestEndA === -1 || endA < earliestEndA) {
          earliestEndA = endA;
        }
      }
    }
    if (earliestEndA === -1) continue;
    const windowSlice = clause.slice(earliestEndA, earliestEndA + frame.maxGapChars);
    for (const b of frame.slotB_undertow) {
      if (windowSlice.includes(b)) {
        hits++;
        break;
      }
    }
  }
  return hits;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const corpusDir =
    '/root/.gemini/antigravity/brain/ee238842-392a-44b9-9ca2-adcc8a5f3479/scratch/jinyong_corpus';

  const jyBooks: Array<{ name: string; file: string; text: string; chars: number }> = [];
  for (const [name, file] of [
    ['射雕英雄传', 'shediao.txt'],
    ['神雕侠侣', 'shendiao.txt'],
    ['倚天屠龙记', 'yitian.txt'],
    ['天龙八部', 'tianlong.txt'],
    ['笑傲江湖', 'xiaoao.txt'],
  ] as const) {
    const fp = join(corpusDir, file);
    if (existsSync(fp)) {
      const text = readFileSync(fp, 'utf8');
      const chars = text.replace(/\s+/g, '').length;
      jyBooks.push({ name, file, text, chars });
    }
  }

  const allJyText = jyBooks.map((b) => b.text).join('\n');
  const totalJyChars = jyBooks.reduce((s, b) => s + b.chars, 0);
  const tlBook = jyBooks.find((b) => b.file === 'tianlong.txt');
  const tlText = tlBook?.text ?? '';
  const tlChars = tlBook?.chars ?? 1;

  // 读取《河岳正气歌》35 节
  const vol1Dir = join(root, 'drafts', 'vol1');
  const hyFiles = readdirSync(vol1Dir)
    .filter((f) => /^ch0[1-7]-s0[1-5]\.md$/.test(f))
    .sort();
  const hyText = hyFiles.map((f) => readFileSync(join(vol1Dir, f), 'utf8')).join('\n');
  const hyChars = hyText.replace(/\s+/g, '').length;

  const round2 = (n: number) => Math.round(n * 100) / 100;

  // 逐词实测五书 509 万字词频与河岳词频
  const tokenBuckets: Record<string, LexiconBucket> = {};
  for (const seed of SEED_BUCKETS) {
    let jyTotalHits = 0;
    let tlTotalHits = 0;
    let hyTotalHits = 0;
    let activeInJinYong = 0;

    const calibratedEntries: LexiconTermEntry[] = seed.entries.map((e) => {
      const jyHits = totalJyChars > 0 ? countSubstringOccurrences(allJyText, e.term) : 0;
      const tlHits = tlText ? countSubstringOccurrences(tlText, e.term) : 0;
      const hyHits = countSubstringOccurrences(hyText, e.term);
      if (jyHits > 0) activeInJinYong++;
      jyTotalHits += jyHits;
      tlTotalHits += tlHits;
      hyTotalHits += hyHits;

      return {
        ...e,
        stats: {
          jyHits,
          jyPer10k: totalJyChars > 0 ? round2((jyHits / totalJyChars) * 10000) : 0,
          tlHits,
          tlPer10k: tlChars > 0 ? round2((tlHits / tlChars) * 10000) : 0,
          hyHits,
          hyPer10k: hyChars > 0 ? round2((hyHits / hyChars) * 10000) : 0,
        },
      };
    });

    // 按金庸五书实测频次降序排列，高频母体词一目了然
    calibratedEntries.sort((a, b) => (b.stats?.jyHits ?? 0) - (a.stats?.jyHits ?? 0));

    tokenBuckets[seed.id] = {
      ...seed,
      entries: calibratedEntries,
      bucketStats: {
        totalTerms: calibratedEntries.length,
        activeInJinYong,
        jyPer10kTotal: totalJyChars > 0 ? round2((jyTotalHits / totalJyChars) * 10000) : 0,
        tlPer10kTotal: tlChars > 0 ? round2((tlTotalHits / tlChars) * 10000) : 0,
        hyPer10kTotal: hyChars > 0 ? round2((hyTotalHits / hyChars) * 10000) : 0,
      },
    };
  }

  // 逐条实测双槽极性构式频次
  const calibratedFrames: PolarityFrameEntry[] = SEED_POLARITY_FRAMES.map((frame) => {
    const jyHits = totalJyChars > 0 ? countPolarityFrameHits(allJyText, frame) : 0;
    const tlHits = tlText ? countPolarityFrameHits(tlText, frame) : 0;
    const hyHits = countPolarityFrameHits(hyText, frame);
    return {
      ...frame,
      stats: {
        jyHits,
        jyPer10k: totalJyChars > 0 ? round2((jyHits / totalJyChars) * 10000) : 0,
        tlHits,
        tlPer10k: tlChars > 0 ? round2((tlHits / tlChars) * 10000) : 0,
        hyHits,
        hyPer10k: hyChars > 0 ? round2((hyHits / hyChars) * 10000) : 0,
      },
    };
  });

  const lexicon: WuxiaDynamicsLexicon = {
    schemaVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    corpusCalibration: {
      jinYongBooks: jyBooks.map((b) => b.name),
      jinYongTotalChars: totalJyChars,
      tianlongTotalChars: tlChars,
      heyueSections: hyFiles.length,
      heyueTotalChars: hyChars,
    },
    kineticAtomicChars: KINETIC_ATOMIC_CHARS,
    tokenBuckets,
    polarityFrames: calibratedFrames,
    characterProfiles: CHARACTER_PROFILES,
  };

  const outDir = join(root, 'wiki', 'state', 'lexicon');
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, 'wuxia-dynamics-lexicon.json');
  writeFileSync(outPath, JSON.stringify(lexicon, null, 2), 'utf8');

  const totalAtomicTerms = Object.values(tokenBuckets).reduce(
    (s, b) => s + b.entries.length,
    0
  );
  const totalCharSigTerms = Object.values(CHARACTER_PROFILES).reduce(
    (s, c) => s + c.martialSignatureTerms.length + c.speechHabitTerms.length,
    0
  );

  console.log(
    `=== 武侠动力学词表构建与 509 万字实测校准完成 ===\n` +
      `输出文件: ${outPath}\n` +
      `校准语料: 金庸五书 ${totalJyChars.toLocaleString()} 字 (其中《天龙》${tlChars.toLocaleString()} 字) | 《河岳》${hyFiles.length} 节 ${hyChars.toLocaleString()} 字\n` +
      `词表规模: 15 个一维词桶共 ${totalAtomicTerms} 词元 | ${calibratedFrames.length} 个双槽极性构式 | 16 名角色共 ${totalCharSigTerms} 条性格/武学签名词\n`
  );

  console.log('词桶 ID                         | 词元数 | 金庸命中词 | 金庸万字频 | 天龙万字频 | 河岳万字频 | Top-4 金庸高频词');
  console.log('--------------------------------|--------|------------|------------|------------|------------|------------------');
  for (const b of Object.values(tokenBuckets)) {
    const st = b.bucketStats!;
    const top4 = b.entries
      .filter((e) => (e.stats?.jyHits ?? 0) > 0)
      .slice(0, 4)
      .map((e) => `${e.term}(${e.stats!.jyHits})`)
      .join(', ');
    console.log(
      `${b.id.padEnd(31)} | ${String(st.totalTerms).padStart(6)} | ${String(st.activeInJinYong).padStart(10)} | ${st.jyPer10kTotal.toFixed(2).padStart(10)} | ${st.tlPer10kTotal.toFixed(2).padStart(10)} | ${st.hyPer10kTotal.toFixed(2).padStart(10)} | ${top4}`
    );
  }

  console.log('\n双槽极性构式 ID                  | 极性           | 窗口 | 金庸总命中(万字) | 天龙命中(万字) | 河岳命中(万字)');
  console.log('---------------------------------|----------------|------|------------------|----------------|---------------');
  for (const f of calibratedFrames) {
    const st = f.stats!;
    console.log(
      `${f.id.padEnd(32)} | ${f.polarity.padEnd(14)} | ${String(f.maxGapChars).padStart(3)}字 | ${String(st.jyHits).padStart(7)} (${st.jyPer10k.toFixed(2).padStart(5)}) | ${String(st.tlHits).padStart(5)} (${st.tlPer10k.toFixed(2).padStart(5)}) | ${String(st.hyHits).padStart(4)} (${st.hyPer10k.toFixed(2).padStart(5)})`
    );
  }
}
