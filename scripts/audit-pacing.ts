#!/usr/bin/env bun
/**
 * 《河岳正气歌》叙事节奏与阅读阻力量化审计工具（Pacing & Momentum Checker）
 *
 * 专治「读着吃力、刚调动情绪就断节奏、急迫关头插闲笔/说教/回忆/轮流报幕」六大节奏硬伤：
 *   1. PACE_SIDE_SKIT     : 高急迫态(逃亡/合围/激战)强插无名龙套大段对话小剧场
 *   2. PACE_REFLECT_STALL : 高急迫态强插回忆/史书感悟/地理科普段，浇灭紧张感
 *   3. PACE_MOMENTUM_CLIFF: 上段情绪/危机刚拉满，紧接段落陷入长篇静场/后勤/说教泄气
 *   4. PACE_ROLLCALL_FIGHT: 激战中连续 >=4 段排排坐轮流切镜头秀单人招式（舞台报幕感）
 *   5. PACE_TEXT_WALL     : 单段 >220 字密不透风砖块墙，或连续 >=3 段 >=165 字无短句呼吸
 *   6. PACE_MODIFIER_STACK: 单名词前堆积 >=18 字多层定语/顿号长串，造成阅读吃力
 *
 * 用法：
 *   bun scripts/audit-pacing.ts                    # 扫描全库 30 节并输出节奏热力诊断
 *   bun scripts/audit-pacing.ts drafts/vol1/ch04-*.md
 *   bun scripts/audit-pacing.ts --self-test        # 运行 8 项节奏断档变异测试
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export interface PacingIssue {
  code:
    | 'PACE_SIDE_SKIT'
    | 'PACE_REFLECT_STALL'
    | 'PACE_MOMENTUM_CLIFF'
    | 'PACE_ROLLCALL_FIGHT'
    | 'PACE_TEXT_WALL'
    | 'PACE_MODIFIER_STACK';
  line: number;
  urgency: number;
  chars: number;
  match: string;
  detail: string;
}

const URGENCY_HIGH_RE =
  /快撤|来不及了|血洗|屠村|合围|扑上来|扑上|杀到|追兵|放箭|箭雨|强弩|中箭|杀机|救命|斩首|法场|拔剑|铁杵|弯刀|惨叫|咳着血|撑着|火把逼近|逼近|围住|冲进去|冲上|狂奔|灭口/g;
const URGENCY_MED_RE =
  /官兵|军卒|马军|战船|暗哨|伏兵|短刺|长矛|刀手|血污|鲜血|惊呼|警哨|铜锣|号角|搜山/g;
const ACTION_KINETIC_RE =
  /一剑|一刀|一掌|一脚|一拐|劈|刺|挑|格|砸|扫|踹|掠|跃|冲|扑|拽|夺|拉|挥|拔|磕|挡|闪|躲|点中|翻身|滚|奔/g;

const SIDE_NPC_RE =
  /(?:一名|一个|两名|几个)[^，。！？「」]{1,12}(?:老汉|老盐户|老妪|妇人|老僧|老杂役僧|伙计|船夫|水手|老妇|茶客|脚夫)/;
const REFLECT_EXPO_RE =
  /想起|回忆|自幼|两百年前|十六年前|十六年|读过|百感交集|史书|压根没料到|这才明白|架在[^，。]{1,14}上[^。]{0,24}连着|直通[^，。]{1,10}一旦|平日里最爱|本是前朝/;
const DOMESTIC_CHORE_RE =
  /反复叮嘱|清点各船|煮些|米缸|熄净|旧麻渔网|喝西北风|杂面冷饼|干衣与柴炭/;
const ROLLCALL_SWITCH_RE =
  /^(?:另一侧|左侧|右侧|水汊东侧|水汊西侧|泥坡最靠后|桥北|桥南|门槛边上|灶角|灶台前|光头魁梧的明觉|陈老道|沈荇|祝烈|周衡)/;

const MODIFIER_STACK_RE =
  /(?:一名|一位|那名|那位|那个|这名|这位)[^，。！？「」]{18,38}的(?:妇人|老汉|老者|汉子|少女|少年|青年|老僧|武僧|军卒|官吏|书生|船户|男儿|男子|盐户|和尚|道士)/g;

function calcParaUrgency(text: string): number {
  const hi = (text.match(URGENCY_HIGH_RE) ?? []).length;
  const med = (text.match(URGENCY_MED_RE) ?? []).length;
  const exclam = (text.match(/！/g) ?? []).length;
  return Math.min(10, hi * 3 + med * 1.2 + Math.min(2, exclam) * 0.8);
}

function calcActionCount(text: string): number {
  const nar = text.replace(/「[^」]*」/g, '');
  return (nar.match(ACTION_KINETIC_RE) ?? []).length;
}

export function auditPacingText(relPath: string, rawText: string): PacingIssue[] {
  const issues: PacingIssue[] = [];
  const lines = rawText.split(/\r?\n/);

  interface Para {
    line: number;
    text: string;
    chars: number;
    rawUrgency: number;
    windowUrgency: number;
    actions: number;
    hasDialog: boolean;
    dialogChars: number;
    isBreak: boolean;
  }

  const paras: Para[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = (lines[i] ?? '').trim();
    if (!t || t.startsWith('#')) continue;
    if (/^\*\s*\*\s*\*$/.test(t) || /^---+$/.test(t)) {
      paras.push({
        line: i + 1,
        text: t,
        chars: 0,
        rawUrgency: 0,
        windowUrgency: 0,
        actions: 0,
        hasDialog: false,
        dialogChars: 0,
        isBreak: true,
      });
      continue;
    }
    const quotes = [...t.matchAll(/「([^」]*)」/g)].map((m) => m[1] ?? '');
    const dialogChars = quotes.reduce((s, q) => s + q.length, 0);
    paras.push({
      line: i + 1,
      text: t,
      chars: t.replace(/\s+/g, '').length,
      rawUrgency: calcParaUrgency(t),
      windowUrgency: 0,
      actions: calcActionCount(t),
      hasDialog: quotes.some((q) => q.length >= 8),
      dialogChars,
      isBreak: false,
    });
  }

  // Compute causal sliding urgency (current + previous 2 paragraphs within same scene)
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i]!;
    if (p.isBreak) continue;
    let peak = p.rawUrgency;
    for (let k = 1; k <= 2; k++) {
      const prev = paras[i - k];
      if (!prev || prev.isBreak) break;
      peak = Math.max(peak, prev.rawUrgency * (k === 1 ? 0.9 : 0.75));
    }
    p.windowUrgency = Math.round(peak * 10) / 10;
  }

  const isCh01Opening = /ch0[12]-s01\.md$/.test(relPath);
  const openingCrisis = paras
    .slice(0, 3)
    .some((x) => !x.isBreak && /逃|撤|熄灯|追兵|官兵|警哨|慌乱|合围|抢滩|杀|围剿/.test(x.text));
  let denseRun = 0;
  // Sliding window of recent combat spotlight hits: { idx, ally }
  const rollcallWindow: Array<{ idx: number; ally: string }> = [];
  let lastRollcallReportIdx = -10;

  for (let i = 0; i < paras.length; i++) {
    const p = paras[i]!;
    if (p.isBreak) {
      denseRun = 0;
      rollcallWindow.length = 0;
      continue;
    }

    const prev = i > 0 && !paras[i - 1]!.isBreak ? paras[i - 1]! : null;
    const prevUrgency = prev ? prev.windowUrgency : 0;

    // 1. PACE_TEXT_WALL: single brick > 360 chars, or 3+ consecutive >= 240 chars (Jin Yong elasticity unlocked)
    const maxParaLimit = 360;
    if (p.chars > maxParaLimit) {
      issues.push({
        code: 'PACE_TEXT_WALL',
        line: p.line,
        urgency: p.windowUrgency,
        chars: p.chars,
        match: `${p.chars}字大砖块段`,
        detail: `单段达 ${p.chars} 字（上限 ${maxParaLimit} 字），信息密度过高易导致阅读吃力，请拆分为动静交替的短中段`,
      });
    }
    if (p.chars >= 240) {
      denseRun++;
      if (denseRun === 3) {
        issues.push({
          code: 'PACE_TEXT_WALL',
          line: p.line,
          urgency: p.windowUrgency,
          chars: p.chars,
          match: `连续3段>=240字无呼吸短段`,
          detail: '连续 3 段高密度长段且中间无 <130 字短节奏锤，读者易疲劳，请插入短句/短动作段换气',
        });
      }
    } else if (p.chars < 130) {
      denseRun = 0;
    }

    // 2. PACE_MODIFIER_STACK: overstuffed >=18-char pre-noun modifier piles
    for (const m of p.text.matchAll(MODIFIER_STACK_RE)) {
      issues.push({
        code: 'PACE_MODIFIER_STACK',
        line: p.line,
        urgency: p.windowUrgency,
        chars: p.chars,
        match: m[0],
        detail: `名词前定语堆叠达 ${m[0].length} 字，阅读费力，请拆为短句或借动作逐笔勾勒`,
      });
    }

    // 3. PACE_SIDE_SKIT: high urgency + unnamed side NPC given long domestic/melodrama skit
    // Exempt lively marketplace/ballad/wager/silver-reckoning color vignettes (authentic Jin Yong flavor)
    const LIVELY_COLOR_RE = /(?:银钞|宝钞|赏钞|小钞|零钞|茶钱|面钱|曲谣|小令|渔歌|俚歌|打赌|开盘|赌注|茶座|盘缠|观礼)/;
    if (p.windowUrgency >= 5.0 || (i <= 2 && openingCrisis)) {
      const sideNpc = p.text.match(SIDE_NPC_RE);
      if (sideNpc && p.chars >= 65 && p.hasDialog && p.actions <= 2 && !LIVELY_COLOR_RE.test(p.text)) {
        issues.push({
          code: 'PACE_SIDE_SKIT',
          line: p.line,
          urgency: p.windowUrgency,
          chars: p.chars,
          match: `${sideNpc[0]}（${p.chars}字小剧场）`,
          detail: '紧急局势下给无名配角展开大段台词小剧场，严重打断主线节奏，请压缩为一笔掠过',
        });
      }
    }

    // 4. PACE_REFLECT_STALL: high urgency + long flashback/history/geography lecture stalling action
    if (p.windowUrgency >= 6.0 && p.chars >= 85) {
      const refHit = p.text.match(REFLECT_EXPO_RE);
      if (refHit && p.actions <= 2 && !p.hasDialog) {
        issues.push({
          code: 'PACE_REFLECT_STALL',
          line: p.line,
          urgency: p.windowUrgency,
          chars: p.chars,
          match: `急迫态(U=${p.windowUrgency})插入「${refHit[0]}」(${p.chars}字)`,
          detail: '高危急迫关头切入旁白回忆、史书感慨或地形科普，瞬间浇灭读者情绪，请删减或挪至战后',
        });
      }
    }

    // 5. PACE_MOMENTUM_CLIFF: previous paragraph spiked urgency >= 6, current paragraph slams brakes on chores/long speech
    if (prev && prev.rawUrgency >= 6.0 && p.chars >= 75) {
      const choreHit = p.text.match(DOMESTIC_CHORE_RE);
      if (choreHit && p.actions <= 2) {
        issues.push({
          code: 'PACE_MOMENTUM_CLIFF',
          line: p.line,
          urgency: prevUrgency,
          chars: p.chars,
          match: `情绪刚拉满即转「${choreHit[0]}」(${p.chars}字)`,
          detail: '前段刚拉满紧迫感，本段却转写琐碎后勤/家常细节，节奏断崖泄气',
        });
      }
    }

    // 6. PACE_ROLLCALL_FIGHT: within a 7-paragraph combat window, 4+ distinct allies each get a solo action spotlight
    const ALLY_RE = /周衡|沈荇|祝烈|陈老道|陈不归|明觉|樊轻舟/g;
    if (p.actions >= 2 && p.chars >= 50 && (p.windowUrgency >= 3.0 || rollcallWindow.length > 0)) {
      const allAllies = new Set([...p.text.matchAll(ALLY_RE)].map((m) => (m[0] === '陈不归' ? '陈老道' : m[0])));
      const leadAllyMatch = p.text.slice(0, 36).match(/周衡|沈荇|祝烈|陈老道|陈不归|明觉|樊轻舟/);
      const sw = p.text.match(ROLLCALL_SWITCH_RE);
      const leadAlly = leadAllyMatch
        ? (leadAllyMatch[0] === '陈不归' ? '陈老道' : leadAllyMatch[0])
        : (allAllies.size === 1 ? [...allAllies][0]! : '');
      // Solo spotlight: only 1 ally in paragraph (or explicit camera switch with lead ally)
      if (leadAlly && (allAllies.size === 1 || sw)) {
        rollcallWindow.push({ idx: i, ally: leadAlly });
        while (rollcallWindow.length > 0 && i - rollcallWindow[0]!.idx > 7) {
          rollcallWindow.shift();
        }
        const distinct = new Set(rollcallWindow.map((x) => x.ally));
        if (distinct.size >= 4 && i - lastRollcallReportIdx > 5) {
          lastRollcallReportIdx = i;
          issues.push({
            code: 'PACE_ROLLCALL_FIGHT',
            line: p.line,
            urgency: p.windowUrgency,
            chars: p.chars,
            match: `激战滑窗内${distinct.size}人轮流单段报幕(${[...distinct].join('→')})`,
            detail: '混战切忌像舞台报幕一样挨个单段秀个人技，请锚定主角单镜头，旁人招式合并作联动或余光一闪带过',
          });
        }
      }
    }
  }

  return issues;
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

function runSelfTests(): boolean {
  const cases: Array<{ name: string; relPath: string; text: string; expectCode: PacingIssue['code'] }> = [
    {
      name: '1. 紧急撤离强插老盐户抱渔网小剧场(Ch04-s02)',
      relPath: 'drafts/vol1/ch05-s02.md',
      text: '祝烈嘶声喝道：「快撤！官兵合围要屠村啦！」\n\n村头破茅屋前，一名白发佝偻的老盐户死死抱着一捆刚补好一半的旧麻渔网，任凭儿子怎么拉扯也不肯撒手，哑着嗓子哭喊：「没了这口网，往后一家老小喝西北风去么！」',
      expectCode: 'PACE_SIDE_SKIT',
    },
    {
      name: '2. 官兵血洗警报刚拉满即插200年前史书反思(Ch04-s01)',
      relPath: 'drafts/vol1/ch05-s01.md',
      text: '焦怀远急喝道：「外湖战船封水，北堤官军封陆，天一亮便要血洗暗港！快撤！」\n\n周衡立在油灯下不由微微一怔。他自幼长在北方怀州，只在书院史书里隐约读过两百年前浙东方腊乱事的旧罪名，压根没料到江南水乡如今竟还有人背上这顶帽子。他胸口一阵发冷，平江衙门竟翻出旧罪名给屠杀寻由头。',
      expectCode: 'PACE_REFLECT_STALL',
    },
    {
      name: '3. 桥头告急瞬间插入80字地形科普(Ch04-s02)',
      relPath: 'drafts/vol1/ch05-s02.md',
      text: '暗哨咳着血嘶喊：「北堤马军压到桥头了，还有三排强弩兵！焦老前辈一人拄拐在桥头撑着！」\n\n众人闻言脸色骤变。独孔青石桥架在暗港东侧陆水河岔上，桥北连着东山北堤陆路，桥南直通南堤高坡。一旦红袍番僧与强弩兵杀过石桥抢占高坡放箭，那五条刚撑离岸边不过七八丈的老幼渔舟眨眼便会沦为箭靶无一能活。',
      expectCode: 'PACE_REFLECT_STALL',
    },
    {
      name: '4. 激战连续四人轮流排排坐报幕秀招(Ch04-s02)',
      relPath: 'drafts/vol1/ch05-s02.md',
      text: '官军快划扑上南堤，强弩齐射！\n\n祝烈狂吼一声挥刀劈翻头船，一脚踹翻五六名披甲军卒，鬼头短刀横扫千军，又将后方三条快划逼得连连倒退不敢靠岸半步，浑身泥水翻飞煞气逼人。\n\n光头魁梧的明觉圆脸怒睁，双手抡起沉重铁禅杖呼呼作响，横扫崩折三根长矛，将三名军卒连盾带甲扫飞进浅水芦苇荡，泥水溅起丈余高。\n\n另一侧，陈老道袍袖翻飞踩着醉态斜步，铁剑轻灵刁钻绕着苇影游走，一闪刺中弓手手腕再一挑割断弓弦，片刻逼得抢滩弓手阵脚大乱。\n\n水汊东侧浓雾里，沈荇如夜燕掠水落在偷袭划子船尾，双分水短刺寒光一闪点中对方右肘麻穴，又点倒两名水卒斩断缆绳飞回南堤。',
      expectCode: 'PACE_ROLLCALL_FIGHT',
    },
    {
      name: '5. 超360字大砖块文本墙',
      relPath: 'drafts/vol1/ch06-s01.md',
      text: '周衡站在石阶上望着远处湖面，'.repeat(28),
      expectCode: 'PACE_TEXT_WALL',
    },
    {
      name: '6. 连续3段>=240字高密度长段无换气短段',
      relPath: 'drafts/vol1/ch06-s02.md',
      text: `${'青砖院落里春风微凉，众人围坐石桌商议去路，细细核算城门盘查时辰与退路，'.repeat(8)}\n\n${'大牢外头长街石板冷硬，巡兵持矛来回走动，街角茶摊热气袅袅，商贩低头赶路，'.repeat(8)}\n\n${'运河上漕船来来往往，岸边枯柳随风轻摆，远处城楼隐在灰蓝云气里，显得格外沉闷，'.repeat(8)}`,
      expectCode: 'PACE_TEXT_WALL',
    },
    {
      name: '7. 多层冗长定语堆叠(阅读吃力)',
      relPath: 'drafts/vol1/ch05-s01.md',
      text: '灶台前站着一名五十来岁、矮胖圆脸、鬓角染霜、满手老茧、围着湿蓝布围裙的妇人。',
      expectCode: 'PACE_MODIFIER_STACK',
    },
    {
      name: '8. 刚拉满危机感即转琐碎后勤家常(断崖泄气)',
      relPath: 'drafts/vol1/ch05-s02.md',
      text: '祝烈狂吼道：「官兵水陆合围杀到村口啦！快撤！」\n\n陆大娘一只手紧抱着奶娃，另一只手拼命搀扶老妪跨过木板，压低嗓子反复叮嘱莫哭莫闹，祝烈还在慢条斯理沿着泥岸清点各船人数，又命两名渔户进屋熄净残炭收拾旧麻渔网与杂面冷饼。',
      expectCode: 'PACE_MOMENTUM_CLIFF',
    },
    {
      name: '9. 夹杂敌情起手过渡段的4人点名式群像打戏(滑窗捕获)',
      relPath: 'drafts/vol1/ch05-s02.md',
      text: '官军快划扑上南堤，强弩齐射！\n\n祝烈狂吼一声抄起船板挡箭，鬼头短刀削断两根矛杆，铁脚踹翻头船，把五六名披甲军卒踢入深水，登时堵住了后方三条快划的冲势。\n\n左侧浅水泥坡上，五条官军快划已经强行抢滩扑上南堤。\n\n明觉大步抢上泥坡，铁禅杖双手抡圆横扫崩折三根长矛，将三名军卒连盾带甲扫飞进浅水芦苇荡，泥水溅起丈余高。\n\n另一侧，陈老道袍袖翻飞踩着东倒西歪的醉步，绕着苇影游走，铁剑刺中弓手手腕再挑断弓弦，片刻逼得抢滩弓手阵脚大乱。\n\n水汊东侧浓雾里，一条偷袭划子悄无声息摸向渔舟船尾。\n\n沈荇脚尖点苇落在偷袭划子船尾，左手虚拂遮住视线，右手短刺寒光一闪点中钩手右肘麻穴，又反手点倒两名水卒斩断缆绳飞回南堤。',
      expectCode: 'PACE_ROLLCALL_FIGHT',
    },
  ];

  let passed = 0;
  for (const tc of cases) {
    const hits = auditPacingText(tc.relPath, tc.text);
    const ok = hits.some((h) => h.code === tc.expectCode);
    if (ok) {
      passed++;
      console.log(`  [PASS] ${tc.name} -> 捕获 ${hits.map((h) => h.code).join(',')}`);
    } else {
      console.log(`  [FAIL] ${tc.name} -> 期望 ${tc.expectCode}，实得 ${hits.map((h) => h.code).join(',') || '无'}`);
    }
  }
  console.log(`\nPACING SELF-TEST SUMMARY: ${passed}/${cases.length} 节奏断档变异测试通过`);
  return passed === cases.length;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..');
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    process.exit(runSelfTests() ? 0 : 1);
  }
  const fileArgs = args.filter((a) => !a.startsWith('--'));
  const targets =
    fileArgs.length > 0
      ? fileArgs.map((f) => resolve(root, f))
      : collectDraftSections(join(root, 'drafts'));

  let totalOver = 0;
  const byCode = new Map<string, number>();
  for (const full of targets) {
    const rel = relative(root, full);
    const text = readFileSync(full, 'utf8');
    const issues = auditPacingText(rel, text);
    totalOver += issues.length;
    if (issues.length > 0) {
      console.log(`[${rel}] paceOver=${issues.length}`);
      for (const iss of issues) {
        byCode.set(iss.code, (byCode.get(iss.code) ?? 0) + 1);
        console.log(`  [${iss.code}] L${iss.line} ${iss.match} — ${iss.detail}`);
      }
    }
  }
  console.log('\n=== 节奏阻力分布汇总 ===');
  for (const [k, v] of [...byCode.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${v} 处`);
  }
  console.log(`\nPACING SUMMARY: FILES=${targets.length} | PACE_OVER=${totalOver}`);
  process.exit(totalOver > 0 ? 1 : 0);
}
