import pytest
import hashlib
import numpy as np
import complete_scene_context as completion
from complete_scene_context import check_reuse_configuration
from test_region_support import fixture, POLICY


def test_reuse_requires_unchanged_geometry_semantics_and_frozen_scope():
    parent = dict(status='CALIBRATION_ONLY', version='old', default_boundary_band_m=.2, ego_width_m=2., dt_s=.1)
    config = dict(parent, status='FROZEN_FOR_BENCHMARK', source_scope='all', version='new')
    check_reuse_configuration(config, parent)
    for key, value in [('ego_width_m', 1.9), ('default_boundary_band_m', .1), ('dt_s', .2), ('status', 'DRAFT'), ('source_scope', 'development')]:
        with pytest.raises(ValueError):check_reuse_configuration(dict(config, **{key: value}), parent)


def test_reused_context_has_new_frozen_identity_and_schema_without_mutation(tmp_path, monkeypatch):
    context, event = fixture();path = tmp_path / 'context.npz';np.savez(path, **context)
    checksum = hashlib.sha256(path.read_bytes()).hexdigest()
    event.update(event_id='original', clip='vehicle/date/clip', source_role='calibration', target_radius_m=.4, clearance_margin_m=None)
    row = dict(status='COMPLETE', cache_sha256='cache', context_path=str(path), context_sha256=checksum,
               source_hashes=dict(map='map', sync='sync', labels='labels'), events=[event])
    monkeypatch.setitem(completion.WORKER, 'reuse', {'vehicle/date/clip': row})
    monkeypatch.setitem(completion.WORKER, 'quality_policy', POLICY)
    monkeypatch.setitem(completion.WORKER, 'config', dict(version='frozen', ego_length_m=4.9, ego_width_m=2.))
    entry = dict(clip='vehicle/date/clip', status='MATCHED', role='calibration', group='vehicle/date',
                 cache_sha256='cache', source_hashes=row['source_hashes'])
    result = completion.complete_clip(entry);assert result['status'] == 'COMPLETE'
    new = result['events'][0]
    assert new['event_id'] != 'original' and event['event_id'] == 'original'
    assert new['quality_stratum'] == 'multi_frame_supported'
    assert new['coordinate_frame'] == 'source_RTK_world' and len(new['region_geometry_sha256']) == 64
    assert new['member_candidate_occurrence_ids'] == ['original']
    path.write_bytes(b'changed')
    assert completion.complete_clip(entry)['status'] == 'FAILED'
