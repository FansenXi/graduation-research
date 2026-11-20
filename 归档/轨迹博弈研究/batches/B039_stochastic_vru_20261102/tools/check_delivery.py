"""Check prototype completion against the recorded artifacts and physical run."""
import argparse,hashlib,json,tarfile
from pathlib import Path
B=Path(__file__).resolve().parents[1]


def read(p):return json.loads(p.read_text('utf8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def main():
    ap=argparse.ArgumentParser();ap.add_argument('--out',type=Path,required=True);a=ap.parse_args();assert not a.out.exists()
    tasks=read(B/'records/tasks.json');assert len(tasks['tasks'])==4 and all(t['status']=='done' for t in tasks['tasks'])
    for t in tasks['tasks']:
        assert t['evidence']
        for rel in t['evidence']:assert (B/rel).is_file()
    run=B/'records/raw/stochastic_VRU_response24_v1';audit_path=B/'results/response24_audit_v1/VRU_audit.json';audit=read(audit_path)
    assert audit['status']=='passed' and audit['episodes']==24 and len(audit['pairs'])==12
    assert audit['policy_sha256']==sha(B/'configs/learned_policy_v2.json')
    assert read(B/'records/response24_release.json')['audit_sha256']==sha(B/'results/pilot4_v3_audit_v1/VRU_audit.json')
    assert read(run/'source_sha256.json')==read(B/'records/raw/stochastic_VRU_pilot4_v3/source_sha256.json')
    export=read(B/'results/training_v2/export_audit.json');assert export['status']=='passed' and export['CPU_only'] and export['actor_parameters']==5764
    assert export['policy_sha256']==audit['policy_sha256'] and export['maximum_probability_difference']<2e-6
    train=read(B/'results/training_v2/receipt.json');assert train['training_source_sha256']==sha(B/'train_policy_v2.py')
    assert train['policy_sha256']==audit['policy_sha256']
    repeated=read(B/'results/physical_repeats_v1/physical_repeats.json');assert repeated['status']=='passed' and len(repeated['cases'])==4
    behavior=read(B/'results/response24_behavior_v1/behavior_summary.json');assert behavior['status']=='passed' and len(behavior['cases'])==24
    figure=B/'results/response24_figures_v1';proof=read(figure/'figure_receipt.json');visual=read(figure/'visual_review.json')
    assert proof['audit_sha256']==sha(audit_path) and visual['status']=='passed'
    for ext,digest in proof['figure_sha256'].items():assert sha(figure/('VRU_pairs.'+ext))==digest
    latest=read(B/'records/jobs/stochastic_VRU_response24_v1.latest.json')
    assert latest['status']['stage']=='passed' and latest['completed']==24 and latest['supervisor_matches'] is False and not latest['active_episodes']
    assert latest['gpu']['gpu_index']==4 and latest['gpu']['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    attribution=read(run/'renderer_gpu_attribution.json')
    assert attribution and all(x['gpu_uuid']==latest['gpu']['gpu_uuid'] for x in attribution)
    package=read(B/'records/reproduction_package.json');preflight=read(B/'records/reproduction_preflight.json')
    assert preflight['status']=='passed' and preflight['archive_sha256']==package['archive_sha256']==sha(Path(package['archive']))
    with tarfile.open(package['archive']) as tar:
        assert len(tar.getnames())==len(package['files'])
        for name,digest in read(run/'source_sha256.json').items():assert hashlib.sha256(tar.extractfile(name).read()).hexdigest()==digest
    result={'status':'passed','tasks_completed':4,'physical_matrix_episodes':24,'paired_groups':12,'physical_outcomes':audit['status_counts'],
        'policy_parameters':5764,'frozen_source_files':len(read(run/'source_sha256.json')),'repeat_cases':4,'GPU_index':4,
        'evidence_sha256':{p.relative_to(B).as_posix():sha(p) for p in [audit_path,B/'results/response24_behavior_v1/behavior_summary.json',
             B/'results/physical_repeats_v1/physical_repeats.json',B/'results/training_v2/export_audit.json',B/'report.md',B/'records/tasks.json']},
        'analysis_source_sha256':sha(Path(__file__))}
    a.out.mkdir(parents=True);(a.out/'delivery_check.json').write_text(json.dumps(result,indent=2)+'\n','utf8');(a.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({k:v for k,v in result.items() if k not in ['evidence_sha256','analysis_source_sha256']}))


if __name__=='__main__':main()
