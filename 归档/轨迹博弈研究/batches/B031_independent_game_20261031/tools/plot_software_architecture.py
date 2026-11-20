"""Draw the implemented independent-NPC loop as an editable SVG."""
from pathlib import Path
import hashlib
import json
from xml.sax.saxutils import escape


BATCH = Path(__file__).resolve().parents[1]
OUT = BATCH / 'results/software_architecture_v1'
INK, MUTED, BLUE, GREEN = '#182b3c', '#536779', '#32628c', '#38746a'
parts = []
texts = []


def text(x, y, value, size=22, color=INK, weight=400):
    parts.append(f'<text x="{x}" y="{y}" font-size="{size}" fill="{color}" font-weight="{weight}">{escape(value)}</text>')
    texts.append({'x': x, 'baseline_y': y, 'value': value, 'size': size})


def box(x, y, w, h, title, lines, color=BLUE):
    parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="10" fill="white" stroke="{color}" stroke-width="2"/>')
    text(x+20, y+35, title, 25, color, 600)
    for i, line in enumerate(lines):
        text(x+20, y+70+i*30, line, 20)


def arrow(points, color=BLUE, dashed=False):
    d = 'M'+' L'.join(f'{x},{y}' for x, y in points)
    dash = ' stroke-dasharray="7 6"' if dashed else ''
    parts.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="2.3"{dash} marker-end="url(#{"green" if color == GREEN else "blue"})"/>')


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    parts.append('<svg xmlns="http://www.w3.org/2000/svg" width="1680" height="1080" viewBox="0 0 1680 1080" role="img" aria-labelledby="title desc">')
    parts.append('<title id="title">独立参与者的闭环软件架构</title><desc id="desc">同一物理状态分别进入自车预测规划和独立NPC策略，两方控制共同作用于下一帧。自车每0.2秒规划，物理与NPC每0.05秒更新。</desc>')
    parts.append('<defs>')
    for key, color in [('blue', BLUE), ('green', GREEN)]:
        parts.append(f'<marker id="{key}" markerWidth="10" markerHeight="9" refX="9" refY="4.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L9 4.5 L0 9" fill="{color}"/></marker>')
    parts.append('</defs><rect width="1680" height="1080" fill="white"/><g font-family="Microsoft YaHei, Noto Sans CJK SC, sans-serif">')
    text(50, 46, '独立参与者的闭环软件架构', 32, INK, 600)
    parts.append('<rect x="380" y="80" width="1220" height="420" rx="16" fill="#f1f6fa"/>')
    parts.append('<rect x="380" y="550" width="1220" height="255" rx="16" fill="#f0f7f4"/>')
    text(410, 120, '自车：预测与滚动规划', 26, BLUE, 600)
    text(1330, 120, '规划间隔 0.2 s', 21, MUTED)
    text(410, 590, '独立NPC：换道与跟驰', 26, GREEN, 600)
    text(1330, 590, '策略间隔 0.05 s', 21, MUTED)
    box(50, 400, 260, 170, 'CARLA物理世界', ['车身、速度、加速度', 'RGB、接触与对象状态', '物理步长 0.05 s'])
    box(700, 160, 230, 110, '开源SimLingo', ['传感器 → 速度提案'])
    box(420, 315, 230, 125, '公共状态与历史', ['道路坐标、尺寸、速度', '最近1 s运动历史'])
    box(700, 315, 230, 125, '自车候选', ['目标速度／分段序列', '未来6 s名义轨迹'])
    box(980, 300, 240, 155, '预测与共同代价', ['恒速／冻结MLP', '分段响应／观测分支', '风险、净距与推进'])
    box(1270, 315, 280, 125, '自车控制', ['所选目标 → PI速度控制', '道路方向 → 转向控制'])
    box(420, 625, 230, 125, '双方车身状态', ['八角点 → 道路投影', '位置、速度、实际尺寸'], GREEN)
    box(740, 625, 400, 125, 'IDM／MOBIL', ['换道收益、安全判断与跟驰', '独立目标、期望时距与礼让风格'], GREEN)
    box(1270, 625, 280, 125, 'NPC控制', ['策略速度 → 校准控制器', '换道路径 → 转向控制'], GREEN)
    box(1240, 885, 310, 105, '两方控制批量提交', ['确认回执 → 下一帧共同生效'])
    box(420, 870, 680, 120, '逐帧记录与核验', ['状态、候选、预测、实际控制、接触与目标', '固定版本与输入权限 → 完成、安全、等待和计算成本'])
    arrow([(310, 485), (355, 485), (355, 377), (420, 377)])
    arrow([(355, 485), (355, 687), (420, 687)], GREEN)
    text(68, 360, '共同物理帧 t', 22, MUTED)
    arrow([(180, 400), (180, 215), (700, 215)])
    text(285, 197, '帧匹配传感器', 21, MUTED)
    arrow([(815, 270), (815, 315)])
    arrow([(650, 377), (700, 377)])
    arrow([(930, 377), (980, 377)])
    arrow([(1220, 377), (1270, 377)])
    arrow([(650, 687), (740, 687)], GREEN)
    arrow([(1140, 687), (1270, 687)], GREEN)
    arrow([(1550, 377), (1630, 377), (1630, 935), (1550, 935)])
    arrow([(1550, 687), (1630, 687)], GREEN)
    arrow([(1395, 990), (1395, 1030), (180, 1030), (180, 570)])
    text(555, 1064, '物理推进到 t+1，重新观测与决策', 23, BLUE, 600)
    arrow([(1240, 935), (1100, 935)], dashed=True)
    text(420, 479, '公共历史与候选进入预测器，当前实际状态进入控制器', 20, MUTED)
    text(420, 784, 'NPC读取实际运动，持续调整自己的换道与跟驰动作', 20, MUTED)
    parts.append('</g></svg>')
    svg = OUT / 'independent_closed_loop.svg'
    svg.write_text('\n'.join(parts)+'\n', encoding='utf8')
    sources = ['independent_env.py', 'game_planning.py', 'method_loop.py', 'control_bridge.py',
               'public_history.py', 'npc_policies/idm.py', 'npc_policies/mobil.py',
               'configs/response6.draft.json', 'configs/blind30.draft.json']
    proof = {'scope': 'implemented_B031_interface_before_physical_release',
             'physical_dt_s': .05, 'planning_dt_s': .2, 'history_s': 1., 'horizon_s': 6.,
             'source_sha256': {name: hashlib.sha256((BATCH/name).read_bytes()).hexdigest() for name in sources},
             'generator_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
             'svg_sha256': hashlib.sha256(svg.read_bytes()).hexdigest(), 'text_elements': texts}
    (OUT/'figure_source.json').write_text(json.dumps(proof, ensure_ascii=False, indent=2)+'\n', encoding='utf8')
    print(json.dumps({'svg': str(svg), 'text_elements': len(texts), 'source_files': len(sources)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
