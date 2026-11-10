from pathlib import Path
import json

root=Path('D:/Grad/轨迹博弈研究/batches/G008_github_code_sync_20261106')
stage=json.loads((root/'work/staging_manifest.json').read_text(encoding='utf-8'))
blobs=json.loads((root/'work/expected_blob_sha1.json').read_text(encoding='ascii'))
records={}
for path,info in stage['files'].items():
    records[path]={'bytes':info['bytes'],'sha256':info['sha256'],'git_blob_sha1':blobs[path],'origin':info['origin']}
out={'github_commit':'bdc3f3314b155e4f43203f3a96c0866e36de4b54',
     'trajectory_git_head':stage['trajectory_git_head'],'pedestrian_git_head':stage['pedestrian_git_head'],
     'counts':stage['counts'],'excluded_large_files':stage['excluded_large_files'],
     'excluded_recorded_cases':stage['excluded_recorded_cases'],'files':records}
(root/'records/source_manifest.json').write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print('recorded',len(records),'file hashes')
