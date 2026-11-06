import hashlib
import json
import numpy as np
import pytest
from prediction_inputs import FrozenPredictionInputs


def inputs(tmp_path, bad_neighbor=False, late_missing=False):
    relative = 'raw/car/date/clip/1700000000000000_7.npz'
    source = tmp_path / relative;source.parent.mkdir(parents=True)
    values = {'agent_history': np.zeros((20, 1, 12)), 'agent_history_mask': np.ones((20, 1)),
              'agent_interactions': np.zeros((20, 2, 12)), 'agent_interactions_mask': np.ones((20, 2)),
              'road_graph': np.zeros((1, 3, 8)), 'road_graph_mask': np.ones((1, 3)),
              'traffic_light': np.zeros((20, 1, 3)), 'traffic_light_mask': np.ones((20, 1)),
              'agent_future': np.zeros((80, 2)), 'agent_future_mask': np.ones(80)}
    if bad_neighbor:values['agent_interactions'][0, 0, 0] = np.nan
    if late_missing:values['agent_future'][30] = np.nan
    np.savez_compressed(source, **values)
    sidecar = tmp_path / 'sidecar.npz'
    np.savez_compressed(sidecar, natural_receipt_rows=np.array([0]),
                        natural_npz_sha256=np.frombuffer(hashlib.sha256(source.read_bytes()).digest(), dtype=np.uint8)[None],
                        track_id=np.array([7]), timestamp_us=np.array([1700000000000000], dtype=np.int64))
    registry = tmp_path / 'registry.json'
    registry.write_text(json.dumps({'status': 'COMPLETE', 'shards': [{'role': 'development', 'samples': 1,
        'role_manifest_offset': 0, 'clip': 'car/date/clip', 'sidecar_path': str(sidecar),
        'sidecar_sha256': hashlib.sha256(sidecar.read_bytes()).hexdigest()}]}))
    manifest = tmp_path / 'manifest.txt';manifest.write_text(relative + '\n')
    offsets = tmp_path / 'offsets.npy';np.save(offsets, np.array([0, manifest.stat().st_size], dtype=np.uint64))
    index = {'manifest': str(manifest), 'offsets': str(offsets), 'samples': 1, 'bytes': manifest.stat().st_size}
    return FrozenPredictionInputs(tmp_path, index, registry, {'development': 0}), source


def test_verified_input_identity_and_partial_later_target_do_not_change_model_inputs(tmp_path):
    dataset, _ = inputs(tmp_path, late_missing=True)
    row = dataset[0]
    assert row['input_valid'] and row['track_id'] == 7 and row['role_code'] == 0
    assert row['timestamp_us'] == 1700000000000000
    assert all(np.isfinite(value.numpy()).all() for value in row['inputs'][:8])
    assert np.isnan(row['inputs'][8][30].numpy()).all()


def test_changed_input_bytes_fail_the_frozen_checksum_before_loading(tmp_path):
    dataset, source = inputs(tmp_path)
    with source.open('ab') as stream:stream.write(b'changed')
    with pytest.raises(ValueError, match='NPZ changed'):dataset[0]


def test_nonfinite_neighbor_input_has_explicit_common_cohort_flag(tmp_path):
    dataset, _ = inputs(tmp_path, bad_neighbor=True)
    row = dataset[0]
    assert not row['input_valid'] and row['input_nonfinite_bits'] == 4
