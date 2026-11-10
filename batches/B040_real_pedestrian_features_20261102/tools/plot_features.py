"""Plot actual recorded paths and physical-time speed profiles using Matplotlib."""
import hashlib
import json
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use('Agg')
from matplotlib import pyplot as plt
from matplotlib import font_manager

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
SOURCE=ROOT.parent/'PedestrianInteraction'
OUT=BATCH/'results/figures_v1'
font=Path('C:/Windows/Fonts/msyh.ttc')
font_manager.fontManager.addfont(str(font))
plt.rcParams.update({'font.family':font_manager.FontProperties(fname=str(font)).get_name(),
    'axes.unicode_minus':False,'svg.fonttype':'none','font.size':10,
    'axes.spines.top':False,'axes.spines.right':False})
demo=json.loads((SOURCE/'batches/B057_evaluation_demo/runs/R0001_case_export/results/demo_data.json').read_text('utf-8'))
stats_path=BATCH/'results/features_v1/gallery_case_features.json'
stats=json.loads(stats_path.read_text('utf-8'))
lookup={c['case_id']:c for c in stats}
cases={c['id']:c for c in demo['real']}
selected=[('C006','起步后继续加速'),('C007','走到一处后持续停留'),('C010','停顿后反向移动，再次停顿'),
          ('C015','移动中持续改变方向'),('C001','减速后折返'),('C013','改变走向，同时继续前进')]
OUT.mkdir(parents=True,exist_ok=True)
fig,axes=plt.subplots(6,2,figsize=(12,19),gridspec_kw={'width_ratios':[1,1.8]})
colors=['#2477ae','#c5791f','#b13b46']
for (cid,title),(ax,bx) in zip(selected,axes):
    c=cases[cid];h=np.asarray(c['history']);f=np.asarray(c['future']);s=lookup[cid]
    ax.plot(h[:,0],h[:,1],color='#a2a6ab',lw=1.8,label='历史')
    ax.plot(f[:,0],f[:,1],color='#242a32',lw=2,label='真实后续')
    ax.scatter(*f[0],s=22,color='#242a32',zorder=4)
    ax.annotate('0秒',f[0],xytext=(5,-12),textcoords='offset points',fontsize=8)
    offsets={1:(5,4),3:(5,4),5:(5,4)}
    if cid=='C007': offsets={1:(-30,15),3:(22,4),5:(20,-18)}
    if cid=='C001': offsets[1]=(-24,-15)
    for sec,col in zip([1,3,5],colors):
        p=f[round(sec*10)];ax.scatter(*p,s=24,color=col,zorder=4)
        ax.annotate(f'{sec}秒',p,xytext=offsets[sec],textcoords='offset points',fontsize=8,color=col,
                    arrowprops={'arrowstyle':'-','lw':.5,'color':col} if cid=='C007' else None)
    ax.set_aspect('equal',adjustable='datalim');ax.margins(.22)
    ax.grid(alpha=.2);ax.set_xlabel('横向位置 / 米');ax.set_ylabel('纵向位置 / 米')
    ax.set_title(f'{title}  ·  {cid}',loc='left',fontsize=11,pad=10)
    w=s['speed_windows'];tt=np.asarray(w['center_time_s']);sp=np.asarray(w['chord_speed_mps'])
    past=tt<0;future=~past
    bx.plot(tt[past],sp[past],color='#a2a6ab',lw=1.6)
    bx.plot(tt[future],sp[future],color='#242a32',lw=2)
    bx.axvline(0,color='#9a9a9a',lw=.8,ls='--')
    bx.axhline(.2,color='#9a9a9a',lw=.8,ls=':')
    bx.axvspan(*c['event_interval_s'],color='#2477ae',alpha=.09)
    for sec,col in zip([1,3,5],colors):
        i=int(abs(tt-sec).argmin());bx.scatter(tt[i],sp[i],s=22,color=col,zorder=4)
    bx.set_xlim(-2,5);bx.set_ylim(0,max(1.7,float(sp.max())*1.15))
    bx.set_xlabel('相对观察时刻 / 秒');bx.set_ylabel('0.5秒位移速度 / 米每秒');bx.grid(alpha=.2)
    bx.set_title('速度随时间变化',loc='left',fontsize=10,pad=10)
axes[0,0].legend(frameon=False,fontsize=8,loc='best')
fig.suptitle('真实行人轨迹中的动作过程',fontsize=19,x=.075,ha='left',y=.99)
fig.text(.075,.966,'灰线为已观测历史，深线为实测后续；浅蓝区为原项目的参考事件时间区间。',fontsize=10,color='#50545b')
fig.text(.075,.012,'案例来自已发布的真实数据演示，用于观察行为。速度以连续0.5秒位移计算，停留仍可能带有标注抖动。',fontsize=9,color='#50545b')
fig.subplots_adjust(left=.075,right=.98,top=.94,bottom=.045,hspace=.68,wspace=.36)
for ext in ['svg','png']:fig.savefig(OUT/f'recorded_behavior_features.{ext}',dpi=150,facecolor='white')
plt.close(fig)
# A compact calibration-only distribution figure complements the selected examples.
data=json.loads((BATCH/'results/features_v1/event_distributions.json').read_text('utf-8'))['multi_frame_supported']
fig,ax=plt.subplots(figsize=(10,4.5));labels=['起步前','起步后','停步前','停步后','转向前','转向后','折返前','折返后']
for i,(kind,side) in enumerate((k,s) for k in ['start','stop','turn','reverse'] for s in ['past','future']):
    q=data[kind]['metrics'][side+'/robust_speed_mps']['q10_q25_q50_q75_q90']
    ax.plot([q[0],q[4]],[i,i],color='#95b1c4',lw=2)
    ax.plot([q[1],q[3]],[i,i],color='#2477ae',lw=6,solid_capstyle='butt')
    ax.scatter(q[2],i,color='#182f40',s=25,zorder=3)
ax.set_yticks(range(8),labels);ax.invert_yaxis();ax.set_xlim(0,1.5)
ax.set_xlabel('事件前后各1秒的稳健速度 / 米每秒');ax.grid(axis='x',alpha=.2)
ax.set_title('校准集11,241个多帧支持事件的运动范围',loc='left',fontsize=15,pad=18)
fig.text(.13,.015,'细线：10%—90%分位；粗线：25%—75%分位；圆点：中位数。起停事件由0.2/0.5米每秒阈值筛选。',fontsize=8)
fig.tight_layout(rect=(0,.04,1,1))
for ext in ['svg','png']:fig.savefig(OUT/f'calibration_event_speeds.{ext}',dpi=150,facecolor='white')
plt.close(fig)
(OUT/'receipt.json').write_text(json.dumps({'matplotlib_version':matplotlib.__version__,
    'code_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
    'gallery_features_sha256':hashlib.sha256(stats_path.read_bytes()).hexdigest(),
    'cases':[x[0] for x in selected],'fit_data':'calibration only, gallery excluded',
    'outputs':[{ 'name':p.name,'sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'bytes':p.stat().st_size}
               for p in OUT.iterdir() if p.suffix in ['.svg','.png']]},ensure_ascii=False,indent=2)+'\n','utf-8')
print('Exported two SVG/PNG figures')
