"""Plot actual CARLA trajectories and speed profiles from a fully audited run."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use('Agg')
from matplotlib import pyplot as plt,font_manager

ap=argparse.ArgumentParser();ap.add_argument('--run',type=Path,required=True);ap.add_argument('--audit',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);a=ap.parse_args()
audit=json.loads(a.audit.read_text());assert audit['passed'];a.out.mkdir(parents=True,exist_ok=True)
font=Path('C:/Windows/Fonts/msyh.ttc');font_manager.fontManager.addfont(str(font))
plt.rcParams.update({'font.family':font_manager.FontProperties(fname=str(font)).get_name(),'axes.unicode_minus':False,'svg.fonttype':'none',
 'font.size':10,'axes.spines.top':False,'axes.spines.right':False})
versions=['baseline','empirical','learned'];names=['原速度策略','经验统计先验','统计训练先验'];families=['pedestrian_cross','bicycle_cross'];fnames=['行人','自行车']
colors={'hold':'#2477ae','yield':'#c5791f'}
records={}
for c in audit['cases']:
 rows=[json.loads(x) for x in (a.run/c['episode_id']/'steps.jsonl').read_text().splitlines()]
 records[c['episode_id']]=rows
for mode in ['paths','speeds']:
 fig,axes=plt.subplots(2,3,figsize=(13.5,9.5))
 for fi,family in enumerate(families):
  for vi,version in enumerate(versions):
   ax=axes[fi,vi];cases=[c for c in audit['cases'] if c['family']==family and c['version']==version]
   success=sum(c['status']=='completed' for c in cases)
   if mode=='paths':
    ax.axhspan(-5.25,1.75,color='#f0f1f2',zorder=0);ax.axhline(0,color='#a6a6a6',ls='--',lw=.8);ax.axhline(-3.5,color='#d0d0d0',ls='--',lw=.8)
    ax.scatter([0],[4.6],s=28,color='#242a32',zorder=4);ax.scatter([0],[-5.6],s=55,marker='*',color='#417852',zorder=4)
   for c in cases:
    rows=records[c['episode_id']];col=colors[c['method']];style='-' if c['method']=='hold' else '--';label='保持' if c['method']=='hold' else '减速后恢复'
    kw={'color':col,'ls':style,'lw':1.6,'alpha':.75,'label':label if c['seed']==1841 else None}
    if mode=='paths':
     x=np.array([r['NPC_projection']['s_m']-17.5 for r in rows]);y=np.array([r['NPC_projection']['lateral_m'] for r in rows]);ax.plot(x,y,**kw)
     if c['status']!='completed':ax.scatter(x[-1],y[-1],s=40,marker='x',color='#b53b45',zorder=5)
    else:ax.plot([r['time_s']-2 for r in rows],[r['NPC_projection']['speed_mps'] for r in rows],**kw)
   ax.set_title(f'{fnames[fi]} · {names[vi]}\n双方完成 {success}/{len(cases)}',loc='left',fontsize=12,pad=11)
   if mode=='paths':
    ax.set_xlim(-4,4);ax.set_ylim(-6.6,5.6);ax.set_aspect('equal');ax.set_xlabel('沿道路偏移 / 米');ax.set_ylabel('道路横向位置 / 米')
   else:ax.set_xlim(0,30);ax.set_ylim(0,3 if fi==0 else 5);ax.set_xlabel('开始决策后 / 秒');ax.set_ylabel('实际速度 / 米每秒')
   ax.grid(alpha=.2)
   if fi==0 and vi==0:ax.legend(frameon=False,fontsize=8)
 title='新生成初态下的实际NPC轨迹' if mode=='paths' else '闭环执行中的实际NPC速度'
 fig.suptitle(title,fontsize=19,x=.07,ha='left',y=.985)
 fig.subplots_adjust(left=.07,right=.98,top=.9,bottom=.09,hspace=.42,wspace=.32)
 caption='每种参与者：3个配对种子 × 2种自车行动。红叉表示接触、包围盒重叠或任务未完成的终点。' if mode=='paths' else '曲线来自CARLA测量速度。自车先减速5秒，再恢复通行；三版本采用相同初态、目标和自车控制。'
 fig.text(.07,.025,caption,fontsize=9,color='#50545b')
 for ext in ['svg','png']:fig.savefig(a.out/f'NPC_{mode}.{ext}',dpi=150,facecolor='white')
 plt.close(fig)
svg='''<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="420" viewBox="0 0 1200 420">
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#637585"/></marker></defs>
<rect width="1200" height="420" fill="white"/>
<g font-family="Microsoft YaHei, sans-serif" fill="#243746">
<text x="35" y="42" font-size="25">真实特征进入NPC的路径</text>
<g stroke="#637585" stroke-width="2" fill="none" marker-end="url(#arrow)">
<path d="M245 112H345"/><path d="M575 112H685"/><path d="M815 150V230"/>
<path d="M255 270H345"/><path d="M575 270H685"/><path d="M935 270H1010"/>
<path d="M1100 310V355H150V310"/>
</g>
<g fill="#f0f5f8" stroke="#b8cbd7" stroke-width="1.3">
<rect x="35" y="75" width="210" height="75" rx="8"/><rect x="345" y="75" width="230" height="75" rx="8"/><rect x="685" y="75" width="250" height="75" rx="8"/>
<rect x="35" y="230" width="220" height="80" rx="8"/><rect x="345" y="230" width="230" height="80" rx="8"/><rect x="685" y="230" width="250" height="80" rx="8"/><rect x="1010" y="230" width="170" height="80" rx="8"/>
</g>
<g font-size="18" text-anchor="middle">
<text x="140" y="119">原项目轨迹</text><text x="460" y="105">源端统计</text><text x="460" y="131" font-size="15">速度、转向、持续时间</text>
<text x="810" y="105">条件运动分布</text><text x="810" y="131" font-size="15">经验表 / 小型先验网络</text>
<text x="145" y="261">目标与当前观测</text><text x="145" y="287" font-size="15">自身运动、车辆运动</text>
<text x="460" y="277">已训练的响应策略</text><text x="810" y="261">概率融合与持续执行</text><text x="810" y="287" font-size="15">目标速度、方向与临时目标</text>
<text x="1095" y="261">CARLA执行</text><text x="1095" y="287" font-size="15">生成新状态</text>
</g><text x="35" y="400" font-size="15" fill="#50545b">原始轨迹留在来源项目。仿真初态、目标和后续轨迹在本项目中生成。</text></g></svg>'''
(a.out/'NPC_architecture.svg').write_text(svg,'utf-8')
receipt={'audit_sha256':hashlib.sha256(a.audit.read_bytes()).hexdigest(),'code_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
 'run':a.run.name,'figures':[{'name':p.name,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(a.out.iterdir()) if p.suffix in ['.png','.svg']]}
(a.out/'receipt.json').write_text(json.dumps(receipt,indent=2))
print('Exported actual trajectory, speed and architecture SVG figures')
