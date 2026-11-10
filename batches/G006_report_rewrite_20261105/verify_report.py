from pathlib import Path
from zipfile import ZipFile
import hashlib
import json
import re

from docx import Document
from pypdf import PdfReader

ROOT = Path(r'D:/Grad/轨迹博弈研究/batches/G006_report_rewrite_20261105')
REPORT = ROOT / 'output/选题报告.docx'
TEMPLATE = Path(r'D:/UID06604/Downloads/个人选题报告第二版.docx')
TEMPLATE_SHA = '809c60fd778ae268a1a83df46be5ae1bfa7eaddfe4bb078e2b612da8784c4003'
source = (ROOT / 'report_source.md').read_text(encoding='utf-8')
body, reference_text = source.split('# 参考文献', 1)
doc = Document(REPORT)
actual = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
expected = []
for block in (b.strip() for b in source.split('\n\n')):
    if not block or block.startswith('[[TABLE:'):
        continue
    if block.startswith('[[FIG:'):
        expected.append(block.split('|', 1)[1][:-2])
    elif block.startswith('#'):
        expected.append(block.lstrip('#').strip())
    else:
        expected.append(block)

missing_paragraphs = [p[:80] for p in expected if p not in actual]
references = [int(n) for n in re.findall(r'^\[(\d+)\]', reference_text, flags=re.M)]
citations = set()
for raw in re.findall(r'\[([\d,\-]+)\]', body):
    for item in raw.split(','):
        if '-' in item:
            first, last = map(int, item.split('-'))
            citations.update(range(first, last + 1))
        else:
            citations.add(int(item))

bad_words = ['张家威', '刘广灵', '林健武', '量化策略', '量化投资', '实习项目']
residue = []
with ZipFile(REPORT) as z:
    assert z.testzip() is None
    media = [n for n in z.namelist() if n.startswith('word/media/')]
    for n in z.namelist():
        if n.endswith('.xml'):
            content = z.read(n).decode('utf-8', 'replace')
            residue.extend(f'{n}: {text}' for text in bad_words if text in content)

pdf = PdfReader(ROOT / 'qa/proposal-final.pdf')
pages = [' '.join((p.extract_text() or '').split()) for p in pdf.pages]
almost_blank_pages = [i + 1 for i, text in enumerate(pages) if len(text) < 30]
result = {
    'body_hanzi_in_source': sum('\u4e00' <= c <= '\u9fff' for c in body),
    'reference_count': len(references),
    'reference_sequence_correct': references == list(range(1, 28)),
    'uncited_references': sorted(set(references) - citations),
    'citations_without_reference': sorted(citations - set(references)),
    'missing_paragraphs': missing_paragraphs,
    'figures': len(doc.inline_shapes),
    'tables_including_cover': len(doc.tables),
    'sections': len(doc.sections),
    'pdf_pages': len(pages),
    'pages_with_only_header_or_blank': almost_blank_pages,
    'expected_template_blank_page': [2],
    'media_count': len(media),
    'template_unchanged': hashlib.sha256(TEMPLATE.read_bytes()).hexdigest() == TEMPLATE_SHA,
    'unwanted_sample_text': residue,
    'report_sha256': hashlib.sha256(REPORT.read_bytes()).hexdigest(),
}
(ROOT / 'qa/verification.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(result, ensure_ascii=False, indent=2))
assert not missing_paragraphs
assert references == list(range(1, 28))
assert not result['citations_without_reference']
assert not residue and result['template_unchanged']
assert result['figures'] == 3 and result['tables_including_cover'] == 3
assert almost_blank_pages == [2]
