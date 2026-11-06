import json
from pathlib import Path
import numpy as np
import pytest
from causal_baselines import history_positions, position_history_statistics, simple_baselines, damped_state_prediction
from calibrate_causal_baselines import valid_position_histories


def history(velocity=(1., 0.)):
    xy = np.arange(-20, 1)[:, None] * .1 * np.asarray(velocity)[None]
    h = np.zeros((1, 20, 12));h[0, :, :2] = xy[:-1];h[0, :, 2:4] = xy[1:];h[0, :, 4:6] = velocity
    return h


def config():return json.loads((Path(__file__).resolve().parents[1] / 'configs/behavior_baseline_methods_v1.json').read_text())


def test_causal_velocities_and_same_candidate_budget():
    h = history();s = position_history_statistics(history_positions(h))
    np.testing.assert_allclose(s['recent_velocity'], [[1, 0]], atol=1e-12)
    np.testing.assert_allclose(s['acceleration'], [[0, 0]], atol=1e-12)
    b = simple_baselines(h, 80, config())
    assert b['multimodal_cv_6'].shape == (1, 6, 80, 2)
    np.testing.assert_allclose(b['multimodal_cv_6'][:, 0], b['history_fit_cv_1s'][:, 0])
    np.testing.assert_allclose(b['history_fit_cv_1s'][0, 0, -1], [8, 0], atol=1e-12)
    np.testing.assert_allclose(b['multimodal_cv_6'][0, 1], 0)


def test_rule_is_stationary_at_low_motion_and_cv_for_constant_motion():
    limits = dict(acceleration_limit_mps2=1., turn_rate_limit_radps=.5)
    h = history();np.testing.assert_allclose(damped_state_prediction(h, 80, config(), limits), simple_baselines(h, 80, config())['history_fit_cv_1s'], atol=1e-12)
    np.testing.assert_allclose(damped_state_prediction(history((.1, 0)), 80, config(), limits), 0)


def test_complete_history_rejects_gaps_flags_and_future_changes_do_not_exist_in_api():
    t = np.arange(31, dtype=np.int64) * 100000;xy = np.column_stack([t / 1e6, t * 0]);flags = np.zeros(len(t), int)
    histories, anchors = valid_position_histories(t, xy, flags, flags)
    assert len(histories) == 11 and anchors.tolist() == list(range(20, 31))
    altered = xy.copy();altered[25:] += 100
    np.testing.assert_array_equal(valid_position_histories(t, altered, flags, flags)[0][:5], histories[:5])
    flags[10] = 1
    assert not len(valid_position_histories(t, xy, flags, np.zeros(len(t)))[0])
    t[10] += 20000
    assert not len(valid_position_histories(t, xy, np.zeros(len(t)), np.zeros(len(t)))[0])


def test_discontinuous_or_unanchored_history_rejected():
    h = history();h[0, 1, 0] += 1
    with pytest.raises(ValueError):history_positions(h)
    h = history();h[:, :, :4] += 1
    with pytest.raises(ValueError):history_positions(h)
