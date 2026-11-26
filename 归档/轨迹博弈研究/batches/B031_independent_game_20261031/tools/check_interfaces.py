"""Check the independent participant bridge against measured physical histories."""
from copy import deepcopy
from dataclasses import asdict
import ast
import hashlib
import json
import math
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT/'src')]
from independent_env import IndependentParticipant, public_vehicle
from game_planning import Scene, choose, option_trace, ACTIONS
from public_history import PublicHistory, measured_sample
from control_bridge import ControlBridge
from method_loop import validate


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def normalized(value): return json.loads(json.dumps(value, allow_nan=False))


def main():
    inherited = read(BATCH/'records/copied_sources.json')
    for name, proof in inherited.items():
        assert sha(BATCH/name) == sha(ROOT/proof['path']) == proof['sha256']
    response = read(BATCH/'configs/response6.draft.json'); blind = read(BATCH/'configs/blind30.draft.json')
    validate(response, .05, allow_draft=True); validate(blind, .05, allow_draft=True)
    source = ROOT/'batches/B024_control_game_20261031/records/raw/common_handoff_control6_v1'
    episode = source/'vehicle_merge_s97_vcalibrated_common_approach_pi_hold_cv'
    initial = read(episode/'initial_state.json'); rows = [json.loads(x) for x in (episode/'steps.jsonl').read_text('utf-8').splitlines()]
    receipt = read(ROOT/'batches/B024_control_game_20261031/records/receipts/common_handoff_control6_v1/raw_manifest.json')
    used = {}
    for filename in ['initial_state.json', 'steps.jsonl']:
        item = next(x for x in receipt if x['path'] == episode.name+'/'+filename)
        assert sha(episode/filename) == item['sha256']; used[str((episode/filename).relative_to(ROOT))] = item['sha256']
    origin, yaw = initial['route_start'], initial['road_yaw_deg']; prefix_checks = decisions = private_checks = 0
    for variant in response['initial_variants']:
        p = {**response, **{k: v for k, v in variant.items() if k != 'id'}}
        npc = IndependentParticipant(p,97,p['npc_styles'][0]); check = IndependentParticipant(p,97,p['npc_styles'][0])
        for row in rows[:min(len(rows), npc.handoff.frame+41)]:
            actors = {role: row[role] for role in ['ego','other']}
            decision, command, control = npc.advance(row['step'], actors, origin, yaw)
            contaminated = deepcopy(actors)
            for value in contaminated.values(): value.update(hidden_style='different', future_motion=[999.], candidate_target=-999.)
            assert (decision,command,control) == check.advance(row['step'],contaminated,origin,yaw); private_checks += 1
            if row['step'] < min(npc.handoff.frame,140):
                old = row['npc_decision']
                assert all(decision[k] == old[k] for k in old)
                for key in command: assert abs(command[key]-row['other_control'][key]) < 1e-8
                prefix_checks += 1
            elif row['step'] >= npc.handoff.frame:
                assert decision['policy_family'] == 'independent_IDM_MOBIL'
                assert decision['commit_time_s'] is None or decision['commit_time_s'] >= p['npc_parameter_overrides']['decision_start_s']
            json.dumps({'decision':decision,'command':command,'control':control},allow_nan=False); decisions += 1
    rotated = 0
    for row in rows[::19]:
        for role in ['ego','other']:
            state = deepcopy(row[role]); before = public_vehicle(role,state,origin,yaw)
            def transform(v): return [111.-v[1], -73.+v[0], v[2]]
            state['position_m'] = transform(state['position_m'])
            state['bounding_box_world_vertices_m'] = [transform(v) for v in state['bounding_box_world_vertices_m']]
            vx,vy,vz = state['velocity_mps']; state['velocity_mps'] = [-vy,vx,vz]
            after = public_vehicle(role,state,[111.-origin[1],-73.+origin[0]],yaw+90.)
            for key,value in asdict(before).items():
                if key == 'role': assert asdict(after)[key] == value
                else: assert abs(asdict(after)[key]-value) < 1e-9
            rotated += 1
    history = PublicHistory()
    for row in read(episode/'warmup_history.json'):
        history.push(measured_sample(row['frame'],row['executed_snapshot']['time_s'],row['actors'],origin,yaw))
    dispatch_checks = action_checks = 0
    plans = {x['step']:x for x in [json.loads(line) for line in (episode/'plans.jsonl').read_text('utf-8').splitlines()]}
    for row in rows:
        history.push(measured_sample(row['frame'],row['time_s'],{r:row[r] for r in ['ego','other']},origin,yaw))
        if row['step'] not in plans: continue
        record = plans[row['step']]; scene = Scene(**record['scene']); public = history.features(scene.family,scene.conflict_s_m)
        selected, options = choose(scene,'cv',blind['planning'],record['model_proposal_speed_mps'],public)
        assert selected['candidate'].name == record['selected']
        for a,b in zip(options,record['options']):
            assert normalized(a['candidate'].__dict__) == b['candidate']
            assert normalized(a['forecasts'][0].__dict__) == b['forecasts'][0]
            assert normalized(a['cost']) == b['cost']
        dispatch_checks += 1
        if action_checks == 0:
            schedule = {k:response[k] for k in ['action_intervention_s','action_hold_target_mps','action_release_target_mps']}
            for method in ACTIONS:
                for t in [0.,5.8,6.]:
                    selected, options = choose(scene,method,blind['planning'],public=public,intervention_elapsed_s=t,intervention=schedule)
                    expected = (1.5 if method == 'action_hold' else 0.) if t < 6. else 6.
                    assert selected['candidate'].target_speed_mps == expected
                    assert option_trace(options[0])['cost'] is None; action_checks += 1
    rejected = 0
    def invalid_step():
        npc = IndependentParticipant(response,97,response['npc_styles'][0]); return npc.advance(1,{r:rows[0][r] for r in ['ego','other']},origin,yaw)
    for operation in [invalid_step, lambda:validate({**response,'expected_episodes':5},.05,True),
                      lambda:public_vehicle('ego',{**rows[0]['ego'],'bounding_box_world_vertices_m':[]},origin,yaw),
                      lambda:choose(Scene(**next(iter(plans.values()))['scene']),'action_hold',blind['planning'])]:
        try: operation()
        except ValueError: rejected += 1
        else: raise AssertionError('Invalid physical interface accepted')
    for name in ['independent_env.py','game_planning.py','capture_adapter.py','method_loop.py']:
        ast.parse((BATCH/name).read_text('utf-8'))
    proof = {'status':'passed','execution':'CPU bridge checks on recorded states; independent-policy physical outcomes follow calibration.',
             'inherited_frozen_sources':inherited,'recorded_input_files':used,'NPC_decisions_checked':decisions,
             'original_prefix_controls_reconstructed':prefix_checks,'NPC_private_field_invariance':private_checks,
             'rigid_coordinate_transform_checks':rotated,'original_CV_plans_reconstructed':dispatch_checks,
             'action_schedule_checks':action_checks,'invalid_inputs_rejected':rejected,
             'source_sha256':{name:sha(BATCH/name) for name in ['independent_env.py','game_planning.py','capture_adapter.py','method_loop.py']},
             'check_source_sha256':sha(Path(__file__))}
    (BATCH/'records/interface_checks.json').write_text(json.dumps(proof,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({k:v for k,v in proof.items() if type(v) in [str,int]}))


if __name__ == '__main__': main()
