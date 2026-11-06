"""Swap proposals at the first matched-input target difference of all method pairs."""
import argparse
import hashlib
import json
from pathlib import Path
import sys


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(s) for s in path.read_text('utf-8').splitlines()]
def target(plan): return next(o['candidate']['target_speed_mps'] for o in plan['options'] if o['candidate']['name'] == plan['selected'])
def history(plan):
    value = plan['planner_metadata']['public_response_history']
    return {k:value[k] for k in ['values','family','conflict_s_m']}


def main():
    parser = argparse.ArgumentParser()
    for name in ['run','audit','comparison','out']: parser.add_argument('--'+name,type=Path,required=True)
    args = parser.parse_args(); audit = read(args.audit); comparison = read(args.comparison)
    assert audit['status'] == comparison['status'] == 'passed' and audit['run_id'] == comparison['run_id'] == args.run.name
    assert comparison['audit_sha256'] == sha(args.audit) and len(audit['episodes']) == len(comparison['cases']) == 30
    cfg = read(args.run/'config.json'); p = cfg['baseline_protocol']; assert p['expected_episodes'] == 30
    assert len(comparison['paired_comparisons']) == 60 and comparison['matched_groups'] == 6
    frozen = read(args.run/'source_sha256.json')
    for name,value in frozen.items(): assert sha(args.run/'source'/name) == value
    sys.path.insert(0,str(args.run.resolve()/'source'))
    import torch
    from game_planning import Scene,choose
    from response_learning.model import FrozenModels
    assert not torch.cuda.is_available(); torch.set_num_threads(4)
    before = torch.get_rng_state().clone(); models = FrozenModels(cfg['learned_models'],cfg['response_projection'])
    assert torch.equal(before,torch.get_rng_state())
    plans = {}; inputs = {}
    for entry in audit['episodes']:
        path = args.run/entry['episode_id']/'plans.jsonl'; assert sha(path) == entry['plans_sha256']
        plans[entry['episode_id']] = {q['step']:q for q in lines(path)}; inputs[entry['episode_id']] = entry['plans_sha256']
    records = []; queries = 0
    for pair in comparison['paired_comparisons']:
        methods = [pair['left_method'],pair['right_method']]
        record = {'group':[pair['seed'],pair['variant'],pair['NPC_style']],'methods':methods,
                  'first_actual_target_difference':pair['first_target_difference']}
        if pair['first_target_difference'] is None:
            record['replay_status'] = 'no_actual_target_difference'; records.append(record); continue
        step = round(pair['first_target_difference']['time_s']/cfg['simulation_dt_s'])
        left = plans[pair['left_episode']].get(step); right = plans[pair['right_episode']].get(step)
        if left is None or right is None:
            record['replay_status'] = 'first_difference_has_no_two_planner_queries'; records.append(record); continue
        if left['scene'] != right['scene'] or history(left) != history(right):
            record['replay_status'] = 'first_difference_inputs_differ'; records.append(record); continue
        logged = [pair['first_target_difference']['left_target_mps'],pair['first_target_difference']['right_target_mps']]
        if any(abs(target(q)-v) > 1e-6 for q,v in zip([left,right],logged)):
            record['replay_status'] = 'execution_override_differs_from_planner_target'; records.append(record); continue
        checks = []
        for origin, plan in enumerate([left,right]):
            for method in methods:
                selected, options = choose(Scene(**plan['scene']),method,p['planning'],plan['model_proposal_speed_mps'],
                                           plan['planner_metadata']['public_response_history'],models)
                queries += 1
                result = {'proposal_from':methods[origin],'method':method,'proposal_speed_mps':plan['model_proposal_speed_mps'],
                          'selected':selected['candidate'].name,'target_speed_mps':selected['candidate'].target_speed_mps,
                          'selected_cost':selected['cost']}
                if method == methods[origin]:
                    assert result['selected'] == plan['selected'] and abs(result['target_speed_mps']-target(plan)) < 1e-9
                checks.append(result)
        differences = [abs(checks[k]['target_speed_mps']-checks[k+1]['target_speed_mps']) > 1e-6 for k in [0,2]]
        record.update(replay_status='matched_input_cross_replay_passed',step=step,scene_identical=True,numeric_history_identical=True,
                      logged_targets_mps=logged,logged_proposals_mps=[left['model_proposal_speed_mps'],right['model_proposal_speed_mps']],
                      cross_replays=checks,methods_differ_for_fixed_proposal=differences,
                      method_difference_preserved_for_both_proposals=all(differences),
                      proposal_only_first_difference=not any(differences))
        records.append(record)
    assert torch.equal(before,torch.get_rng_state())
    statuses = {s:sum(r['replay_status']==s for r in records) for s in sorted({r['replay_status'] for r in records})}
    result = {'status':'passed','run_id':args.run.name,'pairs':60,'model_queries':queries,'replay_status_counts':statuses,
              'method_difference_preserved_for_both_proposals':sum(r.get('method_difference_preserved_for_both_proposals',False) for r in records),
              'proposal_only_first_differences':sum(r.get('proposal_only_first_difference',False) for r in records),
              'records':records,'audit_sha256':sha(args.audit),'comparison_sha256':sha(args.comparison),
              'input_plans_sha256':inputs,'model_receipt':models.receipt,'CPU_rng_unchanged':True,
              'CPU_rng_sha256':hashlib.sha256(before.numpy().tobytes()).hexdigest(),'analysis_source_sha256':sha(Path(__file__))}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'first_choices.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({k:result[k] for k in ['status','pairs','model_queries','replay_status_counts','method_difference_preserved_for_both_proposals','proposal_only_first_differences']}))


if __name__ == '__main__': main()
