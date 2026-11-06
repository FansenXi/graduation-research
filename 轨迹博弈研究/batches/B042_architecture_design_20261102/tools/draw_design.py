"""Render vector architecture and timing diagrams for the design review."""
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch
from matplotlib.font_manager import FontProperties

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / 'plans/figures'
OUT.mkdir(parents=True, exist_ok=True)
FONT = FontProperties(fname='C:/Windows/Fonts/msyh.ttc')
matplotlib.rcParams['svg.fonttype'] = 'none'
COL = dict(ink='#17324d', sub='#526575', line='#aebdca', blue='#eaf3fc',
           teal='#e9f5f0', amber='#fff3db', bg='#f5f8fb', white='#ffffff')

def canvas(w, h):
    fig = plt.figure(figsize=(w/100, h/100), dpi=100, facecolor='white')
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, w); ax.set_ylim(h, 0); ax.axis('off')
    return fig, ax

def text(ax, x, y, s, size=15, color=None, ha='left', weight='normal', **kw):
    return ax.text(x, y, s, fontproperties=FONT, fontsize=size, color=color or COL['ink'],
                   va='center', ha=ha, weight=weight, linespacing=1.6, **kw)

def rect(ax, x, y, w, h, fill='white', edge=None, radius=10):
    ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle=f'round,pad=0,rounding_size={radius}',
                              facecolor=fill, edgecolor=edge or COL['line'], linewidth=1.2))

def node(ax, x, y, w, h, title, body, fill=None):
    rect(ax, x, y, w, h, fill or COL['white'])
    text(ax, x+w/2, y+29, title, 17, ha='center', weight='bold')
    text(ax, x+w/2, y+67, body, 12.5, COL['sub'], ha='center')

def arrow(ax, points, color=None, dashed=False):
    color = color or COL['ink']
    if len(points) > 2:
        for p, q in zip(points[:-2], points[1:-1]):
            ax.plot([p[0],q[0]], [p[1],q[1]], color=color, lw=1.5,
                    linestyle='--' if dashed else '-', solid_capstyle='round')
    p, q = points[-2:]
    ax.add_patch(FancyArrowPatch(p, q, arrowstyle='-|>', mutation_scale=13,
                                linewidth=1.5, color=color,
                                linestyle='--' if dashed else '-'))

def save(fig, name):
    for ext in ('svg', 'png'):
        fig.savefig(OUT/f'{name}.{ext}', dpi=120 if ext=='png' else 100,
                    metadata={'Creator':'trajectory-game architecture design v1'})
    plt.close(fig)

def architecture():
    fig, ax = canvas(1600, 1010)
    text(ax, 50, 43, '目标软件架构', 28, weight='bold')
    text(ax, 50, 82, '共享运行核心固定语义，策略与运动生成通过配置替换', 16, COL['sub'])

    rect(ax, 40, 114, 1520, 180, COL['bg'], edge=COL['bg'])
    text(ax, 60, 137, '源端统计与组件装配', 14, weight='bold')
    node(ax, 60, 163, 270, 105, '真实行为资料', '来源分组 · 质量筛选 · 类别')
    node(ax, 420, 163, 270, 105, '共享特征编码', '因果窗口 · 坐标 · 有效掩码', COL['blue'])
    node(ax, 820, 163, 330, 105, '聚合先验与模型清单', '条件分布 · 权重 · 规范版本', COL['teal'])
    node(ax, 1210, 163, 330, 105, '运行配置', '任务 · 参与者 · 组件 · 周期')
    arrow(ax, [(330,215),(418,215)])
    arrow(ax, [(690,215),(818,215)])
    arrow(ax, [(1375,268),(1375,318)])
    text(ax, 1210, 304, '兼容检查与装配', 12, COL['sub'])

    rect(ax, 40, 320, 1520, 500, COL['bg'], edge=COL['bg'])
    text(ax, 60, 345, 'Runner：统一帧调度与参与者遍历', 16, weight='bold')
    rect(ax, 310, 370, 430, 50, COL['amber'], edge='#e6d5ac')
    text(ax, 525, 395, '任务目标 · 临时目标 · 私有偏好', 15, ha='center')
    arrow(ax, [(410,420),(410,447)])
    arrow(ax, [(930,268),(930,448)], color='#49806c')
    text(ax, 945, 320, '行动与阶段条件先验', 12, '#49806c')
    arrow(ax, [(470,268),(470,305),(25,305),(25,505),(48,505)], color='#537b9d')
    text(ax, 63, 410, '同规范编码', 12, '#537b9d')
    labels = [
      ('观测与特征', '允许信息 · 历史\nFeatureFrame', COL['blue']),
      ('行为策略', '唯一行动 · 目标引用', COL['blue']),
      ('意图调度', '待生效队列 · 反应延迟', COL['amber']),
      ('运动生成', '阶段 · 连续计划\nMotionPlan', COL['teal']),
      ('执行路由', '计划跟踪 / 原模型控制', COL['blue']),
      ('CARLA适配', '批量下发 · 回读\n生命周期', COL['white'])
    ]
    for i,(title,body,fill) in enumerate(labels):
        x=50+260*i
        node(ax,x,450,200,110,title,body,fill)
        if i<5: arrow(ax,[(x+200,505),(x+258,505)])
    arrow(ax, [(1450,560),(1450,615),(155,615),(155,562)], color='#6d8294')
    text(ax, 600, 615, '世界反馈进入下一帧历史与观测', 14, '#526575',
         bbox=dict(facecolor=COL['bg'], edgecolor='none', pad=6))

    node(ax, 700, 687, 330, 105, '自车方案提供器', '固定策略 · 开源原模型 · 辅助规划', COL['blue'])
    arrow(ax, [(1030,740),(1190,740),(1190,562)])
    text(ax, 1215, 690, '轨迹模式\n直接控制模式', 13, COL['sub'])
    text(ax, 60, 718, '模块间传递普通数据对象', 16, weight='bold')
    text(ax, 60, 756, 'CARLA对象由仿真适配器持有', 14, COL['sub'])

    rect(ax, 40, 855, 1520, 115, COL['ink'], edge=COL['ink'])
    text(ax, 65, 885, 'Recorder 与 Evaluator', 18, color='white', weight='bold')
    text(ax, 65, 927, '观测 → 提出意图 → 生效意图 → 运动阶段 → 计划 → 下发控制 → 实际反馈',
         16, color='white')
    text(ax, 1160, 890, '任务结果 · 响应 · 分布', 15, color='white')
    text(ax, 1160, 929, '版本冻结 · 复算 · 复现', 15, color='white')
    save(fig, '目标软件架构_v1')

