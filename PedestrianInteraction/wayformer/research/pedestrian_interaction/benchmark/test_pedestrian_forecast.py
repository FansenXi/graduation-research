"""Regression tests for the shared forecast and its clock/frame adapters."""
import json
from pathlib import Path

import numpy as np
import pytest

from pedestrian_forecast import (STEP_US, ForecastUnavailable, ObservationKey, TargetFrame,
                                 planar_observation, predict, recorded_observation)


def configs():
    here = Path(__file__).parent
    root = here if (here / "timed_transition_bank_v1.json").is_file() else here.parent / "configs"
    bank = json.loads((root / "timed_transition_bank_v1.json").read_text())
    policy = json.loads((root / "pedestrian_interaction_mvp_v1.json").read_text())["rule"]
    return bank, policy


def test_rotated_scene_anchor_is_inserted_once_and_first_prediction_is_future():
    key = ObservationKey("crossing", 3, 2_000_000)
    times = np.arange(21) * STEP_US
    points = np.column_stack((5. + times / 1e6, np.full(21, 8.)))
    obs = planar_observation(key, times, points, 0.)
    forecast = predict(obs, 3, "cv", *configs())
    np.testing.assert_allclose(forecast.paths[0], [[0., .1], [0., .2], [0., .3]], atol=1e-10)
    np.testing.assert_allclose(forecast.scene_paths(obs, 3)[0], [[7., 8.], [7.1, 8.], [7.2, 8.], [7.3, 8.]])


def test_short_history_uses_only_valid_segments_and_missing_current_is_rejected():
    key = ObservationKey("recorded", 1, 5_000_000)
    frame = TargetFrame(np.zeros(2), np.pi / 2)
    history = np.full((20, 12), np.nan)
    history[-1, :4] = [0., -.2, 0., 0.]
    mask = np.zeros(20)
    mask[-1] = 1.
    obs = recorded_observation(key, history, mask, frame)
    prediction = predict(obs, 5, "behavior_rule", *configs())
    assert prediction.evidence == "short_history_cv"
    np.testing.assert_allclose(prediction.paths[0, 0], [0., .2])
    mask[-1] = 0.
    with pytest.raises(ForecastUnavailable, match="missing_current_observation"):
        predict(recorded_observation(key, history, mask, frame), 5, "cv", *configs())


def test_planar_adapter_rejects_future_or_irregular_history():
    key = ObservationKey("crossing", 3, 200_000)
    for times in (np.array([100_000, 210_000]), np.array([99_000, 200_000])):
        with pytest.raises(ForecastUnavailable, match="invalid_planar_history_clock"):
            planar_observation(key, times, np.zeros((2, 2)), 0.)


def test_recorded_velocity_fit_cannot_cross_an_invalid_segment():
    key = ObservationKey("recorded", 1, 5_000_000)
    history = np.zeros((20, 12))
    history[-3, :4] = [0., 0., 0., 5.]
    history[-1, :4] = [0., -.2, 0., 0.]
    mask = np.r_[np.ones(18), 0., 1.]
    obs = recorded_observation(key, history, mask, TargetFrame(np.zeros(2), np.pi / 2))
    assert obs.valid.sum() == 2
    np.testing.assert_allclose(predict(obs, 1, "cv", *configs()).paths[0, 0], [0., .2])


def test_visible_slowing_changes_mode_and_transition_delay():
    key = ObservationKey("crossing", 3, 2_000_000)
    times = np.arange(21) * STEP_US
    progress = np.r_[np.arange(16) * .2, np.full(5, 3.)]
    obs = planar_observation(key, times, np.column_stack((np.zeros(21), progress)), np.pi / 2)
    forecast = predict(obs, 50, "behavior_rule", *configs())
    best = forecast.probabilities.argmax()
    assert forecast.evidence == "slowing"
    assert forecast.modes[best] == "stop_early"
    assert forecast.transition_delay_s[best] == .25
    assert np.isclose(forecast.probabilities.sum(), 1.)
