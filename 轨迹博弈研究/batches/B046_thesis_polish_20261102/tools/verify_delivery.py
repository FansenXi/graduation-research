from pathlib import Path
from zipfile import ZipFile
from lxml import etree as E
from PIL import Image, ImageChops
from hashlib import sha256
import json,re

root=Path(__file__).resolve().parents[3]
batch=root/'batches/B046_thesis_polish_20261102'
before=batch/'backup/documents'; final=root/'documents'
report={}
W={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
A={'a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
def parts(path):
    with ZipFile(path) as z:return {n:z.read(n) for n in z.namelist()}
for name in ['选题报告.docx','论文工作计划表.docx']:
    old,new=parts(before/name),parts(final/name)
    changed=[k for k in old if old[k]!=new[k]]
    assert set(old)==set(new) and changed==['word/document.xml'],(name,changed)
    olddoc,newdoc=E.fromstring(old['word/document.xml']),E.fromstring(new['word/document.xml'])
    sec=lambda d:[E.tostring(e,method='c14n') for e in d.xpath('//w:sectPr',namespaces=W)]
    assert sec(olddoc)==sec(newdoc)
    text='\n'.join(newdoc.xpath('//w:t/text()',namespaces=W))
    if name.startswith('选题'):
        for x in ['52项框架检查','17项组件测试','8回合配对对照','4例原样重复逐帧一致','接入CARLA开展物理验收','27回合','接触3回合','包围盒重叠6回合','2028年春季学期','预计答辩时间：________年________月________日']:
            assert x in text,x
    else:
        for x in ['单车单行人架构设计','2028年春季学期','论文撰写预计完成日期：2028年2月']:
            assert x in text,x
    report[name]={'changed_package_parts':changed,'section_geometry_preserved':True,'text_checks':'pass'}

old,new=parts(before/'开题答辩_图解优化版.pptx'),parts(final/'开题答辩_图解优化版.pptx')
slides=lambda d:sorted([k for k in d if re.fullmatch(r'ppt/slides/slide\d+\.xml',k)],key=lambda k:int(re.search(r'(\d+)\.xml',k)[1]))
assert len(slides(old))==len(slides(new))==25
def tables(d):
    result=[]
    for name in slides(d):
        tree=E.fromstring(d[name]); result.append([[''.join(c.xpath('.//a:t/text()',namespaces=A)) for c in tbl.xpath('.//a:tc',namespaces=A)] for tbl in tree.xpath('.//a:tbl',namespaces=A)])
    return result
assert tables(old)==tables(new)
notes=''.join(v.decode('utf8') for k,v in new.items() if re.fullmatch(r'ppt/notesSlides/notesSlide\d+\.xml',k))
assert 'B041_feature_calibrated_npc_20261102' in notes and 'B044_npc_architecture_20261102' in notes
report['pptx']={'slides':25,'native_tables':sum(map(len,tables(new))),'table_text_preserved':True,'source_notes_present':True}

def nontext(path):
    parser=E.XMLParser(resolve_entities=False,no_network=True,remove_blank_text=True)
    tree=E.parse(str(path),parser)
    for e in tree.xpath('//*[local-name()="text" or local-name()="title" or local-name()="desc" or local-name()="metadata"]'):
        e.getparent().remove(e)
    return E.tostring(tree,method='c14n')
figures={}
paths=list((root/'documents/figures').glob('*.svg'))+list((root/'plans/figures').glob('*_v2.svg'))
for p in paths:
    scope='plans' if p.stem.endswith('_v2') else 'documents'
    original=batch/'backup'/scope/'figures'/p.name
    equal=nontext(original)==nontext(p)
    assert equal,p
    figures[p.name]={'nontext_geometry_identical':equal,'sha256':sha256(p.read_bytes()).hexdigest()}
report['figures']=figures

diffs=[]
for index in range(1,26):
    name=f'slide-{index:02}.png'
    a=Image.open(batch/'qa/before/slides'/name).convert('RGB')
    b=Image.open(batch/'qa/cpu_update/slides'/name).convert('RGB')
    assert a.size==b.size
    diff=ImageChops.difference(a,b).convert('L').point(lambda x:255 if x>12 else 0)
    hist=diff.histogram(); ratio=hist[255]/(a.width*a.height)
    diffs.append({'slide':index,'changed_pixel_fraction_over_12':round(ratio,6),'bbox':diff.getbbox()})
report['slide_pixel_comparison']=diffs
report['rendered_document_pages']={kind:len(list((batch/'qa/cpu_update'/kind).glob('*.png'))) for kind in ['选题报告','论文工作计划表']}
assert report['rendered_document_pages']=={'选题报告':13,'论文工作计划表':5}
(batch/'records/delivery_checks.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print('DOCX package and sections, slide count and tables, figure geometry: passed')
print('Slide pixel fractions:',[(d['slide'],d['changed_pixel_fraction_over_12']) for d in diffs])
print('Rendered document pages:',report['rendered_document_pages'])
