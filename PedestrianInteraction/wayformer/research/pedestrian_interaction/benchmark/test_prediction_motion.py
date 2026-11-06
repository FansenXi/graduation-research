import numpy as np
from analyze_prediction_motion import motion_features,describe


def test_selected_stationary_and_moving_oracle_remain_separate():
    t=np.arange(1,81)*.1;gt=np.stack([t,np.zeros(80)],axis=-1)[None]
    modes=np.stack([np.zeros((80,2)),gt[0]])[None]
    features,truth=motion_features(modes,np.array([[.9,.1]]),gt)
    assert np.allclose(features[0,1],[0,0,3,3])
    result=describe(features[:,1],truth[:,1],np.array([1.55]),np.array([0]),np.ones(1),3,.2,.5)
    assert result['top1_low_fraction_given_observed_moving']==1
    assert result['oracle_moving_fraction_given_selected_low_and_observed_moving']==1


def test_curved_motion_path_and_endpoint_are_distinct():
    x=np.r_[np.arange(1,16)*.1,np.arange(14,-1,-1)*.1,np.zeros(50)]
    gt=np.stack([x,np.zeros(80)],axis=-1)[None]
    features,truth=motion_features(gt[:,None],np.ones((1,1)),gt)
    assert np.isclose(truth[0,1,0],3) and np.isclose(truth[0,1,1],0)
