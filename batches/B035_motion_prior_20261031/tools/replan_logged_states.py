"""Re-evaluate validation-selected blend forecasts on the original physical states."""
import argparse
from dataclasses import asdict, fields
import hashlib
import json
from pathlib import Path
import sys
import numpy as np

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from game_metrics import risk


def read(path): return json.loads(path.read_text(encoding='utf8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(x) for x in path.read_text(encoding='utf8').splitlines()]


def main():
    parser = argparse.ArgumentParser()
    for name in ['prior-run', 'prior-audit', 'run', 'audit', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args(); prior_audit, audit = read(args.prior_audit), read(args.audit)
    assert prior_audit['status'] == audit['status'] == 'passed'
    assert prior_audit['run_id'] == args.prior_run.name and audit['run_id'] == args.run.name and audit['run_fully_audited']
    selection = read(args.prior_run/'selection.json'); config = read(args.prior_run/'config.json')['baseline_protocol']
    assert sha(args.prior_run/'selection.json') == prior_audit['selection_sha256']
    sys.path[:0] = [str(args.prior_run/'source')]
    from motion_prior import transform
    sys.path.insert(0, str(args.run/'source'))
    from base_planning import Scene, Candidate, Forecast, cost
    scene_keys = {f.name for f in fields(Scene)}
    reports, detail, inputs = [], [], {}
    for entry in audit['episodes']:
        if entry['method'] == 'cv': continue
        mode = entry['method'].removeprefix('mlp_'); assert mode in ['conditional', 'unconditioned']
        folder = args.run/entry['episode_id']; initial = read(folder/'initial_state.json'); summary = read(folder/'summary.json')
        assert sha(folder/'steps.jsonl') == entry['steps_sha256'] and sha(folder/'plans.jsonl') == entry['plans_sha256']
        cutoff = next((r['time_s'] for r in lines(folder/'steps.jsonl') if risk(r)), float('inf'))
        if summary['both_goals_time_s'] is not None: cutoff = min(cutoff, summary['both_goals_time_s'])
        records = []; chosen = selection['selection'][mode]['vehicle_merge']['blend']
        for plan in lines(folder/'plans.jsonl'):
            t = plan['step']*.05
            if t >= cutoff: continue
            scene = Scene(**{k: v for k, v in plan['scene'].items() if k in scene_keys})
            h = np.asarray(plan['planner_metadata']['public_response_history']['values'], np.float32)
            original = next(o for o in plan['options'] if o['candidate']['name'] == plan['selected'])
            points = np.asarray([[[x[0]-scene.other_s_m, x[1]-scene.other_lateral_m] for x in o['forecasts'][0]['states'][1:]] for o in plan['options']], np.float32)
            projected = transform(np.repeat(h[None], len(points), axis=0), points, chosen['method'], chosen['tau_s'], config['projection'])
            options = []
            for i, option in enumerate(plan['options']):
                c = option['candidate']; candidate = Candidate(c['name'], c['target_speed_mps'], tuple(tuple(x) for x in c['states']))
                old = Forecast(1., tuple(tuple(x) for x in option['forecasts'][0]['states']), option['forecasts'][0]['hypothesis'])
                baseline_cost = cost(scene, candidate, [old], initial['protocol']['planning'])
                assert abs(baseline_cost['total']-option['cost']['total']) < 1e-8
                states = ((scene.other_s_m, scene.other_lateral_m), *tuple((scene.other_s_m+float(x), scene.other_lateral_m+float(y)) for x, y in projected[i]))
                new = Forecast(1., states, 'validation_selected_motion_blend')
                evaluated = cost(scene, candidate, [new], initial['protocol']['planning'])
                options.append({'candidate': c['name'], 'target_speed_mps': c['target_speed_mps'], 'cost': evaluated,
                                'NPC_position_at_0_2s_m': list(states[1]), 'NPC_position_at_1s_m': list(states[5])})
            selected = min(options, key=lambda x: x['cost']['total'])
            record = {'episode_id': entry['episode_id'], 'step': plan['step'], 'time_s': t,
                      'original_selected': plan['selected'], 'original_target_mps': original['candidate']['target_speed_mps'],
                      'blend_selected': selected['candidate'], 'blend_target_mps': selected['target_speed_mps'],
                      'target_changed': abs(selected['target_speed_mps']-original['candidate']['target_speed_mps']) > 1e-6,
                      'blend_all_candidates_predict_overlap': all(max(x['collision_exposure_s'] for x in o['cost']['hypotheses']) > 0 for o in options),
                      'options': options}
            records.append(record); detail.append(record)
        reports.append({'episode_id': entry['episode_id'], 'mode': mode, 'variant': entry['initial_variant'],
                        'controller': entry['post_handoff_controller'], 'actual_original_status': summary['status'],
                        'queries': len(records), 'target_changes': sum(x['target_changed'] for x in records),
                        'all_candidate_overlap_queries': sum(x['blend_all_candidates_predict_overlap'] for x in records),
                        'first_target_change': next((x for x in records if x['target_changed']), None),
                        'at_original_8_2s_divergence': next((x for x in records if x['step'] == 164), None)})
        inputs[entry['episode_id']] = {'steps': entry['steps_sha256'], 'plans': entry['plans_sha256']}
    args.out.mkdir(parents=True, exist_ok=False); path = args.out/'replanning_detail.jsonl'
    path.write_text(''.join(json.dumps(x, allow_nan=False)+'\n' for x in detail), encoding='utf8')
    result = {'status': 'passed', 'scope': 'same_logged_states_candidates_and_cost_with_validation_selected_blend',
              'prior_run_id': args.prior_run.name, 'reference_run_id': args.run.name,
              'selection_sha256': prior_audit['selection_sha256'], 'prior_audit_sha256': sha(args.prior_audit),
              'reference_audit_sha256': sha(args.audit), 'cases': reports, 'input_sha256': inputs,
              'detail_sha256': sha(path), 'analysis_source_sha256': sha(Path(__file__))}
    (args.out/'replanning.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', encoding='utf8')
    print(json.dumps({'status': 'passed', 'cases': len(reports), 'queries': len(detail),
                      'target_changes': sum(x['target_changes'] for x in reports),
                      'early_small': [{'controller': x['controller'], 'mode': x['mode'], 'at8_2s': None if x['at_original_8_2s_divergence'] is None else {k: x['at_original_8_2s_divergence'][k] for k in ['original_target_mps', 'blend_target_mps', 'blend_all_candidates_predict_overlap']}} for x in reports if x['variant'] == 'early_small']}))


if __name__ == '__main__': main()
