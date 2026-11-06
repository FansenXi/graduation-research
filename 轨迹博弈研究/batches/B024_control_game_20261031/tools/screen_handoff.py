"""Screen measured approach states before freezing new physical game comparisons."""
from dataclasses import replace
import hashlib
import importlib.util
import itertools
import json
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(line) for line in path.read_text('utf-8').splitlines()]
def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path); module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module; spec.loader.exec_module(module); return module


def main():
    design_path = BATCH / 'configs/design_screen.json'; design = read(design_path)
    raw_manifests = {}
    for name in ['tracking_run', 'anchor_run']:
        run = ROOT / design[name]; path = run.parents[2] / 'records/receipts' / run.name / 'raw_manifest.json'
        items = read(path)
        for item in items:
            file = run / item['path']; assert file.stat().st_size == item['bytes'] and sha(file) == item['sha256']
        raw_manifests[name] = {'files': len(items), 'manifest_sha256': sha(path)}
    tracking = ROOT / design['tracking_run']; audit = read(ROOT / design['tracking_audit'])
    assert audit['status'] == 'passed' and audit['run_id'] == tracking.name
    proof = next(e for e in audit['episodes'] if e['episode_id'] == design['tracking_episode'])
    frames_path = tracking / proof['episode_id'] / 'frames.jsonl'; assert sha(frames_path) == proof['frames_sha256']
    frames = lines(frames_path)
    states = [next(r for r in frames if abs(r['time_s'] - t) < 1e-8) for t in design['candidate_prefix_durations_s']]
    selected = min(states, key=lambda r: abs(r['projection']['s_m'] - design['target_position_m']))
    assert selected['target_speed_mps'] == 1.5 and abs(selected['projection']['speed_mps'] - 1.5) <= .1
    anchor = ROOT / design['anchor_run']; anchor_audit = read(ROOT / design['anchor_audit'])
    assert anchor_audit['checks']['status'] == 'passed'
    case = next(e for e in anchor_audit['cases'] if e['method'] == 'response')
    folder = anchor / case['episode_id']; initial = read(folder / 'initial_state.json'); plans_path = folder / 'plans.jsonl'
    manifest = read(anchor / 'source_sha256.json')
    for name, digest in manifest.items(): assert sha(anchor / 'source' / name) == digest
    sys.path.insert(0, str(anchor / 'source'))
    planner = load('calibrated_screen_planner', anchor / 'source/planning.py')
    rules = load('calibrated_screen_rules', anchor / 'source/trajectory_game/response_rules.py')
    helpers = load('calibrated_boundary_helpers', ROOT / 'batches/B006_critical_handoff_20261031/tools/screen_decision_boundaries.py')
    anchor_plan = next(p for p in lines(plans_path) if p['step'] == case['handoff_step'])
    base_scene = planner.Scene(**anchor_plan['scene']); cfg = initial['protocol']['planning']; results = []
    for state, proposal, margin in itertools.product(states, design['proposal_speeds_mps'], design['actual_time_margins_s']):
        scene = replace(base_scene, ego_s_m=state['projection']['s_m'], ego_speed_mps=state['projection']['speed_mps'])
        chosen = {}; libraries = []
        for method in ['cv', 'response', 'response_unconditioned']:
            option, library = planner.choose(scene, method, cfg, proposal); libraries.append([o['candidate'] for o in library])
            private = {**initial['npc_parameters'], 'time_margin_s': margin}
            start = helpers.first_start(scene, option['candidate'], cfg, design, private, rules)
            chosen[method] = {'candidate': option['candidate'].name, 'target_mps': option['candidate'].target_speed_mps,
                              'nominal_selected_action_NPC_start_after_handoff_s': start}
        assert all(lib == libraries[0] for lib in libraries[1:])
        results.append({'prefix_duration_s': state['time_s'], 'measured_ego_s_m': scene.ego_s_m,
                        'measured_ego_speed_mps': scene.ego_speed_mps, 'proposal_mps': proposal, 'actual_margin_s': margin,
                        'selected_for_physical_prefix': state is selected, 'methods': chosen})
    selected_rows = [r for r in results if r['selected_for_physical_prefix']]
    effect_count = 0
    for row in selected_rows:
        a, b = [row['methods'][m] for m in ['response', 'response_unconditioned']]
        starts = [v['nominal_selected_action_NPC_start_after_handoff_s'] for v in [a, b]]
        capped = [cfg['dt_s'] * cfg['horizon_steps'] if v is None else v for v in starts]
        effect_count += abs(a['target_mps'] - b['target_mps']) > 1e-8 and abs(capped[0] - capped[1]) >= design['minimum_start_time_difference_s']
    out = BATCH / 'results/handoff_screen_v2'; out.mkdir(parents=True, exist_ok=False)
    receipt = {'status': 'passed', 'scope': design['scope'], 'selected_prefix_duration_s': selected['time_s'],
               'selected_measured_state': selected['projection'], 'selected_integral_before_handoff_control': selected['controller_state']['integral_before'],
               'raw_manifests': raw_manifests,
               'selected_state_query_count': len(selected_rows), 'selected_state_nominal_action_and_timing_effects': effect_count,
               'queries': results, 'sources': {'design': sha(design_path), 'tracking_audit': sha(ROOT / design['tracking_audit']),
                                             'tracking_frames': sha(frames_path), 'anchor_audit': sha(ROOT / design['anchor_audit']),
                                             'anchor_plans': sha(plans_path), 'screen_script': sha(Path(__file__)),
                                             'boundary_helpers': sha(ROOT / 'batches/B006_critical_handoff_20261031/tools/screen_decision_boundaries.py')},
               'anchor_runtime_sources': manifest}
    (out / 'handoff_screen.json').write_text(json.dumps(receipt, indent=2) + '\n', 'utf-8')
    print(json.dumps({key: receipt[key] for key in ['status', 'selected_prefix_duration_s', 'selected_measured_state', 'selected_state_query_count', 'selected_state_nominal_action_and_timing_effects']}))


if __name__ == '__main__': main()
