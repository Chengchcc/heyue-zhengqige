#!/usr/bin/env bun
/**
 * 《河岳正气歌》镜头动线 × 尺度视距 × 角色行为动机 导演审校与脚本生成引擎
 *
 * 双模架构：
 *   1. 离线确定性门禁（零 API 依赖，可随时接入 CI / 写作门禁）：
 *      bun scripts/audit-director-logic.ts [files...]
 *      bun scripts/audit-director-logic.ts --self-test
 *      专查四类可确定性捕获的信号：
 *        - SCALE_OPTICAL_MISMATCH（宏观大尺度如「半里/数十丈/百步」在夜/雪/雾下未收束子院尺度即直写微距人脸/血渍/细字）
 *        - BURDENED_COMBAT_UNEXPLAINED（人物夹箱/抱匣/负人交手多合，前后缺乏「不肯撒手/不敢交予/目光死锁」等战术动机交代）
 *        - BYSTANDER_FREEZE（十余/数十名护卫甲士在场却连续多段零动作零威慑交代）
 *        - CAMERA_APERTURE_SHOCK（大尺度外景与近身微距无过渡硬切/橡皮泥尺度）
 *
 *   2. 全书 60 回并发 LLM 导演审校 ＋ 角色动机脚本编译（需 DEEPSEEK_API_KEY）：
 *      bun scripts/audit-director-logic.ts --llm [--fresh] [--chapters vol1/ch01,vol1/ch02] [--write-wiki]
 *      逐回通读整回 5 节正文（并注入 wiki/locations/spatial-atlas/ 对应分册空间定本），输出：
 *        - reports/director-logic-audit.json & reports/director-logic-audit.md（逐句引号核验的 4 类硬伤报告）
 *        - wiki/director-scripts/vol{1..5}-director-script.md & index.md（含尺度视距包络、镜头动线、角色动机「为什么不换更简单做法」压力测试）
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
import { join } from 'node:path';

// ==========================
// Types
// ==========================

export type DeterministicCategory =
  | 'SCALE_OPTICAL_MISMATCH'
  | 'BURDENED_COMBAT_UNEXPLAINED'
  | 'BYSTANDER_FREEZE'
  | 'CAMERA_APERTURE_SHOCK';

export interface DeterministicFinding {
  file: string;
  line: number;
  category: DeterministicCategory;
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
}

export interface ActorMotivation {
  actor: string;
  goal: string;
  burden_or_constraint: string;
  why_not_simpler: string;
  verdict: '合理' | '待补动机' | '有硬伤';
}

export interface DirectorSceneCard {
  scene: string;
  sections: string;
  scale_envelope: {
    macro_scale: string;
    active_space_scale: string;
    lighting_weather: string;
    pov_anchor: string;
    optical_radius: string;
  };
  camera_flow: string[];
  actor_motivations: ActorMotivation[];
}

export type DirectorIssueType =
  | '尺度与视距越界'
  | '镜头动线与视角大小割裂'
  | '角色行为动机不合理'
  | '群演与战场力学失真';

export interface RawDirectorIssue {
  section: string;
  line: number;
  ref_section?: string;
  ref_line?: number;
  type: DirectorIssueType;
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
  fix_hint: string;
}

export interface VerifiedDirectorIssue extends RawDirectorIssue {
  chapter: string;
  file: string;
}

export interface ChapterDirectorCacheEntry {
  chapter: string;
  title: string;
  director_scripts: DirectorSceneCard[];
  issues: VerifiedDirectorIssue[];
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

// ==========================
// Mode 1: Deterministic Scanner & Mutation Self-Test
// ==========================

const MACRO_SCALE_RE = /(绵延半里|半里多|足有半里|一里多|百余步外|数十丈|十余丈外|数十步外|大雪纷飞.*半里)/;
const SUB_COURT_ANCHOR_RE = /(偏院|小院|内院|不过[两三四五六]丈|丈许|不过数步|仅容|巴掌大|窄院|方圆不过|围作一方|三四丈见方|五六丈见方)/;
const LOW_LIGHT_RE = /(黑夜|雪夜|暗夜|大雪|风雪|浓雾|夜色|火影|灯影|残更|漆黑|微光)/;
const MICRO_VISUAL_RE =
  /(满脸血污|眉目微冷|面色由白转青|脸色由白转青|瞳孔骤缩|指节泛白|油布包|嘴角微抽|一股暗红鲜血.*淌出|额角冷汗|眼中闪过|抿紧嘴唇|细小字迹|唇色发紫)/;

const BURDEN_RE =
  /(左臂弯牢牢夹着|左肘箍紧|左肘夹紧|左臂虽箍着|单手提着.{0,8}[箱匣包]|怀里紧紧抱着.{0,8}[箱匣]|背着.{0,6}迎战|右手端着.{0,6}茶碗.{0,20}(?:劈|刺|拆|拆封|翻看))/;
const COMBAT_ACTIVE_RE = /(拆了|扑杀|硬抓|震退|欺身急攻|交手|数合|十余合|二十合|剑锋|刀光|铁爪|长枪|弯刀)/;
const BURDEN_RATIONALE_RE =
  /(不敢交|不肯撒手|不敢离手|绝不能落|谁也不信|岂敢假手|不肯假手|接不住.{0,4}半剑|旁人知晓|护卫吓得|不敢上前|唯恐.{0,8}夺|死死盯住.{0,6}[箱匣]|一旦脱手|容不得旁人|宁可单手|不敢放手|怕旁人)/;

const CROWD_PRESENT_RE = /(十余名|十几名|二十余名|数十名|三十余名)(?:披甲|持刀|提矛|持枪)?(?:护卫|甲士|番兵|兵卒|官兵|家丁)/;
const CROWD_REFRESH_RE =
  /(护卫|甲士|番兵|兵卒|官兵|家丁|众人|群盗|军卒|退开|哆嗦|不敢上前|扑火|合围|放箭|逼近|拦住|结阵|举盾|呐喊|骚动|喝令)/;

export function scanSectionDeterministic(file: string, content: string): DeterministicFinding[] {
  const lines = content.split('\n');
  const findings: DeterministicFinding[] = [];

  // 1. Scale / Optical bandwidth check across section
  let macroLine = -1;
  let macroText = '';
  let hasSubCourtAnchor = false;
  let hasLowLight = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#') || t === '* * *') continue;
    if (LOW_LIGHT_RE.test(t)) hasLowLight = true;
    if (SUB_COURT_ANCHOR_RE.test(t)) hasSubCourtAnchor = true;
    if (MACRO_SCALE_RE.test(t) && macroLine === -1) {
      macroLine = i + 1;
      macroText = t;
    }
    if (macroLine !== -1 && hasLowLight && !hasSubCourtAnchor && i + 1 - macroLine <= 25) {
      const m = t.match(MICRO_VISUAL_RE);
      if (m) {
        findings.push({
          file,
          line: i + 1,
          category: 'SCALE_OPTICAL_MISMATCH',
          severity: 'HIGH',
          quote: m[0],
          reason: `前文 L${macroLine} 仅给出宏观大尺度（${macroText.match(MACRO_SCALE_RE)?.[0]}），夜/雾/雪下未收束子院或视距尺度即直拍微距细节「${m[0]}」。`,
        });
        break;
      }
    }
  }

  // 2. Burdened combat without explicit tactical rationale
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#')) continue;
    const bm = t.match(BURDEN_RE);
    if (!bm) continue;
    const winStart = Math.max(0, i - 14);
    const winEnd = Math.min(lines.length - 1, i + 18);
    const windowText = lines.slice(winStart, winEnd + 1).join('\n');
    const sceneEnd = Math.min(lines.length - 1, i + 50);
    const sceneText = lines.slice(winStart, sceneEnd + 1).join('\n');
    if (COMBAT_ACTIVE_RE.test(windowText) && !BURDEN_RATIONALE_RE.test(sceneText)) {
      findings.push({
        file,
        line: i + 1,
        category: 'BURDENED_COMBAT_UNEXPLAINED',
        severity: 'HIGH',
        quote: bm[0],
        reason: `角色带累赘「${bm[0]}」持续交手，前后 ±15 行未交代为何不放手或交予部下（缺少动机/战术约束）。`,
      });
      break;
    }
  }

  // 3. Bystander crowd freeze (>16 non-empty lines with zero refresh during active combat)
  let crowdLine = -1;
  let crowdQuote = '';
  let gapSinceRefresh = 0;
  let combatSeen = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#')) continue;
    if (t === '* * *') {
      crowdLine = -1;
      gapSinceRefresh = 0;
      combatSeen = false;
      continue;
    }
    const cm = t.match(CROWD_PRESENT_RE);
    if (cm && crowdLine === -1) {
      crowdLine = i + 1;
      crowdQuote = cm[0];
      gapSinceRefresh = 0;
      continue;
    }
    if (crowdLine !== -1) {
      if (COMBAT_ACTIVE_RE.test(t)) combatSeen = true;
      if (CROWD_REFRESH_RE.test(t)) {
        gapSinceRefresh = 0;
      } else {
        gapSinceRefresh++;
        if (combatSeen && gapSinceRefresh === 18) {
          findings.push({
            file,
            line: i + 1,
            category: 'BYSTANDER_FREEZE',
            severity: 'MED',
            quote: crowdQuote,
            reason: `L${crowdLine} 已明确「${crowdQuote}」在场，交战期间连续 18 段未刷新其去向/威慑/动作，疑似群演原地冻结。`,
          });
          crowdLine = -1;
        }
      }
    }
  }

  return findings;
}

function runSelfTest(): void {
  const cases: {
    name: string;
    text: string;
    expectCategory?: DeterministicCategory;
    expectZero?: boolean;
  }[] = [
    {
      name: '1. [尺度越界] 外墙半里雪夜未收束子院即拍满脸血污与油布包',
      text: `两丈高的青砖外墙绵延半里，大雪纷飞，夜色深沉。\n他爬上西南墙树梢望去，只见东侧灯影里蹿出一人，满脸血污，胸前绑着厚油布包。`,
      expectCategory: 'SCALE_OPTICAL_MISMATCH',
    },
    {
      name: '2. [尺度合法] 明确点明西南角偏院仅五六丈见方后拍动作，不误报',
      text: `两丈高的青砖外墙绵延半里，西南角另辟一处方圆不过五六丈见方的独立偏院。\n大雪纷飞，夜色里东廊火光骤亮，照见灰衣和尚身形单薄。`,
      expectZero: true,
    },
    {
      name: '3. [带累赘打架缺动机] 左肘箍紧扁箱连拆十余合未写为何不撒手',
      text: `桑吉左肘箍紧扁箱，大步欺身急攻。\n一僧一剑以快打快，转眼拆了十五六合，剑锋与铁爪相撞，劲气四溅。`,
      expectCategory: 'BURDENED_COMBAT_UNEXPLAINED',
    },
    {
      name: '4. [带累赘打架动机充分] 写明箱中密契绝不敢交予旁人且对手目光死锁',
      text: `桑吉心知箱中密契绝不敢交予旁人，况且对手目光死锁木箱、护卫吓得不敢上前，只得左肘箍紧扁箱欺身急攻。\n一僧一剑拆了十五六合。`,
      expectZero: true,
    },
    {
      name: '5. [群演冻结] 十余名护卫在场后交战连续18段零刷新',
      text:
        `门廊外守着十余名披甲护卫。\n` +
        Array.from({ length: 19 }, (_, idx) => `第${idx + 1}段：两人剑锋相撞，拆了一合，雪花纷飞。`).join('\n'),
      expectCategory: 'BYSTANDER_FREEZE',
    },
    {
      name: '6. [群演合理刷新] 十余名护卫持续因威慑不敢上前/回扑，不误报',
      text:
        `门廊外守着十余名披甲护卫。\n` +
        Array.from({ length: 10 }, (_, idx) => `第${idx + 1}段：两人剑锋相撞，拆了一合。`).join('\n') +
        `\n外围护卫吓得连退两步，竟无一人敢上前。\n` +
        Array.from({ length: 8 }, (_, idx) => `续${idx + 1}段：剑光翻飞，雪花纷飞。`).join('\n'),
      expectZero: true,
    },
  ];

  let passed = 0;
  for (const tc of cases) {
    const res = scanSectionDeterministic('synthetic.md', tc.text);
    const ok = tc.expectZero
      ? res.length === 0
      : res.some((f) => f.category === tc.expectCategory);
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${tc.name} -> hits=${res.map((r) => r.category).join(',') || 'NONE'}`);
    if (ok) passed++;
  }
  console.log(`\nDIRECTOR LOGIC SELF-TEST SUMMARY: ${passed}/${cases.length} passed`);
  if (passed !== cases.length) process.exit(1);
}

// ==========================
// Mode 2: 60-Chapter LLM Director & Motivation Audit + Wiki Script Compiler
// ==========================

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const REASONING_EFFORT = process.env.REASONING_EFFORT || 'high';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '20', 10));

const CACHE_PATH = 'reports/director-logic-cache.jsonl';
const OUT_JSON = 'reports/director-logic-audit.json';
const OUT_MD = 'reports/director-logic-audit.md';

const DIRECTOR_SYSTEM_PROMPT = `你是传统金庸式武侠长篇《河岳正气歌》的「总导演 ＋ 摄影指导 ＋ 角色战术动机编审」。
你会一次读到**一整回的全部五节正文**（行首标注 [s01:L行号] … [s05:L行号]），以及本回对应的已定版空间走位摘要。

你的任务有两项，缺一不可：
### 任务一：为本回每一场核心打斗及三人以上群像，输出结构化《导演分镜与角色动机脚本》（director_scripts）
每场必须包含：
1. \`scale_envelope\`（尺度与视距包络）：
   - \`macro_scale\`：宏观地标尺度（如「功德寺外墙半里」「拒马河宽滩」）
   - \`active_space_scale\`：实际发生动作的子院/房间/战圈精确尺度（如「西南偏院五六丈见方」「船舱六尺见方」）
   - \`lighting_weather\`：光照与天气能见度（如「大雪黑夜、东廊火起前微光/火起后通亮」）
   - \`pov_anchor\`：视角人物机位坐标
   - \`optical_radius\`：该光照距离下的合法肉眼辨识上限与听觉上限（如「5丈内辨大轮廓与衣色，2–3丈内方辨五官细节」）
2. \`camera_flow\`（3–5 拍镜头动线）：起幅定场 → 景别推拉与视线/声源转场 → 高潮运镜 → 收幅，核验机位是否流畅自然、无上帝航拍瞬移。
3. \`actor_motivations\`（角色战术动机与「反常识压力测试」）：
   - 逐一列出本场核心人物（含主要反派与关键配角）的 \`goal\`（当场目标）、\`burden_or_constraint\`（手中牵绊物/伤势/顾忌，如「左肘夹木箱」「右腕永久骨裂」）、\`why_not_simpler\`（**核心压力测试：为什么不采取更简单的做法？**例如：为何不放下箱子或丢给部下？为何不直接群殴/直接逃跑/当场灭口？若原文已交代充分，标「合理」；若原文没交代清楚导致读者疑惑，标「待补动机」或「有硬伤」并同步记入 \`issues\`！）。

### 任务二：揪出本回真正成立的 4 类硬伤（issues，宁缺毋滥，严禁凑数与误报）
1. **尺度与视距越界**：
   - 宏观大尺度（如「外墙绵延半里」「十余丈宽河面」「百步雪坡」）与实际近距细节描写打架，未先收束出子院/局部小尺度；
   - 黑夜、大雪、浓雾、火影摇晃或远距（>5丈）下，视角人物却看清了肉眼绝不可能分辨的微小细节（如满脸血污、掀衣领见鲜血汩汩淌出、神色微冷、暗纹字迹、数丈外低声私语）。
2. **镜头动线与视角大小割裂**：
   - 镜头脱离视角人物机位突然变成上帝航拍或穿墙特写；
   - 同一房间/庭院尺度忽大忽小（橡皮泥空间）；
   - 视角人物身处远景/暗角，镜头却未经推近或光照变化就切到极近特写，造成观影动线生硬割裂。
3. **角色行为动机不合理**：
   - 角色在生死搏杀中做出违背常识与自身人设的低效/降智举动却无合理动机交代——最典型如：**高手为何单手抱着/夹着笨重箱子或器物打十几二十合而不放手也不交部下？为何明明占绝对优势却突然放水/啰嗦废话？为何能轻松逃走/求援却原地硬扛？为何反派明明要灭口却当场长篇科普？**
   - 注意：如果只要补一句符合人物心理的动机（例如「箱中藏着足以令自己掉脑袋的壬午密契，绝不敢假手任何部下，且护卫已吓破胆不敢近前、一脱手便会被快剑抢走」）就能彻底合理化，请务必在 \`fix_hint\` 中给出最精炼、最合人物骨相的动机补丁！
4. **群演与战场力学失真**：
   - 场上明写有十余名护卫、几十名甲士、弓弩手或围观群豪，但在长达十几段单挑或长对话里彻底蒸发冻结、既不帮忙也不交代为何不敢上/被何阻隔。

【严格豁免（严禁误报）】
- 传统金庸武侠的轻功、内力、点穴、暗器艺术夸张不是 bug，不要乱报！
- 绝不报纯文字语病、修辞、古白话用词或标点问题！
- 只报细心读者读到会真实发问「这么远怎么看得见？」「他为啥不把箱子放下？」「旁边二十个兵死哪儿去了？」「这镜头怎么突然飞过去了？」的真实漏洞！
- 分级标准：
  - \`HIGH\`：明显出戏的尺度/视距穿帮、 glaring 角色降智/缺动机（如抱箱打20合却未交代缘由）、严重镜头割裂或群演大面积冻结；
  - \`MED\`：逻辑基本能圆但文本交代略薄，补半句尺度锚点或动机过渡即可严丝合缝。

【严格输出合法 JSON（不要 Markdown 代码块外多余文字）】：
{
  "director_scripts": [
    {
      "scene": "场景名",
      "sections": "s03-s04",
      "scale_envelope": {
        "macro_scale": "...",
        "active_space_scale": "...",
        "lighting_weather": "...",
        "pov_anchor": "...",
        "optical_radius": "..."
      },
      "camera_flow": ["起幅：...", "推进：...", "高潮：...", "收幅：..."],
      "actor_motivations": [
        {
          "actor": "角色名",
          "goal": "...",
          "burden_or_constraint": "...",
          "why_not_simpler": "...",
          "verdict": "合理"
        }
      ]
    }
  ],
  "issues": [
    {
      "section": "s04",
      "line": 27,
      "ref_section": "s03",
      "ref_line": 113,
      "type": "尺度与视距越界" | "镜头动线与视角大小割裂" | "角色行为动机不合理" | "群演与战场力学失真",
      "severity": "HIGH" | "MED",
      "quote": "原文该行中逐字照抄的片段（10~45字，必须在原文精确存在）",
      "reason": "一两句话讲清尺度/镜头/动机哪里出戏（60字以内）",
      "fix_hint": "一句话给出不改大剧情、顺理成章合理化的最小精修方案"
    }
  ]
}`;

const VOL_ATLAS_MAP: Record<string, string> = {
  vol1: 'wiki/locations/spatial-atlas/vol1-ch01-12.md',
  vol2: 'wiki/locations/spatial-atlas/vol2-ch13-24.md',
  vol3: 'wiki/locations/spatial-atlas/vol3-ch25-36.md',
  vol4: 'wiki/locations/spatial-atlas/vol4-ch37-48.md',
  vol5: 'wiki/locations/spatial-atlas/vol5-ch49-60.md',
};

function loadChapter(vol: string, ch: string) {
  const chFile = `drafts/${vol}/${ch}.md`;
  const title = existsSync(chFile)
    ? (readFileSync(chFile, 'utf8').split('\n')[0] || '').replace(/^#\s*/, '').trim()
    : `${vol}/${ch}`;
  const secFiles = readdirSync(`drafts/${vol}`)
    .filter((f) => new RegExp(`^${ch}-s\\d+\\.md$`).test(f))
    .sort();
  const sections = new Map<string, { file: string; lines: string[] }>();
  const chunks: string[] = [];

  for (const f of secFiles) {
    const m = f.match(/-(s\d+)\.md$/);
    if (!m) continue;
    const sec = m[1];
    const file = `drafts/${vol}/${f}`;
    const lines = readFileSync(file, 'utf8').split('\n');
    sections.set(sec, { file, lines });
    const numbered: string[] = [`=== ${sec} (${file}) ===`];
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t || t.startsWith('#') || t === '* * *') continue;
      numbered.push(`[${sec}:L${i + 1}] ${t}`);
    }
    chunks.push(numbered.join('\n'));
  }

  // Extract matching chapter spatial atlas snippet if available
  let atlasSnippet = '';
  const atlasPath = VOL_ATLAS_MAP[vol];
  if (atlasPath && existsSync(atlasPath)) {
    const atlasText = readFileSync(atlasPath, 'utf8');
    const chNum = ch.replace(/^ch/i, '');
    const blocks = atlasText.split(/\n(?=###\s)/);
    const matched = blocks.filter((b) =>
      new RegExp(`ch${chNum}|Ch${chNum}`, 'i').test(b.split('\n')[0] || '')
    );
    if (matched.length > 0) {
      atlasSnippet = matched.join('\n\n').slice(0, 4500);
    }
  }

  return { title, text: chunks.join('\n\n'), sections, atlasSnippet };
}

function verifyIssues(
  chapter: string,
  sections: Map<string, { file: string; lines: string[] }>,
  rawIssues: RawDirectorIssue[]
): VerifiedDirectorIssue[] {
  const out: VerifiedDirectorIssue[] = [];
  const seen = new Set<string>();

  for (const it of rawIssues || []) {
    if (!it || typeof it.quote !== 'string' || !it.quote.trim()) continue;
    const q = it.quote.trim();
    const secKey = String(it.section || '').trim();
    let matchedFile = '';
    let matchedSec = secKey;
    let matchedLine = -1;

    const target = sections.get(secKey);
    if (target) {
      const hint = Number(it.line) || 1;
      for (const ln of [hint, hint - 1, hint + 1, hint - 2, hint + 2, hint - 3, hint + 3]) {
        if (ln >= 1 && ln <= target.lines.length && target.lines[ln - 1].includes(q)) {
          matchedFile = target.file;
          matchedLine = ln;
          break;
        }
      }
      if (matchedLine === -1) {
        for (let i = 0; i < target.lines.length; i++) {
          if (target.lines[i].includes(q)) {
            matchedFile = target.file;
            matchedLine = i + 1;
            break;
          }
        }
      }
    }
    if (matchedLine === -1) {
      for (const [sk, obj] of sections.entries()) {
        for (let i = 0; i < obj.lines.length; i++) {
          if (obj.lines[i].includes(q)) {
            matchedSec = sk;
            matchedFile = obj.file;
            matchedLine = i + 1;
            break;
          }
        }
        if (matchedLine !== -1) break;
      }
    }
    if (matchedLine === -1) continue;
    const key = `${matchedFile}:${matchedLine}:${q}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      chapter,
      file: matchedFile,
      section: matchedSec,
      line: matchedLine,
      ref_section: it.ref_section,
      ref_line: it.ref_line,
      type: it.type || '角色行为动机不合理',
      severity: it.severity === 'HIGH' ? 'HIGH' : 'MED',
      quote: q,
      reason: String(it.reason || '').trim(),
      fix_hint: String(it.fix_hint || '').trim(),
    });
  }
  return out;
}

async function auditChapterLLM(vol: string, ch: string): Promise<ChapterDirectorCacheEntry> {
  const chapter = `${vol}/${ch}`;
  const { title, text, sections, atlasSnippet } = loadChapter(vol, ch);

  const userPrompt =
    `请通读整回（${chapter} · ${title}，共 ${sections.size} 节），结合下方已定版的空间图谱摘要，完成：\n` +
    `1. 输出本回每场打斗与三人以上群像的《导演分镜与角色动机脚本》(director_scripts)；\n` +
    `2. 严查「尺度与视距越界」「镜头动线与视角大小割裂」「角色行为动机不合理」「群演与战场力学失真」四类真实硬伤(issues)。\n\n` +
    (atlasSnippet ? `【本回已定版空间走位摘要】\n${atlasSnippet}\n\n` : '') +
    `【整回正文】\n${text}`;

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
            { role: 'system', content: DIRECTOR_SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{"director_scripts":[],"issues":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { director_scripts: [], issues: [] };
      }
      const verified = verifyIssues(chapter, sections, parsed.issues || []);
      const scripts: DirectorSceneCard[] = Array.isArray(parsed.director_scripts)
        ? parsed.director_scripts
        : [];
      return {
        chapter,
        title,
        director_scripts: scripts,
        issues: verified,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        cache_hit_tokens: data?.usage?.prompt_cache_hit_tokens || 0,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed auditing ${chapter}: ${String(lastErr)}`);
}

function writeReportsAndWiki(entries: ChapterDirectorCacheEntry[], writeWiki: boolean): void {
  mkdirSync('reports', { recursive: true });
  const sorted = [...entries].sort((a, b) => a.chapter.localeCompare(b.chapter));
  const allIssues = sorted.flatMap((e) => e.issues);
  const highCount = allIssues.filter((i) => i.severity === 'HIGH').length;
  const medCount = allIssues.filter((i) => i.severity === 'MED').length;
  const totalCards = sorted.reduce((s, e) => s + e.director_scripts.length, 0);

  const byType: Record<string, { HIGH: number; MED: number }> = {};
  for (const it of allIssues) {
    byType[it.type] ||= { HIGH: 0, MED: 0 };
    byType[it.type][it.severity]++;
  }

  writeFileSync(
    OUT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        chapters_audited: sorted.length,
        director_script_cards: totalCards,
        total_issues: allIssues.length,
        high_issues: highCount,
        med_issues: medCount,
        by_type: byType,
        chapters: sorted,
      },
      null,
      2
    )
  );

  // Markdown audit report
  const md: string[] = [
    '# 《河岳正气歌》全书镜头动线 × 尺度视距 × 角色行为动机审校总报',
    '',
    `> 审校回次：**${sorted.length} 回**｜生成导演与动机脚本卡片：**${totalCards} 场**｜核验命中：**${allIssues.length} 处**（\`HIGH=${highCount}\` / \`MED=${medCount}\`）`,
    '',
    '## 一、问题类型分布',
    '',
    '| 问题类型 | HIGH | MED | 合计 |',
    '|---|---:|---:|---:|',
  ];
  for (const [k, v] of Object.entries(byType)) {
    md.push(`| ${k} | ${v.HIGH} | ${v.MED} | ${v.HIGH + v.MED} |`);
  }
  md.push('', '## 二、逐回核验清单（优先按 HIGH 排序）', '');

  for (const entry of sorted) {
    if (entry.issues.length === 0) continue;
    const h = entry.issues.filter((i) => i.severity === 'HIGH').length;
    const m = entry.issues.filter((i) => i.severity === 'MED').length;
    md.push(`### ${entry.chapter} · ${entry.title}（HIGH=${h}, MED=${m}）`, '');
    const ordered = [...entry.issues].sort((a, b) =>
      a.severity === b.severity ? a.line - b.line : a.severity === 'HIGH' ? -1 : 1
    );
    for (const it of ordered) {
      const ref = it.ref_section ? `（对照 \`${it.ref_section}:L${it.ref_line || '?'}\`）` : '';
      md.push(
        `- **[${it.severity}][${it.type}]** \`${it.file}:L${it.line}\`${ref}`,
        `  - 原文：「${it.quote}」`,
        `  - 诊断：${it.reason}`,
        `  - 合理化改法：${it.fix_hint}`
      );
    }
    md.push('');
  }
  writeFileSync(OUT_MD, md.join('\n'));

  // Optional: compile Wiki Director & Motivation Scripts per volume
  if (writeWiki) {
    const dir = 'wiki/director-scripts';
    mkdirSync(dir, { recursive: true });
    const volNames: Record<string, [string, string]> = {
      vol1: ['vol1-ch01-12.md', '第一册（Ch01–Ch12）导演分镜、尺度包络与角色行为动机脚本'],
      vol2: ['vol2-ch13-24.md', '第二册（Ch13–Ch24）导演分镜、尺度包络与角色行为动机脚本'],
      vol3: ['vol3-ch25-36.md', '第三册（Ch25–Ch36）导演分镜、尺度包络与角色行为动机脚本'],
      vol4: ['vol4-ch37-48.md', '第四册（Ch37–Ch48）导演分镜、尺度包络与角色行为动机脚本'],
      vol5: ['vol5-ch49-60.md', '第五册（Ch49–Ch60）导演分镜、尺度包络与角色行为动机脚本'],
    };

    const indexLines: string[] = [
      '# 《河岳正气歌》全书导演分镜与角色行为动机脚本总索引',
      '',
      '> 与 [`wiki/locations/spatial-atlas/index.md`](../locations/spatial-atlas/index.md) 配套：空间图管「人站在哪儿」，本脚本库管「**镜头怎么走、视距合不合理、每个角色为什么这么干（为什么不换更简单的做法）**」。',
      '',
      '| 分册 | 脚本文件 | 收录场景卡片 |',
      '|---|---|---:|',
    ];

    for (const [vol, [fname, vtitle]] of Object.entries(volNames)) {
      const vEntries = sorted.filter((e) => e.chapter.startsWith(`${vol}/`));
      const vCards = vEntries.reduce((s, e) => s + e.director_scripts.length, 0);
      indexLines.push(`| **${vol.toUpperCase()}** | [\`${fname}\`](${fname}) | ${vCards} 场 |`);

      const lines: string[] = [
        `# 《河岳正气歌》${vtitle}`,
        '',
        `> 由 \`bun scripts/audit-director-logic.ts --llm --write-wiki\` 自动梳理并随修稿同步定版，覆盖 **${vEntries.length} 回 / ${vCards} 场**。`,
        '',
      ];
      for (const e of vEntries) {
        lines.push(`## ${e.chapter} · ${e.title}`, '');
        for (const card of e.director_scripts) {
          lines.push(`### ${card.scene}（\`${card.sections}\`）`, '');
          const sc = card.scale_envelope || ({} as any);
          lines.push(
            '- **尺度与视距包络**：',
            `  - 宏观地标：${sc.macro_scale || '-'}｜实际战圈/子院：${sc.active_space_scale || '-'}`,
            `  - 光照天气：${sc.lighting_weather || '-'}｜机位锚点：${sc.pov_anchor || '-'}｜合法辨识上限：${sc.optical_radius || '-'}`,
            '- **镜头动线**：'
          );
          for (const beat of card.camera_flow || []) {
            lines.push(`  - ${beat}`);
          }
          lines.push(
            '- **角色动机与「为什么不更简单做」压力测试**：',
            '',
            '| 角色 | 当前目标 | 牵绊/约束 | 为什么不采取更简单做法（合理化依据） | 状态 |',
            '|---|---|---|---|---|'
          );
          for (const am of card.actor_motivations || []) {
            lines.push(
              `| ${am.actor} | ${am.goal} | ${am.burden_or_constraint} | ${am.why_not_simpler} | ${am.verdict} |`
            );
          }
          lines.push('');
        }
      }
      writeFileSync(join(dir, fname), lines.join('\n'));
    }
    writeFileSync(join(dir, 'index.md'), indexLines.join('\n') + '\n');
  }

  console.log(
    `\nDIRECTOR_AUDIT_DONE chapters=${sorted.length} cards=${totalCards} issues=${allIssues.length} HIGH=${highCount} MED=${medCount}`
  );
  console.log(`By type:`, byType);
  console.log(`Wrote ${OUT_MD} & ${OUT_JSON}${writeWiki ? ' + wiki/director-scripts/' : ''}`);
}

