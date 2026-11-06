import numpy as np
import pytest
from audit_prediction_collection import validate_identity, validate_values


def fixture():
    indexes = np.array([0, 2]);expected = {k: np.arange(4) + i for i, k in enumerate(('clip_code', 'receipt_row', 'track_id', 'timestamp_us', 'role_code'))}
    arrays = {k: value[indexes].copy() for k, value in expected.items()}
    arrays.update(index=indexes.copy(), input_valid=np.array([True, False]), input_nonfinite_bits=np.array([0, 8]),
                  target_history=np.zeros((2, 20, 12)), history_mask=np.ones((2, 20)), gt=np.zeros((2, 80, 2)), gt_mask=np.ones((2, 80)),
                  trajectories_demo=np.zeros((2, 6, 65, 2)), logits_demo=np.zeros((2, 6)))
    arrays['trajectories_demo'][1] = np.nan;arrays['logits_demo'][1] = np.nan
    return arrays, indexes, expected


def test_exact_source_identity_and_unknown_input():
    arrays, indexes, expected = fixture()
    assert validate_identity(arrays, indexes, expected) == dict(total=2, valid=1, invalid=1)
    validate_values(arrays, {'demo': 65})


@pytest.mark.parametrize('key', ['index', 'clip_code', 'receipt_row', 'track_id', 'timestamp_us', 'role_code', 'input_nonfinite_bits'])
def test_source_corruption_rejected(key):
    arrays, indexes, expected = fixture();arrays[key][0] += 1
    with pytest.raises(ValueError):validate_identity(arrays, indexes, expected)


@pytest.mark.parametrize('key', ['trajectories_demo', 'logits_demo', 'gt'])
def test_nonfinite_valid_output_or_observation_rejected(key):
    arrays, _, _ = fixture();arrays[key][0] = np.nan
    with pytest.raises(ValueError):validate_values(arrays, {'demo': 65})


def test_native_duration_and_invalid_prediction_rejected():
    arrays, _, _ = fixture()
    with pytest.raises(ValueError):validate_values(arrays, {'demo': 80})
    arrays['logits_demo'][1] = 0
    with pytest.raises(ValueError):validate_values(arrays, {'demo': 65})
