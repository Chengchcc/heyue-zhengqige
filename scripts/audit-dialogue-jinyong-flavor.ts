#!/usr/bin/env bun
/**
 * 《河岳正气歌》金庸对白质感双模审计引擎（离线五探针高召回预筛 + LLM 四维窄表精审）
 *
 * 专抓传统「遮名声纹盲测」抓不到的伪古风 / 年代剧村俗腔 / 大纲入台词 / 跨场喂戏复读 / 自称混跳：
 *   Probe A — PRONOUN_DRIFT_IN_QUOTE  : 同句/同段发言中身份自称（老夫/老朽/贫道/洒家/弟子/为师/某等）与平称「我」混跳
 *   Probe B — REGISTER_LEXICON_CLASH  : 儒师/遗民/宗师/孤客/侠士开口混入近代年代剧村俗熟词（对军汉/农夫/少年商客自动白名单放行）
 *   Probe C — OUTLINE_ITINERARY_QUOTE : 单段长台词（≥38字）塞入≥3步下半生/后续行动大纲清单体
 *   Probe D — CROSS_SCENE_ECHO        : 同说话人在不同节机械复读前场设定参数（Jaccard/罕见名词跨节投影并排对照）
 *   Probe E — MODERN_DRAMA_SLOGAN     : 现代古装剧预告片口号、抽象主题总结陈词与议论文排比腔
 *
 * 用法：
 *   bun scripts/audit-dialogue-jinyong-flavor.ts --self-test
 *   bun scripts/audit-dialogue-jinyong-flavor.ts                         # 离线预筛 -> reports/dialogue-jinyong-flavor-cards.json
 *   bun scripts/audit-dialogue-jinyong-flavor.ts --llm [--fresh]         # 全书并发 LLM 精审 -> reports/dialogue-jinyong-flavor-audit.{json,md}
 *   bun scripts/audit-dialogue-jinyong-flavor.ts --llm --ch 56,58,60     # 指定回次精审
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

export type RegisterTier = 'SCHOLAR_MASTER' | 'ALOOF_SWORD' | 'JIANGHU_HERO' | 'FOLK_SOLDIER' | 'UNKNOWN';

export type OfflineFlagCode =
  | 'PRONOUN_DRIFT_IN_QUOTE'
  | 'REGISTER_LEXICON_CLASH'
  | 'OUTLINE_ITINERARY_QUOTE'
  | 'CROSS_SCENE_ECHO'
  | 'MODERN_DRAMA_SLOGAN';

export type LLMFlawCode =
  | 'REGISTER_CLASH'
  | 'OUTLINE_DUMP'
  | 'CROSS_SCENE_ECHO'
  | 'SLOGAN_OR_PRONOUN_DRIFT';

export interface CharacterProfile {
  name: string;
  aliases: string[];
  tier: RegisterTier;
  formula: string;
}

export interface DialogueUtterance {
  uid: string; // e.g. ch56-s05:L29
  vol: string;
  chapter: string;
  chNum: number;
  section: string;
  file: string;
  line: number;
  speaker: string;
  speaker_confidence: 'high' | 'inferred';
  register_tier: RegisterTier;
  formula: string;
  quote_text: string; // concatenated quotes in this paragraph by this speaker
  full_para: string;
  context_before: string[];
  context_after: string[];
  cjk_len: number;
}

export interface CrossSceneEchoRef {
  earlier_uid: string;
  earlier_quote: string;
  shared_tokens: string[];
  jaccard: number;
}

export interface DialogueCraftCard {
  card_id: string;
  uid: string;
  chapter: string;
  chNum: number;
  section: string;
  file: string;
  line: number;
  speaker: string;
  register_tier: RegisterTier;
  formula: string;
  flags: OfflineFlagCode[];
  flag_details: string[];
  quote_text: string;
  full_para: string;
  context_before: string[];
  context_after: string[];
  cross_scene_echo?: CrossSceneEchoRef;
  priority_score: number;
}

export interface DialogueFinding {
  card_id: string;
  uid: string;
  chapter: string;
  chNum: number;
  file: string;
  line: number;
  speaker: string;
  register_tier: RegisterTier;
  code: LLMFlawCode;
  severity: 'HIGH' | 'MED';
  offline_flags: OfflineFlagCode[];
  quote: string;
  reason: string;
  jinyong_rewrite: string;
}

interface CacheEntry {
  batch_id: string;
  findings: DialogueFinding[];
  dropped_unverified: number;
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

// ==========================
// Config
// ==========================

const OUT_CARDS_JSON = 'reports/dialogue-jinyong-flavor-cards.json';
const OUT_AUDIT_JSON = 'reports/dialogue-jinyong-flavor-audit.json';
const OUT_AUDIT_MD = 'reports/dialogue-jinyong-flavor-audit.md';
const CACHE_JSONL = 'reports/dialogue-jinyong-flavor-cache.jsonl';

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Number(process.env.DIALOGUE_FLAVOR_CONCURRENCY || '20');

// ==========================
// 3.0 Character Register Registry (synced with 1b6a660 single-char names)
// ==========================

export const CHARACTER_PROFILES: CharacterProfile[] = [
  // SCHOLAR_MASTER: 雅洁半文白，忌年代剧村俗腔
  { name: '严修明', aliases: ['严山长', '山长', '严先生'], tier: 'SCHOLAR_MASTER', formula: '云台大儒山长（陈近南+叶孤城+张三丰）：雅洁半文白，悲凉处点到即止' },
  { name: '李孟', aliases: ['李先生', '李道复', '道复'], tier: 'SCHOLAR_MASTER', formula: '潜邸冷眼儒臣（天机老人+范遥）：三两句冷语点破杀机，绝不啰嗦' },
  { name: '郑思肖', aliases: ['郑先生', '所南先生', '郑所南', '老儒'], tier: 'SCHOLAR_MASTER', formula: '宋遗民画兰孤老（风清扬+曲洋）：冷隽简语、孤高自守，绝不婆婆妈妈' },
  { name: '吕延年', aliases: ['吕先生', '吕世伯'], tier: 'SCHOLAR_MASTER', formula: '浙东名儒老使：温雅凝重、古文修养深厚' },
  { name: '崔伯谦', aliases: ['崔前辈', '崔先生', '崔叔父'], tier: 'SCHOLAR_MASTER', formula: '西山孤绝剑客（丘处机+苗人凤）：冷硬刚烈、言简意赅' },
  { name: '无垢禅师', aliases: ['无垢方丈', '无垢'], tier: 'SCHOLAR_MASTER', formula: '少林白眉耆宿：佛门正音、古朴庄严' },
  { name: '祁清岳', aliases: ['祁掌门'], tier: 'SCHOLAR_MASTER', formula: '全真清字辈宿老：道门古雅、清正硬骨' },
  { name: '阿鲁浑', aliases: ['阿鲁浑大宗师', '大宗师', '国师'], tier: 'SCHOLAR_MASTER', formula: '藏密大宗师（鸠摩智+上官金虹）：堂皇宗师气度、冷压简短' },
  { name: '林子敬', aliases: ['林兄', '林先生', '子敬'], tier: 'SCHOLAR_MASTER', formula: '兰溪青年儒生：端雅直拗、书卷气正' },
  { name: '宋致远', aliases: ['大师兄', '宋师兄', '守矩'], tier: 'SCHOLAR_MASTER', formula: '云台端严大师兄（俞莲舟+宋远桥）：克制守礼、18–32字半吏牍冷峻短句、忌预告片口号' },
  { name: '杜松年', aliases: ['二师兄', '松年'], tier: 'SCHOLAR_MASTER', formula: '云台二师兄：沉毅果断、短语托付' },
  { name: '卢怀安', aliases: ['五师弟', '怀安'], tier: 'SCHOLAR_MASTER', formula: '云台五师弟：温厚书生、实诚' },
  { name: '爱育黎拔力八达', aliases: ['怀州皇子', '皇侄', '王爷'], tier: 'SCHOLAR_MASTER', formula: '潜邸皇子：贵气威仪、点到为止' },

  // ALOOF_SWORD: 冷峻孤客/隐世奇人，惜字如金
  { name: '沙无尘', aliases: ['沙先生'], tier: 'ALOOF_SWORD', formula: '大漠孤刀客（恶人版胡一刀）：孤峻惜字，绝不废话' },
  { name: '卫沧', aliases: ['卫前辈', '卫老前辈', '卫大哥'], tier: 'ALOOF_SWORD', formula: '伏牛隐世剑圣：冷峭别扭、毒舌短句' },
  { name: '陆清商', aliases: ['陆前辈', '陆先生', '陆大夫', '陆大哥'], tier: 'ALOOF_SWORD', formula: '红枫谷医痴奇人：老狐狸狡黠雅趣，非村夫腔' },
  { name: '韩青槐', aliases: ['苏合', '韩姑娘', '青槐姐'], tier: 'ALOOF_SWORD', formula: '逃奴孤女暗卫（木婉清+李文秀）：冷冽短促、少言寡语' },
  { name: '薛素娘', aliases: ['薛师娘', '大嫂'], tier: 'ALOOF_SWORD', formula: '先山长遗孀：外冷内厚、干脆利落，非絮叨婆妈' },
  { name: '叶夫人', aliases: [], tier: 'ALOOF_SWORD', formula: '竹溪村塾冰山传人（程英+陆无双）：清雅带刀子嘴，绝不市井' },
  { name: '裴铮', aliases: ['裴前辈', '裴老丈'], tier: 'ALOOF_SWORD', formula: '平阳死牢二十一年残老义士：冷涩硬骨、沙哑简短' },

  // JIANGHU_HERO: 侠客少侠/世家门人，灵动侠气
  { name: '周衡', aliases: ['顾衡', '顾兄', '衡哥', '衡儿', '三师兄'], tier: 'JIANGHU_HERO', formula: '云台劣徒少侠（小鱼儿+令狐冲→杨过）：滑头机变、后期沉稳，忌大纲清单体' },
  { name: '沈荇', aliases: ['沈姑娘', '荇儿', '阿荇', '沈当家'], tier: 'JIANGHU_HERO', formula: '东山白衣妖女（张菁+赵敏+苏樱）：脆亮带刺、骄矜护短，忌贤妻村俗套话' },
  { name: '樊轻舟', aliases: ['樊兄', '樊公子'], tier: 'JIANGHU_HERO', formula: '风流折扇君子（楚留香）：洒脱戏谑、文雅通透' },
  { name: '陈不归', aliases: ['陈道长', '陈师叔', '老道'], tier: 'JIANGHU_HERO', formula: '全真游方野道：懒散道门俚语、藏锋通透' },
  { name: '祝烈', aliases: ['祝寨主', '祝舵主', '祝大哥', '祝伯伯'], tier: 'JIANGHU_HERO', formula: '东山明教当家（殷天正+柯镇恶）：刚猛护短、硬骨豪气' },
  { name: '焦怀远', aliases: ['焦前辈', '焦老前辈', '焦伯'], tier: 'JIANGHU_HERO', formula: '丐帮污衣八袋长老（洪七公+鲁有脚）：爽利通透、豪迈短句' },
  { name: '许明昭', aliases: ['许掌柜'], tier: 'JIANGHU_HERO', formula: '姑苏丝行女掌柜：干练雅致、吴中世家气度' },
  { name: '严筠', aliases: ['严师妹', '筠妹', '筠姐', '筠儿'], tier: 'JIANGHU_HERO', formula: '云台师妹：温婉有骨气、克制清雅' },
  { name: '赵元朗', aliases: ['赵元朗师弟', '六师弟', '小师弟', '元朗'], tier: 'JIANGHU_HERO', formula: '云台憨厚六师弟（陆大有）：质朴热诚、少年爽快' },
  { name: '冯守拙', aliases: ['冯老先生', '冯老丈'], tier: 'JIANGHU_HERO', formula: '老派寒儒木匠：质朴古板、厚道简省' },

  // FOLK_SOLDIER: 军汉/水匪/粗豪禅僧/庄稼汉/权贵反派（白名单放行「娶媳妇/过日子」等家常俗语）
  { name: '耿山', aliases: ['耿百户', '耿大哥', '耿兄', '耿将军'], tier: 'FOLK_SOLDIER', formula: '真定铁血军汉（萧峰+郭嵩阳）：短促硬直、自称「我/耿某」零「俺」' },
  { name: '贺重', aliases: ['贺师叔', '贺前辈', '贺师弟'], tier: 'FOLK_SOLDIER', formula: '云台三师叔护院（向问天）：豪烈糙汉，忌同句「我/老夫」乱跳' },
  { name: '明觉', aliases: ['明觉和尚', '明觉师叔', '大和尚'], tier: 'FOLK_SOLDIER', formula: '仙霞派粗豪僧人（鲁智深+不戒）：全称「洒家」零「老衲」' },
  { name: '王奎', aliases: ['王哥', '王大哥'], tier: 'FOLK_SOLDIER', formula: '真定老卒：糙直忠诚' },
  { name: '常大川', aliases: [], tier: 'FOLK_SOLDIER', formula: '真定老卒：沉稳军汉' },
  { name: '阿思兰', aliases: [], tier: 'FOLK_SOLDIER', formula: '河西爽朗少年商客：轻快质朴，允许家常话' },
  { name: '巴图', aliases: ['燕帖木儿'], tier: 'FOLK_SOLDIER', formula: '钦察少帅：骄傲豪烈、军令如铁' },
  { name: '甘大成', aliases: ['甘大哥', '甘大叔'], tier: 'FOLK_SOLDIER', formula: '太湖船户亲哥：爱摆长兄派头、天真歪理' },
  { name: '甘二成', aliases: ['二成哥'], tier: 'FOLK_SOLDIER', formula: '太湖船户亲弟：嘴快拆台、天真歪理' },
  { name: '陆大娘', aliases: ['大娘'], tier: 'FOLK_SOLDIER', formula: '东山老船娘：泼辣热肠' },
  { name: '高承业', aliases: ['高参政', '高大人'], tier: 'FOLK_SOLDIER', formula: '行省阴狠权官：官腔皮笑肉不笑' },
  { name: '白景文', aliases: ['白大管事', '白主事'], tier: 'FOLK_SOLDIER', formula: '外馆贪婪大管事：油滑官气' },
  { name: '阿兰', aliases: ['阿兰姑姑'], tier: 'FOLK_SOLDIER', formula: '外馆冷血女官：阴柔毒辣' },
  { name: '桑吉', aliases: ['桑吉首座'], tier: 'FOLK_SOLDIER', formula: '密宗凶僧：狂傲阴鸷' },
  { name: '萧铁衣', aliases: ['萧副领'], tier: 'FOLK_SOLDIER', formula: '云都赤副领：狠戾粗暴' },
  { name: '马合木', aliases: ['马掌柜'], tier: 'FOLK_SOLDIER', formula: '色目黑市富商：精明市侩' },
  { name: '岑仲礼', aliases: ['岑先生'], tier: 'FOLK_SOLDIER', formula: '行省阴险幕僚：官僚油滑' },
  { name: '萨都', aliases: ['萨老爷'], tier: 'FOLK_SOLDIER', formula: '京城纨绔：浮夸轻佻' },
  { name: '那顺', aliases: ['那顺阿伯'], tier: 'FOLK_SOLDIER', formula: '红枫谷蒙古老汉：朴实风趣' },
  { name: '孙婆婆', aliases: ['孙阿婆'], tier: 'FOLK_SOLDIER', formula: '官庄老妪：朴实慈爱' },
  { name: '郭壮', aliases: ['郭大哥'], tier: 'FOLK_SOLDIER', formula: '河北硬汉庄稼人' },
  { name: '董彪', aliases: ['董大哥'], tier: 'FOLK_SOLDIER', formula: '河北硬汉庄稼人' },
  { name: '白条儿', aliases: [], tier: 'FOLK_SOLDIER', formula: '市井机灵脚夫' },
];

const PROFILE_BY_NAME = new Map<string, CharacterProfile>(CHARACTER_PROFILES.map((p) => [p.name, p]));

// ==========================
// Regex Detectors (5 Deterministic Probes)
// ==========================

// Probe A: Formal / status self-pronoun vs plain bare 「我」 in same quote
const FORMAL_SELF_PRONOUN_RE =
  /(?:老夫|老朽|贫道|洒家|老衲|在下|晚辈|弟子|为师|小人|小女子|本官|下官|老汉|老身|耿某|贺某|周某|严某|崔某|沙某|樊某|党某|庞某|(?<![某张李王赵孙陈])某(?=[奉既先自今此非但定敢岂愿]))/g;

// Plain bare 「我」 (excluding plural/possessive/kinship compounds like 我们/我俩/我等/我辈/我家/我爹/我娘/我师父/我师兄/我师弟/我兄/我哥/我妹/我弟/我云台/我东山/我大元/我河北/我中原)
const PLAIN_BARE_WO_RE =
  /(?<![自你他她非无忘救帮替杀害护])我(?!们|俩|等|辈|家|爹|娘|父|母|兄|哥|弟|妹|姐|师|伯|叔|姑|爷|奶|儿|子|女|妻|夫|军|营|部|门|派|帮|院|庄|寨|山|城|州|朝|国|大|东|云|河|中|汉|自)/g;

// Probe B: Period-drama / rural soap-opera lexicon (only checked for non-FOLK_SOLDIER tiers!)
const REGISTER_CLASH_RE =
  /娶房[^，。！？]{0,4}媳妇|本分媳妇|本分女子|乡下种|向阳熟地|踏踏实实|平平安安|安安稳稳|过安生日子|安生度日|务农度日|耕读度日|老婆孩子|热炕头|种两亩山地|厚棉衣与干姜|莫叫风寒侵了筋骨|熬前程|寻个本分|种那十亩|过日子去/g;

// Probe C: Outline itinerary sequential markers
const ITINERARY_STEP_RE =
  /之后|随后|待[^，。]{1,8}后|等[^，。]{1,12}了|先[^，。]{1,12}再|往后|便脱|便回|便去|再去|然后|度日去|终老|成家|了结之后|安顿好/g;

// Probe E: Modern costume-drama trailer slogans / abstract thesis antitheses / literary prose in dialogue
const MODERN_SLOGAN_RE =
  /庙堂江湖|各走各路|这世道[^，。]{0,12}(?:就是|本就|向来|从不)|世道如此|江湖儿女|家国天下|天下兴亡|沧海桑田|是非对错|人间正道|人心鬼蜮|大局为重|何去何从|不负此生|无愧于心|命运|宿命|底层|体制|格局|脱下这身[^，。]{1,4}衫|脱了[^，。]{1,4}青衫|一身清骨|江湖风波/g;

// Speech verb anchor for accurate speaker attribution
const SPEECH_TAG_RE =
  /(道|笑道|冷笑道|叹道|喝道|断喝|问道|急问|追问道|答道|应道|叫道|喊道|骂道|劝道|嘱道|嘱咐道|吩咐道|续道|接道|低声道|沉声道|冷冷道|温和道|涩声道|哑声道|嘶声道|哽咽道|苦笑道|哂道|哼道|怒道|奇道|惊道|轻声道|清声道|脆声道|爽利道|正色道|朗声道|咕哝道|接口道|插嘴道|补道|提醒道|慨叹道|说了句|唤了一声|唤道|低唤|说道)/;

// Stopwords for Probe D cross-scene rare-token matching
const STOP_BIGRAMS = new Set([
  '你们', '我们', '他们', '咱们', '自己', '什么', '甚么', '如今', '眼下', '这里', '那里', '这个', '那个',
  '已经', '只是', '若是', '倘若', '不过', '还是', '怎么', '怎地', '为何', '不敢', '不能', '不可', '不必',
  '不用', '不要', '不得', '没有', '不是', '便是', '就是', '可是', '都是', '也是', '却是', '倒也', '只怕',
  '自然', '好歹', '到底', '终究', '实在', '当真', '原本', '本来', '方才', '刚才', '如今', '今日', '今夜',
  '明日', '明早', '往后', '日后', '先前', '前日', '昨夜', '当年', '这些', '那些', '这么', '那么', '一点',
  '一些', '一半', '一时', '一直', '一起', '一道', '一番', '一场', '一条', '一件', '一只', '一句', '一口',
  '师父', '弟子', '晚辈', '前辈', '先生', '老夫', '老朽', '大师', '师兄', '师弟', '师叔', '师妹', '姑娘',
  '大哥', '兄弟', '老丈', '大人', '老爷', '掌柜', '百户', '山长', '将军', '王爷', '官府', '官兵', '朝廷',
  '江湖', '天下', '性命', '人命', '事情', '消息', '动静', '地方', '时候', '工夫', '主意', '法子', '道理',
  '知道', '晓得', '明白', '记得', '听说', '瞧见', '看见', '听见', '放心', '保重', '小心', '留神', '多谢',
]);

// ==========================
// Utilities
// ==========================

function countCjk(s: string): number {
  return (s.match(/[\u4e00-\u9fff]/g) || []).length;
}

function normalizeForQuoteMatch(s: string): string {
  return s.replace(/[\s「」『』“”‘’"'，。！？；：、（）()【】《》—…·\-]/g, '');
}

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

function findLastCharacterMention(text: string): string | null {
  let bestPos = -1;
  let bestName: string | null = null;
  for (const p of CHARACTER_PROFILES) {
    const names = [p.name, ...p.aliases];
    for (const nm of names) {
      if (nm.length < 2) continue;
      const idx = text.lastIndexOf(nm);
      if (idx > bestPos) {
        bestPos = idx;
        bestName = p.name;
      }
    }
  }
  return bestName;
}

function findFirstCharacterMention(text: string): string | null {
  let bestPos = Infinity;
  let bestName: string | null = null;
  for (const p of CHARACTER_PROFILES) {
    const names = [p.name, ...p.aliases];
    for (const nm of names) {
      if (nm.length < 2) continue;
      const idx = text.indexOf(nm);
      if (idx >= 0 && idx < bestPos) {
        bestPos = idx;
        bestName = p.name;
      }
    }
  }
  return bestName;
}

/**
 * Attribute the speaker of a paragraph containing dialogue quotes.
 */
