"""Run the fixed-action causal intervention on the frozen planar crossing design."""
import argparse
from dataclasses import dataclass
from itertools import product
from pathlib import Path
import csv
import hashlib
import json
import math


@dataclass(frozen=True)
class Vehicle:
    x: float
    speed: float
    acceleration: float = 0.0

    def advance(self, seconds, jerk):
        return Vehicle(self.x + self.speed * seconds + self.acceleration * seconds**2 / 2 + jerk * seconds**3 / 6,
                       self.speed + self.acceleration * seconds + jerk * seconds**2 / 2,
                       self.acceleration + jerk * seconds)


def speed_change(delta, limit, jerk):
    """Symmetric ramp, optional plateau and ramp to zero acceleration."""
    ramp = min(limit / jerk, math.sqrt(abs(delta) / jerk))
    plateau = max(0.0, abs(delta) / limit - ramp)
    signed_jerk = math.copysign(jerk, delta)
    return [(ramp, signed_jerk), (plateau, 0.0), (ramp, -signed_jerk)]


def vehicle_plan(scene, action, design, times, eps):
    limit = design["vehicle_limits"]
    horizon = times[-1]
    speed = scene["vehicle_speed_mps"]
    x0 = design["geometry"]["crossing_x_m"] - scene["vehicle_center_distance_m"]
    initial = Vehicle(x0, speed)
    profile = design["action_profiles"][action]
    brake_start = profile["brake_start_s"]
    if brake_start is None:
        segments = [(horizon, 0.0)]
        stop_x = None
    else:
        jerk = limit["max_abs_jerk_mps3"]
        decel = speed_change(-speed, limit["max_deceleration_mps2"], jerk)
        accel = speed_change(speed, limit["max_acceleration_mps2"], jerk)
        duration = sum(step for step, _ in decel)
        restart = profile["restart_time_s"]
        hold = restart - brake_start - duration
        cruise = horizon - restart - sum(step for step, _ in accel)
        if hold <= 0.0 or cruise < 0.0:
            raise ValueError(f"No stationary hold or insufficient restart horizon: {scene['id']} {action}")
        segments = [(brake_start, 0.0), *decel, (hold, 0.0), *accel, (cruise, 0.0)]
        stop_x = x0 + speed * (brake_start + duration / 2)
    state = initial
    boundary = 0.0
    sampled = []
    i = 0
    for span, jerk in segments:
        while i < len(times) and times[i] <= boundary + span + eps:
            sampled.append(state.advance(max(0., times[i] - boundary), jerk))
            i += 1
        state = state.advance(span, jerk)
        boundary += span
        if not (-eps <= state.speed <= speed + eps):
            raise ValueError("Vehicle segment violates the speed bound")
        if not (-limit["max_deceleration_mps2"] - eps <= state.acceleration <= limit["max_acceleration_mps2"] + eps):
            raise ValueError("Vehicle segment violates the acceleration bound")
        if abs(jerk) > limit["max_abs_jerk_mps3"] + eps:
            raise ValueError("Vehicle segment violates the jerk bound")
    if len(sampled) != len(times) or sampled[0] != initial:
        raise ValueError("Vehicle plan lacks an aligned initial state or complete time grid")
    stop_buffer = None
    if stop_x is not None:
        g = design["geometry"]
        stop_buffer = g["crossing_x_m"] - g["vehicle_length_m"] / 2 - g["pedestrian_radius_m"] - stop_x
        if stop_buffer + eps < g["minimum_stop_buffer_m"]:
            raise ValueError(f"Stop candidate breaches the conflict buffer: {scene['id']} {action}")
        stationary = [car for t, car in zip(times, sampled) if brake_start + duration + eps < t < restart - eps]
        if not stationary or any(abs(car.x - stop_x) > eps or abs(car.speed) > eps for car in stationary):
            raise ValueError("Analytic stop position differs from the sampled stationary hold")
    return sampled, stop_buffer


@dataclass(frozen=True)
class ObservedVehicle:
    x: float
    speed: float
    measured_acceleration: float


