"""Fit a causal two-observation action model from verified shared-intent logs."""
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys

import numpy as np

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/'src'))
from trajectory_game.contracts import ActorState, ClockSpec, Observation, ObservationSample, ObservedActor, PublicGeometry
from trajectory_game.policy_models import _TEMPORAL_LAYOUT, temporal_features


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2)+'\n', encoding='utf-8')


def typed_observation(raw):
    def state(sample):
        return dict(sample, own_state=ActorState(**sample['own_state']),
                    observed_actors=tuple(ObservedActor(**actor) for actor in sample['observed_actors']))
    return Observation(**dict(state(raw), public_map=PublicGeometry(**raw['public_map']),
                              history=tuple(ObservationSample(**state(s)) for s in raw['history'])))


def dataset(root, seed, methods, clock):
    rows = []
    files = []
    for policy in ('rule', 'belief'):
        for method in methods:
            name = f'{policy}_{method}_s{seed}'
            episode = root/'core'/name/name
            source = episode/'steps.jsonl'
            summary = read(episode/'episode_summary.json')
            digest = hashlib.sha256(source.read_bytes()).hexdigest()
            assert summary['task_outcome'] == 'complete' and not summary['fault']
            assert digest == summary['artifact_manifest']['steps_sha256']
            count = 0
            with source.open(encoding='utf-8') as stream:
                for line in stream:
                    record = json.loads(line)
                    decision = record['decisions'].get('ped_01')
                    if decision is None or record['task_result']['per_actor_status']['ped_01'] != 'pending':
                        continue
                    label = decision['proposed_intent']['action']
                    if label not in ('PROCEED', 'WAIT', 'STOP'):
                        continue
                    raw = record['per_actor_observations']['ped_01']
                    features, _ = temporal_features(typed_observation(raw) if raw else None, decision['frame'], clock)
                    if features is not None:
                        rows.append((features, int(label == 'PROCEED')))
                        count += 1
            files.append({'path': source.relative_to(ROOT).as_posix(), 'sha256': digest, 'decision_rows': count,
                          'seed': seed, 'teacher': policy})
    x = np.asarray([r[0] for r in rows], dtype=np.float64)
    y = np.asarray([r[1] for r in rows], dtype=np.float64)
    assert set(y) == {0., 1.}
    return x, y, files


def fit(x, y, xd, yd):
    mean, scale = x.mean(axis=0), np.maximum(x.std(axis=0), .03)
    x, xd = (x-mean)/scale, (xd-mean)/scale
    weights = np.zeros(x.shape[1])
    bias = 0.
    balance = np.where(y > 0, .5/y.mean(), .5/(1-y.mean()))
    best = (float('inf'), None, None, None)
    for epoch in range(1, 1001):
        logits = x@weights+bias
        probabilities = 1/(1+np.exp(-np.clip(logits, -60, 60)))
        residual = (probabilities-y)*balance
        weights -= .045*(x.T@residual/len(y)+.012*weights)
        bias -= .045*residual.mean()
        prediction = xd@weights+bias
        nll = float((np.logaddexp(0, prediction)-yd*prediction).mean())
        if nll < best[0]:
            best = nll, weights.copy(), bias, epoch
    _, weights, bias, epoch = best
    return weights/scale, float(bias-mean@(weights/scale)), epoch


def evaluate(x, y, weights, bias):
    logits = x@weights+bias
    labels = logits >= 0
    return {'rows': len(y), 'labels': dict(Counter(int(v) for v in y)), 'accuracy': float(np.mean(labels == y)),
            'balanced_accuracy': float(.5*(np.mean(labels[y == 1])+np.mean(~labels[y == 0]))),
            'negative_log_likelihood': float(np.mean(np.logaddexp(0, logits)-y*logits))}


def main():
    clock = ClockSpec()
    x, y, fit_files = dataset(ROOT/'batches/B049_walker_feedback_20261103/records/raw/walker_feedback_v1',
                              2963, ('hold', 'yield'), clock)
    xd, yd, dev_files = dataset(ROOT/'batches/B050_n07_pedestrian_policies_20261103/records/raw/n07_holdout_v1',
                                4199, ('hold', 'pulse'), clock)
    weights, bias, epoch = fit(x, y, xd, yd)
    dataset_manifest = {'fit': fit_files, 'development': dev_files, 'held_out_closed_loop_seeds': [7301, 9203],
                        'label': 'shared PROCEED versus WAIT/STOP', 'feature_source': 'delivered pedestrian observation only'}
    write(BATCH/'records/training_inputs.json', dataset_manifest)
    digest = hashlib.sha256((BATCH/'records/training_inputs.json').read_bytes()).hexdigest()
    model = {'policy_id': 'shared_crossing_temporal_v1', 'feature_layout': _TEMPORAL_LAYOUT,
             'decision_period_ns': clock.behavior_period_frames*clock.physics_step_ns,
             'observation_period_ns': clock.observation_period_frames*clock.physics_step_ns,
             'weights': weights.tolist(), 'bias': bias, 'probability_threshold': .5,
             'training_inputs_sha256': digest}
    write(BATCH/'models/temporal.json', model)
    result = {'status': 'passed', 'selected_epoch': epoch, 'parameters': len(weights)+1,
              'fit': evaluate(x, y, weights, bias), 'development': evaluate(xd, yd, weights, bias),
              'model_sha256': hashlib.sha256((BATCH/'models/temporal.json').read_bytes()).hexdigest()}
    write(BATCH/'results/training.json', result)
    print(json.dumps(result))


if __name__ == '__main__':
    main()
