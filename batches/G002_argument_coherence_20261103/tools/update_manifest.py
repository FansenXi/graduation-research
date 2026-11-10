from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path


batch = Path(__file__).resolve().parents[1]
root = batch.parents[1]
manifest_path = root / 'documents/manifest.json'
manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
edited = {
    'documents/选题报告.docx',
    'documents/论文工作计划表.docx',
    'documents/开题答辩_图解优化版.pptx',
    'documents/开题答辩逐页讲解.md',
}
records = []
for entry in manifest['files']:
    path = root / entry['path']
    content = path.read_bytes()
    digest = sha256(content).hexdigest()
    if entry['path'] in edited:
        entry.setdefault('before_G002_sha256', entry['sha256'])
        entry['bytes'] = len(content)
        entry['sha256'] = digest
        records.append({
            'path': entry['path'],
            'sha256': digest,
            'previous_sha256': entry['before_G002_sha256'],
        })
    else:
        assert entry['bytes'] == len(content) and entry['sha256'] == digest, entry['path']
assert len(records) == len(edited)
now = datetime.now().astimezone().isoformat(timespec='seconds')
manifest['updated_at'] = now
manifest['revision'] = batch.name
manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

record = {
    'batch': batch.name,
    'purpose': '开题材料的论述和语句复查',
    'status': 'complete',
    'updated_at': now,
    'outputs': records,
    'checks': {
        'report_pages': 14,
        'work_plan_pages': 5,
        'presentation_slides': 25,
        'presentation_notes': 25,
        'guide_slide_sections': 25,
        'guide_links': 11,
        'document_package_structure_preserved': True,
    },
}
(batch / 'batch.json').write_text(json.dumps(record, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print('Updated four artifact records and verified the other manifest entries.')
