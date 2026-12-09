#!/usr/bin/env bun
/**
 * 《河岳正气歌》v3.0 文字动态视口 × 空间冰山图量化引擎
 * (Cognitive Text-Viewport, Working-Memory Decay & Spatial-Iceberg Graph Engine v3.0)
 *
 * 第一性原理（纯文字 vs 图文影视的根本物理差异）：
 *   影视每秒 24 帧免费刷新背景像素；纯文字没有背景像素！
 *   读者脑海中的场景是一块「受单句带宽约束的工作记忆衰减图 (Volatile Working-Memory Graph)」：
 *
 *   1. 单句节点带宽锁 (Single-Sentence Node Capacity |U_t|):
 *      一句话最多清晰点亮 1..3 个语义节点；单句硬塞 >=4 个独立节点触发句内焦点拥塞罚分；0 节点则空转。
 *
 *   2. 窗口遗忘指数衰减 (Working-Memory Decay a_t(v)):
 *      每个节点激活度按句衰减 a_t(v) = γ·a_{t-1}(v) (γ=0.72, 约 4~5 句窗口跌破失焦线 θ=0.18)。
 *      - 若房间/地形/器物节点全部衰减跌破 θ -> 整个物理空间在读者脑中黑屏蒸发（自动捕获「站桩广播剧对白」与「白屋打斗」！）；
 *      - 若同场人物/器物长期失焦蒸发(a < 0.08)后无铺垫突然冒出动作 -> 触发「冷缓存惊跳 (Cold Pop-In Shock)」。
 *
 *   3. 语言定义动态镜头孔径 R_t 与容器移步换景 (Text-Refreshed Aperture & Container Eviction):
 *      - 空间容器构成层级树 (港口[4.0] -> 栈廊[2.5] -> 小账房[2.0] -> 船底暗舱[1.1])；
 *      - 移入新容器 C_t != C_{t-1} 时：① 原容器自动「移出当前画框」转化为画外暗场节点(off_screen)；
 *        ② 读者想象的镜头大小立即收缩/刷新为新容器默认尺度，除非文字显式给出空间扩缩量词(如「宽阔高敞」+0.9 / 「高不足五尺」-0.8)；
 *      - 同容器内若连续多句只盯寸许微物(r=0.4)，有效视口孔径 R_t = 0.68·R_{t-1} + 0.32·r_t 坍缩成针孔隧道(Tunnel Vision)。
 *
 *   4. 条件感官 × 韦伯-费希纳感官钝化 × 跳切副词钝化 + 三级画外冰山通量:
 *      - 感官权重随光照 L 与急迫度 T 动态翻转；同一感官词根第 k 次复现按 k^(-0.75) 钝化衰减；
 *      - 滥用「骤然/陡然/忽地」人工惊跳副词充当伪剪辑(>2.5次/千字)扣减连贯自然度；
 *      - 画外信息分三级权重(装饰风雨 0.35 / 画外社会运转 0.75 / 画外因果杀机或背景声骤断 1.25) + 画外断流失忆惩罚；
 *      - 严查距离/遮挡光学穿帮(十余丈浓雾箭雨拍袖底微颤/半寸汗珠，或隔拱桥死角/背身竹帘透视)。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type LightingLevel = 0 | 1 | 2 | 3;
export type ShotScaleName = 'INTERO' | 'CU' | 'MS' | 'LS';
export type NodePlane = 'in_frame' | 'boundary' | 'off_screen';
export type NodeKind =
  | 'container'
  | 'character'
  | 'body_or_weapon'
  | 'prop'
  | 'terrain'
  | 'boundary_medium'
  | 'offscreen_source';
export type SpaceEdgeKind = 'contains' | 'spatial' | 'part_of' | 'interaction' | 'portal';
export type SpillChannel = 'acoustic' | 'optical' | 'mechanical' | 'occlusion' | 'cessation';
export type BridgeKind = 'none' | 'zoom' | 'follow_action' | 'eyeline' | 'sound_pull' | 'relocate';
export type ShotMotionKind = 'static' | 'dynamic'; // 固定镜头(机位画框不动，框内焦点可瞬移) vs 动态镜头(推拉摇移连续运镜，自带运动轨迹缓冲)
export type CutVelocityGear = 'none' | 'slow_pan' | 'pivot_reverse' | 'steady_follow' | 'whip_interrupt';
// 切镜虚词四档体感快门速度谱：
//   slow_pan       (但见/但听/放眼望去, v_cut=0.50: 慢速环摇开阔景深)
//   pivot_reverse  (却见/却听/闻言/不料, v_cut=0.78: 带半拍顿挫折返的正反打/预期反差)
//   steady_follow  (只见/只听/循声/顺着, v_cut=1.00: 中速平顺跟摇)
//   whip_interrupt (忽见/忽听/猛见/猛听, v_cut=2.05: 高速抢切突发打断，禁用于静态慢景！)

export interface SensoryVector {
  vis?: number;
  aud?: number;
  tac?: number;
  olf?: number;
  kin?: number;
}

export interface SceneNode {
  id: string;
  label: string;
  plane: NodePlane;
  nodeKind?: NodeKind;
  isMobile?: boolean; // 随行人物与随身兵刃随镜头跨容器移动，不随旧房间被逐出画框！
  isOpaqueContainer?: boolean; // 是否为封闭遮挡容器(进屋后屋外才被物理阻隔移出直接视野)
  parentContainer?: string;
  intrinsicAperture?: number;
  defaultScale: ShotScaleName;
  mass: number;
  visTransmittance?: number;
  distanceFromPov?: 'near' | 'mid' | 'far_10zhang';
  occludedFromPov?: boolean;
}

export interface SpaceEdge {
  from: string;
  to: string;
  kind: SpaceEdgeKind;
  note?: string;
}

export interface SpillEdge {
  id: string;
  fromOffscreen: string;
  viaBoundary: string;
  channel: SpillChannel;
  infoTier?: 1 | 2 | 3;
  signal: string;
}

export interface CameraStep {
  id: string;
  para: number;
  line?: number;
  lighting?: LightingLevel; // 句级/容器级实时光照 L_t (如从L1夜雨岸边钻入L0伸手不见五指底舱，或底舱外闪过红灯笼L1)
  isSceneCut?: boolean; // 显式时空切分点(* * * 或「十二日后/次日清晨」)
  hasPositiveVisualDetail?: boolean; // 是否存在未经否定的正视觉色彩/形貌特写(区别于黑暗中的触觉指尖摸索)
  focusNode: string; // 主焦点节点
  activeNodes?: string[]; // 本句同时点亮的全部节点 U_t (用于检验单句节点带宽 |U_t| 与工作记忆刷新!)
  activeContainer?: string; // 当前所在空间容器 C_t (移步换屋时触发原容器移出画框与镜头缩放)
  apertureOverrideDelta?: number; // 文字显式空间量词覆写: 如「宽阔/百尺」+0.9，「逼仄/仅容一榻」-0.7
  scale: ShotScaleName;
  shotKind?: ShotMotionKind; // 固定镜头('static') vs 动态运镜('dynamic')
  cutGear?: CutVelocityGear; // 切镜虚词快门档位(但见0.5 / 却见0.78 / 只见1.0 / 忽见2.05)
  cutSpeedMismatch?: boolean; // 切镜快门速度与被拍事件物理速度冲突(如「忽见……慢吞吞端坐」)
  bridge: BridgeKind;
  hasJumpAdverb?: boolean; // 是否依赖「骤然/陡然/忽地」硬切
  hasFreezeCliche?: boolean; // 是否使用「静了半息/死寂/鸦雀无声」强按暂停键
  hasSyntacticCutCushion?: boolean; // 文字切镜是否有主语重锚+虚词缓冲(只见/却见/但见/闻言/那少女听罢...)
  isCrossAgentBareCut?: boolean; // 同段内从人物A无虚词缓冲直接硬切到跨空间的人物B/器物B
  metonymySubjectDrop?: boolean; // 借代器物充当主语后缺人称主语直连人体动作(如「青竹笠微微一顿……端起茶碗挡住嘴角」)
  hostileCombatActive?: boolean; // 当前是否处于敌我短兵/伏击接触态(敌方节点必须在工作记忆中保活，否则为回合制时间冻结!)
  hostileRefreshed?: boolean; // 本句是否刷新了敌方攻击/压迫/受创动作
  lightingConflict?: boolean; // 同一连续场景内发生无过渡昼夜/晨午光照跳变
  apertureConflict?: boolean; // 同一小容器内出现大空间尺度矛盾(橡皮泥房间)
  isDialogue?: boolean;
  dialogueChars?: number; // 本句台词字数(占据言语工作记忆槽位)
  narrationChars?: number; // 本句引号外叙事字数
  bgEntityHits?: number; // 制度/历史/帮派/地理设定专名负载(背景介绍占据语义工作记忆!)
  cognitiveHits?: number; // 人物内心推演/追忆/因果判断负载(暗想/心知/昔年/原来)
  phantomSceneLoad?: number; // 台词内口头描绘场外另一套空间动作戏(「信使说书」强迫视觉工作区双开副画面！)
  isRecapSummary?: boolean; // 冗余前情复盘转述(如「将方才经过和盘托出」，白占工作区零增量信息)
  hasPhysicalStaging?: boolean;
  isSubInchDetail?: boolean;
  microPhysicsHits?: number;
  sensoryRoots?: string[];
  mentionedCharacters?: string[];
  senses: SensoryVector;
  activeSpills?: string[];
  summary: string;
}

export interface SceneGraphSpec {
  sceneId: string;
  chapterRef: string;
  title: string;
  pov: string;
  lighting: LightingLevel;
  threat: number;
  charCount?: number;
  nodes: SceneNode[];
  spaceEdges: SpaceEdge[];
  spillEdges: SpillEdge[];
  cameraWalk: CameraStep[];
}

export interface CineViolation {
  gate:
    | 'C1_POV_BREACH'
    | 'C2_OPTICAL_OVERREACH'
    | 'C3_TELEPORT_WHIP'
    | 'C4_FOCUS_OR_MEMORY_COLLAPSE'
    | 'C5_STUDIO_BOX'
    | 'C6_SENTENCE_OVERLOAD'
    | 'C7_SYNTACTIC_CUT_SHOCK';
  stepId: string;
  line?: number;
  detail: string;
}

export interface SceneAuditResult {
  sceneId: string;
  chapterRef: string;
  title: string;
  lighting: LightingLevel;
  threat: number;
  coherenceScore: number;
  atmosphereScore: number;
  compositeScore: number;
  v1CompositeScore: number;
  violations: CineViolation[];
  telemetry: {
    paraCount: number;
    stepCount: number;
    containerShifts: number; // 移步换容器次数(旧场景移出为画外)
    apertureMin: number;
    apertureMax: number;
    apertureStd: number; // 镜头大小呼吸幅度
    tunnelCollapseSteps: number; // 视口坍缩为针孔隧道的句数
    sentenceOverloadSteps: number; // 单句总工作区负荷 W_t > 4.3 块或 >=4 节点的过载句数
    camWorkspacePct: number; // 镜头空间通道占读者总工作区比例%
    dlgWorkspacePct: number; // 对话交锋通道占读者总工作区比例%
    bgWorkspacePct: number; // 背景设定/内心推演占读者总工作区比例%
    phantomSceneCost: number; // 台词内口头描绘异地动作戏(信使说书)抢占视觉工作区的累计代价
    maxUnpinnedAbstractChunks: number; // 连续未做空间器物锚定的最大对话+背景累积负荷块数
    spatialBlackoutRate: number; // 房间/环境被对话或背景挤出工作记忆至黑屏蒸发的句步占比%
    hostileFreezeMaxGap: number; // 激战/伏击中敌方在工作记忆里冻结待机的最长句数 (回合制木偶病!)
    coldPopInShocks: number; // 节点遗忘超过窗口后突然无铺垫冒出的惊跳次数
    staticShotPct: number; // 固定镜头步占比%
    dynamicShotPct: number; // 动态镜头(推拉摇移)步占比%
    inFrameFocusShifts: number; // 固定镜头画框内的瞬时焦点切换次数(零缓冲合法瞬移)
    cameraCuts: number; // 跨出当前固定画框的切镜头次数(必须有换行或虚词+主语缓冲)
    syntacticCutShocks: number; // 切镜头却缺主语/缺虚词缓冲的硬切与借代夺主次数
    jumpAdverbPer1k: number; // 「骤然/陡然/忽地」伪剪辑密度
    submergedMassPct: number;
    boundaryFluxPct: number;
    weightedIcebergInfo: number;
    maxOffscreenSilentGap: number;
    avgGeodesicStep: number;
    meanDwell: number;
    stdDwell: number;
    maxFocusDwell: number;
    maxCompanionFreeze: number;
    frozenCompanionName: string;
    sensoryEntropy: number;
    sensoryHabituationRatio: number;
    microPhysicsCount: number;
    cleanWhitespacePct: number;
    condSensorySNR: number;
  };
}

const SCALE_NUM: Record<ShotScaleName, number> = {
  INTERO: 0,
  CU: 1,
  MS: 2,
  LS: 3,
};

// 句级尺度对应的默认视口孔径目标值 (log-meters 标尺: 0.4=特写寸许 .. 3.8=远景港口山河)
const SCALE_APERTURE: Record<ShotScaleName, number> = {
  INTERO: 0.35,
  CU: 0.75,
  MS: 1.9,
  LS: 3.6,
};

const EDGE_WEIGHT: Record<SpaceEdgeKind, number> = {
  contains: 0.65,
  part_of: 0.55,
  interaction: 0.75,
  spatial: 1.0,
  portal: 1.15,
};

const TIER_WEIGHT: Record<1 | 2 | 3, number> = {
  1: 0.35,
  2: 0.75,
  3: 1.25,
};

function std(arr: number[]): number {
  if (arr.length <= 1) return 0;
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((s, x) => s + (x - m) ** 2, 0) / arr.length);
}

function getConditionalWeights(L: LightingLevel, T: number): Required<SensoryVector> {
  if (T >= 2.2) {
    return { vis: 0.9, aud: 1.55, tac: 1.4, olf: 0.65, kin: 1.95 };
  }
  if (L <= 1) {
    return { vis: 0.5, aud: 1.85, tac: 1.65, olf: 1.7, kin: 1.35 };
  }
  if (L === 2 || T >= 1.2) {
    return { vis: 1.0, aud: 1.45, tac: 1.35, olf: 1.2, kin: 1.25 };
  }
  return { vis: 1.0, aud: 1.15, tac: 0.95, olf: 1.05, kin: 0.85 };
}

function computeAllPairsShortestPaths(spec: SceneGraphSpec): Map<string, Map<string, number>> {
  const dist = new Map<string, Map<string, number>>();
  // 所有非静态永久暗场的节点皆可参与移步游走图距离计算
  const walkNodes = spec.nodes.filter((n) => n.nodeKind !== 'offscreen_source');
  const ids = new Set(walkNodes.map((n) => n.id));
  for (const u of walkNodes) {
    const row = new Map<string, number>();
    for (const v of walkNodes) row.set(v.id, u.id === v.id ? 0 : Number.POSITIVE_INFINITY);
    dist.set(u.id, row);
  }
  for (const e of spec.spaceEdges) {
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    const w = EDGE_WEIGHT[e.kind] ?? 1.0;
    const cur = dist.get(e.from)!.get(e.to)!;
    if (w < cur) {
      dist.get(e.from)!.set(e.to, w);
      dist.get(e.to)!.set(e.from, w);
    }
  }
  for (const k of walkNodes) {
    for (const i of walkNodes) {
      const dik = dist.get(i.id)!.get(k.id)!;
      if (!Number.isFinite(dik)) continue;
      for (const j of walkNodes) {
        const dkj = dist.get(k.id)!.get(j.id)!;
        if (dik + dkj < dist.get(i.id)!.get(j.id)!) {
          dist.get(i.id)!.set(j.id, dik + dkj);
        }
      }
    }
  }
  return dist;
}

export function auditSceneGraph(spec: SceneGraphSpec): SceneAuditResult {
  const violations: CineViolation[] = [];
  const nodeMap = new Map(spec.nodes.map((n) => [n.id, n]));
  const spillMap = new Map(spec.spillEdges.map((s) => [s.id, s]));
  const distMap = computeAllPairsShortestPaths(spec);

  // 构建有向邻接表供工作记忆扩散激活 (Spreading Activation)
  // 关键修正 B2：器物/地形 -> 刷新所在房间容器(具象锚定)；但纯报人名说话(character)绝不免费刷新房间容器！
  const neighbors = new Map<string, Array<{ id: string; coupling: number }>>();
  for (const n of spec.nodes) neighbors.set(n.id, []);
  for (const e of spec.spaceEdges) {
    const u = nodeMap.get(e.from);
    const v = nodeMap.get(e.to);
    if (!u || !v) continue;
    if (e.kind === 'contains') {
      // 仅当子节点是具体地形/器物/边界介质时，点亮它才顺带刷新父容器空间感；纯人名不刷新房间！
      if (v.nodeKind !== 'character' && v.nodeKind !== 'body_or_weapon') {
        neighbors.get(v.id)?.push({ id: u.id, coupling: 0.42 });
      }
      if (u.nodeKind !== 'character' && u.nodeKind !== 'body_or_weapon') {
        neighbors.get(u.id)?.push({ id: v.id, coupling: 0.15 });
      }
    } else {
      const c = e.kind === 'part_of' ? 0.32 : 0.18;
      // 人物节点不向环境节点免费输血，防止纯对白刷亮环境
      if (u.nodeKind !== 'character') neighbors.get(u.id)?.push({ id: v.id, coupling: c });
      if (v.nodeKind !== 'character') neighbors.get(v.id)?.push({ id: u.id, coupling: c });
    }
  }

  const steps = spec.cameraWalk;
  const N = Math.max(1, steps.length);

  // === 工作记忆状态缓存 a_t(v) ∈ [0, 1] 与首次登场追踪 ===
  const activation = new Map<string, number>();
  const everActivated = new Set<string>();
  const GAMMA = 0.72; // 记忆衰减率: 4句后 0.72^4=0.27, 5句后 0.19, 7句后 0.10(彻底失焦!)

  // 识别环境/地形/器物/边界节点集 (用于检测房间是否在读者脑海里蒸发成黑屏!)
  const envPropNodeIds = new Set(
    spec.nodes
      .filter(
        (n) =>
          n.plane === 'boundary' ||
          n.nodeKind === 'container' ||
          n.nodeKind === 'terrain' ||
          n.nodeKind === 'prop' ||
          n.nodeKind === 'boundary_medium' ||
          (!n.nodeKind && n.plane === 'in_frame' && !/周衡|沈荇|焦怀远|丹增|祝烈|崔伯谦|郑思肖|阿里木/.test(n.label))
      )
      .map((n) => n.id)
  );

  // 动态容器与视口孔径状态 R_t
  let currentContainer = steps[0]?.activeContainer ?? '';
  let containerShifts = 0;
  const evictedContainers = new Set<string>(); // 因镜头移入新屋而移出画框的旧空间容器！

  const initContainerNode = currentContainer ? nodeMap.get(currentContainer) : undefined;
  let currentAperture =
    initContainerNode?.intrinsicAperture ??
    SCALE_APERTURE[steps[0]?.scale ?? 'MS'] + (steps[0]?.apertureOverrideDelta ?? 0);
  const apertureHistory: number[] = [];
  let tunnelCollapseRun = 0;
  let tunnelCollapseSteps = 0;

  let sentenceOverloadSteps = 0;
  let overloadCostSum = 0;
  let spatialBlackoutSteps = 0;
  let blackoutCostSum = 0;
  let coldPopInShocks = 0;
  let popInCostSum = 0;
  let staticShotSteps = 0;
  let dynamicShotSteps = 0;
  let inFrameFocusShifts = 0;
  let cameraCuts = 0;
  let syntacticCutShocks = 0;
  let syntacticCutCostSum = 0;
  let jumpAdverbCount = 0;
  let freezeClicheCount = 0;
  let curHostileGap = 0;
  let hostileFreezeMaxGap = 0;
  let hostileFreezePenalty = 0;
  let clockOrSpaceConflictPenalty = 0;

  let totalMass = 0;
  let baseOffMass = 0;
  let inCount = 0;
  let boundCount = 0;
  let offCount = 0;
  const presentCompanions: string[] = [];

  for (const n of spec.nodes) {
    totalMass += n.mass;
    if (n.plane === 'off_screen') {
      baseOffMass += n.mass;
      offCount++;
    } else if (n.plane === 'boundary') {
      boundCount++;
    } else {
      inCount++;
      if (
        n.nodeKind === 'character' &&
        !spec.pov.includes(n.label) &&
        !/丹增|阿里木|游通|石祖进|船夫水手|伙计管事|元军官兵|红袍武僧|老僧乡民/.test(n.label)
      ) {
        presentCompanions.push(n.label);
      }
    }
  }

  const comfortDwellLimit = Math.max(2.2, 4.2 - 0.5 * spec.threat);
  const hardDwellLimit = Math.ceil(comfortDwellLimit) + 2;

  let curDwell = 1;
  let maxFocusDwell = 1;
  let curUnpinnedAbstractChunks = 0;
  let maxUnpinnedAbstractChunks = 0;
  let abstractEvictionCostSum = 0;
  let sumCamLoad = 0;
  let sumDlgLoad = 0;
  let sumBgLoad = 0;
  let effCamStepsSum = 0;
  let camDominantSteps = 0;
  let recapRedundancyPenalty = 0;
  let phantomHijackCostSum = 0;
  const dwellRuns: number[] = [];
  let curFocusClusterLen = 1;

  let curOffSilentGap = 0;
  let maxOffscreenSilentGap = 0;
  let curOpaqueOffSilentGap = 0;
  let maxOpaqueOffSilentGap = 0;
  let sceneCutCount = 0;

  const compSeen = new Set<string>();
  const compSilent = new Map<string, number>();
  let maxCompanionFreeze = 0;
  let frozenCompanionName = '';

  let hopCostSum = 0;
  let scaleCostSum = 0;
  let stagCostSum = 0;
  let povBreachPenaltyPoints = 0;
  let opticalPenaltyPoints = 0;
  let geodesicSum = 0;

  const weights = getConditionalWeights(spec.lighting, spec.threat);
  const senseTotals = { vis: 0, aud: 0, tac: 0, olf: 0, kin: 0 };
  const rootFreq = new Map<string, number>();
  let rawRootCount = 0;
  let habituatedRootSum = 0;
  let microPhysicsCount = 0;

  let v1CondGainSum = 0;
  let v3CondGainSum = 0;
  let cleanSteps = 0;
  let fluxSteps = 0;
  let weightedSpillSum = 0;
  const touchedOffNodes = new Set<string>();
  const paras = new Set<number>();

  // 当前固定镜头机位锚点与画框半径 (焦点在画框内瞬移不改变机位；唯有动态运镜或切镜头才更新机位锚点！)
  let frameMountNode = steps[0]?.focusNode ?? '';

  for (let t = 0; t < steps.length; t++) {
    const st = steps[t]!;
    paras.add(st.para);
    const shotKind: ShotMotionKind =
      st.shotKind ??
      (st.bridge === 'eyeline' ||
      st.bridge === 'follow_action' ||
      st.bridge === 'sound_pull' ||
      st.bridge === 'relocate'
        ? 'dynamic'
        : 'static');
    if (shotKind === 'dynamic') dynamicShotSteps++;
    else staticShotSteps++;

    if (st.metonymySubjectDrop) {
      syntacticCutShocks++;
      syntacticCutCostSum += 2.4;
      violations.push({
        gate: 'C7_SYNTACTIC_CUT_SHOCK',
        stepId: st.id,
        line: st.line,
        detail: `切镜头借代缺主语：以衣帽/器物作句首主语却漏写施事人，后半句直连人体动作(${st.summary.slice(0, 32)}…)`,
      });
    }
    if (st.cutSpeedMismatch) {
      syntacticCutShocks++;
      syntacticCutCostSum += 1.6;
      violations.push({
        gate: 'C7_SYNTACTIC_CUT_SHOCK',
        stepId: st.id,
        line: st.line,
        detail: `切镜虚词体感速度错配：高速抢切词(忽见/猛见)挂接静态慢动作，或慢摇词挂接突发急袭(${st.summary.slice(0, 32)}…)`,
      });
    }
    if (st.isSceneCut && t > 0) {
      sceneCutCount++;
      // 显式时空切分(* * * / 十余日后 / 次日)：清空前一场的在场同伴表与工作记忆旧缓存
      compSeen.clear();
      compSilent.clear();
      everActivated.clear();
      for (const [nid, val] of activation.entries()) {
        activation.set(nid, val * 0.1);
      }
      curOffSilentGap = 0;
      curOpaqueOffSilentGap = 0;
      curDwell = 1;
    }
    if (st.hasJumpAdverb) jumpAdverbCount++;
    if (st.hasFreezeCliche) freezeClicheCount++;
    if (st.lightingConflict) {
      clockOrSpaceConflictPenalty += 8;
      violations.push({
        gate: 'C2_OPTICAL_OVERREACH',
        stepId: st.id,
        line: st.line,
        detail: `光照/时钟连续性断裂：同一连续驻留场内无时间转场直接发生晨雾->正午烈日级跳变`,
      });
    }
    if (st.apertureConflict) {
      clockOrSpaceConflictPenalty += 6;
      violations.push({
        gate: 'C3_TELEPORT_WHIP',
        stepId: st.id,
        line: st.line,
        detail: `橡皮泥容器尺度矛盾：小体量空间内出现远距灯影/隐蔽暗柱等超尺度描写`,
      });
    }
    if (st.hostileCombatActive) {
      if (st.hostileRefreshed) {
        curHostileGap = 0;
      } else {
        curHostileGap++;
        if (curHostileGap > hostileFreezeMaxGap) hostileFreezeMaxGap = curHostileGap;
      }
    } else {
      curHostileGap = 0;
    }

    const focusNode = nodeMap.get(st.focusNode);
    if (!focusNode) continue;

    // === A. 容器移步与动态镜头孔径刷新 (港口 -> 封闭屋子缩小，旧户外移出为画外冰山) ===
    const stepContainer = st.activeContainer ?? currentContainer;
    if (stepContainer && currentContainer && stepContainer !== currentContainer) {
      containerShifts++;
      const nextCNode = nodeMap.get(stepContainer);
      // 换入新空间容器时，仅重置在场同伴观察表（只有在新容器内现身的同伴才继续计入同场保活！）
      compSeen.clear();
      compSilent.clear();
      // 仅当进入封闭遮挡容器(屋室/暗舱/暗洞)或显式换场时，旧容器固定景物才被阻隔逐出画框
      if (nextCNode?.isOpaqueContainer) {
        evictedContainers.add(currentContainer);
      }
      const baseAp = nextCNode?.intrinsicAperture ?? 2.0;
      currentAperture = Math.max(0.4, Math.min(4.5, baseAp + (st.apertureOverrideDelta ?? 0)));
      for (const n of spec.nodes) {
        if (n.parentContainer === currentContainer && !n.isMobile) {
          activation.set(n.id, (activation.get(n.id) ?? 0) * 0.25);
        }
      }
      currentContainer = stepContainer;
    } else {
      if (stepContainer && !currentContainer) currentContainer = stepContainer;
      const targetAp = Math.max(
        0.35,
        Math.min(4.5, SCALE_APERTURE[st.scale] + (st.apertureOverrideDelta ?? 0))
      );
      // 文字孔径随当前句子描述平滑缩放刷新
      currentAperture =
        st.apertureOverrideDelta && Math.abs(st.apertureOverrideDelta) >= 0.5
          ? 0.35 * currentAperture + 0.65 * targetAp
          : 0.68 * currentAperture + 0.32 * targetAp;
    }
    apertureHistory.push(currentAperture);

    if (currentAperture < 0.92 && (st.activeSpills?.length ?? 0) === 0) {
      tunnelCollapseRun++;
      if (tunnelCollapseRun > 6) {
        tunnelCollapseSteps++;
      }
    } else {
      tunnelCollapseRun = 0;
    }

    // === B. 读者工作区三通道分时复用与单句总容量锁 (Cowan 4±1 Chunks: W_t = c_cam + c_dlg + c_bg <= 4.3) ===
    // 文字除了镜头表达，还要承担对话交锋(c_dlg)与背景介绍/内心推演(c_bg)，三者共享并竞争同一块读者工作记忆区！
    const litNodes = st.activeNodes !== undefined ? st.activeNodes : [st.focusNode];
    const uniqueLit = [...new Set(litNodes)];
    if (st.isRecapSummary) {
      recapRedundancyPenalty += 4.5;
    }

    const stepSensesL1 =
      (st.senses.vis ?? 0) +
      (st.senses.aud ?? 0) +
      (st.senses.tac ?? 0) +
      (st.senses.olf ?? 0) +
      (st.senses.kin ?? 0);
    const stepMicro = st.microPhysicsHits ?? 0;
    const movedHere = stepContainer !== currentContainer;

    const camLoad =
      0.55 * uniqueLit.length +
      0.28 * stepSensesL1 +
      0.32 * stepMicro +
      (movedHere ? 0.55 : 0);
    const dChars = st.isDialogue ? (st.dialogueChars ?? 22) : 0;
    const dlgLoad = st.isDialogue ? 0.38 + dChars / 28 : 0;
    const pureAbstractNar =
      !st.isDialogue && uniqueLit.length === 0 && (st.narrationChars ?? 0) > 16
        ? (st.narrationChars ?? 0) / 34
        : 0;
    const phantomLoad = st.phantomSceneLoad ?? 0;
    if (phantomLoad > 0) {
      phantomHijackCostSum += 1.35 * phantomLoad;
    }
    const bgLoad =
      0.62 * (st.bgEntityHits ?? 0) +
      0.52 * (st.cognitiveHits ?? 0) +
      0.85 * phantomLoad +
      pureAbstractNar +
      (st.isRecapSummary ? 1.2 : 0);

    const totalWorkspaceLoad = camLoad + dlgLoad + bgLoad;
    sumCamLoad += camLoad;
    sumDlgLoad += dlgLoad;
    sumBgLoad += bgLoad;

    const abstractLoad = dlgLoad + bgLoad;
    const camShareStep =
      abstractLoad < 0.55
        ? 1.0
        : camLoad / Math.max(0.5, totalWorkspaceLoad);
    effCamStepsSum += camShareStep;

    // 检查本句是否有具象环境/器物/边界触碰，或对话中的说话人身位动作铆钉(金庸「重人轻景」人际锁场机制)
    const hasEnvPropPin =
      Boolean(st.hasPhysicalStaging) ||
      (st.activeSpills?.length ?? 0) > 0 ||
      uniqueLit.some((id) => envPropNodeIds.has(id));
    const hasSpeakerActionLatch =
      Boolean(st.isDialogue) && (st.narrationChars ?? 0) >= 8 && uniqueLit.length >= 1;

    if (hasEnvPropPin) {
      curUnpinnedAbstractChunks = 0;
    } else if (hasSpeakerActionLatch) {
      // 说话人身位/神态动作提供半幅空间维系，减缓抽象累积，贴合金庸 15-24 块人际锁场实测分布
      curUnpinnedAbstractChunks = Math.max(0, curUnpinnedAbstractChunks - 0.8) + 0.35 * dlgLoad + bgLoad;
      if (curUnpinnedAbstractChunks > maxUnpinnedAbstractChunks) {
        maxUnpinnedAbstractChunks = curUnpinnedAbstractChunks;
      }
      if (curUnpinnedAbstractChunks > 18.0) {
        abstractEvictionCostSum += 0.11 * (curUnpinnedAbstractChunks - 18.0) ** 1.15;
      }
    } else if (abstractLoad > 0) {
      curUnpinnedAbstractChunks += dlgLoad + 1.3 * bgLoad;
      if (curUnpinnedAbstractChunks > maxUnpinnedAbstractChunks) {
        maxUnpinnedAbstractChunks = curUnpinnedAbstractChunks;
      }
      if (curUnpinnedAbstractChunks > 18.0) {
        abstractEvictionCostSum += 0.11 * (curUnpinnedAbstractChunks - 18.0) ** 1.15;
      }
    }

    // 单句工作区跨模态过载：既塞繁复镜头节点，又塞大段背景设定与长台词，单句撑爆读者 4.3 块工作区！
    if (uniqueLit.length >= 4 || totalWorkspaceLoad > 4.4) {
      sentenceOverloadSteps++;
      const nodeExcess = uniqueLit.length >= 4 ? (uniqueLit.length - 3) * 0.85 : 0;
      const workExcess = totalWorkspaceLoad > 4.4 ? totalWorkspaceLoad - 4.4 : 0;
      const excess = Math.max(nodeExcess, workExcess);
      overloadCostSum += 0.38 * excess ** 1.35;
      if (uniqueLit.length >= 5 || (uniqueLit.length >= 2 && totalWorkspaceLoad >= 5.8)) {
        violations.push({
          gate: 'C6_SENTENCE_OVERLOAD',
          stepId: st.id,
          line: st.line,
          detail:
            uniqueLit.length >= 5
              ? `单句空间节点过载：一句话同时塞入 ${uniqueLit.length} 个独立节点，超出单句成像窗口(上限 3)`
              : `单句工作区跨模态过载：总负荷 ${totalWorkspaceLoad.toFixed(1)} 块(镜头${camLoad.toFixed(1)}+对话${dlgLoad.toFixed(1)}+背景${bgLoad.toFixed(1)})，镜头与背景/台词同句互抢工作记忆`,
        });
      }
    }

    // === C. 负荷驱动的竞争性工作记忆衰减 + 对话场景锁存态 (Scene-Hold during Active Speaker Beats) ===
    // 金庸 509 万字实测：进入带神态身位的对话交锋时，宏观场景自动锁存(焦点落说话人，γ_t >= 0.82)；
    // 唯有零动作干聊长独白或纯抽象背景说明书(bgLoad 高)才会快速将物理空间挤出工作记忆！
    const effDlgDecay = hasSpeakerActionLatch ? 0.035 * dlgLoad : 0.105 * dlgLoad;
    const gammaT = Math.max(
      0.38,
      Math.min(0.92, Math.exp(-(0.08 + effDlgDecay + 0.215 * bgLoad)))
    );

    const prevAct = activation.get(st.focusNode) ?? 0;
    if (
      t >= 5 &&
      uniqueLit.length > 0 &&
      everActivated.has(st.focusNode) &&
      prevAct < 0.08 &&
      st.bridge === 'none' &&
      focusNode.nodeKind !== 'container'
    ) {
      coldPopInShocks++;
      popInCostSum += Math.min(1.6, -0.35 * Math.log(Math.max(0.015, prevAct)));
    }

    // 按本句实际工作区挤占强度 gammaT 衰减旧空间记忆
    for (const [nid, val] of activation.entries()) {
      activation.set(nid, val * gammaT);
    }
    // 点亮本句直接提及的节点 + 沿空间图边扩散微激活相邻容器/器物
    for (const uid of uniqueLit) {
      activation.set(uid, 1.0);
      everActivated.add(uid);
      for (const nb of neighbors.get(uid) ?? []) {
        const curV = activation.get(nb.id) ?? 0;
        activation.set(nb.id, Math.min(1.0, curV + nb.coupling));
      }
    }
    if (st.hasPhysicalStaging && currentContainer) {
      activation.set(currentContainer, Math.max(0.65, activation.get(currentContainer) ?? 0));
    } else if (hasSpeakerActionLatch && currentContainer) {
      activation.set(currentContainer, Math.max(0.32, activation.get(currentContainer) ?? 0));
    }

    // 检测当前时刻读者脑海中是否还有任何「空间环境/器物/边界节点」保持存活 (> 0.18)!
    let maxEnvActivation = 0;
    for (const eid of envPropNodeIds) {
      const a = activation.get(eid) ?? 0;
      if (a > maxEnvActivation) maxEnvActivation = a;
    }
    if (t >= 3 && maxEnvActivation < 0.18 && (st.activeSpills?.length ?? 0) === 0) {
      // 整个物理场景已在读者工作记忆中衰减蒸发成黑屏！（站桩对话 / 白屋失重的物理本质！）
      spatialBlackoutSteps++;
      blackoutCostSum += 0.55 * (0.22 - maxEnvActivation) * 4;
    }

    // === D. 光学、遮挡与动态移出画外门禁 (C1 & C2) ===
    const dynamicallyEvicted =
      !focusNode.isMobile &&
      focusNode.nodeKind !== 'container' &&
      Boolean(focusNode.parentContainer) &&
      evictedContainers.has(focusNode.parentContainer!) &&
      focusNode.parentContainer !== currentContainer &&
      st.bridge !== 'relocate';

    if (focusNode.plane === 'off_screen' || dynamicallyEvicted) {
      violations.push({
        gate: 'C1_POV_BREACH',
        stepId: st.id,
        line: st.line,
        detail: dynamicallyEvicted
          ? `移出场景越界：镜头已移入新空间，却无转场硬拍已移出画框的旧节点「${focusNode.label}」`
          : `单镜头越界穿帮：直接取景画外暗场节点「${focusNode.label}」`,
      });
      povBreachPenaltyPoints += 11;
    } else if (focusNode.occludedFromPov && (st.senses.vis ?? 0) > 0.2) {
      violations.push({
        gate: 'C1_POV_BREACH',
        stepId: st.id,
        line: st.line,
        detail: `遮挡/背向透视穿帮：隔死角或从背后直拍「${focusNode.label}」正面微貌`,
      });
      povBreachPenaltyPoints += 9.5;
    }

    const stepLight = st.lighting ?? spec.lighting;
    const visVal = st.senses.vis ?? 0;
    const positiveVis = st.hasPositiveVisualDetail ?? visVal > 0.25;
    if (stepLight === 0 && positiveVis && st.scale === 'CU') {
      violations.push({
        gate: 'C2_OPTICAL_OVERREACH',
        stepId: st.id,
        line: st.line,
        detail: `光照穿帮：L0 漆黑无光下对「${focusNode.label}」开正视觉特写`,
      });
      opticalPenaltyPoints += 8;
    }
    if (focusNode.distanceFromPov === 'far_10zhang' && st.isSubInchDetail) {
      violations.push({
        gate: 'C2_OPTICAL_OVERREACH',
        stepId: st.id,
        line: st.line,
        detail: `超距微距穿帮：相隔十余丈拍摄毫厘级/袖底遮蔽细节(${st.summary.slice(0, 24)}…)`,
      });
      opticalPenaltyPoints += 7.5;
    }

    // === E. 画外冰山渗入与失忆断流统计 ===
    const curContainerNode = currentContainer ? nodeMap.get(currentContainer) : undefined;
    const inOpaqueRoom = curContainerNode?.isOpaqueContainer ?? true;
    const spills = st.activeSpills ?? [];
    if (spills.length > 0 || focusNode.plane === 'boundary') {
      if (spills.length > 0) {
        fluxSteps++;
        for (const spId of spills) {
          const sp = spillMap.get(spId);
          if (sp) {
            touchedOffNodes.add(sp.fromOffscreen);
            weightedSpillSum += TIER_WEIGHT[sp.infoTier ?? 3];
          } else {
            weightedSpillSum += 0.75;
          }
        }
      }
      curOffSilentGap = 0;
      curOpaqueOffSilentGap = 0;
    } else {
      curOffSilentGap++;
      if (curOffSilentGap > maxOffscreenSilentGap) maxOffscreenSilentGap = curOffSilentGap;
      if (inOpaqueRoom) {
        curOpaqueOffSilentGap++;
        if (curOpaqueOffSilentGap > maxOpaqueOffSilentGap) {
          maxOpaqueOffSilentGap = curOpaqueOffSilentGap;
        }
      }
    }

    // 同场同伴木偶化掉线检测（双端夹逼守恒 [t1, t2]：仅当同一连续容器内 t1 与 t2 均在场、中间长期零刷新才判同场蒸发！杜绝已离场/追忆误判）
    const mentioned = new Set(st.mentionedCharacters ?? []);
    if (focusNode.nodeKind === 'character' && uniqueLit.includes(focusNode.id)) {
      mentioned.add(focusNode.label);
    }
    for (const comp of presentCompanions) {
      if (mentioned.has(comp)) {
        if (compSeen.has(comp)) {
          const gap = compSilent.get(comp) ?? 0;
          if (gap > maxCompanionFreeze) {
            maxCompanionFreeze = gap;
            frozenCompanionName = comp;
          }
        }
        compSeen.add(comp);
        compSilent.set(comp, 0);
      } else if (compSeen.has(comp)) {
        compSilent.set(comp, (compSilent.get(comp) ?? 0) + 1);
      }
    }

    // === F. 条件感官 × 韦伯钝化衰减 × 物理微交互 ===
    const sv = {
      vis: st.senses.vis ?? 0,
      aud: st.senses.aud ?? 0,
      tac: st.senses.tac ?? 0,
      olf: st.senses.olf ?? 0,
      kin: st.senses.kin ?? 0,
    };
    senseTotals.vis += sv.vis;
    senseTotals.aud += sv.aud;
    senseTotals.tac += sv.tac;
    senseTotals.olf += sv.olf;
    senseTotals.kin += sv.kin;

    const microHits = st.microPhysicsHits ?? 0;
    microPhysicsCount += microHits;

    const roots = st.sensoryRoots ?? [];
    let stepHabFactor = 1.0;
    if (roots.length > 0) {
      let stepHabSum = 0;
      for (const r of roots) {
        const k = (rootFreq.get(r) ?? 0) + 1;
        rootFreq.set(r, k);
        const wHab = k ** -0.75;
        rawRootCount++;
        habituatedRootSum += wHab;
        stepHabSum += wHab;
      }
      stepHabFactor = stepHabSum / roots.length;
    }

    const activeModCount =
      (sv.vis > 0.05 ? 1 : 0) +
      (sv.aud > 0.05 ? 1 : 0) +
      (sv.tac > 0.05 ? 1 : 0) +
      (sv.olf > 0.05 ? 1 : 0) +
      (sv.kin > 0.05 ? 1 : 0);
    if (abstractLoad < 0.95) {
      camDominantSteps++;
      if (activeModCount === 0 && microHits === 0) cleanSteps++;
    }

    const stepWeights =
      st.lighting !== undefined && st.lighting !== spec.lighting
        ? getConditionalWeights(st.lighting, spec.threat)
        : weights;
    const dot =
      stepWeights.vis * sv.vis +
      stepWeights.aud * sv.aud +
      stepWeights.tac * sv.tac +
      stepWeights.olf * sv.olf +
      stepWeights.kin * sv.kin;

    let g1 = Math.log(1 + 1.8 * dot);
    if (activeModCount >= 4) g1 *= 0.58;
    v1CondGainSum += g1;

    let g3 = Math.log(1 + 1.75 * dot * stepHabFactor + 0.95 * microHits);
    if (activeModCount >= 4) g3 *= 0.58;
    if (stepLight <= 1 && sv.vis >= 0.75 && sv.aud + sv.tac + sv.kin + microHits === 0) {
      g3 *= 0.5;
    }
    v3CondGainSum += g3;

    // === G. 图测地转移与驻留阻尼 (显式时空切分点不计连续镜头跳切) ===
    if (t >= 1 && !st.isSceneCut) {
      const prev = steps[t - 1]!;
      const prevNode = nodeMap.get(prev.focusNode);

      if (st.focusNode === prev.focusNode) {
        curFocusClusterLen++;
      } else {
        dwellRuns.push(curFocusClusterLen);
        curFocusClusterLen = 1;
      }

      if (prevNode && prevNode.plane !== 'off_screen' && focusNode.plane !== 'off_screen') {
        const dFromPrevFocus = distMap.get(prev.focusNode)?.get(st.focusNode) ?? 2.8;
        const effD = Number.isFinite(dFromPrevFocus) ? dFromPrevFocus : 2.8;
        geodesicSum += effD;

        // 计算目标节点是否仍在当前固定镜头的可见画框半径 r_frame(R_{t-1}) 内：
        // 同容器内两节点经父容器相连测地距离为 0.65+0.65=1.30：
        // - 中景/远景固定画框(R>=1.55 => r_frame>=1.36>1.30)：同屋对坐人物与桌案器物共存一框，焦点可瞬时切换零摩擦！
        // - 特写窄画框(R<1.45 => r_frame<1.30)或跨子空间(d>1.36)：目标落在当前窄画框之外，必须摇动态镜头或缓冲切镜头！
        const prevAp = apertureHistory[Math.max(0, apertureHistory.length - 2)] ?? currentAperture;
        const frameRadius = 0.55 + 0.52 * prevAp;
        const dFromMount = frameMountNode
          ? (distMap.get(frameMountNode)?.get(st.focusNode) ?? effD)
          : effD;
        const dz = Math.abs(SCALE_NUM[st.scale] - SCALE_NUM[prev.scale]);

        const isFocusShiftInsideFixedFrame =
          shotKind === 'static' &&
          dFromMount <= frameRadius &&
          dz <= 1 &&
          st.activeContainer === prev.activeContainer &&
          !st.isCrossAgentBareCut &&
          !st.metonymySubjectDrop;

        if (st.focusNode !== prev.focusNode && uniqueLit.length > 0) {
          if (isFocusShiftInsideFixedFrame) {
            // 情形 1：固定镜头不动，仅画框内焦点瞬移 -> 零缓冲摩擦！
            inFrameFocusShifts++;
          } else if (shotKind === 'dynamic') {
            // 情形 2：动态镜头(推/拉/摇/移跟) -> 连续轨迹平滑移动机位锚点
            frameMountNode = st.focusNode;
            if (effD > 1.0) hopCostSum += 0.18 * (effD - 1.0);
          } else {
            // 情形 3：跨出当前画框的固定镜头切换(正反打/切新机位) -> 镜头变化必须有缓冲(换行 或 虚词+显式主语)！
            cameraCuts++;
            frameMountNode = st.focusNode;
            const hasParagraphBuffer = st.para !== prev.para;
            const isUnbufferedInPara =
              !hasParagraphBuffer &&
              Boolean(
                st.isCrossAgentBareCut ||
                  st.metonymySubjectDrop ||
                  (!st.hasSyntacticCutCushion && dz >= 2)
              );

            if (isUnbufferedInPara) {
              hopCostSum += (Math.max(1.2, effD) - 0.8) ** 2;
              if (!st.metonymySubjectDrop) {
                syntacticCutShocks++;
                syntacticCutCostSum += 1.8;
                violations.push({
                  gate: 'C7_SYNTACTIC_CUT_SHOCK',
                  stepId: st.id,
                  line: st.line,
                  detail: `跨画框切镜头缺缓冲：固定镜头从「${prevNode.label}」硬切至框外「${focusNode.label}」，同段内缺换行或「却见/只见/闻言+主语」缓冲(${st.summary.slice(0, 30)}…)`,
                });
              }
            } else if (st.bridge === 'none' && !hasParagraphBuffer && effD >= 2.4) {
              hopCostSum += (effD - 1.0) ** 2;
              violations.push({
                gate: 'C3_TELEPORT_WHIP',
                stepId: st.id,
                line: st.line,
                detail: `无桥空间硬跳切：「${prevNode.label}」->「${focusNode.label}」(d_G=${effD.toFixed(2)})`,
              });
            } else {
              hopCostSum += 0.22 * Math.max(0, effD - 1.0);
            }
          }
        }

        if (dz >= 2) {
          if (shotKind === 'static' && st.para === prev.para && !st.hasSyntacticCutCushion) {
            scaleCostSum += (dz - 1) ** 2;
          } else {
            scaleCostSum += 0.16 * (dz - 1);
          }
        }

        if (
          uniqueLit.length > 0 &&
          st.focusNode === prev.focusNode &&
          st.scale === prev.scale &&
          spills.length === 0
        ) {
          curDwell++;
          if (curDwell > maxFocusDwell) maxFocusDwell = curDwell;
          if (curDwell > comfortDwellLimit) {
            stagCostSum += (curDwell - comfortDwellLimit) ** 1.5;
          }
          if (curDwell === hardDwellLimit) {
            violations.push({
              gate: 'C4_FOCUS_OR_MEMORY_COLLAPSE',
              stepId: st.id,
              line: st.line,
              detail: `焦点焊死僵化：连续 >=${curDwell} 句死锁「${focusNode.label}(${st.scale})」`,
            });
          }
        } else if (uniqueLit.length > 0) {
          curDwell = 1;
        }
      }
    }
  }
  dwellRuns.push(curFocusClusterLen);

  // 动态移出画框的旧容器同样贡献水下冰山质量！
  let evictedMass = 0;
  for (const cid of evictedContainers) {
    evictedMass += nodeMap.get(cid)?.mass ?? 3;
  }
  const effectiveOffMass = baseOffMass + evictedMass;
  const effectiveTotalMass = totalMass + evictedMass;
  const submergedMassPct =
    effectiveTotalMass > 0 ? (effectiveOffMass * 100) / effectiveTotalMass : 0;

  const abstractSharePre = (sumDlgLoad + sumBgLoad) / Math.max(1e-6, sumCamLoad + sumDlgLoad + sumBgLoad);
  if (maxUnpinnedAbstractChunks >= 36.0) {
    violations.push({
      gate: 'C4_FOCUS_OR_MEMORY_COLLAPSE',
      stepId: 'WORKSPACE_ABSTRACT_EVICTION',
      detail: `工作区被对话/背景连续霸占：累积 ${maxUnpinnedAbstractChunks.toFixed(1)} 块抽象言语负荷未插入任何器物/身位锚点，物理场景被挤出读者工作区`,
    });
  }
  const spatialBlackoutRate = (spatialBlackoutSteps * 100) / N;
  if (spatialBlackoutRate > 55) {
    violations.push({
      gate: 'C4_FOCUS_OR_MEMORY_COLLAPSE',
      stepId: 'WORKING_MEMORY_BLACKOUT',
      detail: `工作记忆空间蒸发：全节 ${spatialBlackoutRate.toFixed(1)}% 的句步中房间/环境已衰减跌破焦点窗口(退化为悬空站桩对话或白屋)`,
    });
  }
  let companionFreezePenalty = 0;
  if (maxCompanionFreeze >= 32) {
    companionFreezePenalty = Math.min(8, 2.5 + (maxCompanionFreeze - 32) * 0.18);
    violations.push({
      gate: 'C4_FOCUS_OR_MEMORY_COLLAPSE',
      stepId: 'COMPANION_EVICTED',
      detail: `同场同伴被遗忘出焦点窗口：「${frozenCompanionName}」在场却连续 ${maxCompanionFreeze} 句未刷新沦为空气`,
    });
  }
  if (N >= 45 && effectiveOffMass === 0 && fluxSteps === 0 && abstractSharePre > 0.76) {
    violations.push({
      gate: 'C5_STUDIO_BOX',
      stepId: 'SCENE_GLOBAL',
      detail: `摄影棚封闭盒子戏：长篇封闭高对话场(${N}句)外无任何暗场质量或边界渗入信号`,
    });
  }

  const denom = Math.max(1, N - 1);
  const avgGeo = geodesicSum / denom;

  // 镜头节拍与孔径呼吸评估
  const meanDwell = dwellRuns.reduce((a, b) => a + b, 0) / Math.max(1, dwellRuns.length);
  const stdDwell = std(dwellRuns);
  let cadenceFactor = 1.0;
  if (N >= 14 && meanDwell < 1.18 && stdDwell < 0.38) {
    cadenceFactor = 0.9; // 全场等步碎切缺乏凝视重音
  }

  // 激战/伏击中敌方在工作记忆中蒸发冻结 (回合制时间暂停病!)
  if (hostileFreezeMaxGap >= 9) {
    hostileFreezePenalty = Math.min(14, 4.0 + (hostileFreezeMaxGap - 9) * 0.85);
    violations.push({
      gate: 'C4_FOCUS_OR_MEMORY_COLLAPSE',
      stepId: 'HOSTILE_TIME_FREEZE',
      detail: `战场敌方时间冻结：交战/伏击态下敌方威胁节点连续 ${hostileFreezeMaxGap} 句失去刷新，原地木偶般等待主角亮相/聊天/抒情`,
    });
  }

  // 「骤然/陡然」伪剪辑副词(金庸509万字实测仅 0.047/千字，红线 0.30/千字) + 「静了半息/死寂」定格套话惩罚
  const estChars = spec.charCount ?? N * 42;
  const jumpPer1k = (jumpAdverbCount * 1000) / Math.max(300, estChars);
  const jumpClichéPenalty =
    (jumpPer1k > 0.3 ? Math.min(10, (jumpPer1k - 0.3) * 4.5) : 0) +
    (freezeClicheCount >= 2 ? Math.min(5, (freezeClicheCount - 1) * 1.8) : 0);

  // 视口针孔隧道坍缩惩罚 + 单节过多碎场跳切惩罚 (如一节内硬塞 >=3 段跨时空碎场)
  const tunnelPenalty = (tunnelCollapseSteps / N) * 18;
  const multiSceneChopPenalty = sceneCutCount >= 2 ? (sceneCutCount - 1) * 4.0 : 0;

  // 读者总工作区三通道占比 (Cam% / Dlg% / Bg%) 与霸占失衡惩罚
  // 金庸 509 万字实测稳态为 Cam 31% (P25=23.4%) / Dlg 53% / Bg 16%；仅当抽象占比 >78% (Cam <22%) 才滑向纯口述讲堂
  const totalWorkSum = Math.max(1e-6, sumCamLoad + sumDlgLoad + sumBgLoad);
  const camShare = sumCamLoad / totalWorkSum;
  const dlgShare = sumDlgLoad / totalWorkSum;
  const bgShare = sumBgLoad / totalWorkSum;
  const abstractShare = dlgShare + bgShare;
  const workspaceMonopolyPenalty =
    abstractShare > 0.78 ? Math.min(14, (abstractShare - 0.78) * 58) : 0;

  // v1 对照连贯度
  const v1Coh = 100 * Math.exp(-(0.7 * hopCostSum + 0.6 * scaleCostSum + 0.85 * stagCostSum) / denom);

  // v6 连贯度 = 空间测地平滑 × 人际锁场工作记忆保活 × 分时复用约束 - 穿帮/敌方冻结/骤然瘾/复盘冗余/副场景抢占
  const v3Friction =
    (0.68 * hopCostSum +
      0.55 * scaleCostSum +
      0.85 * stagCostSum +
      0.55 * blackoutCostSum +
      0.6 * abstractEvictionCostSum +
      0.8 * phantomHijackCostSum +
      0.75 * overloadCostSum +
      0.55 * popInCostSum +
      0.7 * syntacticCutCostSum) /
    denom;
  const rawV3Coh = 100 * Math.exp(-v3Friction) * cadenceFactor;
  const coherenceScore = Math.max(
    5,
    Math.round(
      (rawV3Coh -
        povBreachPenaltyPoints -
        opticalPenaltyPoints -
        companionFreezePenalty -
        hostileFreezePenalty -
        clockOrSpaceConflictPenalty -
        jumpClichéPenalty -
        tunnelPenalty -
        multiSceneChopPenalty -
        recapRedundancyPenalty -
        workspaceMonopolyPenalty) *
        10
    ) / 10
  );

  // 五感熵与白描留白（白描率仅在镜头主导步上统计，不因合理对话句而误判镜头寡淡）
  const arr = [senseTotals.vis, senseTotals.aud, senseTotals.tac, senseTotals.olf, senseTotals.kin];
  const sumSense = arr.reduce((a, b) => a + b, 0);
  let H = 0;
  if (sumSense > 0) {
    for (const v of arr) {
      if (v > 0) {
        const p = v / sumSense;
        H -= p * Math.log(p);
      }
    }
  }
  const normEntropy = H / Math.log(5);

  const cleanPct = cleanSteps / Math.max(1, camDominantSteps);
  let whitespaceBand = 1.0;
  if (cleanPct < 0.08) whitespaceBand = 0.84 + (cleanPct / 0.08) * 0.16;
  else if (cleanPct > 0.62) whitespaceBand = Math.max(0.62, 1.0 - (cleanPct - 0.62) * 1.1);

  const boundaryFlux = fluxSteps / N;
  const offCoverage = offCount > 0 ? Math.min(1, touchedOffNodes.size / offCount) : fluxSteps > 0 ? 0.7 : 0;

  // v1 对照气氛度
  const v1S = Math.min(1.0, 1 - Math.exp(-1.75 * (v1CondGainSum / N)));
  const v1H = Math.min(1.0, 0.38 + 0.78 * normEntropy) * whitespaceBand;
  const v1Ice =
    effectiveOffMass > 0 && fluxSteps > 0
      ? boundaryFlux >= 0.1
        ? 1.04
        : 0.82 + (boundaryFlux / 0.1) * 0.18
      : 0.68;
  const v1Atm = Math.min(100, 100 * v1S * v1H * v1Ice);
  const v1CompositeScore = Math.round((0.5 * v1Coh + 0.5 * v1Atm) * 10) / 10;

  // 分时复用归一化气氛度：相机只对分配给它的有效工作区步数 effCamSteps 负责！
  // (保底 0.25*N 对齐金庸实测 P25 镜头占比 23.4%；仅当抽象占比 > 78% 即纯讲堂时乘工作区失衡衰减)
  const habRatio = rawRootCount > 0 ? habituatedRootSum / rawRootCount : 1.0;
  const repetitionFatigueFactor = habRatio < 0.65 ? 0.8 + (habRatio / 0.65) * 0.2 : 1.0;

  const apStd = std(apertureHistory);
  const apertureBreathFactor =
    apStd >= 0.32 ? 1.03 : 0.9 + (apStd / 0.32) * 0.1;

  const effCamBudget = Math.max(0.25 * N, effCamStepsSum);
  const avgV3SNR = v3CondGainSum / effCamBudget;
  const workspaceAtmBalance =
    abstractShare > 0.78 ? Math.max(0.68, 1.0 - (abstractShare - 0.78) * 1.4) : 1.0;
  // 若台词大量用「信使说书」口头播报场外动作戏，直接冲淡主场景沉浸感
  const phantomAtmDilution = Math.exp(-0.045 * phantomHijackCostSum);
  const v3S =
    Math.min(1.0, 1 - Math.exp(-1.85 * avgV3SNR)) *
    repetitionFatigueFactor *
    workspaceAtmBalance *
    phantomAtmDilution;
  const v3H = Math.min(1.0, 0.38 + 0.78 * normEntropy) * whitespaceBand * apertureBreathFactor;

  // 画外冰山共振（金庸 v6 校准）：
  // 画外风雪/马蹄/暗杀信号属于悬念景深加分项(0.95..1.08)，不强制每 2500 字打卡窗外声响(无画外渗入时取中性基线 0.86，唯纯讲堂封闭盒降至 0.68)。
  const weightedFluxDensity = weightedSpillSum / N;
  const opaqueAmnesia =
    maxOpaqueOffSilentGap > 42
      ? Math.exp(-0.012 * (maxOpaqueOffSilentGap - 42))
      : 1.0;
  const openAmnesia =
    maxOpaqueOffSilentGap <= 42 && N >= 35 && maxOffscreenSilentGap > 55
      ? Math.exp(-0.006 * (maxOffscreenSilentGap - 55))
      : 1.0;
  const amnesiaDecay = opaqueAmnesia * openAmnesia;

  let v3Iceberg = abstractShare > 0.78 ? 0.68 : evictedMass > 0 ? 0.9 : 0.86;
  if (effectiveOffMass > 0 && fluxSteps > 0) {
    const subMassFit =
      submergedMassPct >= 10 && submergedMassPct <= 80
        ? 1.0
        : Math.max(0.9, 1.0 - Math.abs(submergedMassPct - 38) / 140);
    const infoFit =
      weightedFluxDensity >= 0.03 && weightedFluxDensity <= 0.45
        ? 1.0 + Math.min(0.08, weightedFluxDensity * 0.45)
        : weightedFluxDensity < 0.03
          ? 0.9 + (weightedFluxDensity / 0.03) * 0.1
          : Math.max(0.88, 1.08 - (weightedFluxDensity - 0.45) * 0.45);
    v3Iceberg = Math.max(0.86, subMassFit * infoFit * (0.94 + 0.06 * offCoverage) * amnesiaDecay);
  }

  const atmosphereScore = Math.min(100, Math.round(100 * v3S * v3H * v3Iceberg * 10) / 10);
  const compositeScore = Math.round((0.5 * coherenceScore + 0.5 * atmosphereScore) * 10) / 10;

  return {
    sceneId: spec.sceneId,
    chapterRef: spec.chapterRef,
    title: spec.title,
    lighting: spec.lighting,
    threat: spec.threat,
    coherenceScore,
    atmosphereScore,
    compositeScore,
    v1CompositeScore,
    violations,
    telemetry: {
      paraCount: paras.size,
      stepCount: steps.length,
      containerShifts,
      apertureMin: Math.round(Math.min(...apertureHistory) * 100) / 100,
      apertureMax: Math.round(Math.max(...apertureHistory) * 100) / 100,
      apertureStd: Math.round(apStd * 100) / 100,
      tunnelCollapseSteps,
      sentenceOverloadSteps,
      camWorkspacePct: Math.round(camShare * 1000) / 10,
      dlgWorkspacePct: Math.round(dlgShare * 1000) / 10,
      bgWorkspacePct: Math.round(bgShare * 1000) / 10,
      phantomSceneCost: Math.round(phantomHijackCostSum * 100) / 100,
      maxUnpinnedAbstractChunks: Math.round(maxUnpinnedAbstractChunks * 10) / 10,
      spatialBlackoutRate: Math.round(spatialBlackoutRate * 10) / 10,
      hostileFreezeMaxGap,
      coldPopInShocks,
      staticShotPct: Math.round((staticShotSteps * 1000) / N) / 10,
      dynamicShotPct: Math.round((dynamicShotSteps * 1000) / N) / 10,
      inFrameFocusShifts,
      cameraCuts,
      syntacticCutShocks,
      jumpAdverbPer1k: Math.round(jumpPer1k * 100) / 100,
      submergedMassPct: Math.round(submergedMassPct * 10) / 10,
      boundaryFluxPct: Math.round(boundaryFlux * 1000) / 10,
      weightedIcebergInfo: Math.round(weightedFluxDensity * 1000) / 1000,
      maxOffscreenSilentGap,
      avgGeodesicStep: Math.round(avgGeo * 100) / 100,
      meanDwell: Math.round(meanDwell * 100) / 100,
      stdDwell: Math.round(stdDwell * 100) / 100,
      maxFocusDwell,
      maxCompanionFreeze,
      frozenCompanionName,
      sensoryEntropy: Math.round(normEntropy * 1000) / 1000,
      sensoryHabituationRatio: Math.round(habRatio * 1000) / 1000,
      microPhysicsCount,
      cleanWhitespacePct: Math.round(cleanPct * 1000) / 10,
      condSensorySNR: Math.round(avgV3SNR * 1000) / 1000,
    },
  };
}

function collectSceneJsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...collectSceneJsonFiles(full));
    else if (entry.endsWith('.scene.json')) out.push(full);
  }
  return out.sort();
}

function printResult(res: SceneAuditResult) {
  const t = res.telemetry;
  console.log(`\n[${res.sceneId}] ${res.title} (L${res.lighting}/T${res.threat.toFixed(1)})`);
  console.log(
    `  得分面板 : v3综合=${res.compositeScore}/100 (v1旧分=${res.v1CompositeScore}) | 连贯视口 C=${res.coherenceScore} | 气氛冰山 A=${res.atmosphereScore} | 违规=${res.violations.length}`
  );
  console.log(
    `  工作区配比: 镜头Cam=${t.camWorkspacePct}% | 对话Dlg=${t.dlgWorkspacePct}% | 背景心智Bg=${t.bgWorkspacePct}% | 最大未锚定抽象块=${t.maxUnpinnedAbstractChunks} | 单句过载=${t.sentenceOverloadSteps}句`
  );
  console.log(
    `  镜头运镜 : 固定镜头=${t.staticShotPct}% | 动态镜头=${t.dynamicShotPct}% | 框内瞬时切焦点=${t.inFrameFocusShifts}次 | 跨框切镜=${t.cameraCuts}次(无缓冲硬切=${t.syntacticCutShocks}次)`
  );
  console.log(
    `  视口记忆 : 容器移步=${t.containerShifts}次 | 孔径R_t=[${t.apertureMin}..${t.apertureMax}](σ=${t.apertureStd}) | 空间记忆黑屏率=${t.spatialBlackoutRate}% | 冷惊跳=${t.coldPopInShocks}次 | 伪跳词=${t.jumpAdverbPer1k}/k`
  );
  console.log(
    `  空间冰山 : 水下质量=${t.submergedMassPct}% | 画外渗入=${t.boundaryFluxPct}%(加权信息=${t.weightedIcebergInfo}, 最大断流=${t.maxOffscreenSilentGap}句) | 同伴掉线=${t.maxCompanionFreeze}句${t.frozenCompanionName ? `(${t.frozenCompanionName})` : ''}`
  );
  console.log(
    `  感官质感 : 条件SNR=${t.condSensorySNR} | 五感熵H=${t.sensoryEntropy} | 钝化保留=${(t.sensoryHabituationRatio * 100).toFixed(0)}% | 物理微交互=${t.microPhysicsCount}处 | 留白=${t.cleanWhitespacePct}%`
  );
  for (const v of res.violations.slice(0, 5)) {
    console.log(`  ❌ [${v.gate} @ ${v.stepId}${v.line ? `:L${v.line}` : ''}] ${v.detail}`);
  }
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const args = process.argv.slice(2);
  const fileArgs = args.filter((a) => !a.startsWith('--'));
  const sgDir = join(root, 'wiki', 'state', 'scene-graphs');
  const files =
    fileArgs.length > 0
      ? fileArgs.map((f) => resolve(root, f))
      : collectSceneJsonFiles(sgDir).filter((f) => !f.includes('/vol1-ch01-06/'));

  console.log('=== 《河岳正气歌》v3.0 文字动态视口 × 空间冰山图量化引擎 ===');
  let totalOver = 0;
  for (const full of files) {
    const spec = JSON.parse(readFileSync(full, 'utf8')) as SceneGraphSpec;
    const res = auditSceneGraph(spec);
    totalOver += res.violations.length;
    printResult(res);
  }
  console.log(`\nSUMMARY: SCENES=${files.length} | CINE_OVER=${totalOver}`);
}
