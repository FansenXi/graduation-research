# -*- coding: utf-8 -*-
from pathlib import Path
import shutil

root = Path(r"D:\Grad\mailuo\report")
p = root / "sections" / "part4.md"
s = p.read_text(encoding="utf-8")
s = s.replace("测试记录显示部分验证在没有图形界面的环境下完成，浏览器端到端、真机手势与大图性能尚未纳入当前验证范围；本研究把它们列入工程测试计划。",
              "测试记录显示部分验证在没有图形界面的环境下完成，浏览器端到端、真机手势与大图性能尚未纳入当前验证范围；数据维护工具的回滚测试在Windows换行符处理上出现一次不一致，已列为工程问题，不影响数据审计结论。本研究将这些项目列入工程测试计划。")
p.write_text(s, encoding="utf-8")
print("patched part4")