@dataclass
class Pedestrian:
    y: float
    phase: str
    evidence_steps: int = 0
    commit_s: float | None = None

    def decide(self, observed, time, confirmation_steps, kind, setting):
        """The actor receives only a measured state at this decision time."""
        if self.phase != "waiting":
            return
        front_gap = setting["crossing_x"] - observed.x - setting["length_offset"]
        rear_clear = observed.x - setting["crossing_x"] > setting["length_offset"] + setting["curb_buffer"]
        still = observed.speed <= setting["stationary_speed"] and front_gap >= setting["stop_buffer"]
        permissive = rear_clear or still
        if kind == "brake_and_gap" and front_gap > 0.0:
            clear_time = max(0., setting["far_curb"] - self.y) / setting["pedestrian_speed"]
            safe_gap = front_gap / max(observed.speed, 0.1) > clear_time + setting["gap_margin"]
            safe_brake = (observed.measured_acceleration <= -setting["braking_threshold"]
                          and observed.speed**2 / (-2 * observed.measured_acceleration)
                          <= front_gap - setting["stop_buffer"])
            permissive = permissive or safe_gap or safe_brake
        self.evidence_steps = self.evidence_steps + 1 if permissive else 0
        # Two qualifying samples enclose one observed interval.
        if self.evidence_steps > confirmation_steps:
            self.phase, self.commit_s = "committed", time

    def move(self, dt, setting):
        distance = setting["pedestrian_speed"] * dt
        if self.phase == "approach":
            self.y = min(setting["near_curb"], self.y + distance)
            if self.y == setting["near_curb"]:
                self.phase = "waiting"
        elif self.phase in ("committed", "no_route_overlap"):
            self.y = min(setting["pedestrian_goal"], self.y + distance)


def simulate(scene, vehicles, times, kind, confirmation, setting):
    phase = scene["phase"]
    actor = Pedestrian(scene["pedestrian_y_m"], phase, commit_s=0.0 if phase == "committed" else None)
    dt = times[1]
    confirmation_steps = round(confirmation / dt)
    if confirmation_steps < 1 or abs(confirmation_steps * dt - confirmation) > 1e-9:
        raise ValueError("Confirmation time must contain complete, positive observation steps")
    trace = []
    for i, car in enumerate(vehicles):
        previous = vehicles[i - 1] if i else car
        observed = ObservedVehicle(car.x, car.speed, (car.speed - previous.speed) / dt)
        actor.decide(observed, times[i], confirmation_steps, kind, setting)
        trace.append((actor.y, actor.phase, actor.evidence_steps, actor.commit_s))
        if i + 1 < len(vehicles):
            actor.move(dt, setting)
    return trace


def arrival(times, values, threshold):
    if values[0] >= threshold:
        return 0.0
    for i, (a, b) in enumerate(zip(values, values[1:])):
        if a < threshold <= b:
            return times[i] + (times[i + 1] - times[i]) * (threshold - a) / (b - a)
    return None


