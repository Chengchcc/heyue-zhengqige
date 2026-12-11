# AGENTS.md ——《河岳正气歌》协作规则

> 本仓库是 5 册 50 回传统武侠长篇 **《河岳正气歌》** 的单一工作区：设定在 `wiki/`（含七大区域地图 `wiki/locations/`），总纲与分卷细纲在 `outline/`，正文在 `drafts/vol{1..5}/`，分镜在 `storyboards/`，巡检输出在 `reports/`，权威依据在 `STORY_BIBLE.md`。任何 Agent 动笔前必须先读本文件、`STORY_BIBLE.md`、`style/contract.md`、`style/scene-audit-rubric.md` 以及全局技能 `jinyong-style` 与 `writing-craft`。

---

## 一、三层写权限（+ 校验层只读）

| 层 | 范围 | 谁可写 | 说明 |
|---|---|---|---|
| **schema 层** | `AGENTS.md`、`style/`、`STORY_BIBLE.md`、`sources/` | **总编独占** | 规则、契约、权威设定与版本快照。 |
| **wiki 层** | `wiki/` 全量（三层记忆体系 + 七大地图 + 双态状态机 `wiki/state/`） | **设定 Agent 独占** | 含 `index.md`、`state/plot-graph.json`、`state/canon-state.json`、`vol-summaries/`、`characters/`、`world/`、`locations/`、`events/`、`threads/`、`relationships/`、`chapter-briefs/`、`ledger/`。 |
| **正文层** | `drafts/vol{1..5}/` | **作者独占** | 每回按自然戏份拆节（`chXX-s01.md`…，**不设单节/单回硬字数指标，以戏定量、宁紧勿水**），合回后生成 `chXX.md`。 |
| **分镜层** | `storyboards/` | **Lens（分镜）独占** | 节拍与动作走位脚本，供正文转译与连续性校验。 |
| **校验层** | `reports/` | **只读输出** | `bun scripts/verify-chapters.ts` 微观六闸门报告、`bun scripts/audit-plot-state.ts` 宏观十闸门报告与审稿单。 |

---

## 二、百万字三层分层记忆读取纪律

为避免长篇写到后半程上下文爆炸或记忆漂移，每节动笔前仅按以下三层读取：
1. **全局索引层（常驻）**：`wiki/index.md` + `style/contract.md` + `style/scene-audit-rubric.md` + `style/motifs-and-voices.md` + `style/pleasure-beats.md`。
2. **分卷摘要层（按进度）**：已完结分卷只读 `wiki/vol-summaries/vol{N}.md`，绝不把几十万字旧正文整本灌入上下文。
3. **当前场景包层（精确按需）**：当前回对应区域的 `wiki/locations/0X-*.md` 地图 + 出场人物的 `wiki/characters/*.md` + `wiki/world/martial-arts-lineage.md` 对应流派 + 涉及的 `wiki/threads/master-threads.md` 与上一节 `wiki/ledger/` 结算卡。

---

## 三、五类信息身份标签

每条设定均须标注身份，作者只认 **正式设定 + 正文事实** 为硬事实：
- **正式设定**：总编拍板的既定事实（canon），含《神雕》《倚天》正史防火墙与地理硬锁。
- **正文事实**：已写进定稿正文的情节与数字。
- **人物认知**：角色的主观误判、偏见或信息差，不可当客观真相。
- **后续计划**：已入细纲但尚未写到正文的安排。
- **提案**：待裁决的想法。

---

## 四、不可逾越的四条内容红线

1. **《神雕》/《倚天》零冲突红线**：严禁提前剧透或改动《倚天屠龙记》核心人物命运，严禁碰真刀真剑（屠龙刀、倚天剑）、九阳神功、九阴真经、乾坤大挪移；1307 年结局必须严格执行清场退场矩阵（周衡与沈荇封剑不散功、归隐豫西伏牛绝谷彻底退出中原武林）。
2. **元代制度与地理词典红线**：1303–1307 年无科举（停科举第 66–70 年），严禁明清科举官制穿帮词（进士、举人、考秀才、童生、八股、巡抚、总督、锦衣卫、东厂、银票、钱庄）；严禁太湖熬海盐、陆走湖心岛、跨区瞬移。
3. **纯正金庸风与邵氏武打表现、零网文腔**：严格遵守 `jinyong-style` 十部原著实测指纹、`wiki/world/martial-arts-lineage.md` 邵氏定场风格与「卷首大定场 + 常规章回无缝续拍 + 五册正宗元曲双联章/带过曲回目」体制，严禁网文装逼打脸套路、玄幻境界分级、武学设定科普与欧化翻译腔。
4. **微观六闸门 ＋ 宏观十闸门零超标（去字数与凑指标负担）**：每节/每回定稿必须同时通过：① `bun scripts/verify-chapters.ts --write-telemetry` 微观六闸门校验（`STYLE_OVER=0`、`CRAFT_OVER=0`、`ERA_OVER=0`、`EPISTEMIC_OVER=0`、`OOC_OVER=0`、`PACE_OVER=0`，彻底移除硬字数/逗号密度/感官密度等凑指标门槛，只保留反 AI 腔、古白话红线、时代硬锁、情报状态机、四维人物 OOC 与节奏阻力硬门）；② `bun scripts/audit-plot-state.ts` 宏观十闸门校验（`GRAPH_OVER=0`，涵盖前置锁、并发带宽、饥饿冷却、战争迷雾、吞吐填坑、张力波形、反小世界坍缩、冰山隐藏成就、载体退场前后台解耦与双信道解锁定律）；③ 三套确定性脚本 `--self-test` 全部通过（19 + 24 + 9 = 52 项变异测试）；④ 独立冷眼审稿代理按 `style/scene-audit-rubric.md` 审查剩余开放常识、交代癖与深层潜台词。
