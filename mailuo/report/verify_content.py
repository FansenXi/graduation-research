# -*- coding: utf-8 -*-
"""Verify report text: citations, references, codes, counts."""
import re
from pathlib import Path

root = Path(r"D:\Grad\mailuo\report")
source = "\n".join((root / "sections" / f"part{i}.md").read_text(encoding="utf-8") for i in range(1, 5))
body, refs = source.split("# 参考文献", 1)

cites = set()
for raw in re.findall(r"\[([\d,\-]+)\]", body):
    for item in raw.split(","):
        if not item.strip():
            continue
        if "-" in item:
            a, b = item.split("-")
            cites.update(range(int(a), int(b) + 1))
        else:
            cites.add(int(item))
ref_numbers = [int(n) for n in re.findall(r"^\[(\d+)\]", refs, flags=re.M)]
print("references:", len(ref_numbers))
print("cited numbers:", len(cites))
print("uncited refs:", sorted(set(ref_numbers) - cites))
print("missing refs:", sorted(cites - set(ref_numbers)))

hanzi = len(re.findall(r"[\u4e00-\u9fff]", body))
print("body hanzi:", hanzi)
print("theta left:", body.count("θ"))
for code in ["V0.5", "v0.5", "mailuo", "batch", "实验组A", "内部代号", "TODO", "待补充"]:
    if code in body:
        print("FOUND code:", code)
print("figures referenced:", sorted(set(re.findall(r"图(\d\.\d)", body))))
print("tables referenced:", sorted(set(re.findall(r"表(\d\.\d)", body))))
print("captions in source:", re.findall(r"\[\[FIG:(\d+)\]\]", body))
