import numpy as np
from score_behavior_motion import trajectory_errors


def test_top1_and_minimum_share_candidates_and_mask_incomplete_targets():
    gt=np.zeros((2,80,2));gt[1,10:]=np.nan
    prediction=np.zeros((2,2,80,2));prediction[:,0,:,0]=1
    eligible=np.array([[1,1,1],[1,0,0]],bool);p=np.array([[.6,.4],[.6,.4]])
    result=trajectory_errors(prediction,p,gt,eligible)
    np.testing.assert_allclose(result[0],[[1,1,0,0]]*3)
    np.testing.assert_allclose(result[1,0],[1,1,0,0]);assert np.isnan(result[1,1:]).all()
