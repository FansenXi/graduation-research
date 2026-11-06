import numpy as np
import pytest
from event_metrics import (binary_scores, event_macro_weights, event_probability_from_logits,
                           false_alarm_episodes, reliability, sustained_warning)


def test_extreme_logits_and_all_equal_modes():
    assert event_probability_from_logits([1, 0], [1000., -1000.]) == pytest.approx(1.)
    assert event_probability_from_logits([1, 0, 1, 0, 1, 0], np.zeros(6)) == pytest.approx(.5)


def test_unknown_labels_are_not_false_negative_examples():
    result = binary_scores([.9, np.nan, .1], [1, -1, 0], 1e-6)
    assert result['known'] == 2 and result['unknown'] == 1
    assert result['brier'] == pytest.approx(.01)
    with pytest.raises(ValueError):
        binary_scores([np.nan], [0], 1e-6)
    with pytest.raises(ValueError):
        binary_scores([.5], [2], 1e-6)


def test_macro_weight_is_invariant_to_duplicate_identical_anchors():
    w = event_macro_weights(['a', 'b'], ['start', 'stop'])
    x = binary_scores([.2, .8], [1, 1], 1e-6, w)
    w = event_macro_weights(['a', 'a', 'a', 'b'], ['start', 'start', 'start', 'stop'])
    y = binary_scores([.2, .2, .2, .8], [1, 1, 1, 1], 1e-6, w)
    assert x['brier'] == pytest.approx(y['brier'])
    assert sum(w) == pytest.approx(1.)


def test_reliability_includes_probability_one_and_empty_bins():
    r = reliability([0., 1.], [0, 1], [0., .25, .5, .75, 1.])
    assert r['ece'] == 0
    assert r['bins'][-1]['count'] == 1
    assert r['bins'][1]['mean_probability'] is None


def test_false_alarm_episodes_do_not_bridge_missing_time():
    r = false_alarm_episodes(['a'] * 3, [0, 100000, 1000000], [.9] * 3, [0] * 3, .5, .1, .15)
    assert r['episodes'] == 2
    assert r['scored_observed_person_seconds'] == pytest.approx(.3)
    with pytest.raises(ValueError):
        false_alarm_episodes(['a', 'a'], [0, 0], [.9, .9], [0, 0], .5, .1, .15)


def test_warning_lead_uses_causal_confirmation_time():
    r = sustained_warning([-400000, -300000, -200000], [.9] * 3, 0, 100000, .5, .2, .15)
    assert r['detected'] and r['run_start_us'] == -400000
    assert r['confirmed_at_us'] == -200000
    assert r['lead_lower_s'] == pytest.approx(.2)
    assert r['lead_upper_s'] == pytest.approx(.3)


def test_sparse_event_anchors_cannot_fabricate_sustained_warning():
    r = sustained_warning([-2000000, -1000000, -500000], [.9] * 3, 0, 0, .5, .2, .15)
    assert not r['detected']


def test_confirmation_at_event_boundary_is_not_anticipation():
    r = sustained_warning([-200000, -100000, 0], [.9] * 3, 0, 0, .5, .2, .15)
    assert not r['detected']
