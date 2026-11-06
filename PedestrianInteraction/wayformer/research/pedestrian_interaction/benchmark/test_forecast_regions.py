import json
from pathlib import Path
import numpy as np
from forecast_regions import ring_distances,prepare_recorded_route,static_signed_distance,region_event_batch,region_events_for_signals,world_region_signals
from scene_geometry import polygon_signed_distance,swept_ego_clearance,target_local_to_world,paired_ego_clearance
from region_events import region_transition_candidates


def config():return json.loads((Path(__file__).resolve().parents[1]/'configs/scene_geometry_v1.json').read_text())


def test_compiled_polygon_and_buffered_route_preserve_source_states():
    rng=np.random.default_rng(12);points=rng.uniform(-12,12,(3000,2));vertices=np.array([[-1.,-1.],[2.,-1.],[2.,3.],[-1.,3.]])
    np.testing.assert_allclose(ring_distances(points,vertices,np.array([0,4])),polygon_signed_distance(points,vertices),atol=1e-12)
    ego=np.array([[-5.,0.],[-2.,0.],[0.,0.],[4.,3.],[8.,3.]])
    yaw=np.array([0.,0.,.3,.6,0.]);radii=rng.uniform(.2,.7,len(points));cfg=config()
    route=prepare_recorded_route(ego,yaw,cfg['ego_length_m'],cfg['ego_width_m'])
    old=.5-swept_ego_clearance(points,ego,yaw,radii,4.9,2.)[0]
    new=static_signed_distance(points,'ego_route_corridor',[],route,radii,cfg)
    state=lambda a:np.where(a<-.2,0,np.where(a>.2,1,-1))
    np.testing.assert_array_equal(state(old),state(new));np.testing.assert_array_equal(old>=0,new>=0)


def test_regular_region_kernel_matches_source_transition_intervals():
    rng=np.random.default_rng(93);time=np.arange(-20,51,dtype=np.int64)*100000;cfg=config();cases=[]
    for i in range(384):
        x=(time/1e6-rng.uniform(-1,4))*rng.uniform(.1,2)+rng.normal(0,.05,len(time))
        if i%3==0:x=np.sin(x)*rng.uniform(.1,2)
        cases.append(x)
    cases=np.asarray(cases);present,ambiguous,onset=region_event_batch(cases,3.,.1,.2,3,4,20)
    rule=dict(boundary_band_m=.2,minimum_state_support_s=.3,dt_s=.1,time_tolerance_s=.005,max_source_gap_s=.11,maximum_transition_interval_s=2.)
    for i,values in enumerate(cases):
        events,_=region_transition_candidates(time,values,np.zeros(len(time),bool),np.zeros(len(time),bool),rule)
        p=False;a=False;o=np.full(3,np.nan)
        for e in events:
            if e['event_time_upper_us']>0 and e['event_time_lower_us']<=3000000:a=True
            if e['reference_status']=='RULE_SUPPORTED' and e['event_time_lower_us']>0 and e['event_time_upper_us']<=3000000:
                candidate=np.array([e['event_time_us'],e['event_time_lower_us'],e['event_time_upper_us']])/1e6
                if not p or candidate[0]<o[0]:o=candidate
                p=True
        if p:a=False
        assert present[i]==p and ambiguous[i]==a
        np.testing.assert_allclose(onset[i],o,atol=1e-12,equal_nan=True)


def test_world_projection_safe_skip_and_same_time_ego_are_source_equivalent():
    cfg=config();length=51;local=np.zeros((2,2,length,2));local[0,1,:,1]=np.linspace(-2,3,length);local[1,:,0]=[0,0]
    origin=np.array([[0.,0.],[100.,100.]]);heading=np.array([0.,1.]);radius=np.array([.4,.5]);anchor=np.array([2000000,2000000])
    context=dict(ego_timestamp_us=np.arange(51,dtype=np.int64)*100000,ego_xy=np.column_stack([np.linspace(-5,5,51),np.zeros(51)]),ego_yaw_rad=np.zeros(51))
    regions=[dict(family='crosswalk',vertices=[[-1,-1],[2,-1],[2,1],[-1,1]])];route=prepare_recorded_route(context['ego_xy'],context['ego_yaw_rad'],4.9,2.)
    current=np.full((2,4),np.nan)
    current[:,0]=static_signed_distance(origin,'crosswalk',regions,route,radius,cfg)
    current[:,2]=.5-swept_ego_clearance(origin,context['ego_xy'],context['ego_yaw_rad'],radius,4.9,2.)[0]
    values,skips=world_region_signals(local,origin,heading,radius,anchor,current,context,regions,route,cfg)
    assert skips['crosswalk']>=2 and np.isnan(values[:,:,:,1]).all()
    for row in range(2):
        for mode in range(2):
            world=target_local_to_world(local[row,mode],origin[row],heading[row]);old=static_signed_distance(world,'crosswalk',regions,route,radius[row],cfg)
            np.testing.assert_array_equal(np.where(values[row,mode,:,0]<-.2,0,np.where(values[row,mode,:,0]>.2,1,-1)),np.where(old<-.2,0,np.where(old>.2,1,-1)))
            proximity=.5-paired_ego_clearance(world,context['ego_xy'],context['ego_yaw_rad'],radius[row],4.9,2.)
            np.testing.assert_allclose(values[row,mode,:,3],proximity,atol=1e-12)
    result=region_events_for_signals(values,1,cfg)
    assert result['present'].shape==(2,2,4)