export function attributeSpeaker(
  para: string,
  prevSpeaker: string | null,
  prevPara: string
): { speaker: string; confidence: 'high' | 'inferred' } {
  const firstQuoteIdx = para.indexOf('「');
  if (firstQuoteIdx > 0) {
    const prefix = para.slice(0, firstQuoteIdx);
    // Avoid picking addressee inside 冲X道 / 对X道 / 朝X道 / 望向X道
    const cleanedPrefix = prefix
      .replace(/(?:冲着?|对着?|朝着?|向着?|望向|望着|转望|凝望|转向|看向|盯着|拍着|拉住|扶着|瞥过|扫过)[^，。]{1,10}(?=[，。道叹喝问笑叫嘱答骂喊])/g, ' ');
    const found = findLastCharacterMention(cleanedPrefix) || findLastCharacterMention(prefix);
    if (found) return { speaker: found, confidence: 'high' };
  }

  // Check narration right after first closing quote (e.g. 「……」宋致远道，「……」)
  const firstCloseIdx = para.indexOf('」');
  if (firstCloseIdx > 0 && firstCloseIdx < para.length - 1) {
    const after = para.slice(firstCloseIdx + 1);
    const nextQuoteIdx = after.indexOf('「');
    const midNar = nextQuoteIdx >= 0 ? after.slice(0, nextQuoteIdx) : after.slice(0, 45);
    if (SPEECH_TAG_RE.test(midNar) || midNar.length <= 30) {
      const cleanedMid = midNar.replace(/(?:冲着?|对着?|朝着?|向着?|望向|转向)[^，。]{1,10}/g, ' ');
      const found = findFirstCharacterMention(cleanedMid) || findFirstCharacterMention(midNar);
      if (found) return { speaker: found, confidence: 'high' };
    }
  }

  // Check if paragraph starts with 老人 / 老儒 / 老道 / 青年 etc.
  if (firstQuoteIdx > 0) {
    const prefix = para.slice(0, firstQuoteIdx);
    if (/老人|老者|老先生/.test(prefix) && prevSpeaker) {
      const p = PROFILE_BY_NAME.get(prevSpeaker);
      if (p && ['严修明', '郑思肖', '吕延年', '卫沧', '陆清商', '裴铮', '焦怀远', '冯守拙', '无垢禅师', '祁清岳'].includes(p.name)) {
        return { speaker: p.name, confidence: 'high' };
      }
    }
  }

  // Fallback to previous paragraph subject
  const prevNar = prevPara.replace(/「[^」]*」/g, '');
  const fromPrev = findLastCharacterMention(prevNar);
  if (fromPrev) return { speaker: fromPrev, confidence: 'inferred' };
  if (prevSpeaker) return { speaker: prevSpeaker, confidence: 'inferred' };
  return { speaker: '未具名角色', confidence: 'inferred' };
}

