# -*- coding: utf-8 -*-
from pathlib import Path
p=Path(r"D:\Grad\mailuo\report\make_figures.py"); s=p.read_text(encoding="utf-8")
s=s.replace('    text(d, (x + 300, y + 420), "图例：利益 D/K/Q/L/A；角色 ○■◆▲", 24, False, GRAY)\n    text(d, (x + 300, y + 458), "路径：实线 政治与商业；虚线 军事与技术", 24, False, GRAY)',
            '    text(d, (x + 30, y + 420), "图例：利益 D/K/Q/L/A；角色 ○■◆▲", 24, False, GRAY)\n    text(d, (x + 30, y + 458), "路径：实线 政治商业；虚线 军事技术", 24, False, GRAY)')
s=s.replace('    W, H = 1900, 960\n    img, d = canvas(W, H)\n    items = [("记录"', '    W, H = 1900, 1010\n    img, d = canvas(W, H)\n    items = [("记录"')
s=s.replace('    caption(d, (W / 2, H - 34), "记录、关系、来源与视图分离，多视图共享同一身份与证据", 26)',
            '    caption(d, (W / 2, H - 30), "记录、关系、来源与视图分离，多视图共享同一身份与证据", 26)')
s=s.replace('    W, H = 1900, 1010\n    img, d = canvas(W, H)\n    box(d, (40, 60, 360, 130), "完整知识 G', '    W, H = 1900, 1050\n    img, d = canvas(W, H)\n    box(d, (40, 60, 360, 130), "完整知识 G')
s=s.replace('    box(d, (40, 270, 360, 130), "语义投影 P(G; f, z, c)\\n按焦点、尺度与配置选取可见子图", 26, accent=True)',
            '    box(d, (40, 270, 360, 130), "语义投影 P(G; f, z, c)\\n按焦点、尺度与配置\\n选取可见子图", 26, accent=True)')
s=s.replace('    caption(d, (W / 2, H - 26), "语义尺度改变可见粒度；空间连续与证据联动保持上下文", 26)',
            '    caption(d, (W / 2, H - 30), "语义尺度改变可见粒度；空间连续与证据联动保持上下文", 26)')
s=s.replace('    W, H = 1900, 900\n    img, d = canvas(W, H)\n    blocks = [', '    W, H = 1900, 960\n    img, d = canvas(W, H)\n    blocks = [')
s=s.replace('    caption(d, (W / 2, H - 26), "领域需求、系统实现与评价相互对应，数据与任务在三条评价线中复用", 26)',
            '    caption(d, (W / 2, H - 30), "领域需求、系统实现与评价相互对应，数据与任务在三条评价线中复用", 26)')
p.write_text(s,encoding="utf-8"); print("patched")
