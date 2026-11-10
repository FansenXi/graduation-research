import re
from pathlib import Path
from urllib.parse import unquote
from zipfile import ZipFile

from docx import Document
from lxml import etree


batch = Path(__file__).resolve().parents[1]
root = batch.parents[1]
ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}

for name in ('选题报告.docx', '论文工作计划表.docx'):
    source = batch / 'backup' / name
    target = batch / 'output' / name
    with ZipFile(source) as original, ZipFile(target) as edited:
        assert set(original.namelist()) == set(edited.namelist()), name
        for part in original.namelist():
            if part != 'word/document.xml':
                assert original.read(part) == edited.read(part), (name, part)
        a = etree.fromstring(original.read('word/document.xml'))
        b = etree.fromstring(edited.read('word/document.xml'))
        for tree in (a, b):
            for text in tree.xpath('//w:t', namespaces=ns):
                text.text = ''
        assert etree.tostring(a, method='c14n') == etree.tostring(b, method='c14n'), name
    src_doc, dst_doc = Document(source), Document(target)
    assert len(src_doc.paragraphs) == len(dst_doc.paragraphs)
    assert len(src_doc.tables) == len(dst_doc.tables)
    if name == '选题报告.docx':
        references = lambda doc: [p.text for p in doc.paragraphs if re.match(r'^\[\d+\]', p.text)]
        assert len(references(src_doc)) == 19
        assert references(src_doc) == references(dst_doc)
        assert [c.text for row in src_doc.tables[0].rows for c in row.cells] == [c.text for row in dst_doc.tables[0].rows for c in row.cells]
    with ZipFile(target) as archive:
        tree = etree.fromstring(archive.read('word/document.xml'))
        text = ''.join(tree.xpath('//w:t/text()', namespaces=ns))
        for forbidden in ('闭环先导', '首版', '单自车与单行人横穿'):
            assert forbidden not in text, (name, forbidden)
    print(name, 'package structure preserved; target wording checked')

deck = root / 'documents/开题答辩_图解优化版.pptx'
with ZipFile(deck) as archive:
    names = archive.namelist()
    slides = [x for x in names if re.fullmatch(r'ppt/slides/slide\d+\.xml', x)]
    notes = [x for x in names if re.fullmatch(r'ppt/notesSlides/notesSlide\d+\.xml', x)]
    assert len(slides) == len(notes) == 25
    print('presentation:', len(slides), 'slides and', len(notes), 'notes')

guide = root / 'documents/开题答辩逐页讲解.md'
text = guide.read_text(encoding='utf-8')
assert [int(i) for i in re.findall(r'^### 第(\d+)页', text, re.M)] == list(range(1, 26))
links = re.findall(r'\[[^\]]*\]\(([^)]+)\)', text)
for link in links:
    if re.match(r'^(https?:|mailto:|#)', link):
        continue
    path = unquote(link.split('#', 1)[0])
    assert (guide.parent / path).exists(), path
print('guide: 25 slide sections;', len(links), 'links verified')
