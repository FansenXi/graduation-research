"""Check prospective private participant styles against a fixed public planner."""
from dataclasses import asdict
from pathlib import Path
import ast
import hashlib
import itertools
import json
import math
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT / 'src'), str(ROOT / 'tools')]
from handoff import Handoff, participant_settings
from goals import GoalSpec
from planning import Scene, choose
from trajectory_game.response_rules import Observation, Participant, parameters
from verify_numbers import assert_payload


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def payload(selected, options):
    return {
        'selected': selected['candidate'].name,
        'options': [{'candidate': asdict(o['candidate']),
                     'forecasts': [asdict(f) for f in o['forecasts']],
                     'cost': o['cost']} for o in options],
    }


def main():
    protocol_path = BATCH / 'configs/heldout_styles18.draft.json'
    protocol = read(protocol_path)
    assert protocol['status'] == 'draft'
    assert protocol['families'] == ['vehicle_merge', 'pedestrian_cross', 'bicycle_cross']
    assert protocol['seeds'] == [107] and protocol['conditions'] == ['responsive']
    assert protocol['methods'] == ['cv', 'response', 'response_unconditioned']
    assert protocol['design_basis']['activation'] == 'Freeze after three-family reachability and pilot outcome audit.'
    variants = protocol['initial_variants']
    assert [v['id'] for v in variants] == ['short_gap', 'long_gap']
    expected_overrides = [
        {'decision_start_s': 3., 'time_margin_s': .5, 'merge_time_s': 1.8},
        {'decision_start_s': 3., 'time_margin_s': 1.8, 'merge_time_s': 3.5},
    ]
    keys = ['families', 'seeds', 'conditions', 'initial_variants', 'methods']
    grid = list(itertools.product(*(protocol[k] for k in keys)))
    assert len(grid) == protocol['expected_episodes'] == 18
    assert len(grid) // len(protocol['methods']) == protocol['paired_groups'] == 6
    effective_protocols = []
    for variant, expected in zip(variants, expected_overrides):
        assert set(variant) == {'id', 'merge_conflict_s_m', 'other_goal_s_m', 'npc_parameter_overrides'}
        effective = {**protocol, **{k: v for k, v in variant.items() if k != 'id'}}
        assert effective['npc_parameter_overrides'] == expected
        assert effective['planning'] == protocol['planning']
        assert effective['merge_conflict_s_m'] == 16. and effective['other_goal_s_m'] == 20.
        assert effective['npc_exit_s_m'] == effective['ego_exit_s_m'] == 75.
        goal = GoalSpec(effective['ego_goal_mode'], effective['ego_goal_s_m'],
                        effective['ego_exit_s_m'], effective['post_completion_sim_s'])
        assert goal.checkpoint_s_m == 40. and goal.safety_tail_s == 2.
        assert goal.exit_s_m < effective['route_length_m'] == 80.
        handoff = Handoff.from_protocol(effective, .05)
        assert handoff.frame == 40 and handoff.target_speed_mps == 3.
        assert [k for k in range(53) if handoff.should_plan(k, 4)] == [40, 44, 48, 52]
        assert effective['planning_interval_frames'] * .05 == effective['planning']['dt_s'] == .2
        assert effective['planning']['horizon_steps'] == 30
        assert effective['planning']['maximum_candidate_speed_mps'] == 6.
        effective_protocols.append(effective)

    style_witnesses = []
    for family in protocol['families']:
        default = parameters(family, 107)
        private = [participant_settings(default, p['npc_parameter_overrides']) for p in effective_protocols]
        assert default == parameters(family, 107)
        assert private[0]['desired_speed_mps'] == private[1]['desired_speed_mps']
        conflict = 16. if family == 'vehicle_merge' else protocol['conflict_s_m']
        lateral = -3.5 if family == 'vehicle_merge' else 4.2
        other_s = 11. if family == 'vehicle_merge' else conflict
        required = [p['merge_time_s'] + p['time_margin_s'] if family == 'vehicle_merge'
                    else (lateral + 1.3) / max(p['desired_speed_mps'] * .55, .3) + p['time_margin_s']
                    for p in private]
        eta = sum(required) / 2.
        observation = Observation(3., 4., (conflict - 4. - 2.5) / eta, other_s, lateral, 0.)
        decisions = []
        for settings in private:
            npc = Participant(family, 'responsive', conflict, settings)
            early = npc.decide(Observation(2.95, observation.ego_s_m, observation.ego_speed_mps,
                                          other_s, lateral, 0.))
            assert not npc.committed
            decision = npc.decide(observation)
            decisions.append({'committed': npc.committed, 'decision': asdict(decision),
                              'before_gate': asdict(early)})
        assert decisions[0]['committed'] and not decisions[1]['committed']
        assert math.isclose(decisions[0]['decision']['ego_eta_s'], eta)
        assert math.isclose(decisions[1]['decision']['ego_eta_s'], eta)
        style_witnesses.append({'family': family, 'observation': asdict(observation),
                                'private_settings': private, 'decisions': decisions,
                                'active_changed_fields': ['time_margin_s', 'merge_time_s']
                                if family == 'vehicle_merge' else ['time_margin_s']})

    loop_path = BATCH / 'method_loop.py'
    tree = ast.parse(loop_path.read_text('utf-8'))
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)]
    scene_calls = [n for n in calls if n.func.id == 'Scene']
    choices = [n for n in calls if n.func.id == 'choose']
    assert len(scene_calls) == len(choices) == 1
    assert not ({n.id for n in ast.walk(scene_calls[0]) if isinstance(n, ast.Name)}
                & {'settings', 'npc', 'decision'})
    assert ast.unparse(choices[0]) == "choose(scene, method, protocol['planning'], proposal_speed)"

    raw = ROOT / 'batches/B002_methods_20261030/records/raw/method_comparison27_v1'
    decisions_checked = 0
    family_counts = {f: 0 for f in protocol['families']}
    input_hashes = {}
    for path in sorted(raw.glob('*/plans.jsonl')):
        if not path.parent.name.endswith('_response'):
            continue
        plans = [json.loads(line) for line in path.read_text('utf-8').splitlines()]
        indices = sorted({round(i * (len(plans) - 1) / 5) for i in range(6)})
        assert indices and len(plans) > 5
        for index in indices:
            plan = plans[index]
            scene = Scene(**plan['scene'])
            for method in protocol['methods']:
                outputs = [payload(*choose(scene, method, p['planning'], plan['model_proposal_speed_mps']))
                           for p in effective_protocols]
                assert_payload(outputs[0], outputs[1])
                decisions_checked += 1
            family_counts[scene.family] += 1
        input_hashes[path.relative_to(ROOT).as_posix()] = sha(path)
    assert set(family_counts.values()) == {18}
    assert decisions_checked == 162
    sources = [Path(__file__), protocol_path, BATCH / 'handoff.py', loop_path,
               BATCH / 'planning.py', BATCH / 'base_planning.py', BATCH / 'goals.py',
               ROOT / 'src/trajectory_game/response_rules.py', ROOT / 'tools/verify_numbers.py']
    result = {
        'status': 'passed', 'experiment_status': 'draft_not_dispatched',
        'episodes': len(grid), 'paired_groups': protocol['paired_groups'],
        'handoff_frame': 40, 'sampled_real_states': sum(family_counts.values()),
        'same_scene_style_invariant_method_checks': decisions_checked,
        'family_sample_counts': family_counts,
        'participant_style_witnesses': style_witnesses,
        'style_design': 'Two combined private styles; merge_time changes vehicle merging, time_margin changes all families.',
        'planner_private_parameter_flow': 'Scene excludes NPC settings; choose receives protocol planning only.',
        'physical_activation_gate': protocol['design_basis']['activation'],
        'input_sha256': input_hashes,
        'source_sha256': {p.relative_to(ROOT).as_posix(): sha(p) for p in sources},
    }
    out = BATCH / 'records/heldout_protocol_checks.json'
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: v for k, v in result.items()
                      if k not in ['participant_style_witnesses', 'input_sha256', 'source_sha256']}))


if __name__ == '__main__':
    main()
