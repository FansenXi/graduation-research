import numpy as np
import pytest
from pilot_case_pack import causal_context,evaluate_paths

def test_independent_target_and_ego_cutoffs_exclude_future():
 c=dict(track_id=np.array([7,7,7]),timestamp_us=np.array([0,1000000,2000000]),world_xy=np.array([[0.,0.],[1.,0.],[9.,9.]]),ego_timestamp_us=np.array([0,900000,1100000,2000000]),ego_xy=np.array([[0.,0.],[1.,1.],[5.,5.],[8.,8.]]),ego_yaw_rad=np.zeros(4),crosswalk_signed_distance_m=np.array([-2.,-1.,3.]),target_world_yaw_rad=np.zeros(3))
 first=causal_context(c,7,1000000)
 c['world_xy'][2]=999;c['ego_xy'][2:]=999;c['crosswalk_signed_distance_m'][2]=999
 second=causal_context(c,7,1000000)
 assert first['ego_timestamp_us'][-1]==900000
 for k in first:np.testing.assert_array_equal(first[k],second[k])

def test_best_candidate_does_not_change_selected_candidate_score():
 gt=np.c_[np.arange(1,31)*.1,np.zeros(30)];paths=np.stack([np.zeros_like(gt),gt])
 result=evaluate_paths(paths,np.array([.9,.1]),gt,np.ones(30))
 assert result['top_mode']==0 and result['best_ade_mode']==1
 assert result['top1_ADE_m']==pytest.approx(1.55)
 assert result['minK_ADE_m']==0 and result['best_mode_probability']==.1
 assert result['endpoint_along_gt_displacement_error_m']==pytest.approx(-3)

def test_incomplete_future_and_invalid_probability_are_rejected():
 gt=np.zeros((30,2));mask=np.ones(30);mask[8]=0
 with pytest.raises(ValueError):evaluate_paths(gt[None],np.ones(1),gt,mask)
 with pytest.raises(ValueError):evaluate_paths(gt[None],np.array([.3]),gt,np.ones(30))
def test_source_box_projection_and_behind_camera_filter():
 from export_pilot_case_frames import project_box
 cal=dict(Tvc=np.eye(4).tolist(),intrinsics=[100.,100.,50.,50.,0.,0.,0.,0.,0.],width=100,height=100)
 box=np.array([0.,0.,10.,2.,2.,2.,0.])
 result=project_box(box,cal)
 np.testing.assert_allclose(result['rect'],[50-100/9,50-100/9,50+100/9,50+100/9])
 transform=np.eye(4);transform[0,3]=2.
 moved=project_box(box,cal,transform)
 np.testing.assert_allclose(moved['rect'][::2],[50+100/11,50+300/9])
 box[2]=-10
 assert project_box(box,cal) is None