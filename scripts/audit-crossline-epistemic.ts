#!/usr/bin/env bun
/**
 * 《河岳正气歌》跨线人物认知图谱审计引擎（确定性接触图谱 + LLM 红队核验）
 *
 * 专抓长篇多线叙事中最隐蔽的「跨线陌生人名/地名/秘物直呼」认知越界（以 ch58-s02:L69 韩青槐
 * 从未去过也从未听闻「平江承天寺」却直接报出寺名、ch58-s01:L67 未铺垫直呼「许明昭」为原型靶标）：
 *
 * 工作原理：
 *   1. 确定性接触图谱（Offline Graph）：按时间顺序扫完 300 节正文（ch01-s01 -> ch60-s05），
 *      基于初始阵营先验表 + 同节双人对白同场 + 旁白实景到访 + 同场他人对白提及，
 *      动态维护每位角色 A 对全书 ~80 个专有实体（人名 / 特定非通名地点 / 秘密器物）的已知集合。
 *   2. 凡角色 A 在对白中首次提及自己尚未直接接触、亦未在同场听旁人说过的实体 E，即生成
 *      `COLD_NAME_DROP` 候选卡（附带 A 的前置轨迹与是否曾同桥接人物共处）。
 *   3. LLM 红队核验（--llm）：结合上下两段原文与角色轨迹，剔除代词误归属、通名、手持书信宣读、
 *      合理官场常识，仅保留真正造成读者出戏的 `HARD_EPISTEMIC_LEAK`（绝无可能知晓）与
 *      `UNATTRIBUTED_OFFSCREEN`（虽同路过但正文漏写传话交代，建议补半句来源）。
 *
 * 用法：
 *   bun scripts/audit-crossline-epistemic.ts --self-test
 *   bun scripts/audit-crossline-epistemic.ts                  # 离线建图预筛
 *   bun scripts/audit-crossline-epistemic.ts --llm [--fresh]  # 全书 60 回并发 LLM 红队核验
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
import { verifyQuoteInText } from './audit-dialogue-jinyong-flavor';
import { stripObjectPhrases } from './audit-character-ooc';

// ==========================
// Types
// ==========================

type EntityKind = 'person' | 'place' | 'item';

interface EntityDef {
  id: string;
  kind: EntityKind;
  network: string;
  aliases: string[];
  /** Optional negative lookaround / context exclusion regex (matched against raw quote) */
  excludeIfQuoteMatches?: RegExp;
}

export interface EpistemicLeakCard {
  card_id: string;
  uid: string;
  chapter: string;
  chNum: number;
  file: string;
  line: number;
  speaker: string;
  entity_id: string;
  entity_kind: EntityKind;
  entity_network: string;
  matched_alias: string;
  quote: string;
  full_line: string;
  context_before: string[];
  context_after: string[];
  speaker_history_summary: string;
  has_bridge_contact: boolean;
  bridge_notes: string;
}

export type CrosslineCode = 'HARD_EPISTEMIC_LEAK' | 'UNATTRIBUTED_OFFSCREEN';

export interface CrosslineFinding {
  card_id: string;
  uid: string;
  chapter: string;
  chNum: number;
  file: string;
  line: number;
  speaker: string;
  entity_id: string;
  matched_alias: string;
  code: CrosslineCode;
  severity: 'HIGH' | 'MED';
  quote: string;
  reason: string;
  fix_suggestion: string;
}

interface CacheEntry {
  batch_id: string;
  findings: CrosslineFinding[];
  dropped_unverified: number;
  prompt_tokens: number;
  completion_tokens: number;
  cache_hit_tokens: number;
}

// ==========================
// Config
// ==========================

const OUT_CARDS_JSON = 'reports/crossline-epistemic-cards.json';
const OUT_AUDIT_JSON = 'reports/crossline-epistemic-audit.json';
const OUT_AUDIT_MD = 'reports/crossline-epistemic-audit.md';
const CACHE_JSONL = 'reports/.crossline-epistemic-cache.jsonl';

function loadEnvLocal(): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync('.env.local')) return out;
  for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

const envLocal = loadEnvLocal();
const API_KEY = process.env.DEEPSEEK_API_KEY || envLocal.DEEPSEEK_API_KEY || '';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || envLocal.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
const MODEL = process.env.CROSSLINE_MODEL || 'deepseek-chat';
const REASONING_EFFORT = process.env.CROSSLINE_EFFORT || 'none';
const BATCH_SIZE = 8;
const CONCURRENCY = 6;

// ==========================
// Tracked Specific Entities (~78 Non-Public Entities Across 6 Networks)
// ==========================

