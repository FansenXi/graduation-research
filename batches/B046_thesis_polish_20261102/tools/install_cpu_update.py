from pathlib import Path
from hashlib import sha256
from datetime import datetime,timezone,timedelta
import json,shutil

root=Path(__file__).resolve().parents[3]
batch=root/'batches/B046_thesis_polish_20261102'
draft=batch/'work/cpu_update/input'
checks=json.loads((batch/'records/cpu_update_checks.json').read_text('utf8'))
assert checks['status']=='passed'
names=['选题报告.docx','开题答辩_图解优化版.pptx']
for name in names:
    source=draft/name;target=root/'documents'/name
    assert sha256(source.read_bytes()).hexdigest()==checks['sha256'][name]
    shutil.copy2(source,target)
    assert sha256(target.read_bytes()).hexdigest()==checks['sha256'][name]
manifest_path=root/'documents/manifest.json'
manifest=json.loads(manifest_path.read_text('utf8'))
manifest['updated_at']=datetime.now(timezone(timedelta(hours=8))).isoformat(timespec='seconds')
manifest['revision']='B046_thesis_polish_20261102_cpu_update'
for entry in manifest['files']:
    if Path(entry['path']).name in names:
        target=root/entry['path']
        entry['cpu_update_previous_sha256']=entry['sha256']
        entry['sha256']=sha256(target.read_bytes()).hexdigest()
        entry['bytes']=target.stat().st_size
manifest_path.write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
receipt_path=batch/'records/after_manifest.json'
receipt=json.loads(receipt_path.read_text('utf8'))
for item in receipt:
    target=root/item['path']
    item['bytes']=target.stat().st_size
    item['sha256']=sha256(target.read_bytes()).hexdigest()
receipt_path.write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print('Installed two verified files; document and batch manifests updated.')
