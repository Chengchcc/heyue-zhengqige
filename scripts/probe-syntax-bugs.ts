#!/usr/bin/env bun
/**
 * probe-syntax-bugs.ts — 轻量级中文语病/欧化拆句残留候选探针（只报候选，不设硬 FAIL，防止 Goodhart 反噬）
 *
 * 专捞 4 类人工缩句校对的高价值候选：
 *   [S1] 先瞬间动作、后挂局部静态补描（欧化独立主格，如「呷了一口，腰间挂着虎符」「勒住马缰，袖口沾着黄尘」）
 *   [S2] 永久身份/年龄句直接硬挂持续态「着」（拆长句残留，如「这人姓程名顺，四十多岁年纪，裹着……揣着……」）
 *   [S3] 同句多静态「着」(>=2) 或体貌/动作「着」叠床(>=3)（如「就着冷雨嚼着……盯着」）
 *   [S4] 拆句后疑似主语暗换（前小句物/身体部位作主语，后小句无主语接人体动作或心理动词）
 *
 * 用法：
 *   bun run scripts/probe-syntax-bugs.ts drafts/vol5/ch4*.md drafts/vol5/ch50.md
 */
import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('Usage: bun run scripts/probe-syntax-bugs.ts <file1.md> [file2.md ...]');
  process.exit(1);
}

// 1. 瞬间/完成动作后紧跟「，+局部名词+静态着/满」
const ACT_V =
  '(?:靠稳|靠岸|走下|跨进|跨出|迈进|推开|拉开|勒住|停在|落在|跃上|扑到|迎了?上来|迎了出来|站定|坐下|起身|转身|回头|举起|呷了一口|饮了一口|抿了一口|拔出|抽出|接过|放下|递过|捧起|跃下|翻身|闯进|摸进|滑进|勒马|下马|上马)';
const PART_N =
  '(?:船帮|船身|船头|衣襟|衣摆|袖口|袍摆|脸上|面皮|肩头|鬓角|眼角|眉间|靴底|鞋底|刀身|剑身|剑脊|枪杆|马背|马鬃|手里|手中|掌心|怀里|腰间|背上|颈间|胸口|墙上|窗上|门上|檐下|地上|案上|指间|腕上|唇角|嘴角)';
const STATIC_STATE =
  '(?:结着|挂着|沾着|带着|透着|泛着|悬着|插着|裹着|揣着|留着|渗着|滴着|映着|落着|积着|缠着|别着|系着|垂着|结满|沾满|满是)';
const PAT_S1 = new RegExp(`${ACT_V}[^，。！？「」]{0,12}，${PART_N}[^，。！？「」]{0,8}${STATIC_STATE}`);

// 2. 身份/年龄句直接挂持续态「着」
const PAT_S2 =
  /(?:姓[\u4e00-\u9fff]{1,3}|[二三四五六七八九十]+来?多?岁年纪?|年过[四五六七八]十|年约[二三四五六七八九十]+)[^。！？「」]{0,16}，[^。！？「」]{0,14}(?:裹着|披着|穿着|揣着|挎着|挂着|提着|拎着|拄着|抱着|背着)/;

// 3. 静态着 >=2 或清理非体貌词后「着」>=3
const STATIC_ZHE =
  /[\u4e00-\u9fff](?:裹|披|穿|戴|揣|挎|挂|悬|插|系|缠|沾|结|落|积|覆|盖|贴|印|刻|绣|留|透|泛|带|堆|摆|搁|架|躺|坐|跪|伏|趴)着/g;
const NON_ASP_ZHE =
  /(?:接着|着实|着落|着急|着火|着凉|着魔|着想|着迷|着紧|着意|着眼|着墨|着笔|着装|着甲|着衣|着地|着手|着令|着人|着数|杀着|奇着|高着|险着|绝着|一着|几着|两着|三着|这着|那着|妙着|狠着|后着|先着|睡着|点着|烧着|找着|摸着|碰着|撞着|遇着|挨着|冻着|饿着|晒着|淋着|砸着|磕着|伤着|防着|护着|挡着|拦着|瞒着|骗着|哄着|由着|凭着|仗着|顺着|沿着|趁着|随着|朝着|向着|对着|借着|迎着|顶着|冒着|贴着|靠着|倚着)/g;

// 4. 疑似物/部位作主语后无主语直切人体动作/心理（典型缩句主语暗换）
const PAT_S4 =
  /(?:木棍|长剑|铁剑|弯刀|大枪|枪杆|铁枪|刀锋|剑锋|剑光|箭矢|马蹄|冷风|北风|雪片|血沫|鲜血|火光|灯火)[^，。！？「」]{1,12}，(?:痛得|疼得|吓得|气得|急得|惊得|咬牙|皱眉|冷笑|惨叫|大喝|纵身|反手|翻身|抢步|退了)/;

let totalHits = 0;
const counts = { S1: 0, S2: 0, S3: 0, S4: 0 };

for (const fn of files) {
  const lines = readFileSync(fn, 'utf8').split('\n');
  const fileHits: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]?.trim() ?? '';
    if (!raw || raw.startsWith('#') || raw === '* * *') continue;
    // Strip quoted dialogue for narration syntax probing
    const nar = raw.replace(/「[^」]*」/g, '');
    const sents = nar.split(/[。！？]+/).filter((s) => s.length >= 10);
    for (const s of sents) {
      const tags: string[] = [];
      if (PAT_S1.test(s) && !/(?:只见|但见|瞧见|看见|望见|才见|露出)/.test(s)) {
        tags.push('S1:先动后静');
        counts.S1++;
      }
      if (PAT_S2.test(s)) {
        tags.push('S2:身份挂着');
        counts.S2++;
      }
      const staticZheCount = (s.match(STATIC_ZHE) ?? []).length;
      const aspZheCount = (s.replace(NON_ASP_ZHE, '').match(/着/g) ?? []).length;
      if (staticZheCount >= 2 || aspZheCount >= 3) {
        tags.push(`S3:多着(静${staticZheCount}/总${aspZheCount})`);
        counts.S3++;
      }
      if (PAT_S4.test(s)) {
        tags.push('S4:主语暗换');
        counts.S4++;
      }
      if (tags.length > 0) {
        totalHits++;
        fileHits.push(`  L${i + 1} [${tags.join(', ')}] ${s.slice(0, 88)}`);
      }
    }
  }
  if (fileHits.length > 0) {
    console.log(`[${fn}] 候选=${fileHits.length}`);
    for (const h of fileHits) console.log(h);
  }
}

console.log(
  `\nPROBE SUMMARY: FILES=${files.length} | CANDIDATES=${totalHits} (S1=${counts.S1} | S2=${counts.S2} | S3=${counts.S3} | S4=${counts.S4})`,
);