/**
 * Extract all dialogue utterances from a single section file.
 */
export function extractUtterancesFromSection(
  vol: string,
  chapter: string,
  chNum: number,
  section: string,
  file: string,
  raw: string
): DialogueUtterance[] {
  const rawLines = raw.split(/\r?\n/);
  const paras: { line: number; text: string }[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const t = (rawLines[i] ?? '').trim();
    if (!t || t.startsWith('#') || /^(?:-\s*){3,}|(?:\*\s*){3,}$/.test(t)) continue;
    paras.push({ line: i + 1, text: t });
  }

  const out: DialogueUtterance[] = [];
  let prevSpeaker: string | null = null;

  for (let idx = 0; idx < paras.length; idx++) {
    const { line, text } = paras[idx]!;
    const quotes = [...text.matchAll(/「([^」]+)」/g)].map((m) => (m[1] ?? '').trim()).filter(Boolean);
    if (quotes.length === 0) {
      const nm = findLastCharacterMention(text);
      if (nm) prevSpeaker = nm;
      continue;
    }

    // Check if paragraph contains TWO DIFFERENT speakers speaking in turns (e.g., A道「…」B道「…」)
    // Split on sentences that introduce a second speaker before a later quote
    const { speaker, confidence } = attributeSpeaker(text, prevSpeaker, idx > 0 ? paras[idx - 1]!.text : '');
    const profile = PROFILE_BY_NAME.get(speaker);
    const tier: RegisterTier = profile ? profile.tier : 'UNKNOWN';
    const formula = profile ? profile.formula : '未具名配角/路人';

    // Only concatenate quotes that belong to the same speaker (check intervening narration for a different speaker)
    const sameSpeakerQuotes: string[] = [quotes[0]!];
    let pos = text.indexOf(`「${quotes[0]}」`) + quotes[0]!.length + 2;
    for (let q = 1; q < quotes.length; q++) {
      const nextPos = text.indexOf(`「${quotes[q]}」`, pos);
      const between = text.slice(pos, nextPos);
      // Remove addressee clauses from `between` before checking if another speaker took over
      const betweenClean = between.replace(/(?:冲着?|对着?|朝着?|向着?|望向|转向|看向|盯着)[^，。]{1,10}/g, ' ');
      const otherSpk = findFirstCharacterMention(betweenClean);
      if (otherSpk && otherSpk !== speaker && SPEECH_TAG_RE.test(between)) {
        // Different speaker in same paragraph — skip merging into first speaker
        break;
      }
      sameSpeakerQuotes.push(quotes[q]!);
      pos = nextPos + quotes[q]!.length + 2;
    }

    const joined = sameSpeakerQuotes.join(' / ');
    const cjkLen = countCjk(joined);
    if (cjkLen >= 8) {
      const ctxBefore = paras.slice(Math.max(0, idx - 2), idx).map((p) => `L${p.line}: ${p.text.slice(0, 120)}`);
      const ctxAfter = paras.slice(idx + 1, Math.min(paras.length, idx + 3)).map((p) => `L${p.line}: ${p.text.slice(0, 120)}`);
      out.push({
        uid: `${chapter}-${section}:L${line}`,
        vol,
        chapter,
        chNum,
        section,
        file,
        line,
        speaker,
        speaker_confidence: confidence,
        register_tier: tier,
        formula,
        quote_text: joined,
        full_para: text,
        context_before: ctxBefore,
        context_after: ctxAfter,
        cjk_len: cjkLen,
      });
    }

    prevSpeaker = speaker;
  }

  return out;
}

