"""Check independent traffic equations, action response and input isolation on CPU."""
from dataclasses import asdict, replace
import ast
import hashlib
import itertools
import json
import math
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
from npc_policies.idm import IDMParameters, SpeedReference, acceleration, ballistic
from npc_policies.mobil import Vehicle, MOBILPolicy, assess


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    cfg = json.loads((BATCH/'configs/policy_v1.json').read_text('utf-8')); p = IDMParameters(**cfg['idm'])
    assert acceleration(0., p) == p.acceleration_mps2 and acceleration(p.desired_speed_mps, p) == 0.
    v = 1.5; steady_gap = (p.minimum_gap_m+v*p.time_headway_s)/math.sqrt(1.-(v/p.desired_speed_mps)**p.speed_exponent)
    assert abs(acceleration(v, p, steady_gap, v)) < 1e-12
    assert acceleration(v, p, 2., v) < acceleration(v, p, 4., v) < acceleration(v, p)
    assert acceleration(v, p, 4., 0.) < acceleration(v, p, 4., 3.)
    assert acceleration(v, replace(p, time_headway_s=2.), 4., v) < acceleration(v, p, 4., v)
    assert ballistic(0., 1., -4., .5) == (.125, 0.) and ballistic(0., 0., -4., .05) == (0., 0.)
    reference = SpeedReference(3.); commands = [reference.advance(0., .2, .05)[0] for _ in range(10)]
    assert commands[0] == 0. and commands[-1] > .05
    own = Vehicle('npc', 15., -3.5, .7, 2.395889759, 1.081725001)
    slow = Vehicle('ego', 8., 0., 0., 2.446190834, .918356657)
    fast = replace(slow, speed_mps=3.)
    a, b = [assess(own, [ego], cfg) for ego in [slow, fast]]
    assert a['safe'] and a['incentive_satisfied'] and not b['safe']
    witness = {'own': asdict(own), 'slow_observation': asdict(slow), 'fast_observation': asdict(fast), 'slow_result': a, 'fast_result': b}
    states = allowed = gaps = 0; examples = []
    for s, relative, own_speed, ego_speed in itertools.product([10.+.5*k for k in range(12)], [k*.5 for k in range(-18, 19)], [0., .5, 1.5, 2.5], [0., .5, 1.5, 3., 6.]):
        npc = replace(own, s_m=s, speed_mps=own_speed); ego = replace(slow, s_m=s+relative, speed_mps=ego_speed)
        result = assess(npc, [ego], cfg); states += 1
        json.dumps(result, allow_nan=False)
        if result['safe']:
            assert result['target_leader'] is None or result['target_leader']['gap_m'] > 0.
            assert result['target_follower_gap_m'] is None or result['target_follower_gap_m'] > 0.
            assert result['target_follower_after_acceleration_mps2'] > -cfg['safe_braking_mps2']; gaps += 1
        if result['safe'] and result['incentive_satisfied']:
            allowed += 1
            if len(examples) < 8:
                examples.append({'own': asdict(npc), 'ego': asdict(ego), 'assessment': result})
    simulations = []; traces = []
    for target in [0., 1.5, 6.]:
        settings = {**cfg, 'decision_start_s': .1}; policy = MOBILPolicy(settings)
        npc = replace(own, s_m=11.668082926, speed_mps=0.); ego = replace(slow, s_m=8.022027128, speed_mps=1.43642247)
        trace = []; committed = None
        for step in range(400):
            t = step*.05; decision = policy.decide(t, npc, [ego]); committed = decision['commit_time_s']
            trace.append({'step': step, 'time_s': t, 'ego': asdict(ego), 'npc': asdict(npc), 'decision': decision})
            ego_a = max(-4., min(2., (target-ego.speed_mps)/.05)); ego_s, ego_v = ballistic(ego.s_m, ego.speed_mps, ego_a, .05)
            npc_a = (decision['target_speed_mps']-npc.speed_mps)/.05; npc_s, npc_v = ballistic(npc.s_m, npc.speed_mps, npc_a, .05)
            ego = replace(ego, s_m=ego_s, speed_mps=ego_v); npc = replace(npc, s_m=npc_s, speed_mps=npc_v, lateral_m=decision['target_lateral_m'])
            if npc.s_m >= cfg['goal_s_m'] and abs(npc.lateral_m) < .5:
                break
        simulations.append({'ego_target_mps': target, 'commit_time_s': committed, 'last_time_s': t, 'NPC_goal_reached': npc.s_m >= cfg['goal_s_m'] and abs(npc.lateral_m) < .5})
        traces.append({'ego_target_mps': target, 'steps': trace})
    assert all(x['NPC_goal_reached'] and x['commit_time_s'] is not None for x in simulations)
    assert len({round(x['commit_time_s'], 2) for x in simulations}) >= 2
    allowed_imports = {'dataclasses', 'math', 'idm'}; imports = []
    for path in sorted((BATCH/'npc_policies').glob('*.py')):
        for node in ast.walk(ast.parse(path.read_text('utf-8'))):
            if isinstance(node, ast.Import):
                imports.extend(x.name for x in node.names)
            elif isinstance(node, ast.ImportFrom):
                imports.append(node.module)
    assert set(imports) <= allowed_imports
    rejected = 0
    for operation in [lambda: IDMParameters(desired_speed_mps=0.), lambda: acceleration(-1., p), lambda: ballistic(0., 1., 0., 0.),
                      lambda: Vehicle('ego', 0., 0., -1., 2., 1.), lambda: MOBILPolicy({**cfg, 'politeness': 2.})]:
        try:
            operation()
        except ValueError:
            rejected += 1
        else:
            raise AssertionError('Invalid traffic input accepted')
    detail = BATCH/'work/CPU_kinematic_traces.json'; detail.write_text(json.dumps(traces, indent=2, allow_nan=False)+'\n', 'utf-8')
    proof = {'status': 'passed', 'execution': 'CPU equations and ideal kinematic integration; physical controller validation follows.',
             'grid_states': states, 'safe_states': gaps, 'safe_and_incentivized_states': allowed, 'same_position_action_response_witness': witness,
             'kinematic_action_scenarios': simulations, 'policy_imports': sorted(set(imports)), 'invalid_inputs_rejected': rejected,
             'example_allowed_states': examples, 'trace_sha256': sha(detail), 'trace_path': str(detail.resolve()),
             'policy_files': {path.name: sha(path) for path in sorted((BATCH/'npc_policies').glob('*.py'))},
             'config_sha256': sha(BATCH/'configs/policy_v1.json'), 'check_source_sha256': sha(Path(__file__))}
    (BATCH/'records/CPU_policy_checks.json').write_text(json.dumps(proof, indent=2, allow_nan=False)+'\n', 'utf-8')
    print(json.dumps({k: proof[k] for k in ['status', 'grid_states', 'safe_states', 'safe_and_incentivized_states', 'kinematic_action_scenarios', 'policy_imports', 'invalid_inputs_rejected']}))


if __name__ == '__main__':
    main()
