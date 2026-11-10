from pathlib import Path
from datetime import datetime
import hashlib, json, os, shutil

project=Path(r'D:/Grad/轨迹博弈研究')
root=project/'batches/G007_mathematical_model_20261105'
manifest_path=project/'documents/manifest.json'
names=['选题报告.docx','开题答辩_图解优化版.pptx','开题答辩逐页讲解.md']

def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()

manifest=json.loads(manifest_path.read_text(encoding='utf-8-sig'))
records={x['path']:x for x in manifest['files']}
for name in names:
    current=project/'documents'/name
    backup=root/'backup'/name
    record=records['documents/'+name]
    if sha(current)!=sha(backup) or record['sha256']!=sha(current):
        raise RuntimeError(f'交付前文件已变化，请核对：{current}')

for name in names:
    current=project/'documents'/name
    result=root/'output'/name
    record=records['documents/'+name]
    record['before_G007_sha256']=sha(current)
    record['sha256']=sha(result)
    record['bytes']=result.stat().st_size
    temp=current.with_name(current.stem+'.delivery-tmp'+current.suffix)
    shutil.copyfile(result,temp)
    os.replace(temp,current)

manifest['updated_at']=datetime.now().astimezone().isoformat(timespec='seconds')
manifest['revision']='G007_mathematical_model_20261105'
temp_manifest=manifest_path.with_name('manifest.delivery-tmp.json')
temp_manifest.write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
os.replace(temp_manifest,manifest_path)
print(json.dumps({name:sha(project/'documents'/name) for name in names},ensure_ascii=False))
