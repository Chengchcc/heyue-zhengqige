#!/usr/bin/env bun
/**
 * 《河岳正气歌》人物表现四维量化审计与行为曲线遥测引擎（SPC 控制图模型）
 *
 * 量化机制：
 *   1. 四维性格带宽（0-10）：restraint(克制沉稳) / register(礼度文雅) / warmth(温和锋芒) / composure(定力从容)
 *   2. 三通道加权观测：表情 facial(0.30) + 语言 speech(0.35) + 动作 action(0.35)
 *   3. 动态阈值 = 初始基线 baseline + 重大情节永久迁移 ΣarcShifts ± 场景压力松弛 Δscene（及伪装覆写 disguise）
 *   4. 双层判据：OOC_HARD（极端红线越界 >= 2.0 一票否决） + OOC_BAND（样本 >= 3 场景加权均值冲出允许带）
 *
 * 用法：
 *   bun scripts/audit-character-ooc.ts                  # 全库扫描
 *   bun scripts/audit-character-ooc.ts --telemetry      # 打印全库角色性格波动曲线并写入 reports/character-telemetry.json
 *   bun scripts/audit-character-ooc.ts --self-test      # 运行 10 项 OOC 变异测试＋高压力/伪装/永久迁移正控测试
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export type Axis = 'restraint' | 'register' | 'warmth' | 'composure';
export type Channel = 'facial' | 'speech' | 'action';
export type Band = [number, number];

export interface ArcShift {
  at: string;
  event: string;
  delta: Partial<Record<Axis, [number, number]>>;
}

export interface RelationPolicy {
  strangerWarmthMax?: number;
  hostileWarmthMax?: number;
}

export interface PersonalitySpec {
  baseline: Record<Axis, Band>;
  relationPolicy?: RelationPolicy;
  arcShifts: ArcShift[];
}

export interface RelationshipMilestone {
  at: string;
  tier: 0 | 1 | 2 | 3 | 4; // 0陌生 1敌对 2初识 3过命同道 4至亲深交
  label: string;
  forbiddenVocatives?: string[];
}

export interface InjurySpec {
  limb: string;
  from: string;
  to: string;
  forbiddenRegex: string;
  reason: string;
}

export interface RelationshipSpec {
  pair: [string, string];
  symmetric: boolean;
  timeline: RelationshipMilestone[];
}

export interface SceneProfile {
  pressure?: number;
  reason?: string;
  disguises?: Record<string, Partial<Record<Axis, Band>>>;
}

export interface OocCharacterSpec {
  aliases: string[];
  martialTier: number;
  age: number;
  originTier: string;
  forbiddenSelfPronouns?: string[];
  forbiddenWeapons?: string;
  injuries?: InjurySpec[];
  personality?: PersonalitySpec;
  gender?: 'female' | 'male';
}

export interface OocCanonState {
  characters: Record<string, OocCharacterSpec>;
  archetypes?: Record<string, OocCharacterSpec>;
  sceneProfiles?: Record<string, SceneProfile>;
  relationships?: RelationshipSpec[];
}

export interface OocIssue {
  code: 'OOC_HARD' | 'OOC_BAND' | 'OOC_RELATION' | 'OOC_TITLE' | 'OOC_ABILITY';
  character: string;
  axis: Axis;
  channel: Channel | 'aggregate';
  line: number;
  score: number;
  band: Band;
  match: string;
  detail: string;
}

export interface VoiceSample {
  character: string;
  chars: number;
  exclam: number;
  question: number;
  selfRefs: string[];
}

export interface VoiceProfileSummary {
  character: string;
  quotes: number;
  avgChars: number;
  exclamRate: number;
  questionRate: number;
  topSelfRef: string;
}

export interface DyadicTelemetry {
  section: string;
  from: string;
  to: string;
  tier: number;
  relationLabel: string;
  warmthScore: number;
  samples: number;
  maxAllowedWarmth: number;
}

export interface AxisTelemetry {
  score: number;
  samples: number;
  band: Band;
  status: 'OK' | 'EDGE' | 'OVER';
  channels: Partial<Record<Channel, number>>;
}

export interface CharacterSectionTelemetry {
  section: string;
  character: string;
  pressure: number;
  disguised: boolean;
  axes: Partial<Record<Axis, AxisTelemetry>>;
}

interface Coord {
  vol: number;
  ch: number;
  sec: number;
  line: number;
}

function parseCoord(spec: string, fallbackLine = 1, fallbackSec = 1): Coord {
  const m = spec.match(/vol(\d+)\/ch(\d+)-s(\d+)(?::(\d+))?/);
  if (m) {
    return {
      vol: Number(m[1]),
      ch: Number(m[2]),
      sec: Number(m[3]),
      line: m[4] ? Number(m[4]) : fallbackLine,
    };
  }
  const chM = spec.match(/vol(\d+)\/ch(\d+)(?:\.md)?(?::(\d+))?/);
  if (chM) {
    return {
      vol: Number(chM[1]),
      ch: Number(chM[2]),
      sec: fallbackSec,
      line: chM[3] ? Number(chM[3]) : fallbackLine,
    };
  }
  return { vol: 99, ch: 99, sec: 99, line: fallbackLine };
}

function compareCoord(a: Coord, b: Coord): number {
  if (a.vol !== b.vol) return a.vol - b.vol;
  if (a.ch !== b.ch) return a.ch - b.ch;
  if (a.sec !== b.sec) return a.sec - b.sec;
  return a.line - b.line;
}

function clamp(v: number, lo = 0, hi = 10): number {
  return Math.max(lo, Math.min(hi, Math.round(v * 10) / 10));
}

function sectionKeyFromRel(relPath: string): string {
  const m = relPath.match(/(vol\d+\/ch\d+-s\d+)/);
  return m ? m[1]! : relPath;
}

interface SignalRule {
  axis: Axis;
  channel: Channel;
  score: number;
  regex: RegExp;
  hard?: boolean;
  label: string;
}

const AXES: Axis[] = ['restraint', 'register', 'warmth', 'composure'];
const CHANNEL_WEIGHTS: Record<Channel, number> = {
  facial: 0.3,
  speech: 0.35,
  action: 0.35,
};

const AXIS_ZH: Record<Axis, string> = {
  restraint: '克制',
  register: '礼度',
  warmth: '温和',
  composure: '定力',
};

/**
 * 金庸古白话三通道行为信号词典（表情 / 语言 / 动作）
 * hard=true 表示强极端行为：偏离当前有效带宽 >= 2.0 分即触发 OOC_HARD 一票否决
 */