export const TRACKED_ENTITIES: EntityDef[] = [
  // --- Network 1: Pingjiang / Xishan Loyalists ---
  { id: '郑思肖', kind: 'person', network: 'PINGJIANG_LOYALIST', aliases: ['郑思肖', '郑老先生', '郑先生', '所南兄'] },
  { id: '承天寺', kind: 'place', network: 'PINGJIANG_LOYALIST', aliases: ['承天寺'] },
  { id: '崔伯谦', kind: 'person', network: 'PINGJIANG_LOYALIST', aliases: ['崔伯谦', '崔舵主', '崔前辈', '崔叔父', '伯谦'] },
  { id: '南枝会', kind: 'place', network: 'PINGJIANG_LOYALIST', aliases: ['南枝会'] },
  { id: '林子敬', kind: 'person', network: 'PINGJIANG_LOYALIST', aliases: ['林子敬', '林兄', '林先生'] },
  { id: '吕延年', kind: 'person', network: 'PINGJIANG_LOYALIST', aliases: ['吕延年', '延年兄', '吕世伯'] },
  { id: '石祖进', kind: 'person', network: 'PINGJIANG_LOYALIST', aliases: ['石祖进', '祖进'] },
  { id: '功德寺', kind: 'place', network: 'PINGJIANG_LOYALIST', aliases: ['功德寺'] },
  { id: '樊轻舟', kind: 'person', network: 'PINGJIANG_LOYALIST', aliases: ['樊轻舟', '樊公子', '樊兄'] },
  { id: '许明昭', kind: 'person', network: 'DONGSHAN_PINGJIANG', aliases: ['许明昭', '许氏丝行', '许掌柜', '许姐姐', '许姑娘'] },
  { id: '白条儿', kind: 'person', network: 'PINGJIANG_UNDERWORLD', aliases: ['白条儿'] },
  { id: '乌斯曼', kind: 'person', network: 'PINGJIANG_VILLAIN', aliases: ['乌斯曼'] },
  { id: '马合木', kind: 'person', network: 'PINGJIANG_VILLAIN', aliases: ['马合木'] },
  { id: '望月楼', kind: 'place', network: 'PINGJIANG_VILLAIN', aliases: ['望月楼'] },
  { id: '樟树湾', kind: 'place', network: 'PINGJIANG_VILLAIN', aliases: ['樟树湾'] },

  // --- Network 2: Taihu Dongshan / Jianghuai ---
  { id: '祝烈', kind: 'person', network: 'DONGSHAN', aliases: ['祝烈', '祝当家', '祝前辈', '祝老哥'] },
  { id: '陈不归', kind: 'person', network: 'DONGSHAN', aliases: ['陈不归', '陈道长', '陈师叔'] },
  { id: '明觉', kind: 'person', network: 'DONGSHAN', aliases: ['明觉'] },
  { id: '陆大娘', kind: 'person', network: 'DONGSHAN', aliases: ['陆大娘'] },
  { id: '甘大成', kind: 'person', network: 'DONGSHAN', aliases: ['甘大成', '甘大哥', '甘大叔', '甘老哥'] },
  { id: '甘二成', kind: 'person', network: 'DONGSHAN', aliases: ['甘二成', '二成哥'] },
  { id: '焦怀远', kind: 'person', network: 'JIANGHUAI_BEGGAR', aliases: ['焦怀远', '焦老前辈'] },
  { id: '刘老舵主', kind: 'person', network: 'JIANGHUAI_BEGGAR', aliases: ['刘老舵主'] },
  { id: '陈老拐', kind: 'person', network: 'JIANGHUAI_BEGGAR', aliases: ['陈老拐'] },
  { id: '吴秉义', kind: 'person', network: 'JIANGHUAI_BEGGAR', aliases: ['吴秉义'] },
  { id: '涂百川', kind: 'person', network: 'JIANGHUAI_BEGGAR', aliases: ['涂百川'] },
  { id: '孙得禄', kind: 'person', network: 'JIANGHUAI_BEGGAR', aliases: ['孙得禄'] },
  { id: '盛家', kind: 'person', network: 'JIANGNAN_SALT', aliases: ['盛安', '盛万全', '盛家血契'] },
  { id: '葛潮生', kind: 'person', network: 'JIANGNAN_SALT', aliases: ['葛潮生'] },
  { id: '邹七', kind: 'person', network: 'JIANGNAN_SALT', aliases: ['邹七'] },
  { id: '戚猛', kind: 'person', network: 'JIANGNAN_SALT', aliases: ['戚猛', '戚三'] },
  { id: '叶夫人', kind: 'person', network: 'ZHUXI_HERMIT', aliases: ['叶夫人', '竹溪村塾'] },

  // --- Network 3: Yun-tai Academy ---
  { id: '严修明', kind: 'person', network: 'YUNTAI', aliases: ['严修明', '严山长', '严先生', '严老夫子'] },
  { id: '宋致远', kind: 'person', network: 'YUNTAI', aliases: ['宋致远', '守矩'] },
  { id: '杜松年', kind: 'person', network: 'YUNTAI', aliases: ['杜松年', '松年'] },
  { id: '周衡', kind: 'person', network: 'YUNTAI', aliases: ['周衡', '周兄弟', '周少侠', '周小友'] },
  { id: '沈荇', kind: 'person', network: 'DONGSHAN', aliases: ['沈荇', '沈姑娘', '沈妹妹', '沈当家'] },
  { id: '赵元朗', kind: 'person', network: 'YUNTAI', aliases: ['赵元朗', '元朗'] },
  { id: '卢怀安', kind: 'person', network: 'YUNTAI', aliases: ['卢怀安', '怀安'] },
  { id: '严筠', kind: 'person', network: 'YUNTAI', aliases: ['严筠'] },
  { id: '贺重', kind: 'person', network: 'YUNTAI', aliases: ['贺重', '贺师叔'] },
  { id: '薛素娘', kind: 'person', network: 'YUNTAI', aliases: ['薛素娘', '薛师娘'] },
  { id: '老槐坡', kind: 'place', network: 'YUNTAI', aliases: ['老槐坡'] },
  { id: '云台书院', kind: 'place', network: 'YUNTAI', aliases: ['云台书院', '云台山门'] },
  { id: '秦伯', kind: 'person', network: 'YUNTAI', aliases: ['秦伯'] },
  { id: '胡诚', kind: 'person', network: 'YUNTAI', aliases: ['胡诚'] },

  // --- Network 4: Northern / Zhending / Shanxi / Changping ---
  { id: '耿山', kind: 'person', network: 'NORTH_ZHENDING', aliases: ['耿山', '耿百户', '耿大哥', '耿兄'] },
  { id: '韩青槐', kind: 'person', network: 'NORTH_ZHENDING', aliases: ['韩青槐', '青槐姐', '青槐', '苏合'] },
  { id: '王奎', kind: 'person', network: 'NORTH_ZHENDING', aliases: ['王奎', '王大哥'] },
  { id: '常大川', kind: 'person', network: 'NORTH_ZHENDING', aliases: ['常大川'] },
  { id: '郭壮', kind: 'person', network: 'NORTH_ZHENDING', aliases: ['郭壮'] },
  { id: '董彪', kind: 'person', network: 'NORTH_ZHENDING', aliases: ['董彪'] },
  { id: '冯守拙', kind: 'person', network: 'NORTH_REFUGEE', aliases: ['冯守拙', '冯先生', '冯老爷子'] },
  { id: '吴守仓', kind: 'person', network: 'NORTH_REFUGEE', aliases: ['吴守仓'] },
  { id: '张大河', kind: 'person', network: 'NORTH_REFUGEE', aliases: ['张大河'] },
  { id: '满仓', kind: 'person', network: 'NORTH_REFUGEE', aliases: ['满仓'] },
  { id: '裴铮', kind: 'person', network: 'SHANXI_PRISON', aliases: ['裴铮', '裴大哥', '裴前辈', '裴老丈'] },
  { id: '黑石矿', kind: 'place', network: 'SHANXI_PRISON', aliases: ['黑石矿'] },
  { id: '赤岩峡', kind: 'place', network: 'SHANXI_PRISON', aliases: ['赤岩峡'] },
  { id: '孙婆婆', kind: 'person', network: 'CHANGPING_ESTATE', aliases: ['孙婆婆'] },
  { id: '炭窑洼', kind: 'place', network: 'NORTH_ZHENDING', aliases: ['炭窑洼', '西山老洼'] },

  // --- Network 5: Funiushan Red Maple Valley ---
  { id: '红枫谷', kind: 'place', network: 'RED_MAPLE', aliases: ['红枫谷'] },
  { id: '卫沧', kind: 'person', network: 'RED_MAPLE', aliases: ['卫沧', '卫前辈'] },
  { id: '陆清商', kind: 'person', network: 'RED_MAPLE', aliases: ['陆清商', '陆老前辈', '陆前辈'] },
  { id: '那顺', kind: 'person', network: 'RED_MAPLE', aliases: ['那顺'] },

  // --- Network 6: Imperial / Villain / 1282 Secret ---
  { id: '阿鲁浑', kind: 'person', network: 'IMPERIAL_VILLAIN', aliases: ['阿鲁浑'] },
  { id: '沙无尘', kind: 'person', network: 'IMPERIAL_VILLAIN', aliases: ['沙无尘'] },
  { id: '桑吉', kind: 'person', network: 'IMPERIAL_VILLAIN', aliases: ['桑吉'] },
  { id: '高承业', kind: 'person', network: 'IMPERIAL_VILLAIN', aliases: ['高承业'] },
  { id: '白景文', kind: 'person', network: 'IMPERIAL_VILLAIN', aliases: ['白景文'] },
  { id: '阿兰', kind: 'person', network: 'IMPERIAL_VILLAIN', aliases: ['阿兰'] },
  { id: '萧铁衣', kind: 'person', network: 'IMPERIAL_VILLAIN', aliases: ['萧铁衣'] },
  { id: '萨都', kind: 'person', network: 'IMPERIAL_VILLAIN', aliases: ['萨都'] },
  { id: '阿思兰', kind: 'person', network: 'NORTH_MONGOL', aliases: ['阿思兰'] },
  { id: '巴图', kind: 'person', network: 'IMPERIAL_VILLAIN', aliases: ['巴图'] },
  { id: '李孟', kind: 'person', network: 'IMPERIAL_COURT', aliases: ['李孟', '道复兄'] },
  { id: '赫连豹', kind: 'person', network: 'SECRET_1282', aliases: ['赫连豹'] },
  { id: '哈延', kind: 'person', network: 'SECRET_1282', aliases: ['哈延'] },
  { id: '耿忠', kind: 'person', network: 'SECRET_1282', aliases: ['耿忠'] },
  { id: '魏宗岳', kind: 'person', network: 'SECRET_1282', aliases: ['魏宗岳', '魏大哥', '魏师伯'] },
  { id: '顾三爷', kind: 'person', network: 'SECRET_1282', aliases: ['顾三爷'] },
  { id: '铁匣', kind: 'item', network: 'SECRET_1282', aliases: ['黑铁匣', '木壳铁匣', '壬午铁匣'] },
  { id: '铜筒', kind: 'item', network: 'SECRET_1282', aliases: ['黄铜小筒', '铜筒'] },
  { id: '墨玉竹节', kind: 'item', network: 'JIANGHUAI_BEGGAR', aliases: ['墨玉竹节', '墨玉令竹'] },
  { id: '七页残纸', kind: 'item', network: 'SHANXI_PRISON', aliases: ['七页残纸', '七页焦纸', '焦纸残卷'] },
  { id: '半枚铜印', kind: 'item', network: 'SHANXI_PRISON', aliases: ['旧铜残印', '半枚铜印', '半枚旧铜残印'] },
];

