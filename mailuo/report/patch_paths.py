# -*- coding: utf-8 -*-
from pathlib import Path

p = Path(r"D:\Grad\mailuo\report\build_report.py")
s = p.read_text(encoding="utf-8")
s = s.replace('OUT = ROOT / "output/选题报告.docx"', 'OUT = ROOT / "output/report.docx"')
p.write_text(s, encoding="utf-8")

p2 = Path(r"D:\Grad\mailuo\report\render.ps1")
s2 = p2.read_text(encoding="utf-8")
s2 = s2.replace('output\\选题报告.docx', 'output\\report.docx')
p2.write_text(s2, encoding="utf-8")
print("patched", 'output/report.docx' in s)
