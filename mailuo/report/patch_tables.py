# -*- coding: utf-8 -*-
from pathlib import Path

root = Path(r"D:\Grad\mailuo\report")
p = root / "build_report.py"
s = p.read_text(encoding="utf-8")
s = s.replace('"表3.2  实验设计总览"', '"表3.1  实验设计总览"')
s = s.replace('"表3.1  研究内容、成果与评价的对应关系"', '"表3.2  研究内容、成果与评价的对应关系"')
p.write_text(s, encoding="utf-8")

p = root / "sections" / "part3.md"
s = p.read_text(encoding="utf-8")
s = s.replace("实验设计总览见表3.2", "实验设计总览见表3.1")
s = s.replace("研究内容、成果与评价之间的对应关系见表3.1", "研究内容、成果与评价之间的对应关系见表3.2")
p.write_text(s, encoding="utf-8")
print("table numbering fixed")