// ==========================
// Prior Knowledge Matrix (Strict Cross-Network Separation!)
// ==========================

const FACTION_GROUPS: Record<string, string[]> = {
  YUNTAI_ALL: ['严修明', '宋致远', '杜松年', '周衡', '赵元朗', '卢怀安', '严筠', '贺重', '薛素娘', '老槐坡', '云台书院', '秦伯', '胡诚', '魏宗岳'],
  DONGSHAN_ALL: ['祝烈', '沈荇', '陈不归', '明觉', '陆大娘', '甘大成', '甘二成', '许明昭', '焦怀远', '崔伯谦'],
  PINGJIANG_LOYALIST_ALL: ['郑思肖', '承天寺', '崔伯谦', '南枝会', '林子敬', '吕延年', '功德寺', '魏宗岳', '顾三爷', '裴铮', '祝烈'],
  ZHENDING_ARMY: ['耿山', '王奎', '常大川', '郭壮', '董彪', '炭窑洼', '耿忠'],
  DADU_HOSTEL: ['阿兰', '白景文', '高承业', '萧铁衣', '萨都', '阿鲁浑', '桑吉', '沙无尘', '巴图', '赫连豹', '哈延'],
  JIANGHUAI_BEGGAR_ALL: ['焦怀远', '刘老舵主', '陈老拐', '吴秉义', '涂百川', '孙得禄', '墨玉竹节', '祝烈', '沈荇'],
  RED_MAPLE_ALL: ['红枫谷', '卫沧', '陆清商', '那顺', '严修明', '魏宗岳'],
  VETERAN_1282: ['严修明', '裴铮', '崔伯谦', '祝烈', '贺重', '郑思肖', '魏宗岳', '耿忠', '顾三爷', '赫连豹', '哈延', '桑吉', '白景文', '阿兰', '高承业', '铁匣'],
  REFUGEE_GROUP: ['冯守拙', '吴守仓', '张大河', '满仓'],
};

function buildInitialKnown(): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>();
  const add = (speaker: string, items: string[]) => {
    if (!m.has(speaker)) m.set(speaker, new Set());
    const s = m.get(speaker)!;
    for (const it of items) s.add(it);
  };

  // Yun-tai academy members (younger disciples do NOT know 1282 villains or Jiangnan!)
  for (const p of ['周衡', '宋致远', '杜松年', '赵元朗', '卢怀安', '严筠', '胡诚', '秦伯', '薛素娘']) {
    add(p, FACTION_GROUPS.YUNTAI_ALL);
  }
  // Senior Yun-tai veterans know 1282 brothers + Li Meng (Yan Xiuming's old friend) + Red Maple Valley elders
  add('严修明', [...FACTION_GROUPS.YUNTAI_ALL, ...FACTION_GROUPS.VETERAN_1282, '李孟', '陆清商', '卫沧', '红枫谷']);
  add('贺重', [...FACTION_GROUPS.YUNTAI_ALL, ...FACTION_GROUPS.VETERAN_1282]);

  // Dongshan members
  for (const p of ['沈荇', '陆大娘', '甘大成', '甘二成', '陈不归', '明觉', '许明昭']) {
    add(p, FACTION_GROUPS.DONGSHAN_ALL);
  }
  add('陈不归', ['樊轻舟', '马合木', '望月楼', '桑吉', '功德寺']);
  add('许明昭', ['樊轻舟', '盛家', '葛潮生', '邹七', '戚猛', '马合木', '望月楼']);
  add('祝烈', [...FACTION_GROUPS.DONGSHAN_ALL, ...FACTION_GROUPS.VETERAN_1282, '刘老舵主', '陈老拐', '墨玉竹节', '南枝会', '樟树湾', '盛家', '葛潮生', '邹七', '戚猛']);

  // Pingjiang loyalists
  for (const p of ['郑思肖', '崔伯谦', '林子敬', '吕延年']) {
    add(p, FACTION_GROUPS.PINGJIANG_LOYALIST_ALL);
  }
  add('郑思肖', [...FACTION_GROUPS.VETERAN_1282, '樊轻舟', '石祖进', '铁匣', '铜筒']);
  add('崔伯谦', [...FACTION_GROUPS.VETERAN_1282, '石祖进', '铁匣', '祝烈', '盛家']);
  add('樊轻舟', ['郑思肖', '承天寺', '崔伯谦', '南枝会', '许明昭', '马合木', '乌斯曼', '望月楼', '樟树湾', '白条儿', '桑吉', '功德寺', '祝烈', '陈不归']);
  add('白条儿', ['马合木', '乌斯曼', '望月楼', '樟树湾', '樊轻舟']);

  // Jianghuai beggars
  for (const p of ['焦怀远', '刘老舵主', '陈老拐', '吴秉义', '涂百川', '孙得禄']) {
    add(p, FACTION_GROUPS.JIANGHUAI_BEGGAR_ALL);
  }

  // Zhending army (Geng Shan does NOT know Jiangnan/Yun-tai/Funiushan!)
  for (const p of ['耿山', '王奎', '常大川', '郭壮', '董彪']) {
    add(p, FACTION_GROUPS.ZHENDING_ARMY);
  }
  // Han Qinghuai: grew up in Dadu Outer Hostel & Changping Estate ONLY — ZERO Jiangnan / Yun-tai prior!
  add('韩青槐', ['阿兰', '白景文', '高承业', '孙婆婆', '沙无尘']);
  add('孙婆婆', ['韩青槐', '阿兰']);

  // Shanxi prison elder Pei Zheng (1282 veteran)
  add('裴铮', [...FACTION_GROUPS.VETERAN_1282, '黑石矿', '赤岩峡', '七页残纸', '半枚铜印']);

  // Refugees
  for (const p of ['冯守拙', '吴守仓', '张大河', '满仓']) {
    add(p, FACTION_GROUPS.REFUGEE_GROUP);
  }

  // Red Maple Valley
  for (const p of ['卫沧', '陆清商', '那顺']) {
    add(p, FACTION_GROUPS.RED_MAPLE_ALL);
  }

  // Imperial / Villains
  for (const p of ['阿鲁浑', '沙无尘', '桑吉', '高承业', '白景文', '阿兰', '萧铁衣', '萨都', '巴图', '马合木', '乌斯曼']) {
    add(p, FACTION_GROUPS.DADU_HOSTEL);
  }
  add('桑吉', ['功德寺', '石祖进', '马合木', '乌斯曼', '望月楼', '樟树湾', '铁匣', '崔伯谦']);
  add('马合木', ['乌斯曼', '望月楼', '樟树湾', '功德寺', '桑吉', '石祖进']);
  add('高承业', ['严修明', '云台书院', '李孟', '铁匣', '裴铮', '黑石矿']);
  add('阿思兰', ['沙无尘', '阿鲁浑', '巴图', '耿山']);
  add('李孟', ['严修明', '云台书院', '宋致远', '高承业', '白景文']);

  // Coastal salt gang leaders
  for (const p of ['葛潮生', '邹七', '戚猛', '盛家']) {
    add(p, ['盛家', '葛潮生', '邹七', '戚猛', '祝烈', '沈荇', '许明昭']);
  }

  return m;
}

