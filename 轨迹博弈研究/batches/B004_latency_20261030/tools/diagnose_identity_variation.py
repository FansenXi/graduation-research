"""Locate the first executed-target divergence in zero-age repeat runs."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def rows(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--baseline-run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    assert read(args.run/'status.json')['stage']==read(args.baseline_run/'status.json')['stage']=='passed'
    assert read(args.run/'source_sha256.json')==read(args.baseline_run/'source_sha256.json')
    sys.path.insert(0,str(args.run/'source'));spec=importlib.util.spec_from_file_location('identity_variation_frozen',args.run/'source/planning.py');planner=importlib.util.module_from_spec(spec);spec.loader.exec_module(planner)
    references={s['method']:s for s in read(args.baseline_run/'pilot_summary.json')['episodes'] if s['family']=='vehicle_merge' and s['initial_variant']=='observe0' and s['method'] in ['response','response_compensated']}
    witnesses=[]
    for summary in read(args.run/'pilot_summary.json')['episodes']:
        reference=references[summary['method']];a=args.baseline_run/reference['episode_id'];b=args.run/summary['episode_id'];ar,br=rows(a/'steps.jsonl'),rows(b/'steps.jsonl')
        assert all((x['ego_target_speed_mps'] is None)==(y['ego_target_speed_mps'] is None) for x,y in zip(ar,br))
        first=next(i for i,(x,y) in enumerate(zip(ar,br)) if x['ego_target_speed_mps'] is not None and abs(x['ego_target_speed_mps']-y['ego_target_speed_mps'])>1e-5)
        for x,y in zip(ar[:first],br[:first]):
            assert x['ego_control']==y['ego_control'] and x['other_control']==y['other_control']
        ap=next(p for p in rows(a/'plans.jsonl') if p['step']==first);bp=next(p for p in rows(b/'plans.jsonl') if p['step']==first)
        assert ap['scene']==bp['scene'] and ap['selected']==bp['selected']=='model_proposal'
        protocol=read(b/'initial_state.json')['protocol'];outputs=[]
        for proposal in [ap['model_proposal_speed_mps'],bp['model_proposal_speed_mps']]:
            selected,_=planner.choose(planner.Scene(**bp['scene']),summary['method'],protocol['planning'],proposal)
            assert selected['candidate'].name=='model_proposal';outputs.append(selected['candidate'].target_speed_mps)
        assert outputs==[ar[first]['ego_target_speed_mps'],br[first]['ego_target_speed_mps']]
        witnesses.append({'method':summary['method'],'episode_id':summary['episode_id'],'reference_episode_id':reference['episode_id'],
            'identical_control_prefix_frames':first,'first_target_difference_s':br[first]['time_s'],'same_current_scene':bp['scene'],
            'selected_candidate':'model_proposal','original_proposal_speed_mps':ap['model_proposal_speed_mps'],'repeat_proposal_speed_mps':bp['model_proposal_speed_mps'],
            'same_scene_recomputed_targets_mps':outputs,'original_plans_sha256':sha(a/'plans.jsonl'),'repeat_plans_sha256':sha(b/'plans.jsonl')})
    result={'checks':{'status':'passed','repeat_cases':len(witnesses),'first_divergence_same_state_and_candidate':'passed','proposal_swap_reconstruction':'passed'},
        'witnesses':witnesses,'analysis_script_sha256':sha(Path(__file__)),'frozen_planner_sha256':sha(args.run/'source/planning.py')}
    args.out.mkdir(parents=True,exist_ok=True);(args.out/'proposal_variation_witnesses.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