// ==========================
// 5 Offline Pre-Screen Probes
// ==========================

function extractRareContentTokens(quote: string): Set<string> {
  // Strip inner quotes & punctuation, collect 2-char CJK chunks excluding stopwords & character names
  const clean = quote.replace(/『[^』]*』/g, '').replace(/[^\u4e00-\u9fff]/g, ' ');
  const tokens = new Set<string>();
  const charNames = new Set(CHARACTER_PROFILES.flatMap((p) => [p.name, ...p.aliases]));
  for (const seg of clean.split(/\s+/)) {
    if (seg.length < 2) continue;
    for (let i = 0; i <= seg.length - 2; i++) {
      const bg = seg.slice(i, i + 2);
      if (STOP_BIGRAMS.has(bg)) continue;
      if (charNames.has(bg)) continue;
      if (/[的了着过在把被将向往从给对和与同便就却又也仍还都很最太极更再已正才只但而并]/.test(bg)) continue;
      tokens.add(bg);
    }
  }
  return tokens;
}

export function evaluateUtteranceOffline(u: DialogueUtterance): {
  flags: OfflineFlagCode[];
  details: string[];
  score: number;
} {
  const flags: OfflineFlagCode[] = [];
  const details: string[] = [];
  let score = 0;

  // Strip inner nested quotes 『...』 so quoting someone else doesn't trigger self-pronoun drift
  const quoteNoNested = u.quote_text.replace(/『[^』]*』/g, '');

  // Probe A: PRONOUN_DRIFT_IN_QUOTE
  const formalMatches = [...new Set([...quoteNoNested.matchAll(FORMAL_SELF_PRONOUN_RE)].map((m) => m[0]))];
  const bareWoMatches = [...quoteNoNested.matchAll(PLAIN_BARE_WO_RE)].map((m) => m[0]);
  if (formalMatches.length > 0 && bareWoMatches.length > 0) {
    // Filter out cases where 弟子/晚辈/小人 is clearly referring to someone else (e.g. "云台弟子", "大弟子")
    const genuineFormal = formalMatches.filter((f) => {
      if (f === '弟子' && /(?:云台|书院|大|二|三|小|门下|本门|武堂|各派|名门)弟子/.test(quoteNoNested)) {
        return /(?:^|[，。：「/])弟子/.test(quoteNoNested);
      }
      if (f === '小人' && /奸诈小人|卑鄙小人|这等小人/.test(quoteNoNested)) return false;
      return true;
    });
    if (genuineFormal.length > 0) {
      flags.push('PRONOUN_DRIFT_IN_QUOTE');
      details.push(`同段自称混跳：身份自称「${genuineFormal.join('/')}」与平称「我」并见`);
      score += 4;
    }
  }

  // Probe B: REGISTER_LEXICON_CLASH (non-FOLK_SOLDIER only!)
  if (u.register_tier !== 'FOLK_SOLDIER') {
    const clashMatches = [...new Set([...quoteNoNested.matchAll(REGISTER_CLASH_RE)].map((m) => m[0]))];
    if (clashMatches.length > 0) {
      flags.push('REGISTER_LEXICON_CLASH');
      details.push(`阶层语域(${u.register_tier})混入年代剧/村俗词：「${clashMatches.join('」「')}」`);
      score += u.register_tier === 'SCHOLAR_MASTER' || u.register_tier === 'ALOOF_SWORD' ? 5 : 3;
    }
  }

  // Probe C: OUTLINE_ITINERARY_QUOTE
  if (u.cjk_len >= 38) {
    const stepHits = [...quoteNoNested.matchAll(ITINERARY_STEP_RE)].map((m) => m[0]);
    const clauses = quoteNoNested.split(/[，。！？；/]+/).filter((s) => countCjk(s) >= 3);
    if (stepHits.length >= 3 && clauses.length >= 4) {
      flags.push('OUTLINE_ITINERARY_QUOTE');
      details.push(`长台词(${u.cjk_len}字/${clauses.length}分句)连缀${stepHits.length}处顺承步骤锚点(${[...new Set(stepHits)].slice(0, 5).join('/')})`);
      score += 3;
    }
  }

  // Probe E: MODERN_DRAMA_SLOGAN
  const sloganHits = [...new Set([...quoteNoNested.matchAll(MODERN_SLOGAN_RE)].map((m) => m[0]))];
  if (sloganHits.length > 0) {
    flags.push('MODERN_DRAMA_SLOGAN');
    details.push(`疑似现代古装剧口号/抽象总括词：「${sloganHits.join('」「')}」`);
    score += 4;
  }

  return { flags, details, score };
}

