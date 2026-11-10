import base64
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import tarfile
import argparse
import ast

parser=argparse.ArgumentParser()
parser.add_argument('--run-id',required=True)
parser.add_argument('--config',type=Path)
parser.add_argument('--protocol',type=Path)
args=parser.parse_args()
if not args.run_id or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789_-' for c in args.run_id):
    parser.error('run-id must use lowercase letters, digits, underscores and hyphens')

batch=Path(__file__).resolve().parent
config_path=args.config or batch/'configs/server169.json'
config=json.loads(config_path.read_bytes())
files={name:batch/name for name in config['source_files']}
files['configs/server169.json']=config_path
if args.protocol:files['configs/protocol.json']=args.protocol
files.update({'trajectory_game/'+p.name:p for p in (batch.parents[1]/'src/trajectory_game').glob('*.py')})
for file in files.values():
    if file.suffix=='.py':ast.parse(file.read_text(encoding='utf-8'),filename=str(file))
    if file.suffix=='.json':json.loads(file.read_bytes())
data=io.BytesIO()
hashes={}
with tarfile.open(fileobj=data, mode='w:gz') as tar:
    for name,path in sorted(files.items()):
        raw=path.read_bytes()
        member=tarfile.TarInfo(name);member.size=len(raw)
        tar.addfile(member,io.BytesIO(raw))
        hashes[name]=sha256(raw).hexdigest()
bundle=data.getvalue()
stage=batch/'work'
stage.mkdir(exist_ok=True)
(stage/'source.tar.gz').write_bytes(bundle)
commit=subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip()
header=f'CFG={config!r}\nRUN_ID={args.run_id!r}\nDATA={base64.b64encode(bundle).decode()!r}\nHASHES={hashes!r}\nCOMMIT={commit!r}\nDIGEST={sha256(bundle).hexdigest()!r}\n'
remote=r'''
import base64,fcntl,hashlib,io,json,socket,subprocess,tarfile,time
from pathlib import Path
root=Path(CFG['remote_root'])
run=RUN_ID
gpu='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
assert CFG['gpu_uuid']==gpu and CFG['gpu_index']==4 and CFG['server']=='10.128.131.169'
card=[v.strip() for v in subprocess.check_output(['nvidia-smi','-i',gpu,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'],text=True).split(',')]
assert card==['4',gpu,'0','0'],card
devices=json.loads(subprocess.check_output(['docker','inspect','--format','{{json .HostConfig.DeviceRequests}}',CFG['client_container']],text=True))
assert [id for d in devices for id in d['DeviceIDs']]==[gpu]
with open(CFG['gpu_lock'],'rb') as lock:
 fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 for port in range(CFG['rpc_port'],CFG['rpc_port']+3):
  with socket.socket() as sock:sock.bind(('127.0.0.1',port))
 assert not (root/'runs'/run).exists(),'run-id already exists'
 root.mkdir(parents=True,exist_ok=True)
 data=base64.b64decode(DATA)
 assert hashlib.sha256(data).hexdigest()==DIGEST
 with tarfile.open(fileobj=io.BytesIO(data)) as tar:
  assert {m.name for m in tar.getmembers()}==HASHES.keys()
  for item in tar.getmembers():
   dst=(root/item.name).resolve()
   assert item.isfile() and dst.is_relative_to(root)
   content=tar.extractfile(item).read()
   assert hashlib.sha256(content).hexdigest()==HASHES[item.name]
   dst.parent.mkdir(parents=True,exist_ok=True)
   dst.write_bytes(content)
 (root/'source.tar.gz').write_bytes(data)
logs=root/'logs';logs.mkdir(exist_ok=True)
command=['python3','-m','trajectory_game.launcher','--config','configs/server169.json','--protocol','configs/protocol.json','--run-id',run]
with (logs/f'{run}.supervisor.log').open('xb') as out:
 child=subprocess.Popen(command,cwd=root,stdin=subprocess.DEVNULL,stdout=out,stderr=subprocess.STDOUT,start_new_session=True)
receipt={'server':CFG['server'],'run_id':run,'supervisor_pid':child.pid,'remote_root':str(root),'gpu_index':4,
         'gpu_uuid':gpu,'device_requests':devices,'source_commit':COMMIT,'source_sha256':DIGEST,
         'file_hashes':HASHES,'dispatched_at_unix':time.time()}
jobs=root/'records/jobs';jobs.mkdir(parents=True,exist_ok=True)
(jobs/f'{run}.json').write_text(json.dumps(receipt,indent=2)+'\n')
print(json.dumps(receipt))
'''
command=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
         '-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','desay@10.128.131.169','python3','-']
result=subprocess.run(command,input=(header+remote).encode(),capture_output=True,timeout=65)
if result.returncode:
    print(result.stderr.decode('utf8',errors='replace'))
    raise SystemExit(result.returncode)
receipt=json.loads(result.stdout)
(batch/'records').mkdir(exist_ok=True)
(batch/'records/dispatch.json').write_text(json.dumps(receipt,indent=2)+'\n','utf8',newline='\n')
(batch/'records'/f'dispatch_{args.run_id}.json').write_text(json.dumps(receipt,indent=2)+'\n','utf8',newline='\n')
print({k:receipt[k] for k in ('run_id','supervisor_pid','gpu_index','source_commit','source_sha256')})
