from pathlib import Path
from zipfile import ZipFile
from lxml import etree as E
from PIL import Image,ImageChops
from hashlib import sha256
import json,re

root=Path(__file__).resolve().parents[3]
batch=root/'batches/B046_thesis_polish_20261102'
before=batch/'backup/pre_cpu_update'
candidate=root/'documents'
W={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
A={'a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
def parts(p):
    with ZipFile(p) as z:return {n:z.read(n) for n in z.namelist()}
old,new=parts(before/'选题报告.docx'),parts(candidate/'选题报告.docx')
assert set(old)==set(new)
changes=[n for n in old if old[n]!=new[n]]
assert changes==['word/document.xml']
od,nd=E.fromstring(old['word/document.xml']),E.fromstring(new['word/document.xml'])
texts=lambda d:[''.join(p.xpath('.//w:t/text()',namespaces=W)) for p in d.xpath('//w:p',namespaces=W)]
op,np=texts(od),texts(nd)
assert len(op)==len(np)
diff=[{'before':a,'after':b} for a,b in zip(op,np) if a!=b]
expected=json.loads((batch/'records/cpu_update_docx_edit.json').read_text('utf8'))
assert diff==[{'before':expected['before'],'after':expected['after']}]
assert [E.tostring(e,method='c14n') for e in od.xpath('//w:sectPr',namespaces=W)]==[E.tostring(e,method='c14n') for e in nd.xpath('//w:sectPr',namespaces=W)]
text='\n'.join(np)
for v in ['52项框架检查','17项组件测试','8回合配对对照','4例原样重复逐帧一致','接入CARLA开展物理验收','旧原型的行人和自行车主对照共36回合']:
    assert v in text,v

oppt,nppt=parts(before/'开题答辩_图解优化版.pptx'),parts(candidate/'开题答辩_图解优化版.pptx')
slides=lambda x:sorted([n for n in x if re.fullmatch(r'ppt/slides/slide\d+\.xml',n)],key=lambda n:int(re.search(r'(\d+)\.xml',n)[1]))
assert len(slides(oppt))==len(slides(nppt))==25
def table_text(d):
    result=[]
    for n in slides(d):
        e=E.fromstring(d[n]); result.extend([[''.join(c.xpath('.//a:t/text()',namespaces=A)) for c in t.xpath('.//a:tc',namespaces=A)] for t in e.xpath('.//a:tbl',namespaces=A)])
    return result
assert len(table_text(nppt))==5 and table_text(oppt)==table_text(nppt)
notes=''.join(v.decode('utf8') for k,v in nppt.items() if re.fullmatch(r'ppt/notesSlides/notesSlide\d+\.xml',k))
assert 'B045_modular_mvp_20261102' in notes and 'B041_feature_calibrated_npc_20261102' in notes
render_changes={}
for kind in ['选题报告','论文工作计划表','slides']:
    oldpages=sorted((batch/'qa/final_v5'/kind).glob('*.png'))
    newpages=sorted((batch/'qa/cpu_update'/kind).glob('*.png'))
    assert len(oldpages)==len(newpages)
    render_changes[kind]=[a.name for a,b in zip(oldpages,newpages) if ImageChops.difference(Image.open(a).convert('RGB'),Image.open(b).convert('RGB')).getbbox()]
assert render_changes=={'选题报告':['page-11.png','page-12.png','page-13.png'],'论文工作计划表':[],'slides':['slide-19.png']}
receipt={'status':'passed','docx_changed_parts':changes,'report_text_paragraphs_changed':len(diff),'section_geometry_preserved':True,'slides':25,'native_tables_unchanged':5,'source_notes_present':True,'render_changes':render_changes,'sha256':{p.name:sha256(p.read_bytes()).hexdigest() for p in [candidate/'选题报告.docx',candidate/'开题答辩_图解优化版.pptx']}}
(batch/'records/cpu_update_checks.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps(receipt,ensure_ascii=False,indent=2))
