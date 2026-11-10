"""Upload the frozen pilot package and check CPU entry points on the GPU4 container."""
from pathlib import Path
import json
import subprocess
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
from collect_run import SSH_OPTIONS


def main():
    cfg = json.loads((BATCH / 'configs/server169.json').read_text('utf-8'))
    manifest = json.loads((BATCH / 'work/source_manifest.json').read_text('utf-8'))
    remote, server = cfg['remote_root'], cfg['server']
    header = f'ROOT={remote!r}\nCONTAINER={cfg["client_container"]!r}\nEXPECTED={manifest!r}\n'
    prepare = header + '''from pathlib import Path
root=Path(ROOT)
assert root.parent==Path('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/batches')
root.mkdir(exist_ok=True)
assert not list((root/'runs').glob('*')) and not list((root/'records/jobs').glob('*'))
'''
    subprocess.run(['ssh', *SSH_OPTIONS, server, 'python3', '-'], input=prepare, text=True, check=True)
    subprocess.run(['scp', *SSH_OPTIONS, str(BATCH / 'work/source.tar.gz'), server + ':' + remote + '/following-source.tar.gz'], check=True)
    script = header + '''from pathlib import Path
import datetime,hashlib,json,subprocess,tarfile
root=Path(ROOT);package=root/'following-source.tar.gz'
assert hashlib.sha256(package.read_bytes()).hexdigest()==EXPECTED['sha256']
assert not list((root/'runs').glob('*')) and not list((root/'records/jobs').glob('*'))
with tarfile.open(package) as tar:
 for member in tar.getmembers():
  assert member.isfile() and (root/member.name).resolve().is_relative_to(root) and Path(member.name).suffix in ['.py','.json']
 tar.extractall(root)
for item in EXPECTED['files']:assert hashlib.sha256((root/item['path']).read_bytes()).hexdigest()==item['sha256']
cfg=json.loads((root/'configs/server169.json').read_text())
assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487' and not cfg['capture_inference_gpu']
inspect=json.loads(subprocess.check_output(['docker','inspect',CONTAINER],text=True))[0]
assert inspect['HostConfig']['DeviceRequests'][0]['DeviceIDs']==[cfg['gpu_uuid']]
prefix=['docker','exec','-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1',CONTAINER,str(Path(cfg['resources_root'])/'env/bin/python')]
checks=[]
for name in ['launch.py','closed_loop.py']:
 result=subprocess.run(prefix+[str(root/name),'--help'],capture_output=True,text=True,timeout=45)
 assert result.returncode==0,result.stderr
 checks.append({'script':name,'returncode':result.returncode})
code="import sys,json;sys.path.insert(0,"+repr(str(root))+");from planning_bridge import Controller,validate_planning_protocol;from joint_prediction import Actor;from types import SimpleNamespace;ps=[json.load(open("+repr(str(root/'configs'))+"+'/'+n)) for n in ['baseline6.json','following6.json']];[validate_planning_protocol(p,.05) for p in ps];actors=(Actor('ego','vehicle',8.,0.,2.,0.,2.4,1.),Actor('merger','vehicle',20.,0.,2.7,0.,2.4,1.),Actor('crosser','bicycle',26.,4.,0.,0.,.3,.9));cs=[Controller(p['planning'],m,.05,2.,3.) for p in ps for m in p['methods']];[(c.advance(SimpleNamespace(time_s=i*.05,actors=actors),i,100+i)) for i in range(45) for c in cs];print('Two six-episode grids and six controllers with fixed/following candidates passed')"
result=subprocess.run(prefix+['-c',code],capture_output=True,text=True,timeout=45)
assert result.returncode==0,result.stderr
receipt={'status':'passed','checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
 'execution':'CPU entry points and controller calls; CUDA_VISIBLE_DEVICES empty',
 'checks':checks,'planning':result.stdout.strip(),'source_package_sha256':EXPECTED['sha256'],
 'source_files':{v['path']:v['sha256'] for v in EXPECTED['files']}}
(root/'preflight.json').write_text(json.dumps(receipt,indent=2))
print(json.dumps({'status':'passed','files':len(EXPECTED['files']),'planning':receipt['planning']}))
'''
    subprocess.run(['ssh', *SSH_OPTIONS, server, 'python3', '-'], input=script, text=True, check=True)
    receipt_path = BATCH / 'records/import_preflight.json'
    subprocess.run(['scp', *SSH_OPTIONS, server + ':' + remote + '/preflight.json', str(receipt_path)], check=True)
    receipt = json.loads(receipt_path.read_text('utf-8'))
    assert receipt['source_package_sha256'] == manifest['sha256']
    assert receipt['source_files'] == {v['path']: v['sha256'] for v in manifest['files']}
    print('All frozen pilot package hashes match')


if __name__ == '__main__':
    main()
