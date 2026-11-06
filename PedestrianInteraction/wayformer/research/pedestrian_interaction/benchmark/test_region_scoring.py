import numpy as np
import score_behavior_regions as scorer
from test_causal_baselines import history,config as method_config
from test_forecast_regions import config as geometry_config
from forecast_regions import prepare_recorded_route
from scene_geometry import polygon_signed_distance,swept_ego_clearance,paired_ego_clearance
from calibrate_event_features import digest


def test_full_region_score_preserves_world_origin_family_coverage_and_native_duration(tmp_path,monkeypatch):
    n=2;seconds=np.arange(-20,81)*.1;times=np.arange(101,dtype=np.int64)*100000
    xy=np.concatenate([np.column_stack([2*seconds,seconds*0]),np.column_stack([50+2*seconds,20+seconds*0])])
    ego=np.column_stack([np.full(101,-20.),np.zeros(101)]);yaw=np.zeros(101);radius=np.full(202,.4);cfg=geometry_config()
    polygon=np.array([[.5,-1.],[10.,-1.],[10.,1.],[.5,1.]]);regions=[dict(family='crosswalk',vertices=polygon.tolist())]
    context=dict(track_id=np.repeat([7,8],101),timestamp_us=np.tile(times,2),world_xy=xy,target_world_yaw_rad=np.zeros(202),target_radius_m=radius,
        crosswalk_signed_distance_m=polygon_signed_distance(xy,polygon),road_area_signed_distance_m=np.full(202,np.nan),
        recorded_ego_route_clearance_m=swept_ego_clearance(xy,ego,yaw,radius,4.9,2.)[0],
        instantaneous_ego_clearance_m=paired_ego_clearance(xy,np.tile(ego,(2,1)),np.tile(yaw,2),radius,4.9,2.),
        ego_timestamp_us=times,ego_xy=ego,ego_yaw_rad=yaw)
    covered=np.ones((n,3,4),bool);covered[:,:,1]=False;labels=np.zeros((n,2,3,4),np.int8);labels[:,:,:,1]=-1;labels[0,:,:,0]=1
    source=dict(context=context,regions=regions,route=prepare_recorded_route(ego,yaw,4.9,2.),spans={7:(0,101),8:(101,202)},
        labels=dict(track_id=np.array([7,8]),timestamp_us=np.full(n,2000000),region_context_coverage=covered,region_event_labels=labels))
    monkeypatch.setattr(scorer,'source_context',lambda _:source)
    output=tmp_path/'output';output.mkdir();(output/'sidecars').mkdir()
    for key,value in dict(output=output,config=cfg,methods=method_config(),calibration=dict(acceleration_limit_mps2=.33,turn_rate_limit_radps=.47)).items():monkeypatch.setitem(scorer.WORKER,key,value)
    h=np.repeat(history((0.,2.)),n,axis=0);future=np.zeros((n,80,2));future[:,:,1]=np.arange(1,81)*.2
    data=dict(index=np.arange(n),clip_code=np.zeros(n,np.int64),receipt_row=np.arange(n),track_id=np.array([7,8]),timestamp_us=np.full(n,2000000),role_code=np.zeros(n,np.int64),
              input_valid=np.ones(n,bool),target_history=h,gt=future,gt_mask=np.ones((n,80)))
    for name in scorer.NATIVE:
        steps=65 if name==scorer.NATIVE[0] else 80;data['trajectories_'+name]=np.repeat(future[:,None,:steps],6,axis=1);data['logits_'+name]=np.zeros((n,6))
    folder=tmp_path/'rank_0/chunks';folder.mkdir(parents=True);path=folder/'chunk.npz';np.savez_compressed(path,**data)
    result=scorer.score_chunk(dict(path=str(path),sha256=digest(path)))
    assert result['counts']['inputs']==2 and result['counts'].get('source_kernel_mismatches',0)==0
    with np.load(result['output_path'],allow_pickle=False) as z:
        assert np.isnan(z['event_probability'][:,:,:,1]).all()
        m=scorer.METHODS.index(scorer.NATIVE[0]);assert np.isnan(z['event_probability'][:,m,2]).all()
        assert z['event_probability'][0,m,0,0]==1 and z['event_probability'][1,m,0,0]==0
        np.testing.assert_array_equal(z['observed_adapter_labels'][:,:,[0,2,3]],labels[:,1][:,:,[0,2,3]])