const SIGNALS: SignalRule[] = [
  // === 1. restraint（克制/沉稳 0-10）===
  { axis: 'restraint', channel: 'speech', score: 0.8, hard: true, regex: /咆哮|歇斯底里|嘶哑狂吼|发疯般狂骂|暴跳如雷|破口大骂|跳脚大骂/, label: '极端失控狂吼' },
  { axis: 'restraint', channel: 'action', score: 1.0, hard: true, regex: /发了疯一般|一掌拍碎|拍案大骂|拍案而起|砸烂桌子|掀翻桌子|霍然推案|直捶泥地/, label: '激烈砸物/失控动作' },
  { axis: 'restraint', channel: 'speech', score: 2.2, hard: true, regex: /撕心裂肺的嘶喊|疯狂大笑|放肆狂笑|嘶声狂吼|失声嘶嚎/, label: '剧烈失声嘶喊/狂笑' },
  { axis: 'restraint', channel: 'speech', score: 3.2, regex: /暴喝|怒吼|狂吼|大吼|厉声暴喝|嘶声喝道|怒骂|大骂/, label: '高声暴喝/怒吼' },
  { axis: 'restraint', channel: 'action', score: 3.5, regex: /猛地一拳砸|猛地一拍大腿|咬牙切齿|摔门而出/, label: '大动作宣泄' },
  { axis: 'restraint', channel: 'speech', score: 5.2, regex: /喝问|冷喝|斥道|娇叱|厉声喝问|急喝|高声喝道/, label: '中强喝止' },
  { axis: 'restraint', channel: 'facial', score: 5.5, regex: /浓眉一立|柳眉一扬|眉峰紧锁|双目赤红|脸色微沉/, label: '情绪微起' },
  { axis: 'restraint', channel: 'speech', score: 8.2, regex: /沉声道|沉声问道|沉声追问|沉声答道|淡淡道|淡淡的道|平平实实|缓缓问道|语声沉稳|缓声道|低声道/, label: '沉静克制口吻' },
  { axis: 'restraint', channel: 'facial', score: 8.8, regex: /神色沉静|沉静如水|面色反倒愈发平静|神色丝毫不改|神色平静|清冷孤傲|神色如常|波澜不惊/, label: '神色沉静克制' },
  { axis: 'restraint', channel: 'action', score: 8.6, regex: /不卑不亢|慢吞吞|不动声色|缓缓收回|微微一敛|稳稳站住|按住.*臂膀|轻拂/, label: '沉稳克制动作' },

  // === 2. register（礼度/文雅 0-10）===
  { axis: 'register', channel: 'speech', score: 0.8, hard: true, regex: /妈的|放屁|来个屁|懂个屁|王八蛋|混账东西|臭婆娘|狗杂种/, label: '极端粗鄙脏话' },
  { axis: 'register', channel: 'speech', score: 1.8, hard: true, regex: /老子(?!说)|蠢材|狗命|呸了一声|呸！|秃驴|臭小子|下三滥|滚刀肉/, label: '市井粗口' },
  { axis: 'register', channel: 'facial', score: 3.0, regex: /涎着脸|咧嘴露出一口|挤眉弄眼|歪嘴嬉笑|皮笑肉不笑/, label: '市井俚俗神态' },
  { axis: 'register', channel: 'speech', score: 3.2, regex: /呆小子|呆书生|小丫头|怪人|缺德|好大的口气|姓.+的好大口气|臭要饭的|管他.+苦哈哈/, label: '江湖直率口吻' },
  { axis: 'register', channel: 'action', score: 5.5, regex: /拱了拱手|抱拳见礼|朗声一笑|爽朗大笑/, label: '寻常江湖礼数' },
  { axis: 'register', channel: 'speech', score: 8.4, hard: true, regex: /晚辈|在下|老先生|阁下|斗胆|佩服之至|谨记|敢问.+高姓/, label: '雅正书生礼辞' },
  { axis: 'register', channel: 'speech', score: 9.3, hard: true, regex: /小女子|家父|万望恕罪|不吝赐教|愚兄|岂敢/, label: '极度端庄闺秀/谦恭辞令' },
  { axis: 'register', channel: 'action', score: 8.6, regex: /郑重拱手|深深一揖|微微福了一礼|躬身行了三礼|郑重抱拳|正襟南向|微垂眼帘|整理衣襟/, label: '雅正礼仪动作' },

  // === 3. warmth（温和/锋芒 0-10）===
  { axis: 'warmth', channel: 'facial', score: 1.0, hard: true, regex: /狞笑|阴恻恻|嗜血冷笑|怨毒|阴狠得意|凶光大盛|眼底凶光|眼神如狼|杀机骤盛/, label: '阴狠嗜血神态' },
  { axis: 'warmth', channel: 'speech', score: 1.2, hard: true, regex: /剁碎|砸成肉泥|休想活着|杀光|剥了.+皮|血洗|灭口/, label: '凶戾杀伐狠话' },
  { axis: 'warmth', channel: 'speech', score: 2.8, regex: /冷笑道|嗤笑道|寒声道|冷冷道|冷冷的道|刻薄的嘲弄|阴冷/, label: '冷峻嘲讽口吻' },
  { axis: 'warmth', channel: 'speech', score: 3.0, hard: true, regex: /娇叱|轻哼一声|低声哼道|柳眉倒竖|杏眼圆睁|尖刻呛道|泼辣骂道/, label: '泼辣尖刻/娇叱冷哼' },
  { axis: 'warmth', channel: 'facial', score: 3.2, regex: /冷如霜雪|清寒如冬霜|眼底冷芒|满脸戾气|冷冽双目/, label: '清寒凛冽神态' },
  { axis: 'warmth', channel: 'facial', score: 5.5, regex: /神色凝重|微一颔首|微微点头|淡淡掠过/, label: '中性平正神态' },
  { axis: 'warmth', channel: 'speech', score: 8.6, hard: true, regex: /温声道|温言道|柔声道|柔声笑道|温声安顿|温声问道|轻声宽慰|软糯/, label: '温柔和煦口吻' },
  { axis: 'warmth', channel: 'facial', score: 8.4, regex: /淡笑道|微微一笑|浅浅一弯|憨厚一笑|含笑|满脸笑意|噗嗤一笑|眉眼温润|弯眼笑道|抿嘴轻笑|抿嘴一笑|眉眼弯弯/, label: '温和含笑神态' },
  { axis: 'warmth', channel: 'action', score: 8.5, regex: /轻拍着脊背|快步走下石阶扶起|细心装回|小心吹去|递上热粥|帮着托起|亲手递过/, label: '体贴温厚举止' },

  // === 4. composure（定力/从容 0-10）===
  { axis: 'composure', channel: 'action', score: 0.8, hard: true, regex: /魂飞魄散|魂不附体|连滚带爬|扑通一声滚扑|吓得手忙脚乱|吓得直哆嗦|吓得浑身一抖/, label: '极度惊惶失态' },
  { axis: 'composure', channel: 'speech', score: 1.2, hard: true, regex: /抖得不成调|尖着嗓子嘶嚎|扯破喉咙尖叫|颤声求饶|吓得破音/, label: '惊恐失声求饶' },
  { axis: 'composure', channel: 'facial', score: 3.2, regex: /脸色惨白|骇然变色|惊骇欲绝|又惊又窘|耳根.+发烫|手足无措|慌不择路/, label: '明显慌乱/窘迫' },
  { axis: 'composure', channel: 'facial', score: 5.5, regex: /心头一震|心头微凛|呼吸骤然一滞|眉心微动|微微一怔/, label: '警觉震动（常态）' },
  { axis: 'composure', channel: 'action', score: 8.6, regex: /半步不退|寸步不退|从容不迫|神色丝毫不乱|半点不慌|从容整理|稳稳钉住|泰然|临危不乱/, label: '泰然从容定力' },
  { axis: 'composure', channel: 'facial', score: 8.5, regex: /眼神沉静如铁|目光沉定|神色端正|浑不在意|悠闲盘腿|潇洒从容/, label: '眼神定力十足' },
];

interface AliasEntry {
  alias: string;
  charId: string;
}

function buildAliasTable(state: OocCanonState): AliasEntry[] {
  const list: AliasEntry[] = [];
  for (const [charId, spec] of Object.entries(state.characters)) {
    for (const alias of spec.aliases) {
      list.push({ alias, charId });
    }
  }
  return list.sort((a, b) => b.alias.length - a.alias.length);
}

function buildArchetypeAliasTable(state: OocCanonState): AliasEntry[] {
  const list: AliasEntry[] = [];
  for (const [archId, spec] of Object.entries(state.archetypes ?? {})) {
    for (const alias of spec.aliases) {
      list.push({ alias, charId: archId });
    }
  }
  return list.sort((a, b) => b.alias.length - a.alias.length);
}

function getEntitySpec(
  id: string,
  state: OocCanonState,
): { spec: OocCharacterSpec; isArchetype: boolean } | null {
  if (state.characters[id]) return { spec: state.characters[id]!, isArchetype: false };
  if (state.archetypes?.[id]) return { spec: state.archetypes[id]!, isArchetype: true };
  return null;
}

const CROWD_NPC_RE = /(?:人群|众人|尖厉惨呼|凄厉惨呼|远处传来)/;

function matchLastAlias(text: string, list: AliasEntry[]): { charId: string; pos: number } | null {
  let bestChar: string | null = null;
  let bestPos = -1;
  for (const { alias, charId } of list) {
    const idx = text.lastIndexOf(alias);
    if (idx !== -1 && idx > bestPos) {
      bestPos = idx;
      bestChar = charId;
    }
  }
  return bestChar ? { charId: bestChar, pos: bestPos } : null;
}

function matchFirstAlias(text: string, list: AliasEntry[]): { charId: string; pos: number } | null {
  let bestChar: string | null = null;
  let bestPos = 9999;
  for (const { alias, charId } of list) {
    const idx = text.indexOf(alias);
    if (idx !== -1 && idx < bestPos) {
      bestPos = idx;
      bestChar = charId;
    }
  }
  return bestChar ? { charId: bestChar, pos: bestPos } : null;
}

export function stripObjectPhrases(text: string): string {
  return (
    text
      .replace(
      /(?:冲着?|朝着?|对着|对(?!面|方)|向着?|替|跟|与|和|望向|望着|盯着|盯住|落在|深知|瞥见|瞥了|瞥过|扫过|扫了|看见|看了|(?<!只)见|听见|想起|认出|看着|掌心下|离|距|把|将|被|叫|令|逼得|迎着|护着|扶起|拉住|按住|拍了拍|指着|打量|挑飞|逼退|震退|荡开|点中|平拍|斩杀|劈死|打翻|放倒|扫翻|到|往|眼前这|眼前那|身前这|身旁这|对面这|连同|看向|转向|止住|嘱咐|吩咐|给)[^，。：！？]{1,22}/g,
        ' ',
      )
    // 处所宾语里的名字也不是说话人（「目光在周衡脸上一扫」「手掌按在沈荇肩上」）
    .replace(
      /(?:在|于)[^，。：！？]{1,8}?(?:身上|脸上|手上|心中|心口|胸口|怀里|眼前|身旁|身边|身后|脚下|肩上|头上|背上|跟前)/g,
      ' ',
    )
  );
}

