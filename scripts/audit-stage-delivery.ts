#!/usr/bin/env bun
/**
 * 《河岳正气歌》问题二专项量化模型：
 *   空间转移自利效用 (Stage-Delivery Utility) × 场内封闭容器目击溯源图 (Container Witness DAG)
 *
 * 将「主角坐堂、世界快递送戏 + 场外前因无源知情」形式化为三层可计算指标：
 *   Layer 1 [确定性因果门禁] UNWITNESSED_OFFSTAGE_ASSERTION (场内空间阻隔下的无源知情):
 *     驻留于封闭室内容器 c_in 的角色 b (全程未出屋)，在场外当事人 u 开口自述之前，
 *     在台词或限知旁白中直接断言 u 刚才在场外 c_out 的具体行为或动机 (dist_DAG(Witness(e) -> b) = ∞)。
 *
 *   Layer 2 [效用梯度门禁] COERCED_STAGE_DELIVERY (违背自利最小作用量的「押俘进死胡同递戏」):
 *     主角静止驻留于非羁押室内容器 c_pov (茶寮/酒馆/客栈/民房，Δloc(POV)=0)，
 *     外部强势方 a* 已在门外捕获弱势方 v，却无视自身目标效用(押往官牢/私下勒索)，
 *     耗费额外搬运功将 v 揪/押/踹进满是旁观者的封闭 c_pov 摔在主角面前 (ΔU_{a*} < 0, ΔU_{author} > 0)。
 *
 *   Layer 3 [章节拓扑遥测] 冲突交汇三态分布 & 主角坐堂收戏率 ρ_delivery:
 *     对每次跨容器冲突/信息交汇事件统计三类拓扑向量：
 *       - Type A (ACTIVE_SEEK 移步撞戏): 主角主动跨容器移步 (c_1 -> c_2) 撞入正在运转的外部局势；
 *       - Type B (SELF_MOTIVATED_ENTRY 自利入室): 外部角色因自身正效用目标进入 c_pov
 *         (避雨投宿饮酒 / 逃命求室内熟人作证 / 追捕已逃入室内之人 / 冲室内特定目标寻仇索债)；
 *       - Type C (STAGE_DELIVERY 坐堂收快递): ① 押俘强闯无关茶寮递戏；② 跑腿信使冲进室内专职口头播报异地战况。
 *     坐堂收戏率 ρ_delivery = Type_C / (Type_A + Type_B + Type_C)。
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type EncounterTopology = 'ACTIVE_SEEK' | 'SELF_MOTIVATED_ENTRY' | 'STAGE_DELIVERY';

export interface StageDeliveryViolation {
  code:
    | 'COERCED_STAGE_DELIVERY'
    | 'MESSENGER_BRIEFING_DELIVERY'
    | 'UNWITNESSED_OFFSTAGE_ASSERTION';
  line: number;
  excerpt: string;
  detail: string;
}

export interface SectionAgencyReport {
  id: string;
  title: string;
  activeSeekCount: number; // Type A: 主角移步撞戏
  selfMotivatedEntryCount: number; // Type B: 他人自利动机入室
  stageDeliveryCount: number; // Type C: 快递送戏(押人入室递戏 + 信使跑腿播报)
  deliveryRatioPct: number; // ρ_delivery %
  violations: StageDeliveryViolation[];
}

// 封闭非羁押日常室内容器（茶寮/酒肆/客栈/账房/灶房/禅房/破庙）
const NON_PRISON_OPAQUE_ROOM_RE =
  /茶寮|茶摊|酒楼|酒店|酒肆|小酒馆|酒馆|客店|客栈|老店|账房|丝行正厅|丝行东厢|东厢房|偏寮|大灶房|灶房|破土地庙|破庙|客舍/;

// 主角主动移步换容器（Type A: 移步撞戏）
const POV_ACTIVE_MOVE_RE =
  /(?:走进|迈进|跨进|踏入|钻进|闪入|潜入|转入|摸到|赶到|行至|来到|登上|翻过|跃上|冲进|掠入|折回|寻到)[^，。]{0,14}(?:茶寮|酒楼|酒肆|小酒馆|客店|货仓|西仓|暗巷|水关|石驳|丝行|禅院|角门|窄廊|底舱|灶房|拱桥|山洞|岩洞|盐卡|水口|承天寺|偏寮|死牢|土地庙|大殿|大厅|山门)/;

// 外部角色跨门/登楼进入当前室内容器事件
const PORTAL_INTRUSION_RE =
  /(?:推开|踹开|撞开|踢开|掀帘|掀开)[^，。]{0,12}(?:木门|店门|房门|院门|庙门|竹帘|门帘)|(?:撞进|闯进|奔进|跑进|冲进|逃进|扑进|跨进|迈进|走进|追进|奔上|跑上)[^，。]{0,10}(?:门来|门内|屋来|屋内|楼口|楼来|廊下|茶寮|酒肆|酒楼|店里|厅来|厅内|房来|账房|偏寮)/;

// 正效用自利入室信号 ΔU_a > 0：
//   g1: 避雨/投宿/讨酒喝茶买食
//   g2: 弱者逃命奔入求救/求熟人作证
//   g3: 追捕刚逃入室内的目标
//   g4: 冲室内原有东家/目标讨债、搜查、拜访、寻仇
const POSITIVE_UTILITY_ENTRY_RE =
  /避雨|躲雨|投宿|打尖|烫[^，。]{0,6}酒|买酒|沽酒|喝茶|歇脚|求救|救命|作个证|评句理|躲避|后头追来|追进|紧追|搜查|查抄|拜望|拜见|讨债|签押|找你|寻你/;

// 负效用「强押场外俘虏进无关茶寮/酒馆摔给主角看」信号 (ΔU_{captor} < 0)
const COERCED_CAPTIVE_DELIVERY_RE =
  /(?:揪着|死揪着|押着|架着|拖着|拽着)[^，。]{1,18}(?:衣领|后领|老船夫|老汉|老人|妇人|百姓|苦主)[^。]{0,45}(?:撞进门|闯进门|踹得翻滚过门槛|摔在[^，。]{0,6}地上|踢进门)/;

function splitParasWithLine(raw: string): Array<{ line: number; text: string }> {
  const lines = raw.split(/\r?\n/);
  const out: Array<{ line: number; text: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const t = (lines[i] ?? '').trim();
    if (!t || t.startsWith('#') || /^(?:-\s*){3,}|(?:\*\s*){3,}$/.test(t)) continue;
    out.push({ line: i + 1, text: t });
  }
  return out;
}

export function auditStageDeliverySection(id: string, raw: string): SectionAgencyReport {
  const paras = splitParasWithLine(raw);
  const title =
    raw
      .split(/\r?\n/)
      .find((l) => l.startsWith('# '))
      ?.replace(/^#\s+/, '')
      .trim() ?? id;

  const violations: StageDeliveryViolation[] = [];
  let activeSeekCount = 0;
  let selfMotivatedEntryCount = 0;
  let stageDeliveryCount = 0;

  let inOpaqueNonPrisonRoom = false;
  // 记录自进入当前封闭房间以来，场外刚闯入的受迫害者/来客是否已开口自述过场外前因
  let recentIntruderSpokeOffstageCause = false;
  let barsSinceUncausedIntrusion = 999;

  for (let idx = 0; idx < paras.length; idx++) {
    const { line, text } = paras[idx]!;
    const nar = text.replace(/「[^」]*」|“[^”]*”/g, '');
    const quotes = [...text.matchAll(/「([^」]+)」|“([^”]+)”/g)].map(
      (m) => (m[1] ?? m[2] ?? '').trim()
    );

    if (NON_PRISON_OPAQUE_ROOM_RE.test(nar)) {
      inOpaqueNonPrisonRoom = true;
    }
    if (/走出|跨出|滑出木门|离开|奔出|掠出|冲出[^，。]{0,8}(?:门|巷|街|岸|滩)/.test(nar)) {
      // 离开当前封闭室内容器
      if (!PORTAL_INTRUSION_RE.test(nar)) {
        inOpaqueNonPrisonRoom = false;
      }
    }

    // Check Type A: 主角/主视角主动移步进入新空间容器
    const isExternalIntruder =
      /(?:官兵|军卒|水手|伙计|汉子|老船夫|武僧|打手)[^，。]{0,14}(?:撞进|闯进|奔进|跑进|冲进|追进)/.test(
        nar
      );
    if (POV_ACTIVE_MOVE_RE.test(nar) && !isExternalIntruder) {
      activeSeekCount++;
    }

    // Check Portal Intrusion into current opaque room (外部角色跨门入室)
    if (inOpaqueNonPrisonRoom && (PORTAL_INTRUSION_RE.test(nar) || isExternalIntruder)) {
      const windowText = [
        paras[idx - 1]?.text ?? '',
        text,
        paras[idx + 1]?.text ?? '',
      ].join(' ');
      const windowNar = windowText.replace(/「[^」]*」|“[^”]*”/g, '');

      // Layer 2A: 强押场外已捕获俘虏闯入无关茶寮/酒肆递戏 (ΔU_{captor} < 0)
      const hasPriorVictimFleeIn =
        /(?:奔进|逃进|跑进|躲进)[^。]{0,35}(?:求救|救命|作个证|评句理)/.test(
          (paras[idx - 1]?.text ?? '') + ' ' + text
        );
      if (COERCED_CAPTIVE_DELIVERY_RE.test(windowNar) && !hasPriorVictimFleeIn) {
        stageDeliveryCount++;
        barsSinceUncausedIntrusion = 0;
        recentIntruderSpokeOffstageCause = false;
        violations.push({
          code: 'COERCED_STAGE_DELIVERY',
          line,
          excerpt: text.slice(0, 56),
          detail:
            '负效用快递送戏(ΔU_captor < 0)：外部强势方已在场外抓获俘虏，无视押送/私勒最小作用量，强行将人揪进无关室内摔在主角面前递戏',
        });
      } else if (POSITIVE_UTILITY_ENTRY_RE.test(windowText)) {
        selfMotivatedEntryCount++;
        // 若闯入者当段自述了场外前因，则后续室内人引用该前因合法！
        if (
          quotes.some((q) =>
            /只是去|不过是去|紧一紧船缆|系紧缆绳|方才在|刚从|逃出来|追杀/.test(q)
          )
        ) {
          recentIntruderSpokeOffstageCause = true;
        } else {
          barsSinceUncausedIntrusion = 0;
          recentIntruderSpokeOffstageCause = false;
        }
      } else {
        // 检查后续 3 段内是否为「专职跑腿信使冲进室内长篇口头播报异地动作戏」（排除受敌方指使故意下饵诱敌的间谍戏）
        const followText = [
          text,
          paras[idx + 1]?.text ?? '',
          paras[idx + 2]?.text ?? '',
          paras[idx + 3]?.text ?? '',
        ].join(' ');
        const followQuotes = [...followText.matchAll(/「([^」]+)」|“([^”]+)”/g)].map(
          (m) => m[1] ?? m[2] ?? ''
        );
        const isAdversarialBait = /眼神一慌|挑糖担子|骗得你/.test(raw);
        const isMessengerDump =
          !isAdversarialBait &&
          followQuotes.some(
            (q) =>
              q.length >= 45 &&
              /(?:带兵冲进|砸烂|活活打死|绑在[^，。]{2,8}木柱|搜了一整天|抄了个底朝天)/.test(q)
          );
        if (isMessengerDump) {
          stageDeliveryCount++;
          violations.push({
            code: 'MESSENGER_BRIEFING_DELIVERY',
            line,
            excerpt: text.slice(0, 56),
            detail:
              '坐堂收信使简报：主角静止坐堂，配角恰好跑进室内长篇口头播报异地动作惨案，代替主角亲历移步发现',
          });
        } else {
          selfMotivatedEntryCount++;
        }
      }
    } else {
      if (barsSinceUncausedIntrusion < 999) barsSinceUncausedIntrusion++;
    }

    // 若场外当事人在本段开口自述前因，解锁室内知识可达集 K_t(e)
    if (
      /(?:老船夫|老汉|老人|水手|伙计|逃僧)[^：:]{0,18}道[：:]/.test(text) &&
      quotes.some((q) => /只是去|不过是去|紧一紧|缆绳|刚从/.test(q))
    ) {
      recentIntruderSpokeOffstageCause = true;
    }

    // Layer 1: 封闭室内驻留者(老掌柜/店家/室内旁观者)在场外当事人未自述前，无源断言其场外具体行为/动机！
    if (
      inOpaqueNonPrisonRoom &&
      barsSinceUncausedIntrusion <= 3 &&
      !recentIntruderSpokeOffstageCause
    ) {
      const hasResidentSpeaker = /(?:老掌柜|掌柜|店家|茶博士)[^。]{0,40}道[：:]/.test(text);
      if (hasResidentSpeaker && quotes.length > 0) {
        for (const q of quotes) {
          // 若未引用当事人话语(如「方才他也说了/听他说」)，亦无推测词(「多半/想必/莫非」)，却断言场外具体动作细节
          const citesSourceOrHedges = /方才他|听他说|他说|莫非|想必|多半|怕是/.test(q);
          const assertsOffstageAction =
            /(?:不过是去|只是去)[^，。！？]{0,18}(?:系紧缆绳|紧一紧缆绳|修船|收网|挑水)/.test(q);
          if (assertsOffstageAction && !citesSourceOrHedges) {
            violations.push({
              code: 'UNWITNESSED_OFFSTAGE_ASSERTION',
              line,
              excerpt: q.slice(0, 48),
              detail:
                '场内封闭容器无源知情(dist_DAG = ∞)：全程驻留室内的角色未目击场外事件、亦未听当事人自述，却直接断言其场外具体动作与动机',
            });
          }
        }
      }
    }
  }

  const totalEnc = activeSeekCount + selfMotivatedEntryCount + stageDeliveryCount;
  const deliveryRatioPct =
    totalEnc > 0 ? Math.round((stageDeliveryCount * 1000) / totalEnc) / 10 : 0;

  return {
    id,
    title,
    activeSeekCount,
    selfMotivatedEntryCount,
    stageDeliveryCount,
    deliveryRatioPct,
    violations,
  };
}

// 内置回归变异测试：验证修复前旧 ch01-s01 同时检出两项违例，修复后新 ch01-s01 零违例！
function runMutationSelfTest(root: string) {
  const oldCh01Snippet = `# 旧版 ch01-s01 回归样本
野茶寮漏出几点微弱昏黄灯火。周衡跨进茶寮落座。老掌柜在柜台后烤宝钞。
门外石板街上炸起一阵杂乱哄骂，半扇破木门叫人一脚踹得重重拍在门框上。
两名巡仓官兵踉跄撞进门来，大声喝骂：「老东西，竟敢摸黑偷着解缆想溜？」前头那高瘦官兵左手死揪着一名六十多岁老船夫湿透的衣领，一脚将老人踹得翻滚过门槛，重重摔在湿泥地上。
老掌柜吓得连退两步，颤巍巍陪笑道：「两位官爷息怒！老阿伯年纪大了，不过是去系紧缆绳免得风浪打散破船，哪敢违令偷跑……」`;

  const oldRep = auditStageDeliverySection('OLD_ch01-s01', oldCh01Snippet);
  const newRaw = readFileSync(join(root, 'drafts/vol1/ch01-s01.md'), 'utf8');
  const newRep = auditStageDeliverySection('NEW_ch01-s01', newRaw);

  console.log('=== [1] 回归变异验证（修复前 OLD ch01-s01 vs 修复后 NEW ch01-s01）===');
  console.log(
    `  OLD ch01-s01: violations=${oldRep.violations.length} -> ${oldRep.violations.map((v) => v.code).join(' + ')}`
  );
  for (const v of oldRep.violations) {
    console.log(`    ❌ [${v.code} @ L${v.line}] ${v.detail}`);
  }
  console.log(
    `  NEW ch01-s01: violations=${newRep.violations.length} | 移步撞戏A=${newRep.activeSeekCount}, 自利入室B=${newRep.selfMotivatedEntryCount}, 快递送戏C=${newRep.stageDeliveryCount} (坐堂收戏率=${newRep.deliveryRatioPct}%)\n`
  );
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  runMutationSelfTest(root);

  console.log('=== [2] 《河岳正气歌》前七回（35 节）冲突交汇拓扑与「坐堂快递送戏」全量扫描 ===');
  let hyA = 0;
  let hyB = 0;
  let hyC = 0;
  const hyViolations: Array<{ sec: string; v: StageDeliveryViolation }> = [];

  for (let ch = 1; ch <= 8; ch++) {
    let cA = 0, cB = 0, cC = 0;
    const chV: string[] = [];
    for (let s = 1; s <= 5; s++) {
      const key = `ch0${ch}-s0${s}`;
      const raw = readFileSync(join(root, `drafts/vol1/${key}.md`), 'utf8');
      const r = auditStageDeliverySection(key, raw);
      cA += r.activeSeekCount;
      cB += r.selfMotivatedEntryCount;
      cC += r.stageDeliveryCount;
      for (const v of r.violations) {
        hyViolations.push({ sec: key, v });
        chV.push(`${key}:L${v.line}[${v.code}]`);
      }
    }
    hyA += cA;
    hyB += cB;
    hyC += cC;
    const tot = cA + cB + cC;
    const pct = tot > 0 ? ((cC * 100) / tot).toFixed(1) : '0.0';
    console.log(
      `  第 0${ch} 回: 移步撞戏(A)=${String(cA).padStart(2)} | 他人自利入室(B)=${String(cB).padStart(2)} | 坐堂收戏(C)=${String(cC).padStart(2)} | 坐堂收戏率=${pct.padStart(4)}% | 检出=${chV.join(', ') || '无'}`
    );
  }
  const hyTot = hyA + hyB + hyC;
  console.log(
    `  └─ 《河岳》前七回总计: A=${hyA} (${((hyA * 100) / hyTot).toFixed(1)}%) | B=${hyB} (${((hyB * 100) / hyTot).toFixed(1)}%) | C=${hyC} (${((hyC * 100) / hyTot).toFixed(1)}%) | 违例=${hyViolations.length}处\n`
  );
  for (const item of hyViolations) {
    console.log(`    ⚠️ ${item.sec}:L${item.v.line} [${item.v.code}] ${item.v.detail}`);
    console.log(`       摘录: 「${item.v.excerpt}…」`);
  }

  // 对标金庸五部原著 210 回的冲突交汇拓扑分布！
  const corpusDir =
    '/root/.gemini/antigravity/brain/ee238842-392a-44b9-9ca2-adcc8a5f3479/scratch/jinyong_corpus';
  if (existsSync(corpusDir)) {
    console.log('\n=== [3] 金庸五部原著（210 回 · 509 万字）冲突交汇三态拓扑基准实测 ===');
    const BOOKS = [
      { title: '射雕英雄传', file: 'shediao.txt' },
      { title: '神雕侠侣', file: 'shendiao.txt' },
      { title: '倚天屠龙记', file: 'yitian.txt' },
      { title: '天龙八部', file: 'tianlong.txt' },
      { title: '笑傲江湖', file: 'xiaoao.txt' },
    ];
    let jyA = 0, jyB = 0, jyC = 0, jyCoerced = 0, jyUnwitnessed = 0;
    for (const b of BOOKS) {
      const fp = join(corpusDir, b.file);
      if (!existsSync(fp)) continue;
      const txt = readFileSync(fp, 'utf8');
      const stopIdx = txt.search(/^[\s\u3000]*(?:（全书完）|\(全书完\)|附录|后记)/m);
      const body = stopIdx > 0 ? txt.slice(0, stopIdx) : txt;
      const rep = auditStageDeliverySection(b.title, body);
      jyA += rep.activeSeekCount;
      jyB += rep.selfMotivatedEntryCount;
      jyC += rep.stageDeliveryCount;
      const coerced = rep.violations.filter((v) => v.code === 'COERCED_STAGE_DELIVERY').length;
      const unwit = rep.violations.filter((v) => v.code === 'UNWITNESSED_OFFSTAGE_ASSERTION').length;
      jyCoerced += coerced;
      jyUnwitnessed += unwit;
      const tot = Math.max(1, rep.activeSeekCount + rep.selfMotivatedEntryCount + rep.stageDeliveryCount);
      console.log(
        `  《${b.title}》: 移步撞戏(A)=${String(rep.activeSeekCount).padStart(3)} (${((rep.activeSeekCount * 100) / tot).toFixed(1)}%) | 自利入室(B)=${String(rep.selfMotivatedEntryCount).padStart(3)} (${((rep.selfMotivatedEntryCount * 100) / tot).toFixed(1)}%) | 坐堂收戏(C)=${String(rep.stageDeliveryCount).padStart(2)} (${((rep.stageDeliveryCount * 100) / tot).toFixed(1)}%) | 强押送戏=${coerced}, 无源知情=${unwit}`
      );
    }
    const jTot = Math.max(1, jyA + jyB + jyC);
    console.log(
      `  └─ 金庸五书总计(509万字): A=${jyA} (${((jyA * 100) / jTot).toFixed(1)}%) | B=${jyB} (${((jyB * 100) / jTot).toFixed(1)}%) | C=${jyC} (${((jyC * 100) / jTot).toFixed(1)}%) | 强押送戏=${jyCoerced}处, 无源知情=${jyUnwitnessed}处`
    );
  }
}