// ==========================
// Helper: Narration & Dialogue Extraction
// ==========================

function stripQuotes(text: string): string {
  return text.replace(/「[^」]*」/g, ' ');
}

function extractQuotesWithSpans(line: string): Array<{ quote: string; prefix: string; suffix: string }> {
  const out: Array<{ quote: string; prefix: string; suffix: string }> = [];
  const re = /「([^」]+)」/g;
  const matches: Array<{ start: number; end: number; quote: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    matches.push({ start: m.index, end: m.index + m[0].length, quote: m[1]! });
  }
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i]!;
    const prevEnd = i === 0 ? 0 : matches[i - 1]!.end;
    const nextStart = i === matches.length - 1 ? line.length : matches[i + 1]!.start;
    out.push({
      quote: cur.quote,
      prefix: line.slice(prevEnd, cur.start),
      suffix: line.slice(cur.end, nextStart),
    });
  }
  return out;
}

function findEntityMatches(text: string): Array<{ entity: EntityDef; alias: string }> {
  const hits: Array<{ entity: EntityDef; alias: string }> = [];
  for (const ent of TRACKED_ENTITIES) {
    if (ent.excludeIfQuoteMatches && ent.excludeIfQuoteMatches.test(text)) continue;
    for (const al of ent.aliases) {
      if (text.includes(al)) {
        hits.push({ entity: ent, alias: al });
        break;
      }
    }
  }
  return hits;
}

// Canonical speaker normalization (align attributeSpeaker output with entity IDs)
const SPEAKER_CANON_MAP: Record<string, string> = {
  '苏合': '韩青槐',
  '守矩': '宋致远',
  '松年': '杜松年',
  '元朗': '赵元朗',
  '怀安': '卢怀安',
  '韩姑娘': '韩青槐',
  '青槐': '韩青槐',
  '沈姑娘': '沈荇',
  '周少侠': '周衡',
  '严山长': '严修明',
  '郑老先生': '郑思肖',
  '郑先生': '郑思肖',
  '冯先生': '冯守拙',
  '冯老爷子': '冯守拙',
  '许掌柜': '许明昭',
  '林先生': '林子敬',
  '樊公子': '樊轻舟',
  '祝当家': '祝烈',
  '陈道长': '陈不归',
  '卫前辈': '卫沧',
  '陆老前辈': '陆清商',
  '陆前辈': '陆清商',
  '崔舵主': '崔伯谦',
  '崔前辈': '崔伯谦',
  '焦老前辈': '焦怀远',
};

function normSpeaker(raw: string): string {
  return SPEAKER_CANON_MAP[raw] || raw;
}

// Build alias lookup for speaker attribution (longest alias first)
const PERSON_ALIASES_SORTED: Array<{ alias: string; id: string }> = [];
for (const ent of TRACKED_ENTITIES) {
  if (ent.kind !== 'person') continue;
  for (const al of ent.aliases) {
    PERSON_ALIASES_SORTED.push({ alias: al, id: ent.id });
  }
}
PERSON_ALIASES_SORTED.sort((a, b) => b.alias.length - a.alias.length);

function findSpeakerInNarration(nar: string): string | null {
  if (!nar.trim()) return null;
  // Strip object/addressee/possessive modifiers so "韩青槐取出耿山护了三年的布包道" -> 韩青槐, "沈荇挽着薛素娘胳膊笑道" -> 沈荇!
  const cleaned = stripObjectPhrases(
    nar
      .replace(/(?:冲着?|对着?|朝着?|向着?|望向|望着|转望|转眼看向|看向|盯着|拍着|拉住|扶着|挽着|牵着|搀着|按住|瞥过|扫过|递给|交予|递予|托付|嘱咐|劝道|问起|替)[^，。：]{1,14}/g, ' ')
      .replace(/(?:取出|摸出|掏出|捧起|拿起|接过|解下)[^，。：]{0,18}的/g, ' ')
  );
  // Find the LAST tracked person remaining in cleaned narration (closest grammatical subject before quote)
  let bestPos = -1;
  let bestId: string | null = null;
  for (const { alias, id } of PERSON_ALIASES_SORTED) {
    const idx = cleaned.lastIndexOf(alias);
    if (idx > bestPos) {
      bestPos = idx;
      bestId = id;
    }
  }
  return bestId;
}

const ACTION_VERBS_RE = /(?:道|说|问|答|笑|叹|喝|骂|喊|叫|走|步|跨|迈|站|立|坐|蹲|跪|倚|靠|望|看|瞥|扫|盯|抬|低|转|回|侧|点|摇|拔|挥|劈|刺|挡|接|拿|握|攥|捧|托|递|伸|按|拍|扶|拉|扯|推|抓|摸|掏|取|解|收|藏|系|穿|换|披|戴|挑|端|斟|饮|喝|吃|嚼|咬|咳|喘|皱|蹙|抿|颤|抖|点头|摇头|起身|俯身|拱手|抱拳|作揖|行礼|上马|下马|策马|勒缰|纵马|跃|纵|掠|奔|驰)/;

