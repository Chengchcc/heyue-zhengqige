# 《河岳正气歌》

> 传统金庸式长篇历史武侠 · 5 册 50 回（约 100 万字）· 元成宗大德七年至十一年（1303—1307）
> 书名取自文天祥《正气歌》「天地有正气，杂然赋流形；下则为河岳，上则为日星」。

## 目录索引

- [STORY_BIBLE.md](STORY_BIBLE.md) —— 权威总设定圣经（双脊梁、人物终局、五条红线）
- [AGENTS.md](AGENTS.md) —— 多 Agent 协作规则与三层记忆纪律
- [wiki/index.md](wiki/index.md) —— 设定百科总索引（人物、编年史、伏笔台账、元代史制、邵氏武学风格总谱）
- [wiki/state/plot-graph.json](wiki/state/plot-graph.json) —— **开放宇宙双态情节因果图与宏观节奏状态机真源**（配合 `scripts/audit-plot-state.ts` 十闸门校验）
- [wiki/locations/index.md](wiki/locations/index.md) —— **全书七大地理片区与核心场景地图 Wiki**（江南水乡、怀孟云台、黄泛江淮、晋南平阳、洛阳伏牛、元大都、京畿雪战走廊）
- [style/contract.md](style/contract.md) —— 金庸实测文风契约与四维镜头锁
- [style/motifs-and-voices.md](style/motifs-and-voices.md) —— 全书四大母题与核心人物声线盲测表
- [style/pleasure-beats.md](style/pleasure-beats.md) —— 全书五册 23 个金庸式高级爽点节奏总谱（压三放一、抑扬成浪）
- [outline/vol1-outline.md](outline/vol1-outline.md) —— 第一册【双调·折桂令】双联章 10 回细纲

## 校验与合回命令

```bash
# 运行微观六闸门自动校验（风格 / 手艺 / 元代词典 / 认知边界 / 角色OOC / 节奏）
bun scripts/verify-chapters.ts drafts/vol1/ch01-s01.md

# 运行宏观十闸门情节状态机与台前/幕后双平面审计
bun scripts/audit-plot-state.ts --simulate

# 将 5 节合成完整一回
bun scripts/assemble-chapter.ts vol1 ch01 "第一回 细雨孤舟封芦湾"
```
