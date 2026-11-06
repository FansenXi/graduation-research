import hashlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import numpy as np
import pytest
from audit_scene_geometry import WORKER, geometry_clip_impl


@pytest.mark.parametrize('empty', [False, True])
def test_complete_scene_writer_preserves_source_chain_regions_and_empty_clips(tmp_path, monkeypatch, empty):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
    from build_quality_manifests import state_flags
    config = json.loads((Path(__file__).resolve().parents[1] / 'configs/scene_geometry_calibration_v1.json').read_text())
    config['candidate_boundary_bands_m'] = [config['default_boundary_band_m']]
    config['candidate_state_durations_s'] = [config['default_state_duration_s']]
    config['candidate_clearance_margins_m'] = [config['default_clearance_margin_m']]
    recipe = {'max_horizontal_extent_m': 3., 'exclude_group_targets': True,
              'position_discontinuity': {'noise_allowance_m': 1., 'speed_allowance_mps': 10.},
              'velocity_disagreement': {'noise_allowance_m': 1., 'velocity_allowance_mps': 5.}}
    seconds = np.arange(-20, 81) / 10.
    t = 1700000000000000 + np.arange(-20, 81, dtype=np.int64) * 100000
    frames = [{'LIDAR_TOP': {'timestamp': int(stamp // 1000)}, 'RTK': {'transform_matrix': np.eye(4).tolist()}} for stamp in t]
    labels = {str(stamp // 1000): {'tracking_id': [7], 'bboxes': [[float(x + 3.), 0., 0., .5, .5, 1.7, 0.]]} for stamp, x in zip(t, seconds)}
    map_data = {'annotation': {'traffic_elements': [{'class': 'crosswalk', 'global_id': 3,
                'xyz': [[5., 7., 7., 5.], [-1., -1., 1., 1.], [0.] * 4]}], 'lines': []}}
    paths = SimpleNamespace(map_path=tmp_path / 'map.json', sync_path=tmp_path / 'sync.json', labels_path=tmp_path / 'labels.json')
    for path, value in [(paths.map_path, map_data), (paths.sync_path, [frames]), (paths.labels_path, labels)]:path.write_text(json.dumps(value))
    state = np.zeros((0 if empty else len(t), 9))
    if not empty:
        state[:, 0] = seconds + 3.;state[:, 2] = 1.;state[:, 4:7] = [.5, .5, 1.7];state[t == 1700000000000000, -1] = 1
    times = np.empty(0, dtype=np.int64) if empty else t
    cache = tmp_path / 'cache.npz'
    np.savez_compressed(cache, track_id=np.full(len(times), 7, dtype=np.int64), timestamp_us=times, state=state, receipt_sha256=np.asarray('receipt'))
    output = tmp_path / 'output';output.mkdir();(output / 'context').mkdir()
    values = {'config': config, 'recipe': recipe, 'sources': {'car/date/clip': '/unused'}, 'output': output,
              'upstream': SimpleNamespace(build_clip_paths_from_entry=lambda *_: paths), 'state_flags': state_flags}
    for key, value in values.items():monkeypatch.setitem(WORKER, key, value)
    entry = {'clip': 'car/date/clip', 'group': 'car/date', 'role': 'calibration', 'status': 'MATCHED',
             'cache_path': str(cache), 'cache_sha256': hashlib.sha256(cache.read_bytes()).hexdigest(),
             'receipt_sha256': 'receipt', 'counts': {'emitted_anchors': int(not empty)},
             'source_hashes': {name: hashlib.sha256(path.read_bytes()).hexdigest() for name, path in
                              [('map', paths.map_path), ('sync', paths.sync_path), ('labels', paths.labels_path)]}}
    result = geometry_clip_impl(entry)
    json.dumps(result, allow_nan=False)
    assert result['status'] == 'COMPLETE' and result['counts']['crosswalk_polygons'] == 1
    assert result['counts']['observations'] == len(times)
    with np.load(result['context_path'], allow_pickle=False) as z:
        np.testing.assert_allclose(z['target_world_yaw_rad'], np.zeros(len(times)))
        assert z['world_xy'].shape == (len(times), 2)
        assert len(z['ego_timestamp_us']) == len(t)
    if not empty:
        entries = [e for e in result['events'] if e['region_family'] == 'crosswalk' and e['reference_status'] == 'RULE_SUPPORTED']
        assert len(entries) == 1