export function buildDialogueCards(utterances: DialogueUtterance[]): {
  cards: DialogueCraftCard[];
  stats: Record<OfflineFlagCode, number>;
} {
  const stats: Record<OfflineFlagCode, number> = {
    PRONOUN_DRIFT_IN_QUOTE: 0,
    REGISTER_LEXICON_CLASH: 0,
    OUTLINE_ITINERARY_QUOTE: 0,
    CROSS_SCENE_ECHO: 0,
    MODERN_DRAMA_SLOGAN: 0,
  };

  // Precompute Probe D (CROSS_SCENE_ECHO) across sections for same speaker
  const echoByUid = new Map<string, CrossSceneEchoRef>();
  const bySpeaker = new Map<string, { u: DialogueUtterance; tokens: Set<string> }[]>();
  for (const u of utterances) {
    if (u.speaker === '未具名角色' || u.cjk_len < 22) continue;
    const tokens = extractRareContentTokens(u.quote_text);
    if (tokens.size < 4) continue;
    if (!bySpeaker.has(u.speaker)) bySpeaker.set(u.speaker, []);
    bySpeaker.get(u.speaker)!.push({ u, tokens });
  }

  for (const [, list] of bySpeaker.entries()) {
    for (let i = 1; i < list.length; i++) {
      const cur = list[i]!;
      let best: CrossSceneEchoRef | null = null;
      for (let j = Math.max(0, i - 30); j < i; j++) {
        const prev = list[j]!;
        // Must be different section AND within 10 chapters
        if (prev.u.chapter === cur.u.chapter && prev.u.section === cur.u.section) continue;
        if (Math.abs(cur.u.chNum - prev.u.chNum) > 10) continue;

        const shared: string[] = [];
        for (const t of cur.tokens) {
          if (prev.tokens.has(t)) shared.push(t);
        }
        if (shared.length < 4) continue;
        const unionSize = cur.tokens.size + prev.tokens.size - shared.length;
        const jaccard = unionSize > 0 ? shared.length / unionSize : 0;
        if (jaccard >= 0.24 || shared.length >= 6) {
          if (!best || shared.length > best.shared_tokens.length) {
            best = {
              earlier_uid: prev.u.uid,
              earlier_quote: prev.u.quote_text.slice(0, 140),
              shared_tokens: shared.slice(0, 10),
              jaccard: Math.round(jaccard * 100) / 100,
            };
          }
        }
      }
      if (best) {
        echoByUid.set(cur.u.uid, best);
      }
    }
  }

  const cards: DialogueCraftCard[] = [];
  for (const u of utterances) {
    const { flags, details, score: baseScore } = evaluateUtteranceOffline(u);
    let score = baseScore;
    const echo = echoByUid.get(u.uid);
    if (echo) {
      flags.push('CROSS_SCENE_ECHO');
      details.push(`跨节参数复读（与 ${echo.earlier_uid} 重合 ${echo.shared_tokens.length} 词：${echo.shared_tokens.join('/')}，Jaccard=${echo.jaccard}）`);
      score += 5;
    }

    if (flags.length === 0) continue;

    for (const f of flags) stats[f]++;

    cards.push({
      card_id: `DJ-${u.uid}`,
      uid: u.uid,
      chapter: u.chapter,
      chNum: u.chNum,
      section: u.section,
      file: u.file,
      line: u.line,
      speaker: u.speaker,
      register_tier: u.register_tier,
      formula: u.formula,
      flags,
      flag_details: details,
      quote_text: u.quote_text,
      full_para: u.full_para,
      context_before: u.context_before,
      context_after: u.context_after,
      ...(echo ? { cross_scene_echo: echo } : {}),
      priority_score: score,
    });
  }

  // Sort highest priority first, then chronological
  cards.sort((a, b) => b.priority_score - a.priority_score || a.chNum - b.chNum || a.line - b.line);
  return { cards, stats };
}

// ==========================
// LLM Auditor (4 Jin Yong Dialogue Standards)
// ==========================

