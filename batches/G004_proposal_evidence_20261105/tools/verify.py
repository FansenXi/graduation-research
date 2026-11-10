from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile
import re
from lxml import etree
from docx import Document

root = Path(r'D:/Grad/轨迹博弈研究')
batch = root / 'batches/G004_proposal_evidence_20261105'
doc_path = batch / 'output/选题报告.docx'
ppt_path = batch / 'output/开题答辩_图解优化版_v9.pptx'
notes_path = batch / 'output/开题答辩逐页讲解.md'
doc = Document(doc_path)
old = Document(batch / 'backup/选题报告.docx')
paragraphs = [p.text for p in doc.paragraphs]
body = '\n'.join(paragraphs)
lecture = notes_path.read_text(encoding='utf-8')
for phrase in ['拟优先申请', 'TUMDOT-ING', 'Argoverse 2', '匿名下载', '初步筛选车人和车骑案例',
               '惯性测量单元（IMU）数据', '同时比较自车', '相同行人轨迹下的主驾画面对照',
               '32.7厘米降至4.9厘米', '两帧', '安全条件']:
    if phrase == '同时比较自车':
        assert '初步比较自车的两种预测辅助' in body
    elif phrase == '两帧':
        assert '两帧' in lecture and '带延迟的仿真位置' in body
    else:
        assert phrase in body, phrase
for marker in ['B047', 'B078', 'B079', 'B080', 'B081', 'B082', '惯导', '实习', '闭环先导']:
    assert marker not in body and marker not in lecture, marker
assert len(doc.inline_shapes) == 3
original_refs = [p.text for p in old.paragraphs if re.match(r'^\[\d+\]', p.text)]
new_refs = [p.text for p in doc.paragraphs if re.match(r'^\[\d+\]', p.text)]
assert len(original_refs) == 19 and new_refs[:19] == original_refs and len(new_refs) == 24
assert [r for r in new_refs if 'argoverse.org' in r]
for i in range(1, 26):
    assert re.search(rf'^### 第{i}页\s', lecture, re.M), i
assert not re.search(r'\b[BC]\d{3}\b|(?:batches|results|plans|src)/|\]\(\.\.', lecture)
assert 'Average Displacement Error' in lecture and 'Final Displacement Error' in lecture
assert '三处路口' in lecture and '行人转向案例' in lecture

ns={'a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
with ZipFile(ppt_path) as z:
    slides = [n for n in z.namelist() if re.fullmatch(r'ppt/slides/slide\d+\.xml',n)]
    assert len(slides) == 25
    xml_text=[]
    for name in z.namelist():
        if re.fullmatch(r'ppt/(?:slides|notesSlides)/(?:slide|notesSlide)\d+\.xml', name):
            xml_text.extend(etree.fromstring(z.read(name)).xpath('//a:t/text()', namespaces=ns))
    presentation='\n'.join(xml_text)
    for marker in ['惯导', 'B047', 'B078', 'B079', 'B080', 'B081', 'B082', '实习', '闭环先导']:
        assert marker not in presentation, marker
    assert 'Argoverse 2' in presentation and '32.7' in presentation and '4.9' in presentation
    assert 'https://www.argoverse.org/av2.html' in presentation

image_path=root/'batches/B081_carla_walker_mocap_20261105/work/check/pose_comparison.png'
target_hash=sha256(image_path.read_bytes()).hexdigest()
with ZipFile(doc_path) as z:
    assert target_hash in [sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith('word/media/')]
with ZipFile(ppt_path) as z:
    assert target_hash in [sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith('ppt/media/')]
print('Verified report, 24 citations, 3 figures, 25 slides, source image, terminology, and 25-page explanation.')
