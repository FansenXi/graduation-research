# -*- coding: utf-8 -*-
"""Report figures, clean academic style, sized for 14.4 cm print width.

Canvas width 1900 px maps to ~144 mm on the page: 1 px ~ 0.076 mm.
Fonts: 30-36 px (~6.4-7.7 pt) for primary labels, 24-28 px for secondary.
"""
import math
import os
from PIL import Image, ImageDraw, ImageFont

OUT = r"D:\Grad\mailuo\report\figures"
os.makedirs(OUT, exist_ok=True)

FONT = r"C:\Windows\Fonts\msyh.ttc"
FONTB = r"C:\Windows\Fonts\msyhbd.ttc"
INK = (38, 38, 38)
GRAY = (105, 105, 105)
LINE = (120, 120, 120)
ACCENT = (47, 84, 120)
ACCENT2 = (154, 106, 60)
PALE = (233, 238, 243)
PALE2 = (246, 240, 231)
GRID = (215, 218, 222)

def f(size, bold=False):
    return ImageFont.truetype(FONTB if bold else FONT, size)

def canvas(w, h):
    img = Image.new("RGB", (w, h), "white")
    return img, ImageDraw.Draw(img)

def text(d, xy, s, size=30, bold=False, fill=INK, anchor="la"):
    d.text(xy, s, font=f(size, bold), fill=fill, anchor=anchor)

def box(d, xy, s, size=27, bold=False, fill="white", outline=LINE, width=2, radius=7, accent=False):
    x, y, w, h = xy
    d.rounded_rectangle([x, y, x + w, y + h], radius=radius, fill=fill,
                        outline=(ACCENT if accent else outline), width=width)
    lines = s.split("\n")
    step = int(size * 1.38)
    cy = y + (h - step * len(lines)) / 2 + int(size * 0.7)
    for ln in lines:
        text(d, (x + w / 2, cy), ln, size, bold, INK, "mm")
        cy += step