const SELF_REF_RE = /(?:我|老夫|在下|小人|贫道|老朽|俺|晚辈|晚生|学生|小生|后学|本座|本官|奴家|小老儿|贫僧|老衲|洒家|老拙)$/;
const SELF_HEAD_RE = /^(?:老夫|在下|小人|贫道|老朽|俺|晚生|本座|本官|奴家|小老儿|贫僧|老衲|洒家|老拙)([^，。：！？\s]{1,4})/;

// 台词一开头就自称报出姓名（「老夫游通，沿东山山脊…」）：说话人就是这个人，不必靠话前句去猜
export function selfNamedSpeaker(quote: string, aliases: AliasEntry[]): string | null {
  const hit = quote.match(SELF_HEAD_RE);
  if (!hit) return null;
  const token = hit[1] ?? '';
  for (const { alias, charId } of aliases) {
    if (token === alias || token.startsWith(alias)) return charId;
  }
  return null;
}

// 台词开头称呼到的人是听话人，不是说话人（「多谢许掌柜点醒」不会是许掌柜自己说的）；自称除外
export function speakerAddressedAtStart(quote: string, speakerId: string, aliases: AliasEntry[]): boolean {
  const head = quote.slice(0, 14);
  for (const { alias, charId } of aliases) {
    if (charId !== speakerId) continue;
    const idx = head.indexOf(alias);
    if (idx === -1) continue;
    const before = head.slice(Math.max(0, idx - 3), idx);
    const after = head.slice(idx + alias.length);
    // 自称其名的不算称呼：「晚辈怀州云台周衡」「我叫周衡」；名字后紧接「我／本人」或句号（「怀州云台周衡。」）；
    // 或接「铭感／记下／佩服」一类（「…浊世，周衡佩服」）；或前面已先叫过别人（「焦老伯这般相助，周衡铭感在心」）
    const selfHead = /(?:我|老夫|在下|小人|贫道|老朽|俺|晚辈|晚生|学生|小生|后学|本座|本官|奴家|小老儿|贫僧|老衲|洒家|老拙)(?:叫|是|姓|名)?$/.test(before);
    if (selfHead) continue;
    if (/^(?:我|自己|亲自|本人|不才)/.test(after)) continue;
    if (after.startsWith('。')) continue;
    if (/^(?:铭感|记下|领情|感激|不敢忘|佩服|敬重|惭愧)/.test(after)) continue;
    // 引号一开头就是自称词（「晚辈怀州云台周衡，方才…」）：后面紧跟着的名字是自报家门
    if (/^(?:我|老夫|在下|小人|贫道|老朽|俺|晚辈|晚生|学生|小生|后学|本座|本官|奴家|小老儿|贫僧|老衲|洒家|老拙)/.test(quote)) continue;
    if (aliases.some((o) => o.charId !== speakerId && head.slice(0, idx).includes(o.alias))) continue;
    // 分句开头的人名后面直接接动词，是自称做主语；接逗号或「莫怪／见谅／你」一类，才是称呼
    if (/[，、]\s]$/.test(before) && /^[^，。！？、]/.test(after) && !/^(?:莫怪|见谅|恕罪|海涵|包涵|指教|教训|你|您)/.test(after)) continue;
    return true;
  }
  return false;
}

function resolveSpeakerFromClause(
  clause: string,
  aliases: AliasEntry[],
  archAliases: AliasEntry[],
  fallbackSpeaker: string | null,
  femaleAliases: AliasEntry[] = [],
): string | null {
  if (!clause.trim()) return fallbackSpeaker;
  // 前文若有别的台词，只搜引号之外的叙述与标签（与 audit-epistemic.ts 同一口径）
  clause = clause.replace(/「[^「」]*」/g, '」');
  const parts = clause.split(/[。！？]/).filter((s) => s.trim().length > 0);
  const rawLast = parts[parts.length - 1] ?? clause;
  const target = stripObjectPhrases(rawLast);

  const namedHit = matchLastAlias(target, aliases);
  const archHit = matchLastAlias(target, archAliases);
  const crowdMatch = target.match(CROWD_NPC_RE);
  const crowdPos = crowdMatch?.index ?? -1;

  // 话前句里现冒出一个不带名字的人物开口（「忽然跳起一条精瘦汉子，拍着大腿大笑」）：说话人未具名，不沿用上一个说话人
  const newNpc = target.match(/(?:跳起|闪出|钻出|冲出|探出|走出|走进|进来|闯进|站起|站出|赶来|迎上|上前|出现)一[条个位名][^，。：！？]{0,8}?(?:汉子|老者|老人|老汉|大汉|少年|妇人|女子|姑娘|僧人|道人|伙计|后生|村夫|船家|军汉)/);
  const newNpcPos = newNpc?.index ?? -1;
  if (crowdPos > (namedHit?.pos ?? -1) && crowdPos > (archHit?.pos ?? -1)) return null;
  if (newNpcPos > (namedHit?.pos ?? -1) && newNpcPos > (archHit?.pos ?? -1)) return null;
  if (namedHit && (!archHit || namedHit.pos >= archHit.pos)) return namedHit.charId;
  if (archHit) return archHit.charId;


  if (/(?:他|她|老人|那老者|这人|那人|对方|老汉)/.test(target)) {
    // 「她」回指话前文里最近的女角（性别取自 canon-state 的 gender 字段）
    if (/她/.test(target) && femaleAliases.length) {
      const femaleHit = matchLastAlias(stripObjectPhrases(clause), femaleAliases);
      if (femaleHit) return femaleHit.charId;
    }
    const prevPart = parts.length >= 2 ? parts[parts.length - 2] ?? '' : '';
    if (/只见/.test(prevPart)) {
      const prevClean = stripObjectPhrases(prevPart);
      const pvNamed = matchLastAlias(prevClean, aliases);
      const pvArch = matchLastAlias(prevClean, archAliases);
      if (pvNamed && (!pvArch || pvNamed.pos >= pvArch.pos)) return pvNamed.charId;
      if (pvArch) return pvArch.charId;
    }

    const fullClean = stripObjectPhrases(clause);
    // 代词主语回指：取首个主语句的主语；紧跟在「」」之后的句子是上一句台词的标签，不作主语句
    let si = 0;
    while (si < parts.length && (parts[si] ?? '').trimStart().startsWith('」')) si++;
    const firstSent = stripObjectPhrases(parts[si] ?? clause);
    const firstNamed = matchFirstAlias(firstSent, aliases);
    const firstArch = matchFirstAlias(firstSent, archAliases);
    if (firstNamed && (!firstArch || firstNamed.pos <= firstArch.pos)) return firstNamed.charId;
    if (firstArch) return firstArch.charId;

    const fbNamed = matchLastAlias(fullClean, aliases);
    const fbArch = matchLastAlias(fullClean, archAliases);
    if (fbNamed && (!fbArch || fbNamed.pos >= fbArch.pos)) return fbNamed.charId;
    if (fbArch) return fbArch.charId;
  }
  return fallbackSpeaker;
}

function findClauseSubject(
  clause: string,
  aliases: AliasEntry[],
  archAliases: AliasEntry[],
  prevSubject: string | null,
): string | null {
  const trimmed = clause.trim();
  if (/^(?:想起|脑中|只见|望见|瞥见|听见|听得|听闻|眼见|只听)/.test(trimmed)) {
    const afterObs = trimmed.replace(
      /^(?:想起|脑中|只见|望见|瞥见|听见|听得|听闻|眼见|只听)[^，。]{0,4}/,
      '',
    );
    const head = afterObs.slice(0, 14);
    if (CROWD_NPC_RE.test(head)) return null;
    const namedHit = matchFirstAlias(head, aliases);
    const archHit = matchFirstAlias(head, archAliases);
    if (namedHit && (!archHit || namedHit.pos <= archHit.pos)) return namedHit.charId;
    if (archHit) return archHit.charId;
    return null;
  }

  const cleaned = stripObjectPhrases(trimmed);
  const namedHit = matchFirstAlias(cleaned, aliases);
  const archHit = matchFirstAlias(cleaned, archAliases);
  const crowdMatch = cleaned.match(CROWD_NPC_RE);
  if (
    crowdMatch &&
    crowdMatch.index !== undefined &&
    crowdMatch.index < (namedHit?.pos ?? 9999) &&
    crowdMatch.index < (archHit?.pos ?? 9999)
  ) {
    return null;
  }
  if (namedHit && (!archHit || namedHit.pos <= archHit.pos)) return namedHit.charId;
  if (archHit) return archHit.charId;
  if (/^(?:他|她|老人|老者|这人|那人|对方)/.test(trimmed)) return prevSubject;
  return prevSubject;
}