function isPhysicallyPresentInNarration(narr: string, alias: string): boolean {
  let idx = narr.indexOf(alias);
  while (idx !== -1) {
    const before = narr.slice(Math.max(0, idx - 12), idx);
    const after = narr.slice(idx + alias.length, idx + alias.length + 14);
    const isRemoteRef = /(?:想起|回想|念叨|挂念|听闻|听说|远在|千里之外|当年|早年|去冬|前年|昔年|替|托|寻|找|问起|说起|提起|谈起|聊起|捎信|寄|葬|墓|冢|灵|遗言|遗物|遗墨|所托|留下的|所赠)/.test(before);
    const hasActionAfter = ACTION_VERBS_RE.test(after);
    const hasDirectEncounterBefore = /(?:见到了?|遇见|撞见|迎上|望见|瞥见|扶住|拉住|拦住|盯着|看向|望向|转向|陪着|护着|领着|带着|跟着|并肩)/.test(before);
    if (!isRemoteRef && (hasActionAfter || hasDirectEncounterBefore)) return true;
    idx = narr.indexOf(alias, idx + alias.length);
  }
  return false;
}

function isPlacePhysicallyVisited(narr: string, alias: string): boolean {
  let idx = narr.indexOf(alias);
  while (idx !== -1) {
    const before = narr.slice(Math.max(0, idx - 12), idx);
    const after = narr.slice(idx + alias.length, idx + alias.length + 10);
    const isRemoteRef = /(?:辞别|别过|离开|远在|当年|早年|去冬|前年|昔年|想起|回想|念叨|挂念|听闻|听说|逃回|带回|送回|寄回|往|奔|赴|去|回|托|来自|出自|自)/.test(before);
    const isRemoteAfter = /(?:旧事|那头|那边|旧案|来的|方向|一带|托|捎)/.test(after);
    if (!isRemoteRef && !isRemoteAfter) return true;
    idx = narr.indexOf(alias, idx + alias.length);
  }
  return false;
}

// ==========================
// Core Deterministic Graph Scanner
// ==========================

interface SectionDoc {
  vol: string;
  chapter: string;
  chNum: number;
  section: string;
  file: string;
  raw: string;
}

function loadAllSections(): SectionDoc[] {
  const docs: SectionDoc[] = [];
  for (let v = 1; v <= 5; v++) {
    const dir = `drafts/vol${v}`;
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir)
      .filter((f) => /^ch\d{2}-s\d{2}\.md$/.test(f))
      .sort();
    for (const f of files) {
      const m = f.match(/^(ch(\d{2}))-(s\d{2})\.md$/)!;
      const filePath = `${dir}/${f}`;
      docs.push({
        vol: `vol${v}`,
        chapter: m[1]!,
        chNum: Number(m[2]!),
        section: m[3]!,
        file: filePath,
        raw: readFileSync(filePath, 'utf8'),
      });
    }
  }
  return docs;
}

