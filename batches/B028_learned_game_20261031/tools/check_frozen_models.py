"""CPU integration check against all frozen test points and real planning histories."""
import argparse
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import sys
import time
import numpy as np


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    for name in ['root', 'data-run', 'historical-run', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args(); cfg = read(args.root/'configs/server169.json')
    sys.path[:0] = [str(args.root)]
    import torch
    torch.set_num_threads(cfg['cpu_threads'])
    assert not torch.cuda.is_available() and torch.cuda.device_count() == 0
    from response_learning.model import FrozenModels
    from public_history import PublicHistory, measured_sample, FAMILIES
    from learned_planning import Scene, choose
    from planning import choose as original_choose
    from base_planning import Candidate
    rng = torch.get_rng_state().clone(); models = FrozenModels(cfg['learned_models'], cfg['response_projection'])
    assert torch.equal(torch.get_rng_state(), rng)
    arrays = np.load(args.data_run/'data/data.npz'); raw = np.load(args.data_run/'test_predictions.npz')
    indices = raw['test_indices']; maximum = {'conditional': 0., 'unconditioned': 0.}; causal = 0
    def candidate(h, f, name='executed'):
        return Candidate(name, float(f[-1, 1]), ((float(h[-6]), float(h[-5]), 0.), *tuple((float(h[-6]+ds), float(v), 0.) for ds, v in f)))
    def state(h):
        family = FAMILIES[int(np.argmax(h[:3]))]
        scene = Scene(family, float(h[-6]), max(0., float(h[-5])), float(h[-4]), float(h[-3]), float(h[-2]), float(h[-1]), 0.)
        return scene, {'values': h.tolist(), 'family': family, 'conflict_s_m': 0.}
    for local, index in enumerate(indices):
        h = arrays['history'][index]; f = arrays['ego_future'][index]; scene, public = state(h)
        for mode in maximum:
            predicted, _ = models.forecast_many(scene, [candidate(h, f)], public, mode)
            maximum[mode] = max(maximum[mode], float(np.max(abs(predicted[0]-raw[mode][local]))))
    assert max(maximum.values()) < 5e-5, maximum
    h = arrays['history'][indices[0]]; f = arrays['ego_future'][indices[0]]; scene, public = state(h)
    for split in range(1, 30):
        altered = f.copy(); altered[split:, 0] += 10.; altered[split:, 1] = .5
        for mode in maximum:
            raw_points, projected = models.forecast_many(scene, [candidate(h, f), candidate(h, altered)], public, mode)
            assert np.array_equal(raw_points[0, :split], raw_points[1, :split])
            assert np.array_equal(projected[0, :split], projected[1, :split])
            if mode == 'unconditioned':
                assert np.array_equal(raw_points[0], raw_points[1]) and np.array_equal(projected[0], projected[1])
            causal += 1
    cases = []; plan_count = 0; selected_at_handoff = []; timings = {'cv': [], 'mlp_conditional': [], 'mlp_unconditioned': []}
    for summary in read(args.historical_run/'pilot_summary.json')['episodes']:
        folder = args.historical_run/summary['episode_id']; initial = read(folder/'initial_state.json'); p = initial['protocol']
        history = PublicHistory()
        for entry in read(folder/'warmup_history.json'):
            history.push(measured_sample(entry['frame'], entry['executed_snapshot']['time_s'], entry['actors'], initial['route_start'], initial['road_yaw_deg']))
        plans = {x['step']: x for x in map(json.loads, (folder/'plans.jsonl').read_text().splitlines())}
        for row in map(json.loads, (folder/'steps.jsonl').read_text().splitlines()):
            if len(row['actors']) != 2:
                break
            history.push(measured_sample(row['frame'], row['time_s'], row['actors'], initial['route_start'], initial['road_yaw_deg']))
            if row['step'] not in plans:
                continue
            plan = plans[row['step']]; scene = Scene(**plan['scene']); public = history.features(scene.family, scene.conflict_s_m)
            original, original_options = original_choose(scene, 'cv', p['planning'], row['model_proposal_speed_mps'])
            choices = {}
            for method in timings:
                started = time.perf_counter(); selected, options = choose(scene, method, p['planning'], row['model_proposal_speed_mps'], public, models)
                timings[method].append((time.perf_counter()-started)*1000)
                choices[method] = selected['candidate'].name
                assert [asdict(x['candidate']) for x in options] == [asdict(x['candidate']) for x in original_options]
                assert selected['metadata']['public_response_history'] == public
                if method == 'cv':
                    assert selected['candidate'] == original['candidate'] and options == original_options
                elif method == 'mlp_unconditioned':
                    assert all(x['forecasts'] == options[0]['forecasts'] for x in options)
            if row['step'] == 140:
                selected_at_handoff.append({'episode': summary['episode_id'], 'choices': choices})
            plan_count += 1
        cases.append(summary['episode_id'])
    assert plan_count == 466 and len(cases) == len(selected_at_handoff) == 6
    models.verify()
    result = {'status': 'passed', 'execution': 'CPU only; CUDA device count0', 'threads': torch.get_num_threads(),
              'public_test_windows_replayed': len(indices), 'maximum_raw_prediction_difference_m': maximum,
              'raw_and_projected_prefix_checks': causal, 'same_CPU_RNG_after_model_loading': True,
              'common_candidates_and_CV_plans_checked': plan_count, 'historical_cases': cases,
              'handoff_replay_choices': selected_at_handoff, 'frozen_models': models.receipt,
              'planning_mean_ms': {k: float(np.mean(v)) for k, v in timings.items()},
              'planning_p95_ms': {k: float(np.percentile(v, 95)) for k, v in timings.items()},
              'source_sha256': sha(Path(__file__)), 'frozen_test_predictions_sha256': sha(args.data_run/'test_predictions.npz')}
    args.out.mkdir(parents=True, exist_ok=False)
    (args.out/'frozen_integration.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', 'utf-8')
    print(json.dumps({k: result[k] for k in ['status', 'public_test_windows_replayed', 'maximum_raw_prediction_difference_m', 'raw_and_projected_prefix_checks', 'common_candidates_and_CV_plans_checked', 'planning_mean_ms']}))


if __name__ == '__main__':
    main()
