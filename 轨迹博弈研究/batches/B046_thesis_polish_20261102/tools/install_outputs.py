from pathlib import Path
from hashlib import sha256
from datetime import datetime,timezone,timedelta
import json,shutil
root=Path(__file__).resolve().parents[3]
batch=root/'batches/B046_thesis_polish_20261102'
outputs={}
for name in ['选题报告.docx','论文工作计划表.docx','开题答辩_图解优化版.pptx']:
    outputs[root/'documents'/name]=batch/'work/docx_draft'/name
for source in (batch/'work/figures').glob('*.svg'):
    scope='plans' if source.stem.endswith('_v2') else 'documents'
    outputs[root/scope/'figures'/source.name]=source
    if scope=='plans':outputs[root/scope/'figures'/(source.stem+'.png')]=batch/'qa/figures'/(source.stem+'.png')
for target,source in outputs.items():
    assert source.is_file(),source
    shutil.copy2(source,target)
    assert sha256(target.read_bytes()).digest()==sha256(source.read_bytes()).digest()
manifest_path=root/'documents/manifest.json'
manifest=json.loads((batch/'backup/documents/manifest.json').read_text('utf-8-sig'))
manifest['updated_at']=datetime.now(timezone(timedelta(hours=8))).isoformat(timespec='seconds')
manifest['revision']='B046_thesis_polish_20261102'
for entry in manifest['files']:
    f=root/entry['path']
    entry['previous_sha256']=entry['sha256']
    entry['bytes']=f.stat().st_size
    entry['sha256']=sha256(f.read_bytes()).hexdigest()
manifest_path.write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
receipt=[]
for target in sorted(outputs,key=str):
    receipt.append({'path':target.relative_to(root).as_posix(),'bytes':target.stat().st_size,'sha256':sha256(target.read_bytes()).hexdigest()})
receipt.append({'path':'documents/manifest.json','bytes':manifest_path.stat().st_size,'sha256':sha256(manifest_path.read_bytes()).hexdigest()})
(batch/'records/after_manifest.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print('Installed and verified',len(outputs),'outputs and updated documents manifest')
