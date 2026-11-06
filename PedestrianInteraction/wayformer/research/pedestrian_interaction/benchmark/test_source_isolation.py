import numpy as np
import pytest
import hashlib
import json
from types import SimpleNamespace
from audit_source_isolation import duplicate_observation_groups, audit_group, WORKER


def test_repeated_actor_and_timestamp_across_clips_keeps_all_duplicate_members():
    ids = np.array([7, 7, 8, 7, 7]);time = np.array([100, 200, 100, 100, 100]);clips = np.array([0, 0, 0, 1, 2])
    duplicates = duplicate_observation_groups(ids, time, clips)
    assert len(duplicates) == 1 and set(duplicates[0]) == {0, 3, 4}


def test_other_actors_and_times_are_separate_source_observations():
    assert duplicate_observation_groups([7, 8, 7], [100, 100, 200], [0, 1, 2]) == []


def test_repeated_key_inside_one_clip_is_a_release_error():
    with pytest.raises(ValueError, match='within one clip'):
        duplicate_observation_groups([7, 7], [100, 100], [0, 0])


@pytest.mark.parametrize('same_actor', [True, False])
def test_cross_date_sensor_key_can_cross_source_roles_even_when_tracking_ids_differ(tmp_path, monkeypatch, same_actor):
    (tmp_path / 'duplicates').mkdir();monkeypatch.setitem(WORKER, 'output', tmp_path)
    shards = [];source_paths = {}
    for index, role in enumerate(['calibration', 'reserved_test']):
        sidecar = tmp_path / (str(index) + '.npz')
        np.savez_compressed(sidecar, track_id=np.array([7 if same_actor else 7 + index]), timestamp_us=np.array([1700000000000000], dtype=np.int64),
                            natural_receipt_rows=np.array([0]), natural_npz_sha256=np.zeros((1, 32), dtype=np.uint8))
        sync = tmp_path / (str(index) + '.sync.json')
        sync.write_text(json.dumps([[{'LIDAR_TOP': {'timestamp': 1700000000000}}]]))
        source_input = tmp_path / str(index);source_paths[str(source_input)] = sync
        receipt = tmp_path / (str(index) + '.receipt.json')
        receipt.write_text(json.dumps({'input': str(source_input), 'input_hashes': {'sync': hashlib.sha256(sync.read_bytes()).hexdigest()}}))
        shards.append({'clip': 'car/date' + str(index) + '/clip', 'source_group': 'car/date' + str(index), 'role': role,
                       'samples': 1, 'sidecar_path': str(sidecar), 'sidecar_sha256': hashlib.sha256(sidecar.read_bytes()).hexdigest(),
                       'receipt_path': str(receipt), 'receipt_sha256': hashlib.sha256(receipt.read_bytes()).hexdigest()})
    monkeypatch.setitem(WORKER, 'upstream', SimpleNamespace(build_clip_paths_from_entry=lambda path, *_: SimpleNamespace(sync_path=source_paths[str(path)])))
    result = audit_group(('car', shards))
    assert result['status'] == 'COMPLETE'
    assert result['cross_role_duplicate_key_groups'] == int(same_actor)
    assert result['unique_source_observation_keys'] == (1 if same_actor else 2)
    assert result['cross_role_shared_frame_groups'] == 1 and result['cross_date_shared_frame_groups'] == 1