export function computeEffectiveBands(
  charId: string,
  spec: OocCharacterSpec,
  sectionCoord: Coord,
  sceneProfile?: SceneProfile,
  autoPressure = 0,
): { bands: Record<Axis, Band>; pressure: number; disguised: boolean } | null {
  if (!spec.personality) return null;
  const bands: Record<Axis, Band> = {
    restraint: [...spec.personality.baseline.restraint] as Band,
    register: [...spec.personality.baseline.register] as Band,
    warmth: [...spec.personality.baseline.warmth] as Band,
    composure: [...spec.personality.baseline.composure] as Band,
  };

  // Apply cumulative permanent arc shifts up to current section
  for (const shift of spec.personality.arcShifts) {
    if (compareCoord(sectionCoord, parseCoord(shift.at, 1)) >= 0) {
      for (const axis of AXES) {
        const d = shift.delta[axis];
        if (d) {
          bands[axis] = [clamp(bands[axis][0] + d[0]), clamp(bands[axis][1] + d[1])];
        }
      }
    }
  }

  // Apply explicit scene disguise override if active
  let disguised = false;
  const dis = sceneProfile?.disguises?.[charId];
  if (dis) {
    disguised = true;
    for (const axis of AXES) {
      if (dis[axis]) bands[axis] = [...dis[axis]!] as Band;
    }
  }

  // Apply scene pressure relaxation (temporary downward elasticity on restraint/composure/warmth)
  const pressure = Math.max(sceneProfile?.pressure ?? 0, autoPressure);
  if (pressure > 0) {
    bands.restraint = [clamp(bands.restraint[0] - pressure), bands.restraint[1]];
    bands.composure = [clamp(bands.composure[0] - pressure * 0.8), bands.composure[1]];
    bands.warmth = [clamp(bands.warmth[0] - pressure * 0.5), bands.warmth[1]];
  }

  return { bands, pressure, disguised };
}

const REL_TIER_ZH: Record<number, string> = {
  0: '陌生人',
  1: '敌对',
  2: '初识',
  3: '同道/过命',
  4: '至亲/深交',
};

const DYADIC_CARE_RE =
  /别冻坏|莫着凉|身子要紧|快趁热喝|好孩子|傻丫头|自家兄弟|咱自家|别怕有我在|照顾好自己|别委屈|别太慌神|伤还疼不疼|快歇着|暖暖身子|莫急.*身子/;
const DYADIC_WARM_TAG_RE =
  /温声道|温言道|柔声道|柔声笑道|温声问道|轻声宽慰|放软嗓音|宽慰道|温和笑道|淡笑道|含笑道|心疼地念叨/;
const DYADIC_COLD_RE =
  /冷笑道|嗤笑道|寒声道|冷冷道|冷冷的道|冷喝|冷斥道|怒斥|滚出去|休想活着|剁碎|淡漠|淡淡道|冷声道/;

const NON_MARTIAL_ACTION_RE =
  /足尖一点|凌空掠出|飞身跃上|催动内劲|听风辨位|一掌震退|真气涌动|剑气纵横|轻功纵跃/;
const SELF_REF_LIST = ['晚辈', '在下', '老夫', '老道', '贫道', '老九', '老子', '小的', '小女子', '本官', '咱们', '我'];

function getRelation(
  from: string,
  to: string,
  coord: Coord,
  state: OocCanonState,
): { tier: number; label: string; forbiddenVocatives: string[] } {
  const rels = state.relationships ?? [];
  let matched: RelationshipSpec | null = null;
  for (const r of rels) {
    if (r.pair[0] === from && r.pair[1] === to) {
      matched = r;
      break;
    }
    if (r.symmetric && r.pair[0] === to && r.pair[1] === from) {
      matched = r;
      break;
    }
  }
  if (!matched) return { tier: 0, label: '陌生人', forbiddenVocatives: [] };
  let cur: { tier: number; label: string; forbiddenVocatives: string[] } = {
    tier: 0,
    label: '陌生人',
    forbiddenVocatives: [],
  };
  for (const ms of matched.timeline) {
    if (compareCoord(coord, parseCoord(ms.at, 1)) >= 0) {
      cur = {
        tier: ms.tier,
        label: ms.label,
        forbiddenVocatives: ms.forbiddenVocatives ?? [],
      };
    }
  }
  return cur;
}

function resolveAddressee(
  beforeClause: string,
  quoteText: string,
  speaker: string,
  aliases: AliasEntry[],
): string | null {
  // 1. Check true vocative at the opening of the quote (e.g. 「周小友，……」「喂，呆书生，……」), NOT third-person mentions like 「方才崔伯谦来」
  const vocMatch = quoteText.match(/^(?:喂[，,]?|唉[，,]?|哼[，,]?)?([^，。！？：]{1,6})[，！：？]/);
  if (vocMatch) {
    const voc = vocMatch[1] ?? '';
    for (const { alias, charId } of aliases) {
      if (charId === speaker) continue;
      if (voc === alias || voc.endsWith(alias)) return charId;
    }
  }
  // 2. Check explicit preposition/gaze addressee right before the quote
  const lastSent = beforeClause.split(/[。！？]/).filter((s) => s.trim()).pop() ?? beforeClause;
  const prepRe =
    /(?:冲着?|朝着?|对着?|向着?|望向|盯着|偏头望向|转头.{0,4}问|跟|见(?:这|那)?|瞥了|扶起|转向)([^，。：！？]{1,16})/g;
  let lastTarget: string | null = null;
  for (const m of lastSent.matchAll(prepRe)) {
    const chunk = m[1] ?? '';
    for (const { alias, charId } of aliases) {
      if (charId === speaker) continue;
      if (chunk.includes(alias)) {
        lastTarget = charId;
        break;
      }
    }
  }
  return lastTarget;
}

