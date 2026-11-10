"""Collect finished-run evidence, role images and sample ego frames over SSH."""
import argparse
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import tarfile

BATCH=Path(__file__).resolve().parent
(BATCH/'results').mkdir(exist_ok=True)
parser=argparse.ArgumentParser()
parser.add_argument('--run-id',required=True)
args=parser.parse_args()
job=json.loads((BATCH/'records'/f'dispatch_{args.run_id}.json').read_bytes())
remote=f'JOB={job!r}\n'+r'''
from pathlib import Path
import hashlib,io,json,subprocess,sys,tarfile
root=Path(JOB['remote_root'])
run=root/'runs'/JOB['run_id']
status=json.loads((run/'status.json').read_bytes())
assert status['stage'] in ('passed','failed'),status
assert (run/'cleanup.log').is_file(),'cleanup not finished'
cleanup=json.loads((run/'cleanup.log').read_bytes())
assert not cleanup['remaining'],cleanup
if status['stage']=='passed' and not (run/'audit.json').exists():
 result=subprocess.run(['python3',str(run/'source/audit.py'),'--run',str(run),'--out',str(run/'audit.json')],capture_output=True,text=True)
 (run/'audit.log').write_text(result.stdout+result.stderr)
 assert result.returncode==0,result.stderr
selected=set()
for path in run.rglob('*'):
 if not path.is_file() or path.is_symlink():continue
 relative=path.relative_to(run)
 if relative.parts[0] in ('source','home'):continue
 if path.suffix in ('.json','.jsonl','.log','.txt'):
  selected.add(path)
 if path.suffix=='.png' and 'ped_01' in path.parts and status['stage']=='passed':
  selected.add(path)
for directory in run.glob('cases/*/*/model_inputs/ego'):
 frames=sorted(directory.glob('*.png'))
 selected.update(frames[::max(1,len(frames)-1)])
for directory in run.glob('cases/*/*/model_inputs/ped_01'):
 frames=sorted(directory.glob('*.png'))
 if frames:selected.update((frames[0],frames[-1]))
manifest={p.relative_to(run).as_posix():{'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}
          for p in sorted(selected)}
gpu=subprocess.check_output(['nvidia-smi','-i',JOB['gpu_uuid'],'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader'],text=True)
receipt={'run_id':JOB['run_id'],'remote_run':str(run),'terminal_status':status['stage'],'gpu4_after':gpu,
         'cleanup':cleanup,'files':manifest,'ego_images':'Complete inputs and videos remain at remote_run; local copy includes the first and last ego inputs.'}
data=json.dumps(receipt,indent=2).encode()
with tarfile.open(fileobj=sys.stdout.buffer,mode='w|gz') as tar:
 for path in sorted(selected):tar.add(path,arcname=path.relative_to(run).as_posix(),recursive=False)
 item=tarfile.TarInfo('transfer_receipt.json');item.size=len(data);tar.addfile(item,io.BytesIO(data))
'''
ssh=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
     '-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','desay@10.128.131.169','python3','-']
result=subprocess.run(ssh,input=remote.encode(),capture_output=True,timeout=180)
if result.returncode:
    raise RuntimeError(result.stderr.decode(errors='replace'))
destination=BATCH/'runs'/args.run_id/'raw'
destination.mkdir(parents=True,exist_ok=True)
with tarfile.open(fileobj=io.BytesIO(result.stdout),mode='r:gz') as tar:
    for member in tar:
        file=(destination/member.name).resolve()
        assert member.isfile() and file.is_relative_to(destination.resolve())
        file.parent.mkdir(parents=True,exist_ok=True)
        file.write_bytes(tar.extractfile(member).read())
receipt=json.loads((destination/'transfer_receipt.json').read_bytes())
for name,item in receipt['files'].items():
    data=(destination/name).read_bytes()
    assert len(data)==item['bytes'] and sha256(data).hexdigest()==item['sha256']
sources=json.loads((destination/'source_sha256.json').read_bytes())
assert sources==job['file_hashes']
records=BATCH/'records/receipts'/args.run_id
records.mkdir(parents=True,exist_ok=True)
for name in ('transfer_receipt.json','status.json','renderer_gpu_attribution.json','inference_gpu_attribution.json','source_sha256.json','cleanup.log'):
    file=destination/name
    if file.exists():(records/name).write_bytes(file.read_bytes())
if (destination/'audit.json').exists():(BATCH/'results'/f'{args.run_id}.json').write_bytes((destination/'audit.json').read_bytes())
print(json.dumps({'status':receipt['terminal_status'],'files_verified':len(receipt['files']),
                  'compressed_bytes':len(result.stdout),'gpu4_after':receipt['gpu4_after']}))