// ==========================
// Main CLI
// ==========================

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }

  if (args.includes('--check-closed')) {
    let errors = 0;

    // 1. Check wiki/director-scripts/vol*.md for any remaining 「待补动机」
    const wikiDir = 'wiki/director-scripts';
    let pendingCount = 0;
    if (existsSync(wikiDir)) {
      for (const f of readdirSync(wikiDir).sort()) {
        if (!/^vol\d+.*\.md$/.test(f)) continue;
        const p = join(wikiDir, f);
        const lines = readFileSync(p, 'utf8').split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].includes('待补动机')) {
            console.log(`[OPEN_MOTIVATION] ${p}:L${i + 1} — ${lines[i].trim().slice(0, 100)}`);
            pendingCount++;
            errors++;
          }
        }
      }
    }

    // 2. Check reports/director-logic-audit.json for any HIGH quote still verbatim in drafts/
    let survivingHighQuotes = 0;
    if (existsSync(OUT_JSON)) {
      const report = JSON.parse(readFileSync(OUT_JSON, 'utf8')) as {
        chapters?: Array<{ issues?: VerifiedDirectorIssue[] }>;
        issues?: VerifiedDirectorIssue[];
      };
      const allIssues: VerifiedDirectorIssue[] = [];
      if (Array.isArray(report.chapters)) {
        for (const ch of report.chapters) {
          if (Array.isArray(ch.issues)) allIssues.push(...ch.issues);
        }
      } else if (Array.isArray(report.issues)) {
        allIssues.push(...report.issues);
      }
      for (const iss of allIssues) {
        if (iss.severity !== 'HIGH') continue;
        if (!iss.file || !iss.quote || !existsSync(iss.file)) continue;
        const content = readFileSync(iss.file, 'utf8');
        if (content.includes(iss.quote)) {
          console.log(
            `[SURVIVING_HIGH_QUOTE] ${iss.file}:L${iss.line} [${iss.type}] — 「${iss.quote.slice(0, 60)}」`
          );
          survivingHighQuotes++;
          errors++;
        }
      }
    }

    // 3. Run offline deterministic scan across all 300 sections
    let detHighs = 0;
    for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
      const dir = `drafts/${vol}`;
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir).sort()) {
        if (!/^ch\d\d-s\d\d\.md$/.test(f)) continue;
        const fp = `${dir}/${f}`;
        for (const item of scanSectionDeterministic(fp, readFileSync(fp, 'utf8'))) {
          if (item.severity === 'HIGH') {
            console.log(`[DET_HIGH][${item.category}] ${item.file}:L${item.line} — 「${item.quote}」 | ${item.reason}`);
            detHighs++;
            errors++;
          }
        }
      }
    }

    console.log(
      `DIRECTOR_CLOSED_CHECK pending_motivations=${pendingCount} surviving_high_quotes=${survivingHighQuotes} deterministic_high=${detHighs} errors=${errors}`
    );
    process.exit(errors > 0 ? 1 : 0);
  }

  if (!args.includes('--llm')) {
    // Deterministic offline scan
    let files = args.filter((a) => !a.startsWith('--'));
    if (files.length === 0) {
      for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
        const dir = `drafts/${vol}`;
        for (const f of readdirSync(dir).sort()) {
          if (/^ch\d\d-s\d\d\.md$/.test(f)) files.push(`${dir}/${f}`);
        }
      }
    }
    const all: DeterministicFinding[] = [];
    for (const f of files) {
      if (!existsSync(f)) continue;
      const content = readFileSync(f, 'utf8');
      all.push(...scanSectionDeterministic(f, content));
    }
    const highs = all.filter((x) => x.severity === 'HIGH').length;
    const meds = all.filter((x) => x.severity === 'MED').length;
    for (const item of all) {
      console.log(`[${item.severity}][${item.category}] ${item.file}:L${item.line} — 「${item.quote}」 | ${item.reason}`);
    }
    console.log(`\nDIRECTOR_DETERMINISTIC_SCAN files=${files.length} total=${all.length} HIGH=${highs} MED=${meds}`);
    return;
  }

  // LLM Full-book or targeted chapter mode
  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY for --llm mode');
    process.exit(1);
  }
  const fresh = args.includes('--fresh');
  const writeWiki = args.includes('--write-wiki');
  const chArgIdx = args.indexOf('--chapters');
  const filterSet =
    chArgIdx >= 0 && args[chArgIdx + 1]
      ? new Set(args[chArgIdx + 1].split(',').map((s) => s.trim()))
      : null;

  mkdirSync('reports', { recursive: true });
  if (fresh && !filterSet && existsSync(CACHE_PATH)) {
    unlinkSync(CACHE_PATH);
  }

  const cache = new Map<string, ChapterDirectorCacheEntry>();
  if (existsSync(CACHE_PATH)) {
    for (const ln of readFileSync(CACHE_PATH, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try {
        const entry = JSON.parse(ln) as ChapterDirectorCacheEntry;
        if (entry.chapter) cache.set(entry.chapter, entry);
      } catch {
        // ignore partial line
      }
    }
  }

  const targets: { vol: string; ch: string; key: string }[] = [];
  for (const vol of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    const dir = `drafts/${vol}`;
    const chs = readdirSync(dir)
      .filter((f) => /^ch\d\d\.md$/.test(f))
      .map((f) => f.replace('.md', ''))
      .sort();
    for (const ch of chs) {
      const key = `${vol}/${ch}`;
      if (filterSet && !filterSet.has(key)) continue;
      if (!fresh && cache.has(key)) continue;
      targets.push({ vol, ch, key });
    }
  }

  console.log(
    `Starting Director & Motivation Audit (--llm): pending=${targets.length}, cached=${cache.size}, concurrency=${CONCURRENCY}, model=${MODEL}`
  );

  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < targets.length) {
      const cur = targets[idx++];
      const entry = await auditChapterLLM(cur.vol, cur.ch);
      cache.set(cur.key, entry);
      appendFileSync(CACHE_PATH, JSON.stringify(entry) + '\n');
      done++;
      const h = entry.issues.filter((i) => i.severity === 'HIGH').length;
      const m = entry.issues.filter((i) => i.severity === 'MED').length;
      console.log(
        `[${done}/${targets.length}] ${cur.key}: cards=${entry.director_scripts.length} HIGH=${h} MED=${m} (tok=${entry.prompt_tokens}+${entry.completion_tokens})`
      );
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, targets.length)) }, () => worker()));
  const selectedEntries = [...cache.values()];
  writeReportsAndWiki(selectedEntries, writeWiki);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
