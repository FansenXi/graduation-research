import numpy as np
import hashlib
import json
from pathlib import Path
import pytest
from build_behavior_anchors import track_binary_labels, initialize, anchor_clip_impl


def event(kind, time, quality):
    return {'event_type': kind, 'event_time_lower_us': time - 50000, 'event_time_upper_us': time + 50000,
            'quality_stratum': quality}


def test_quality_scopes_and_confirmation_coverage_remain_distinct():
    anchors = np.array([0, 1000000])
    coverage = np.array([[True, True], [False, True]])
    events = [event('start', 1500000, 'limited_support')]
    labels = track_binary_labels(anchors, coverage, [1., 3.], events, [])
    assert labels.shape == (2, 2, 2, 4)
    assert labels[0, 0, 1, 0] == 1
    assert labels[0, 1, 1, 0] == -1
    assert (labels[1, :, 0] == -1).all()
    assert labels[0, 1, 0, 0] == 0


def test_uncertain_same_class_blocks_negative_but_other_classes_remain_known():
    uncertain = dict(event('turn', 1500000, 'limited_support'), uncertain_event_types=['turn', 'reverse'])
    labels = track_binary_labels(np.array([0]), np.array([[True]]), [3.], [], [uncertain])
    np.testing.assert_array_equal(labels[0, 0, 0], [0, 0, -1, -1])


@pytest.mark.parametrize('empty', [False, True])
def test_complete_anchor_writer_handles_numpy_scalars_empty_receipts_and_binary_checksums(tmp_path, empty):
    stamp = 1700000000000000
    samples = [] if empty else [{'path': 'raw/car/date/clip/1700000000000000_7.npz', 'timestamp_us': stamp,
                               'track_id': 7, 'history_valid': 20, 'future_valid': 80, 'sha256': '00' * 32}]
    receipt = tmp_path / 'receipt.json'
    receipt.write_text(json.dumps({'samples': samples, 'written': len(samples)}))
    receipt_hash = hashlib.sha256(receipt.read_bytes()).hexdigest()
    t = np.empty(0, dtype=np.int64) if empty else stamp + np.arange(-20, 81, dtype=np.int64) * 100000
    state = np.zeros((len(t), 9))
    if len(t):
        state[:, 0] = (t - stamp) / 1e6;state[:, 2] = 1.
        state[:, 4:7] = [.5, .5, 1.7];state[t == stamp, -1] = 1
    cache = tmp_path / 'cache.npz'
    np.savez_compressed(cache, track_id=np.full(len(t), 7, dtype=np.int64), timestamp_us=t, state=state,
                        receipt_sha256=np.asarray(receipt_hash))
    quality = tmp_path / 'quality.npz'
    fields = {'receipt_sha256': np.asarray(receipt_hash)}
    for h in (1, 3, 6):
        fields[f'eval_{h}s_coverage'] = np.ones(len(samples), dtype=bool)
        fields[f'eval_{h}s_reason'] = np.zeros(len(samples), dtype=np.uint16)
    np.savez_compressed(quality, **fields)
    output = tmp_path / 'output';output.mkdir()
    for name in ('sidecars', 'shards'):(output / name).mkdir()
    protocol = {'observation': {'trajectory_horizons_s': [1., 3., 6.], 'event_confirmation_context_s': 2.,
                               'time_tolerance_s': .005}, 'fixed_lead_anchors': {'lead_s': [2., 1., .5]}}
    config = {'history_segments': 20, 'future_steps': 80, 'dt': .1, 'time_tolerance_s': .005}
    recipe = {'max_horizontal_extent_m': 3., 'exclude_group_targets': True,
              'position_discontinuity': {'noise_allowance_m': 1., 'speed_allowance_mps': 10.},
              'velocity_disagreement': {'noise_allowance_m': 1., 'velocity_allowance_mps': 5.},
              'exclude_reasons': ['nonfinite_state', 'box_geometry', 'group_target', 'position_discontinuity', 'velocity_disagreement']}
    initialize(protocol, config, recipe, str(Path(__file__).resolve().parents[1] / 'tools'), str(output))
    reference = dict(event('start', stamp + 1000000, 'multi_frame_supported'), event_time_us=stamp + 1000000,
                     event_id='synthetic_event', track_id=7)
    entry = {'clip': 'car/date/clip', 'group': 'car/date', 'role': 'calibration', 'status': 'MATCHED',
             'receipt_path': str(receipt), 'receipt_sha256': receipt_hash, 'cache_path': str(cache),
             'cache_sha256': hashlib.sha256(cache.read_bytes()).hexdigest(), 'sidecar_path': str(quality),
             'sidecar_sha256': hashlib.sha256(quality.read_bytes()).hexdigest(),
             'counts': {'emitted_anchors': len(samples)}, 'events': [] if empty else [reference], 'uncertain': []}
    result = anchor_clip_impl(entry)
    json.dumps(result, allow_nan=False)
    assert result['status'] == 'COMPLETE'
    assert result['counts']['natural_input_paths'] == len(samples)
    with np.load(result['sidecar_path'], allow_pickle=False) as z:
        assert z['natural_npz_sha256'].shape == (len(samples), 32)
        assert not z['natural_npz_sha256'].any()
        if not empty:
            assert z['event_labels'][0, 0, 1, 0] == 1
            assert z['event_context_coverage'].all()
    if not empty:
        matched = [r for r in result['associations'] if r['status'] == 'MATCHED']
        assert len(matched) == 1 and matched[0]['event_inside_query'] == [False, True, True]
