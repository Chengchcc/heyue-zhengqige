#!/usr/bin/env python3
"""呼吸感诊断：统计每节「连续无人声叙述」最长长度。只读 drafts/，写 reports/dialogue-scan/silence.{json,md}。
无人声 = 段内不含「」对白。连续多段无人声叙述的字数即为一次「憋气」。"""
import glob,re,json,os
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); os.chdir(ROOT)
rows=[]
for f in sorted(glob.glob('drafts/vol*/ch[0-9][0-9]-s0*.md')):
    s=open(f,encoding='utf8').read(); t=len(re.sub(r'\s','',s))
    ps=[p.strip() for p in s.split('\n') if p.strip() and not p.startswith('#') and p.strip()!='* * *']
    runs=[];cur=0;curp=0
    for p in ps:
        if '「' in p:
            if cur: runs.append((cur,curp))
            cur=0;curp=0
        else: cur+=len(p);curp+=1
    if cur: runs.append((cur,curp))
    mx=max(runs,key=lambda r:r[0]) if runs else (0,0)
    rows.append(dict(sec=os.path.basename(f)[:-3],vol=f.split('/')[1],chars=t,max_run=mx[0],max_run_paras=mx[1],runs_1500=sum(1 for r in runs if r[0]>=1500),runs_1000=sum(1 for r in runs if r[0]>=1000),voice_points=len(re.findall('「',s))))
json.dump(rows,open('reports/dialogue-scan/silence.json','w'),ensure_ascii=False,indent=1)
L=['# 呼吸感诊断：连续无人声叙述（憋气段）\n','|节|字数|最长无人声连续(字/段)|≥1500字次数|≥1000字次数|','|---|---|---|---|---|']
for r in sorted(rows,key=lambda r:-r['max_run'])[:60]: L.append(f"|{r['sec']}|{r['chars']}|{r['max_run']}/{r['max_run_paras']}|{r['runs_1500']}|{r['runs_1000']}|")
open('reports/dialogue-scan/silence.md','w',encoding='utf8').write('\n'.join(L)+'\n')
import statistics
m=[r['max_run'] for r in rows]; print('节数',len(rows),'中位',statistics.median(m),'≥1000',sum(1 for x in m if x>=1000),'≥1500',sum(1 for x in m if x>=1500),'≥2000',sum(1 for x in m if x>=2000),'max',max(m))
