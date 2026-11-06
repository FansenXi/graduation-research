import json
from pathlib import Path
import numpy as np
import pytest
from motion_events import extract_motion_events, match_queries


def config():
    local = Path(__file__).parent / 'motion_event_rule_v1.json'
    path = local if local.exists() else Path(__file__).resolve().parents[1] / 'configs/motion_event_rule_v1.json'
    return json.loads(path.read_text())


def fixture(kind='start'):
    time = np.arange(-4., 4.01, .1)
    xy = np.zeros((len(time), 2))
    if kind == 'start':
        xy[:, 0] = np.maximum(time, 0.)
    elif kind == 'stop':
        xy[:, 0] = np.minimum(time, 0.)
    elif kind == 'turn':
        xy[:, 0] = np.minimum(time, 0.)
        xy[:, 1] = np.maximum(time, 0.)
    elif kind == 'reverse':
        xy[:, 0] = -np.abs(time)
    elif kind == 'walk':
        xy[:, 0] = time
    state = np.zeros((len(time), 9))
    state[:, :2], state[:, -1] = xy, 1
    t = 1700000000000000 + np.rint(time * 1e6).astype(np.int64)
    flags = np.zeros(len(t), dtype=np.uint16)
    return t, state, flags


@pytest.mark.parametrize('kind', ['start', 'stop'])
def test_position_refinement_removes_smoothed_velocity_timing_shift(kind):
    t, state, flags = fixture(kind)
    events, _ = extract_motion_events(t, state, flags, flags, config())
    selected = [e for e in events if e['event_type'] == kind]
    assert len(selected) == 1
    e = selected[0]
    assert abs(e['event_time_us'] - 1700000000000000) <= 100000
    assert e['event_time_lower_us'] <= 1700000000000000 <= e['event_time_upper_us']


@pytest.mark.parametrize('kind', ['turn', 'reverse'])
def test_direction_change_has_supported_motion_and_one_primary_event(kind):
    t, state, flags = fixture(kind)
    events, _ = extract_motion_events(t, state, flags, flags, config())
    assert len(events) == 1
    assert events[0]['event_type'] == kind
    assert abs(events[0]['event_time_us'] - 1700000000000000) <= 100000


def test_constant_motion_and_stationary_jitter_do_not_form_events():
    t, state, flags = fixture('walk')
    events, _ = extract_motion_events(t, state, flags, flags, config())
    assert events == []
    rng = np.random.default_rng(7)
    state[:, :2] = rng.normal(0, .01, (len(t), 2))
    events, _ = extract_motion_events(t, state, flags, flags, config())
    assert events == []


def test_rotation_and_translation_preserve_boundary_and_class():
    t, state, flags = fixture('start')
    original, _ = extract_motion_events(t, state, flags, flags, config())
    state[:, :2] = state[:, :2] @ np.array([[0., -1.], [1., 0.]]) + [37., 59.]
    transformed, _ = extract_motion_events(t, state, flags, flags, config())
    assert [(e['event_type'], e['event_time_us']) for e in original] == [(e['event_type'], e['event_time_us']) for e in transformed]


def test_missing_transition_observations_are_not_filled():
    t, state, flags = fixture('start')
    keep = np.abs(t - 1700000000000000) > 400000
    events, _ = extract_motion_events(t[keep], state[keep], flags[keep], flags[keep], config())
    assert not [e for e in events if e['event_type'] == 'start']


def test_query_tolerance_uses_integer_physical_time():
    t = np.array([1700000000000000, 1700000000100000])
    index, valid = match_queries(t, t + 5000, 5000)
    assert valid.all() and index.tolist() == [0, 1]


def test_single_position_outlier_is_not_sustained_locomotion():
    t, state, flags = fixture('stationary')
    state[len(t) // 2, 0] = 1.
    unresolved = []
    events, _ = extract_motion_events(t, state, flags, flags, config(), unresolved)
    assert events == []
    assert unresolved and all(e['reference_status'] == 'UNRESOLVED' for e in unresolved)


def test_noisy_position_transition_retains_reference_boundary():
    t, state, flags = fixture('start')
    state[:, :2] += np.random.default_rng(19).normal(0, .02, state[:, :2].shape)
    events, _ = extract_motion_events(t, state, flags, flags, config())
    selected = [e for e in events if e['event_type'] == 'start']
    assert len(selected) == 1
    assert abs(selected[0]['event_time_us'] - 1700000000000000) <= 100000
