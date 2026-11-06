"""Small CPU regressions for clocks and three inherited-platform adaptations."""
import argparse
from copy import deepcopy
from dataclasses import asdict, replace
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import traceback

import numpy as np

from action_time import (ClockContractError, ControlProposal, completed_motion_interval,
                         ego_visible_history, execute_tick, pedestrian_view)
from loop_adapter import adapt_initial, backup, observation_menu, recovery_gate


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def serial(value):
    if isinstance(value, np.ndarray): return value.tolist()
    if isinstance(value, np.generic): return value.item()
    if hasattr(value, "__dataclass_fields__"): return serial(asdict(value))
    if isinstance(value, dict): return {k:serial(v) for k,v in value.items()}
    if isinstance(value, (tuple,list)): return [serial(v) for v in value]
    return value


def rejected(call):
    try: call()
    except (ClockContractError, ValueError) as error: return str(error)
    raise AssertionError("Expected clock/scope rejection")


def main(args, result):
    assert os.environ.get("CUDA_VISIBLE_DEVICES") == ""
    sidecar = load(args.project / "batches/B103_response_data_adapter/src/response_sidecar.py", "b108_sidecar")
    product = args.project / "batches/B103_response_data_adapter/runs/R0001_data_product/product"
    dataset = sidecar.ResponseTransitionDataset(product)
    transition = dataset[0]
    assert transition["identity"]["case_id"] == "T02"
    assert transition["identity"]["learning_role"] == "development_diagnostic"
    public = ego_visible_history(transition)
    altered = deepcopy(transition)
    altered["labels"]["factual_ego_next_xy_m"] += 10000
    altered["labels"]["target_next_xy_m"] -= 10000
    altered["labels"]["factual_ego_next_timestamp_us"] += 9999999
    assert serial(public) == serial(ego_visible_history(altered))
    now = public["actual_cutoff_us"]
    before_error = rejected(lambda: completed_motion_interval(transition, now))
    end = max(int(transition["labels"]["target_next_timestamp_us"]),
              int(transition["labels"]["factual_ego_next_timestamp_us"]))
    interval = completed_motion_interval(transition, end)
    asynchronous = deepcopy(transition)
    asynchronous["observation"]["ego_timestamp_us"] -= 5000
    async_interval = completed_motion_interval(asynchronous,end)
    assert async_interval["decision_cutoff_us"] == now
    assert async_interval["ego_begin_us"] == int(transition["observation"]["ego_timestamp_us"][-1])-5000
    assert async_interval["pedestrian_begin_us"] == int(transition["observation"]["target_timestamp_us"][-1])
    assert abs(async_interval["ego_interval_dt_s"]-interval["ego_interval_dt_s"]-.005)<1e-10
    assert async_interval["pedestrian_interval_dt_s"] == interval["pedestrian_interval_dt_s"]
    poisoned = deepcopy(transition)
    poisoned["observation"]["factual_ego_next_xy_m"] = np.zeros(2)
    poison_error = rejected(lambda: ego_visible_history(poisoned))
    result["real_data_clock"] = dict(identity=transition["identity"],
        label_mutation_keeps_public_history=True, future_interval_rejected=before_error,
        completed_interval=interval, injected_label_rejected=poison_error,
        asynchronous_begin_regression=async_interval,
        visibility=dict(observable_to_ego=True, pedestrian_visibility="unknown"),
        source_arrival_clock="unknown; only measurement cutoff established")

    old = load(args.project / "batches/B097_pilot_closed_loop_response/run_closed_loop_v2.py", "b108_b097")
    sources = old.verified_sources()
    engine = old.load(sources["engine"], "b108_engine")
    rolling = old.load(sources["rolling"], "b108_rolling")
    scorer = old.load(sources["scorer"], "b108_scorer")
    full = old.load(sources["grid_builder"], "b108_grid")
    sys.path.insert(0, str(args.project / "batches/B069_recorded_geometry/decision"))
    base = old.load(sources["route_adapter"], "b108_base")
    geometry = old.load(sources["route_geometry"], "b108_geometry")
    design, original = old.read(sources["fixed_design"]), old.read(sources["cost"])
    common = engine.shared_parameters(design, original, old.read(sources["fixed_protocol"]))
    limits = design["vehicle_limits"]
    seed = dict(ego_route_xy_m=[(0.,0.),(200.,0.)],ego_route_s_m=[0.,200.],ego_s0_m=10.,
                conflict_s_m=40.,ego_goal_s_m=200.,ego_speed_mps=6.,ego_accel_mps2=-1.,
                vehicle_observed_acceleration_mps2=-1.,pedestrian_xy_m=(40.,-3.),
                pedestrian_vxy_mps=(0.,1.),pedestrian_phase="approach")
    old_error = rejected(lambda:base.adapt(seed,engine,common,1.))
    scene = adapt_initial(seed,engine,base,common,limits)
    scene = replace(scene,settings=dict(scene.settings,nominal_speed_mps=6.))
    assert scene.initial.acceleration == scene.initial_measured_a == -1.
    times = [i*.1 for i in range(51)]
    gate_config = dict(clear_confirmation_us=200000,maximum_observation_gap_us=150000,extra_clearance_m=0.)
    def history(at,progress):
        return [dict(time_us=at+k*100000,progress_m=progress,observable_to_ego=True) for k in (-2,-1,0)]
    blocked = history(0,scene.entry-.1)
    plans, unavailable, gate = observation_menu(engine,rolling,scene,design,scene.initial,0,times,
                                                old.ACTIONS,blocked,gate_config)
    assert set(plans) == set(old.ACTIONS) and not unavailable
    assert all(path[0] == scene.initial for path in plans.values())
    for path in plans.values(): rolling.bound_check(path,.1,limits,6.)
    result["initial_braking"] = dict(old_adapter_rejection=old_error,initial=scene.initial,
        preserved_initial_acceleration=True,candidates=list(plans),gate=gate,
        first_tick={k:v[1] for k,v in plans.items()},all_inherited_bounds_pass=True)

    stationary = engine.Vehicle(30.,0.,0.)
    held, missing, held_gate = observation_menu(engine,rolling,scene,design,stationary,7000000,times,
        old.ACTIONS,history(7000000,scene.entry-.1),gate_config)
    assert "release" not in held and all(abs(s.speed)<1e-8 for p in held.values() for s in p)
    resumed, _, resumed_gate = observation_menu(engine,rolling,scene,design,stationary,1000000,times,
        old.ACTIONS,history(1000000,scene.clear+.2),gate_config)
    assert set(resumed)=={"release"} and resumed["release"][-1].speed>0
    future_history = history(1000000,scene.clear+.2)+[dict(time_us=1100000,progress_m=scene.clear+2.,observable_to_ego=True)]
    future_gate_error = rejected(lambda:recovery_gate(future_history,1000000,scene.clear,gate_config))
    unknown = history(1000000,scene.clear+.2)
    unknown[-1]["observable_to_ego"] = False
    assert recovery_gate(unknown,1000000,scene.clear,gate_config)[0] is False
    result["observation_recovery"] = dict(blocked_after_old_release=held_gate,
        blocked_final_speed_mps=max(p[-1].speed for p in held.values()),
        clear_before_old_release=resumed_gate,clear_final_speed_mps=resumed["release"][-1].speed,
        future_history_rejected=future_gate_error,missing_visibility_prevents_release=True,
        threshold_role="engineering regression parameter, inherited 0.1s clock; no performance calibration claim")

    near = engine.Vehicle(37.,6.,0.)
    near_plans, near_missing, _ = observation_menu(engine,rolling,scene,design,near,0,times,old.ACTIONS,
                                                   history(0,scene.entry-.1),gate_config)
    assert set(near_plans)=={"maintain"} and set(near_missing)=={"early_stop","late_stop"}
    evaluated_backup = backup(engine,rolling,geometry,scene,near,design,times,(40.,0.))
    assert evaluated_backup["classification"]=="stop_buffer_unavailable_but_physical_braking"
    assert evaluated_backup["physically_executable"] and not evaluated_backup["stop_before_conflict"]
    assert evaluated_backup["stationary_pedestrian_witness_minimum_clearance_m"]<=0
    far_backup = backup(engine,rolling,geometry,scene,scene.initial,design,times,(40.,0.))
    assert far_backup["classification"]=="stop_before_conflict_feasible"
    result["backup_classification"] = dict(near_available=list(near_plans),near_unavailable=near_missing,
        near= {k:v for k,v in evaluated_backup.items() if k!="states"},
        far={k:v for k,v in far_backup.items() if k!="states"},
        emergency_brake_states=evaluated_backup["states"],
        scope="stationary pedestrian is a declared witness; no unavoidable-collision or global safety assertion")

    visibility = dict(range_m=60.,occlusion="none_explicit_scope",actor_count=1)
    car = engine.Vehicle(-15.,6.,0.)
    initial_row = dict(time_us=0,station_m=car.x,ego_xy_m=(car.x,0.),pedestrian_xy_m=(0.,-1.8),
                       speed_mps=car.speed,observed_acceleration_mps2=0.)
    actors = [engine.Pedestrian(-1.8,"waiting"),engine.Pedestrian(-1.8,"waiting")]
    branch = []
    for j,actor in zip((0.,-4.),actors):
        proposal = ControlProposal(0,0,100000,j,str(j))
        nxt,row,log = execute_tick(engine,car,actor,[initial_row],proposal,0,common,
                                    "brake_and_gap",2,visibility)
        branch.append(dict(next_vehicle=nxt,next_visible_row=row,pedestrian_y_m=actor.y,log=log))
    assert serial(branch[0]["log"]["pedestrian_public_view"])==serial(branch[1]["log"]["pedestrian_public_view"])
    assert branch[0]["pedestrian_y_m"]==branch[1]["pedestrian_y_m"]
    assert branch[0]["next_vehicle"]!=branch[1]["next_vehicle"]
    assert pedestrian_view(100000,[initial_row,branch[0]["next_visible_row"]],(0.,actors[0].y),visibility)!=pedestrian_view(
        100000,[initial_row,branch[1]["next_visible_row"]],(0.,actors[1].y),visibility)
    invisible = pedestrian_view(0,[initial_row],(0.,-1.8),dict(visibility,range_m=1.))
    assert not invisible["ego_visible_now"]
    delay_error = rejected(lambda:execute_tick(engine,car,actors[0],[initial_row],
          ControlProposal(0,1000,100000,0.,"delay"),0,common,"brake_and_gap",2,visibility,delay_us=1000))
    result["simultaneous_tick"] = dict(visibility=visibility,command_delay_us=0,
        h0_public_view_equal=True,h0_pedestrian_motion_equal=True,next_vehicle_motion_differs=True,
        h1_public_view_changes_only_after_executed_interval=True,branches=branch,
        outside_range_masks_vehicle=True,nonzero_delay_rejected=delay_error,
        coordinate_scope="straight inherited B064 tick; Route used by initial-state and backup adapters")

    fixture = next(s for s in design["scenes"] if s["id"]=="approaching_curb_brake_timing")
    fixed_rows, rolling_rows = [], []
    fixed = old.fixed_action_arms(engine,design,common,"approach_fixture",fixture,fixture["actions"],
                                  "brake_and_gap",.2,fixed_rows.append)
    prior = old.read(sources["prior"])["predictive_prior"]
    rolled = old.summarize_rolling(full,rolling,scorer,engine,fixture,design,original,common,
        fixture["actions"],prior,"approach_fixture","brake_and_gap",.2,{},rolling_rows.append)
    result["inherited_b097_audit"] = dict(fixed_truncated_prefix_checks=fixed["truncated_prefix_checks"],
        fixed_contrasts=fixed["contrasts"],verified_rolling_decisions=rolled["decisions"],
        shared_prefix_samples=rolled["same_visible_prefix_samples"],
        scope="unchanged inherited fixture checks retained alongside adapter-specific regressions")
    (args.output/"adapter_trace.json").write_text(json.dumps(serial(result),ensure_ascii=False,indent=2,allow_nan=False)+"\n")
    paths=[sources[k] for k in ("engine","rolling","route_geometry","route_adapter","fixed_design","fixed_protocol")]
    paths.extend([Path(sidecar.__file__),Path(old.__file__),product/"release.json"])
    paths.extend(sorted(Path(__file__).parent.glob("*.py")))
    result["source_hashes"]=[dict(path=str(p),sha256=hashlib.sha256(p.read_bytes()).hexdigest()) for p in paths]
    result["runtime"]=dict(pid=os.getpid(),nice=os.getpriority(os.PRIO_PROCESS,0),
        omp=os.environ.get("OMP_NUM_THREADS"),gpu=[],optimizer_steps=0)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--project",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args()
    args.output.mkdir(parents=True,exist_ok=False)
    result=dict(started_utc=datetime.now(timezone.utc).isoformat())
    try:
        main(args,result)
        result.update(status="PASS",exit_code=0)
    except Exception as error:
        result.update(status="FAIL",exit_code=1,error=str(error),traceback=traceback.format_exc())
    result["finished_utc"]=datetime.now(timezone.utc).isoformat()
    (args.output/"receipt.json").write_text(json.dumps(serial(result),ensure_ascii=False,indent=2,allow_nan=False)+"\n")
    print(json.dumps({"status":result["status"],"exit_code":result["exit_code"]}),flush=True)
    raise SystemExit(result["exit_code"])