const DIALOGUE_FLAVOR_SYSTEM_PROMPT = `你是传统金庸武侠长篇《河岳正气歌》的金庸对白质感终审总编。
脚本已用五条规则从全书九千句对白中筛出高危候选卡（每张卡附说话人骨相公式、前后文与跨节复读原句）。

请严按以下四条金庸对白铁尺逐卡甄别，宁缺毋滥，只报真正读着出戏的缺陷（绝不对自然地道的金庸对白强行挑刺）：

1. 【REGISTER_CLASH（身份文白失度 / 年代剧村俗腔）】：
   - 儒师、遗民、宗师、孤客（严修明、李孟、郑思肖、崔伯谦、卫沧、沙无尘、韩青槐、宋致远等）开口是否混入《白鹿原》式近代农村年代剧俗语（「回乡下种那十亩向阳熟地、娶房本分媳妇安生度日」「踏踏实实过安生日子」「安安稳稳耕读度日、多买厚棉衣干姜莫叫风寒侵了筋骨」等婆婆妈妈的俗词）。
   - 注意：农夫、庄稼汉、军汉、少年商客（耿山、王奎、阿思兰、孙婆婆、甘大成、甘二成、陆大娘等）说质朴家常话是完全合法的，绝不可误报！
2. 【OUTLINE_DUMP（大纲清单体长台词 / 缺乏留白）】：
   - 生离死别、散门托孤、摊牌诀别时，一口气把人物下半生四五步安排或行动路线像念大纲清单一样全数塞进一句台词，毫无金庸式的「借一物寄意、话留三分余白」。
   - 注意：正常的战术分派（如临战分兵部署「甲去东门、乙去北墙」）不是大纲体，不要误报！
3. 【CROSS_SCENE_ECHO（跨场设定参数机械复读喂戏）】：
   - 卡片若附有 [前场原句]，核查后场重提旧约时是否一字不漏把前场已交代过的数字/地名/人设参数（如「河内+村西+十亩+向阳熟地+娶本分媳妇」）原样背诵一遍来硬给下句垫话头！
   - 注意：同一角色在不同场合向**不同的新听众**简要说明事实，不算机械复读！只有对**同一听众**重提已知旧事还背参数，才是喂戏病灶。
4. 【SLOGAN_OR_PRONOUN_DRIFT（同句自称混跳 / 现代古装剧口号 / 散文旁白腔入对白）】：
   - 同句/同段台词内，身份自称（老夫/老朽/贫道/洒家/弟子/为师/耿某）与平称「我」无故混跳（如「随老夫回怀州……安顿好我之后」「二哥差我……老夫跑了十七日」「老夫双腿废了……背着我这把残骨头」）。
   - 或出现现代古装剧预告片口号/主题总结句（如「从此庙堂江湖，各走各路」「世道如此」式说教口号）。
   - 或人物张口说**散文书面语/旁白意象词**（如「脱下这身旧衫」「莫再沾半点江湖风波」「守住一身清骨」），读起来像作者在念散文而不是活人开口说话！
   - 反误报：若脚本错误把两位不同说话人的引号并进一张卡，或「我」字属于「我云台/我家/我师父」等复数/领属词，直接判 OK 勿报！

【改写红线（若判 HIGH/MED，给出的 jinyong_rewrite 必须严守）】：
- **必须是活人张口就能说出的自然口语**（严禁「脱下这身旧衫」「江湖风波」「清骨」等散文书面意象腔！例如严修明劝宋致远归乡只需说「宋致远，你也随我回怀州罢。过两日回河内老宅，把门户关上，往后不必再管外头的事了」）；
- 严禁出现 3.0 禁词（一丝/一抹/一缕/霎时/瞬间/并非/并不/反倒/非但/岂不是/这就是说/硬生生/东家/老衲/俺/衙役/龙椅/钦犯）；
- 保持传统旧白话（甚么/罢），保留原文所有硬事实（人物名、地名、剧情节点），绝不扩写注水。

返回严格 JSON：
{
  "findings": [
    {
      "card_id": "必须原样回填输入里的 card_id",
      "code": "REGISTER_CLASH | OUTLINE_DUMP | CROSS_SCENE_ECHO | SLOGAN_OR_PRONOUN_DRIFT",
      "severity": "HIGH | MED",
      "quote": "必须从卡片完整段落中一字不差摘录的病句原文",
      "reason": "简明直指具体病灶",
      "jinyong_rewrite": "可直接替换落盘的金庸式精炼改写句"
    }
  ]
}
若本批所有卡片均无真正问题，返回 {"findings": []}。`;

