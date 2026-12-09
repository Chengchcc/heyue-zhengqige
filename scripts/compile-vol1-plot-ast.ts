#!/usr/bin/env bun
/**
 * 《河岳正气歌》卷一（前七回 · 35 节）剧情与场景 AST 解构编译器 (Plot & Scene AST Deconstructor & Typechecker)
 *
 * 将正文逐节解构编译为结构化 AST（wiki/state/plot-ast/vol1-ch01-07.ast.json），并运行 8 条强类型编译检查：
 *   [E1] ERR_LATE_VICTIM_OR_UNEARNED_RECOG : 一次性苦主工具人突兀入戏 / 无因果跨场认船认人
 *   [E2] ERR_STAGE_DELIVERY                : 坐堂等快递送戏 / 信使恰好跑上楼长篇口头播报异地动作惨案
 *   [E3] ERR_EPISTEMIC_PROVENANCE          : 封闭容器内无源断言场外未目击行为动机
 *   [E4] ERR_CLOCK_OR_OPTICAL_CONFLICT     : 同场无转场时辰跳变(晨雾->正午烈日) / 远距毫厘穿帮 / 遮挡透视
 *   [E5] ERR_COMBAT_TIME_FREEZE            : 短兵/弓弩激战态下敌方连续 >=10 句冻结挂机听主角切磋聊天
 *   [E6] ERR_ZERO_ENTROPY_RECAP            : 「和盘托出 / 一五一十告知」零增量重复读者刚读过的前情
 *   [E7] ERR_OVEREXPLAIN_EMOTION           : 动作已演完又贴「心中又惊又怒/暗暗心惊」阅读理解标签
 *   [E8] ERR_LECTURE_MONOLOGUE_WALL        : 单节出现 >=4 轮超长讲堂独白(>112字或>=4句)
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { auditSectionTriModal } from './audit-chapter-pacing.ts';
import { auditSceneGraph } from './audit-scene-graph.ts';
import { auditStageDeliverySection } from './audit-stage-delivery.ts';
import { compileMarkdownSectionToSceneGraph } from './compile-ch01-06-scene-graphs.ts';

export interface CompileDiagnostic {
  section: string;
  line?: number;
  code:
    | 'E1_UNEARNED_RECOG_OR_TOOL_VICTIM'
    | 'E2_STAGE_DELIVERY'
    | 'E3_EPISTEMIC_PROVENANCE'
    | 'E4_CLOCK_OR_OPTICAL_CONFLICT'
    | 'E5_COMBAT_TIME_FREEZE'
    | 'E6_ZERO_ENTROPY_RECAP'
    | 'E7_OVEREXPLAIN_EMOTION'
    | 'E8_LECTURE_MONOLOGUE_WALL';
  message: string;
}

export interface DeconstructedSectionAST {
  sectionId: string;
  title: string;
  charCount: number;
  containers: string[];
  activeEntities: string[];
  clockPhasesSeen: string[];
  agencyTopology: {
    activeSeek: number;
    selfMotivatedEntry: number;
    stageDelivery: number;
  };
  scores: {
    scene: number;
    dialogue: number;
    narration: number;
    pacing: number;
    overall: number;
  };
  compileErrors: CompileDiagnostic[];
}

function detectClockPhasesWithoutCut(raw: string): Array<{ phase: string; line: number }> {
  const lines = raw.split(/\r?\n/);
  const phases: Array<{ phase: string; line: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const t = (lines[i] ?? '').trim();
    if (!t || t.startsWith('#')) continue;
    if (/^(?:-\s*){3,}|(?:\*\s*){3,}$/.test(t)) {
      phases.push({ phase: 'CUT', line: i + 1 });
      continue;
    }
    const nar = t.replace(/「[^」]*」|“[^”]*”/g, '');
    if (/^(?:次日|第二日|到了午后|到了晌午|半日后|两个时辰后)/.test(nar)) {
      phases.push({ phase: 'CUT', line: i + 1 });
    }
    if (/鱼肚白|黎明|天色微明|晨雾弥漫|五更/.test(nar)) {
      phases.push({ phase: 'DAWN', line: i + 1 });
    }
    if (/正午|烈日当空|刺眼亮白的日头/.test(nar)) {
      phases.push({ phase: 'HIGH_NOON', line: i + 1 });
    }
    if (/二更|三更|子夜|伸手不见五指|深夜/.test(nar)) {
      phases.push({ phase: 'MIDNIGHT', line: i + 1 });
    }
  }
  return phases;
}

export function compileSectionAST(relPath: string, raw: string): DeconstructedSectionAST {
  const secId = relPath.replace(/^.*\/(ch\d+-s\d+)\.md$/, '$1');
  const graph = compileMarkdownSectionToSceneGraph(relPath, raw);
  const sceneRes = auditSceneGraph(graph);
  const triRes = auditSectionTriModal(relPath, raw);
  const stageRes = auditStageDeliverySection(secId, raw);

  const errors: CompileDiagnostic[] = [];
  const lines = raw.split(/\r?\n/);

  // [E1] 一次性苦主工具人 / 无铺垫跨场认船认缆绳检测
  for (let i = 0; i < lines.length; i++) {
    const l = (lines[i] ?? '').trim();
    if (
      /这不是把破乌篷船拴在西仓外头的孙老头么|瞧见你那破船桩上新缠了两道湿麻缆|赤脚小女娃/.test(
        l
      )
    ) {
      errors.push({
        section: secId,
        line: i + 1,
        code: 'E1_UNEARNED_RECOG_OR_TOOL_VICTIM',
        message:
          '冗余一次性苦主与突兀跨场识人：已有同桌议论封港的白发老纤夫与船工在场，额外刷出孙老头祖孙且让醉兵凭空认出其西仓船缆，违反最小实体奥卡姆剃刀',
      });
    }
  }

  // [E2] & [E3] 快递送戏 / 信使上门播报 / 封闭室内无源知情
  for (const sv of stageRes.violations) {
    errors.push({
      section: secId,
      line: sv.line,
      code:
        sv.code === 'UNWITNESSED_OFFSTAGE_ASSERTION'
          ? 'E3_EPISTEMIC_PROVENANCE'
          : 'E2_STAGE_DELIVERY',
      message: `${sv.code}: ${sv.detail}`,
    });
  }

  // [E4] 光学穿帮 / 遮挡透视 / 同场时辰跳变
  for (const cv of sceneRes.violations) {
    if (cv.gate === 'C1_POV_BREACH' || cv.gate === 'C2_OPTICAL_OVERREACH') {
      errors.push({
        section: secId,
        line: cv.line,
        code: 'E4_CLOCK_OR_OPTICAL_CONFLICT',
        message: `${cv.gate}: ${cv.detail}`,
      });
    }
  }
  const clockPhases = detectClockPhasesWithoutCut(raw);
  let seenDawnInStay = false;
  for (const cp of clockPhases) {
    if (cp.phase === 'CUT') seenDawnInStay = false;
    else if (cp.phase === 'DAWN') seenDawnInStay = true;
    else if (cp.phase === 'HIGH_NOON' && seenDawnInStay) {
      if (!errors.some((e) => e.code === 'E4_CLOCK_OR_OPTICAL_CONFLICT' && e.line === cp.line)) {
        errors.push({
          section: secId,
          line: cp.line,
          code: 'E4_CLOCK_OR_OPTICAL_CONFLICT',
          message: `同场时辰跳变：同一驻留段内刚见黎明鱼肚白/晨雾，无时间转场直跳「正午日头」`,
        });
      }
    }
  }

  // [E5] 交战敌方回合制时间冻结 (>= 10 句)
  if (sceneRes.telemetry.hostileFreezeMaxGap >= 10) {
    errors.push({
      section: secId,
      code: 'E5_COMBAT_TIME_FREEZE',
      message: `交战回合制时间冻结：短兵/弓弩对峙中敌方连续 ${sceneRes.telemetry.hostileFreezeMaxGap} 句挂机等待主角切磋/对话`,
    });
  }

  // [E6] 零增量前情复盘 (和盘托出 / 一五一十告知)
  for (let i = 0; i < lines.length; i++) {
    const nar = (lines[i] ?? '').replace(/「[^」]*」|“[^”]*”/g, '');
    if (
      /和盘托出|一五一十[^。]{0,12}(?:说|讲|告)|将[^，。]{2,22}(?:经过|变故|来龙去脉|始末|吐露的残片)[^。]{0,12}(?:说|讲|告知|禀)/.test(
        nar
      )
    ) {
      errors.push({
        section: secId,
        line: i + 1,
        code: 'E6_ZERO_ENTROPY_RECAP',
        message: `零增量前情复盘：叙事层用「一五一十告知 / 和盘托出」重复读者已看过的剧情(${nar.trim().slice(0, 38)}…)`,
      });
    }
  }

  // [E7] 动作演完再贴阅读理解情绪标签
  for (let i = 0; i < lines.length; i++) {
    const nar = (lines[i] ?? '').replace(/「[^」]*」|“[^”]*”/g, '');
    const m = nar.match(
      /心中又惊又怒|又惊又喜|又羞又怒|暗暗叫苦|暗暗心惊|满心欢喜|感激涕零|钦佩不已|心中大骇|不由得倒吸一口凉气/
    );
    if (m) {
      errors.push({
        section: secId,
        line: i + 1,
        code: 'E7_OVEREXPLAIN_EMOTION',
        message: `冗余心理贴标签：出现「${m[0]}」直白阅读理解标签`,
      });
    }
  }

  // [E8] 单节连续长独白讲堂墙 (>= 4 轮)
  if (triRes.dlgTelemetry.longMonologueTurns >= 4) {
    errors.push({
      section: secId,
      code: 'E8_LECTURE_MONOLOGUE_WALL',
      message: `讲堂长独白过载：单节含 ${triRes.dlgTelemetry.longMonologueTurns} 轮超长独白(>112字或>=4句)，挤压戏剧交锋`,
    });
  }

  const containers = [
    ...new Set(graph.nodes.filter((n) => n.nodeKind === 'container').map((n) => n.label)),
  ];
  const activeEntities = [
    ...new Set(graph.nodes.filter((n) => n.nodeKind === 'character').map((n) => n.label)),
  ];

  return {
    sectionId: secId,
    title: graph.title,
    charCount: graph.charCount ?? 0,
    containers,
    activeEntities,
    clockPhasesSeen: [...new Set(clockPhases.map((c) => c.phase))],
    agencyTopology: {
      activeSeek: stageRes.activeSeekCount,
      selfMotivatedEntry: stageRes.selfMotivatedEntryCount,
      stageDelivery: stageRes.stageDeliveryCount,
    },
    scores: {
      scene: triRes.sceneScore,
      dialogue: triRes.dialogueScore,
      narration: triRes.narrationScore,
      pacing: triRes.pacingScore,
      overall: triRes.overallScore,
    },
    compileErrors: errors,
  };
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const outDir = join(root, 'wiki', 'state', 'plot-ast');
  mkdirSync(outDir, { recursive: true });

  const astList: DeconstructedSectionAST[] = [];
  let totalErrors = 0;

  console.log('=== 《河岳正气歌》卷一前八回（40 节）剧情与场景 AST 解构编译报告 ===\n');

  for (let ch = 1; ch <= 8; ch++) {
    for (let s = 1; s <= 5; s++) {
      const rel = `drafts/vol1/ch0${ch}-s0${s}.md`;
      const raw = readFileSync(join(root, rel), 'utf8');
      const ast = compileSectionAST(rel, raw);
      astList.push(ast);
      totalErrors += ast.compileErrors.length;

      const status = ast.compileErrors.length === 0 ? '✅ PASS' : `❌ ERR(${ast.compileErrors.length})`;
      console.log(
        `[${ast.sectionId}] ${status.padEnd(9)} | 总分=${ast.scores.overall.toFixed(1)} (S=${ast.scores.scene.toFixed(1)} D=${ast.scores.dialogue.toFixed(1)} N=${ast.scores.narration.toFixed(1)} P=${ast.scores.pacing.toFixed(1)}) | 容器=[${ast.containers.join(' -> ')}] | 角色=[${ast.activeEntities.slice(0, 6).join(',')}]`
      );
      for (const err of ast.compileErrors) {
        console.log(
          `    ↳ [${err.code}${err.line ? ` @ L${err.line}` : ''}] ${err.message}`
        );
      }
    }
    console.log('');
  }

  const outJson = join(outDir, 'vol1-ch01-08.ast.json');
  writeFileSync(outJson, JSON.stringify({ totalErrors, sections: astList }, null, 2));
  console.log(`COMPILER SUMMARY: SECTIONS=${astList.length} | COMPILE_ERRORS=${totalErrors} | AST=${outJson}`);
  if (totalErrors > 0) process.exitCode = 1;
}
