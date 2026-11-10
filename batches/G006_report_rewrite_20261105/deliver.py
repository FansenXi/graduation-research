from pathlib import Path
from datetime import datetime
import hashlib
import json
import os
import shutil

PROJECT = Path(r'D:/Grad/轨迹博弈研究')
WORK = PROJECT / 'batches/G006_report_rewrite_20261105'
current = PROJECT / 'documents/选题报告.docx'
backup = WORK / 'backup/选题报告.docx'
result = WORK / 'output/选题报告.docx'
manifest_path = PROJECT / 'documents/manifest.json'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


old_sha = sha(backup)
prior_delivery_sha = '0dd399a03093caeaff6f51169a1527ae4ffad4fc348ed06a3e7a256d25b80fdf'
current_sha = sha(current)
if current_sha not in {old_sha, prior_delivery_sha}:
    raise RuntimeError('当前报告自开始后发生变化，请先核对再交付。')
manifest = json.loads(manifest_path.read_text(encoding='utf-8-sig'))
items = [x for x in manifest['files'] if x.get('path') == 'documents/选题报告.docx']
if len(items) != 1 or items[0].get('sha256') != current_sha:
    raise RuntimeError('报告清单与原文件不一致。')
new_sha = sha(result)
record = items[0]
record.setdefault('before_G006_sha256', old_sha)
record['sha256'] = new_sha
record['bytes'] = result.stat().st_size
manifest['updated_at'] = datetime.now().astimezone().isoformat(timespec='seconds')
manifest['revision'] = 'G006_report_rewrite_20261105'
temporary_report = current.with_name('选题报告.delivery-tmp.docx')
temporary_manifest = manifest_path.with_name('manifest.delivery-tmp.json')
shutil.copyfile(result, temporary_report)
temporary_manifest.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
os.replace(temporary_report, current)
os.replace(temporary_manifest, manifest_path)
if sha(current) != new_sha:
    raise RuntimeError('交付文件校验失败。')
print(json.dumps({'report_sha256': new_sha, 'bytes': current.stat().st_size}, ensure_ascii=False))
