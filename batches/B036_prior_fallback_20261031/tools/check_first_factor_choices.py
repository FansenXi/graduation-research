"""Replay both proposals at each factor contrast's first physical divergence."""
import argparse
import hashlib
import json
from pathlib import Path
import sys


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(x) for x in path.read_text('utf-8').splitlines()]
def target(plan): return next(o['candidate']['target_speed_mps'] for o in plan['options'] if o['candidate']['name'] == plan['selected'])
def numeric_history(plan):
    value = plan['planner_metadata']['public_response_history']
    return {k:value[k] for k in ['values','family','conflict_s_m']}


def main():
    parser = argparse.ArgumentParser()
    for name in ['run','audit','comparison','out']: parser.add_argument('--'+name,type=Path,required=True)
    args = parser.parse_args(); audit = read(args.audit); comparison = read(args.comparison)
    assert audit['status'] == comparison['status'] == 'passed'
    assert audit['run_id'] == comparison['run_id'] == args.run.name
    assert comparison['audit_sha256'] == sha(args.audit) and audit['run_fully_audited']
    assert audit['registered_episode_count'] == len(audit['episodes']) == 16
    cfg = read(args.run/'config.json'); protocol = cfg['baseline_protocol']
    frozen = read(args.run/'source_sha256.json')
    for name,value in frozen.items(): assert sha(args.run/'source'/name) == value
    sys.path.insert(0,str(args.run.resolve()/'source'))
    import torch
    from hybrid_planning import Scene,choose
    from response_learning.model import FrozenModels
    assert not torch.cuda.is_available(); torch.set_num_threads(4)
    before = torch.get_rng_state().clone()
    models = FrozenModels(cfg['learned_models'],cfg['response_projection'])
    assert torch.equal(before,torch.get_rng_state())
    groups, inputs = {}, {}
    for e in audit['episodes']:
        path = args.run/e['episode_id']/'plans.jsonl'; assert sha(path) == e['plans_sha256']
        groups.setdefault((97,e['initial_variant'],e['post_handoff_controller']),{})[e['method']] = {p['step']:p for p in lines(path)}
        inputs[e['episode_id']] = e['plans_sha256']
    records, queries = [], 0
    for contrast in comparison['factor_contrasts']:
        group = groups[tuple(contrast['group'])]; left,right = contrast['left'],contrast['right']
        a,b = group[left],group[right]
        changed = [s for s in sorted(a.keys() & b.keys()) if abs(target(a[s])-target(b[s])) > 1e-6]
        if not changed:
            assert contrast['first_target_difference'] is None
            records.append({'group':contrast['group'],'methods':[left,right],'first_target_difference':None})
            continue
        step = changed[0]; plans = [a[step],b[step]]
        assert plans[0]['scene'] == plans[1]['scene'] and numeric_history(plans[0]) == numeric_history(plans[1])
        checks = []
        for origin, plan in enumerate(plans):
            for method in [left,right]:
                selected, options = choose(Scene(**plan['scene']),method,protocol['planning'],plan['model_proposal_speed_mps'],
                                           plan['planner_metadata']['public_response_history'],models)
                queries += 1
                row = {'proposal_from':[left,right][origin],'method':method,'proposal_speed_mps':plan['model_proposal_speed_mps'],
                       'selected':selected['candidate'].name,'target_speed_mps':selected['candidate'].target_speed_mps,
                       'fallback_active':selected['metadata'].get('fallback',{}).get('active',False),
                       'costs':{o['candidate'].name:o['cost'] for o in options}}
                if [left,right][origin] == method:
                    assert row['selected'] == plan['selected'] and abs(row['target_speed_mps']-target(plan)) < 1e-9
                checks.append(row)
        factor_changes = [abs(checks[i]['target_speed_mps']-checks[i+1]['target_speed_mps']) > 1e-6 for i in [0,2]]
        records.append({'group':contrast['group'],'methods':[left,right],'first_target_difference':contrast['first_target_difference'],
                        'step':step,'scene_identical':True,'numeric_history_identical':True,
                        'logged_proposals_mps':[p['model_proposal_speed_mps'] for p in plans],
                        'logged_targets_mps':[target(p) for p in plans], 'cross_replays':checks,
                        'fixed_proposal_factor_changes_target':factor_changes,
                        'factor_changes_target_for_both_proposals':all(factor_changes),
                        'both_proposals_preserve_each_method_choice':all(len({c['target_speed_mps'] for c in checks if c['method']==m})==1 for m in [left,right]),
                        'proposal_only_first_difference':not any(factor_changes)})
    assert torch.equal(before,torch.get_rng_state())
    result = {'status':'passed','run_id':args.run.name,'contrast_count':len(records),'model_queries':queries,
              'first_difference_contrasts':sum(r['first_target_difference'] is not None for r in records),
              'factor_changes_target_for_both_proposals':sum(r.get('factor_changes_target_for_both_proposals',False) for r in records),
              'proposal_only_first_differences':sum(r.get('proposal_only_first_difference',False) for r in records),
              'records':records,'audit_sha256':sha(args.audit),'comparison_sha256':sha(args.comparison),
              'input_plans_sha256':inputs,'model_receipt':models.receipt,
              'CPU_rng_unchanged':True,'CPU_rng_sha256':hashlib.sha256(before.numpy().tobytes()).hexdigest(),
              'analysis_source_sha256':sha(Path(__file__))}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'first_factor_choices.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({k:result[k] for k in ['status','contrast_count','model_queries','first_difference_contrasts','factor_changes_target_for_both_proposals','proposal_only_first_differences']}))


if __name__ == '__main__': main()
