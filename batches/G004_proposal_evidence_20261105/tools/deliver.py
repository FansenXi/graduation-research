from datetime import datetime
from hashlib import sha256
from pathlib import Path
import json
import shutil

root=Path(r'D:/Grad/轨迹博弈研究')
batch=root/'batches/G004_proposal_evidence_20261105'
mapping={
    '选题报告.docx': '选题报告.docx',
    '开题答辩_图解优化版.pptx': '开题答辩_图解优化版_v9.pptx',
    '开题答辩逐页讲解.md': '开题答辩逐页讲解.md',
}
digest=lambda p: sha256(p.read_bytes()).hexdigest()
for target_name in mapping:
    target=root/'documents'/target_name
    backup=batch/'backup'/target_name
    if digest(target)!=digest(backup):
        raise RuntimeError(f'Deliverable changed since backup: {target_name}')
manifest_path=root/'documents/manifest.json'
manifest=json.loads(manifest_path.read_text(encoding='utf-8'))
by_path={item['path']:item for item in manifest['files']}
for target_name, source_name in mapping.items():
    target=root/'documents'/target_name
    source=batch/'output'/source_name
    old_hash=digest(target)
    shutil.copyfile(source,target)
    item=by_path[f'documents/{target_name}']
    item['before_G004_sha256']=old_hash
    item['sha256']=digest(target)
    item['bytes']=target.stat().st_size
    assert digest(target)==digest(source)
manifest['updated_at']=datetime.now().astimezone().isoformat(timespec='seconds')
manifest['revision']='G004_proposal_evidence_20261105'
manifest_path.write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print('Delivered report, slides and explanation; updated manifest.')
