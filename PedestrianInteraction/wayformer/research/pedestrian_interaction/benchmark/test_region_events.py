import numpy as np
from region_events import region_transition_candidates


def config():
    return {'boundary_band_m': .2, 'minimum_state_support_s': .3, 'dt_s': .1,
            'time_tolerance_s': .005, 'max_source_gap_s': .11, 'maximum_transition_interval_s': 2.}


def test_smooth_entry_has_a_crossing_interval_and_persistent_state_support():
    seconds = np.arange(-2., 2.01, .1)
    t = 1700000000000000 + np.rint(seconds * 1e6).astype(np.int64)
    flags = np.zeros(len(t), dtype=bool)
    entries, counts = region_transition_candidates(t, seconds, flags, flags, config())
    assert len(entries) == 1 and counts['RULE_SUPPORTED'] == 1
    e = entries[0]
    assert e['event_time_lower_us'] < 1700000000000000 < e['event_time_upper_us']
    assert abs(e['event_time_us'] - 1700000000000000) <= 100000


def test_source_gap_and_short_inside_excursion_remain_unresolved():
    seconds = np.arange(-2., 2.01, .1)
    t = 1700000000000000 + np.rint(seconds * 1e6).astype(np.int64)
    flags = np.zeros(len(t), dtype=bool)
    keep = np.abs(seconds) > .4
    entries, _ = region_transition_candidates(t[keep], seconds[keep], flags[keep], flags[keep], config())
    assert entries and entries[0]['reference_status'] == 'UNRESOLVED'
    assert 'source_quality_or_gap' in entries[0]['review_flags']
    signed = np.full(len(t), -.5);signed[20:22] = .5
    entries, _ = region_transition_candidates(t, signed, flags, flags, config())
    assert entries and entries[0]['reference_status'] == 'UNRESOLVED'


def test_boundary_only_and_initially_inside_are_not_entries():
    t = 1700000000000000 + np.arange(20) * 100000
    flags = np.zeros(len(t), dtype=bool)
    for signed in [np.zeros(len(t)), np.ones(len(t))]:
        entries, _ = region_transition_candidates(t, signed, flags, flags, config())
        assert entries == []
