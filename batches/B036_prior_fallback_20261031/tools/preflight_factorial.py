"""Upload an immutable four-method release and verify frozen CPU model integration."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from collect_run import SSH_OPTIONS


def read(path): return json.loads(path.read_text(encoding='utf8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    cfg = read(BATCH/'configs/server169.json'); manifest = read(BATCH/'work/source_manifest.json')
    package, fixtures = BATCH/'work/source.tar.gz', BATCH/'work/runtime_fixtures.json'
    assert sha(package) == manifest['sha256']
    for item in manifest['files']:
        file = ROOT/'src'/item['path'] if item['path'].startswith('trajectory_game/') else BATCH/item['path']
        assert sha(file) == item['sha256']
    required = {'configs/server169.json', 'configs/factorial16.json', 'configs/evaluation_v1.json',
                'configs/factor_analysis_v1.json', 'motion_prior_selection.json', 'motion_prior_protocol.json'}
    assert required <= set(cfg['source_files'])
    inputs = [(package, 'mixed-source.tar.gz'), (fixtures, 'records/runtime_fixtures.json'),
              (BATCH/'tools/check_factorial.py', 'tools/check_factorial.py'),
              (BATCH/'tools/audit_learned_game.py', 'tools/audit_learned_game.py'),
              (ROOT/'tools/verify_numbers.py', 'tools/verify_numbers.py')]
    inputs += [(BATCH/'records'/n, 'records/'+n) for n in ['integration_checks.json', 'proposal_config.json']]
    header = 'CFG='+repr(cfg)+'\nEXPECTED='+repr(manifest)+'\nINPUTS='+repr({n: sha(p) for p, n in inputs})+'\n'
    remote, server = cfg['remote_root'], cfg['server']
    setup = header+'''from pathlib import Path
import json
r=Path(CFG['remote_root']);assert r.parent==Path('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/batches')
r.mkdir(exist_ok=True);assert not list((r/'runs').glob('*')) and not list((r/'records/jobs').glob('*'))
recover=(r/'preflight.json').exists()
if recover:
 p=json.loads((r/'preflight.json').read_text());assert p['status']=='passed' and p['source_package_sha256']==EXPECTED['sha256'] and p['input_sha256']==INPUTS
else:
 for name in ['tools','records','analysis']:(r/name).mkdir(exist_ok=True)
print(json.dumps({'recover_completed':recover}))
'''
    result = subprocess.run(['ssh', *SSH_OPTIONS, server, 'python3', '-'], input=setup, text=True, capture_output=True, check=True, timeout=30)
    recover = json.loads(result.stdout)['recover_completed']
    if not recover:
        for source, name in inputs:
            subprocess.run(['scp', *SSH_OPTIONS, str(source), server+':'+remote+'/'+name], check=True, timeout=60)
        script = header+'''from pathlib import Path
import datetime,hashlib,json,subprocess,tarfile,time
r=Path(CFG['remote_root'])
for name,digest in INPUTS.items():assert hashlib.sha256((r/name).read_bytes()).hexdigest()==digest
with tarfile.open(r/'mixed-source.tar.gz') as tar:
 names=tar.getnames();assert len(names)==len(set(names))
 for member in tar.getmembers():assert member.isfile() and (r/member.name).resolve().is_relative_to(r)
 tar.extractall(r)
for item in EXPECTED['files']:assert hashlib.sha256((r/item['path']).read_bytes()).hexdigest()==item['sha256']
assert CFG['server']=='10.128.131.169' and CFG['gpu_index']==4 and CFG['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
container=json.loads(subprocess.check_output(['docker','inspect',CFG['client_container']],text=True))[0]
assert container['HostConfig']['DeviceRequests'][0]['DeviceIDs']==[CFG['gpu_uuid']]
base=['docker','exec','-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1','-e','OMP_NUM_THREADS='+str(CFG['cpu_threads']),CFG['client_container'],str(Path(CFG['resources_root'])/'env/bin/python')]
checks=[]
for name in ['launch.py','method_loop.py','tools/audit_learned_game.py']:
 result=subprocess.run(base+[str(r/name),'--help'],text=True,capture_output=True,timeout=45);assert result.returncode==0,result.stderr
 checks.append({'script':name,'returncode':0})
command=base+[str(r/'tools/check_factorial.py'),'--root',str(r),'--fixtures',str(r/'records/runtime_fixtures.json'),'--real-models','--out',str(r/'analysis/factorial_CPU_v1.json')]
start=time.time();result=subprocess.run(command,text=True,capture_output=True,timeout=180)
execution={'CPU_only':True,'command':command,'input_sha256':INPUTS,'started_unix':start,'ended_unix':time.time(),'returncode':result.returncode,'stdout':result.stdout,'stderr':result.stderr}
(r/'analysis/factorial_CPU_v1.execution.json').write_text(json.dumps(execution,indent=2))
print(result.stdout);assert result.returncode==0,result.stderr
proof=json.loads((r/'analysis/factorial_CPU_v1.json').read_text())
assert proof['status']=='passed' and proof['actual_model_queries_including_legacy_reference']==1590 and proof['legacy_fallback_equivalence_queries']==318 and proof['independent_prior_reference_queries']==253
receipt={'status':'passed','checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'execution':'1590 frozen CPU model queries; CUDA_VISIBLE_DEVICES empty; no world connection','checks':checks,'source_package_sha256':EXPECTED['sha256'],'source_files':{x['path']:x['sha256'] for x in EXPECTED['files']},'input_sha256':INPUTS,'CPU_integration_sha256':hashlib.sha256((r/'analysis/factorial_CPU_v1.json').read_bytes()).hexdigest()}
(r/'preflight.json').write_text(json.dumps(receipt,indent=2));print(json.dumps({'status':'passed','files':len(EXPECTED['files']),'actual_CPU_model_queries':1590}))
'''
        subprocess.run(['ssh', *SSH_OPTIONS, server, 'python3', '-'], input=script, text=True, check=True, timeout=270)
    for source, name in [('preflight.json', 'import_preflight.json'), ('analysis/factorial_CPU_v1.json', 'installed_factorial_checks.json'),
                         ('analysis/factorial_CPU_v1.execution.json', 'installed_factorial_execution.json')]:
        subprocess.run(['scp', *SSH_OPTIONS, server+':'+remote+'/'+source, str(BATCH/'records'/name)], check=True, timeout=45)
    proof = read(BATCH/'records/import_preflight.json')
    assert proof['source_package_sha256'] == manifest['sha256'] and proof['source_files'] == {x['path']: x['sha256'] for x in manifest['files']}
    assert proof['input_sha256'] == {n: sha(p) for p, n in inputs}
    print(json.dumps({'status': 'CPU_factorial_preflight_verified', 'files': len(manifest['files']), 'recovered': recover}))


if __name__ == '__main__': main()
