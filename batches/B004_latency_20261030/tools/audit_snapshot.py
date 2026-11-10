"""Audit completed physical pilot cases exported before the whole run finishes."""
from pathlib import Path
import argparse
import hashlib
import json
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--snapshot',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();root=Path(__file__).resolve().parents[3]
    sys.path[:0]=[str(Path(__file__).parent),str(root/'tools'),str(args.snapshot/'source')]
    import analyze_latency as audit
    from verify_numbers import assert_payload
    receipt=read(args.snapshot/'snapshot_receipt.json')
    for item in receipt['files']:assert sha(args.snapshot/item['path'])==item['sha256']
    cfg=read(args.snapshot/'config.json');assert cfg['gpu_index']==4
    assert cfg['server']=='10.128.131.169'
    assert cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    inference=read(args.snapshot/'inference_gpu_attribution.json')['records'];renderer=read(args.snapshot/'renderer_gpu_attribution.json')
    assert inference and renderer
    assert all(r['gpu_uuid']==cfg['gpu_uuid'] for r in inference+renderer)
    for name,expected in read(args.snapshot/'source_sha256.json').items():assert sha(args.snapshot/'source'/name)==expected
    history=audit.module('pilot_snapshot_history',args.snapshot/'source/history.py')
    rules=audit.module('pilot_snapshot_rules',args.snapshot/'source/trajectory_game/response_rules.py')
    planner=audit.module('pilot_snapshot_planner',args.snapshot/'source/planning.py')
    cases=[audit.audit_episode(args.snapshot/e['episode_id'],e,history,rules,planner,assert_payload)
        for e in receipt['state']['episodes']]
    result={'checks':{'status':'passed','episodes':len(cases),'frames':sum(c['frames'] for c in cases),
        'decisions_recomputed':sum(c['decisions_recomputed'] for c in cases),
        'maximum_applied_control_error':max(c['maximum_applied_control_error'] for c in cases),
        'physical_gpu':4},'scope':'completed physical snapshot cases','snapshot_state':receipt['state'],
        'cases':cases,'snapshot_archive_sha256':receipt['sha256'],
        'analysis_script_sha256':sha(Path(__file__)),'shared_auditor_sha256':sha(Path(audit.__file__))}
    args.out.mkdir(parents=True,exist_ok=True)
    (args.out/'physical_snapshot_audit.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    (args.out/'snapshot_receipt.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps(result['checks']))


if __name__=='__main__':main()