def swept_clearance(a, b, hx, hy, radius):
    """Exact rectangle-to-segment clearance for linear relative motion within a tick."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    lower, upper = 0., 1.
    for start, delta, half in ((a[0], dx, hx), (a[1], dy, hy)):
        if delta == 0.:
            if abs(start) > half:
                lower, upper = 1., 0.
        else:
            lo, hi = sorted(((-half - start) / delta, (half - start) / delta))
            lower, upper = max(lower, lo), min(upper, hi)
    if lower <= upper:
        return -radius
    nearest = min(math.hypot(max(abs(x) - hx, 0.), max(abs(y) - hy, 0.)) for x, y in (a, b))
    length = dx * dx + dy * dy
    if length > 0.:
        for corner_x, corner_y in product((-hx, hx), (-hy, hy)):
            u = ((corner_x - a[0]) * dx + (corner_y - a[1]) * dy) / length
            u = min(1., max(0., u))
            nearest = min(nearest, math.hypot(a[0] + u * dx - corner_x, a[1] + u * dy - corner_y))
    return nearest - radius


def metrics(scene, vehicles, trace, times, setting):
    hx, hy, radius = setting["half_length"], setting["half_width"], setting["radius"]
    x = [car.x for car in vehicles]
    y = [row[0] for row in trace]
    target = setting["crossing_x"]
    relative = [(target - xc, yc - scene["vehicle_y_m"]) for xc, yc in zip(x, y)]
    clearance = min(swept_clearance(a, b, hx, hy, radius) for a, b in zip(relative, relative[1:]))
    order = "not_applicable"
    vehicle_entry = vehicle_clear = ped_entry = ped_clear = None
    if scene["phase"] != "no_route_overlap":
        vehicle_entry = arrival(times, x, target - hx - radius)
        vehicle_clear = arrival(times, x, target + hx + radius)
        ped_entry = arrival(times, y, scene["vehicle_y_m"] - hy - radius)
        ped_clear = arrival(times, y, scene["vehicle_y_m"] + hy + radius)
        if any(value is None for value in (vehicle_entry, vehicle_clear, ped_entry, ped_clear)):
            order = "censored"
        elif vehicle_clear <= ped_entry:
            order = "vehicle_first"
        elif ped_clear <= vehicle_entry:
            order = "pedestrian_first"
        else:
            order = "occupancy_overlap"
    return dict(commitment_s=trace[-1][3], order=order, vehicle_entry_s=vehicle_entry,
                vehicle_clear_s=vehicle_clear, pedestrian_entry_s=ped_entry, pedestrian_clear_s=ped_clear,
                minimum_clearance_m=clearance, collision=clearance <= 0.,
                vehicle_goal_s=arrival(times, x, setting["vehicle_goal"]),
                pedestrian_goal_s=arrival(times, y, setting["pedestrian_goal"]))


def shared_parameters(design, original, config):
    geometry, limits = design["geometry"], original["execution_rules"]
    g = original["geometry"]
    geometry_keys = (("vehicle_length_m", "ego_length_m"), ("vehicle_width_m", "ego_width_m"),
                     ("pedestrian_radius_m", "pedestrian_radius_m"))
    if any(geometry[new] != g[old] for new, old in geometry_keys):
        raise ValueError("Fixture and calibration geometry disagree")
    hy = geometry["vehicle_width_m"] / 2
    hx = geometry["vehicle_length_m"] / 2
    radius = geometry["pedestrian_radius_m"]
    curb = g["curb_clearance_m"]
    return dict(crossing_x=geometry["crossing_x_m"], half_length=hx, half_width=hy, radius=radius,
                length_offset=hx + radius, curb_buffer=curb, stop_buffer=geometry["minimum_stop_buffer_m"],
                near_curb=-hy-radius-curb, far_curb=hy+radius+curb,
                stationary_speed=limits["stationary_ego_speed_mps"],
                braking_threshold=limits["observed_braking_threshold_mps2"], gap_margin=config["gap_margin_s"],
                pedestrian_speed=original["pedestrian_speed_mps"], pedestrian_goal=g["pedestrian_goal_y_m"],
                vehicle_goal=g["ego_goal_x_m"])


def verify_geometry():
    assert swept_clearance((-2, 0), (2, 0), 1, 1, 0.5) == -0.5
    assert swept_clearance((-2, 2), (2, 2), 1, 1, 0.5) == 0.5
    assert math.isclose(swept_clearance((2, 2), (2, 2), 1, 1, 0.5), math.sqrt(2) - 0.5)
    assert swept_clearance((2, 0), (3, 0), 1, 1, 0.5) == 0.5


def evaluate(config, design, original, writer):
    verify_geometry()
    settings = shared_parameters(design, original, config)
    dt, horizon = design["clock_s"], design["execution_horizon_s"]
    times = [i * dt for i in range(round(horizon / dt) + 1)]
    eps = config["rounding_tolerance"]
    results, pairs = [], []
    for scene in design["scenes"]:
        sid = scene["id"]
        candidates = set(scene["actions"])
        diagnostics = config["forced_diagnostics"].get(sid, [])
        actions = [*scene["actions"], *diagnostics]
        plans = {action: vehicle_plan(scene, action, design, times, eps) for action in actions}
        if len({plan[0][0] for plan in plans.values()}) != 1:
            raise ValueError("Actions do not share an initial vehicle state")
        positive = scene["phase"] in ("waiting", "approach")
        if positive and len(candidates) < 2:
            raise ValueError("Positive scene has fewer than two legal candidates")
        for opponent in design["opponents"]:
            kind = opponent["id"]
            for confirmation in opponent["private_confirmation_s"]:
                seed = f"{kind}/{confirmation:.1f}"
                outcome, trajectories = {}, {}
                for action in actions:
                    vehicles, stop_buffer = plans[action]
                    trace = simulate(scene, vehicles, times, kind, confirmation, settings)
                    trajectories[action] = trace
                    outcome[action] = metrics(scene, vehicles, trace, times, settings)
                    results.append(dict(scene=sid, opponent=kind, seed=seed, confirmation_s=confirmation,
                                        action=action, legal_at_decision=action in candidates,
                                        stopping_margin_m=stop_buffer, **outcome[action]))
                    for time, car, observation in zip(times, vehicles, trace):
                        writer.writerow((sid, seed, action, time, car.x, car.speed, car.acceleration, *observation))
                for a, b in config["pair_actions"][sid]:
                    x, y = outcome[a], outcome[b]
                    car_a, car_b = plans[a][0], plans[b][0]
                    ped_a, ped_b = trajectories[a], trajectories[b]
                    shared = 0
                    for v1, v2, p1, p2 in zip(car_a, car_b, ped_a, ped_b):
                        if v1 != v2:
                            break
                        if p1 != p2:
                            raise ValueError("Future action leaked into an identical observation prefix")
                        shared += 1
                    invariant = ped_a == ped_b
                    if not positive and not invariant:
                        raise ValueError("Unexpected opponent response in an invariance control")
                    commits = (x["commitment_s"], y["commitment_s"])
                    finite = [t for t in commits if t is not None]
                    before = all(config["decision_clock_s"] < t for t in finite) and len(finite) > 0
                    pairs.append(dict(scene=sid, opponent=kind, seed=seed, actions=[a,b],
                                      legal_pair={a,b} <= candidates, shared_prefix_samples=shared,
                                      opponent_invariant=invariant, decision_before_commitments=before,
                                      commitments_s=list(commits), orders=[x["order"],y["order"]],
                                      commitment_delta_s=commits[1]-commits[0] if len(finite)==2 else None,
                                      collision_changed=x["collision"] != y["collision"]))
    return results, pairs


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    config = read(args.config)
    sources = []
    for ref in (config["source_design"], config["source_parameters"]):
        path = args.root / ref["path"]
        if digest(path) != ref["sha256"]:
            raise ValueError(f"Changed frozen source: {path}")
        sources.append(read(path))
    args.output.mkdir(parents=True, exist_ok=False)
    trace = args.output / "trajectories.csv"
    with trace.open("x", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(("scene","seed","action","time_s","vehicle_x_m","vehicle_speed_mps",
                         "vehicle_acceleration_mps2","pedestrian_y_m","pedestrian_phase","confirmation_steps","commitment_s"))
        rows, pairs = evaluate(config, *sources, writer)
    result = dict(status="COMPLETE", config_sha256=digest(args.config), source_sha256=digest(Path(__file__)),
                  trajectory_sha256=digest(trace), geometry_checks=4, runs=len(rows), pair_count=len(pairs),
                  result_scope="Fixed-action reactive mechanism. No planner comparison or road inference.",
                  results=rows, pairs=pairs)
    with (args.output / "result.json").open("x", encoding="utf-8") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps({key:result[key] for key in ("status", "runs", "pair_count", "trajectory_sha256")}))


if __name__ == "__main__":
    main()