export function scanCrosslineEpistemic(sections: SectionDoc[]): {
  cards: EpistemicLeakCard[];
  totalUtterances: number;
} {
  const known = buildInitialKnown();
  const getKnown = (speaker: string): Set<string> => {
    if (!known.has(speaker)) known.set(speaker, new Set());
    return known.get(speaker)!;
  };

  // Track which networks/characters each speaker has physically shared scenes with (for bridge notes)
  const coPresentWith = new Map<string, Set<string>>();
  const recordCoPresent = (a: string, b: string) => {
    if (a === b) return;
    if (!coPresentWith.has(a)) coPresentWith.set(a, new Set());
    coPresentWith.get(a)!.add(b);
  };
  const speakerChapters = new Map<string, number[]>();
  const recordChapter = (a: string, ch: number) => {
    if (!speakerChapters.has(a)) speakerChapters.set(a, []);
    const arr = speakerChapters.get(a)!;
    if (arr[arr.length - 1] !== ch) arr.push(ch);
  };

  // Avoid duplicate alerts for the same (speaker, entity) after its FIRST cold drop
  const alreadyFlagged = new Set<string>();
  const cards: EpistemicLeakCard[] = [];
  let totalUtterances = 0;

const TRACKED_PERSON_IDS = new Set(
  TRACKED_ENTITIES.filter((e) => e.kind === 'person').map((e) => e.id)
);

  for (const sec of sections) {
    const allLines = sec.raw.split(/\r?\n/);

    // Split section into sub-scenes by `*　　*　　*` or `***` so two scenes never bleed presence!
    const scenes: Array<{ startLine: number; lines: string[] }> = [];
    let curStart = 0;
    let curLines: string[] = [];
    for (let i = 0; i < allLines.length; i++) {
      const t = allLines[i]!.trim();
      if (/^\*\s+\*\s+\*$|^\*\*\*+$/.test(t)) {
        if (curLines.length > 0) scenes.push({ startLine: curStart, lines: curLines });
        curStart = i + 1;
        curLines = [];
      } else {
        curLines.push(allLines[i]!);
      }
    }
    if (curLines.length > 0) scenes.push({ startLine: curStart, lines: curLines });

    for (const scene of scenes) {
      const lines = scene.lines;
      const presentPeople = new Set<string>();
      const presentPlaces = new Set<string>();
      const presentItems = new Set<string>();

      const lineSpeakers: Array<{ absLineIdx: number; localIdx: number; speaker: string; quote: string }> = [];
      let lastSpeaker = '未知';

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (!line.trim() || line.startsWith('#')) continue;

        const narr = stripQuotes(line);
        for (const ent of TRACKED_ENTITIES) {
          for (const al of ent.aliases) {
            if (!narr.includes(al)) continue;
            if (ent.kind === 'person') {
              if (isPhysicallyPresentInNarration(narr, al)) {
                presentPeople.add(ent.id);
                break;
              }
            } else if (ent.kind === 'place') {
              if (isPlacePhysicallyVisited(narr, al)) {
                presentPlaces.add(ent.id);
                break;
              }
            } else if (ent.kind === 'item') {
              if (isPlacePhysicallyVisited(narr, al)) {
                presentItems.add(ent.id);
                break;
              }
            }
          }
        }

        const spans = extractQuotesWithSpans(line);
        if (spans.length > 0) {
          for (let qIdx = 0; qIdx < spans.length; qIdx++) {
            const sp = spans[qIdx]!;
            // Skip short non-dialogue quote tags like 刻着「真定」二字 / 写着「xxx」 / 匾上「承天寺」
            if (
              sp.quote.length <= 12 &&
              /(?:刻着|写着|印着|题着|书着|匾上|写下|记下|钉着|号称|称作|叫做|唤作|写有|标着|二字|三字|四字|六字|八字|一字)/.test(
                sp.prefix.slice(-16) + sp.suffix.slice(0, 12)
              )
            ) {
              continue;
            }
            let spk = findSpeakerInNarration(sp.prefix);
            // If prefix is empty (bare dialogue starting line), check suffix right after first closing quote
            if (!spk && qIdx === 0 && sp.suffix.trim()) {
              spk = findSpeakerInNarration(sp.suffix.slice(0, 40));
            }
            // If prefix has "老人/老儒/老汉/老者" or pronoun "他/她", fall back to lastSpeaker ONLY when prefix has speech verb
            if (!spk && /(?:道|问|答|笑|叹|喝|骂|喊|说|叫|续|接|催|补|嘱)/.test(sp.prefix.slice(-12))) {
              if (/^[他她老那]/.test(sp.prefix.trim()) || sp.prefix.trim().length <= 12) {
                spk = lastSpeaker !== '未知' ? lastSpeaker : null;
              }
            }
            const resolved = spk ? normSpeaker(spk) : '未知';
            if (resolved !== '未知') {
              lastSpeaker = resolved;
              if (TRACKED_PERSON_IDS.has(resolved)) {
                presentPeople.add(resolved);
              }
            }
            lineSpeakers.push({
              absLineIdx: scene.startLine + i,
              localIdx: i,
              speaker: resolved,
              quote: sp.quote,
            });
          }
        }
      }

      // Record co-presence among everyone physically present in this sub-scene
      for (const p of presentPeople) {
        recordChapter(p, sec.chNum);
        for (const other of presentPeople) recordCoPresent(p, other);
        const k = getKnown(p);
        for (const other of presentPeople) k.add(other);
        for (const pl of presentPlaces) k.add(pl);
        for (const it of presentItems) k.add(it);
      }

      // Pass B: walk dialogue utterances sequentially; check cold name drops BEFORE adding spoken entities to listeners
      for (const item of lineSpeakers) {
        const { absLineIdx, localIdx, speaker, quote } = item;
        totalUtterances++;

        const mentionedEntities = findEntityMatches(quote);

        if (TRACKED_PERSON_IDS.has(speaker)) {
          const spkKnown = getKnown(speaker);
          for (const { entity, alias } of mentionedEntities) {
            if (entity.id === speaker) continue;
            if (spkKnown.has(entity.id)) continue;

            const key = `${speaker}::${entity.id}`;
            if (!alreadyFlagged.has(key)) {
              alreadyFlagged.add(key);

              const bridges: string[] = [];
              const mates = coPresentWith.get(speaker) || new Set<string>();
              for (const mate of mates) {
                if (mate === speaker) continue;
                if (getKnown(mate).has(entity.id)) {
                  bridges.push(mate);
                }
              }

              const ctxBefore: string[] = [];
              for (let b = Math.max(0, localIdx - 4); b < localIdx; b++) {
                if (lines[b]!.trim()) ctxBefore.push(`L${scene.startLine + b + 1}: ${lines[b]!.trim()}`);
              }
              const ctxAfter: string[] = [];
              for (let a = localIdx + 1; a <= Math.min(lines.length - 1, localIdx + 3); a++) {
                if (lines[a]!.trim()) ctxAfter.push(`L${scene.startLine + a + 1}: ${lines[a]!.trim()}`);
              }

              const chList = speakerChapters.get(speaker) || [];
              cards.push({
                card_id: `CL-${String(cards.length + 1).padStart(3, '0')}`,
                uid: `${sec.chapter}-${sec.section}:L${absLineIdx + 1}`,
                chapter: sec.chapter,
                chNum: sec.chNum,
                file: sec.file,
                line: absLineIdx + 1,
                speaker,
                entity_id: entity.id,
                entity_kind: entity.kind,
                entity_network: entity.network,
                matched_alias: alias,
                quote,
                full_line: allLines[absLineIdx]!.trim(),
                context_before: ctxBefore.slice(-2),
                context_after: ctxAfter.slice(0, 2),
                speaker_history_summary: `曾出场回次：Ch${chList.join(',Ch') || sec.chNum}；同场熟人：${Array.from(mates).slice(0, 12).join('、') || '无'}`,
                has_bridge_contact: bridges.length > 0,
                bridge_notes:
                  bridges.length > 0
                    ? `曾与知情者（${bridges.slice(0, 6).join('、')}）同场共处，但正文从未写过上述人向 ${speaker} 提及「${entity.id}」`
                    : `${speaker} 从未接触过任何知晓「${entity.id}」的知情者`,
              });
            }

            spkKnown.add(entity.id);
          }
        }

        // Propagate heard entities to everyone physically present in this sub-scene
        for (const p of presentPeople) {
          if (p === speaker) continue;
          const k = getKnown(p);
          for (const { entity } of mentionedEntities) {
            k.add(entity.id);
          }
        }
      }
    }
  }

  return { cards, totalUtterances };
}

// ==========================
// LLM Red-Team Verification
// ==========================

const CROSSLINE_SYSTEM_PROMPT = `你是传统武侠长篇《河岳正气歌》的「跨线信息流与认知越界」终审总编。
确定性图谱脚本刚刚扫描了全书 60 回 300 节，筛出了一批「角色 A 在对白中首次直呼某专有人名/特定地名/秘物名 E，但脚本在前文未找到 A 直接接触过 E 或当场听旁人提过 E」的候选卡。

你的任务极其精准——严格区分【真认知越界】与【误报放行】：

【必须检出的两类真病灶】
1. HARD_EPISTEMIC_LEAK（HIGH）：
   - 角色 A 根本没有机会认识、去过或听闻具体实体 E（例如：北方线的韩青槐从未去过江南、也从未听人提过「平江承天寺」，却在 ch58-s02 张口要求「带回平江承天寺」；或初入江湖的角色在别人报姓名之前直接叫出对方名字/绰号；或反派跨省直接叫出从未照面的主角真名）。
2. UNATTRIBUTED_OFFSCREEN（MED）：
   - 角色 A 虽然曾与知情者（如周衡/沈荇/严修明）同行或同院共处（理论上可能幕后聊起过），但正文里从未交代过，导致 A 突然精准报出陌生人名或地名（如韩青槐突然说「托许明昭的商船」却没说「听沈姑娘提过」），读者会有突兀跳跃感，补半句「早前听某某提过」即可彻底严密。

【必须放行（严禁误报）的五类情况】
1. 说话人误归属：看【本行原文】和【上文】，实际说这句话的人不是卡片标的 speaker，而是在场另一位本来就认识 E 的人（例如其实是周衡/沈荇/林子敬说的）。
2. 当场刚读信/看物件/听刚说过的话：本句或紧邻上文明确写角色刚拆信、看腰牌、看名册、刚听对方介绍。
3. 合理江湖/朝堂公知：高官/权贵/大侠知道全国闻名人物（如李孟、阿鲁浑、云台严山长、太湖祝当家、白马寺、功德寺等名号），或同门/同乡长辈本就听说过同道名宿，不算越界。
4. 别名碰撞/并非指该实体：例如「守矩」指别词、某泛称并非特指该人。
5. 说话人在本句里自己已交代了消息来源（例如明确说了「听周兄弟说」「前日听人传言」）。

输出严格 JSON（绝不输出 markdown 代码块外的多余文字）：
{
  "findings": [
    {
      "card_id": "原样回填输入里的 card_id",
      "code": "HARD_EPISTEMIC_LEAK | UNATTRIBUTED_OFFSCREEN",
      "severity": "HIGH | MED",
      "quote": "从本行原文中一字不差摘录的越界对白短句",
      "reason": "一针见血说明为什么该角色此刻不该直接报出这个名字/地名",
      "fix_suggestion": "极简修法（改泛称留给知情人决定，或补半句消息来源）"
    }
  ]
}
若本批全是误报，返回 {"findings": []}。`;