export function auditCharacterOocText(
  relPath: string,
  rawText: string,
  state: OocCanonState,
): {
  issues: OocIssue[];
  telemetry: CharacterSectionTelemetry[];
  dyadicTelemetry: DyadicTelemetry[];
  voiceSamples: VoiceSample[];
} {
  const issues: OocIssue[] = [];
  const lines = rawText.split(/\r?\n/);
  const sectionKey = sectionKeyFromRel(relPath);
  const sectionCoord = parseCoord(relPath, 1);
  const sceneProfile = state.sceneProfiles?.[sectionKey];
  const aliases = buildAliasTable(state);
  const archAliases = buildArchetypeAliasTable(state);
  const femaleAliases = aliases.filter((e) => state.characters[e.charId]?.gender === 'female');
  // 自称报姓名时，龙套原型（如冯守拙）也要认得
  const selfNameAliases = [...aliases, ...archAliases];

  // Detect ambient combat/crisis pressure automatically (capped at 1.2; extreme emotional ruptures use sceneProfiles)
  const battleCues = (
    rawText.match(/鲜血|铁杵|强弩|中箭|杀机|弯刀|长矛|重箭|血口|搏命|砸碎|灭口|斩首/g) ?? []
  ).length;
  const autoPressure = battleCues >= 8 ? 1.2 : battleCues >= 4 ? 0.6 : 0;

  // Per-character accumulator: charId -> axis -> channel -> scores[]
  const obs = new Map<
    string,
    Record<Axis, Record<Channel, Array<{ score: number; line: number; match: string }>>>
  >();
  // Dyadic A->B accumulator: "from->to" -> { tier, label, maxAllowed, scores[] }
  const dyadicObs = new Map<
    string,
    { from: string; to: string; tier: number; label: string; maxAllowed: number; scores: number[] }
  >();
  const voiceSamples: VoiceSample[] = [];

  const ensureChar = (charId: string) => {
    let rec = obs.get(charId);
    if (!rec) {
      rec = {
        restraint: { facial: [], speech: [], action: [] },
        register: { facial: [], speech: [], action: [] },
        warmth: { facial: [], speech: [], action: [] },
        composure: { facial: [], speech: [], action: [] },
      };
      obs.set(charId, rec);
    }
    return rec;
  };

  let prevSpeaker: string | null = null;
  let prevSubject: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    const lineNo = i + 1;
    if (!line || line.startsWith('#')) continue;
    if (/^\*\s*\*\s*\*$/.test(line) || /^---+$/.test(line)) {
      prevSpeaker = null;
      prevSubject = null;
      continue;
    }

    // Reset narration subject at each new paragraph unless sentence starts with pronoun
    if (!/^(?:他|她|老人|老者|这人|那人|对方|「)/.test(line)) {
      prevSubject = null;
    }

    // Split line into narration & spoken dialogue segments
    const quoteRe = /「([^」]*)」/g;
    let cursor = 0;
    let m: RegExpExecArray | null;
    const rawMatches: Array<{ start: number; end: number; content: string }> = [];
    while ((m = quoteRe.exec(line)) !== null) {
      rawMatches.push({ start: m.index, end: m.index + m[0].length, content: m[1] ?? '' });
    }

    const recordSignal = (charId: string, rule: SignalRule, matched: string) => {
      const ent = getEntitySpec(charId, state);
      if (!ent?.spec.personality) return;
      const eff = computeEffectiveBands(charId, ent.spec, sectionCoord, sceneProfile, autoPressure);
      if (!eff) return;

      // Aggregate SPC telemetry only for named characters (multiple extras share an archetype)
      if (!ent.isArchetype) {
        ensureChar(charId)[rule.axis][rule.channel].push({
          score: rule.score,
          line: lineNo,
          match: matched,
        });
      }

      // Hard single-event OOC check (deviation >= 2.0 outside effective band)
      if (rule.hard) {
        const [lo, hi] = eff.bands[rule.axis];
        if (rule.score < lo - 2.0) {
          issues.push({
            code: 'OOC_HARD',
            character: charId,
            axis: rule.axis,
            channel: rule.channel,
            line: lineNo,
            score: rule.score,
            band: [lo, hi],
            match: matched,
            detail: `「${charId}」${AXIS_ZH[rule.axis]}(${rule.channel})得分 ${rule.score}，远低于当前允许下限 ${lo}（${rule.label}，压力松弛=${eff.pressure}）`,
          });
        } else if (rule.score > hi + 2.0) {
          issues.push({
            code: 'OOC_HARD',
            character: charId,
            axis: rule.axis,
            channel: rule.channel,
            line: lineNo,
            score: rule.score,
            band: [lo, hi],
            match: matched,
            detail: `「${charId}」${AXIS_ZH[rule.axis]}(${rule.channel})得分 ${rule.score}，远高于当前允许上限 ${hi}（${rule.label}）`,
          });
        }
      }
    };

    const scanNarrationChunk = (chunk: string) => {
      const sentences = chunk.split(/[。！？]/).filter((s) => s.trim().length > 0);
      for (const sent of sentences) {
        // Skip recalled quotes/memories like 想起焦怀远那句...
        if (/想起[^，。]{0,10}那句|脑中回响/.test(sent)) continue;
        const clauses = sent.split(/[，、]/).filter((c) => c.trim().length > 0);
        let localSubj = prevSubject;
        for (const cl of clauses) {
          localSubj = findClauseSubject(cl, aliases, archAliases, localSubj);
          if (!localSubj) continue;
          const subjEnt = getEntitySpec(localSubj, state);
          const subjSpec = subjEnt?.spec;

          // OOC_ABILITY: non-martial (tier=1), active injuries, and forbidden signature weapons
          if (subjSpec) {
            const lineCoord: Coord = { ...sectionCoord, line: lineNo };
            if (subjSpec.martialTier === 1) {
              const nmHit = cl.match(NON_MARTIAL_ACTION_RE);
              if (nmHit) {
                issues.push({
                  code: 'OOC_ABILITY',
                  character: localSubj,
                  axis: 'composure',
                  channel: 'action',
                  line: lineNo,
                  score: 0,
                  band: [0, 1],
                  match: `${localSubj}「${nmHit[0]}」`,
                  detail: `武阶越界：「${localSubj}」无武功(martialTier=1)，不可出现轻功或内力招式「${nmHit[0]}」`,
                });
              }
            }
            if (subjSpec.forbiddenWeapons) {
              const fwHit = cl.match(new RegExp(subjSpec.forbiddenWeapons));
              if (fwHit) {
                issues.push({
                  code: 'OOC_ABILITY',
                  character: localSubj,
                  axis: 'restraint',
                  channel: 'action',
                  line: lineNo,
                  score: 0,
                  band: [0, 1],
                  match: `${localSubj}「${fwHit[0]}」`,
                  detail: `兵器/招式串台：「${localSubj}」不应使用「${fwHit[0]}」`,
                });
              }
            }
            for (const inj of subjSpec.injuries ?? []) {
              if (
                compareCoord(lineCoord, parseCoord(inj.from, 1)) >= 0 &&
                compareCoord(lineCoord, parseCoord(inj.to, 999999)) <= 0
              ) {
                const injHit = cl.match(new RegExp(inj.forbiddenRegex));
                if (injHit) {
                  issues.push({
                    code: 'OOC_ABILITY',
                    character: localSubj,
                    axis: 'composure',
                    channel: 'action',
                    line: lineNo,
                    score: 0,
                    band: [0, 1],
                    match: `${localSubj}「${injHit[0]}」`,
                    detail: `伤势失忆(${inj.limb})：${inj.reason}`,
                  });
                }
              }
            }
          }

          for (const rule of SIGNALS) {
            if (rule.channel === 'speech') continue;
            const hit = cl.match(rule.regex);
            if (hit) recordSignal(localSubj, rule, hit[0]);
          }
          // Speech-tag signals living inside narration right before a colon (e.g. 沉声道 / 咆哮道 / 温声道)
          if (/(?:道|笑|喝|吼|骂|问|叹|叫|嚎)[：:]?$/.test(cl.trim())) {
            for (const rule of SIGNALS) {
              if (rule.channel !== 'speech') continue;
              const hit = cl.match(rule.regex);
              if (hit) recordSignal(localSubj, rule, hit[0]);
            }
          }
        }
        prevSubject = localSubj;
      }
    };

    for (let idx = 0; idx < rawMatches.length; idx++) {
      const q = rawMatches[idx]!;
      const before = line.slice(cursor, q.start);
      const fullBefore = line.slice(0, q.start);
      const after = line.slice(q.end, rawMatches[idx + 1]?.start ?? line.length);

      if (before) scanNarrationChunk(before);

      const endsWithColon = /[：:]\s*$/.test(before);
      const startsPara = q.start === 0 && (q.content.length >= 6 || /[，。！？]/.test(q.content));
      // 「……」他说，「……」一句拆两截：引号前是逗号的仍是台词，不得因标点漏判成叙述（说话人解析不出时沿用本行上一句）
      const continuesSpeech = q.start !== 0 && /[，,]\s*$/.test(before);
      const isQuotedTerm =
        !endsWithColon &&
        !startsPara &&
        (q.content.length <= 7 || /^(?:的一声|一声|二字|三字|四字)/.test(after));

      if (!isQuotedTerm && (endsWithColon || startsPara || continuesSpeech)) {
        const speakerFallback =
          /^(?:他|她|老人|老者|这人|那人)/.test(fullBefore.trim()) && prevSubject
            ? prevSubject
            : prevSpeaker;
        let speaker: string | null =
          q.start === 0
            ? resolveSpeakerFromClause(after.split(/[。]/)[0] ?? after, aliases, archAliases, prevSpeaker, femaleAliases)
            : resolveSpeakerFromClause(fullBefore, aliases, archAliases, speakerFallback, femaleAliases);
        const selfNamed = selfNamedSpeaker(q.content, selfNameAliases);
        if (selfNamed) speaker = selfNamed;
        else if (speaker && speakerAddressedAtStart(q.content, speaker, aliases)) speaker = null;
        prevSpeaker = speaker;
        prevSubject = speaker;
        if (speaker) {
          // Evaluate dialogue content (skip inner quoted hearsay 『…』 inside speech!)
          const ownSpeech = q.content.replace(/『[^』]*』/g, '');
          const lineCoord: Coord = { ...sectionCoord, line: lineNo };
          const spEnt = getEntitySpec(speaker, state);
          const spSpec = spEnt?.spec;
          const spEff = spSpec?.personality
            ? computeEffectiveBands(speaker, spSpec, lineCoord, sceneProfile, autoPressure)
            : null;

          // Collect voice fingerprint sample for named characters
          if (!spEnt?.isArchetype) {
            const foundRefs = SELF_REF_LIST.filter((sr) => ownSpeech.includes(sr));
            voiceSamples.push({
              character: speaker,
              chars: ownSpeech.replace(/\s+/g, '').length,
              exclam: (ownSpeech.match(/！/g) ?? []).length,
              question: (ownSpeech.match(/？/g) ?? []).length,
              selfRefs: foundRefs,
            });
          }

          // OOC_TITLE (1): forbidden self-pronoun check (skipped under disguise)
          if (spSpec?.forbiddenSelfPronouns && !spEff?.disguised) {
            for (const fp of spSpec.forbiddenSelfPronouns) {
              const fpRe =
                fp === '老子'
                  ? /老子(?!说)/
                  : fp === '小的'
                    ? /(?<!老|大)小的/
                    : fp === '老夫'
                      ? /老夫(?!子|人|妻|妇)/
                      : fp === '在下'
                        ? /(?<!坐|站|留|蹲|伏|停|压|藏|垫|埋|躺)在下(?!面|方|头|边|层|游|午)/
                        : fp === '学生'
                          ? /(?<!太|大|小|老|同)学生/
                          : new RegExp(fp);
              const fpHit = ownSpeech.match(fpRe);
              if (fpHit) {
                issues.push({
                  code: 'OOC_TITLE',
                  character: speaker,
                  axis: 'register',
                  channel: 'speech',
                  line: lineNo,
                  score: 0,
                  band: [0, 1],
                  match: `${speaker}自称「${fpHit[0]}」`,
                  detail: `自称越界：「${speaker}」(${spSpec.originTier})绝不应自称「${fpHit[0]}」`,
                });
              }
            }
          }

          for (const rule of SIGNALS) {
            if (rule.channel !== 'speech') continue;
            const gRe = new RegExp(rule.regex.source, 'g');
            for (const hit of ownSpeech.matchAll(gRe)) {
              recordSignal(speaker, rule, hit[0]);
            }
          }

          // Dyadic A -> B relationship-aware OOC & vocative-regression check (named cast only)
          const addressee = spEnt?.isArchetype
            ? null
            : resolveAddressee(fullBefore, ownSpeech, speaker, aliases);
          if (addressee && spSpec?.personality && spEff && !spEff.disguised) {
            const rel = getRelation(speaker, addressee, lineCoord, state);

            // OOC_TITLE (2): forbidden vocative regression check
            for (const fv of rel.forbiddenVocatives) {
              if (ownSpeech.includes(fv)) {
                issues.push({
                  code: 'OOC_TITLE',
                  character: speaker,
                  axis: 'register',
                  channel: 'speech',
                  line: lineNo,
                  score: 0,
                  band: [0, 1],
                  match: `${speaker}→${addressee}称「${fv}」`,
                  detail: `称谓退行/越界：「${speaker}」与「${addressee}」已至[${REL_TIER_ZH[rel.tier]}/${rel.label}]，不应再称「${fv}」`,
                });
              }
            }

            const pol = spSpec.personality.relationPolicy;
            const strangerMax = pol?.strangerWarmthMax ?? Math.min(spEff.bands.warmth[1], 7.0);
            const hostileMax = pol?.hostileWarmthMax ?? 3.8;
            let maxAllowed = spEff.bands.warmth[1];
            if (rel.tier === 0) maxAllowed = Math.min(spEff.bands.warmth[1], strangerMax);
            else if (rel.tier === 1) maxAllowed = Math.min(spEff.bands.warmth[1], hostileMax);
            else if (rel.tier === 2)
              maxAllowed = Math.min(spEff.bands.warmth[1], Math.max(strangerMax + 1.5, 7.8));

            const lastTag = (fullBefore.split(/[。！？]/).pop() ?? fullBefore).slice(-48);
            const careHit = ownSpeech.match(DYADIC_CARE_RE);
            const warmTagHit = lastTag.match(DYADIC_WARM_TAG_RE);
            const coldHit = lastTag.match(DYADIC_COLD_RE) ?? ownSpeech.match(DYADIC_COLD_RE);

            let dyadicScore: number | null = null;
            let dyadicMatch = '';
            if (careHit) {
              dyadicScore = 8.8;
              dyadicMatch = careHit[0];
            } else if (warmTagHit) {
              dyadicScore = 8.5;
              dyadicMatch = warmTagHit[0];
            } else if (coldHit) {
              dyadicScore = 2.5;
              dyadicMatch = coldHit[0];
            }

            if (dyadicScore !== null) {
              const pairKey = `${speaker}→${addressee}`;
              let dRec = dyadicObs.get(pairKey);
              if (!dRec) {
                dRec = {
                  from: speaker,
                  to: addressee,
                  tier: rel.tier,
                  label: rel.label,
                  maxAllowed,
                  scores: [],
                };
                dyadicObs.set(pairKey, dRec);
              }
              dRec.scores.push(dyadicScore);

              if ((rel.tier === 0 || rel.tier === 1) && dyadicScore > maxAllowed + 1.0) {
                issues.push({
                  code: 'OOC_RELATION',
                  character: speaker,
                  axis: 'warmth',
                  channel: 'speech',
                  line: lineNo,
                  score: dyadicScore,
                  band: [spEff.bands.warmth[0], maxAllowed],
                  match: `${speaker}→${addressee}「${dyadicMatch}」`,
                  detail: `关系越界：「${speaker}」对「${addressee}」当前关系为[${REL_TIER_ZH[rel.tier]}/${rel.label}]，允许温情上限 ${maxAllowed}，实测 ${dyadicScore}`,
                });
              }
            }
          }
        }
      }
      cursor = q.end;
    }
    if (cursor < line.length) scanNarrationChunk(line.slice(cursor));
  }

  // Aggregate 3-channel weighted means & emit OOC_BAND + telemetry
  const telemetry: CharacterSectionTelemetry[] = [];
  for (const [charId, axisMap] of obs.entries()) {
    const spec = state.characters[charId];
    if (!spec?.personality) continue;
    const eff = computeEffectiveBands(charId, spec, sectionCoord, sceneProfile, autoPressure);
    if (!eff) continue;

    const axesOut: Partial<Record<Axis, AxisTelemetry>> = {};
    for (const axis of AXES) {
      const chMap = axisMap[axis];
      const totalSamples = chMap.facial.length + chMap.speech.length + chMap.action.length;
      if (totalSamples === 0) continue;

      let weightedSum = 0;
      let weightTotal = 0;
      const chAvgs: Partial<Record<Channel, number>> = {};
      for (const ch of ['facial', 'speech', 'action'] as Channel[]) {
        const arr = chMap[ch];
        if (arr.length === 0) continue;
        const avg = arr.reduce((s, x) => s + x.score, 0) / arr.length;
        chAvgs[ch] = Math.round(avg * 10) / 10;
        weightedSum += avg * CHANNEL_WEIGHTS[ch];
        weightTotal += CHANNEL_WEIGHTS[ch];
      }
      const mean = Math.round((weightedSum / weightTotal) * 10) / 10;
      const [lo, hi] = eff.bands[axis];
      let status: 'OK' | 'EDGE' | 'OVER' = 'OK';
      if (totalSamples >= 3 && (mean < lo - 0.5 || mean > hi + 0.5)) {
        status = 'OVER';
        const sampleLine =
          chMap.speech[0]?.line ?? chMap.action[0]?.line ?? chMap.facial[0]?.line ?? 1;
        issues.push({
          code: 'OOC_BAND',
          character: charId,
          axis,
          channel: 'aggregate',
          line: sampleLine,
          score: mean,
          band: [lo, hi],
          match: `${totalSamples}条信号均值=${mean}`,
          detail: `「${charId}」本节${AXIS_ZH[axis]}三通道加权均值 ${mean} 超出允许带 [${lo}, ${hi}]（压力松弛=${eff.pressure}）`,
        });
      } else if (mean < lo + 0.4 || mean > hi - 0.4) {
        status = 'EDGE';
      }

      axesOut[axis] = {
        score: mean,
        samples: totalSamples,
        band: [lo, hi],
        status,
        channels: chAvgs,
      };
    }

    if (Object.keys(axesOut).length > 0) {
      telemetry.push({
        section: sectionKey,
        character: charId,
        pressure: eff.pressure,
        disguised: eff.disguised,
        axes: axesOut,
      });
    }
  }

  const dyadicTelemetry: DyadicTelemetry[] = [...dyadicObs.values()].map((d) => ({
    section: sectionKey,
    from: d.from,
    to: d.to,
    tier: d.tier,
    relationLabel: d.label,
    warmthScore: Math.round((d.scores.reduce((a, b) => a + b, 0) / d.scores.length) * 10) / 10,
    samples: d.scores.length,
    maxAllowedWarmth: d.maxAllowed,
  }));

  return { issues, telemetry, dyadicTelemetry, voiceSamples };
}

