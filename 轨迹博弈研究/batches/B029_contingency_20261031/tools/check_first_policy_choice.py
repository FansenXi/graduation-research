"""Swap logged proposals at each first shared-state segmented/tree divergence."""
import argparse
import hashlib
import itertools
import json
from pathlib import Path
import sys


def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def logged_target(plan):
    return next(x['candidate']['target_speed_mps'] for x in plan['options'] if x['candidate']['name'] == plan['selected'])


def main():
    parser = argparse.ArgumentParser()
    for name in ['run','audit','out']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();audit=read(args.audit);cfg=read(args.run/'config.json');protocol=cfg['baseline_protocol']
    assert audit['status']=='passed' and audit['run_id']==args.run.name and len(audit['episodes'])==protocol['expected_episodes']==24
    frozen=read(args.run/'source_sha256.json')
    for name,value in frozen.items():assert sha(args.run/'source'/name)==value
    sys.path.insert(0,str(args.run.resolve()/'source'))
    from tree_planning import Scene,choose
    groups={};inputs={}
    for entry in audit['episodes']:
        if entry['method'] not in ['segmented_response','observed_tree']:continue
        path=args.run/entry['episode_id']/'plans.jsonl';assert sha(path)==entry['plans_sha256']
        groups.setdefault((entry['initial_variant'],entry['post_handoff_controller']),{})[entry['method']]={x['step']:x for x in lines(path)}
        inputs[entry['episode_id']+'/plans.jsonl']=sha(path)
    assert len(groups)==8
    records=[];queries=0
    for key,group in groups.items():
        left,right=[group[m] for m in ['segmented_response','observed_tree']]
        step=next(s for s in sorted(left.keys() & right.keys()) if abs(logged_target(left[s])-logged_target(right[s]))>1e-6)
        a,b=left[step],right[step];assert a['scene']==b['scene']
        proposals=[a['model_proposal_speed_mps'],b['model_proposal_speed_mps']];checks=[]
        for proposal_from,method in itertools.product(range(2),['segmented_response','observed_tree']):
            selected,options=choose(Scene(**a['scene']),method,protocol['planning'],proposals[proposal_from]);queries+=1
            check={'proposal_from':['segmented_response','observed_tree'][proposal_from],'method':method,
                   'proposal_speed_mps':proposals[proposal_from],'selected':selected['candidate'].name,
                   'target_speed_mps':selected['candidate'].target_speed_mps,'total_cost':selected['cost']['total'],
                   'options':len(options)}
            if check['proposal_from']==method:
                plan=a if method=='segmented_response' else b
                assert selected['candidate'].name==plan['selected'] and abs(check['target_speed_mps']-logged_target(plan))<1e-9
            checks.append(check)
        robust=all(len({c['target_speed_mps'] for c in checks if c['method']==method})==1 for method in ['segmented_response','observed_tree'])
        records.append({'variant':key[0],'controller':key[1],'first_target_difference_step':step,
                        'time_s':step*cfg['simulation_dt_s'],'shared_scene':a['scene'],'logged_proposals_mps':proposals,
                        'logged_target_speeds_mps':[logged_target(a),logged_target(b)],'cross_swaps':checks,
                        'both_choices_preserved_after_proposal_swap':robust})
    result={'status':'passed','run_id':args.run.name,'audit_sha256':sha(args.audit),'groups':len(records),'planner_queries':queries,
            'both_choices_preserved_groups':sum(r['both_choices_preserved_after_proposal_swap'] for r in records),
            'comparisons':records,'input_plan_sha256':inputs,'frozen_source_sha256':frozen,
            'analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'first_choice.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({k:result[k] for k in ['status','groups','planner_queries','both_choices_preserved_groups']}))


if __name__=='__main__':main()
