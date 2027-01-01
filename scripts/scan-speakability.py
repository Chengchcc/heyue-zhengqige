#!/usr/bin/env python3
"""台词「可说性」初筛：找只能写、不能说的台词。读 reports/dialogue-scan/dialogue.jsonl，写 speakability.md / .jsonl。
规则为启发式，仅供排查，需人工/代理复核。"""
import json,re,collections,os
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); os.chdir(ROOT)
recs=[json.loads(l) for l in open('reports/dialogue-scan/dialogue.jsonl',encoding='utf8')]
WRITTEN='然而 因此 故而 倘若 是以 旋即 须臾 遂 乃 予以 亦 此乃 此番 彼时 倘 尔后 随即 业已 悉数 尽皆 而后 以致 从而 进而 鉴于 综上 其一 其二 其三 方能 抑或 兹 俾 既而 及至 唯有'.split()
NARR=re.compile(r'(?:\d|[一二三四五六七八九十百千万两]+)[^，。！？「」]{0,3}(?:里|丈|尺|斤|名|人|条|只|贯|石|日|月|年|更|步|骑)')
def flags(t):
    f=[]
    runs=[len(x) for x in re.split(r'[，。！？；、：…—]',t)]
    if max(runs)>=28: f.append('无气口长句(%d)'%max(runs))
    if len(t)>=90: f.append('整段过长(%d)'%len(t))
    w=[x for x in WRITTEN if x in t]
    if len(w)>=1 and not re.search('之乎者也',t): f.append('书面虚词:'+''.join(w[:3]))
    if t.count('的')>=5: f.append('的字堆叠(%d)'%t.count('的'))
    n=len(NARR.findall(t))
    if n>=4: f.append('数量时空清单(%d)'%n)
    if re.search(r'[\u4e00-\u9fa5]{4}[，、][\u4e00-\u9fa5]{4}[，、][\u4e00-\u9fa5]{4}',t): f.append('四字排比')
    return f
out=[];by=collections.defaultdict(lambda:[0,0]);kinds=collections.Counter()
for r in recs:
    f=flags(r['text']); r['flags']=f
    s=r['speaker'] or '未归属'; by[s][0]+=1
    if f:
        by[s][1]+=1; out.append(r)
        for x in f: kinds[re.sub(r'[(:].*','',x)]+=1
json.dump  # noqa
with open('reports/dialogue-scan/speakability.jsonl','w',encoding='utf8') as w:
    for r in out: w.write(json.dumps(r,ensure_ascii=False)+'\n')
L=[f"# 台词可说性初筛\n\n- 总句 {len(recs)}；命中任一规则 {len(out)}（{len(out)*100//len(recs)}%）\n- 规则分布：{dict(kinds)}\n\n## 各人命中率（≥15句）\n\n|人物|句数|命中|命中率|\n|---|---|---|---|"]
for s,(n,h) in sorted(by.items(),key=lambda x:-x[1][1]/max(1,x[1][0])):
    if n>=15: L.append(f"|{s}|{n}|{h}|{h*100//n}%|")
L.append("\n## 最重 40 句（按命中规则数+长度）\n")
for r in sorted(out,key=lambda r:(-len(r['flags']),-len(r['text'])))[:40]:
    L.append(f"- {r['sec']}:L{r['ln']} [{r['speaker'] or '?'}] {'/'.join(r['flags'])}\n  「{r['text'][:110]}」")
open('reports/dialogue-scan/speakability.md','w',encoding='utf8').write('\n'.join(L)+'\n')
print(len(recs),len(out),dict(kinds))
