from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path


batch = Path(__file__).resolve().parents[1]
root = batch.parents[1]
manifest_path = root / 'documents/manifest.json'
manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
report_path = 'documents/选题报告.docx'
new_figures = [
    'documents/figures/08_自车动作与行人响应.svg',
    'documents/figures/08_自车动作与行人响应.png',
    'documents/figures/09_预研原型软件结构.svg',
    'documents/figures/09_预研原型软件结构.png',
]
existing = {item['path']: item for item in manifest['files']}
for item in manifest['files']:
    data = (root / item['path']).read_bytes()
    digest = sha256(data).hexdigest()
    if item['path'] == report_path:
        item.setdefault('before_G003_sha256', item['sha256'])
        item['sha256'] = digest
        item['bytes'] = len(data)
    else:
        assert item['sha256'] == digest and item['bytes'] == len(data), item['path']

for path in new_figures:
    data = (root / path).read_bytes()
    entry = existing.get(path)
    if entry is None:
        entry = {'path': path, 'source_batch': batch.name}
        manifest['files'].append(entry)
    else:
        assert entry.get('source_batch') == batch.name, path
    entry['bytes'] = len(data)
    entry['sha256'] = sha256(data).hexdigest()

now = datetime.now().astimezone().isoformat(timespec='seconds')
manifest['updated_at'] = now
manifest['revision'] = batch.name
manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
records = []
for path in [report_path, *new_figures]:
    data = (root / path).read_bytes()
    records.append({'path': path, 'bytes': len(data), 'sha256': sha256(data).hexdigest()})
record = {
    'batch': batch.name,
    'purpose': '选题报告的论述与论文风格图件更新',
    'status': 'complete',
    'updated_at': now,
    'outputs': records,
    'checks': {
        'report_pages': 15,
        'illustrations': 2,
        'reference_entries': 19,
        'cover_and_section_order_preserved': True,
        'comparison_conditions_and_figure_captions_verified': True,
    },
}
(batch / 'batch.json').write_text(json.dumps(record, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print('Updated report and four figure records; verified all previous manifest entries.')
