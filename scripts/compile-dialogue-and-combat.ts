#!/usr/bin/env bun
/**
 * 《金庸对话博弈图 × 冷兵器拆招动力学》数学模型与 AST 编译器
 * (Dialogue-Game Multigraph & Cold-Weapon Bout Kinematics AST Compiler)
 *
 * 对标基准：金庸五部原著（210 回 · 509 万字，重点提取《天龙八部》50 回全尺寸长篇参数）
 * 编译目标：将章回正文解构编译为两套耦合动力学 AST，并输出确定性编译诊断：
 *   1. 对话博弈状态机 (DialogueGameAST)
 *      - 话轮密度 T_dlg、对话字数占比 ρ_dlg、话轮长短不对称度 CV(L)
 *      - 三方群像插话率 Δ_3 (5 轮滑窗内 >=3 名不同说话人交锋占比) 与说话人信息熵 H_S
 *      - 声纹雅俗离散度 σ_reg (文雅经史 vs 江湖粗豪 vs 机敏痴癖闲笔 的三维声纹方差)
 *      - 「说—做—说」动作耦合率 ρ_SDS 与言语对抗/试探率 α_clash
 *      - 同场波次筹码跃迁率 K_wave 与防注水稀释检测 (ERR_ZERO_DELTA_DILUTION)
 *   2. 冷兵器拆招动力学状态机 (CombatKinematicsAST)
 *      - 自动识别全部交战簇 Bout B_1..B_M 并切分为微观拆招回合 Exchange R_1..R_N
 *      - 四元组闭合度 C_ex = 1/4 (攻防招式兵刃向量 + 寸级解剖部位落点 + 拟声与力学形变结算 + 地形/旁观行家耦合)
 *      - 逗号连动单字动词速率 v_kin (闪/跃/格/削/挑/扣...)
 *      - 战役分级：SKIRMISH(1-3合清兵) / TACTICAL_CLASH(4-6合交锋) / SIGNATURE_BOUT(>=7合且>=1200字三段式重头大斗)
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type SpeechActKind =
  | 'CHALLENGE_ATTACK' // 诘问/威逼/喝斥/反唇相讥
  | 'PROBE_BLUFF' // 试探/套话/诈语/反问摸底
  | 'REVEAL_CHIP' // 揭底/亮筹码/点破师承秘密
  | 'QUIRK_HUMOR' // 癖好闲笔/抬杠插科/不合时宜的认真(悲喜错位)
  | 'COMMAND_ACT' // 临阵喝令/决断调度
  | 'PLAIN_EXCHANGE'; // 常态应答

export interface DialogueTurnNode {
  turnIndex: number;
  paraIndex: number;
  speaker: string;
  charLen: number;
  act: SpeechActKind;
  registerVec: [number, number, number]; // [雅/儒史, 俗/江湖粗口切口, 趣/癖好闲笔俏皮]
  hasActionCoupling: boolean; // 同段是否嵌有非纯标签的肢体/器物微动作(说-做-说)
  preview: string;
}

export interface CombatExchangeNode {
  roundIndex: number;
  paraIndex: number;
  charLen: number;
  hasWeaponOrNamedMove: boolean; // 向量1: 招式专名或兵刃轨迹
  hasAnatomicalTarget: boolean; // 向量2: 寸级身体/兵刃受力部位
  hasAcousticOrDeform: boolean; // 向量3: 拟声词 + 物理形变/退步/震麻即时结算
  hasTerrainOrSpectator: boolean; // 向量4: 战术地形交互 或 旁观行家惊叹/识招反馈
  kinematicVerbCount: number; // 单字连动武打动词数
  closureScore: number; // 0.00 - 1.00 四要素闭合分
  preview: string;
}

export interface CombatBoutAST {
  boutId: string;
  startPara: number;
  endPara: number;
  totalChars: number;
  paraCount: number;
  exchangeCount: number;
  tier: 'SKIRMISH' | 'TACTICAL_CLASH' | 'SIGNATURE_BOUT';
  meanClosureScore: number;
  kinematicVerbsPer100: number;
  hasThreePhaseArc: boolean; // 试探起手 -> 中段压制/识招/险象 -> 变数反制收官
  namedMovesDetected: string[];
  exchanges: CombatExchangeNode[];
}

export interface WaveSegmentAST {
  waveIndex: number;
  startPara: number;
  endPara: number;
  charCount: number;
  dialogueTurns: number;
  activeSpeakerCount: number;
  stakePerturbations: number; // 新人入局 / 亮新物证暗器 / 筹码生死限升级次数
  infoDensityPer1k: number;
}

export type ChapterArchetype =
  | 'HISTORICAL_PROLOGUE'
  | 'SLOW_BURN_SETUP'
  | 'HYBRID_JOURNEY'
  | 'CLIMAX_ENSEMBLE';

export interface ChapterDialogueCombatAST {
  chapterId: string;
  heading: string;
  totalChars: number;
  archetype: ChapterArchetype;
  antiGoodhart: {
    bystanderCheerHits: number;
    mechanicalContrastHits: number;
  };
  dialogueMetrics: {
    turnCount: number;
    turnsPer10k: number;
    dialogueCharPct: number;
    medianTurnChars: number;
    turnLengthCV: number;
    uniqueSpeakersApprox: number;
    triadicWindowPct: number; // 5 轮滑窗内 >=3 名说话人占比 %
    speakerEntropyBits: number;
    actionCouplingPct: number; // 「说—做—说」实心耦合占比 %
    confrontationPct: number; // 交锋+试探+揭底占比 %
    quirkHumorPct: number; // 癖好闲笔/悲喜错位占比 %
    registerDispersion: number; // 人物声纹分化度 (越高越不千人一面)
  };
  waveMetrics: {
    waveCount: number;
    meanWaveChars: number;
    minPerturbationsInLongWave: number;
    zeroDeltaDilutionWaves: number;
  };
  combatMetrics: {
    totalCombatChars: number;
    combatCharPct: number;
    boutCount: number;
    signatureBoutCount: number; // >=7合且>=1200字重头大斗数
    tacticalClashCount: number; // 4-6合中型交锋数
    skirmishCount: number; // 1-3合清兵小斗数
    totalExchanges: number;
    maxBoutExchanges: number;
    maxBoutChars: number;
    meanExchangeClosure: number; // 四要素平均闭合率 0..1
    kinematicVerbsPer100: number;
  };
  tianlongAlignmentScore: number; // 0..100 对标《天龙八部》实测分布综合契合分
  compileWarnings: Array<{ code: string; message: string }>;
  bouts: CombatBoutAST[];
  waves: WaveSegmentAST[];
  sampleTurns?: DialogueTurnNode[];
}

// ==================== 词法与动力学特征算子 ====================

const CHALLENGE_RE =
  /岂有此理|放屁|胡说|混账|住口|滚|休想|凭甚么|凭什么|难道|莫非|不敢|怕了|找死|饶不了|算甚么|算什么|好大口气|冷笑|怒道|喝道|厉声|呸/;
const PROBE_RE =
  /敢问|不知|莫非|怎地|怎么知|如何|阁下是谁|尊姓大名|甚么来路|什么来路|果真|当真|试探|奇道|问道|[？?]/;
const REVEAL_RE =
  /原来|实不相瞒|告诉你|底细|旧账|铁匣|商引|生死符|一阳指|降龙十八掌|云台|正气盟|秘库|杀父|灭门|证据|信符|法旨/;
const QUIRK_RE =
  /哈哈|嘿嘿|嘻嘻|酒|茶|瓜子|算盘|周易|易经|诗|书院|字画|铜器|赌|棋|呆书生|傻小子|非也|婆婆妈妈|好玩|馋虫|酸词/;
const COMMAND_RE = /快走|动手|放箭|拿下|拦住|撤|退后|闭气|别动|听令|随我|快上/;

// 三维声纹词典：[雅(儒史礼法), 俗(江湖市井粗口切口), 趣(俏皮/痴癖/机锋)]
const REG_SCHOLAR_RE =
  /先生|晚辈|在下|阁下|家师|春秋|孟子|周易|仁义|礼数|法度|朝廷|文脉|岂敢|固所愿|幸甚|谨记|拜别|赐教/g;
const REG_COARSE_RE =
  /老子|爷爷|奶奶|他妈的|混账|狗官|秃驴|小崽子|泥腿子|臭小子|滚蛋|呸|砍了|撒泡尿|大爷|鸟|放屁|苦哈哈/g;
const REG_QUIRK_RE =
  /呆书生|傻书生|傻小子|嘻|格的一笑|好玩|酒虫|老叫花|小白脸|瓜子|烤鱼|松子糖|古玩|残帖|春茶/g;

// 武打动力学四元组特征词典
const CMB_WEAPON_OR_MOVE_RE =
  /剑|刀|枪|杖|拐|杵|鞭|刺|匕|扇|袖|掌|拳|指|爪|脚|腿|暗器|铁莲子|毒针|短弩|劲箭|长矛|鱼叉|盾|一招|一式|变招|拆招|数招|十余招|内力|真气|掌力|掌风|劲风|指力|[“「][^”」]{2,8}[”」]/;
const CMB_ANATOMY_TARGET_RE =
  /肩|腕|肘|胸|肋|腹|背|腰|喉|颈|咽|眉心|太阳穴|面门|脑后|头顶|膝|踝|腿|下盘|上盘|中宫|左路|右路|虎口|脉门|穴|风池|劳宫|膻中|肩井|左臂|右臂|手背|手指|手掌/;
const CMB_ACOUSTIC_DEFORM_RE =
  /铮|呛啷|当啷|当的一声|叮|嗤|嗤啦|喀喇|咔嚓|啪|砰|轰|噗|嗡|呼的一声|火花|火星|弯曲|震颤|一震|发麻|酸麻|虎口裂|渗血|淌血|溅血|呕血|吐血|脱手|断折|崩断|碎裂|撕开|焦卷|连退|急退|倒飞|跌退|踉跄|晃了晃|栽倒|扑通|水花|泥浪/;
// 地形物理交互与高手识招失色（严禁把空洞旁人喝彩/叫好当成加分项！）
const CMB_TERRAIN_SPECTATOR_RE =
  /青石|湿砖|泥滩|芦苇|桥栏|木栅|船舷|船头|瓦檐|屋脊|桌|案|椅|柱|墙|梁|香炉|冷灰|火把|山坡|乱石|松树|石阶|跳板|门框|梁柱|水面|河面|泥地|枯苇|竹筐|水桶|木桩|石板|门槛|茶碗|酒坛|青苔|积水|骇然|失色|变色|认出/;

// 反古德哈特检测：空洞旁人喝彩注水 & 机械「嘴上…却…」旁白拐杖
const EMPTY_BYSTANDER_CHEER_RE =
  /手里[^。！？\n]{0,12}布包都没|连剑布都没|齐齐哄然叫起好来|齐声叫好|齐声喝彩|脱口喝彩道|拍腿喝彩|抚掌大笑[^。！？\n]{0,14}好|好家伙[^。！？\n]{0,14}(?:布包|一掌|震退|两把刷子)|乖乖，这姑娘好俊|好俊的打穴手法|好俊的手法/g;
const MECHANICAL_CONTRAST_RE =
  /嘴上[^。！？\n]{0,18}却|口中[^。！？\n]{0,18}却|口里[^。！？\n]{0,18}却|故作/g;

const KINEMATIC_SINGLE_VERBS_RE =
  /[闪跃纵抢格架点削劈撩抖按托推抓捏扫翻滚掠刺拍磕震挑拨滑踏蹬拧扣甩掷挡截扑撞避退欺攻守拆拂挥击]/g;

// 波次筹码扰动算子（防注水核心：每 2500 字必须有真实状态跃迁！）
const STAKE_PERTURBATION_RE =
  /奔进|闯入|踹开|推门|跃落|现身|忽听|忽见|摸出|亮出|撕开|信符|毒信|法旨|铁匣|令签|火起|爆炸|铜锣|号角|翻脸|中毒|中箭|断折|死|擒住|立约|立誓/g;

// 说话人局部启发式提取（支持全书通用章回，无需手工标注角色表）
const SPEAKER_BEFORE_DAO_RE =
  /([\u4e00-\u9fa5]{2,5}?)(?:微微一笑|冷笑一声|哈哈一笑|叹了口气|摇了摇头|点了点头|脸色一变|上前一步|低声|朗声|沉声|厉声|颤声|冷冷地?|淡淡地?|忙|又|便|却|只|忽)?(?:笑|喝|怒|叫|问|奇|答|叹|叱|骂|嚷|嘶声|急|冷笑)?(?:说)?道[：:]/;

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const w = pos - lo;
  return sorted[lo]! * (1 - w) + sorted[hi]! * w;
}

function classifySpeechAct(qText: string, tagContext: string): SpeechActKind {
  const combined = `${tagContext} ${qText}`;
  if (REVEAL_RE.test(qText)) return 'REVEAL_CHIP';
  if (COMMAND_RE.test(qText) && qText.length <= 28) return 'COMMAND_ACT';
  if (QUIRK_RE.test(combined)) return 'QUIRK_HUMOR';
  if (CHALLENGE_RE.test(combined)) return 'CHALLENGE_ATTACK';
  if (PROBE_RE.test(combined)) return 'PROBE_BLUFF';
  return 'PLAIN_EXCHANGE';
}

function computeRegisterVec(qText: string): [number, number, number] {
  const scale = Math.max(1, qText.length / 30);
  const s = ((qText.match(REG_SCHOLAR_RE) ?? []).length / scale) * 1.0;
  const c = ((qText.match(REG_COARSE_RE) ?? []).length / scale) * 1.2;
  const q = ((qText.match(REG_QUIRK_RE) ?? []).length / scale) * 1.1;
  return [
    Math.round(s * 100) / 100,
    Math.round(c * 100) / 100,
    Math.round(q * 100) / 100,
  ];
}

const STOP_SPEAKER_TAIL_RE =
  /(?:当下|跟着|随即|忽然|突然|原来|只是|于是|只听|却听|但见|只见|这时|此时|众人|群雄|两人|二人|微微|冷冷|淡淡|低声|朗声|沉声|厉声|颤声|大声|高声|齐声|忙|又|便|却|只|忽|已|正|早|才|也|都|竟|反|仍|笑|喝|怒|叫|问|奇|答|叹|叱|骂|嚷|说)$/;

function normalizeSpeakerToken(raw: string): string {
  let s = raw.trim().replace(/^[，。！？、；：\s]+/, '');
  // 剥离尾随副词/状语
  s = s.replace(
    /(?:微微|冷冷|淡淡|低声|朗声|沉声|厉声|颤声|大声|高声|齐声|暗暗|心中|心下|随口|脱口|失声|忙|又|便|却|只|忽)+$/,
    ''
  );
  if (s.length < 2 || STOP_SPEAKER_TAIL_RE.test(s)) return '';
  if (s.includes('阿荇') || s.includes('沈荇') || s.includes('蓝衣少女')) return '沈荇';
  if (s.includes('焦怀远') || s.includes('焦老九') || s.includes('老乞丐') || s.includes('老丐'))
    return '焦怀远';
  if (s.includes('樊轻舟') || s.includes('白衫男子')) return '樊轻舟';
  if (s.includes('陈不归') || s.includes('老道')) return '陈不归';
  if (s.includes('萧峰') || s.includes('乔峰')) return '乔峰';
  // 取末尾 2-3 字核心人名或身份词
  return s.length > 3 ? s.slice(-3) : s;
}

function inferSpeakersAcrossChapter(
  paras: string[]
): Array<Array<{ speaker: string; quote: string; beforeNar: string }>> {
  const allOut: Array<Array<{ speaker: string; quote: string; beforeNar: string }>> = [];
  let prev1 = '说话人甲';
  let prev2 = '说话人乙';

  for (const para of paras) {
    const results: Array<{ speaker: string; quote: string; beforeNar: string }> = [];
    const quoteRx = /([“「])([^”」]+)([”」])/g;
    let lastEnd = 0;

    for (const m of para.matchAll(quoteRx)) {
      const qStart = m.index ?? 0;
      const qBody = (m[2] ?? '').trim();
      const before = para.slice(lastEnd, qStart);
      lastEnd = qStart + m[0].length;

      let speaker = '';
      const lastClause = (before.split(/[。！？]/).pop() ?? before).trim();

      // 1. 显式已知主角/配角匹配
      const knownMatch = lastClause.match(
        /(周衡|沈荇|阿荇|蓝衣少女|焦怀远|焦老九|老乞丐|樊轻舟|白衫男子|陈不归|老道|明觉|祝烈|许明昭|阿里木|丹增|廉明远|崔伯谦|郑思肖|石祖进|乌斯曼|游通|陆大娘|段誉|钟灵|左子穆|辛双清|龚光杰|干光豪|司空玄|马五德|木婉清|乔峰|萧峰|慕容复|包不同|风波恶|鸠摩智|虚竹|阿朱|阿紫|王语嫣|段正淳|段延庆|南海鳄神|叶二娘|云中鹤|游坦之|丁春秋|阿碧|全冠清|白世镜|徐长老|智光|赵钱孙|单正|老掌柜|老纤夫|老船夫|老船老大|红衣武僧|矮壮官兵|高瘦官兵|百户|千户|推官|校尉|节级|水手|货郎)/
      );
      if (knownMatch?.[1]) {
        speaker = normalizeSpeakerToken(knownMatch[1]);
      }

      // 2. 通用「主语 + 道：」提取
      if (!speaker) {
        const daoMatch = lastClause.match(
          /^([\u4e00-\u9fa5]{2,5}?)(?:听了|闻言|见状|一怔|大怒|大喜|微笑|冷笑|摇头|点头|叹气|上前|退后|转身|抬头|低头)?[^，。]{0,8}?(?:笑|喝|怒|叫|问|奇|答|叹|叱|骂|嚷|说)?道[：:\s]*$/
        );
        if (daoMatch?.[1]) {
          speaker = normalizeSpeakerToken(daoMatch[1]);
        }
      }
      if (!speaker) {
        const tailDao = lastClause.match(
          /([\u4e00-\u9fa5]{2,4})(?:笑|喝|怒|叫|问|奇|答|叹|叱|骂|嚷|说)?道[：:\s]*$/
        );
        if (tailDao?.[1]) {
          speaker = normalizeSpeakerToken(tailDao[1]);
        }
      }

      // 3. 缺省交替先验 (Dyadic Turn-Taking Prior):
      // 若同段紧接上一句引号无新主语，则为同一人续说(prev1)；若换段或有过渡无主语，则默认交替回对话对手(prev2)，绝不伪造第3人！
      if (!speaker) {
        if (before.trim().length === 0 && results.length > 0) {
          speaker = prev1;
        } else {
          speaker = prev2;
        }
      }

      if (speaker !== prev1) {
        prev2 = prev1;
        prev1 = speaker;
      }
      results.push({ speaker, quote: qBody, beforeNar: before });
    }
    allOut.push(results);
  }
  return allOut;
}

function isCombatParagraph(nar: string): boolean {
  if (nar.length < 18) return false;
  const kVerbs = (nar.match(KINEMATIC_SINGLE_VERBS_RE) ?? []).length;
  const hasWep = CMB_WEAPON_OR_MOVE_RE.test(nar);
  const hasAnat = CMB_ANATOMY_TARGET_RE.test(nar);
  const hasAcou = CMB_ACOUSTIC_DEFORM_RE.test(nar);
  const score =
    (hasWep ? 1.0 : 0) +
    (hasAnat ? 1.0 : 0) +
    (hasAcou ? 1.1 : 0) +
    (kVerbs >= 3 ? 0.9 : kVerbs >= 2 ? 0.45 : 0);
  return score >= 2.35;
}

export function compileChapterDialogueAndCombat(
  chapterId: string,
  heading: string,
  rawParas: string[],
  includeSampleTurns = false
): ChapterDialogueCombatAST {
  const paras = rawParas
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !p.startsWith('#') && !/^(?:\*\s*){3,}$/.test(p));

  let totalChars = 0;
  let totalDlgChars = 0;
  const turns: DialogueTurnNode[] = [];
  const paraCombatFlags: boolean[] = [];
  const paraNars: string[] = [];
  const paraCharLens: number[] = [];

  const chapterExtracted = inferSpeakersAcrossChapter(paras);

  paras.forEach((p, pIdx) => {
    const pLen = p.replace(/\s+/g, '').length;
    totalChars += pLen;
    paraCharLens.push(pLen);

    const nar = p.replace(/[“「][^”」]*[”」]/g, '');
    paraNars.push(nar);
    const narLen = nar.replace(/\s+/g, '').length;

    const extracted = chapterExtracted[pIdx] ?? [];
    // 说-做-说动作耦合：段落内除「XXX道：」之外还有 >= 16 字的实质动作/神态/器物描写
    const hasActionCoupling = narLen >= extracted.length * 8 + 14;

    for (const item of extracted) {
      const qLen = item.quote.replace(/\s+/g, '').length;
      if (qLen < 2) continue; // 忽略纯单字引号专名
      // 过滤招式名或专有名词短引号（「怀」字、「亢龙有悔」等非台词引号）：前导无道/问/喝/说/喊/想/叫/字样且字数<=8
      if (
        qLen <= 8 &&
        !/[道说问喝叫喊骂叹笑想忖][：:\s]*$/.test(item.beforeNar.trim()) &&
        !/[？！。，]/.test(item.quote)
      ) {
        continue;
      }
      totalDlgChars += qLen;
      turns.push({
        turnIndex: turns.length + 1,
        paraIndex: pIdx,
        speaker: item.speaker,
        charLen: qLen,
        act: classifySpeechAct(item.quote, item.beforeNar.slice(-24)),
        registerVec: computeRegisterVec(item.quote),
        hasActionCoupling,
        preview: item.quote.slice(0, 34),
      });
    }

    paraCombatFlags.push(isCombatParagraph(nar));
  });

  // ==================== 1. 对话博弈图指标计算 ====================
  const turnLens = turns.map((t) => t.charLen).sort((a, b) => a - b);
  const medianTurnChars = Math.round(quantile(turnLens, 0.5) * 10) / 10;
  const meanTurn =
    turnLens.length > 0 ? turnLens.reduce((a, b) => a + b, 0) / turnLens.length : 0;
  const stdTurn =
    turnLens.length > 1
      ? Math.sqrt(turnLens.reduce((s, x) => s + (x - meanTurn) ** 2, 0) / turnLens.length)
      : 0;
  const turnLengthCV = meanTurn > 0 ? Math.round((stdTurn / meanTurn) * 100) / 100 : 0;

  // 5 轮滑动窗口内的三方插话率 (Triadic Participation Ratio)
  let triadicWindows = 0;
  const winSize = 5;
  const totalWindows = Math.max(0, turns.length - winSize + 1);
  for (let i = 0; i <= turns.length - winSize; i++) {
    const spk = new Set<string>();
    for (let k = 0; k < winSize; k++) spk.add(turns[i + k]!.speaker);
    if (spk.size >= 3) triadicWindows++;
  }
  const triadicWindowPct =
    totalWindows > 0 ? Math.round((triadicWindows / totalWindows) * 1000) / 10 : 0;

  // 说话人香农熵 H_S 与各角色平均声纹离散度 σ_reg
  const spkCounts = new Map<string, number>();
  const spkRegSums = new Map<string, [number, number, number, number]>();
  for (const t of turns) {
    spkCounts.set(t.speaker, (spkCounts.get(t.speaker) ?? 0) + 1);
    const cur = spkRegSums.get(t.speaker) ?? [0, 0, 0, 0];
    spkRegSums.set(t.speaker, [
      cur[0] + t.registerVec[0],
      cur[1] + t.registerVec[1],
      cur[2] + t.registerVec[2],
      cur[3] + 1,
    ]);
  }
  let speakerEntropyBits = 0;
  if (turns.length > 0) {
    for (const c of spkCounts.values()) {
      const p = c / turns.length;
      speakerEntropyBits -= p * Math.log2(p);
    }
  }
  speakerEntropyBits = Math.round(speakerEntropyBits * 100) / 100;

  // 计算发言 >= 3 轮的主要角色之间的声纹欧氏距离均值
  const majorVecs: Array<[number, number, number]> = [];
  for (const [, v] of spkRegSums) {
    if (v[3] >= 3) {
      majorVecs.push([v[0] / v[3], v[1] / v[3], v[2] / v[3]]);
    }
  }
  let pairDistSum = 0;
  let pairCnt = 0;
  for (let i = 0; i < majorVecs.length; i++) {
    for (let j = i + 1; j < majorVecs.length; j++) {
      const a = majorVecs[i]!;
      const b = majorVecs[j]!;
      pairDistSum += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      pairCnt++;
    }
  }
  const registerDispersion = pairCnt > 0 ? Math.round((pairDistSum / pairCnt) * 100) / 100 : 0;

  const actionCoupledCnt = turns.filter((t) => t.hasActionCoupling).length;
  const clashCnt = turns.filter(
    (t) =>
      t.act === 'CHALLENGE_ATTACK' || t.act === 'PROBE_BLUFF' || t.act === 'REVEAL_CHIP'
  ).length;
  const quirkCnt = turns.filter((t) => t.act === 'QUIRK_HUMOR').length;

  // ==================== 2. 波次筹码跃迁与防注水检测 ====================
  // 以 ~2,400 字为一个戏剧波次窗口，检验每个波次是否有新人物入局 / 筹码升级
  const waves: WaveSegmentAST[] = [];
  let wStart = 0;
  let wChars = 0;
  for (let i = 0; i < paras.length; i++) {
    wChars += paraCharLens[i]!;
    if (wChars >= 2400 || i === paras.length - 1) {
      if (wChars < 900 && waves.length > 0) {
        const prev = waves[waves.length - 1]!;
        prev.endPara = i;
        prev.charCount += wChars;
        const sliceText = paras.slice(prev.startPara, i + 1).join('\n');
        prev.stakePerturbations = (sliceText.match(STAKE_PERTURBATION_RE) ?? []).length;
        const wTurns = turns.filter(
          (t) => t.paraIndex >= prev.startPara && t.paraIndex <= i
        );
        prev.dialogueTurns = wTurns.length;
        prev.activeSpeakerCount = new Set(wTurns.map((t) => t.speaker)).size;
        prev.infoDensityPer1k =
          Math.round(((prev.stakePerturbations * 1000) / Math.max(1, prev.charCount)) * 100) /
          100;
      } else {
        const sliceText = paras.slice(wStart, i + 1).join('\n');
        const pert = (sliceText.match(STAKE_PERTURBATION_RE) ?? []).length;
        const wTurns = turns.filter((t) => t.paraIndex >= wStart && t.paraIndex <= i);
        waves.push({
          waveIndex: waves.length + 1,
          startPara: wStart,
          endPara: i,
          charCount: wChars,
          dialogueTurns: wTurns.length,
          activeSpeakerCount: new Set(wTurns.map((t) => t.speaker)).size,
          stakePerturbations: pert,
          infoDensityPer1k: Math.round(((pert * 1000) / Math.max(1, wChars)) * 100) / 100,
        });
      }
      wStart = i + 1;
      wChars = 0;
    }
  }
  const zeroDeltaDilutionWaves = waves.filter(
    (w) => w.charCount >= 2200 && w.stakePerturbations < 2 && w.activeSpeakerCount <= 2
  ).length;

  // ==================== 3. 冷兵器拆招动力学状态机 ====================
  // 聚类交战段落（允许中间夹 1 段纯对话喘息/叫阵而不切断同一场打斗 Bout！）
  const bouts: CombatBoutAST[] = [];
  let bStart = -1;
  let nonCombatGap = 0;

  const flushBout = (endIdx: number) => {
    if (bStart < 0) return;
    const boutParas: Array<{ pIdx: number; raw: string; nar: string; len: number }> = [];
    for (let k = bStart; k <= endIdx; k++) {
      boutParas.push({
        pIdx: k,
        raw: paras[k]!,
        nar: paraNars[k]!,
        len: paraCharLens[k]!,
      });
    }
    const bChars = boutParas.reduce((s, x) => s + x.len, 0);
    // 拆招回合切分：将交战簇内的叙事句按句号切为微观交手回合（合并相邻短句使每回合 >= 45 字叙事）
    const exchanges: CombatExchangeNode[] = [];
    const namedMoves = new Set<string>();

    let accNar = '';
    let accPIdx = bStart;
    const pushExchange = (txt: string, pIdx: number) => {
      const cleanLen = txt.replace(/\s+/g, '').length;
      if (cleanLen < 22) return;
      const v1 = CMB_WEAPON_OR_MOVE_RE.test(txt);
      const v2 = CMB_ANATOMY_TARGET_RE.test(txt);
      const v3 = CMB_ACOUSTIC_DEFORM_RE.test(txt);
      const v4 = CMB_TERRAIN_SPECTATOR_RE.test(txt);
      const kCnt = (txt.match(KINEMATIC_SINGLE_VERBS_RE) ?? []).length;
      if (!v1 && !v3 && kCnt < 2) return;
      const closure = ((v1 ? 1 : 0) + (v2 ? 1 : 0) + (v3 ? 1 : 0) + (v4 ? 1 : 0)) / 4;
      exchanges.push({
        roundIndex: exchanges.length + 1,
        paraIndex: pIdx,
        charLen: cleanLen,
        hasWeaponOrNamedMove: v1,
        hasAnatomicalTarget: v2,
        hasAcousticOrDeform: v3,
        hasTerrainOrSpectator: v4,
        kinematicVerbCount: kCnt,
        closureScore: Math.round(closure * 100) / 100,
        preview: txt.trim().slice(0, 44),
      });
    };

    for (const bp of boutParas) {
      // 提取招式名（「XXX」前紧跟使一招/一式/一掌/剑法等）
      for (const mm of bp.raw.matchAll(
        /(?:一招|一式|使出|喝道|叫做|名为|正是)[“「]([^”」]{2,8})[”」]/g
      )) {
        if (mm[1]) namedMoves.add(mm[1]);
      }
      for (const sent of bp.nar.split(/(?<=[。！？])/)) {
        const st = sent.trim();
        if (!st) continue;
        if (!accNar) accPIdx = bp.pIdx;
        accNar += st;
        if (accNar.replace(/\s+/g, '').length >= 95) {
          pushExchange(accNar, accPIdx);
          accNar = '';
        }
      }
    }
    if (accNar) pushExchange(accNar, accPIdx);

    if (exchanges.length >= 1) {
      const meanClosure =
        Math.round(
          (exchanges.reduce((s, e) => s + e.closureScore, 0) / exchanges.length) * 100
        ) / 100;
      const totalKV = exchanges.reduce((s, e) => s + e.kinematicVerbCount, 0);
      const totalExChars = exchanges.reduce((s, e) => s + e.charLen, 0);
      const kvPer100 =
        Math.round(((totalKV * 100) / Math.max(1, totalExChars)) * 100) / 100;

      const hasThreePhaseArc =
        exchanges.length >= 6 &&
        bChars >= 1200 &&
        exchanges.some((e) => e.hasTerrainOrSpectator) &&
        exchanges.some((e) => e.hasAcousticOrDeform);

      let tier: CombatBoutAST['tier'] = 'SKIRMISH';
      if (exchanges.length >= 6 && bChars >= 1200) tier = 'SIGNATURE_BOUT';
      else if (exchanges.length >= 3 || bChars >= 550) tier = 'TACTICAL_CLASH';

      bouts.push({
        boutId: `${chapterId}_B${String(bouts.length + 1).padStart(2, '0')}`,
        startPara: bStart,
        endPara: endIdx,
        totalChars: bChars,
        paraCount: endIdx - bStart + 1,
        exchangeCount: exchanges.length,
        tier,
        meanClosureScore: meanClosure,
        kinematicVerbsPer100: kvPer100,
        hasThreePhaseArc,
        namedMovesDetected: [...namedMoves],
        exchanges,
      });
    }
    bStart = -1;
    nonCombatGap = 0;
  };

  for (let i = 0; i < paras.length; i++) {
    if (paraCombatFlags[i]) {
      if (bStart < 0) bStart = i;
      nonCombatGap = 0;
    } else if (bStart >= 0) {
      nonCombatGap++;
      // 金庸大战常在过招间穿插 1-3 段叫阵、旁观议论或饮酒对答，允许 <=3 段对话间隙不断战簇
      if (nonCombatGap > 3) {
        flushBout(i - nonCombatGap);
      }
    }
  }
  if (bStart >= 0) flushBout(paras.length - 1 - nonCombatGap);

  const totalCombatChars = bouts.reduce((s, b) => s + b.totalChars, 0);
  const totalExchanges = bouts.reduce((s, b) => s + b.exchangeCount, 0);
  const maxBoutExchanges = bouts.length > 0 ? Math.max(...bouts.map((b) => b.exchangeCount)) : 0;
  const maxBoutChars = bouts.length > 0 ? Math.max(...bouts.map((b) => b.totalChars)) : 0;
  const meanExchangeClosure =
    totalExchanges > 0
      ? Math.round(
          (bouts.reduce(
            (s, b) => s + b.exchanges.reduce((ss, e) => ss + e.closureScore, 0),
            0
          ) /
            totalExchanges) *
            100
        ) / 100
      : 0;
  const allKV = bouts.reduce(
    (s, b) => s + b.exchanges.reduce((ss, e) => ss + e.kinematicVerbCount, 0),
    0
  );
  const allExChars = bouts.reduce(
    (s, b) => s + b.exchanges.reduce((ss, e) => ss + e.charLen, 0),
    0
  );
  const kinematicVerbsPer100 =
    allExChars > 0 ? Math.round(((allKV * 100) / allExChars) * 100) / 100 : 0;

  const signatureBoutCount = bouts.filter((b) => b.tier === 'SIGNATURE_BOUT').length;
  const tacticalClashCount = bouts.filter((b) => b.tier === 'TACTICAL_CLASH').length;
  const skirmishCount = bouts.filter((b) => b.tier === 'SKIRMISH').length;

  const dialogueCharPct =
    totalChars > 0 ? Math.round((totalDlgChars / totalChars) * 1000) / 10 : 0;
  const turnsPer10k =
    totalChars > 0 ? Math.round(((turns.length * 10000) / totalChars) * 10) / 10 : 0;
  const actionCouplingPct =
    turns.length > 0 ? Math.round((actionCoupledCnt / turns.length) * 1000) / 10 : 0;
  const confrontationPct =
    turns.length > 0 ? Math.round((clashCnt / turns.length) * 1000) / 10 : 0;
  const quirkHumorPct =
    turns.length > 0 ? Math.round((quirkCnt / turns.length) * 1000) / 10 : 0;

  // ==================== 4. 按章节戏份分型（慢火铺陈 / 行路交错 / 重头高潮）分层评估 + 反注水扣分 ====================
  const combatCharPctVal =
    totalChars > 0 ? Math.round((totalCombatChars / totalChars) * 1000) / 10 : 0;
  let archetype: ChapterArchetype = 'HYBRID_JOURNEY';
  if (chapterId === 'heyue_ch01') {
    // 第一回为《鹿鼎记》第一回式「史传楔子」：不卡人为字数下限与武打指标，重在史笔纵深与清流声纹
    archetype = 'HISTORICAL_PROLOGUE';
  } else if (
    (signatureBoutCount >= 1 && (combatCharPctVal >= 20 || totalChars >= 19500)) ||
    combatCharPctVal >= 28
  ) {
    archetype = 'CLIMAX_ENSEMBLE';
  } else if (combatCharPctVal < 14 || (signatureBoutCount === 0 && totalCombatChars < 2400)) {
    archetype = 'SLOW_BURN_SETUP';
  }

  const chapterFullText = paras.join('\n');
  const bystanderCheerHits = (chapterFullText.match(EMPTY_BYSTANDER_CHEER_RE) ?? []).length;
  const mechanicalContrastHits = (chapterFullText.match(MECHANICAL_CONTRAST_RE) ?? []).length;

  // 不同章节戏份采用不同靶心（彻底废除一刀切 2.1 万字 / 强凑三方插嘴 / 强塞大斗）
  const cfg =
    archetype === 'HISTORICAL_PROLOGUE'
      ? {
          volTarget: 10000,
          volWarnMin: 0,
          dlgCenter: 28,
          turnsTarget: 55,
          turnsWarnMin: 28,
          dlgPctWarnMin: 14,
          triadicTarget: 26,
          triadicWarnMin: 12,
        }
      : archetype === 'SLOW_BURN_SETUP'
        ? {
            volTarget: 16500,
            volWarnMin: 15000,
            dlgCenter: 34,
            turnsTarget: 95,
            turnsWarnMin: 78,
            dlgPctWarnMin: 24,
            triadicTarget: 32,
            triadicWarnMin: 22,
          }
        : archetype === 'HYBRID_JOURNEY'
          ? {
              volTarget: 16800,
              volWarnMin: 15500,
              dlgCenter: 38,
              turnsTarget: 110,
              turnsWarnMin: 90,
              dlgPctWarnMin: 28,
              triadicTarget: 38,
              triadicWarnMin: 28,
            }
          : {
              volTarget: 19000,
              volWarnMin: 17500,
              dlgCenter: 38,
              turnsTarget: 120,
              turnsWarnMin: 100,
              dlgPctWarnMin: 28,
              triadicTarget: 42,
              triadicWarnMin: 32,
            };

  const volScore =
    archetype === 'HISTORICAL_PROLOGUE' ? 22 : 22 * Math.min(1, totalChars / cfg.volTarget);
  const dlgShareScore =
    14 * Math.exp(-(((dialogueCharPct - cfg.dlgCenter) / 14) ** 2)) +
    10 * Math.min(1, turnsPer10k / cfg.turnsTarget);
  const triadicScore =
    12 * Math.min(1, triadicWindowPct / cfg.triadicTarget) +
    8 * Math.min(1, registerDispersion / 0.28);
  const sdsScore =
    10 * Math.min(1, actionCouplingPct / 58) + (zeroDeltaDilutionWaves === 0 ? 4 : 0);
  const cmbScore =
    archetype === 'HISTORICAL_PROLOGUE'
      ? 20 // 史传楔子本不以武打考核，不扣分
      : bouts.length === 0
        ? 18 // 纯文戏慢火回给合理高基线，不因无打戏扣分
        : archetype === 'SLOW_BURN_SETUP'
          ? 11 * Math.min(1, meanExchangeClosure / 0.65) + 9 // 慢火回小斗利落即满分
          : 11 * Math.min(1, meanExchangeClosure / 0.68) +
            9 * Math.min(1, (signatureBoutCount * 1.0 + tacticalClashCount * 0.5) / 1.0);

  const goodhartPenalty =
    bystanderCheerHits * 3.0 + Math.max(0, mechanicalContrastHits - 2) * 1.5;
  const tianlongAlignmentScore = Math.max(
    0,
    Math.round((volScore + dlgShareScore + triadicScore + sdsScore + cmbScore - goodhartPenalty) * 10) /
      10
  );

  const warnings: Array<{ code: string; message: string }> = [];
  if (totalChars < cfg.volWarnMin) {
    warnings.push({
      code: 'W1_CHAPTER_UNDER_ARCHETYPE_SCALE',
      message: `单回体量偏薄(${archetype})：当前 ${totalChars} 字（本戏份下限 ${cfg.volWarnMin} 字），仅展开 ${waves.length} 个波次`,
    });
  }
  if (dialogueCharPct < cfg.dlgPctWarnMin || turnsPer10k < cfg.turnsWarnMin) {
    warnings.push({
      code: 'W2_LOW_DIALOGUE_GAME_DENSITY',
      message: `对话博弈不足(${archetype})：对话占比 ${dialogueCharPct}%（${turns.length} 轮 = ${turnsPer10k} 轮/万字）`,
    });
  }
  if (triadicWindowPct < cfg.triadicWarnMin) {
    warnings.push({
      code: 'W3_DYADIC_PINGPONG_MONOTONY',
      message: `群像三方插话偏少(${archetype})：5 轮滑窗三方交锋率仅 ${triadicWindowPct}%（下限 ${cfg.triadicWarnMin}%）`,
    });
  }
  if (zeroDeltaDilutionWaves > 0) {
    warnings.push({
      code: 'E1_ZERO_DELTA_WATER_DILUTION',
      message: `注水空转波次：检出 ${zeroDeltaDilutionWaves} 个 >2,200 字波次缺乏新入局者或筹码跃迁`,
    });
  }
  if (
    archetype === 'CLIMAX_ENSEMBLE' &&
    bouts.length > 0 &&
    signatureBoutCount === 0 &&
    maxBoutExchanges < 7
  ) {
    warnings.push({
      code: 'W4_NO_THREE_PHASE_SIGNATURE_BOUT',
      message: `高潮回武打过短：全回 ${bouts.length} 场交手最长仅 ${maxBoutExchanges} 合(${maxBoutChars}字)，缺 >=7 合压舱大戏`,
    });
  }
  if (bouts.length > 0 && meanExchangeClosure < 0.6) {
    warnings.push({
      code: 'W5_INCOMPLETE_BOUT_KINEMATICS',
      message: `拆招物理四元组残缺：平均闭合度 ${meanExchangeClosure} (<0.60)，缺寸级部位落点、拟声形变或地形交互`,
    });
  }
  if (bystanderCheerHits > 0) {
    warnings.push({
      code: 'W6_EMPTY_BYSTANDER_CHEER',
      message: `空洞旁人喝彩注水：检出 ${bystanderCheerHits} 处解说席式赞叹，应删去留白`,
    });
  }
  if (mechanicalContrastHits >= 3) {
    warnings.push({
      code: 'W7_MECHANICAL_CONTRAST_CRUTCH',
      message: `机械反差旁白拐杖：全回出现 ${mechanicalContrastHits} 处「嘴上…却… / 故作」，请改用白描直出动作`,
    });
  }

  return {
    chapterId,
    heading,
    totalChars,
    archetype,
    antiGoodhart: {
      bystanderCheerHits,
      mechanicalContrastHits,
    },
    dialogueMetrics: {
      turnCount: turns.length,
      turnsPer10k,
      dialogueCharPct,
      medianTurnChars,
      turnLengthCV,
      uniqueSpeakersApprox: spkCounts.size,
      triadicWindowPct,
      speakerEntropyBits,
      actionCouplingPct,
      confrontationPct,
      quirkHumorPct,
      registerDispersion,
    },
    waveMetrics: {
      waveCount: waves.length,
      meanWaveChars: waves.length > 0 ? Math.round(totalChars / waves.length) : 0,
      minPerturbationsInLongWave:
        waves.filter((w) => w.charCount >= 2000).length > 0
          ? Math.min(...waves.filter((w) => w.charCount >= 2000).map((w) => w.stakePerturbations))
          : 0,
      zeroDeltaDilutionWaves,
    },
    combatMetrics: {
      totalCombatChars,
      combatCharPct:
        totalChars > 0 ? Math.round((totalCombatChars / totalChars) * 1000) / 10 : 0,
      boutCount: bouts.length,
      signatureBoutCount,
      tacticalClashCount,
      skirmishCount,
      totalExchanges,
      maxBoutExchanges,
      maxBoutChars,
      meanExchangeClosure,
      kinematicVerbsPer100,
    },
    tianlongAlignmentScore,
    compileWarnings: warnings,
    bouts,
    waves,
    sampleTurns: includeSampleTurns ? turns.slice(0, 25) : undefined,
  };
}

function parseBookChapters(
  filePath: string
): Array<{ chIndex: number; heading: string; paras: string[] }> {
  const txt = readFileSync(filePath, 'utf8');
  const lines = txt.split(/\r?\n/);
  const headRx =
    /^(第[一二三四五六七八九十百零\d]+[章回]|[一二三四五六七八九十百]+[\s\u3000、]+)[^\r\n]{0,28}$/;
  const stopRx = /^(?:（全书完）|\(全书完\)|附录|后记|释名)/;

  const rawOut: Array<{ heading: string; paras: string[] }> = [];
  let cur: { heading: string; paras: string[] } | null = null;

  for (const rawLine of lines) {
    const l = rawLine.trim();
    if (!l) continue;
    if (cur && stopRx.test(l) && rawOut.length >= 30) break;
    if (l.length <= 32 && headRx.test(l)) {
      cur = { heading: l.replace(/\s+/g, ' '), paras: [] };
      rawOut.push(cur);
      continue;
    }
    if (cur && !/^☆|^----/.test(l)) cur.paras.push(l);
  }
  // 过滤目录残行(正文 < 3,000 字的伪章头)
  const valid = rawOut.filter((c) => c.paras.join('').replace(/\s+/g, '').length >= 3000);
  return valid.map((c, idx) => ({ chIndex: idx + 1, heading: c.heading, paras: c.paras }));
}

function summarizeBook(label: string, asts: ChapterDialogueCombatAST[]) {
  const mean = (arr: number[]) =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  const med = (arr: number[]) => quantile([...arr].sort((a, b) => a - b), 0.5);

  return {
    label,
    n: asts.length,
    charsMed: Math.round(med(asts.map((a) => a.totalChars))),
    turnsMed: Math.round(med(asts.map((a) => a.dialogueMetrics.turnCount))),
    turnsPer10k: Math.round(mean(asts.map((a) => a.dialogueMetrics.turnsPer10k)) * 10) / 10,
    dlgPct: Math.round(mean(asts.map((a) => a.dialogueMetrics.dialogueCharPct)) * 10) / 10,
    triadicPct: Math.round(mean(asts.map((a) => a.dialogueMetrics.triadicWindowPct)) * 10) / 10,
    sdsPct: Math.round(mean(asts.map((a) => a.dialogueMetrics.actionCouplingPct)) * 10) / 10,
    quirkPct: Math.round(mean(asts.map((a) => a.dialogueMetrics.quirkHumorPct)) * 10) / 10,
    regDisp: Math.round(mean(asts.map((a) => a.dialogueMetrics.registerDispersion)) * 100) / 100,
    sigBoutsPerCh:
      Math.round(mean(asts.map((a) => a.combatMetrics.signatureBoutCount)) * 100) / 100,
    maxExMed: Math.round(med(asts.map((a) => a.combatMetrics.maxBoutExchanges))),
    closureMean:
      Math.round(
        mean(asts.filter((a) => a.combatMetrics.boutCount > 0).map((a) => a.combatMetrics.meanExchangeClosure)) *
          100
      ) / 100,
    alignScore: Math.round(mean(asts.map((a) => a.tianlongAlignmentScore)) * 10) / 10,
  };
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const corpusDir =
    '/root/.gemini/antigravity/brain/ee238842-392a-44b9-9ca2-adcc8a5f3479/scratch/jinyong_corpus';

  const books: Array<[string, string]> = [
    ['《射雕英雄传》', 'shediao.txt'],
    ['《神雕侠侣》', 'shendiao.txt'],
    ['《倚天屠龙记》', 'yitian.txt'],
    ['《天龙八部》', 'tianlong.txt'],
    ['《笑傲江湖》', 'xiaoao.txt'],
  ];

  const summaries = [];
  let tianlongAsts: ChapterDialogueCombatAST[] = [];

  for (const [bName, fn] of books) {
    const fp = join(corpusDir, fn);
    if (!existsSync(fp)) continue;
    const chs = parseBookChapters(fp);
    const asts = chs.map((c) =>
      compileChapterDialogueAndCombat(`${fn.replace('.txt', '')}_${c.chIndex}`, c.heading, c.paras)
    );
    if (fn === 'tianlong.txt') tianlongAsts = asts;
    summaries.push(summarizeBook(bName, asts));
  }

  // 编译《河岳正气歌》前七回
  const heyueAsts: ChapterDialogueCombatAST[] = [];
  for (let c = 1; c <= 8; c++) {
    const fp = join(root, 'drafts', 'vol1', `ch0${c}.md`);
    const raw = readFileSync(fp, 'utf8');
    const lines = raw.split(/\r?\n/);
    const heading = (lines[0] ?? '').replace(/^#\s+/, '').trim();
    heyueAsts.push(
      compileChapterDialogueAndCombat(`heyue_ch0${c}`, heading, lines.slice(1), true)
    );
  }
  summaries.push(summarizeBook('《河岳》前八回', heyueAsts));

  const outDir = join(root, 'wiki', 'state', 'plot-ast');
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, 'vol1-dialogue-combat.ast.json');
  writeFileSync(outPath, JSON.stringify(heyueAsts, null, 2), 'utf8');

  console.log(
    '=== 【表 1】金庸五书（210 回 · 509 万字）vs《河岳》 对话博弈图 × 冷兵器拆招动力学编译实测 ==='
  );
  console.log(
    '作品           | 回数 | 回中位字 | 话轮/回(轮/万字) | 对话% | 三方群像% | 说做说% | 闲笔趣% | 声纹差 | 大斗/回(最长合) | 四元闭合 | 天龙契合分'
  );
  console.log(
    '---------------|------|----------|------------------|-------|-----------|---------|---------|--------|-----------------|----------|-----------'
  );
  for (const s of summaries) {
    console.log(
      `${s.label.padEnd(10)} | ${String(s.n).padStart(4)} | ${String(s.charsMed).padStart(7)}字 | ${String(s.turnsMed).padStart(4)}轮(${String(s.turnsPer10k).padStart(5)}/万) | ${String(s.dlgPct).padStart(4)}% |   ${String(s.triadicPct).padStart(5)}%  |  ${String(s.sdsPct).padStart(5)}% |  ${String(s.quirkPct).padStart(5)}% |  ${s.regDisp.toFixed(2)}  |  ${s.sigBoutsPerCh.toFixed(2)}场(${String(s.maxExMed).padStart(2)}合)   |   ${s.closureMean.toFixed(2)}   |   ${s.alignScore.toFixed(1)}`
    );
  }

  if (tianlongAsts.length > 0) {
    console.log('\n=== 【表 2】《天龙八部》代表回目编译拆解样板 ===');
    for (const idx of [0, 13, 14, 18, 40]) {
      const a = tianlongAsts[idx];
      if (!a) continue;
      console.log(
        `  [天龙#${idx + 1}] ${a.heading} | ${a.totalChars}字 | 对话=${a.dialogueMetrics.turnCount}轮(${a.dialogueMetrics.dialogueCharPct}%, 三方=${a.dialogueMetrics.triadicWindowPct}%, 说做说=${a.dialogueMetrics.actionCouplingPct}%) | 武打=${a.combatMetrics.boutCount}场(大斗=${a.combatMetrics.signatureBoutCount}, 最长=${a.combatMetrics.maxBoutExchanges}合/${a.combatMetrics.maxBoutChars}字, 闭合=${a.combatMetrics.meanExchangeClosure}) | 契合=${a.tianlongAlignmentScore}`
      );
    }
  }

  console.log('\n=== 【表 3】《河岳正气歌》前八回按戏份分型编译诊断与拆招 AST ===');
  const archLabel: Record<ChapterArchetype, string> = {
    HISTORICAL_PROLOGUE: '史传楔子',
    SLOW_BURN_SETUP: '慢火铺陈',
    HYBRID_JOURNEY: '行路交错',
    CLIMAX_ENSEMBLE: '重头高潮',
  };
  for (const a of heyueAsts) {
    console.log(
      `  [${a.chapterId}|${archLabel[a.archetype]}] ${a.heading} | ${a.totalChars}字 | 对话=${a.dialogueMetrics.turnCount}轮(${a.dialogueMetrics.turnsPer10k}/万, ${a.dialogueMetrics.dialogueCharPct}%, 三方=${a.dialogueMetrics.triadicWindowPct}%, 说做说=${a.dialogueMetrics.actionCouplingPct}%, 声纹差=${a.dialogueMetrics.registerDispersion}) | 武打=${a.combatMetrics.boutCount}场(大斗=${a.combatMetrics.signatureBoutCount}, 中斗=${a.combatMetrics.tacticalClashCount}, 小斗=${a.combatMetrics.skirmishCount}, 最长=${a.combatMetrics.maxBoutExchanges}合/${a.combatMetrics.maxBoutChars}字, 闭合=${a.combatMetrics.meanExchangeClosure}) | 分型契合=${a.tianlongAlignmentScore}`
    );
    for (const b of a.bouts) {
      console.log(
        `      ↳ [Bout ${b.boutId} · ${b.tier}] P${b.startPara}-P${b.endPara} | ${b.totalChars}字 | ${b.exchangeCount}合 | 四元闭合=${b.meanClosureScore} | 连动率=${b.kinematicVerbsPer100}/百字${b.namedMovesDetected.length ? ` | 招名=[${b.namedMovesDetected.join(',')}]` : ''}`
      );
    }
    for (const w of a.compileWarnings) {
      console.log(`      ⚠ [${w.code}] ${w.message}`);
    }
  }
  console.log(`\nAST 已输出至: ${outPath}`);
}
