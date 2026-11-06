import numpy as np
import pytest
from consolidate_motion_scores import check_new_indexes,validate_score_block


def test_indexes_reject_repeated_missing_layout_and_wrong_source_range():
    seen=np.array([False,True,False]);check_new_indexes([0,2],seen)
    for indexes in [[0,0],[1],[3],[-1]]:
        with pytest.raises(ValueError):check_new_indexes(indexes,seen)


def test_event_unavailability_does_not_create_false_negatives_or_fake_scores():
    protocol=dict(methods=['cv','vehicle'],native_event_horizons={'vehicle':[1,3]})
    p=np.zeros((1,2,3,4),np.float32);p[:,1,2]=np.nan
    data=dict(index=np.array([0]),trajectory_metrics=np.zeros((1,2,3,4)),event_probability=p.copy(),event_ambiguity_mass=p.copy(),
              trajectory_eligible=np.ones((1,3),bool),event_context_coverage=np.ones((1,3),bool),reference_event_labels=np.zeros((1,2,3,4),np.int8),mode_probabilities=np.zeros((1,2,6)))
    data['mode_probabilities'][:,:,0]=1;assert validate_score_block(data,protocol)==1
    data['event_probability'][:,1,2]=0
    with pytest.raises(ValueError):validate_score_block(data,protocol)


def test_region_specific_unknown_context_is_preserved_per_event_family():
    protocol=dict(methods=['cv'],native_event_horizons={});coverage=np.ones((1,3,4),bool);coverage[:,:,1]=False
    labels=np.zeros((1,2,3,4),np.int8);labels[:,:,:,1]=-1;p=np.zeros((1,1,3,4));p[:,:,:,1]=np.nan
    data=dict(index=np.array([0]),trajectory_metrics=np.zeros((1,1,3,4)),event_probability=p.copy(),event_ambiguity_mass=p.copy(),trajectory_eligible=np.ones((1,3),bool),
              event_context_coverage=coverage,reference_event_labels=labels,mode_probabilities=np.array([[[1,0,0,0,0,0]]]))
    assert validate_score_block(data,protocol)==1
    data['reference_event_labels'][:,:,:,1]=0
    with pytest.raises(ValueError):validate_score_block(data,protocol)
