"""Check four-action timing and replay the two existing physical interventions."""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH),str(ROOT/'src')]
from game_planning import Scene,choose,option_trace,ACTIONS


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def normalized(value): return json.loads(json.dumps(value,allow_nan=False))


def main():
    protocol = read(BATCH/'configs/action24.json'); mapping = protocol['planning']['action_target_speeds_mps']
    assert list(mapping) == ACTIONS == protocol['methods']
    assert protocol['expected_episodes'] == len(protocol['initial_variants'])*len(protocol['npc_styles'])*len(ACTIONS) == 24
    assert protocol['model_inference'] is False
    for name, proof in read(BATCH/'records/copied_sources.json').items():
        assert sha(BATCH/name) == sha(ROOT/proof['path']) == proof['sha256']
    source = ROOT/'batches/B034_independent_response_20261031'
    auditfile = source/'results/response6_audit_v2/independent_game_audit.json'; audit = read(auditfile)
    assert audit['status'] == 'passed' and len(audit['episodes']) == 6
    old_path = source/'game_planning.py'
    spec = importlib.util.spec_from_file_location('original_two_action_interface',old_path)
    old = importlib.util.module_from_spec(spec); spec.loader.exec_module(old)
    counts = {'existing_action_replays':0,'added_action_queries':0,'boundary_queries':0}; inputs = {}
    first_scene = None
    for episode in audit['episodes']:
        folder = source/'records/raw'/audit['run_id']/episode['episode_id']
        plan_path = folder/'plans.jsonl'; assert sha(plan_path) == episode['plans_sha256']
        inputs[episode['episode_id']] = episode['plans_sha256']
        initial = read(folder/'initial_state.json'); handoff_s = initial['protocol']['ego_prefix_duration_s']
        for plan in [json.loads(s) for s in plan_path.read_text('utf-8').splitlines()]:
            scene = Scene(**plan['scene']); first_scene = first_scene or scene
            elapsed = (plan['step']-round(handoff_s/.05))*.05
            public = plan['planner_metadata']['public_response_history']
            schedule = {k:protocol[k] for k in ['action_intervention_s','action_hold_target_mps','action_release_target_mps']}
            method = episode['method']
            selected, options = choose(scene,method,protocol['planning'],None,public,None,elapsed,schedule)
            old_selected, old_options = old.choose(scene,method,protocol['planning'],None,public,None,elapsed,schedule)
            assert normalized(selected['metadata']) == plan['planner_metadata'] == normalized(old_selected['metadata'])
            assert normalized([option_trace(x) for x in options]) == plan['options'] == normalized([old.option_trace(x) for x in old_options])
            counts['existing_action_replays'] += 1
            for added in ['action_medium','action_fast']:
                choice,_ = choose(scene,added,protocol['planning'],None,public,None,elapsed,schedule)
                expected = mapping[added] if elapsed < 6. else 6.
                assert choice['candidate'].target_speed_mps == expected
                counts['added_action_queries'] += 1
    schedule = {k:protocol[k] for k in ['action_intervention_s','action_hold_target_mps','action_release_target_mps']}
    for elapsed in [0.,.05,5.8,5.999999,6.,6.000001,6.2,20.]:
        for method in ACTIONS:
            choice, options = choose(first_scene,method,protocol['planning'],None,{},None,elapsed,schedule)
            assert choice['candidate'].target_speed_mps == (mapping[method] if elapsed < 6. else 6.)
            assert choice['metadata']['intervention_active'] == (elapsed < 6.)
            assert len(options) == 1 and not options[0]['forecasts']
            counts['boundary_queries'] += 1
    result = {'status':'passed',**counts,'actions':mapping,'source_audit_sha256':sha(auditfile),
              'source_action_interface_sha256':sha(old_path),'input_plans_sha256':inputs,
              'game_interface_sha256':sha(BATCH/'game_planning.py'),'protocol_sha256':sha(BATCH/'configs/action24.json'),
              'analysis_source_sha256':sha(Path(__file__))}
    (BATCH/'records/action_schedule_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps({k:result[k] for k in ['status',*counts]}))


if __name__ == '__main__': main()
