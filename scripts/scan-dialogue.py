#!/usr/bin/env python3
"""全书台词全量扫描。只读 drafts/，写 reports/dialogue-scan/{dialogue.jsonl,summary.md}。
归属规则（保守）：紧邻引号的叙述里出现人名+言语动词（前置「X…道：「」或后置「」X道」）才归属，否则记为未归属。"""
import glob,re,json,collections,os
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); os.chdir(ROOT)
ALIAS={'周衡':['周衡'],'沈荇':['沈荇'],'耿山':['耿山'],'韩青槐':['韩青槐','青槐','苏合'],'严修明':['严修明','严山长'],'沙无尘':['沙无尘'],'贺重':['贺重'],'萧铁衣':['萧铁衣'],'林子敬':['林子敬'],'高承业':['高承业','高参政'],'宋致远':['宋致远','守矩'],'明觉':['明觉'],'王奎':['王奎'],'祝烈':['祝烈'],'桑吉':['桑吉'],'甘大成':['甘大成','甘大哥'],'甘二成':['甘二成'],'赵元朗':['赵元朗','元朗'],'卢怀安':['卢怀安','怀安'],'樊轻舟':['樊轻舟'],'崔伯谦':['崔伯谦'],'陈不归':['陈不归'],'巴图':['巴图'],'冯守拙':['冯守拙'],'马合木':['马合木'],'陆大娘':['陆大娘'],'那顺':['那顺'],'白景文':['白景文'],'卫沧':['卫沧'],'裴铮':['裴铮'],'许明昭':['许明昭'],'薛素娘':['薛素娘'],'严筠':['严筠'],'杜松年':['杜松年','松年'],'郭壮':['郭壮'],'郑思肖':['郑思肖'],'焦怀远':['焦怀远'],'陆清商':['陆清商'],'董彪':['董彪'],'戚猛':['戚猛'],'郝振山':['郝振山'],'李孟':['李孟'],'乌斯曼':['乌斯曼'],'孙婆婆':['孙婆婆'],'阿思兰':['阿思兰'],'阿兰':['阿兰'],'游通':['游通'],'魏宗岳':['魏宗岳'],'阿鲁浑':['阿鲁浑'],'钮成':['钮成'],'刘老':['刘老']}
A2N={a:n for n,al in ALIAS.items() for a in al}
NP='|'.join(sorted(A2N,key=len,reverse=True))
VERB=r'(?:道|说|问|喝|笑|骂|叹|嚷|叫|答|应|呼|吼|哼|接口|开口|续|补了一句|低声|沉声|冷冷|颤声|急声|朗声|扬声|高声)'
def quotes(l):
    out=[];i=0
    while True:
        a=l.find('「',i)
        if a<0: return out
        b=l.find('」',a)
        if b<0: return out
        out.append((a,b)); i=b+1
pre_re=re.compile(r'(%s)[^「」。；！？]{0,14}?%s[^「」。；！？]{0,6}$'%(NP,VERB))
post_re=re.compile(r'^[，,]?(%s)[^「」。；！？]{0,10}?%s'%(NP,VERB))
recs=[]
for f in sorted(glob.glob('drafts/vol*/ch[0-9][0-9]-s0*.md')):
    sec=os.path.basename(f)[:-3]
    for ln,l in enumerate(open(f,encoding='utf8').read().split('\n'),1):
        qs=quotes(l)
        for k,(a,b) in enumerate(qs):
            prev=qs[k-1][1] if k else -1
            nxt=qs[k+1][0] if k+1<len(qs) else len(l)
            pre=l[prev+1:a]; post=l[b+1:nxt]
            sp=None
            m=pre_re.search(pre[-40:]) if pre.strip() else None
            if m: sp=A2N[m.group(1)]
            else:
                m=post_re.match(post)
                if m: sp=A2N[m.group(1)]
            recs.append(dict(sec=sec,ln=ln,speaker=sp,text=l[a+1:b],nq=len(qs)))
os.makedirs('reports/dialogue-scan',exist_ok=True)
with open('reports/dialogue-scan/dialogue.jsonl','w',encoding='utf8') as w:
    for r in recs: w.write(json.dumps(r,ensure_ascii=False)+'\n')
by=collections.defaultdict(list)
for r in recs:
    if r['speaker']: by[r['speaker']].append(r['text'])
tot=len(recs); att=sum(len(v) for v in by.values())
L=[f"# 全书台词扫描摘要\n\n- 对白总数：{tot}；可归属：{att}（{att*100//tot}%）；未归属：{tot-att}\n- 归属规则：保守，仅紧邻「人名+言语动词」。未归属多为连续对答省略署名的句子。\n\n## 各人统计（可归属句）\n\n|人物|句数|均长|≤8字短句%|问句%|感叹%|自称|句末语气词(前4)|高频开头(前3)|\n|---|---|---|---|---|---|---|---|---|"]
SELF=['我','某','老夫','老朽','洒家','贫道','下官','本官','在下','晚辈','弟子','俺','咱','老汉','萧某','周某','严某','耿某','党某']
for n,v in sorted(by.items(),key=lambda x:-len(x[1])):
    if len(v)<15: continue
    ln=[len(t) for t in v]
    short=sum(1 for x in ln if x<=8)*100//len(v)
    q=sum(1 for t in v if re.search('[？]|么[」。]?$|吗$|呢$',t))*100//len(v)
    ex=sum(1 for t in v if '！' in t)*100//len(v)
    selfc=collections.Counter(s for t in v for s in SELF if s in t)
    sl=', '.join(f'{k}{c}' for k,c in selfc.most_common(3))
    end=collections.Counter(re.sub(r'[」。！？…，]','',t)[-1:] for t in v if len(re.sub(r'[」。！？…，]','',t))>0)
    e=' '.join(f'{k}{c}' for k,c in end.most_common(4))
    op=collections.Counter(t[:2] for t in v)
    o=' '.join(f'{k}{c}' for k,c in op.most_common(3))
    L.append(f"|{n}|{len(v)}|{sum(ln)//len(ln)}|{short}|{q}|{ex}|{sl}|{e}|{o}|")
open('reports/dialogue-scan/summary.md','w',encoding='utf8').write('\n'.join(L)+'\n')
print(tot,att)
