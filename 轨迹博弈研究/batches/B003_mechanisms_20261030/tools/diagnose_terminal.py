"""Reconstruct completed terminal-profile failures from an immutable snapshot."""
from pathlib import Path
from dataclasses import asdict
import argparse
import hashlib
import importlib.util
import json
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def lines(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--snapshot',type=Path);group.add_argument('--run',type=Path);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();root=Path(__file__).resolve().parents[3];snapshot=args.snapshot or args.run
    if args.snapshot is not None:receipt=read(snapshot/'snapshot_receipt.json')
    else:
        assert read(snapshot/'status.json')['stage']=='passed'
        receipts=Path(__file__).resolve().parents[1]/'records/receipts'/snapshot.name
        export=read(receipts/'export_receipt.json');pilot=read(snapshot/'pilot_summary.json')
        receipt={'sha256':export['sha256'],'files':read(receipts/'raw_manifest.json'),
            'state':{'run_id':snapshot.name,'root_stage':'passed','completed':pilot['completed'],'expected':pilot['expected'],
                'episodes':pilot['episodes'],'scope':'complete collected run'}}
    for item in receipt['files']:assert sha(snapshot/item['path'])==item['sha256']
    sys.path[:0]=[str(root/'tools'),str(snapshot/'source')];from verify_numbers import assert_payload
    spec=importlib.util.spec_from_file_location('terminal_failure_planner',snapshot/'source/planning.py')
    planning=importlib.util.module_from_spec(spec);spec.loader.exec_module(planning)
    cfg=read(snapshot/'config.json');protocol=cfg['baseline_protocol'];result=[];recomputed=0
    for summary in receipt['state']['episodes']:
        folder=snapshot/summary['episode_id'];rows=lines(folder/'steps.jsonl');plans=lines(folder/'plans.jsonl')
        witnesses={};saturated=[]
        def witness(row):
            return {k:row[k] for k in ['step','time_s','ego_progress_m','ego_speed_mps','other_progress_m','other_lateral_m',
                'other_speed_mps','ego_target_speed_mps','selected_candidate','ego_control','npc_decision',
                'footprint_clearance_m','footprint_intersection_area_m2','collisions']}
        for plan in plans:
            selected,options=planning.choose(planning.Scene(**plan['scene']),summary['method'],protocol['planning'],plan['model_proposal_speed_mps'])
            assert selected['candidate'].name==plan['selected']
            rebuilt=[{'candidate':asdict(o['candidate']),'forecasts':[asdict(f) for f in o['forecasts']],'cost':o['cost']} for o in options]
            assert_payload(rebuilt,plan['options']);recomputed+=1
            all_risky=all(any(h['collision_exposure_s']>0 for h in o['cost']['hypotheses']) for o in options)
            row=rows[plan['step']]
            if all_risky and 'first_all_candidates_predict_overlap' not in witnesses:
                witnesses['first_all_candidates_predict_overlap']={'actual':witness(row),'plan':plan}
            moving=[o for o in options if o['candidate'].name in ['cruise','slow','model_proposal']]
            end=[o['candidate'].states[-1][0] for o in moving]
            if max(end)-selected['candidate'].states[-1][0]<.5 and selected['candidate'].name=='slow' and not all_risky:
                saturated.append({'step':plan['step'],'time_s':row['time_s'],'actual':witness(row),'plan':plan})
        for label,test in [('first_projected_overlap',lambda r:r['footprint_intersection_area_m2']>0),
            ('first_collision_record',lambda r:any(r['collisions'].values()))]:
            row=next((r for r in rows if test(r)),None)
            witnesses[label]=witness(row) if row else None
        result.append({'episode_id':summary['episode_id'],'method':summary['method'],'status':summary['status'],
            'ego_goal_time_s':summary['ego_goal_time_s'],'other_start_time_s':summary['other_start_time_s'],
            'other_goal_time_s':summary['other_goal_time_s'],'witnesses':witnesses,
            'near_goal_saturation_slow_choices_before_all_candidates_risky':len(saturated),
            'first_progress_saturation_example':saturated[0] if saturated else None})
    output={'snapshot_state':receipt['state'],'snapshot_archive_sha256':receipt['sha256'],
        'near_goal_saturation_threshold_m':.5,'checks':{'status':'passed',
        'verified_input_files':len(receipt['files']),'decisions_recomputed':recomputed},'episodes':result,
        'analysis_script_sha256':sha(Path(__file__)),'numeric_verification_sha256':sha(root/'tools/verify_numbers.py')}
    args.out.mkdir(parents=True,exist_ok=True)
    (args.out/'terminal_failure_witnesses.json').write_text(json.dumps(output,ensure_ascii=False,indent=2)+'\n','utf-8')
    (args.out/'snapshot_receipt.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({'checks':output['checks'],'episodes':[{k:v for k,v in e.items() if k not in ['witnesses','first_progress_saturation_example']} for e in result]},ensure_ascii=False))


if __name__=='__main__':main()
