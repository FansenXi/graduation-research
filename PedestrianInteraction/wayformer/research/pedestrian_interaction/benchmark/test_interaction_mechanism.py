import copy,json
from pathlib import Path
import numpy as np
import pytest
from shapely.geometry import LineString,box
from interaction_mechanism import (WorldSnapshot,pack_parameters,ego_rollout,pedestrian_rollout,inferred_phase,
    generate_ego_plans,predict_responses,swept_rectangle_clearance,trajectory_clearances,crossing_time)
from run_interaction_probe import scenario_grid,snapshot_at,free_times,rollout_metrics


def config():return json.loads((Path(__file__).parents[1]/'configs/paired_interaction_probe_v1.json').read_text())


def initial_waiting(c,p,overlap=True):
    ego=np.array([-18.,0. if overlap else 10.,6.,0.,0.]);y=-1.8 if overlap else -3.5;v=0. if overlap else p[7]
    ped=np.array([0.,y,0.,v,float(inferred_phase(y,ego[1],overlap,p)),0.])
    return snapshot_at(ego[None],ped[None],np.array([0.]),0,6.,overlap)


def test_swept_collision_between_safe_endpoints_and_tangent():
    # A point traverses the complete rectangle in one step; both endpoints are outside.
    assert swept_rectangle_clearance(-4.,0.,4.,0.,2.,1.,.35)==-.35
    assert np.isclose(swept_rectangle_clearance(-4.,1.35,4.,1.35,2.,1.,.35),0.)
    assert np.isclose(swept_rectangle_clearance(0.,3.,0.,3.,2.,1.,.35),1.65)


def test_swept_geometry_against_independent_polygon_distance():
    rng=np.random.default_rng(31);rectangle=box(-2.45,-1.,2.45,1.)
    for points in rng.uniform(-7,7,size=(100,2,2)):
        expected=LineString(points).distance(rectangle)-.35
        assert np.isclose(swept_rectangle_clearance(*points.ravel(),2.45,1.,.35),expected,atol=1e-10)


def test_ego_command_limits_and_determinism():
    c=config();p=pack_parameters(c);initial=np.array([-18.,0.,6.,0.,0.])
    for action in range(3):
        e=ego_rollout(initial,action,6.,120,p)
        assert np.array_equal(e,ego_rollout(initial,action,6.,120,p))
        assert np.max(np.abs(np.diff(e[:,3])/p[0]))<=p[10]+1e-10
        assert (e[:,2]>=0).all() and (e[:,2]<=p[13]).all()
        assert e[:,4].min()>=-p[9]-1e-10 and e[:,4].max()<=p[8]+1e-10


def test_actual_response_is_prefix_causal():
    c=config();p=pack_parameters(c);s=initial_waiting(c,p);e=ego_rollout(s.ego,1,6.,100,p);other=e.copy();other[51:,0]+=50
    initial=np.r_[s.pedestrian,1.,0.]
    a=pedestrian_rollout(e,initial,1.2,.3,True,p);b=pedestrian_rollout(other,initial,1.2,.3,True,p)
    assert np.array_equal(a[:51],b[:51])


def test_independent_invariance_and_conditioned_response_change():
    c=config();p=pack_parameters(c);s=initial_waiting(c,p);plans=generate_ego_plans(s,50,p)
    for method in ['history_cv','independent_response']:
        r=predict_responses(s,plans,method,c,p).trajectories
        assert np.array_equal(r[0],r[1]) and np.array_equal(r[0],r[2])
    response=predict_responses(s,plans,'plan_conditioned_response',c,p).trajectories
    assert np.max(np.abs(response[0]-response[1]))>1.


def test_nonconflict_response_invariance_and_hidden_parameter_exclusion():
    c=config();p=pack_parameters(c);s=initial_waiting(c,p,False);plans=generate_ego_plans(s,50,p)
    for method in ['history_cv','independent_response','plan_conditioned_response']:
        a=predict_responses(s,plans,method,c,p).trajectories
        assert np.array_equal(a[0],a[1]) and np.array_equal(a[0],a[2])
    changed=copy.deepcopy(c);changed['initial_grid']['actual_gap_margin_s']=[99.];changed['initial_grid']['actual_safe_evidence_duration_s']=[99.]
    assert np.array_equal(predict_responses(s,plans,'plan_conditioned_response',c,p).trajectories,predict_responses(s,plans,'plan_conditioned_response',changed,p).trajectories)
    assert 'actual_gap_margin_s' not in WorldSnapshot.__dataclass_fields__


