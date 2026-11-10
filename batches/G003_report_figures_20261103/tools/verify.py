from hashlib import sha256
from pathlib import Path
import re
from zipfile import ZipFile

from docx import Document
from lxml import etree


batch = Path(__file__).resolve().parents[1]
root = batch.parents[1]
old_path = batch / 'backup/选题报告.docx'
new_path = batch / 'output/选题报告.docx'
assert new_path.read_bytes() == (root / 'documents/选题报告.docx').read_bytes()
old = Document(old_path)
new = Document(new_path)
references = lambda d: [p.text for p in d.paragraphs if re.match(r'^\[\d+\]', p.text)]
assert len(references(new)) == 19 and references(old) == references(new)
assert [c.text for row in old.tables[0].rows for c in row.cells] == [c.text for row in new.tables[0].rows for c in row.cells]
assert len(new.inline_shapes) == 2
assert all(abs(shape.width.cm - 12.8) < 0.02 for shape in new.inline_shapes)
text = '\n'.join(p.text for p in new.paragraphs)
for expected in (
    '图1  自车动作与行人响应示意',
    '图2  预研原型的软件结构',
    '两种预设自车动作',
    '相同的观测范围、自车候选集合、任务代价、控制器和时间预算',
    '普通预测组对所有自车候选使用同一组对方轨迹',
    '显式博弈组在相同响应假设下增加有限步行动推演',
    '预计答辩时间：________年________月________日。',
):
    assert expected in text, expected
headings = [p.text for p in new.paragraphs if re.match(r'^(?:[一二三四五六七八九] |[2-4]\.[1-6] )', p.text)]
old_headings = [p.text for p in old.paragraphs if re.match(r'^(?:[一二三四五六七八九] |[2-4]\.[1-6] )', p.text)]
assert headings == old_headings

expected_files = [
    ('04_自车动作与行人响应_论文风格', '08_自车动作与行人响应'),
    ('03_预研原型软件结构_论文风格', '09_预研原型软件结构'),
]
for shape, (original, delivered) in zip(new.inline_shapes, expected_files):
    assert shape._inline.docPr.get('descr')
    rid = shape._inline.xpath('.//a:blip/@r:embed')[0]
    embedded = new.part.related_parts[rid].blob
    png = batch / 'figures' / (original + '.png')
    svg = batch / 'figures' / (original + '.svg')
    assert sha256(embedded).digest() == sha256(png.read_bytes()).digest()
    etree.parse(str(svg))
    for ext in ('.png', '.svg'):
        assert (root / 'documents/figures' / (delivered + ext)).read_bytes() == (batch / 'figures' / (original + ext)).read_bytes()

with ZipFile(old_path) as original, ZipFile(new_path) as archive:
    assert archive.testzip() is None
    assert set(original.namelist()).issubset(archive.namelist())
    for name in ('word/styles.xml', '_rels/.rels'):
        assert etree.tostring(etree.fromstring(original.read(name)), method='c14n') == etree.tostring(etree.fromstring(archive.read(name)), method='c14n')
print('Verified 2 figures, 19 references, unchanged cover and section order, and comparison conditions.')