def timing():
    fig, ax = canvas(1500, 930)
    text(ax, 50, 43, '行动、延迟与控制生效', 28, weight='bold')
    text(ax, 50, 83, '合成时序示例：50毫秒一帧，反应延迟5帧；初始状态为静止等待', 16, COL['sub'])
    xs=[375,610,845,1080,1315]
    cols=[('40','2.00秒'),('41—44','2.05—2.20秒'),('45','2.25秒'),('46','2.30秒'),('50','2.50秒')]
    for x,(frame,sec) in zip(xs,cols):
        text(ax,x,140,'第'+frame+'帧',18,ha='center',weight='bold')
        text(ax,x,174,sec,13,COL['sub'],ha='center')
        ax.plot([x,x],[203,610],color='#dce4eb',lw=1)
    rows=[('行为提出',225),('待生效队列',305),('生效意图',385),('运动计划',465),('实际控制',545)]
    for label,y in rows:
        text(ax,50,y,label,17,weight='bold')
        ax.plot([240,1435],[y+37,y+37],color='#edf1f5',lw=1)
    def cell(i,y,label,fill):
        rect(ax,xs[i]-100,y-25,200,50,fill,edge=fill,radius=6)
        text(ax,xs[i],y,label,15,ha='center')
    cell(0,225,'提出通过',COL['blue'])
    cell(0,305,'等待至第45帧',COL['amber'])
    cell(1,305,'继续排队',COL['amber'])
    cell(2,305,'到期激活',COL['teal'])
    cell(0,385,'等待',COL['amber']); cell(1,385,'等待',COL['amber'])
    for i in (2,3,4): cell(i,385,'通过',COL['teal'])
    cell(0,465,'静止计划',COL['amber']); cell(1,465,'续用静止计划',COL['amber'])
    cell(2,465,'立即生成启动计划',COL['teal'])
    cell(3,465,'跟踪启动计划',COL['teal']); cell(4,465,'常规更新',COL['blue'])
    cell(1,545,'零速控制',COL['amber'])
    cell(2,545,'旧控制 / 下发新控制',COL['amber'])
    cell(3,545,'新控制生效',COL['teal'])
    cell(4,545,'继续跟踪',COL['teal'])
    arrow(ax,[(375,251),(375,278)])
    arrow(ax,[(475,305),(508,305)])
    arrow(ax,[(710,305),(743,305)])
    arrow(ax,[(845,331),(845,358)])
    arrow(ax,[(845,411),(845,438)])
    text(ax,50,640,'意图激活触发重规划；第45帧下发的命令从第46帧生效。',17,weight='bold')
    rect(ax,40,689,1420,195,COL['bg'],edge=COL['bg'])
    text(ax,60,718,'运动阶段按自身反馈推进',17,weight='bold')
    for i,label in enumerate(['减速','改变方向','退让','驻留']):
        x=300+i*285
        rect(ax,x,755,220,60,COL['teal'],edge='#c5dcd2')
        text(ax,x+110,785,label,18,ha='center')
        if i<3: arrow(ax,[(x+220,785),(x+282,785)])
    text(ax,60,785,'行人退让',17,weight='bold')
    text(ax,60,853,'相同意图持续选择时沿用ID和运动状态；阶段完成后更新，恢复通行由行为层选择。',15,COL['sub'])
    save(fig, '行动与时间契约_v1')

if __name__ == '__main__':
    architecture()
    timing()
    print('Rendered 2 SVG diagrams and 2 PNG previews')
