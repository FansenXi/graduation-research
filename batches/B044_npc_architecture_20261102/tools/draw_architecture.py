"""Draw the architecture from its registered module identifiers."""
from pathlib import Path
import json
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.font_manager import FontProperties
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch

ROOT=Path(__file__).resolve().parents[3]
OUT=ROOT/'plans/figures';OUT.mkdir(exist_ok=True)
MANIFEST=json.loads((ROOT/'plans/architecture/modules.json').read_text('utf-8'))
IDS={m['id'] for m in MANIFEST['modules']}
FONT=FontProperties(fname='C:/Windows/Fonts/msyh.ttc')
matplotlib.rcParams['svg.fonttype']='none'
C={'ink':'#17324d','sub':'#526575','blue':'#eaf3fc','teal':'#e9f5f0','amber':'#fff3db','bg':'#f5f8fb','line':'#b5c4cf'}

def canvas(w,h):
 f=plt.figure(figsize=(w/100,h/100),dpi=100,facecolor='white');a=f.add_axes([0,0,1,1]);a.set_xlim(0,w);a.set_ylim(h,0);a.axis('off');return f,a
def text(a,x,y,s,size=15,ha='left',color=None):
 a.text(x,y,s,fontproperties=FONT,fontsize=size,va='center',ha=ha,color=color or C['ink'],linespacing=1.5)
def rect(a,x,y,w,h,fill='white'):
 a.add_patch(FancyBboxPatch((x,y),w,h,boxstyle='round,pad=0,rounding_size=9',facecolor=fill,edgecolor=C['line'],lw=1.1))
def node(a,x,y,w,h,title,module,fill=None):
 assert module in IDS
 rect(a,x,y,w,h,fill or C['blue']);text(a,x+w/2,y+30,title,17,'center');text(a,x+w/2,y+67,module+'.py',12,'center',C['sub'])
def arrow(a,pts,color=None):
 color=color or C['ink']
 for p,q in zip(pts[:-2],pts[1:-1]):a.plot([p[0],q[0]],[p[1],q[1]],color=color,lw=1.5)
 a.add_patch(FancyArrowPatch(pts[-2],pts[-1],arrowstyle='-|>',mutation_scale=14,lw=1.5,color=color))
def save(f,name):
 for ext in ['svg','png']:f.savefig(OUT/f'{name}.{ext}',dpi=110,metadata={'Creator':'trajectory_game.core.v2'})
 plt.close(f)

def overview():
 f,a=canvas(1800,1160)
 text(a,50,48,'共享运行核心 v2',29)
 text(a,50,98,'cli → configuration → runtime；模块标识对应实际Python文件',16,color=C['sub'])
 for x,title,mod in [(50,'配置装配','configuration'),(480,'任务与场景','scenario'),(910,'数据与协议','contracts'),(1340,'独立随机键','randomness')]:node(a,x,145,360,100,title,mod)
 rect(a,40,290,1720,760,C['bg']);text(a,65,320,'runtime.EpisodeRunner：统一时钟与参与者组件表',17)
 node(a,630,355,220,100,'候选响应预测','response',C['teal'])
 arrow(a,[(740,455),(740,487)]);text(a,865,405,'候选 → 分支轨迹与概率',13,color=C['sub'])
 chain=[('有限观测','observation'),('信念更新','belief'),('行动评估','behavior'),('延迟生效','scheduler'),('持续运动','motion'),('计划跟踪','execution')]
 for i,(label,mod) in enumerate(chain):
  x=70+i*280;node(a,x,490,220,110,label,mod,C['amber'] if mod=='scheduler' else None)
  if i<5:arrow(a,[(x+220,545),(x+278,545)])
 node(a,1040,650,250,100,'自车分段策略','ego')
 arrow(a,[(1290,700),(1580,700),(1580,603)])
 rect(a,1360,770,350,125,C['teal']);text(a,1535,798,'共同SimulatorPort',17,'center')
 text(a,1535,838,'point_simulator.py / carla_adapter.py',12,'center',C['sub']);text(a,1535,872,'批量控制 · 世界反馈 · 对象清理',13,'center',C['sub'])
 arrow(a,[(1660,600),(1660,767)])
 arrow(a,[(1360,825),(50,825),(50,545),(68,545)],'#6a8295')
 text(a,410,800,'实际世界反馈',14,color=C['sub'])
 node(a,80,915,700,100,'记录完整决策与执行链','recording')
 node(a,850,915,850,100,'双方任务 · 接触与重叠 · 故障与复现','evaluation')
 text(a,60,1105,'保留基础设施：launcher · gpu_evidence · actor_lifecycle · resource_cleanup · carla_support',16)
 save(f,'软件架构_v2')

