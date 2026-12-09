#!/usr/bin/env bun
/**
 * 《河岳正气歌》开放宇宙双态因果图状态机与游戏化宏观节奏审计引擎
 * (Open-Universe Dual-State Narrative DAG & Game-Pacing Telemetry Engine)
 *
 * 核心编程模型：
 *   1. 开放宇宙边界图 G_U = V_SD(神雕上游源) ∪ V_pre(前史暗源) ∪ V_story(正文50回) ∪ V_YT(倚天下游汇)
 *      - 既测算跨《神雕》→《河岳》→《倚天》百年武林介数(赋予N19等克制彩蛋真实拓扑权重)，
 *      - 又严格卡死本书内部平均度数 d_int <= 5.8，防止内部人物近亲繁殖造成「小世界坍缩」。
 *   2. 双态时间轴 (Ω_t × V_t)：
 *      - 客观世界状态 Ω_t(v): t=0 时所有前史 P1..P8 与神雕源点 SD1..SD4 均已 OCCURRED，暗中向台前投射冲击力 A_t(p)；
 *      - 读者战争迷雾 V_t(p) ∈ [0, 1]: 随揭露算子 ΔV 从全黑(0)→冰山残影(shadow)→罗生门偏见(partial)→真相大白(1.0)；
 *      - 悬念势能 Φ(t) = Σ_p A_t(p) * (1 - V_t(p))。
 *   3. 七大游戏进度节奏闸门 (G1..G7):
 *      - G1 前置因果依赖锁 (PREREQ_OVER == 0)
 *      - G2 并发任务栏带宽 (QUEST_LOAD: 起势 2..8 / 中盘 5..12 / 完结 Ch50 == 0)
 *      - G3 挂起支线冷却上限 (STALE_TTL <= 18 回，防跨30回机械降神)
 *      - G4 战争迷雾与四册剥笋阶梯 (先见果后揭因、单回防灌水泄底、100%完结曝光防作者脑补遗漏)
 *      - G5 单回推进净吞吐与三回填坑率 (防纯水回与只挖不填)
 *      - G6 张力波形一张一弛呼吸律 (防连续>=3回Boss战审美疲劳、防连续>=3回低压平淡、每册σ>=1.15)
 *      - G7 开放宇宙纵深与反小世界坍缩门 (4.4 <= d_int <= 5.8, |E_boundary| >= 12)
 *
 * 用法：
 *   bun scripts/audit-plot-state.ts                  # 查看当前写作存档点(currentChapter)状态面板 + 全50回闸门体检
 *   bun scripts/audit-plot-state.ts --at 7           # 查看任意第 t 回游戏存档快照与解锁前沿(Quest Frontier)
 *   bun scripts/audit-plot-state.ts --simulate       # 输出全 50 回逐回状态机遥测曲线与七闸门报告
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface UniverseAnchor {
  id: string;
  era: 'shendiao_upstream' | 'yitian_downstream';
  year: number;
  label: string;
}

interface PlotNode {
  id: string;
  chapter: number;
  status: 'backstory' | 'occurred' | 'planned';
  intensity: number;
  quests: string[];
  coreMutations: string[];
  label: string;
}

interface PlotEdge {
  from: string;
  to: string;
  weight: number;
  reason: string;
}

interface ExposureStep {
  atNode: string;
  delta: number;
  mode: 'shadow' | 'partial' | 'illumination';
  note: string;
}

interface PreStoryExposure {
  preNode: string;
  isCoreConspiracy: boolean;
  steps: ExposureStep[];
}

interface PlotGraphSpec {
  version: string;
  title: string;
  currentChapter: number;
  thresholds: {
    prereqViolationsMax: number;
    activeQuestsWindow: {
      rampUpCh1To4: [number, number];
      midgameCh5To43: [number, number];
      endgameCh50Exact: number;
    };
    questStalenessMaxChapters: number;
    questStalenessWarnChapters: number;
    mysteryCorridorsPct: {
      vol1_ch10: [number, number];
      vol2_ch20: [number, number];
      vol3_ch30: [number, number];
      vol4_ch40: [number, number];
      vol5_ch50: [number, number];
    };
    minChapterTurnover: number;
    min3ChapResolvedEdges: number;
    maxConsecutiveHighPeakChapters: number;
    highPeakThreshold: number;
    maxConsecutiveLowValleyChapters: number;
    lowValleyThreshold: number;
    minVolumeIntensityStd: number;
    preStoryFogRules: {
      vol1CoreConspiracyMaxVis: number;
      maxSingleChapterVisJumpVol1To3: number;
      requireCausalHitBeforeMajorReveal: boolean;
      majorRevealThreshold: number;
      maxFogStallChaptersAfterFirstShadow: number;
      finalCompletenessExact: number;
    };
    antiSmallWorldBounds: {
      internalAvgDegreeRange: [number, number];
      minUniverseBoundaryEdges: number;
    };
    icebergHorizonRules: {
      tier2VisibilityWindow: [number, number];
      tier2MaxSingleClueDelta: number;
      tier2MinClueCount: number;
      protagonistKnowledgeMustBeZero: boolean;
      minFinalUniverseSubmergedPct: number;
      minPeerRelayTrialDifficulty?: number;
    };
  };
  carrierLifecycles: {
    name: string;
    deathOrPermanentExitCh: number;
    canonFirewall?: boolean;
    isOriginalRelayB?: boolean;
  }[];
  questSubmergedWindows: {
    questId: string;
    fromCh: number;
    toCh: number;
    offstageCarriers: string[];
    reason: string;
  }[];
  backstageNodes: {
    id: string;
    chapter: number;
    questId?: string;
    horizonId?: string;
    carriers: string[];
    upstreamFrom: string[];
    projectsToOnstage: string[];
    onstageTrace: string;
    label: string;
  }[];
  horizonAchievements: {
    id: string;
    name: string;
    knowledgeClique: string[];
    onStageExitChapter: number;
    protagonistKnows: boolean;
    submergedTruth: string;
    clues: {
      atNode: string;
      delta: number;
      channel?: 'peer_relay_B' | 'folk_broadcast';
      relayMasterB?: string;
      trialDifficulty?: number;
      unlockTrial?: string;
      note: string;
    }[];
  }[];
  universeAnchors: UniverseAnchor[];
  quests: { id: string; name: string; tier: 'main' | 'sub' }[];
  mysteryShards: { id: string; weight: number; revealNode: string; desc: string }[];
  preStoryExposures: PreStoryExposure[];
  nodes: PlotNode[];
  edges: PlotEdge[];
}

export interface GateViolation {
  gate:
    | 'G1_PREREQ'
    | 'G2_QUEST_LOAD'
    | 'G3_STALE_TTL'
    | 'G4_FOG_MYSTERY'
    | 'G5_TURNOVER'
    | 'G6_WAVE'
    | 'G7_UNIVERSE'
    | 'G8_ICEBERG'
    | 'G9_CARRIER_LOCK'
    | 'G10_BACKSTAGE_PLANE';
  chapter: number;
  detail: string;
}

function std(vals: number[]): number {
  if (vals.length === 0) return 0;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
}

export function loadPlotGraph(repoRoot = resolve(import.meta.dir, '..')): PlotGraphSpec {
  const p = resolve(repoRoot, 'wiki/state/plot-graph.json');
  return JSON.parse(readFileSync(p, 'utf8')) as PlotGraphSpec;
}

export function runPlotStateAudit(spec: PlotGraphSpec) {
  const violations: GateViolation[] = [];
  const warnings: string[] = [];

  const anchorMap = new Map(spec.universeAnchors.map((a) => [a.id, a]));
  const nodeMap = new Map(spec.nodes.map((n) => [n.id, n]));
  const preNodes = spec.nodes.filter((n) => n.chapter <= 0);
  const storyNodes = spec.nodes.filter((n) => n.chapter >= 1);

  // Build adjacency lists (internal vs universe-wide)
  const inEdges = new Map<string, PlotEdge[]>();
  const outEdges = new Map<string, PlotEdge[]>();
  let internalEdgeCount = 0;
  let boundaryEdgeCount = 0;

  for (const e of spec.edges) {
    const fromKnown = nodeMap.has(e.from) || anchorMap.has(e.from);
    const toKnown = nodeMap.has(e.to) || anchorMap.has(e.to);
    if (!fromKnown || !toKnown) {
      violations.push({
        gate: 'G1_PREREQ',
        chapter: 0,
        detail: `未定义节点边: ${e.from} -> ${e.to}`,
      });
      continue;
    }
    if (!outEdges.has(e.from)) outEdges.set(e.from, []);
    if (!inEdges.has(e.to)) inEdges.set(e.to, []);
    outEdges.get(e.from)!.push(e);
    inEdges.get(e.to)!.push(e);

    if (anchorMap.has(e.from) || anchorMap.has(e.to)) {
      boundaryEdgeCount++;
    } else {
      internalEdgeCount++;
    }
  }

  // G7: Anti-Small-World & Universe Boundary Audit
  const internalNodeCount = spec.nodes.length;
  const internalAvgDeg = (2 * internalEdgeCount) / internalNodeCount;
  const [minDeg, maxDeg] = spec.thresholds.antiSmallWorldBounds.internalAvgDegreeRange;
  if (internalAvgDeg < minDeg || internalAvgDeg > maxDeg) {
    violations.push({
      gate: 'G7_UNIVERSE',
      chapter: 0,
      detail: `内部平均因果度 d_int=${internalAvgDeg.toFixed(2)} 超出防小世界坍缩安全带 [${minDeg}, ${maxDeg}]`,
    });
  }
  if (boundaryEdgeCount < spec.thresholds.antiSmallWorldBounds.minUniverseBoundaryEdges) {
    violations.push({
      gate: 'G7_UNIVERSE',
      chapter: 0,
      detail: `开放宇宙边界边数 |E_boundary|=${boundaryEdgeCount} < ${spec.thresholds.antiSmallWorldBounds.minUniverseBoundaryEdges}`,
    });
  }

  // Compute Universe Cross-Era Centrality (SD1..SD4 -> YT1..YT4 paths)
  const sdIds = spec.universeAnchors.filter((a) => a.era === 'shendiao_upstream').map((a) => a.id);
  const ytIds = spec.universeAnchors.filter((a) => a.era === 'yitian_downstream').map((a) => a.id);
  const allUniverseIds = [
    ...sdIds,
    ...spec.nodes.slice().sort((a, b) => a.chapter - b.chapter).map((n) => n.id),
    ...ytIds,
  ];
  const pathsFromSD = new Map<string, number>();
  for (const id of sdIds) pathsFromSD.set(id, 1);
  for (const u of allUniverseIds) {
    const pu = pathsFromSD.get(u) ?? 0;
    if (pu === 0) continue;
    for (const e of outEdges.get(u) ?? []) {
      pathsFromSD.set(e.to, (pathsFromSD.get(e.to) ?? 0) + pu);
    }
  }
  const pathsToYT = new Map<string, number>();
  for (const id of ytIds) pathsToYT.set(id, 1);
  for (const u of [...allUniverseIds].reverse()) {
    for (const e of outEdges.get(u) ?? []) {
      pathsToYT.set(u, (pathsToYT.get(u) ?? 0) + (pathsToYT.get(e.to) ?? 0));
    }
  }
  const totalCrossEraPaths = ytIds.reduce((s, id) => s + (pathsFromSD.get(id) ?? 0), 0);

  // Quest active lifespan & touch chapters
  const questTouches = new Map<string, number[]>();
  for (const q of spec.quests) questTouches.set(q.id, []);
  for (const n of storyNodes) {
    for (const qid of n.quests) {
      questTouches.get(qid)?.push(n.chapter);
    }
  }
  const questStart = new Map<string, number>();
  const questEnd = new Map<string, number>();
  for (const [qid, chs] of questTouches.entries()) {
    const sorted = [...new Set(chs)].sort((a, b) => a - b);
    questStart.set(qid, sorted[0] ?? 99);
    questEnd.set(qid, sorted[sorted.length - 1] ?? 0);
  }

  // Pre-story fog exposure map
  const fogVis = new Map<string, number>();
  const fogFirstShadowCh = new Map<string, number>();
  const fogLastAdvanceCh = new Map<string, number>();
  for (const p of preNodes) fogVis.set(p.id, 0);

  const exposureByChapter = new Map<number, { preNode: string; isCore: boolean; delta: number; mode: string; note: string }[]>();
  for (const exp of spec.preStoryExposures) {
    let sum = 0;
    for (const st of exp.steps) {
      sum += st.delta;
      const targetNode = nodeMap.get(st.atNode);
      if (!targetNode) {
        violations.push({
          gate: 'G4_FOG_MYSTERY',
          chapter: 0,
          detail: `前史 ${exp.preNode} 揭露锚点 ${st.atNode} 不存在`,
        });
        continue;
      }
      const ch = targetNode.chapter;
      if (!exposureByChapter.has(ch)) exposureByChapter.set(ch, []);
      exposureByChapter.get(ch)!.push({
        preNode: exp.preNode,
        isCore: exp.isCoreConspiracy,
        delta: st.delta,
        mode: st.mode,
        note: st.note,
      });
    }
    if (Math.abs(sum - spec.thresholds.preStoryFogRules.finalCompletenessExact) > 1e-6) {
      violations.push({
        gate: 'G4_FOG_MYSTERY',
        chapter: 50,
        detail: `前史节点 ${exp.preNode} 全书揭露总和 = ${sum.toFixed(2)} != 1.00 (存在仅留于作者脑中的未曝光设定或溢出)`,
      });
    }
  }

  const relayBMasters = new Set(
    spec.carrierLifecycles.filter((c) => c.isOriginalRelayB && !c.canonFirewall).map((c) => c.name)
  );
  const minRelayTrial = spec.thresholds.icebergHorizonRules.minPeerRelayTrialDifficulty ?? 7.5;
  const horizonVisByCh = new Map<number, Map<string, number>>();
  const [hMin, hMax] = spec.thresholds.icebergHorizonRules.tier2VisibilityWindow;
  for (const h of spec.horizonAchievements) {
    if (spec.thresholds.icebergHorizonRules.protagonistKnowledgeMustBeZero && h.protagonistKnows) {
      violations.push({
        gate: 'G8_ICEBERG',
        chapter: 0,
        detail: `冰山暗线 ${h.id} 违反主角零知情隔离铁律 (protagonistKnows=true)`,
      });
    }
    if (h.clues.length < spec.thresholds.icebergHorizonRules.tier2MinClueCount) {
      violations.push({
        gate: 'G8_ICEBERG',
        chapter: 50,
        detail: `冰山暗线 ${h.id} 线索碎片数=${h.clues.length} < 最小可拼图阈值 ${spec.thresholds.icebergHorizonRules.tier2MinClueCount}`,
      });
    }
    let totalVis = 0;
    for (const c of h.clues) {
      const n = nodeMap.get(c.atNode);
      if (!n) {
        violations.push({
          gate: 'G8_ICEBERG',
          chapter: 0,
          detail: `冰山暗线 ${h.id} 锚点 ${c.atNode} 不存在`,
        });
        continue;
      }
      if (c.delta > spec.thresholds.icebergHorizonRules.tier2MaxSingleClueDelta) {
        violations.push({
          gate: 'G8_ICEBERG',
          chapter: n.chapter,
          detail: `冰山暗线 ${h.id} 在 Ch${n.chapter} 单次露头过大 ΔV=${c.delta} > ${spec.thresholds.icebergHorizonRules.tier2MaxSingleClueDelta} (破坏冰山含蓄感)`,
        });
      }
      // G10.3: Two-Channel Achievement Observability Law (either folk_broadcast OR high-trial A -> Original Master B -> Canon C relay!)
      if (!c.channel) {
        violations.push({
          gate: 'G10_BACKSTAGE_PLANE',
          chapter: n.chapter,
          detail: `冰山线索 ${h.id}@${c.atNode} 未声明观测信道 (peer_relay_B | folk_broadcast)，禁止无门槛白送彩蛋！`,
        });
      } else if (c.channel === 'peer_relay_B') {
        if (!c.relayMasterB || !relayBMasters.has(c.relayMasterB)) {
          violations.push({
            gate: 'G10_BACKSTAGE_PLANE',
            chapter: n.chapter,
            detail: `冰山线索 ${h.id}@${c.atNode} 缺少合法的『本书原创中介高人B』(${c.relayMasterB ?? '无'})，严禁主角直连原著高人或靠龙套传话！`,
          });
        }
        if ((c.trialDifficulty ?? 0) < minRelayTrial || !c.unlockTrial?.trim()) {
          violations.push({
            gate: 'G10_BACKSTAGE_PLANE',
            chapter: n.chapter,
            detail: `冰山线索 ${h.id}@${c.atNode} 解锁试炼难度=${c.trialDifficulty ?? 0} < ${minRelayTrial} (禁止路边偶遇白捡高人彩蛋！)`,
          });
        }
      }
      totalVis = Number((totalVis + c.delta).toFixed(4));
      if (!horizonVisByCh.has(n.chapter)) horizonVisByCh.set(n.chapter, new Map());
      const m = horizonVisByCh.get(n.chapter)!;
      m.set(h.id, Number(((m.get(h.id) ?? 0) + c.delta).toFixed(4)));
    }
    if (totalVis < hMin || totalVis > hMax) {
      violations.push({
        gate: 'G8_ICEBERG',
        chapter: 50,
        detail: `冰山隐藏成就 ${h.id} 完结可见度 V_50=${(totalVis * 100).toFixed(1)}% 超出半潜冰山窗口 [${(hMin * 100).toFixed(0)}%, ${(hMax * 100).toFixed(0)}%]`,
      });
    }
  }

  // G9 & G10: Carrier Lifecycle + Two-Plane (On-Stage FG vs Backstage BG) Coupling & Camera Firewall Validation
  const carrierExitMap = new Map(spec.carrierLifecycles.map((c) => [c.name, c.deathOrPermanentExitCh]));
  const canonFirewallSet = new Set(
    spec.carrierLifecycles.filter((c) => c.canonFirewall).map((c) => c.name)
  );

  // G10.1: Canon Firewall check — Condor/Yitian canon troupe can ONLY participate in Backstage nodes, NEVER On-Stage coreMutations!
  for (const n of storyNodes) {
    for (const cm of n.coreMutations) {
      if (canonFirewallSet.has(cm)) {
        violations.push({
          gate: 'G10_BACKSTAGE_PLANE',
          chapter: n.chapter,
          detail: `镜头防火墙违规: 原著剧社角色 ${cm} 被放入台前节点 ${n.id}(Ch${n.chapter})！原著角色仅允许参与幕后节点(backstageNodes)`,
        });
      }
    }
  }

  for (const bn of spec.backstageNodes) {
    // G9.1: Living carrier check at backstage chapter
    const aliveCarriers = bn.carriers.filter((c) => (carrierExitMap.get(c) ?? 0) >= bn.chapter);
    if (aliveCarriers.length === 0) {
      violations.push({
        gate: 'G9_CARRIER_LOCK',
        chapter: bn.chapter,
        detail: `幕后节点 ${bn.id}(Ch${bn.chapter}) 的推进载体 [${bn.carriers.join(',')}] 均已在此前死亡/退隐，发生死锁断流！`,
      });
    }
    // G10.2: No floating backstage islands — must connect from valid upstream <= chapter and project to >=1 future/current On-Stage node >= chapter
    if (bn.projectsToOnstage.length === 0 || !bn.onstageTrace.trim()) {
      violations.push({
        gate: 'G10_BACKSTAGE_PLANE',
        chapter: bn.chapter,
        detail: `悬空自嗨幕后节点 ${bn.id}: 未定义任何投射向台前的物理余波(projectsToOnstage / onstageTrace)`,
      });
    }
    for (const upId of bn.upstreamFrom) {
      const upNode = nodeMap.get(upId);
      if (!upNode || upNode.chapter > bn.chapter) {
        violations.push({
          gate: 'G10_BACKSTAGE_PLANE',
          chapter: bn.chapter,
          detail: `幕后节点 ${bn.id}(Ch${bn.chapter}) 的上游触发源 ${upId} 不存在或晚于幕后发生回次`,
        });
      }
    }
    for (const fgId of bn.projectsToOnstage) {
      const fgNode = nodeMap.get(fgId);
      if (!fgNode || fgNode.chapter < bn.chapter) {
        violations.push({
          gate: 'G10_BACKSTAGE_PLANE',
          chapter: bn.chapter,
          detail: `幕后节点 ${bn.id}(Ch${bn.chapter}) 投射的台前目标节点 ${fgId} 不存在或早于幕后发生回次(因果倒置)`,
        });
      }
    }
  }
  for (const sw of spec.questSubmergedWindows) {
    for (let ch = sw.fromCh; ch <= sw.toCh; ch++) {
      const alive = sw.offstageCarriers.filter((c) => (carrierExitMap.get(c) ?? 0) >= ch);
      if (alive.length === 0) {
        violations.push({
          gate: 'G9_CARRIER_LOCK',
          chapter: ch,
          detail: `任务线 ${sw.questId} 在水下潜行期 Ch${ch} 已无任何存活幕后载体 [${sw.offstageCarriers.join(',')}]，断流死锁！`,
        });
        break;
      }
    }
  }

  function isQuestSubmergedAt(qid: string, ch: number): boolean {
    return spec.questSubmergedWindows.some((w) => w.questId === qid && ch >= w.fromCh && ch <= w.toCh);
  }

  // Chapter-by-chapter simulation t = 1..50
  interface ChapterTelemetry {
    chapter: number;
    firedNodes: string[];
    submergedFired: string[];
    intensity: number;
    fgActiveQuests: number;
    submergedDaemonThreads: number;
    openStoryHooks: number;
    maxStaleness: number;
    stalestQuest: string;
    mysteryPct: number;
    avgPreVisPct: number;
    h1SaberVisPct: number;
    icebergSubmergedPct: number;
    suspenseEnergy: number;
    turnover: number;
    resolvedEdgesCount: number;
    frontierReadyNodes: string[];
  }

  const timeline: ChapterTelemetry[] = [];
  const resolvedHistory: number[] = [];
  const intensityHistory: number[] = [];
  const horizonRunning = new Map<string, number>(spec.horizonAchievements.map((h) => [h.id, 0]));
  // Submerged world mass components: 8 Tier-I pre-nodes (1.0 each) + 2 Tier-II horizon threads (1.0 each) + 4 Tier-III SD bedrock nodes (reader sees ~0.15 echo each)
  const totalHiddenWorldUnits = preNodes.length + spec.horizonAchievements.length + sdIds.length;

  for (let t = 1; t <= 50; t++) {
    const fired = storyNodes.filter((n) => n.chapter === t);

    // G1: Prerequisite lock
    for (const v of fired) {
      for (const e of inEdges.get(v.id) ?? []) {
        if (anchorMap.has(e.from)) continue;
        const u = nodeMap.get(e.from)!;
        if (e.weight >= 2 && u.chapter > t) {
          violations.push({
            gate: 'G1_PREREQ',
            chapter: t,
            detail: `节点 ${v.id} 在 Ch${t} 触发，但其前置依赖 ${u.id}(Ch${u.chapter}) 尚未发生`,
          });
        }
      }
    }

    // Chapter intensity: max node intensity + 0.15 * secondary node bonus (capped at 10)
    const sortedInt = fired.map((n) => n.intensity).sort((a, b) => b - a);
    const chapIntensity =
      sortedInt.length === 0
        ? 0
        : Math.min(10, Number(((sortedInt[0] ?? 0) + (sortedInt[1] ? 0.25 : 0)).toFixed(2)));
    intensityHistory.push(chapIntensity);

    // Causal edges resolved at chapter t (story-to-story or pre-to-story)
    let resolvedAtT = 0;
    let openedAtT = 0;
    for (const v of fired) {
      for (const e of inEdges.get(v.id) ?? []) {
        if (!anchorMap.has(e.from) && nodeMap.get(e.from)!.chapter < t) {
          resolvedAtT++;
        }
      }
      for (const e of outEdges.get(v.id) ?? []) {
        if (!anchorMap.has(e.to) && nodeMap.get(e.to)!.chapter > t) {
          openedAtT++;
        }
      }
    }
    resolvedHistory.push(resolvedAtT);

    const coreMutCount = fired.reduce((s, n) => s + n.coreMutations.length, 0);
    const turnover = fired.length + resolvedAtT + coreMutCount;

    // G5: Turnover & 3-chapter payoff check
    if (turnover < spec.thresholds.minChapterTurnover) {
      violations.push({
        gate: 'G5_TURNOVER',
        chapter: t,
        detail: `Ch${t} 推进净吞吐 turnover=${turnover} < ${spec.thresholds.minChapterTurnover} (水回警报)`,
      });
    }
    if (t >= 3) {
      const win3Resolved =
        (resolvedHistory[t - 1] ?? 0) + (resolvedHistory[t - 2] ?? 0) + (resolvedHistory[t - 3] ?? 0);
      if (win3Resolved < spec.thresholds.min3ChapResolvedEdges) {
        violations.push({
          gate: 'G5_TURNOVER',
          chapter: t,
          detail: `Ch${t - 2}..Ch${t} 连续三回仅回收因果边 ${win3Resolved} 条 < ${spec.thresholds.min3ChapResolvedEdges} (只挖坑不填坑)`,
        });
      }
    }

    // Active quests decoupled into FOREGROUND_ACTIVE (carriers on-stage) vs SUBMERGED_RUNNING (carriers exited POV stage, running underwater!)
    const fgActiveQIds: string[] = [];
    const submergedQIds: string[] = [];
    let maxStale = 0;
    let stalestQ = '-';
    for (const q of spec.quests) {
      const s = questStart.get(q.id)!;
      const e = questEnd.get(q.id)!;
      if (s <= t && e > t) {
        if (isQuestSubmergedAt(q.id, t)) {
          submergedQIds.push(q.id);
          continue; // Submerged off-stage thread: zero foreground working-memory clutter & zero artificial staleness!
        }
        fgActiveQIds.push(q.id);
        const touchesUpToT = (questTouches.get(q.id) ?? []).filter((ch) => ch <= t);
        const lastOnStageTouch = Math.max(...touchesUpToT);
        // If quest just resurfaced from a submerged window [fromCh, toCh], measure foreground staleness from resurfacing boundary
        const recentSubWin = spec.questSubmergedWindows
          .filter((w) => w.questId === q.id && w.toCh < t && w.fromCh > lastOnStageTouch)
          .sort((a, b) => b.toCh - a.toCh)[0];
        const effectiveLastTouch = recentSubWin ? recentSubWin.toCh : lastOnStageTouch;
        const stale = t - effectiveLastTouch;
        if (stale > maxStale) {
          maxStale = stale;
          stalestQ = `${q.id}(${stale}回)`;
        }
        if (stale > spec.thresholds.questStalenessMaxChapters) {
          violations.push({
            gate: 'G3_STALE_TTL',
            chapter: t,
            detail: `前台支线 ${q.id}「${q.name}」推进者在场却在 Ch${t} 连续 ${stale} 回零推进 > 上限 ${spec.thresholds.questStalenessMaxChapters}`,
          });
        } else if (stale > spec.thresholds.questStalenessWarnChapters) {
          warnings.push(`Ch${t}: 前台支线 ${q.id} 冷却达 ${stale} 回 (接近阈值 ${spec.thresholds.questStalenessMaxChapters})`);
        }
      }
    }
    // Also count horizon achievement threads whose carriers exited POV stage (e.g. H1 after Ch14, H2 after Ch33) as submerged daemons
    const submergedHorizons = spec.horizonAchievements.filter((h) => t > h.onStageExitChapter && t < 50).map((h) => h.id);
    const totalSubmergedDaemons = submergedQIds.length + submergedHorizons.length;

    // G2: Foreground Active Quest Load Window (pure reader HUD bandwidth, unpolluted by submerged off-stage threads!)
    if (t <= 4) {
      const [lo, hi] = spec.thresholds.activeQuestsWindow.rampUpCh1To4;
      if (fgActiveQIds.length < lo || fgActiveQIds.length > hi) {
        violations.push({
          gate: 'G2_QUEST_LOAD',
          chapter: t,
          detail: `起势期 Ch${t} 前台并发任务线=${fgActiveQIds.length} 超出 [${lo}, ${hi}]`,
        });
      }
    } else if (t <= 43) {
      const [lo, hi] = spec.thresholds.activeQuestsWindow.midgameCh5To43;
      if (fgActiveQIds.length < lo || fgActiveQIds.length > hi) {
        violations.push({
          gate: 'G2_QUEST_LOAD',
          chapter: t,
          detail: `中盘期 Ch${t} 前台并发任务线=${fgActiveQIds.length} 超出工作记忆安全带 [${lo}, ${hi}]`,
        });
      }
    } else if (t === 50 && fgActiveQIds.length !== spec.thresholds.activeQuestsWindow.endgameCh50Exact) {
      violations.push({
        gate: 'G2_QUEST_LOAD',
        chapter: 50,
        detail: `完结回 Ch50 仍有未闭合任务线: ${fgActiveQIds.join(', ')}`,
      });
    }

    // Open in-story causal cut width |E_open(t)|
    let openStoryHooks = 0;
    for (const e of spec.edges) {
      if (anchorMap.has(e.from) || anchorMap.has(e.to)) continue;
      const u = nodeMap.get(e.from)!;
      const v = nodeMap.get(e.to)!;
      if (u.chapter >= 1 && u.chapter <= t && v.chapter > t) {
        openStoryHooks++;
      }
    }

    // G4: Pre-story Fog-of-War updates & Suspense Potential Energy Φ(t)
    const chExposures = exposureByChapter.get(t) ?? [];
    // Compute cumulative causal impact A_t(p) for each pre-story node up to chapter t
    const preImpact = new Map<string, number>();
    for (const p of preNodes) {
      let impact = 0;
      for (const e of outEdges.get(p.id) ?? []) {
        if (anchorMap.has(e.to)) continue;
        const target = nodeMap.get(e.to)!;
        if (target.chapter >= 1 && target.chapter <= t) {
          impact += e.weight;
        }
      }
      preImpact.set(p.id, impact);
    }

    // Check chapter exposures
    const perPreJumpAtT = new Map<string, { delta: number; isCore: boolean }>();
    for (const ex of chExposures) {
      const prev = fogVis.get(ex.preNode) ?? 0;
      if (
        spec.thresholds.preStoryFogRules.requireCausalHitBeforeMajorReveal &&
        ex.delta >= spec.thresholds.preStoryFogRules.majorRevealThreshold &&
        (preImpact.get(ex.preNode) ?? 0) === 0
      ) {
        violations.push({
          gate: 'G4_FOG_MYSTERY',
          chapter: t,
          detail: `前史 ${ex.preNode} 在尚未对正文产生任何台前因果冲击(A_t=0)时即在 Ch${t} 大段揭秘(ΔV=${ex.delta})`,
        });
      }
      const next = Number((prev + ex.delta).toFixed(4));
      fogVis.set(ex.preNode, next);
      if (prev === 0 && next > 0) fogFirstShadowCh.set(ex.preNode, t);
      fogLastAdvanceCh.set(ex.preNode, t);

      const curJ = perPreJumpAtT.get(ex.preNode) ?? { delta: 0, isCore: ex.isCore };
      curJ.delta += ex.delta;
      perPreJumpAtT.set(ex.preNode, curJ);
    }

    for (const [pid, info] of perPreJumpAtT.entries()) {
      if (t <= 30 && info.isCore && info.delta > spec.thresholds.preStoryFogRules.maxSingleChapterVisJumpVol1To3) {
        violations.push({
          gate: 'G4_FOG_MYSTERY',
          chapter: t,
          detail: `核心前史 ${pid} 在 Ch${t} 单回泄底跨度 ΔV=${info.delta.toFixed(2)} > 上限 ${spec.thresholds.preStoryFogRules.maxSingleChapterVisJumpVol1To3}`,
        });
      }
    }

    if (t <= 10) {
      for (const exp of spec.preStoryExposures) {
        if (exp.isCoreConspiracy) {
          const vNow = fogVis.get(exp.preNode) ?? 0;
          if (vNow > spec.thresholds.preStoryFogRules.vol1CoreConspiracyMaxVis) {
            violations.push({
              gate: 'G4_FOG_MYSTERY',
              chapter: t,
              detail: `卷一过早泄底: 核心阴谋 ${exp.preNode} 在 Ch${t} 可见度已达 ${(vNow * 100).toFixed(0)}% > 35%`,
            });
          }
        }
      }
    }

    // Check Fog Stall TTL
    for (const p of preNodes) {
      const vNow = fogVis.get(p.id) ?? 0;
      if (vNow > 0 && vNow < 0.999) {
        const lastAdv = fogLastAdvanceCh.get(p.id) ?? t;
        const stall = t - lastAdv;
        if (stall > spec.thresholds.preStoryFogRules.maxFogStallChaptersAfterFirstShadow) {
          violations.push({
            gate: 'G4_FOG_MYSTERY',
            chapter: t,
            detail: `前史迷雾停滞: ${p.id} 自露出线索后已在 Ch${t} 连续 ${stall} 回无新碎片推进`,
          });
        }
      }
    }

    // Suspense Potential Energy Φ(t) = Σ A_t(p) * (1 - V_t(p))
    let suspenseEnergy = 0;
    let visSum = 0;
    for (const p of preNodes) {
      const a = preImpact.get(p.id) ?? 0;
      const v = fogVis.get(p.id) ?? 0;
      suspenseEnergy += a * (1 - v);
      visSum += v;
    }
    const avgPreVisPct = Number(((visSum / preNodes.length) * 100).toFixed(1));

    // Mystery shards staircase M(t)
    const mysteryPct = spec.mysteryShards
      .filter((s) => (nodeMap.get(s.revealNode)?.chapter ?? 99) <= t)
      .reduce((acc, s) => acc + s.weight, 0);

    const corridorMap: Record<number, [number, number]> = {
      10: spec.thresholds.mysteryCorridorsPct.vol1_ch10,
      20: spec.thresholds.mysteryCorridorsPct.vol2_ch20,
      30: spec.thresholds.mysteryCorridorsPct.vol3_ch30,
      40: spec.thresholds.mysteryCorridorsPct.vol4_ch40,
      50: spec.thresholds.mysteryCorridorsPct.vol5_ch50,
    };
    if (corridorMap[t]) {
      const [lo, hi] = corridorMap[t]!;
      if (mysteryPct < lo || mysteryPct > hi) {
        violations.push({
          gate: 'G4_FOG_MYSTERY',
          chapter: t,
          detail: `卷末真相阶梯偏离走廊: Ch${t} M(t)=${mysteryPct}% 不在 [${lo}%, ${hi}%] 内`,
        });
      }
    }

    // Quest Frontier F(t): future story nodes whose hard prerequisites (w >= 2) have ALL occurred <= t
    const frontierReady = storyNodes
      .filter((n) => n.chapter > t)
      .filter((n) =>
        (inEdges.get(n.id) ?? [])
          .filter((e) => e.weight >= 2 && !anchorMap.has(e.from))
          .every((e) => nodeMap.get(e.from)!.chapter <= t)
      )
      .map((n) => `${n.id}(Ch${n.chapter})`);

    // Update Tier-II Horizon Achievement visibility & compute Global Iceberg Submersion %
    const hDeltas = horizonVisByCh.get(t);
    if (hDeltas) {
      for (const [hid, dv] of hDeltas.entries()) {
        horizonRunning.set(hid, Number(((horizonRunning.get(hid) ?? 0) + dv).toFixed(4)));
      }
    }
    const hSum = [...horizonRunning.values()].reduce((a, b) => a + b, 0);
    const sdBedrockVis = sdIds.length * 0.15 * Math.min(1, t / 30);
    const visibleHiddenUnits = visSum + hSum + sdBedrockVis;
    const icebergSubmergedPct = Number(
      (((totalHiddenWorldUnits - visibleHiddenUnits) / totalHiddenWorldUnits) * 100).toFixed(1)
    );
    if (t === 50 && icebergSubmergedPct < spec.thresholds.icebergHorizonRules.minFinalUniverseSubmergedPct) {
      violations.push({
        gate: 'G8_ICEBERG',
        chapter: 50,
        detail: `完结回宇宙冰山吃水深度不足: 水下留白仅 ${icebergSubmergedPct}% < ${spec.thresholds.icebergHorizonRules.minFinalUniverseSubmergedPct}% (世界被讲得太满太白)`,
      });
    }

    const subFired = spec.backstageNodes.filter((bn) => bn.chapter === t).map((bn) => bn.id);

    timeline.push({
      chapter: t,
      firedNodes: fired.map((n) => n.id),
      submergedFired: subFired,
      intensity: chapIntensity,
      fgActiveQuests: fgActiveQIds.length,
      submergedDaemonThreads: totalSubmergedDaemons,
      openStoryHooks,
      maxStaleness: maxStale,
      stalestQuest: stalestQ,
      mysteryPct,
      avgPreVisPct,
      h1SaberVisPct: Number(((horizonRunning.get('H1') ?? 0) * 100).toFixed(1)),
      icebergSubmergedPct,
      suspenseEnergy: Number(suspenseEnergy.toFixed(2)),
      turnover,
      resolvedEdgesCount: resolvedAtT,
      frontierReadyNodes: frontierReady,
    });
  }

  // G6: Tension Waveform & Breathing Cadence Checks
  let consecHigh = 0;
  let consecLow = 0;
  for (let t = 1; t <= 50; t++) {
    const inten = intensityHistory[t - 1] ?? 0;
    if (inten >= spec.thresholds.highPeakThreshold) {
      consecHigh++;
      if (t <= 43 && consecHigh > spec.thresholds.maxConsecutiveHighPeakChapters) {
        violations.push({
          gate: 'G6_WAVE',
          chapter: t,
          detail: `非终局连续 ${consecHigh} 回高压 Boss 战 (I >= ${spec.thresholds.highPeakThreshold})，易致读者审美疲劳`,
        });
      }
    } else {
      consecHigh = 0;
    }

    if (inten < spec.thresholds.lowValleyThreshold) {
      consecLow++;
      if (consecLow > spec.thresholds.maxConsecutiveLowValleyChapters) {
        violations.push({
          gate: 'G6_WAVE',
          chapter: t,
          detail: `连续 ${consecLow} 回低压平缓 (I < ${spec.thresholds.lowValleyThreshold})，节奏拖沓风险`,
        });
      }
    } else {
      consecLow = 0;
    }
  }

  for (let vol = 1; vol <= 5; vol++) {
    const slice = intensityHistory.slice((vol - 1) * 10, vol * 10);
    const s = std(slice);
    if (s < spec.thresholds.minVolumeIntensityStd) {
      violations.push({
        gate: 'G6_WAVE',
        chapter: vol * 10,
        detail: `第 ${vol} 册张力波形过于扁平: σ=${s.toFixed(2)} < ${spec.thresholds.minVolumeIntensityStd}`,
      });
    }
  }

  // Direct Universe Boundary Ports (sorted by direct SD/YT boundary degree, then cross-era shortest-path betweenness)
  const cbUniverse = new Map<string, number>();
  for (const s of sdIds) {
    const dist = new Map<string, number>([[s, 0]]);
    const sigma = new Map<string, number>([[s, 1]]);
    const preds = new Map<string, string[]>();
    const q: string[] = [s];
    const order: string[] = [];
    while (q.length > 0) {
      const u = q.shift()!;
      order.push(u);
      const du = dist.get(u)!;
      for (const e of outEdges.get(u) ?? []) {
        if (!dist.has(e.to)) {
          dist.set(e.to, du + 1);
          q.push(e.to);
        }
        if (dist.get(e.to) === du + 1) {
          sigma.set(e.to, (sigma.get(e.to) ?? 0) + (sigma.get(u) ?? 0));
          if (!preds.has(e.to)) preds.set(e.to, []);
          preds.get(e.to)!.push(u);
        }
      }
    }
    for (const t of ytIds) {
      if (!dist.has(t)) continue;
      const delta = new Map<string, number>([[t, 1]]);
      for (const w of [...order].reverse()) {
        const dw = delta.get(w) ?? 0;
        if (dw === 0) continue;
        for (const p of preds.get(w) ?? []) {
          const frac = ((sigma.get(p) ?? 0) / (sigma.get(w) ?? 1)) * dw;
          delta.set(p, (delta.get(p) ?? 0) + frac);
        }
        if (w !== s && w !== t) {
          cbUniverse.set(w, (cbUniverse.get(w) ?? 0) + dw);
        }
      }
    }
  }

  const crossEraBridges = storyNodes
    .map((n) => {
      const extIn = (inEdges.get(n.id) ?? []).filter((e) => anchorMap.has(e.from)).length;
      const extOut = (outEdges.get(n.id) ?? []).filter((e) => anchorMap.has(e.to)).length;
      const extDeg = extIn + extOut;
      const cbU = cbUniverse.get(n.id) ?? 0;
      return { id: n.id, chapter: n.chapter, label: n.label, extIn, extOut, extDeg, cbU };
    })
    .filter((x) => x.extDeg > 0 || x.cbU > 0)
    .sort((a, b) => b.extDeg - a.extDeg || b.cbU - a.cbU);

  return {
    internalNodeCount,
    internalEdgeCount,
    boundaryEdgeCount,
    internalAvgDeg,
    totalCrossEraPaths,
    crossEraBridges,
    timeline,
    violations,
    warnings,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const spec = loadPlotGraph();
  const res = runPlotStateAudit(spec);

  const atIdx = args.indexOf('--at');
  const targetCh = atIdx >= 0 ? Number(args[atIdx + 1]) : spec.currentChapter;
  const simulate = args.includes('--simulate');

  console.log(`=== 《河岳正气歌》开放宇宙双态图状态机引擎 (v${spec.version}) ===`);
  console.log(
    `台前/前史节点 |V_FG+pre|=${res.internalNodeCount} | 幕后节点 |V_BG|=${spec.backstageNodes.length} (含倚天/神雕同期剧社=${spec.carrierLifecycles.filter((c) => c.canonFirewall).length}人) | 内部平均度 d_int=${res.internalAvgDeg.toFixed(2)}`
  );
  console.log(
    `神雕/倚天边界锚点=${spec.universeAnchors.length} | 跨时代边界边 |E_boundary|=${res.boundaryEdgeCount} | 神雕→倚天贯通因果路径=${res.totalCrossEraPaths} 条`
  );

  console.log(`\n--- 开放宇宙跨时代边界枢纽 Top 8 (验证《神雕》→《河岳》→《倚天》耦合与 N19 价值) ---`);
  for (const b of res.crossEraBridges.slice(0, 8)) {
    console.log(
      `  ${b.id.padEnd(7)} Ch${String(b.chapter).padStart(2, '0')} | 边界直连度 extDeg=${b.extDeg}(神雕入=${b.extIn},倚天出=${b.extOut}) | 跨代最短路介数 CB_U=${b.cbU.toFixed(2).padStart(5)} | ${b.label}`
    );
  }

  const snap = res.timeline[targetCh - 1];
  if (snap) {
    console.log(`\n--- 游戏存档快照 [Chapter ${snap.chapter} / 50] (${snap.chapter === spec.currentChapter ? '当前实写进度 LIVE' : '模拟快照'}) ---`);
    console.log(`  本回台前节点 : ${snap.firedNodes.join(', ')} | 水下暗推节点 : ${snap.submergedFired.join(', ') || '无'} | 张力 I(t) = ${snap.intensity}/10`);
    console.log(
      `  前台注意力栏 : ${snap.fgActiveQuests} 条活跃 | 水下潜行暗线(载体已退场) : ${snap.submergedDaemonThreads} 条 | 前台最大冷却 : ${snap.stalestQuest}`
    );
    console.log(
      `  主线揭秘进度 : M(t) = ${snap.mysteryPct}% | 主线前史破雾 = ${snap.avgPreVisPct}% | 悬念势能 Φ(t) = ${snap.suspenseEnergy}`
    );
    console.log(
      `  冰山吃水深度 : 水下潜藏 = ${snap.icebergSubmergedPct}% | H1[屠龙寻刀隐藏成就]解锁 = ${snap.h1SaberVisPct}% (Ch14退场后潜行至Ch50童谣)`
    );
    console.log(`  已解锁待触发前沿 Frontier F(${snap.chapter}): ${snap.frontierReadyNodes.slice(0, 8).join(', ')}`);
  }

  if (simulate) {
    console.log(`\n--- 全 50 回前后台解耦状态机遥测总表 (FG=读者可见前台 | SUB=载体退场水下潜行) ---`);
    console.log(`Ch | FG_Nodes    | SubNode | Inten | FG_Q | SUB_Q | FG_Stale     | Myst% | PreVis% | H1_Vis% | Submerg% | Phi`);
    for (const row of res.timeline) {
      const mark = row.chapter <= spec.currentChapter ? '✓' : '·';
      console.log(
        `${mark}${String(row.chapter).padStart(2, '0')} | ${row.firedNodes.join(',').padEnd(11)} | ${(row.submergedFired.join(',') || '-').padEnd(7)} | ${row.intensity.toFixed(2).padStart(5)} | ${String(row.fgActiveQuests).padStart(4)} | ${String(row.submergedDaemonThreads).padStart(5)} | ${row.stalestQuest.padEnd(12)} | ${String(row.mysteryPct).padStart(4)}% | ${row.avgPreVisPct.toFixed(1).padStart(6)}% | ${row.h1SaberVisPct.toFixed(1).padStart(6)}% | ${row.icebergSubmergedPct.toFixed(1).padStart(7)}% | ${row.suspenseEnergy.toFixed(2).padStart(5)}`
      );
    }
  }

  console.log(`\n--- 十大宏观节奏与台前/幕后双平面闸门校验结果 ---`);
  if (res.warnings.length > 0) {
    console.log(`Warnings (${res.warnings.length}):`);
    for (const w of res.warnings.slice(0, 10)) console.log(`  [WARN] ${w}`);
  }
  if (res.violations.length === 0) {
    console.log(
      `GRAPH_OVER=0 (G1_PREREQ=0 | G2_QUEST_LOAD=0 | G3_STALE_TTL=0 | G4_FOG_MYSTERY=0 | G5_TURNOVER=0 | G6_WAVE=0 | G7_UNIVERSE=0 | G8_ICEBERG=0 | G9_CARRIER_LOCK=0 | G10_BACKSTAGE_PLANE=0)`
    );
  } else {
    console.log(`GRAPH_OVER=${res.violations.length}`);
    for (const v of res.violations) {
      console.log(`  [${v.gate}] Ch${v.chapter}: ${v.detail}`);
    }
    process.exit(1);
  }
}