function formatCardBatch(cards: DialogueCraftCard[]): string {
  return cards
    .map((c) => {
      const lines: string[] = [
        `=== 卡片 ${c.card_id} | ${c.uid} | 说话人：${c.speaker}（${c.register_tier}｜${c.formula}） ===`,
        `[预筛触发]: ${c.flag_details.join('；')}`,
      ];
      if (c.cross_scene_echo) {
        lines.push(
          `[前场原句 ${c.cross_scene_echo.earlier_uid}]: 「${c.cross_scene_echo.earlier_quote}」`
        );
      }
      if (c.context_before.length > 0) {
        lines.push(`[上文]: ${c.context_before.join(' | ')}`);
      }
      lines.push(`[本段完整原文]: ${c.full_para}`);
      if (c.context_after.length > 0) {
        lines.push(`[下文]: ${c.context_after.join(' | ')}`);
      }
      return lines.join('\n');
    })
    .join('\n\n');
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function auditBatchLLM(
  batchId: string,
  cards: DialogueCraftCard[],
  fileTextCache: Map<string, string>
): Promise<CacheEntry> {
  const userPrompt = formatCardBatch(cards);
  const byId = new Map(cards.map((c) => [c.card_id, c]));
  const validCodes: LLMFlawCode[] = [
    'REGISTER_CLASH',
    'OUTLINE_DUMP',
    'CROSS_SCENE_ECHO',
    'SLOGAN_OR_PRONOUN_DRIFT',
  ];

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
            { role: 'system', content: DIALOGUE_FLAVOR_SYSTEM_PROMPT },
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
      const findings: DialogueFinding[] = [];
      let dropped = 0;

      for (const item of rawList) {
        const cid = String(item?.card_id || '').trim();
        const card = byId.get(cid);
        if (!card) continue;
        const quote = String(item?.quote || '').trim();
        const fileSrc = fileTextCache.get(card.file) || card.full_para;
        if (!quote || !verifyQuoteInText(quote, fileSrc)) {
          dropped++;
          continue;
        }
        const rawCode = String(item?.code || '').trim() as LLMFlawCode;
        const code: LLMFlawCode = validCodes.includes(rawCode) ? rawCode : 'REGISTER_CLASH';
        const sev: 'HIGH' | 'MED' = item?.severity === 'HIGH' ? 'HIGH' : 'MED';
        findings.push({
          card_id: card.card_id,
          uid: card.uid,
          chapter: card.chapter,
          chNum: card.chNum,
          file: card.file,
          line: card.line,
          speaker: card.speaker,
          register_tier: card.register_tier,
          code,
          severity: sev,
          offline_flags: card.flags,
          quote,
          reason: String(item?.reason || '').trim(),
          jinyong_rewrite: String(item?.jinyong_rewrite || '').trim(),
        });
      }

      return {
        batch_id: batchId,
        findings,
        dropped_unverified: dropped,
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

function writeFinalReports(
  totalUtterances: number,
  cards: DialogueCraftCard[],
  offlineStats: Record<OfflineFlagCode, number>,
  entries: CacheEntry[]
): void {
  mkdirSync('reports', { recursive: true });
  const allFindings = entries.flatMap((e) => e.findings);
  const dropped = entries.reduce((acc, e) => acc + e.dropped_unverified, 0);

  const sevRank = { HIGH: 0, MED: 1 } as const;
  allFindings.sort(
    (a, b) => sevRank[a.severity] - sevRank[b.severity] || a.chNum - b.chNum || a.line - b.line
  );

  const highCount = allFindings.filter((f) => f.severity === 'HIGH').length;
  const medCount = allFindings.filter((f) => f.severity === 'MED').length;
  const byCode: Record<LLMFlawCode, { HIGH: number; MED: number }> = {
    REGISTER_CLASH: { HIGH: 0, MED: 0 },
    OUTLINE_DUMP: { HIGH: 0, MED: 0 },
    CROSS_SCENE_ECHO: { HIGH: 0, MED: 0 },
    SLOGAN_OR_PRONOUN_DRIFT: { HIGH: 0, MED: 0 },
  };
  for (const f of allFindings) byCode[f.code][f.severity]++;

  writeFileSync(
    OUT_AUDIT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        total_utterances: totalUtterances,
        candidate_cards: cards.length,
        offline_stats: offlineStats,
        batches_run: entries.length,
        dropped_unverified_quotes: dropped,
        HIGH: highCount,
        MED: medCount,
        by_code: byCode,
        findings: allFindings,
      },
      null,
      2
    )
  );

  const md: string[] = [
    '# 《河岳正气歌》金庸对白质感全本审计报告',
    '',
    `> 全书对白段落：**${totalUtterances}**｜五探针预筛高危卡：**${cards.length}**（降噪 **${Math.round((1 - cards.length / Math.max(1, totalUtterances)) * 1000) / 10}%**）｜LLM 批次：${entries.length}｜原文逐字核验过滤幻觉：${dropped} 条｜检出：**HIGH=${highCount}** / **MED=${medCount}**`,
    '',
    '## 一、四维检出总览',
    '',
    '| 代码 | HIGH | MED | 审计维度 |',
    '|---|---:|---:|---|',
    `| \`REGISTER_CLASH\` | ${byCode.REGISTER_CLASH.HIGH} | ${byCode.REGISTER_CLASH.MED} | 身份文白失度 / 年代剧村俗腔 |`,
    `| \`OUTLINE_DUMP\` | ${byCode.OUTLINE_DUMP.HIGH} | ${byCode.OUTLINE_DUMP.MED} | 大纲清单体长台词 / 缺乏留白 |`,
    `| \`CROSS_SCENE_ECHO\` | ${byCode.CROSS_SCENE_ECHO.HIGH} | ${byCode.CROSS_SCENE_ECHO.MED} | 跨场参数机械复读喂戏 |`,
    `| \`SLOGAN_OR_PRONOUN_DRIFT\` | ${byCode.SLOGAN_OR_PRONOUN_DRIFT.HIGH} | ${byCode.SLOGAN_OR_PRONOUN_DRIFT.MED} | 同句自称混跳 / 现代古装剧口号 |`,
    '',
    '## 二、全本精审检出与金庸式改写建议',
    '',
  ];

  if (allFindings.length === 0) {
    md.push('> 零检出！');
  } else {
    for (const f of allFindings) {
      md.push(
        `### [${f.severity}][${f.code}] \`${f.file}:L${f.line}\` · ${f.speaker}（${f.register_tier}）`,
        `- **触发探针**：\`${f.offline_flags.join(', ')}\``,
        `- **病句原文**：「${f.quote}」`,
        `- **诊断**：${f.reason}`,
        `- **金庸式改法**：${f.jinyong_rewrite}`,
        ''
      );
    }
  }

  writeFileSync(OUT_AUDIT_MD, md.join('\n') + '\n');
  console.log(
    `\nDIALOGUE_JINYONG_FLAVOR_DONE utterances=${totalUtterances} cards=${cards.length} batches=${entries.length} HIGH=${highCount} MED=${medCount} dropped=${dropped}`
  );
  console.log('By code:', byCode);
  console.log(`Wrote ${OUT_AUDIT_MD} & ${OUT_AUDIT_JSON}`);
}

// ==========================
// Self-Test Suite (9 deterministic unit tests)
// ==========================

function makeUtterance(
  uid: string,
  chNum: number,
  section: string,
  speaker: string,
  quote: string
): DialogueUtterance {
  const p = PROFILE_BY_NAME.get(speaker);
  return {
    uid,
    vol: 'vol5',
    chapter: `ch${String(chNum).padStart(2, '0')}`,
    chNum,
    section,
    file: `drafts/vol5/ch${String(chNum).padStart(2, '0')}-${section}.md`,
    line: 29,
    speaker,
    speaker_confidence: 'high',
    register_tier: p ? p.tier : 'UNKNOWN',
    formula: p ? p.formula : '未知',
    quote_text: quote,
    full_para: `${speaker}道：「${quote}」`,
    context_before: [],
    context_after: [],
    cjk_len: countCjk(quote),
  };
}

function runSelfTest(): void {
  const results: { name: string; pass: boolean; detail: string }[] = [];
  const assert = (name: string, cond: boolean, detail: string) => results.push({ name, pass: cond, detail });

  // T1: ch56-s05:L29 Yan Xiuming hits all 4 probes (Pronoun + Register + Outline + Cross-Scene Echo vs s02:L65)
  {
    const u1 = makeUtterance(
      'ch56-s02:L65',
      56,
      's02',
      '严修明',
      '往后没有云台书院，也没有大师兄这个名分了。 / 过几日风头平息，你也解下钢剑回河内老宅去。 / 我托卢怀安在村西留了十亩向阳熟地。三十四岁的人了，寻个本分女子成家，平平安安务农度日罢。'
    );
    const u2 = makeUtterance(
      'ch56-s05:L29',
      56,
      's05',
      '严修明',
      '宋致远，你也随老夫回怀州罢。安顿好我之后，便脱下云台旧衫，回河内乡下种村西那十亩向阳熟地，娶房本分媳妇安生度日去。'
    );
    const { cards } = buildDialogueCards([u1, u2]);
    const c2 = cards.find((c) => c.uid === 'ch56-s05:L29');
    const ok =
      !!c2 &&
      c2.flags.includes('PRONOUN_DRIFT_IN_QUOTE') &&
      c2.flags.includes('REGISTER_LEXICON_CLASH') &&
      c2.flags.includes('OUTLINE_ITINERARY_QUOTE') &&
      c2.flags.includes('CROSS_SCENE_ECHO');
    assert('T1_ch56_s05_L29_quadruple_hit', ok, c2 ? c2.flags.join(',') : 'missing');
  }

  // T2: Cleaned natural spoken Jin Yong version of ch56-s05:L29 hits 0 offline flags (and essay-prose version IS caught!)
  {
    const uClean = makeUtterance(
      'ch56-s05:L29',
      56,
      's05',
      '严修明',
      '宋致远，你也随我回怀州罢。过两日回河内老宅，把门户关上，往后不必再管外头的事了。'
    );
    const uEssay = makeUtterance(
      'ch56-s05:L29',
      56,
      's05',
      '严修明',
      '宋致远，你也随我回怀州罢。待我落了脚，你便脱下这身旧衫，莫再沾半点江湖风波。'
    );
    const rClean = evaluateUtteranceOffline(uClean);
    const rEssay = evaluateUtteranceOffline(uEssay);
    assert(
      'T2_ch56_s05_L29_spoken_clean_vs_essay_caught',
      rClean.flags.length === 0 && rEssay.flags.includes('MODERN_DRAMA_SLOGAN'),
      `clean=${rClean.flags.join(',') || '0'} essay=${rEssay.flags.join(',')}`
    );
  }

  // T3: Pei Zheng (ch20-s04:L33) & He Chong (ch48-s02:L33) pronoun drift caught
  {
    const pei = makeUtterance(
      'ch20-s04:L33',
      20,
      's04',
      '裴铮',
      '这二十一年倒没克扣过老夫半个干馍。 / 只是耿将军，老夫双腿早年叫重刑打折废了，背着我这把残骨头，未必走得出黑石山。'
    );
    const he = makeUtterance(
      'ch48-s02:L33',
      48,
      's02',
      '贺重',
      '二哥当夜差我单骑换马北上直奔这旧炭院接应你们。老夫沿途避卡跑了十七日，昨夜方抵燕京。'
    );
    const r1 = evaluateUtteranceOffline(pei).flags.includes('PRONOUN_DRIFT_IN_QUOTE');
    const r2 = evaluateUtteranceOffline(he).flags.includes('PRONOUN_DRIFT_IN_QUOTE');
    assert('T3_pei_and_he_pronoun_drift', r1 && r2, `pei=${r1} he=${r2}`);
  }

  // T4: FOLK_SOLDIER (Aslan) whitelisted from REGISTER_LEXICON_CLASH
  {
    const aslan = makeUtterance(
      'ch50-s01:L10',
      50,
      's01',
      '阿思兰',
      '等商队交完军草，我就回河西娶房本分媳妇，踏踏实实过安生日子去。'
    );
    const hasClash = evaluateUtteranceOffline(aslan).flags.includes('REGISTER_LEXICON_CLASH');
    assert('T4_folk_soldier_register_whitelist', !hasClash, `hasClash=${hasClash}`);
  }

  // T5: ch56-s05:L49 Song Ju modern drama slogan caught
  {
    const song = makeUtterance('ch56-s05:L49', 56, 's05', '宋致远', '三师弟，从此庙堂江湖，各走各路，保重。');
    const ok = evaluateUtteranceOffline(song).flags.includes('MODERN_DRAMA_SLOGAN');
    assert('T5_ch56_s05_L49_modern_slogan', ok, `hit=${ok}`);
  }

  // T6: ch60-s03:L63 Zheng Sixiao fussy rural register clash caught
  {
    const zheng = makeUtterance(
      'ch60-s03:L63',
      60,
      's03',
      '郑思肖',
      '你们既决意出太湖西行，去豫西深山侍奉旧长辈，便安安稳稳耕读度日罢。北方深山入冬早，路上多买些厚棉衣与干姜，莫叫风寒侵了筋骨。'
    );
    const ok = evaluateUtteranceOffline(zheng).flags.includes('REGISTER_LEXICON_CLASH');
    assert('T6_ch60_s03_L63_zheng_register_clash', ok, `hit=${ok}`);
  }

  // T7: Compound 我云台 / 我家 does NOT falsely trigger PRONOUN_DRIFT_IN_QUOTE
  {
    const yan = makeUtterance('ch16-s01:L10', 16, 's01', '严修明', '老夫守着我云台这百十亩薄田，断不容恶客欺门。');
    const hasDrift = evaluateUtteranceOffline(yan).flags.includes('PRONOUN_DRIFT_IN_QUOTE');
    assert('T7_compound_wo_no_false_pronoun_drift', !hasDrift, `hasDrift=${hasDrift}`);
  }

  // T8: Speaker attribution skips addressee in 「冲X道」
  {
    const attr = attributeSpeaker('严修明转望宋致远，叹道：「你十四岁入门……」', null, '');
    assert('T8_speaker_attribution_skips_addressee', attr.speaker === '严修明', `got=${attr.speaker}`);
  }

  // T9: Verbatim quote verification
  {
    const src = '老人随即转望首徒，温声嘱道：「宋致远，你也随老夫回怀州罢。」';
    const ok1 = verifyQuoteInText('宋致远，你也随老夫回怀州罢。', src);
    const ok2 = !verifyQuoteInText('宋致远，你回河内做个县官罢。', src);
    assert('T9_verbatim_quote_verifier', ok1 && ok2, `exact=${ok1} reject=${ok2}`);
  }

  let passed = 0;
  for (const r of results) {
    if (r.pass) passed++;
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name} — ${r.detail}`);
  }
  console.log(`\nDIALOGUE_FLAVOR_SELF_TEST ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

// ==========================
// Main CLI
// ==========================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const runLLM = args.includes('--llm');
  const fresh = args.includes('--fresh');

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

  const allUtterances: DialogueUtterance[] = [];
  const fileTextCache = new Map<string, string>();
  let sectionsScanned = 0;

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
      if (chFilter && !chFilter.has(chNum)) continue;
      const chapter = `ch${m[1]}`;
      const section = m[2]!;
      const filePath = `${dir}/${fname}`;
      const raw = readFileSync(filePath, 'utf8');
      fileTextCache.set(filePath, raw);
      sectionsScanned++;
      allUtterances.push(...extractUtterancesFromSection(vol, chapter, chNum, section, filePath, raw));
    }
  }

  const { cards, stats } = buildDialogueCards(allUtterances);
  mkdirSync('reports', { recursive: true });
  writeFileSync(
    OUT_CARDS_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        sections_scanned: sectionsScanned,
        total_utterances: allUtterances.length,
        candidate_cards: cards.length,
        offline_stats: stats,
        cards,
      },
      null,
      2
    )
  );

  const denoisePct = Math.round((1 - cards.length / Math.max(1, allUtterances.length)) * 1000) / 10;
  console.log(
    `DIALOGUE_FLAVOR_OFFLINE sections=${sectionsScanned} utterances=${allUtterances.length} cards=${cards.length} denoise=${denoisePct}%`
  );
  console.log('  Offline hits:', stats);
  console.log(`Wrote ${OUT_CARDS_JSON}`);

  if (!runLLM) {
    console.log('\n[Top 12 High-Priority Candidate Cards]:');
    for (const c of cards.slice(0, 12)) {
      console.log(`  - ${c.uid} [${c.speaker}/${c.register_tier}] score=${c.priority_score} flags=${c.flags.join(',')}`);
    }
    return;
  }

  if (!API_KEY) {
    console.error('ERROR: DEEPSEEK_API_KEY is not set.');
    process.exit(1);
  }
  if (fresh && existsSync(CACHE_JSONL)) unlinkSync(CACHE_JSONL);

  const cached = new Map<string, CacheEntry>();
  if (existsSync(CACHE_JSONL)) {
    for (const line of readFileSync(CACHE_JSONL, 'utf8').split(/\r?\n/)) {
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

  const batches = chunkArray(cards, 6);
  const jobs = batches.map((batchCards, idx) => ({
    batchId: `DJ-B${String(idx + 1).padStart(2, '0')}`,
    batchCards,
  }));
  const todo = jobs.filter((j) => !cached.has(j.batchId));
  console.log(
    `Starting LLM Jin Yong dialogue flavor audit: total_batches=${jobs.length} todo=${todo.length} concurrency=${CONCURRENCY} model=${MODEL} effort=${REASONING_EFFORT}`
  );

  let completed = jobs.length - todo.length;
  await runPool(todo, CONCURRENCY, async (job) => {
    const entry = await auditBatchLLM(job.batchId, job.batchCards, fileTextCache);
    cached.set(entry.batch_id, entry);
    appendFileSync(CACHE_JSONL, JSON.stringify(entry) + '\n');
    completed++;
    const h = entry.findings.filter((f) => f.severity === 'HIGH').length;
    const m = entry.findings.filter((f) => f.severity === 'MED').length;
    console.log(
      `  [${completed}/${jobs.length}] ${entry.batch_id} -> HIGH=${h} MED=${m} dropped=${entry.dropped_unverified} tok=${entry.prompt_tokens}/${entry.completion_tokens}`
    );
    return entry;
  });

  const finalEntries = jobs.map((j) => cached.get(j.batchId)!).filter(Boolean);
  writeFinalReports(allUtterances.length, cards, stats, finalEntries);
  if (existsSync(CACHE_JSONL)) unlinkSync(CACHE_JSONL);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
