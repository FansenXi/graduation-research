# -*- coding: utf-8 -*-
"""Apply final text/table/script fixes before the last build."""
from pathlib import Path

root = Path(r"D:\Grad\mailuo\report")

# 1) theta -> w in part3
p = root / "sections" / "part3.md"
s = p.read_text(encoding="utf-8")
s = s.replace("P(G; f, z, c, θ)", "P(G; f, z, c, w)")
s = s.replace("生成，θ 表示视觉编码规则", "生成，w 表示视觉编码规则")
p.write_text(s, encoding="utf-8")

# 2) table 2.1 symbols
p = root / "build_report.py"
s = p.read_text(encoding="utf-8")
s = s.replace("表2.1  代表性工作与本课题的能力比较（● 支持；◐ 部分支持；○ 未涉及）",
              "表2.1  代表性工作与本课题的能力比较（√ 支持；△ 部分支持；— 未涉及）")
s = s.replace('"●", "○", "◐"', '"√", "—", "△"')
for old, new in [('"○", "◐", "◐", "○", "○", "◐"', '"—", "△", "△", "—", "—", "△"'),
                 ('"◐", "●", "○", "○", "○", "○"', '"△", "√", "—", "—", "—", "—"'),
                 ('"●", "◐", "◐", "○", "○", "◐"', '"√", "△", "△", "—", "—", "△"'),
                 ('"○", "○", "◐", "◐", "○", "○"', '"—", "—", "△", "△", "—", "—"'),
                 ('"○", "○", "●", "●", "○", "○"', '"—", "—", "√", "√", "—", "—"'),
                 ('"◐", "●", "○", "○", "●", "◐"', '"△", "√", "—", "—", "√", "△"'),
                 ('"●", "●", "●", "●", "●", "●"', '"√", "√", "√", "√", "√", "√"')]:
    s = s.replace(old, new)
p.write_text(s, encoding="utf-8")

# 3) TOC tab leaders in render.ps1
p = root / "render.ps1"
s = p.read_text(encoding="utf-8")
needle = """        foreach ($taskParagraph in $taskToc.Range.Paragraphs) {
            if ($taskParagraph.Range.Text -match '^\\u53C2\\u8003\\u6587\\u732E') {
                $taskParagraph.Format.Alignment = 0
                $taskParagraph.Format.TabStops.ClearAll()
                $null = $taskParagraph.Format.TabStops.Add($taskWord.CentimetersToPoints(14.4), 2, 1)
            }
        }"""
replacement = """        foreach ($taskParagraph in $taskToc.Range.Paragraphs) {
            $taskParagraph.Format.TabStops.ClearAll()
            $null = $taskParagraph.Format.TabStops.Add($taskWord.CentimetersToPoints(14.4), 2, 1)
        }"""
if needle in s:
    s = s.replace(needle, replacement)
else:
    # fallback: insert after UpdatePageNumbers line
    s = s.replace("        $taskToc.UpdatePageNumbers()\n",
                  "        $taskToc.UpdatePageNumbers()\n        foreach ($taskParagraph in $taskToc.Range.Paragraphs) {\n            $taskParagraph.Format.TabStops.ClearAll()\n            $null = $taskParagraph.Format.TabStops.Add($taskWord.CentimetersToPoints(14.4), 2, 1)\n        }\n")
p.write_text(s, encoding="utf-8")
print("patched ok")