function formatBatchPrompt(cards: EpistemicLeakCard[]): string {
  return cards
    .map((c) => {
      const parts = [
        `=== 卡片 ${c.card_id} | ${c.uid} | 标定说话人：${c.speaker} | 首次直呼实体：${c.entity_id}（${c.entity_kind}，所属线：${c.entity_network}，命中词：「${c.matched_alias}」） ===`,
        `[说话人前史]: ${c.speaker_history_summary}`,
        `[图谱判定]: ${c.bridge_notes}`,
      ];
      if (c.context_before.length > 0) parts.push(`[上文]:\n${c.context_before.join('\n')}`);
      parts.push(`[本行原文]:\nL${c.line}: ${c.full_line}`);
      if (c.context_after.length > 0) parts.push(`[下文]:\n${c.context_after.join('\n')}`);
      return parts.join('\n');
    })
    .join('\n\n');
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function auditBatchLLM(
  batchId: string,
  cards: EpistemicLeakCard[],
  fileTextCache: Map<string, string>
): Promise<CacheEntry> {
  const userPrompt = formatBatchPrompt(cards);
  const byId = new Map(cards.map((c) => [c.card_id, c]));

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const effort = attempt === 1 ? REASONING_EFFORT : 'none';
    const useModel = attempt >= 3 ? 'deepseek-chat' : MODEL;
    try {
      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(120_000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          model: useModel,
          ...(effort !== 'none' ? { reasoning_effort: effort } : {}),
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: CROSSLINE_SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data: any = await resp.json();
      const rawContent = data?.choices?.[0]?.message?.content || '{"findings":[]}';
      let parsed: any;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = m ? JSON.parse(m[0]) : { findings: [] };
      }

      const rawList: any[] = Array.isArray(parsed.findings) ? parsed.findings : [];
      const findings: CrosslineFinding[] = [];
      let dropped = 0;

      for (const item of rawList) {
        const cid = String(item?.card_id || '').trim();
        const card = byId.get(cid);
        if (!card) continue;
        const quote = String(item?.quote || '').trim();
        const fileSrc = fileTextCache.get(card.file) || card.full_line;
        if (!quote || !verifyQuoteInText(quote, fileSrc)) {
          dropped++;
          continue;
        }
        const code: CrosslineCode =
          item?.code === 'HARD_EPISTEMIC_LEAK' ? 'HARD_EPISTEMIC_LEAK' : 'UNATTRIBUTED_OFFSCREEN';
        const sev: 'HIGH' | 'MED' = item?.severity === 'HIGH' ? 'HIGH' : 'MED';
        findings.push({
          card_id: card.card_id,
          uid: card.uid,
          chapter: card.chapter,
          chNum: card.chNum,
          file: card.file,
          line: card.line,
          speaker: card.speaker,
          entity_id: card.entity_id,
          matched_alias: card.matched_alias,
          code,
          severity: sev,
          quote,
          reason: String(item?.reason || '').trim(),
          fix_suggestion: String(item?.fix_suggestion || '').trim(),
        });
      }

      return {
        batch_id: batchId,
        findings,
        dropped_unverified: dropped,
        prompt_tokens: data?.usage?.prompt_tokens || 0,
        completion_tokens: data?.usage?.completion_tokens || 0,
        cache_hit_tokens: data?.usage?.prompt_cache_hit_tokens || 0,
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`Failed batch ${batchId}: ${String(lastErr)}`);
}

async function runPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

function writeFinalReports(
  totalUtterances: number,
  cards: EpistemicLeakCard[],
  entries: CacheEntry[]
): void {
  mkdirSync('reports', { recursive: true });
  const allFindings = entries.flatMap((e) => e.findings);
  const dropped = entries.reduce((acc, e) => acc + e.dropped_unverified, 0);
  const sevRank = { HIGH: 0, MED: 1 } as const;
  allFindings.sort(
    (a, b) => sevRank[a.severity] - sevRank[b.severity] || a.chNum - b.chNum || a.line - b.line
  );

  const highCount = allFindings.filter((f) => f.severity === 'HIGH').length;
  const medCount = allFindings.filter((f) => f.severity === 'MED').length;

  writeFileSync(
    OUT_AUDIT_JSON,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        total_utterances: totalUtterances,
        candidate_cards: cards.length,
        batches_run: entries.length,
        dropped_unverified: dropped,
        HIGH: highCount,
        MED: medCount,
        findings: allFindings,
      },
      null,
      2
    )
  );

  const md: string[] = [
    '# 《河岳正气歌》跨线人物认知图谱审计报告',
    '',
    `> 全书对白句：**${totalUtterances}**｜确定性接触图谱筛出冷直呼卡：**${cards.length}**｜LLM 批次：${entries.length}｜过滤幻觉：${dropped}｜核定真病灶：**HIGH=${highCount}** / **MED=${medCount}**`,
    '',
    '## 一、核定跨线认知越界清单',
    '',
  ];

  if (allFindings.length === 0) {
    md.push('> 零检出！全书无跨线陌生人名/地名直呼穿帮。');
  } else {
    for (const f of allFindings) {
      md.push(
        `### [${f.severity}][${f.code}] \`${f.file}:L${f.line}\` · ${f.speaker} → 「${f.entity_id}」（命中：${f.matched_alias}）`,
        `- **原文**：「${f.quote}」`,
        `- **根因**：${f.reason}`,
        `- **修法**：${f.fix_suggestion}`,
        ''
      );
    }
  }

  writeFileSync(OUT_AUDIT_MD, md.join('\n') + '\n');
  console.log(
    `\nCROSSLINE_EPISTEMIC_DONE utterances=${totalUtterances} cards=${cards.length} batches=${entries.length} HIGH=${highCount} MED=${medCount} dropped=${dropped}`
  );
  console.log(`Wrote ${OUT_AUDIT_MD} & ${OUT_AUDIT_JSON}`);
}

// ==========================
// Self-Test (4 deterministic tests)
// ==========================

