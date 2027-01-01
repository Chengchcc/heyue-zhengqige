#!/usr/bin/env bun
/**
 * 《河岳正气歌》武侠古白话语病规则扫描器（第一层确定性漏斗）
 *
 * 用法：
 *   bun scripts/audit-grammar.ts                     # 扫描全书 300 个分节文件，输出汇总 + 报告
 *   bun scripts/audit-grammar.ts drafts/vol1/ch01-s*.md
 *   bun scripts/audit-grammar.ts --json reports/grammar-candidates.json
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';

export interface GrammarFinding {
  file: string;
  line: number;
  category:
    | 'STATIC_RESULTATIVE'
    | 'REDUNDANT_PLEONASM'
    | 'SYNTAX_TANGLE'
    | 'MODERN_CLUNKY'
    | 'DE_MISUSE'
    | 'DOUBLED_TYPO'
    | 'NEAR_REPEAT'
    | 'SUBJECT_DRIFT';
  severity: 'HIGH' | 'MED';
  match: string;
  reason: string;
  sentence: string;
}

function stripQuotes(s: string): string {
  return s.replace(/「[^」]*」/g, '「…」').replace(/『[^』]*』/g, '『…』');
}

function splitSentences(line: string): string[] {
  const out: string[] = [];
  let buf = '';
  let inQ = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    buf += ch;
    if (ch === '「' || ch === '『') inQ++;
    else if (ch === '」' || ch === '』') inQ = Math.max(0, inQ - 1);
    else if (inQ === 0 && (ch === '。' || ch === '！' || ch === '？')) {
      if (buf.trim()) out.push(buf.trim());
      buf = '';
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

export function scanFile(file: string): GrammarFinding[] {
  const findings: GrammarFinding[] = [];
  const lines = readFileSync(file, 'utf8').split('\n');

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx].trim();
    if (!raw || raw.startsWith('#') || raw === '* * *') continue;
    const lineNo = idx + 1;

    for (const sent of splitSentences(raw)) {
      const narr = stripQuotes(sent);

      // 1. 静态物误用动态结果补语（绣出/刻出/印出/题出 等）
      const mStatic = narr.match(
        /(?:旗心|旗面|幡面|匾额|牌匾|石碑|碑面|碑身|木牌|铁牌|铜牌|腰牌|军牌|匣盖|匣面|盒盖|墙面|门额|袍襟|袖口|扇面|纸面|信皮|册面)[^，。；]{0,6}?(?:绣出|刻出|印出|题出|画出|写着[^，。]{0,4}出)/
      );
      if (mStatic && !/(?:亲手|拿|用|以|刚|才|连夜|一刀|一笔|顺手)/.test(sent.slice(Math.max(0, sent.indexOf(mStatic[0]) - 8), sent.indexOf(mStatic[0])))) {
        findings.push({
          file,
          line: lineNo,
          category: 'STATIC_RESULTATIVE',
          severity: 'HIGH',
          match: mStatic[0],
          reason: '静态器物表面已存字画误用动态补语「…出」，宜改「…着」',
          sentence: sent,
        });
      }

      // 2. 语义重复 / 病句重词
      const pleonasms: [RegExp, string][] = [
        [/(?:约莫|大约|约摸|大概)[^，。！？；]{1,10}(?:左右|上下)/, '「约莫/大约」与「左右/上下」语义重复'],
        [/(?:几乎|险些|差点|几乎要)[^，。！？；]{0,8}(?:几乎|险些|差点)/, '近似副词重复叠用'],
        [/(?:十分|极其|非常|格外)[^，。！？；]{0,4}(?:十分|极其|非常|格外|至极)/, '程度副词语义重复'],
        [/(?:各自都|互相彼此|彼此互相|亲眼目睹|浑身上下全身|再次重新|重新再一次|可以能够|能够可以|一起一同|一同齐齐|不约而同地一同)/, '同义词叠床架屋'],
        [/(?:足足有|整整有)[^，。！？；]{1,8}(?:左右|上下|余)/, '确数强调词与概数词矛盾'],
        [/切忌[^，。！？；]{0,6}(?:不可|莫|别|不要|切莫)/, '「切忌」与否定词连用导致语义说反'],
        [/以免[^，。！？；]{0,8}(?:不致不|免得|省得)/, '目的连词重复或否定误用'],
      ];
      for (const [re, reason] of pleonasms) {
        const m = sent.match(re);
        if (m) {
          findings.push({
            file,
            line: lineNo,
            category: 'REDUNDANT_PLEONASM',
            severity: 'HIGH',
            match: m[0],
            reason,
            sentence: sent,
          });
        }
      }

      // 3. 句式杂糅与残缺
      const tangles: [RegExp, string][] = [
        [/被[^，。！？「」]{1,12}所[\u4e00-\u9fff]/, '「被…所…」文白杂糅'],
        [/由于[^，。！？「」]{1,18}(?:使得|导致|致使|造成)/, '「由于…使得/导致…」致主语残缺'],
        [/因为[^，。！？「」]{1,18}(?:所致|的原因|的缘故)/, '「因为…所致/的缘故」句式杂糅'],
        [/无时无刻[^，。！？]{0,4}(?!不|没|无)/, '「无时无刻」后缺否定词'],
        [/[^，。！？「」]之所以[^，。！？「」]{1,20}(?:是因为|乃是因为|全因)/, '现代说明文「之所以…是因为…」腔'],
      ];
      for (const [re, reason] of tangles) {
        const m = sent.match(re);
        if (m) {
          findings.push({
            file,
            line: lineNo,
            category: 'SYNTAX_TANGLE',
            severity: 'HIGH',
            match: m[0],
            reason,
            sentence: sent,
          });
        }
      }

      // 4. 半现代工程/公文/书面别扭词
      const modernRe =
        /(?:船速|马速|步速|车速|航速|风速|流速|语速|船艏|船艉|力度|幅度|密度|频率|强度|速度|温度|距离感|存在感|压迫感|节奏感|安全感|方向感|进行[\u4e00-\u9fff]{1,2}|加以[\u4e00-\u9fff]{1,2}|予以[\u4e00-\u9fff]{1,2}|致使|导致|造成|使得|处于|呈现|某种程度|一定程度|事实上|实际上|基本上|总体上|一方面|另一方面|不仅如此|不仅|而且|并且|或者说|换言之)/g;
      for (const m of sent.matchAll(modernRe)) {
        // 排除合法古白话：如「而且」前无明显书面感仍标出供人核对；排除「温度」若是「温」+「度」等
        findings.push({
          file,
          line: lineNo,
          category: 'MODERN_CLUNKY',
          severity: 'HIGH',
          match: m[0],
          reason: '现代工程/公文/书面语残留，易显语病或出戏',
          sentence: sent,
        });
      }

      // 5. 「的 / 地 / 得」明显误用
      const deMisuse1 = sent.match(
        /(?:紧紧|狠狠|缓缓|悄悄|轻轻|重重|死死|慢慢|急急|冷冷|暗暗|默默|直直|牢牢|实实|稳当|利落|麻利|用力|拼命|飞快|猛力|使劲|悄悄儿|轻轻儿)的[\u4e00-\u9fff]/
      );
      if (deMisuse1 && !/的(?:人|手|绳|结|布|门|眼|脸|步|声|光|风|雪|雨|剑|刀|枪|马|船|衣|袖|心|话|事|理|样子|模样|神色|目光|身形|背影|动作|力道|劲道|功夫|手艺)/.test(deMisuse1[0].slice(-2))) {
        findings.push({
          file,
          line: lineNo,
          category: 'DE_MISUSE',
          severity: 'HIGH',
          match: deMisuse1[0],
          reason: '状语修饰动词疑误用「的」（宜核对是否应为「地」或删「的」）',
          sentence: sent,
        });
      }
      const deMisuse2 = sent.match(
        /(?:跑|走|奔|冲|逃|飞|跃|跳|打|劈|刺|砍|砸|拍|震|笑|哭|喊|叫|骂|说|讲|唱|冻|烫|烧|疼|痛|酸|麻|抖|颤|晃|摇|喘|咳|吐|流|淌|压|勒|捆|绑|裹|扎|锁|关|闭|张|睁|瞪|盯|看|望|瞧|听|闻|吓|惊|气|急|憋|涨|红|白|青|黑|绿|紫|肿|裂|破|烂|湿|干|透|紧|松|严|实|牢|深|浅|远|近|快|慢|早|晚|重|轻|高|低|长|短|宽|窄)的(?:很|极|慌|紧|厉害|发白|发青|发红|发紫|发黑|发抖|直抖|直颤|生疼|直响|作响|通红|惨白|雪白|乌黑|透湿|精光|干净|稀烂|粉碎|不成样子|喘不过气|合不拢嘴)/
      );
      if (deMisuse2) {
        findings.push({
          file,
          line: lineNo,
          category: 'DE_MISUSE',
          severity: 'HIGH',
          match: deMisuse2[0],
          reason: '补语前疑误用「的」（宜为「得」）',
          sentence: sent,
        });
      }

      // 6. 误打叠字（多字硬伤）
      const dbl = sent.match(/(的|了|着|在|是|把|将|被|向|朝|从|对|给|与|同|和|也|却|便|就|都|全|又|还|已)\1/);
      if (dbl && !/罢了罢了|走了走了|来了来了|算了算了|好了好了|得了得了|罢了|对对/.test(sent.slice(Math.max(0, sent.indexOf(dbl[0]) - 2), sent.indexOf(dbl[0]) + 4))) {
        findings.push({
          file,
          line: lineNo,
          category: 'DOUBLED_TYPO',
          severity: 'HIGH',
          match: dbl[0],
          reason: '疑为误打叠字',
          sentence: sent,
        });
      }

      // 7. 同句短距双字实词/结构误重（排除合理修辞）
      const nearRep = narr.match(/([\u4e00-\u9fff]{2})[^，。！？；「」]{1,8}\1/);
      if (
        nearRep &&
        !/^(?:一个|一只|一道|一声|一步|一手|一脚|一剑|一刀|一枪|一掌|一拳|一鞭|一箭|一棍|一斧|一锤|一根|一条|一块|一片|一阵|一股|一双|一对|一排|一队|一车|一船|一马|一盏|一碗|一杯|一口|一包|一卷|一封|一张|一页|一叠|一捆|一箱|一桶|一袋|一坛|一壶|一粒|一颗|一点|一寸|一尺|一丈|一里|一日|一夜|一年|一时|一刻|一边|一面|一左|一右|一前|一后|一上|一下|一进|一出|一来|一去|一起|一同|一连|一并|一齐|一律|一直|一动|一步|一贴|一滑|一震|一压|一挑|一拨|一转|一翻|一闪|一跃|一纵|一蹬|一跺|一按|一扣|一攥|一松|一甩|一挥|一劈|一刺|一扫|一抹|一擦|一拭|一拍|一抓|一拉|一拽|一推|一挡|一架|一格|一卸|一引|一带|一卷|一送|一收|一人|二人|三人|四人|五人|众人|自己|对方|彼此|左右|上下|前后|内外|东西|南北|不知|不敢|不能|不可|不肯|不顾|不见|不动|不停|不住|不断|不曾|未曾|已经|早已|刚要|正要|忽然|猛地|随即|立刻|立时|登时|顷刻|片刻|半晌|良久|只见|却见|听见|看见|望见|瞧见|觉得|似乎|仿佛|犹如|宛如|好像|一般|一样|似的|之中|之上|之下|之内|之外|之间|之前|之后|左右|前后|时候|地方|东西|模样|神色|目光|眼中|眼里|手里|手中|腰间|肩头|胸口|心头|心下|脚下|身旁|身后|身前|面前|眼前|门外|院里|堂内|官道|山道|石阶|青石|木门|铁剑|长剑|弯刀|大枪|火光|风雪|雨水|鲜血|黑血|白雪|积雪|官兵|甲骑|骑卒|刀手|弩手|弟子|门生|寒儒|乡亲|老小|百姓|书院|云台|太湖|东山|平江|怀州|洛阳|大都|涿州|昌平|居庸|伏牛|太华|太行|黄河|运河|周衡|沈荇|耿山|严筠|贺重|祝烈|明觉|甘大成|甘二成|巴图|桑吉|阿兰|李孟|王奎|郭壮|董彪|戚猛|柴铎|赵铁|胡全|那顺|满仓|福儿)$/.test(
          nearRep[1]
        )
      ) {
        findings.push({
          file,
          line: lineNo,
          category: 'NEAR_REPEAT',
          severity: 'MED',
          match: nearRep[0],
          reason: `同分句近距重复「${nearRep[1]}」，疑为顺笔啰嗦或改稿残留`,
          sentence: sent,
        });
      }

      // 8. 主语滑移高危流水句（旁白单句 >=4 个逗号，且局部器物/气象起头后半段接大动作）
      const commaCnt = (narr.match(/，/g) || []).length;
      if (commaCnt >= 4) {
        const clauses = narr.split('，');
        const hasLocalSubj = clauses.some((c) =>
          /^(?:船头|船首|船身|旗心|旗面|剑锋|剑尖|剑脊|刀锋|刀背|枪尖|枪杆|掌风|劲风|火光|灯光|火舌|寒风|北风|山风|雪沫|雨水|袖口|袍摆|马蹄|车轮)/.test(
            c
          )
        );
        const hasWholeAction = clauses.some((c) =>
          /^(?:丝毫不减|毫不迟疑|沿着|顺着|径直|直扑|直奔|直抢|猛扑|疾驰|翻身|转身|纵身|抢步|大步|冷笑|喝道|怒道)/.test(c)
        );
        if (hasLocalSubj && hasWholeAction) {
          findings.push({
            file,
            line: lineNo,
            category: 'SUBJECT_DRIFT',
            severity: 'MED',
            match: clauses.slice(0, 3).join('，') + '…',
            reason: '长流水句含局部器物/气象主语且后接整人/整物动作，疑有主语偷换',
            sentence: sent,
          });
        }
      }
    }
  }

  return findings;
}

function collectFiles(args: string[]): string[] {
  const targets = args.filter((a) => !a.startsWith('--'));
  if (targets.length > 0) return targets;
  const files: string[] = [];
  for (const v of ['vol1', 'vol2', 'vol3', 'vol4', 'vol5']) {
    for (const f of readdirSync(`drafts/${v}`)
      .filter((x) => /-s\d+\.md$/.test(x))
      .sort()) {
      files.push(`drafts/${v}/${f}`);
    }
  }
  return files;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const jsonIdx = args.indexOf('--json');
  const jsonPath = jsonIdx >= 0 ? args[jsonIdx + 1] : '';
  const fileArgs = args.filter((_, i) => i !== jsonIdx && i !== jsonIdx + 1);
  const files = collectFiles(fileArgs);

  const all: GrammarFinding[] = [];
  for (const f of files) all.push(...scanFile(f));

  const byCat = new Map<string, number>();
  const bySev = { HIGH: 0, MED: 0 };
  for (const x of all) {
    byCat.set(x.category, (byCat.get(x.category) || 0) + 1);
    bySev[x.severity]++;
  }

  console.log(`GRAMMAR_SCAN files=${files.length} total=${all.length} HIGH=${bySev.HIGH} MED=${bySev.MED}`);
  for (const [k, v] of [...byCat.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${v}`);
  }

  // Print top HIGH findings sample
  const highs = all.filter((x) => x.severity === 'HIGH');
  console.log(`\n=== HIGH FINDINGS (${highs.length}) ===`);
  for (const h of highs.slice(0, 60)) {
    console.log(`[${h.category}] ${h.file}:${h.line} | ${h.match} | ${h.reason}`);
    console.log(`    ${h.sentence.slice(0, 120)}`);
  }

  if (jsonPath) {
    mkdirSync(dirname(jsonPath), { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(all, null, 2), 'utf8');
    console.log(`\nWROTE_JSON ${jsonPath}`);
  }
}
