"""Receding-horizon comparison in the frozen two-family synthetic crossing."""
import argparse
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import sys


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_module(path):
    spec = importlib.util.spec_from_file_location("initial_planner", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def bound_check(path, dt, limits, speed):
    for i, state in enumerate(path):
        if not (-1e-7 <= state.speed <= speed + 1e-7):
            raise ValueError(f"Invalid speed: {state}")
        if not (-limits["max_deceleration_mps2"] - 1e-7 <= state.acceleration
                <= limits["max_acceleration_mps2"] + 1e-7):
            raise ValueError(f"Invalid acceleration: {state}")
        if i and abs(state.acceleration - path[i-1].acceleration) > dt * limits["max_abs_jerk_mps3"] + 1e-7:
            raise ValueError(f"Invalid sampled jerk: {state}")


def settle(state, delta, maximum, jerk):
    """Solve a bounded jerk speed change with observed initial acceleration."""
    sign = math.copysign(1., delta)
    initial = sign * state.acceleration
    peak = min(maximum, math.sqrt(jerk * abs(delta) + initial * initial / 2.))
    if peak <= 1e-7:
        return []
    rise = (peak - initial) / jerk
    residual = abs(delta) - (peak*peak - initial*initial/2.) / jerk
    if rise < -1e-8 or residual < -1e-8:
        raise ValueError("State cannot settle within the speed bound")
    return [(max(0., rise), sign * jerk), (max(0., residual / peak), 0.), (peak / jerk, -sign * jerk)]


def advance(state, segments):
    for duration, jerk in segments:
        state = state.advance(duration, jerk)
    return state


def sample(initial, segments, times):
    values, boundary, state = [], 0., initial
    for duration, jerk in [*segments, (times[-1], 0.)]:
        while len(values) < len(times) and times[len(values)] <= boundary + duration + 1e-9:
            values.append(state.advance(max(0., times[len(values)] - boundary), jerk))
        if len(values) == len(times):
            return values
        state = state.advance(duration, jerk)
        boundary += duration
    raise ValueError("Incomplete control samples")


def menu(engine, scene, design, settings, observed, now, times, actions):
    limits = design["vehicle_limits"]
    jerk, nominal = limits["max_abs_jerk_mps3"], scene["vehicle_speed_mps"]
    release_s = design["action_profiles"]["early_stop"]["restart_time_s"]
    neutral = [(abs(observed.acceleration)/jerk, -math.copysign(jerk, observed.acceleration))]
    plans, unavailable = {}, {}
    if now >= release_s - 1e-9:
        resume = settle(observed, max(0., nominal-observed.speed), limits["max_acceleration_mps2"], jerk)
        plans["release"] = sample(observed, resume, times)
        unavailable = {action: "fixed_release_time" for action in actions}
    else:
        for action in actions:
            delay = design["action_profiles"][action]["brake_start_s"]
            if delay is None:
                plans[action] = sample(observed, neutral, times)
                continue
            prefix = []
            if delay:
                release = min(delay, neutral[0][0])
                prefix = [(release, neutral[0][1]), (delay-release, 0.)]
            brake_state = advance(observed, prefix)
            stop = settle(brake_state, -max(0.,brake_state.speed), limits["max_deceleration_mps2"], jerk)
            stopped = advance(brake_state, stop)
            hold = release_s - now - sum(duration for duration, _ in [*prefix, *stop])
            if hold <= 0.:
                unavailable[action] = "no_hold_before_fixed_release"
            elif settings["crossing_x"] - settings["length_offset"] - stopped.x < settings["stop_buffer"] - 1e-8:
                unavailable[action] = "inadequate_stop_buffer"
            else:
                accel = engine.speed_change(nominal, limits["max_acceleration_mps2"], jerk)
                plans[action] = sample(observed, [*prefix, *stop, (hold, 0.), *accel], times)
        if not plans:
            plans["continuation"] = sample(observed, neutral, times)
    for plan in plans.values():
        bound_check(plan, design["clock_s"], limits, nominal)
        if plan[0] != observed:
            raise ValueError("Candidate does not start from the observed vehicle")
    return plans, unavailable


def visible_phase(scene, y, settings):
    if scene["phase"] == "no_route_overlap":
        return "no_route_overlap"
    curb = settings["near_curb"]
    if y < curb - 1e-9:
        return "approach"
    return "committed" if y > curb + 1e-9 else "waiting"


def predict(engine, scene, hypothesis, settings, history, positions, times, prior):
    dt = times[1]
    observed = [engine.ObservedVehicle(car.x, car.speed, (car.speed-history[max(0,i-1)].speed)/dt)
                for i, car in enumerate(history)]
    forecasts = []
    for item in prior:
        kind = item["kind"]
        steps = round(item["confirmation_s"]/dt)
        evidence = 0
        for previous, position in zip(observed[:-1], positions[:-1], strict=True):
            if visible_phase(scene, position, settings) != "waiting":
                evidence = 0
                continue
            probe = engine.Pedestrian(position, "waiting")
            probe.decide(previous, 0., steps, kind, settings)
            evidence = min(steps, evidence + 1) if probe.evidence_steps else 0
        actor = engine.Pedestrian(positions[-1], visible_phase(scene, positions[-1], settings), evidence)
        trace = []
        for i, car in enumerate(hypothesis):
            obs = observed[-1] if not i else engine.ObservedVehicle(
                car.x, car.speed, (car.speed-hypothesis[i-1].speed)/dt)
            actor.decide(obs, times[i], steps, kind, settings)
            trace.append((actor.y, actor.phase, actor.evidence_steps, actor.commit_s))
            if i + 1 < len(hypothesis):
                actor.move(dt, settings)
        forecasts.append(trace)
    return forecasts


def one_run(initial, engine, scene, config, design, original, settings, method, kind, confirmation):
    dt = design["clock_s"]
    stride = round(design["replan_period_s"]/dt)
    times = [i*dt for i in range(round(design["execution_horizon_s"]/dt)+1)]
    forecast_times = times[:round(design["forecast_horizon_s"]/dt)+1]
    initial_vehicle = engine.Vehicle(settings["crossing_x"]-scene["vehicle_center_distance_m"], scene["vehicle_speed_mps"])
    actor = engine.Pedestrian(scene["pedestrian_y_m"], scene["phase"])
    cars, trace, decisions = [initial_vehicle], [], []
    prior = config["predictive_prior"]
    weights = [item["weight"] for item in prior]
    for i, now in enumerate(times):
        car = cars[i]
        measured = engine.ObservedVehicle(car.x, car.speed, (car.speed-cars[max(0,i-1)].speed)/dt)
        actor.decide(measured, now, round(confirmation/dt), kind, settings)
        trace.append((actor.y, actor.phase, actor.evidence_steps, actor.commit_s))
        if i == len(times)-1:
            break
        if i % stride == 0:
            plans, unavailable = menu(engine, scene, design, settings, car, now, forecast_times, config["actions"])
            constant = [engine.Vehicle(car.x+car.speed*t, car.speed) for t in forecast_times]
            free = (initial.completion(engine, forecast_times, [c.x for c in constant], settings["vehicle_goal"], car.speed),
                    (settings["pedestrian_goal"]-actor.y)/settings["pedestrian_speed"])
            positions = [state[0] for state in trace]
            shared = None
            if method == "shared_state":
                shared = predict(engine, scene, constant, settings, cars, positions, forecast_times, prior)
            scores = {}
            for action, candidate in plans.items():
                forecasts = shared if shared is not None else predict(
                    engine, scene, candidate, settings, cars, positions, forecast_times, prior)
                scores[action] = initial.score(engine, scene, candidate, forecasts, forecast_times, free, settings,
                                               weights, original["planning_cost"])
            eligible = [action for action in plans if scores[action]["eligible"]]
            fallback = not eligible
            chosen = (min(eligible, key=lambda action: scores[action]["cost"]) if eligible else
                      next((a for a in ("early_stop", "late_stop") if a in plans), next(iter(plans))))
            prefix_length = min(stride, len(times)-1-i)
            prefix = plans[chosen][1:prefix_length+1]
            decisions.append(dict(time_s=now, observed_vehicle=vars(car), observed_pedestrian_y_m=actor.y,
                inferred_phase=visible_phase(scene, actor.y, settings), selected=chosen, fallback=fallback,
                unavailable=unavailable, scores=scores,
                candidate_prefixes={action:[vars(v) for v in path[1:prefix_length+1]] for action,path in plans.items()},
                executed_vehicle_prefix=[vars(v) for v in prefix]))
            cars.extend(prefix)
        actor.move(dt, settings)
    for decision in decisions:
        k = round(decision["time_s"]/dt)
        executed = decision["executed_vehicle_prefix"]
        if executed != [vars(v) for v in cars[k+1:k+1+len(executed)]]:
            raise ValueError("Selected control was not the executed prefix")
    metrics = engine.metrics(scene, cars, trace, times, settings)
    free_ego = (settings["vehicle_goal"]-initial_vehicle.x)/initial_vehicle.speed
    free_ped = (settings["pedestrian_goal"]-scene["pedestrian_y_m"])/settings["pedestrian_speed"]
    metrics.update(vehicle_delay_s=None if metrics["vehicle_goal_s"] is None else metrics["vehicle_goal_s"]-free_ego,
                   pedestrian_delay_s=None if metrics["pedestrian_goal_s"] is None else metrics["pedestrian_goal_s"]-free_ped)
    return dict(method=method, decisions=decisions, metrics=metrics, vehicle=[vars(v) for v in cars],
                pedestrian=[[row[0],row[1],row[3]] for row in trace])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("root", "config", "output"):
        parser.add_argument("--"+flag, type=Path, required=True)
    args = parser.parse_args()
    sys.dont_write_bytecode = True
    protocol = read(args.config)
    refs = {name:args.root/ref["path"] for name,ref in protocol["sources"].items()}
    for name, path in refs.items():
        if digest(path) != protocol["sources"][name]["sha256"]:
            raise ValueError(f"Frozen input changed: {path}")
    initial = load_module(refs["initial_planner"])
    initial_config, archive = read(refs["initial_config"]), read(refs["initial_result"])
    refs = {name:initial.verified(args.root, ref, digest) for name,ref in initial_config["sources"].items()}
    engine = initial.load_runner(refs["runner"])
    earlier = read(refs["fixed_action_protocol"])
    design, original = (read(initial.verified(args.root, earlier[name], digest))
                        for name in ("source_design","source_parameters"))
    settings = engine.shared_parameters(design, original, earlier)
    engine.verify_geometry()
    baselines = {row["case"]:row["chosen"] for row in archive["decision_cases"]}
    cases = {row["id"]:row for row in initial_config["cases"]}
    scenes = {row["id"]:row for row in design["scenes"]}
    comparisons, runs = [], []
    for case in protocol["cases"]:
        config = dict(initial_config, actions=cases[case]["candidate_actions"])
        scene = scenes[cases[case]["source_scene"]]
        for opponent in design["opponents"]:
            kind = opponent["id"]
            for confirmation in opponent["private_confirmation_s"]:
                seed = f"{kind}/{confirmation:.1f}"
                pair = [one_run(initial, engine, scene, config, design, original, settings, method, kind, confirmation)
                        for method in initial.METHODS]
                a,b = pair
                if not all(run["decisions"][0]["selected"] == baselines[case][run["method"]] for run in pair):
                    raise ValueError(f"First selection changed relative to frozen benchmark: {case}")
                shared_prefix = 0
                for va,vb,pa,pb in zip(a["vehicle"], b["vehicle"], a["pedestrian"], b["pedestrian"], strict=True):
                    if va != vb:
                        break
                    if pa != pb:
                        raise ValueError("Observed vehicle prefix violated opponent causality")
                    shared_prefix += 1
                changed = [d["time_s"] for d,e in zip(a["decisions"],b["decisions"],strict=True) if d["selected"] != e["selected"]]
                if scene["phase"] == "no_route_overlap" and (changed or a["vehicle"]!=b["vehicle"] or a["pedestrian"]!=b["pedestrian"]):
                    raise ValueError("No-overlap control is method-dependent")
                comparisons.append(dict(case=case, seed=seed, changed_selection_s=changed,
                    shared_vehicle_prefix_samples=shared_prefix, by_method={r["method"]:r["metrics"] for r in pair}))
                runs.extend(dict(case=case,seed=seed,**run) for run in pair)
    args.output.mkdir(parents=True,exist_ok=False)
    summary = dict(status="COMPLETE",config_sha256=digest(args.config),source_sha256=digest(Path(__file__)),
                   paired_runs=len(comparisons), executions=len(runs), decisions=sum(len(row["decisions"]) for row in runs),
                   selected_initial_reproductions=len(runs),comparisons=comparisons)
    for name,value in (("result.json",summary),("execution.json",runs)):
        (args.output/name).write_text(json.dumps(value,allow_nan=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({k:summary[k] for k in ("status","paired_runs","executions","decisions")}))


if __name__ == "__main__":
    main()
