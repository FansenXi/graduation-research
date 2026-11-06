import numpy as np
import hashlib
import pytest
import build_region_anchors as builder
from build_region_anchors import complete_geometry_context, region_binary_labels


def test_complete_geometry_requires_both_query_edges_and_every_inner_observation():
    t = np.arange(101, dtype=np.int64) * 100000;known = np.ones(len(t), dtype=bool);a = np.array([2000000, 3000000])
    assert complete_geometry_context(t, known, a, [1, 3, 6], 2, 2, 5000).tolist() == [[True, True, True], [True, True, False]]
    known[40] = False
    assert not complete_geometry_context(t, known, a, [1], 2, 2, 5000).any()
    assert not complete_geometry_context(t, np.zeros(len(t), dtype=bool), a, [1], 2, 2, 5000).any()


def test_limited_regions_censor_primary_negatives_and_missing_geometry_is_unknown():
    e = dict(event_type='crosswalk_entry', event_time_lower_us=500000, event_time_upper_us=700000, quality_stratum='limited_support')
    covered = np.ones((1, 1, 4), dtype=bool);covered[:, :, 1] = False
    labels = region_binary_labels(np.array([0]), covered, [1], [e], [])
    assert labels[0, 0, 0].tolist() == [1, -1, 0, 0]
    assert labels[0, 1, 0].tolist() == [-1, -1, 0, 0]
    e['quality_stratum'] = 'multi_frame_supported'
    assert region_binary_labels(np.array([0]), covered, [1], [e], [dict(e, event_time_lower_us=100000)])[0, 1, 0, 0] == 1


def test_region_boundaries_intersecting_query_are_unknown():
    e = dict(event_type='ego_route_corridor_entry', event_time_lower_us=-100000, event_time_upper_us=100000, quality_stratum='multi_frame_supported')
    labels = region_binary_labels(np.array([0]), np.ones((1, 1, 4), bool), [1], [e], [])
    assert labels[0, :, 0, 2].tolist() == [-1, -1]


@pytest.mark.parametrize('empty', [False, True])
def test_complete_region_sidecar_and_fixed_lead_association(tmp_path, monkeypatch, empty):
    n = int(not empty);context = tmp_path / 'geometry.npz';parent = tmp_path / 'anchors.npz'
    t = np.arange(101, dtype=np.int64) * 100000
    np.savez(context, track_id=np.full(len(t), 7), timestamp_us=t,
             crosswalk_signed_distance_m=np.arange(len(t)) * .1 - 2.5,
             road_area_signed_distance_m=np.full(len(t), np.nan),
             recorded_ego_route_clearance_m=np.ones(len(t)), instantaneous_ego_clearance_m=np.ones(len(t)))
    np.savez(parent, track_id=np.full(n, 7), timestamp_us=np.full(n, 2000000),
             trajectory_eligible=np.ones((n, 3), bool), event_context_coverage=np.ones((n, 3), bool),
             natural_receipt_rows=np.arange(n), receipt_sha256=np.asarray('receipt'))
    checksum = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
    output = tmp_path / 'output';output.mkdir();(output / 'sidecars').mkdir()
    monkeypatch.setitem(builder.WORKER, 'output', output)
    monkeypatch.setitem(builder.WORKER, 'protocol', dict(observation=dict(event_query_horizons_s=[1., 3., 6.], time_tolerance_s=.005,
                        history_s=2., event_confirmation_context_s=2.), fixed_lead_anchors=dict(lead_s=[2., 1., .5])))
    event = dict(event_id='event', track_id=7, event_type='crosswalk_entry', quality_stratum='multi_frame_supported',
                 event_time_us=2500000, event_time_lower_us=2400000, event_time_upper_us=2600000)
    entry = dict(clip='v/date/clip', role='development', source_group='v/date',
                 anchors=dict(sidecar_path=str(parent), sidecar_sha256=checksum(parent), receipt_sha256='receipt'),
                 geometry=dict(context_path=str(context), context_sha256=checksum(context)), events=[] if empty else [event], uncertain=[])
    result = builder.anchor_clip_impl(entry)
    assert result['status'] == 'COMPLETE' and result['counts']['emitted_anchors'] == n
    with np.load(result['sidecar_path'], allow_pickle=False) as z:
        assert z['region_event_labels'].shape == (n, 2, 3, 4)
        if not empty:assert z['region_event_labels'][0, 1, 0].tolist() == [1, -1, 0, 0]
    if not empty:
        assert [a['status'] for a in result['associations']] == ['MISSING_EMITTED_ANCHOR', 'MISSING_EMITTED_ANCHOR', 'MATCHED']
        assert result['associations'][2]['actual_lead_lower_s'] == .4