def test_future_or_misaligned_observation_is_rejected():
    c=config();p=pack_parameters(c);s=initial_waiting(c,p);e=s.ego_history.copy();e[0,0]=.1
    invalid=WorldSnapshot(s.time_s,s.ego,s.pedestrian,e,s.pedestrian_history,s.cruise_speed_mps,s.route_overlap)
    with pytest.raises(ValueError):generate_ego_plans(invalid,50,p)


def test_grid_complete_and_free_delay_and_arrival_time():
    c=config();p=pack_parameters(c);scenarios=scenario_grid(c,p)
    assert len(scenarios)==144 and len({s['scenario_id'] for s in scenarios})==144
    scene=next(s for s in scenarios if not s['route_overlap']);e0=np.array(scene['initial_ego']);h0=np.array(scene['initial_pedestrian'])
    ego=ego_rollout(e0,2,scene['cruise_speed_mps'],120,p);ped=pedestrian_rollout(ego,h0,.6,0.,False,p)
    a,b=free_times(e0,h0,scene['cruise_speed_mps'],120,p);metrics=rollout_metrics(ego,ped,p,a,b)
    assert metrics['ego_delay_s']==0 and metrics['pedestrian_delay_s']==0
    assert not metrics['collision'] and metrics['pedestrian_corridor_entry_s'] is None
    assert not metrics['crossing_event_applicable'] and not metrics['crossing_start_censored']
    assert np.isclose(crossing_time(np.array([-2.,0.,2.]),1.,.1),.15)


def test_complete_command_emits_bound_artifacts(tmp_path,monkeypatch):
    import hashlib
    from run_interaction_probe import main
    c=config();c['initial_grid']={
        'ego_distance_to_crossing_m':[18],'ego_speed_mps':[6],'pedestrian_phase':['no_route_overlap'],
        'actual_gap_margin_s':[1.2],'actual_safe_evidence_duration_s':[.3]}
    c['expected_initial_states']=1;c['simulation_horizon_s']=.6;c['prediction_horizon_s']=.5;c['replan_interval_s']=.2
    calibration=tmp_path/'calibration.json';calibration.write_text(json.dumps({'held_out_contexts_opened':0,'moving_absolute_quantiles':{'speed':[0,0,c['pedestrian_speed_mps']]}}))
    c['calibration_source']={'path':str(calibration),'sha256':hashlib.sha256(calibration.read_bytes()).hexdigest()}
    protocol=tmp_path/'protocol.json';protocol.write_text(json.dumps(c));out=tmp_path/'result'
    monkeypatch.setattr('sys.argv',['run_interaction_probe','--protocol',str(protocol),'--output',str(out)])
    main();s=json.loads((out/'summary.json').read_text())
    assert s['status']=='COMPLETE' and s['scenarios']==1 and s['paired_runs']==3 and s['rolling_runs']==3
    assert s['prediction_comparisons']==9 and s['decision_records']==9
    assert hashlib.sha256((out/'trajectories.npz').read_bytes()).hexdigest()==s['trajectories_sha256']
    assert len((out/'decision_trace.jsonl').read_text().splitlines())==9
    sensitivity=json.loads((out/'response_sensitivity.json').read_text())[0]
    assert sensitivity['censored_starts']==0 and sensitivity['not_applicable_starts']==3
    from audit_interaction_probe import main as audit
    target=tmp_path/'audit'
    monkeypatch.setattr('sys.argv',['audit_interaction_probe','--results',str(out),'--output',str(target)])
    audit();verified=json.loads((target/'summary.json').read_text())
    assert verified['passed'] and verified['counts']['causal_decisions_replayed']==9
    assert verified['counts']['published_rollouts']==9 and verified['counts']['initial_prediction_rows']==9