export function summarizeVoiceProfiles(samples: VoiceSample[]): VoiceProfileSummary[] {
  const byChar = new Map<
    string,
    { quotes: number; chars: number; exclam: number; question: number; refs: Map<string, number> }
  >();
  for (const s of samples) {
    let rec = byChar.get(s.character);
    if (!rec) {
      rec = { quotes: 0, chars: 0, exclam: 0, question: 0, refs: new Map() };
      byChar.set(s.character, rec);
    }
    rec.quotes++;
    rec.chars += s.chars;
    rec.exclam += s.exclam;
    rec.question += s.question;
    for (const r of s.selfRefs) rec.refs.set(r, (rec.refs.get(r) ?? 0) + 1);
  }
  return [...byChar.entries()]
    .filter(([, r]) => r.quotes >= 3)
    .map(([character, r]) => {
      let topRef = '—';
      let topCount = 0;
      for (const [k, v] of r.refs.entries()) {
        if (k !== '我' && v > topCount) {
          topRef = k;
          topCount = v;
        }
      }
      if (topRef === '—' && (r.refs.get('我') ?? 0) > 0) topRef = '我';
      return {
        character,
        quotes: r.quotes,
        avgChars: Math.round((r.chars / r.quotes) * 10) / 10,
        exclamRate: Math.round((r.exclam / r.quotes) * 100) / 100,
        questionRate: Math.round((r.question / r.quotes) * 100) / 100,
        topSelfRef: topRef,
      };
    })
    .sort((a, b) => b.quotes - a.quotes);
}

function collectDraftSections(draftsDir: string): string[] {
  const out: string[] = [];
  if (!existsSync(draftsDir)) return out;
  for (const vol of readdirSync(draftsDir).sort()) {
    const vd = join(draftsDir, vol);
    if (!statSync(vd).isDirectory()) continue;
    for (const f of readdirSync(vd).sort()) {
      if (/^ch\d+-s\d+\.md$/.test(f)) out.push(join(vd, f));
    }
  }
  return out;
}

