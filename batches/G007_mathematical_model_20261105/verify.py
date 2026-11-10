from pathlib import Path
from zipfile import ZipFile
from collections import Counter
import hashlib, json, re
from docx import Document
from pypdf import PdfReader

root=Path(r'D:/Grad/轨迹博弈研究/batches/G007_mathematical_model_20261105')
src=(root/'report_source.md').read_text(encoding='utf-8')
body,refs=src.split('# 参考文献',1)
doc=Document(root/'output/选题报告.docx')
actual=[p.text.strip() for p in doc.paragraphs if p.text.strip()]
expected=[]
for b in (x.strip() for x in src.split('\n\n')):
    if not b or b.startswith(('[[TABLE:', '[[EQUATION:')): continue
    if b.startswith('[[FIG:'): expected.append(b.split('|',1)[1][:-2])
    elif b.startswith('#'): expected.append(b.lstrip('#').strip())
    else: expected.append(b)
missing=[x[:100] for x in expected if x not in actual]
citations=set()
for raw in re.findall(r'\[([\d,\-]+)\]',body):
    for item in raw.split(','):
        if '-' in item:
            low,high=map(int,item.split('-')); citations.update(range(low,high+1))
        else: citations.add(int(item))
references=[int(x) for x in re.findall(r'^\[(\d+)\]',refs,re.M)]
pdf=PdfReader(root/'qa/proposal-final.pdf')
page_texts=[' '.join((p.extract_text() or '').split()) for p in pdf.pages]
empty=[i+1 for i,s in enumerate(page_texts) if len(s)<30]
with ZipFile(root/'output/选题报告.docx') as z:
    xml=z.read('word/document.xml').decode()
    omath_count=xml.count('<m:oMath>')
    text=''.join(z.read(n).decode('utf-8','replace') for n in z.namelist() if n.endswith('.xml'))
    unwanted=[s for s in ('张家威','刘广灵','林健武','量化策略','量化投资','实习项目') if s in text]
    assert z.testzip() is None
inspection=[json.loads(x) for x in (root/'qa/final_inspect.ndjson').read_text(encoding='utf-8').splitlines() if x]
slides=[x for x in inspection if x['kind']=='slide']
numbers={x['slideIndex']+1:x['text'] for x in inspection if x['kind']=='textbox' and x.get('position',{}).get('left',0)>=1100 and x.get('position',{}).get('top',0)>=670}
wrong_pages={i:t for i,t in numbers.items() if t!=str(i).zfill(2)}
notes={x['slideIndex']+1:x['text'] for x in inspection if x['kind']=='notes'}
guide=(root/'output/开题答辩逐页讲解.md').read_text(encoding='utf-8')
guide_numbers=[int(x) for x in re.findall(r'^### 第(\d+)页',guide,re.M)]
result=dict(body_hanzi=sum('\u4e00'<=c<='\u9fff' for c in body),pdf_pages=len(pdf.pages),blank_pages=empty,sections=len(doc.sections),figures=len(doc.inline_shapes),tables=len(doc.tables),word_equations=omath_count,missing_paragraphs=missing,reference_count=len(references),uncited_references=sorted(set(references)-citations),missing_references=sorted(citations-set(references)),unwanted=unwanted,slide_count=len(slides),wrong_page_numbers=wrong_pages,notes_pages_11_12=all(notes.get(i) for i in (11,12)),guide_pages=guide_numbers)
(root/'qa/verification.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps(result,ensure_ascii=False,indent=2))
assert not empty and not missing and not unwanted and not wrong_pages
assert references==list(range(1,28)) and not result['missing_references']
assert len(doc.sections)==7 and len(doc.inline_shapes)==3 and len(doc.tables)==3 and omath_count==6
assert len(slides)==27 and result['notes_pages_11_12'] and guide_numbers==list(range(1,28))
