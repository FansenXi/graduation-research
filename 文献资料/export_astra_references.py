"""Export verified review metadata; number citations and check referential integrity."""
from pathlib import Path
import json
import re

ROOT = Path(__file__).resolve().parent
refs = json.loads((ROOT / 'astra_references.json').read_text(encoding='utf-8'))
by_number = {str(r['n']): r for r in refs}
draft = ROOT.parent / '开题文献综述_Astra初稿.md'
body = draft.read_text(encoding='utf-8').split('\n## 参考文献\n')[0]
# Idempotent: unwrap previously generated numeric inline links first.
body = re.sub(r'\[\[(\d+)\]\]\(https?://[^)]+\)', r'[\1]', body)
used = set(re.findall(r'\[(\d+)\]', body))
assert used == set(by_number), (used - set(by_number), set(by_number) - used)
body = re.sub(r'\[(\d+)\]', lambda m: '[['+m[1]+']]('+by_number[m[1]]['url']+')', body)
bibliography = '\n## 参考文献\n\n采用所列固定版本；网络来源访问日期为 2026 年 9 月 30 日。预印本的版本与正式发表年份分别标明。\n\n'
for r in refs:
    bibliography += f"[{r['n']}] {r['display_authors']} [{r['title']}]({r['url']}). {r['publication']}, {r['year']}.\n\n"
draft.write_text(body.rstrip()+'\n'+bibliography.rstrip()+'\n', encoding='utf-8')
bib = []
for r in refs:
    fields = {'title': '{'+r['title']+'}', 'author': r['authors'], 'year': str(r['year']), 'url':r['url'], 'note':r['publication']+'; accessed 2026-09-30'}
    bib.append('@misc{'+r['key']+',\n'+',\n'.join('  '+k+' = {'+v+'}' for k,v in fields.items())+'\n}')
(ROOT / 'Astra综述参考文献.bib').write_text('\n\n'.join(bib)+'\n', encoding='utf-8')
scope = '# Astra 综述引用与阅读范围\n\n访问日期：2026-09-30。阅读范围不等于全文精读；均未复现论文实验。\n\n'
for r in refs:
    scope += f"## [{r['n']}] {r['title']}\n\n来源：{r['url']}\n\n采用：{r['publication']}。\n\n阅读范围：{r['scope']}。\n\n"
    if 'local' in r:
        scope += f"本地提取文本：`原文缓存/{r['local']}`；公式及表格以同名 HTML 为准。\n\n"
(ROOT / 'Astra引用阅读范围.md').write_text(scope, encoding='utf-8')
print('References:', len(refs))
print('Body Chinese characters:', len(re.findall(r'[\u4e00-\u9fff]', body)))
print('Body characters excluding URLs:', len(re.sub(r'https?://[^)\s]+','',body)))
print('Unresolved placeholder:', bool(re.search(r'〔[^〕]*(?:待补|占位)[^〕]*〕|TODO|TBD', body)))