function runSelfTests(state: OocCanonState): boolean {
  const cases: Array<{
    name: string;
    relPath: string;
    text: string;
    expectHit: boolean;
    expectChar?: string;
    expectAxis?: Axis;
  }> = [
    {
      name: '1. [负例] 沉稳周衡在日常茶摊突然咆哮拍碎桌子 -> 必拦',
      relPath: 'drafts/vol1/ch03-s05.md',
      text: '周衡在早茶摊上气得一掌拍碎木桌，冲掌柜嘶哑狂吼：「妈的，快给老子上茶！」',
      expectHit: true,
      expectChar: '周衡',
      expectAxis: 'restraint',
    },
    {
      name: '2. [正控] 生死至痛场景(Ch04-s05, pressure=3.5)周衡撕心裂肺发疯冲桥 -> 必放行',
      relPath: 'drafts/vol1/ch05-s05.md',
      text: '周衡眼见桥顶老人身中七箭断气，发出一声撕心裂肺的嘶喊，发了疯一般冲上青石桥。',
      expectHit: false,
    },
    {
      name: '3. [负例] 温婉许明昭在丝行拍案大骂剁碎对手 -> 必拦',
      relPath: 'drafts/vol1/ch03-s03.md',
      text: '许明昭拍案大骂，满脸狞笑吼道：「给我剁碎了这帮杂种！」',
      expectHit: true,
      expectChar: '许明昭',
      expectAxis: 'restraint',
    },
    {
      name: '4. [负例] 45岁糙汉祝烈称陌生对手「老先生」「在下岂敢」 -> 必拦',
      relPath: 'drafts/vol1/ch06-s01.md',
      text: '祝烈拱手道：「老先生好大的架子，在下岂敢冒犯阁下！」',
      expectHit: true,
      expectChar: '祝烈',
      expectAxis: 'register',
    },
    {
      name: '5. [负例] 孤傲宗门长老游通在山坡魂飞魄散连滚带爬 -> 必拦',
      relPath: 'drafts/vol1/ch06-s01.md',
      text: '游通吓得魂飞魄散，连滚带爬跌进松林，颤声求饶。',
      expectHit: true,
      expectChar: '游通',
      expectAxis: 'composure',
    },
    {
      name: '6. [负例] 凶戾番僧丹增上师温声柔声安顿他人 -> 必拦',
      relPath: 'drafts/vol1/ch04-s01.md',
      text: '丹增上师柔声道：「诸位辛苦了，快进屋喝口热茶。」',
      expectHit: true,
      expectChar: '丹增上师',
      expectAxis: 'warmth',
    },
    {
      name: '7. [正控] 沈荇在Ch05-s05伪装富户小姐(disguise生效)温声称小女子 -> 必放行',
      relPath: 'drafts/vol1/ch06-s05.md',
      text: '沈荇微垂眼帘，清脆软糯道：「两位差爷行个方便，小女子家父急得卧病在床。」',
      expectHit: false,
    },
    {
      name: '8. [负例] 沈荇在非伪装日常(Ch04-s01)突然酸腐称小女子家父万望恕罪 -> 必拦',
      relPath: 'drafts/vol1/ch05-s01.md',
      text: '沈荇微垂眼帘，对周衡柔声道：「小女子唐突，家父有礼，万望恕罪！」',
      expectHit: true,
      expectChar: '沈荇',
      expectAxis: 'register',
    },
    {
      name: '9. [永久迁移] 严修明卷三黑化后(vol3/ch22-s01)温情剥落却仍写柔声温言 -> 必拦',
      relPath: 'drafts/vol3/ch22-s01.md',
      text: '严修明柔声道：「莫怕，为师温声安顿你回去歇息。」',
      expectHit: true,
      expectChar: '严修明',
      expectAxis: 'warmth',
    },
    {
      name: '10. [永久迁移] 严修明卷三黑化后(vol3/ch22-s01)必须保持高克制，写咆哮发疯 -> 必拦',
      relPath: 'drafts/vol3/ch22-s01.md',
      text: '严修明歇斯底里咆哮道：「都给老子滚出去！」',
      expectHit: true,
      expectChar: '严修明',
      expectAxis: 'restraint',
    },
    {
      name: '11. [关系负例] 冷漠游通对陌生人周衡说关心话(别冻坏身子) -> 必拦 OOC_RELATION',
      relPath: 'drafts/vol1/ch06-s01.md',
      text: '游通望向周衡道：「周少侠别冻坏了身子，快趁热喝碗热粥暖暖身子罢。」',
      expectHit: true,
      expectChar: '游通',
      expectAxis: 'warmth',
    },
    {
      name: '12. [关系负例] 郑思肖对敌对崔伯谦温言安慰 -> 必拦 OOC_RELATION',
      relPath: 'drafts/vol1/ch07-s01.md',
      text: '郑思肖望向崔伯谦，温言道：「崔舵主莫急，身子要紧。」',
      expectHit: true,
      expectChar: '郑思肖',
      expectAxis: 'warmth',
    },
    {
      name: '13. [关系负例] 第一回初见陌生阶段(ch02-s02)沈荇对周衡放软嗓音宽慰 -> 必拦 OOC_RELATION',
      relPath: 'drafts/vol1/ch02-s02.md',
      text: '沈荇偏头望向周衡，放软嗓音轻声宽慰道：「周公子别太慌神，伤还疼不疼？」',
      expectHit: true,
      expectChar: '沈荇',
      expectAxis: 'warmth',
    },
    {
      name: '14. [关系正控] 第六回关系升至深交(ch07-s05)沈荇对周衡放软嗓音宽慰 + 郑思肖敬同道周衡 -> 必放行',
      relPath: 'drafts/vol1/ch07-s05.md',
      text: '沈荇偏头望向周衡，轻轻放软嗓音宽慰道：「别太慌神，咱们明儿定能查清。」\n\n陆大娘朝周衡心疼道：「小兄弟快趁热喝两口，别冻坏了身子！」',
      expectHit: false,
    },
    {
      name: '15. [称谓自称负例] 互通姓名后(ch06-s02)周衡又叫沈荇「这位姑娘」＋自称「贫道」 -> 必拦 OOC_TITLE',
      relPath: 'drafts/vol1/ch06-s02.md',
      text: '周衡望向沈荇道：「这位姑娘，贫道有礼了。」',
      expectHit: true,
      expectChar: '周衡',
      expectAxis: 'register',
    },
    {
      name: '16. [武阶越界负例] 无武功(tier=1)郑思肖「足尖一点凌空掠出、催动内劲」 -> 必拦 OOC_ABILITY',
      relPath: 'drafts/vol1/ch07-s03.md',
      text: '郑思肖足尖一点，凌空掠出两丈，催动内劲一掌震退追兵。',
      expectHit: true,
      expectChar: '郑思肖',
    },
    {
      name: '17. [伤势失忆负例] 左臂箭伤未愈期间(ch05-s02)周衡「左手捂住左臂」「左臂毫无滞涩」 -> 必拦 OOC_ABILITY',
      relPath: 'drafts/vol1/ch05-s02.md',
      text: '周衡左手捂住左臂，随即左臂毫无滞涩地架开长矛。',
      expectHit: true,
      expectChar: '周衡',
    },
    {
      name: '18. [兵器串台负例] 周衡「暗放毒针」「抡起铁禅杖」 -> 必拦 OOC_ABILITY',
      relPath: 'drafts/vol1/ch06-s04.md',
      text: '周衡袖手暗放毒针，又顺手抡起铁禅杖砸翻巡兵。',
      expectHit: true,
      expectChar: '周衡',
    },
    {
      name: '19. [沈荇防泼辣负例] 沈荇冷哼娇叱骂蠢材 -> 必拦 OOC_HARD',
      relPath: 'drafts/vol1/ch06-s02.md',
      text: '沈荇轻哼一声，娇叱道：「蠢材，少在这儿挡道发疯！」',
      expectHit: true,
      expectChar: '沈荇',
      expectAxis: 'warmth',
    },
    {
      name: '20. [龙套自称越界] 瘦高船夫自称「在下」「贫道」 -> 必拦 OOC_TITLE',
      relPath: 'drafts/vol1/ch02-s01.md',
      text: '瘦高船夫拱手笑道：「在下不过是个摇橹的，贫道久仰久仰！」',
      expectHit: true,
      expectChar: '龙套·农渔船户',
      expectAxis: 'register',
    },
    {
      name: '21. [龙套礼度越界] 醉兵在茶寮温声柔声称「在下岂敢」 -> 必拦 OOC_HARD/TITLE',
      relPath: 'drafts/vol1/ch02-s02.md',
      text: '高瘦官兵温声柔声笑道：「在下岂敢冒犯公子，万望恕罪！」',
      expectHit: true,
      expectChar: '龙套·基层军卒衙役',
      expectAxis: 'register',
    },
    {
      name: '22. [龙套武阶越界] 无武功老掌柜「足尖一点凌空掠出、催动内劲」 -> 必拦 OOC_ABILITY',
      relPath: 'drafts/vol1/ch02-s02.md',
      text: '老掌柜足尖一点，凌空掠出柜台，催动内劲一掌震退醉兵。',
      expectHit: true,
      expectChar: '龙套·市井掌柜伙计',
    },
    {
      name: '23. [龙套正控] 船夫骂鞑子、醉兵喝骂、老掌柜颤声劝客 -> 合规放行',
      relPath: 'drafts/vol1/ch02-s02.md',
      text: '瘦高船夫恨恨骂道：「这些天杀的鞑子兵，断了咱们弟兄嚼谷！」\n\n高瘦官兵踹翻条凳大骂：「穷酸小子滚开！」\n\n老掌柜吓得手直哆嗦，颤声催道：「各位客官行行好，快些出去罢！」',
      expectHit: false,
    },
    {
      name: '24. [拆句漏检] 贺重一句拆两截、逗号接引号，后半截自称「洒家」 -> 必拦 OOC_TITLE',
      relPath: 'drafts/vol2/ch11-s02.md',
      text: '「好小子，十招，一招不多。」贺重把铁木剑往砖上一拄，嗓音低了半截，「洒家今日算是服了。」',
      expectHit: true,
      expectChar: '贺重',
    },
    {
      name: '25. [处所宾语] 「目光在周衡脸上一扫」里的周衡不是说话人 -> 不得挂到周衡头上',
      relPath: 'drafts/vol2/ch12-s04.md',
      text: '那大汉止住脚步，目光在周衡脸上一扫，咧嘴大笑：「好小子，倒会藏拙！今儿一个也别想走！」',
      expectHit: false,
    },
    {
      name: '26. [现起新人物] 话前句现冒出一条不带名的汉子开口 -> 不沿用周衡',
      relPath: 'drafts/vol2/ch12-s03.md',
      text: '周衡刚迈过窑门槛，灶旁阴影里忽然跳起一条精瘦汉子，拍着大腿大笑：「哈哈，老子今日快活似神仙！」',
      expectHit: false,
    },
    {
      name: '27. [自称报姓名] 「老朽冯守拙…」说话人就是冯守拙（龙套原型也要认得） -> 必拦',
      relPath: 'drafts/vol2/ch12-s05.md',
      text: '老者把灯笼往自己脸前一照，嘴角撇着：「老朽冯守拙，老子在这官仓西墙外刨了两年薄棺材。」',
      expectHit: true,
      expectChar: '冯守拙',
    },
    {
      name: '28. [她回指女角] 段中「她丢过来一只小竹筒」说话人是沈荇 -> 自称「在下」必拦',
      relPath: 'drafts/vol2/ch12-s05.md',
      text: '沈荇站在渡口土坡上。周衡摊开右掌，虎口渗血。她丢过来一只小竹筒：「在下给你配了活血药膏。」',
      expectHit: true,
      expectChar: '沈荇',
    },
    {
      name: '29. [开头称呼到的人] 「他…朝她深深一躬：沈姑娘端的好算计」不是沈荇自己说的 -> 合规放行',
      relPath: 'drafts/vol2/ch12-s05.md',
      text: '沈荇抿嘴一笑：「就这么办。」\n\n他缓缓起身，朝她深深一躬：「沈姑娘端的好算计，这回老子认了！」',
      expectHit: false,
    },
  ];

  let passed = 0;
  for (const tc of cases) {
    const { issues } = auditCharacterOocText(tc.relPath, tc.text, state);
    const ok = tc.expectHit
      ? issues.some(
          (x) =>
            (!tc.expectChar || x.character === tc.expectChar) &&
            (!tc.expectAxis || x.axis === tc.expectAxis),
        )
      : issues.length === 0;
    if (ok) {
      passed++;
      console.log(
        `  [PASS] ${tc.name} -> ${issues.length > 0 ? issues.map((x) => `${x.code}(${x.character}.${x.axis}=${x.score})`).join(', ') : '合规放行'}`,
      );
    } else {
      console.log(
        `  [FAIL] ${tc.name} -> 期望hit=${tc.expectHit}，实得 ${issues.map((x) => `${x.code}(${x.character}.${x.axis}=${x.score})`).join(', ') || '无'}`,
      );
    }
  }
  console.log(`\nOOC SELF-TEST SUMMARY: ${passed}/${cases.length} 性格量化与动态阈值测试通过`);
  return passed === cases.length;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const state = JSON.parse(
    readFileSync(join(root, 'wiki', 'state', 'canon-state.json'), 'utf8'),
  ) as OocCanonState;
  const args = process.argv.slice(2);

  if (args.includes('--self-test')) {
    process.exit(runSelfTests(state) ? 0 : 1);
  }

  const showTelemetry = args.includes('--telemetry');
  const fileArgs = args.filter((a) => !a.startsWith('--'));
  const targets =
    fileArgs.length > 0
      ? fileArgs.map((f) => resolve(root, f))
      : collectDraftSections(join(root, 'drafts'));

  let totalOver = 0;
  const allTelemetry: CharacterSectionTelemetry[] = [];
  const allDyadic: DyadicTelemetry[] = [];
  const allVoiceSamples: VoiceSample[] = [];

  for (const full of targets) {
    const rel = relative(root, full);
    const text = readFileSync(full, 'utf8');
    const { issues, telemetry, dyadicTelemetry, voiceSamples } = auditCharacterOocText(rel, text, state);
    totalOver += issues.length;
    allTelemetry.push(...telemetry);
    allDyadic.push(...dyadicTelemetry);
    allVoiceSamples.push(...voiceSamples);
    if (issues.length > 0 || !showTelemetry) {
      console.log(`[${rel}] oocOver=${issues.length}`);
      for (const iss of issues) {
        console.log(`  [${iss.code}] L${iss.line} ${iss.character}.${iss.axis}=${iss.score} [${iss.band[0]}..${iss.band[1]}] 「${iss.match}」 — ${iss.detail}`);
      }
    }
  }

  if (showTelemetry) {
    const voiceProfiles = summarizeVoiceProfiles(allVoiceSamples);
    mkdirSync(join(root, 'reports'), { recursive: true });
    writeFileSync(
      join(root, 'reports', 'character-telemetry.json'),
      `${JSON.stringify({ updatedAt: new Date().toISOString(), records: allTelemetry, dyadic: allDyadic, voiceProfiles }, null, 2)}\n`,
      'utf8',
    );
    console.log('\n=== 主要角色跨回四维行为波动曲线 ===');
    const focusChars = ['周衡', '沈荇', '祝烈', '陈不归', '游通', '许明昭', '郑思肖', '崔伯谦', '丹增上师', '石祖进'];
    for (const chName of focusChars) {
      const rows = allTelemetry.filter((t) => t.character === chName);
      if (rows.length === 0) continue;
      console.log(`\n【${chName}】(${rows.length} 节命中行为样本)`);
      for (const r of rows) {
        const parts = AXES.map((ax) => {
          const a = r.axes[ax];
          if (!a) return null;
          return `${AXIS_ZH[ax]}=${a.score.toFixed(1)}[${a.band[0]}-${a.band[1]}](n=${a.samples}${a.status !== 'OK' ? ',' + a.status : ''})`;
        }).filter(Boolean);
        const tag = `${r.pressure > 0 ? ` P=${r.pressure}` : ''}${r.disguised ? ' 伪装' : ''}`;
        console.log(`  ${r.section}${tag}: ${parts.join(' | ')}`);
      }
    }
    if (allDyadic.length > 0) {
      console.log('\n=== 人物双向关系(A→B)言语温情演进轨迹 ===');
      for (const d of allDyadic) {
        console.log(
          `  ${d.section} | ${d.from}→${d.to} [${REL_TIER_ZH[d.tier]}:${d.relationLabel}] 温情=${d.warmthScore.toFixed(1)} (上限<=${d.maxAllowedWarmth}, n=${d.samples})`,
        );
      }
    }
    if (voiceProfiles.length > 0) {
      console.log('\n=== 角色语言指纹同质化监测表(VOICE_PROFILE) ===');
      for (const vp of voiceProfiles) {
        console.log(
          `  ${vp.character.padEnd(5, '　')} | 句数=${String(vp.quotes).padStart(2)} | 均长=${vp.avgChars.toFixed(1)}字 | 感叹率=${vp.exclamRate.toFixed(2)} | 疑问率=${vp.questionRate.toFixed(2)} | 常用自称=${vp.topSelfRef}`,
        );
      }
    }
  }

  console.log(`\nOOC SUMMARY: FILES=${targets.length} | OOC_OVER=${totalOver}`);
  process.exit(totalOver > 0 ? 1 : 0);
}