def npc():
 f,a=canvas(1700,930)
 text(a,50,47,'NPC的信念与行动决策',29)
 text(a,50,96,'私有目标与偏好、有限历史、候选条件响应共同形成唯一意图',16,color=C['sub'])
 node(a,60,220,290,110,'自己的观测与历史','observation')
 node(a,430,220,290,110,'他方行为信念','belief')
 node(a,820,220,350,110,'候选与收益评估','behavior')
 node(a,1250,220,350,110,'唯一意图及反应延迟','scheduler',C['amber'])
 for p,q in [((350,275),(428,275)),((720,275),(818,275)),((1170,275),(1248,275))]:arrow(a,[p,q])
 rect(a,820,140,350,50,C['amber']);text(a,995,165,'自己的目标 · 等待与风险偏好',14,'center')
 arrow(a,[(995,190),(995,218)])
 node(a,430,460,350,110,'自己的候选运动展开','motion',C['teal'])
 node(a,850,460,500,110,'他方响应：CRUISE / YIELD / RESUME','response',C['teal'])
 arrow(a,[(995,330),(995,458)])
 arrow(a,[(850,500),(782,500)])
 arrow(a,[(780,545),(848,545)])
 arrow(a,[(1350,515),(1395,515),(1395,365),(1110,365),(1110,333)])
 text(a,1405,440,'概率与轨迹',13,color=C['sub'])
 rect(a,60,660,1540,170,C['bg'])
 text(a,85,697,'behavior.BeliefPolicy：进度 + 等待 + 风险 + 运动努力 + 切换代价',18)
 text(a,85,745,'意图语义键：action、goal_ref、desired_speed_mps',17)
 text(a,85,790,'新版本承接实际运动状态；预测展开与正式NPC分别持有状态',15,color=C['sub'])
 save(f,'NPC决策架构_v2')

def timing():
 f,a=canvas(1500,930)
 text(a,50,46,'时间契约与退让阶段',29)
 text(a,50,93,'合成时序：50毫秒一帧，正式行动反应延迟5帧',16,color=C['sub'])
 xs=[390,650,910,1210]
 for x,label in zip(xs,['第40帧：提出','第41—44帧：排队','第45帧：激活','第46帧：反馈']):text(a,x,165,label,17,'center')
 rows=[('behavior',250,['PROCEED v1','','','']),('scheduler',340,['eligible=45','旧WAIT保持','新意图生效','']),('motion',430,['静止计划','续用','事件触发新计划','跟踪反馈']),('execution',520,['零速控制','零速控制','下发新命令','回读新命令效果'])]
 for mod,y,cells in rows:
  text(a,50,y,mod+'.py',16)
  for x,label in zip(xs,cells):
   if label:rect(a,x-115,y-27,230,54,C['teal'] if x>=910 else C['amber']);text(a,x,y,label,14,'center')
 arrow(a,[(390,278),(390,310)])
 arrow(a,[(910,368),(910,400)])
 text(a,50,625,'motion.MotionGenerator：以自己的实际反馈推进阶段',18)
 for i,label in enumerate(['DECELERATE','TURN','RETREAT','DWELL']):
  x=65+i*355;rect(a,x,690,285,70,C['teal']);text(a,x+142.5,725,label,18,'center')
  if i<3:arrow(a,[(x+285,725),(x+353,725)])
 text(a,65,813,'TURN：小速度调向，依据实际行进方向及容差结束；身体朝向与参考方向分别记录。',15,color=C['sub'])
 text(a,65,860,'临时目标到达后由behavior重新选择恢复通行，最终任务独立评价。',15,color=C['sub'])
 save(f,'时序与运动阶段_v2')

if __name__=='__main__':
 overview();npc();timing()
 print('Rendered 3 architecture SVGs and 3 PNG previews')