def arrow(d, pts, color=INK, width=2, head=10, dash=False):
    if dash:
        for i in range(len(pts) - 1):
            (x1, y1), (x2, y2) = pts[i], pts[i + 1]
            L = math.hypot(x2 - x1, y2 - y1)
            n = max(1, int(L // 14))
            for k in range(n):
                t0, t1 = k / n, (k + 0.55) / n
                d.line([x1 + (x2 - x1) * t0, y1 + (y2 - y1) * t0,
                        x1 + (x2 - x1) * t1, y1 + (y2 - y1) * t1], fill=color, width=width)
    else:
        d.line(pts, fill=color, width=width, joint="curve")
    (x1, y1), (x2, y2) = pts[-2], pts[-1]
    ang = math.atan2(y2 - y1, x2 - x1)
    for s in (0.42, -0.42):
        d.line([x2, y2, x2 - head * math.cos(ang + s), y2 - head * math.sin(ang + s)],
               fill=color, width=width)

def caption(d, xy, s, size=26):
    text(d, xy, s, size, False, GRAY, "ma")

def hline(d, x1, x2, y, color=GRID, width=2, dash=False):
    if dash:
        for x in range(int(x1), int(x2), 22):
            d.line([x, y, min(x + 12, x2), y], fill=color, width=width)
    else:
        d.line([x1, y, x2, y], fill=color, width=width)

# ---------------------------------------------------------------- fig1
def fig1():
    W, H = 1900, 790
    img, d = canvas(W, H)
    panels = [(16, 16, 616, 700), (642, 16, 616, 700), (1268, 16, 616, 700)]
    titles = ["（a）分层内容关系", "（b）角色—路径网络", "（c）技术体系对比"]
    for (x, y, w, h), t in zip(panels, titles):
        d.rounded_rectangle([x, y, x + w, y + h], radius=10, outline=GRID, width=2)
        text(d, (x + 18, y + 12), t, 34, True)
    # (a)
    x, y = panels[0][0] + 24, panels[0][1] + 76
    text(d, (x, y), "知识传播", 25, False, GRAY)
    hline(d, x + 110, x + 390, y + 14, GRID, 2, dash=True)
    box(d, (x + 10, y + 36, 180, 92), "使用技术\n操作·维护", 25)
    box(d, (x + 220, y + 36, 180, 92), "制造技术\n火炮·弹药", 25)
    text(d, (x, y + 178), "载体扩散", 25, False, GRAY)
    hline(d, x + 110, x + 390, y + 192, GRID, 2, dash=True)
    box(d, (x + 10, y + 214, 180, 92), "书本\n汉译著作", 25)
    box(d, (x + 220, y + 214, 180, 92), "器物\n火炮·机器", 25)
    text(d, (x, y + 356), "体系移植", 25, False, GRAY)
    hline(d, x + 110, x + 390, y + 370, GRID, 2, dash=True)
    box(d, (x + 10, y + 392, 390, 92), "技术体系\n管理·生产·人才", 25)
    box(d, (x + 440, y + 36, 130, 448), "人\n力\n资\n源\n\n工程师\n军官\n留学生\n洋商买办", 23, fill=PALE)
    for xa in (x + 100, x + 310):
        arrow(d, [(xa, y + 128), (xa, y + 300)][:1] + [(xa, y + 300)], width=2, head=8) if False else None
    arrow(d, [(x + 100, y + 128), (x + 100, y + 208)], width=2, head=8)
    arrow(d, [(x + 310, y + 128), (x + 310, y + 208)], width=2, head=8)
    arrow(d, [(x + 100, y + 306), (x + 100, y + 386)], width=2, head=8)
    arrow(d, [(x + 310, y + 306), (x + 310, y + 386)], width=2, head=8)
    arrow(d, [(x + 400, y + 250), (x + 436, y + 250)], width=2, head=8)
    caption(d, (panels[0][0] + 308, panels[0][1] + 660), "三层并列，箭头表示层内与层间关系", 25)
    # (b)
    x, y = panels[1][0] + 24, panels[1][1] + 150
    box(d, (x, y + 160, 170, 170), "克虏伯\n家族与工厂", 26, fill=PALE)
    roles = [("驻外人员", 300, 10), ("在华洋商", 300, 120), ("退役军人", 300, 230),
             ("技术工程师", 300, 340)]
    for name, gx, gy in roles:
        box(d, (x + gx, y + gy, 190, 78), name, 26)
        arrow(d, [(x + 174, y + 245), (x + gx - 6, y + gy + 39)], width=2, head=8)
    text(d, (x + 30, y + 420), "图例：利益 D/K/Q/L/A；角色 ○■◆▲", 24, False, GRAY)
    text(d, (x + 30, y + 458), "路径：实线 政治商业；虚线 军事技术", 24, False, GRAY)
    caption(d, (panels[1][0] + 308, panels[1][1] + 660), "节点带角色属性，连线带关系类型与利益归属", 25)
    # (c)
    x, y = panels[2][0] + 20, panels[2][1] + 96
    text(d, (x + 140, y), "克虏伯体系", 25, True, INK, "ma")
    text(d, (x + 390, y), "晚清兵工厂", 25, True, INK, "ma")
    rows = [("火炮", "仿制"), ("弹药", "引进消化"), ("技术体系", "本土化")]
    for i, (a, b) in enumerate(rows):
        yy = y + 44 + i * 130
        box(d, (x + 10, yy, 240, 84), a, 25)
        box(d, (x + 300, yy, 240, 84), b, 25, fill=PALE2 if i == 1 else "white")
        arrow(d, [(x + 254, yy + 42), (x + 296, yy + 42)], width=2, head=8, dash=True)
        text(d, (x + 275, yy - 12), "测绘·仿制", 21, False, GRAY, "ma")
    text(d, (x + 10, y + 496), "外来影响：中国传统社会、英国技术、法/日技术", 22, False, GRAY)
    caption(d, (panels[2][0] + 308, panels[2][1] + 660), "左右对照，虚线箭头表示技术来源与本土化", 25)
    text(d, (W / 2, H - 34), "三张图均为研究者依据史料手工整理，图式与编码在一次论证中确定", 24, False, GRAY, "ma")
    img.save(os.path.join(OUT, "fig1.png"), quality=95)

# ---------------------------------------------------------------- fig2
def fig2():
    W, H = 1900, 1080
    img, d = canvas(W, H)
    layers = [
        ("使用层", ["研究者工作台", "学习者视图"], 40, 140, 2),
        ("应用服务", ["视图模板与编码", "语义投影与布局", "关联候选审核", "数据包与版本"], 210, 150, 4),
        ("通用内核", ["schema", "data", "command", "projection", "layout", "camera", "view", "package"], 390, 220, 4),
        ("关联服务", ["文献检索", "候选抽取与对齐", "证据定位", "agent 编排"], 640, 150, 4),
        ("数据与领域包", ["公共骨架", "望远镜专题", "图式复现", "来源与索引"], 820, 140, 4),
    ]
    for name, items, y, h, per in layers:
        d.rounded_rectangle([24, y, W - 24, y + h], radius=10, outline=GRID, width=2, fill=(250, 250, 250))
        text(d, (48, y + h / 2), name, 30, True, ACCENT, "lm")
        rows = (len(items) + per - 1) // per
        bh = 62 if rows == 1 else h - 44
        gap = 14
        x0, avail = 270, W - 24 - 270 - 20
        bw = (avail - gap * (per - 1)) / per
        for i, it in enumerate(items):
            bx = x0 + (i % per) * (bw + gap)
            by = y + (h - bh) / 2 if rows == 1 else y + 16 + (i // per) * (bh // 2 + gap)
            box(d, (bx, by, bw, bh if rows == 1 else (h - 52) / 2), it, 26)
    for y1, y2 in [(180, 210), (360, 390), (610, 640), (790, 820)]:
        arrow(d, [(W / 2, y1), (W / 2, y2)], width=2, head=9)
    caption(d, (W / 2, H - 34), "内核与应用分离，领域知识与视图规则由领域包提供", 26)
    img.save(os.path.join(OUT, "fig2.png"), quality=95)

# ---------------------------------------------------------------- fig3
def fig3():
    W, H = 1900, 1010
    img, d = canvas(W, H)
    items = [("记录", "稳定 ID · 类型 · 字段"), ("关系", "类型 · 多角色端点"),
             ("来源", "馆藏 · 定位 · 证据级别"), ("视图", "模板 · 编码 · 粒度")]
    for i, (t, s) in enumerate(items):
        y = 60 + i * 220
        box(d, (60, y, 360, 150), t + "\n" + s, 27, fill=PALE if i < 3 else "white")
    d.line([(450, 135), (450, 860)], fill=GRAY, width=2)
    for y in (135, 355, 575, 795):
        d.line([(450, y), (435, y)], fill=GRAY, width=2)
    arrow(d, [(450, 500), (560, 500)], width=3, head=11)
    text(d, (505, 468), "生成", 26, False, GRAY, "ma")
    views = [
        ("网络视图", "对象与关系汇合点\n追踪人物、机构与事件", 50),
        ("分层视图", "按层级、专题或阶段分组\n呈现技术转移与制度背景", 370),
        ("对比视图", "比较体系、时期与技术门类\n表达来源与本土化程度", 690),
    ]
    for name, body, yy in views:
        box(d, (560, yy, 1260, 260), "", 27)
        text(d, (590, yy + 18), name, 31, True, ACCENT)
        for j, ln in enumerate(body.split("\n")):
            text(d, (590, yy + 82 + j * 44), ln, 26)
    caption(d, (W / 2, H - 30), "记录、关系、来源与视图分离，多视图共享同一身份与证据", 26)
    img.save(os.path.join(OUT, "fig3.png"), quality=95)

# ---------------------------------------------------------------- fig4
def fig4():
    W, H = 1900, 1050
    img, d = canvas(W, H)
    box(d, (40, 60, 360, 130), "完整知识 G\n对象 · 关系 · 来源 · 配置", 26, fill=PALE)
    arrow(d, [(220, 195), (220, 265)], width=2, head=9)
    box(d, (40, 270, 360, 130), "语义投影 P(G; f, z, c)\n按焦点、尺度与配置\n选取可见子图", 26, accent=True)
    d.rounded_rectangle([480, 40, 1130, 700], radius=10, outline=GRID, width=2)
    text(d, (510, 55), "当前视图", 30, True, ACCENT)
    nodes = [(570, 190), (780, 150), (980, 210), (650, 380), (860, 420), (1040, 360)]
    for i, (nx, ny) in enumerate(nodes):
        r = 22
        d.ellipse([nx - r, ny - r, nx + r, ny + r], fill="white", outline=ACCENT if i < 3 else GRAY, width=2)
    for a in range(3):
        for b in range(3, 6):
            d.line([nodes[a], nodes[b]], fill=(180, 184, 188), width=2)
    d.ellipse([570 - 34, 190 - 34, 570 + 34, 190 + 34], outline=ACCENT2, width=3)
    box(d, (660, 540, 300, 90), "专题聚合（视图代理）", 26, fill=PALE2, outline=ACCENT2)
    d.line([(810, 540), (810, 470)], fill=ACCENT2, width=2)
    box(d, (1170, 60, 690, 250), "", 26)
    text(d, (1200, 75), "证据面板", 30, True, ACCENT)
    for j, ln in enumerate(["关系：讨论（磨镜机械）", "来源：皇家学会目录 EL/A/5",
                            "状态：目录已定位，原文未核对", "操作：接受 / 修改 / 拒绝 / 暂存"]):
        text(d, (1200, 140 + j * 42), ln, 24)
    box(d, (1170, 350, 690, 350), "", 26)
    text(d, (1200, 365), "交互状态", 30, True, ACCENT)
    for j, ln in enumerate(["相机：锚点缩放，动画可中断", "布局：保留既有位置，局部安置新增",
                            "返回：保存焦点与视口，可回原位", "尺度：进入与退出阈值分离"]):
        text(d, (1200, 430 + j * 56), ln, 24)
    d.rounded_rectangle([480, 740, 1860, 940], radius=10, outline=GRID, width=2)
    text(d, (510, 752), "尺度阈值与滞回", 27, True, ACCENT)
    base = 880
    d.line([(540, base), (1800, base)], fill=GRAY, width=2)
    text(d, (560, base + 22), "宏观", 24, False, GRAY, "ma")
    text(d, (1780, base + 22), "微观", 24, False, GRAY, "ma")
    for xx, lab in [(820, "进入阈值"), (1360, "退出阈值")]:
        d.line([(xx, base - 56), (xx, base + 8)], fill=ACCENT2, width=3)
        text(d, (xx, base - 78), lab, 23, False, ACCENT2, "ma")
    d.line([(820, base - 26), (1360, base - 26)], fill=(200, 180, 150), width=2)
    caption(d, (W / 2, H - 30), "语义尺度改变可见粒度；空间连续与证据联动保持上下文", 26)
    img.save(os.path.join(OUT, "fig4.png"), quality=95)

# ---------------------------------------------------------------- fig5
def fig5():
    W, H = 1900, 880
    img, d = canvas(W, H)
    steps = [("文献片段", "选定文本\n或来源记录"), ("候选生成", "对象/关系\n对齐候选"),
             ("证据定位", "原文片段\n馆藏信息"), ("检索与去重", "名称/别名\n上下文"),
             ("人工审核", "接受/修改\n拒绝/暂存"), ("事务入网", "审核后写入\n保留版本")]
    bw, gap = 260, 26
    x0 = 40
    for i, (t, s) in enumerate(steps):
        x = x0 + i * (bw + gap)
        box(d, (x, 70, bw, 260), "", 26)
        text(d, (x + 22, 88), t, 28, True, ACCENT)
        for j, ln in enumerate(s.split("\n")):
            text(d, (x + 22, 160 + j * 48), ln, 24)
        if i < 5:
            arrow(d, [(x + bw + 4, 200), (x + bw + gap - 6, 200)], width=2, head=9)
    d.rounded_rectangle([40, 420, 1290, 620], radius=10, outline=(200, 180, 150), width=3, fill=(250, 246, 240))
    text(d, (70, 438), "Agent 编排（可替换的辅助流程）", 28, True, ACCENT2)
    for j, s in enumerate(["读取资料与现有记录", "提出候选与证据位置", "检查类型与角色约束", "生成视图或构图建议", "等待研究者确认"]):
        text(d, (70 + (j % 3) * 400, 510 + (j // 3) * 48), "· " + s, 24)
    arrow(d, [(660, 420), (660, 340)], width=2, head=9, dash=True)
    text(d, (680, 366), "候选进入审核", 23, False, ACCENT2)
    d.rounded_rectangle([1340, 420, 1860, 620], radius=10, outline=GRID, width=2)
    text(d, (1370, 438), "评价内容", 28, True, ACCENT)
    for j, s in enumerate(["抽取与对齐准确率", "证据定位正确率", "审核与修订耗时", "最终记录质量"]):
        text(d, (1370, 508 + j * 28), "· " + s, 23)
    caption(d, (W / 2, H - 26), "候选与已核查记录分离，模型输出经证据定位与人工审核后入网", 26)
    img.save(os.path.join(OUT, "fig5.png"), quality=95)

# ---------------------------------------------------------------- fig6
def fig6():
    W, H = 1900, 960
    img, d = canvas(W, H)
    blocks = [
        ("领域研究", ["文献与领域方法", "研究者访谈", "来源与版权核查"], 40, 40),
        ("知识建模与数据", ["公共骨架", "望远镜专题", "三类图式复现"], 990, 40),
        ("系统设计与实现", ["可扩展模型与语法", "语义投影与交互", "关联候选与审核"], 40, 420),
        ("评价与论文", ["工程测试与性能", "研究者/学习者实验", "整理审核与专家评议"], 990, 420),
    ]
    for t, items, x, y in blocks:
        d.rounded_rectangle([x, y, x + 870, y + 340], radius=10, outline=GRID, width=2)
        text(d, (x + 24, y + 16), t, 30, True, ACCENT)
        for j, s in enumerate(items):
            text(d, (x + 24, y + 90 + j * 72), "· " + s, 27)
    arrow(d, [(920, 210), (984, 210)], width=2, head=9)
    arrow(d, [(470, 390), (470, 414)], width=2, head=9)
    arrow(d, [(920, 590), (984, 590)], width=2, head=9)
    arrow(d, [(1830, 770), (1830, 830), (470, 830), (470, 770)], width=2, head=9, dash=True)
    caption(d, (W / 2, H - 30), "领域需求、系统实现与评价相互对应，数据与任务在三条评价线中复用", 26)
    img.save(os.path.join(OUT, "fig6.png"), quality=95)

if __name__ == "__main__":
    fig1(); fig2(); fig3(); fig4(); fig5(); fig6()
    for i in range(1, 7):
        p = os.path.join(OUT, "fig%d.png" % i)
        print(p, os.path.getsize(p))
