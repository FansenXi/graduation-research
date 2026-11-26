# -*- coding: utf-8 -*-
from pathlib import Path

root = Path(r"D:\Grad\mailuo\report")

p = root / "sections" / "part1.md"
s = p.read_text(encoding="utf-8")
s = s.replace("开普勒在《屈光学》中讨论透镜成像与光学设计。",
              "开普勒在《屈光学》中讨论透镜成像与光学设计；胡克在《显微术》中把仪器观察与图版表达结合起来[5]。")
p.write_text(s, encoding="utf-8")

p = root / "sections" / "part2.md"
s = p.read_text(encoding="utf-8")
s = s.replace("Perlin与Fox的Pad界面把缩放作为基本导航操作[35]。",
              "Perlin与Fox的Pad界面把缩放作为基本导航操作[35]；这些工作沿用直接操纵的思路，让对象与操作保持在同一视野中[33]。")
p.write_text(s, encoding="utf-8")

p = root / "sections" / "part3.md"
s = p.read_text(encoding="utf-8")
s = s.replace("支撑性成果是证据约束的关联候选与人机审核流程：模型提出带证据位置的候选，研究者审核后入网，候选、模型版本与修改记录可追溯；该部分单独评价，不与前两项争夺论文重心。\n\n[[TABLE:矩阵]]",
              "支撑性成果是证据约束的关联候选与人机审核流程：模型提出带证据位置的候选，研究者审核后入网，候选、模型版本与修改记录可追溯；该部分单独评价，不与前两项争夺论文重心。研究内容、成果与评价之间的对应关系见表3.1。\n\n[[TABLE:矩阵]]")
s = s.replace("实验结束后报告所有预设指标，包括不显著或与假设相反的结果。\n\n[[TABLE:实验]]",
              "实验结束后报告所有预设指标，包括不显著或与假设相反的结果。实验设计总览见表3.2。\n\n[[TABLE:实验]]")
s = s.replace("具体日期依据培养计划与领域合作条件调整，实验时间以材料与参与者到位情况为准。\n\n[[TABLE:进度]]",
              "具体日期依据培养计划与领域合作条件调整，实验时间以材料与参与者到位情况为准，进度安排见表3.3。\n\n[[TABLE:进度]]")
p.write_text(s, encoding="utf-8")
print("patched citations and table references")