function runSelfTest(): void {
  const results: { name: string; pass: boolean; detail: string }[] = [];
  const assert = (name: string, cond: boolean, detail: string) => results.push({ name, pass: cond, detail });

  // T1: Han Qinghuai cold-dropping 承天寺 and 许明昭 MUST be flagged
  {
    const synthetic: SectionDoc[] = [
      {
        vol: 'vol5',
        chapter: 'ch58',
        chNum: 58,
        section: 's02',
        file: 'drafts/vol5/ch58-s02.md',
        raw: [
          '周衡与沈荇赶到山口，见到了韩青槐。',
          '韩青槐道：「劳烦沈妹妹把名册亲手交给许明昭，再把裴前辈遗物带回平江承天寺。」',
        ].join('\n\n'),
      },
    ];
    const { cards } = scanCrosslineEpistemic(synthetic);
    const hasTemple = cards.some((c) => c.speaker === '韩青槐' && c.entity_id === '承天寺');
    const hasXu = cards.some((c) => c.speaker === '韩青槐' && c.entity_id === '许明昭');
    assert('T1_catch_han_qinghuai_cold_drops', hasTemple && hasXu, `temple=${hasTemple} xu=${hasXu}`);
  }

  // T2: If Zhou Heng mentions 承天寺 first in the same scene, Han Qinghuai echoing it later MUST NOT be flagged
  {
    const synthetic: SectionDoc[] = [
      {
        vol: 'vol1',
        chapter: 'ch10',
        chNum: 10,
        section: 's04',
        file: 'drafts/vol1/ch10-s04.md',
        raw: '周衡跨进承天寺东偏院，见了郑思肖。',
      },
      {
        vol: 'vol5',
        chapter: 'ch58',
        chNum: 58,
        section: 's02',
        file: 'drafts/vol5/ch58-s02.md',
        raw: [
          '周衡与沈荇赶到山口，见到了韩青槐。',
          '周衡道：「我俩先回平江承天寺封存铁匣。」',
          '韩青槐道：「既去承天寺，便把这包旧物一并带去罢。」',
        ].join('\n\n'),
      },
    ];
    const { cards } = scanCrosslineEpistemic(synthetic);
    const hasTemple = cards.some((c) => c.speaker === '韩青槐' && c.entity_id === '承天寺');
    assert('T2_heard_on_page_propagates', !hasTemple, `cards=${cards.length}`);
  }

  // T3: Zheng Sixiao hearing Geng Shan's name from Zhou Heng in ch60-s01 MUST NOT be flagged
  {
    const synthetic: SectionDoc[] = [
      {
        vol: 'vol5',
        chapter: 'ch60',
        chNum: 60,
        section: 's01',
        file: 'drafts/vol5/ch60-s01.md',
        raw: [
          '周衡、沈荇与林子敬坐在承天寺草寮里，案后是郑思肖。',
          '周衡道：「死在桥头的，是我结义兄长耿山。」',
          '郑思肖道：「这位耿山壮士，是甚么出身？」',
        ].join('\n\n'),
      },
    ];
    const { cards } = scanCrosslineEpistemic(synthetic);
    const hasGeng = cards.some((c) => c.speaker === '郑思肖' && c.entity_id === '耿山');
    assert('T3_zheng_sixiao_hears_geng_shan', !hasGeng, `hasGeng=${hasGeng}`);
  }

  // T4: Zhou Heng visiting 红枫谷 directly unlocks 卫沧 & 红枫谷 for Zhou Heng
  {
    const synthetic: SectionDoc[] = [
      {
        vol: 'vol3',
        chapter: 'ch34',
        chNum: 34,
        section: 's01',
        file: 'drafts/vol3/ch34-s01.md',
        raw: '周衡与沈荇走进红枫谷，见到了卫沧。',
      },
      {
        vol: 'vol4',
        chapter: 'ch37',
        chNum: 37,
        section: 's01',
        file: 'drafts/vol4/ch37-s01.md',
        raw: '周衡道：「去年在红枫谷承蒙卫前辈指点。」',
      },
    ];
    const { cards } = scanCrosslineEpistemic(synthetic);
    assert('T4_direct_contact_unlocks', cards.length === 0, `cards=${cards.length}`);
  }

  // T5: Multi-speaker paragraph (like real ch58-s02:L69) MUST attribute second quote to 韩青槐 and flag 承天寺!
  {
    const synthetic: SectionDoc[] = [
      {
        vol: 'vol5',
        chapter: 'ch58',
        chNum: 58,
        section: 's02',
        file: 'drafts/vol5/ch58-s02.md',
        raw: '沈荇郑重道：「青槐姐放宽心，许姐姐那边我同衡哥去说。」韩青槐又取出布包递过去，道：「劳你同周兄弟一并带回平江承天寺，寻个净处安放。」',
      },
    ];
    const { cards } = scanCrosslineEpistemic(synthetic);
    const hasTemple = cards.some((c) => c.speaker === '韩青槐' && c.entity_id === '承天寺');
    assert('T5_multi_speaker_paragraph_catches_second_speaker', hasTemple, `hasTemple=${hasTemple} cards=${JSON.stringify(cards.map((c) => `${c.speaker}->${c.entity_id}`))}`);
  }

  let passed = 0;
  for (const r of results) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name} — ${r.detail}`);
    if (r.pass) passed++;
  }
  console.log(`\nCROSSLINE_EPISTEMIC_SELF_TEST ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

// ==========================
// Main
// ==========================

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }

  const sections = loadAllSections();
  const { cards, totalUtterances } = scanCrosslineEpistemic(sections);
  mkdirSync('reports', { recursive: true });
  writeFileSync(
    OUT_CARDS_JSON,
    JSON.stringify({ total_utterances: totalUtterances, candidate_cards: cards.length, cards }, null, 2)
  );
  console.log(`OFFLINE_SCAN utterances=${totalUtterances} cold_name_drop_cards=${cards.length}`);

  if (!args.has('--llm')) {
    // Print compact summary of top cards
    for (const c of cards.slice(0, 25)) {
      console.log(`  ${c.card_id} ${c.uid} | ${c.speaker} -> ${c.entity_id} (${c.matched_alias}) | bridge=${c.has_bridge_contact}`);
    }
    return;
  }

  if (!API_KEY) {
    console.error('Missing DEEPSEEK_API_KEY in environment or .env.local');
    process.exit(1);
  }

  if (args.has('--fresh') && existsSync(CACHE_JSONL)) {
    unlinkSync(CACHE_JSONL);
  }

  const cached = new Map<string, CacheEntry>();
  if (existsSync(CACHE_JSONL)) {
    for (const line of readFileSync(CACHE_JSONL, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as CacheEntry;
        cached.set(e.batch_id, e);
      } catch {
        // ignore partial line
      }
    }
  }

  const fileTextCache = new Map<string, string>();
  for (const s of sections) fileTextCache.set(s.file, s.raw);

  const batches = chunkArray(cards, BATCH_SIZE).map((batchCards, idx) => ({
    batchId: `B${String(idx + 1).padStart(3, '0')}`,
    batchCards,
  }));

  const todo = batches.filter((b) => !cached.has(b.batchId));
  console.log(
    `Running crossline LLM audit: total_batches=${batches.length} cached=${cached.size} todo=${todo.length} model=${MODEL}`
  );

  const t0 = Date.now();
  await runPool(todo, CONCURRENCY, async ({ batchId, batchCards }) => {
    const entry = await auditBatchLLM(batchId, batchCards, fileTextCache);
    cached.set(batchId, entry);
    appendFileSync(CACHE_JSONL, JSON.stringify(entry) + '\n');
    console.log(
      `  [${batchId}] cards=${batchCards.length} findings=${entry.findings.length} dropped=${entry.dropped_unverified} tok=${entry.prompt_tokens}+${entry.completion_tokens}`
    );
    return entry;
  });

  const allEntries = batches.map((b) => cached.get(b.batchId)!).filter(Boolean);
  writeFinalReports(totalUtterances, cards, allEntries);
  console.log(`Elapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
