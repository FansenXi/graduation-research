"""Plot measured driving speed through each terminal task event."""
import json
import math
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.font_manager import FontProperties
BATCH=Path(__file__).resolve().parent
font=FontProperties(fname='C:/Windows/Fonts/msyh.ttc')
plt.rcParams.update({'font.family':font.get_name(),'svg.fonttype':'none','axes.unicode_minus':False,'font.size':10})
data=json.loads((BATCH/'results/visual_conditions.json').read_bytes())
fig,ax=plt.subplots(figsize=(9,3.4),layout='constrained')
for key,title,color in [('low_clean','Low画质','#a75a40'),('epic_clean','Epic画质','#27658b'),('epic_official_sensors','Epic画质＋官方传感器配置','#4f7961')]:
 item=data['conditions'][key]
 folder=BATCH/'runs'/item['run']/'raw/cases'/item['case']/item['case']
 rows=[json.loads(x) for x in (folder/'steps.jsonl').read_bytes().splitlines()]
 rows=rows[:item['terminal_frame']+1]
 ax.plot([i*.05 for i in range(len(rows))],[math.hypot(*r['world_frame']['actors']['ego']['velocity_sl_m']) for r in rows],label=title,color=color,lw=2)
 if item['outcome']=='complete':ax.plot(item['terminal_time_s'],math.hypot(*rows[-1]['world_frame']['actors']['ego']['velocity_sl_m']),marker='o',color=color)
ax.axvline(1.7,ls=':',lw=1,color='#7c8790')
ax.text(1.8,10.1,'模型接管',fontsize=9,color='#5e6870')
ax.set(xlabel='仿真时间（秒）',ylabel='实际车速（米/秒）',xlim=(0,18),ylim=(-.2,12.0))
ax.spines[['top','right']].set_visible(False)
ax.grid(axis='y',alpha=.15)
ax.legend(loc='upper right',frameon=False)
fig.savefig(BATCH/'results/画质对照.svg')
fig.savefig(BATCH/'results/画质对照.png',dpi=170)
print('visual condition plot saved')
