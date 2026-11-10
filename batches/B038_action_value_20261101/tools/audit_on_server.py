"""Audit an independent-NPC physical run using the existing CPU-only runtime."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from collect_run import SSH_OPTIONS


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run-id', required=True); parser.add_argument('--tag', required=True)
    args = parser.parse_args()
    assert all(re.fullmatch('[A-Za-z0-9_-]{1,80}', value) for value in [args.run_id, args.tag])
    cfg = read(BATCH/'configs/server169.json'); remote = cfg['remote_root']; server = cfg['server']
    assert server == '10.128.131.169' and cfg['gpu_index'] == 4
    manifest = BATCH/'records/receipts'/args.run_id/'raw_manifest.json'
    assert manifest.is_file(), 'Collect and verify the terminal run first'
    target = BATCH/'results'/args.tag; assert not target.exists()
    inputs = [(BATCH/'tools/audit_independent_game.py', 'tools/audit_independent_game.py'),
              (ROOT/'tools/verify_numbers.py', 'tools/verify_numbers.py'),
              (manifest, 'records/receipts/'+args.run_id+'/raw_manifest.json')]
    inputs += [(BATCH/'records'/name, 'records/'+name) for name in ['import_preflight.json', 'proposal_config.json', 'copied_sources.json']]
    header = 'CFG='+repr(cfg)+'\nRUN='+repr(args.run_id)+'\nTAG='+repr(args.tag)+'\n'
    setup = header+'''from pathlib import Path
import json
r=Path(CFG['remote_root']);assert json.loads((r/'runs'/RUN/'status.json').read_text())['stage']=='passed'
(r/'analysis').mkdir(exist_ok=True)
assert not (r/'analysis'/TAG).exists(), 'A previous analysis exists; inspect it before another audit'
(r/'records/receipts'/RUN).mkdir(parents=True,exist_ok=True)
'''
    subprocess.run(['ssh', *SSH_OPTIONS, server, 'python3', '-'], input=setup, text=True, check=True, timeout=30)
    for source, name in inputs:
        subprocess.run(['scp', *SSH_OPTIONS, str(source), server+':'+remote+'/'+name], check=True, timeout=60)
    script = header+'INPUTS='+repr({name: sha(source) for source, name in inputs})+'\n'+'''from pathlib import Path
import hashlib,json,subprocess,time
r=Path(CFG['remote_root'])
for name,value in INPUTS.items():assert hashlib.sha256((r/name).read_bytes()).hexdigest()==value
cmd=['docker','exec','-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1','-e','OMP_NUM_THREADS='+str(CFG['cpu_threads']),CFG['client_container'],str(Path(CFG['resources_root'])/'env/bin/python'),str(r/'tools/audit_independent_game.py'),'--run',str(r/'runs'/RUN),'--out',str(r/'analysis'/TAG)]
started=time.time();result=subprocess.run(cmd,capture_output=True,text=True,timeout=240)
proof={'command':cmd,'CPU_only':True,'input_sha256':INPUTS,'started_unix':started,'ended_unix':time.time(),'exit_code':result.returncode,'stdout':result.stdout,'stderr':result.stderr}
(r/'analysis').mkdir(exist_ok=True)
(r/'analysis'/(TAG+'.execution.json')).write_text(json.dumps(proof,indent=2))
print(result.stdout);assert result.returncode==0,result.stderr
'''
    subprocess.run(['ssh', *SSH_OPTIONS, server, 'python3', '-'], input=script, text=True, check=True, timeout=270)
    target.mkdir()
    for source, name in [(remote+'/analysis/'+args.tag+'/independent_game_audit.json', 'independent_game_audit.json'),
                         (remote+'/analysis/'+args.tag+'.execution.json', 'execution.json')]:
        subprocess.run(['scp', *SSH_OPTIONS, server+':'+source, str(target/name)], check=True, timeout=60)
    proof = read(target/'execution.json'); audit = read(target/'independent_game_audit.json')
    assert proof['exit_code'] == 0 and audit['status'] == 'passed'
    assert audit['analysis_script_sha256'] == sha(BATCH/'tools/audit_independent_game.py')
    assert audit['raw_manifest_sha256'] == sha(manifest)
    assert proof['input_sha256'] == {name: sha(source) for source, name in inputs}
    print(json.dumps({'status': 'passed', 'run_id': args.run_id, 'audit': str(target/'independent_game_audit.json')}))


if __name__ == '__main__':
    main()
