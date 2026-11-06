import numpy as np
import pytest
from pathlib import Path
from freeze_behavior_benchmark import validate_anchor_arrays, validate_event, component_path


def test_project_and_peanut_relative_component_paths():
    root = Path('/project')
    assert component_path(root, dict(project_relative='batches/B050/schema.json')) == root / 'batches/B050/schema.json'
    assert component_path(root, dict(peanut_relative='wayformer/config.json')) == root / 'code/peanut/wayformer/config.json'


def test_join_requires_exact_identity_and_known_reference_context():
    motion = dict(track_id=np.array([1]), timestamp_us=np.array([0]), natural_receipt_rows=np.array([0]),
                  event_labels=np.zeros((1, 2, 3, 4), np.int8), trajectory_eligible=np.ones((1, 3), bool), event_context_coverage=np.ones((1, 3), bool))
    region = dict(track_id=np.array([1]), timestamp_us=np.array([0]), natural_receipt_rows=np.array([0]),
                  region_event_labels=np.zeros((1, 2, 3, 4), np.int8), region_context_coverage=np.ones((1, 3, 4), bool))
    assert validate_anchor_arrays(motion, region) == dict(emitted_anchors=1, natural_inputs=1)
    region['timestamp_us'][0] = 1
    with pytest.raises(ValueError):validate_anchor_arrays(motion, region)
    region['timestamp_us'][0] = 0;region['region_context_coverage'][0, 0, 0] = False
    with pytest.raises(ValueError):validate_anchor_arrays(motion, region)
    region['region_event_labels'][0, :, 0, 0] = -1
    validate_anchor_arrays(motion, region)


def test_event_evidence_interval_and_role_are_verified():
    e = dict(clip='v/date/clip', source_role='development', source_group='v/date', event_time_lower_us=0,
             event_time_us=1, event_time_upper_us=2, evidence_level='E0', quality_stratum='multi_frame_supported')
    roles = {'v/date/clip': ('development', 'v/date')}
    validate_event(e, roles, list(e))
    for key, value in [('source_role', 'reserved_test'), ('event_time_us', 3), ('evidence_level', 'E1')]:
        with pytest.raises(ValueError):validate_event(dict(e, **{key: value}), roles, list(e))
