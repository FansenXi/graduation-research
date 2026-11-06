"""Verify the frozen B067 release and repeat the CPU-only checks."""
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]


def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def read(path): return json.loads(path.read_text(encoding='utf-8'))


def main():
    checks=[]
    def check(name,ok):
        if not ok:raise AssertionError(name)
        checks.append(name)
    m=read(BATCH/'records/release_manifest.json');archive=BATCH/m['archive'];payload=archive.read_bytes()
    check('archive_hash',hashlib.sha256(payload).hexdigest()==m['sha256'])
    expected={x['path']:x for x in m['files']}
    check('source_count',len(expected)==m['file_count']==49)
    with tarfile.open(fileobj=io.BytesIO(payload),mode='r:gz') as tar:
        check('archive_file_list',set(tar.getnames())==set(expected) and len(tar.getnames())==len(expected))
        for entry in tar:
            data=tar.extractfile(entry).read();original=(BATCH/'release'/entry.name).read_bytes()
            check('source:'+entry.name,len(data)==expected[entry.name]['bytes'] and data==original
                  and hashlib.sha256(data).hexdigest()==expected[entry.name]['sha256'])
    protocol=read(BATCH/'release/configs/three_arm.json')
    check('one_condition_three_arms',protocol['expected_episodes']==3 and len(protocol['initial_variants'])==len(protocol['npc_styles'])==1)
    check('physical_gpu',read(BATCH/'release/configs/server169_b067.json')['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487')
    arch=subprocess.check_output(['git','show','06cb06f:batches/B067_n08_simlingo_auxiliary_20261103/architecture.md'],cwd=ROOT)
    check('architecture_commit',arch==(BATCH/'architecture.md').read_bytes()==(BATCH/'release/architecture.md').read_bytes())
    env=os.environ.copy();env['PYTHONDONTWRITEBYTECODE']='1'
    tests=subprocess.run([sys.executable,'-m','unittest','discover','-s',str(BATCH/'tools'),'-p','test_*.py','-v'],
                         cwd=ROOT,text=True,capture_output=True,encoding='utf-8',env=env)
    (BATCH/'records/unit_tests.txt').write_text(tests.stdout+tests.stderr,encoding='utf-8')
    check('eight_tests',tests.returncode==0 and 'Ran 8 tests' in tests.stderr)
    replay=subprocess.run([sys.executable,str(BATCH/'tools/offline_preflight.py')],cwd=ROOT,text=True,
                          capture_output=True,encoding='utf-8',env=env)
    check('offline_replay',replay.returncode==0)
    res=read(BATCH/'results/offline_preflight.json')
    check('real_state_replay',res['queries']==res['three_way_candidate_and_cost_equality']==49 and res['native_control_routing_checks']==193)
    fake=read(BATCH/'results/fake_episode_preflight.json')
    check('fake_three_groups',fake['status']=='passed' and len(fake['groups'])==3 and fake['native_missing_proposal_continued'])
    check('fake_missing_pi_faults',len(fake['pi_missing_proposal_faults'])==2)
    out={'schema':'n08.simlingo_auxiliary.release_verification.v1','status':'passed','checks_passed':len(checks),
         'source_archive_sha256':m['sha256'],'files_verified':len(expected),'unit_tests':8,
         'offline_queries':res['queries'],'fake_backend_groups':len(fake['groups']),
         'run_scope':'CPU and fake backend only; no physical outcome is asserted',
         'checks':checks,'tests_log':'records/unit_tests.txt'}
    (BATCH/'records/preflight.json').write_text(json.dumps(out,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({k:out[k] for k in ('status','checks_passed','files_verified','unit_tests','offline_queries','fake_backend_groups')}))


if __name__=='__main__':main()
