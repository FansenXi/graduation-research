"""Check a frozen rerun package in an independent server169 CPU staging directory."""
from pathlib import Path, PurePosixPath
import argparse
import hashlib
import json
import subprocess

from collect_run import SSH_OPTIONS


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--receipt', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    receipt = json.loads(args.receipt.read_text('utf-8'))
    remote = PurePosixPath(receipt['remote_root'])
    assert remote.parent == PurePosixPath('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/reproductions')
    assert remote.name == receipt['name']
    package = Path(receipt['archive'])
    assert hashlib.sha256(package.read_bytes()).hexdigest() == receipt['archive_sha256']
    spec = {k: receipt[k] for k in ['name', 'remote_root', 'files', 'archive_sha256', 'origin_run']}
    spec['config_relative'] = receipt.get('config_relative','configs/server169.json')
    spec['protocol_relative'] = receipt.get('protocol_relative','configs/protocol.json')
    header = 'SPEC=' + repr(spec) + '\n'
    server = '10.128.131.169'
    script = header + '''from pathlib import Path
root=Path(SPEC['remote_root'])
assert root.parent==Path('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/reproductions')
root.mkdir(exist_ok=True)
assert not list((root/'runs').glob('*')) and not list((root/'records/jobs').glob('*'))
'''
    subprocess.run(['ssh', *SSH_OPTIONS, server, 'python3', '-'], input=script, text=True, check=True)
    subprocess.run(['scp', *SSH_OPTIONS, str(package), server + ':' + str(remote / 'source.tar.gz')], check=True)
    script = header + '''from pathlib import Path
import ast,datetime,hashlib,json,subprocess,tarfile
root=Path(SPEC['remote_root']);package=root/'source.tar.gz'
assert not list((root/'runs').glob('*')) and not list((root/'records/jobs').glob('*'))
assert hashlib.sha256(package.read_bytes()).hexdigest()==SPEC['archive_sha256']
with tarfile.open(package) as tar:
 assert set(tar.getnames())==set(SPEC['files'])
 for member in tar.getmembers():
  target=root/member.name;expected=SPEC['files'][member.name]
  assert member.isfile() and target.resolve().is_relative_to(root) and target.suffix in ['.py','.json']
  content=tar.extractfile(member).read()
  assert len(content)==expected['bytes'] and hashlib.sha256(content).hexdigest()==expected['sha256']
  if target.exists():assert target.read_bytes()==content,'Staged source changed: '+member.name
  else:target.parent.mkdir(exist_ok=True,parents=True);target.write_bytes(content)
  if target.suffix=='.py':ast.parse(content.decode('utf-8'))
cfg=json.loads((root/SPEC['config_relative']).read_text())
assert cfg['server']=='10.128.131.169' and cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
assert cfg['remote_root']==str(root) and cfg['baseline_protocol_path']==str(root/SPEC['protocol_relative'])
assert cfg['baseline_protocol']==json.loads((root/SPEC['protocol_relative']).read_text())
container=cfg['client_container'];inspect=json.loads(subprocess.check_output(['docker','inspect',container],text=True))[0]
assert inspect['HostConfig']['DeviceRequests'][0]['DeviceIDs']==[cfg['gpu_uuid']]
roots={k:cfg[k] for k in ['resources_root','carla_root','carla_python','host_runtime_libs']}
assert all(Path(v).exists() for v in roots.values())
python=str(Path(cfg['resources_root'])/'env/bin/python');checks=[]
for name in ['launch.py',cfg['client_script']]:
 command=['docker','exec','-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1',container,python,str(root/name),'--help']
 result=subprocess.run(command,capture_output=True,text=True,timeout=60)
 assert result.returncode==0 and 'usage:' in result.stdout,(name,result.stderr)
 checks.append({'script':name,'returncode':result.returncode,'usage_present':True,'output_sha256':hashlib.sha256(result.stdout.encode()).hexdigest()})
receipt={'status':'passed','checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
 'origin_run':SPEC['origin_run'],'remote_root':str(root),'archive_sha256':SPEC['archive_sha256'],
 'files_checked':len(SPEC['files']),'source_files':sum(name.endswith('.py') for name in SPEC['files']),
 'checks':checks,'resource_roots':roots,'gpu_uuid':cfg['gpu_uuid'],'container':container,
 'execution':'CPU byte, syntax, resource-path and --help checks; CUDA_VISIBLE_DEVICES empty',
 'model_inference_executed':False,'physics_executed':False}
(root/'preflight.json').write_text(json.dumps(receipt,indent=2)+'\\n')
print(json.dumps(receipt))
'''
    result = subprocess.run(['ssh', *SSH_OPTIONS, server, 'python3', '-'], input=script,
                            text=True, encoding='utf-8', capture_output=True, timeout=180)
    if result.returncode:
        raise RuntimeError('Remote CPU preflight failed:\n' + result.stderr[-5000:])
    proof = json.loads(result.stdout)
    proof.update(reproduction_receipt_sha256=hashlib.sha256(args.receipt.read_bytes()).hexdigest(),
                 preflight_script_sha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest())
    args.out.parent.mkdir(parents=True, exist_ok=True)
    if args.out.exists():
        raise ValueError('Use a new local preflight output path')
    args.out.write_text(json.dumps(proof, ensure_ascii=False, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: proof[k] for k in ['status', 'origin_run', 'remote_root', 'files_checked', 'source_files', 'checks']}))


if __name__ == '__main__':
    main()
