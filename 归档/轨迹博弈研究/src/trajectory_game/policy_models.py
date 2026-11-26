"""Versioned inference for the pedestrian speed prior and action policy."""
from bisect import bisect_right
import hashlib
import json
import math
from .observation import fit_position_speed_mps

__all__ = ['SpeedPrior', 'FrozenPpo', 'TemporalPolicyModel', 'temporal_features', 'validate_policy_model']

_TEMPORAL_FIELDS = ('front_gap', 'rear_gap', 'vehicle_speed', 'pedestrian_lateral',
                    'pedestrian_lateral_speed', 'pedestrian_longitudinal_offset', 'pedestrian_lane_gap')
_TEMPORAL_LAYOUT = tuple(prefix+field for prefix in ('current_', 'history_') for field in _TEMPORAL_FIELDS) + ('has_history',)


def _asset(model):
    payload = model.get('asset_json')
    if not isinstance(payload, str) or hashlib.sha256(payload.encode('utf-8')).hexdigest() != model.get('asset_sha256'):
        raise ValueError('policy_model asset SHA256 mismatch')
    data = json.loads(payload)
    if not isinstance(data, dict):
        raise ValueError('policy_model asset must be a JSON object')
    return data


class _Network:
    def __init__(self, data, inputs, outputs):
        import numpy as np
        self.np = np
        self.layers = []
        for layer, width, previous in [('0', 64, inputs), ('2', 64, 64), ('4', outputs, 64)]:
            weight = np.asarray(data['weights'][layer+'.weight'], dtype=np.float32)
            bias = np.asarray(data['weights'][layer+'.bias'], dtype=np.float32)
            if weight.shape != (width, previous) or bias.shape != (width,):
                raise ValueError(f'policy_model layer {layer} has incompatible dimensions')
            if not np.isfinite(weight).all() or not np.isfinite(bias).all():
                raise ValueError(f'policy_model layer {layer} has non-finite weights')
            self.layers.append((weight, bias))

    def probabilities(self, features):
        np = self.np
        x = np.asarray(features, dtype=np.float32)
        for weight, bias in self.layers[:-1]:
            x = np.tanh(x @ weight.T + bias)
        weight, bias = self.layers[-1]
        logits = x @ weight.T + bias
        probabilities = np.exp(logits-logits.max())
        return probabilities / probabilities.sum()


def _edges(values):
    if len(values) < 2 or not all(math.isfinite(x) for x in values) or any(a >= b for a, b in zip(values, values[1:])):
        raise ValueError('policy_model bin edges must be finite and increasing')
    return tuple(values)


def _bin(value, edges):
    return min(len(edges)-2, max(0, bisect_right(edges, value)-1))


class SpeedPrior:
    def __init__(self, model, clock):
        import numpy as np
        data = _asset(model)
        self.clock = clock
        self.half_second_frames = 500_000_000 // clock.physics_step_ns
        self.kind = model['kind']
        self.asset_sha256 = model['asset_sha256']
        self.weight = model['weight']
        self.np = np
        config = data['config']
        if config['fit_velocity_window_s'] != 1 or config['transition_interval_s'] != .5:
            raise ValueError('speed prior requires a 1 s feature and a 0.5 s transition')
        self.speed_edges = _edges(config['speed_edges_mps'])
        self.age_edges = _edges(config['age_edges_s'])
        nv, na, nt = len(self.speed_edges)-1, len(self.age_edges)-1, len(_edges(config['turn_edges_deg']))-1
        self.model_id = data.get('policy_id', config['scope_version'])
        if self.kind == 'empirical':
            if self.model_id != 'aggregate_motion_active_tracks_v2' or data['source_states_exported'] is not False:
                raise ValueError('unexpected empirical speed-prior source')
            histogram = np.asarray(data['joint_histograms']['fit/pedestrian'], dtype=np.float64)
            if histogram.shape != (nv, na, nv, nt) or not np.isfinite(histogram).all() or (histogram < 0).any() or histogram.sum() <= 0:
                raise ValueError('invalid pedestrian motion histogram')
            self.histogram = histogram
        else:
            if self.model_id != 'aggregate_motion_prior_v1' or (data['speed_bins'], data['age_bins'], data['turn_bins']) != (nv, na, nt):
                raise ValueError('unexpected learned speed-prior dimensions')
            self.network = _Network(data, nv+na+2, nv*nt)
        self.last_frame = None
        self.state_frame = None
        self.low_speed = None

    def speed_bin(self, speed):
        return _bin(speed, self.speed_edges)

    def distribution(self, context):
        features = context.features
        evidence = {'kind': self.kind, 'model_id': self.model_id, 'asset_sha256': self.asset_sha256}
        if (features is None or not features.valid_mask.get('speed_fit_past_1s')
                or not features.data_frame <= features.available_frame <= context.frame):
            self.last_frame = None
            return None, dict(evidence, fallback='missing_causal_speed')
        speed = features.values['speed_fit_past_1s']
        frame = features.data_frame
        low = speed < .2
        max_gap = self.clock.behavior_period_frames + 2*self.clock.observation_period_frames
        if self.last_frame is None or low != self.low_speed or frame-self.last_frame > max_gap:
            self.state_frame = frame
        self.low_speed = low
        self.last_frame = frame
        age = .5*(1+(frame-self.state_frame)//self.half_second_frames)
        v, a = self.speed_bin(speed), _bin(age, self.age_edges)
        if self.kind == 'empirical':
            joint = self.histogram[v, a]
            support = 'speed_age'
            if joint.sum() < 20:
                joint, support = self.histogram[v].sum(0), 'speed'
            if joint.sum() < 20:
                joint, support = self.histogram.sum((0, 1)), 'global'
            joint = joint + .02
        else:
            nv, na = len(self.speed_edges)-1, len(self.age_edges)-1
            x = self.np.zeros(nv+na+2, dtype=self.np.float32)
            x[v] = x[nv+a] = x[nv+na] = 1.
            joint, support = self.network.probabilities(x).reshape(nv, -1), 'network'
        p = joint.sum(1)
        p = tuple(float(x) for x in p/p.sum())
        return p, dict(evidence, data_frame=frame, fit_speed_mps=speed, state_age_s=age,
                       speed_bin=v, age_bin=a, support=support, speed_probabilities=p)

    def forecast_speed(self, context, path_by_frame):
        observation = context.observation
        anchor = context.features.data_frame
        end = anchor+self.half_second_frames
        if observation is None or end <= context.frame:
            return None
        start = anchor-self.half_second_frames
        delivered = {sample.observed_frame: sample.own_state.position_sl_m for sample in observation.history
                     if sample.observed_frame <= anchor and sample.available_frame <= context.frame}
        if observation.observed_frame == anchor and observation.available_frame <= context.frame:
            delivered[anchor] = observation.own_state.position_sl_m
        positions = {}
        for frame in range(start, end+1, self.clock.observation_period_frames):
            if frame == context.frame:
                positions[frame] = context.own_feedback.own_state.position_sl_m
            elif frame <= anchor and frame in delivered:
                positions[frame] = delivered[frame]
            elif frame > context.frame and frame in path_by_frame:
                positions[frame] = path_by_frame[frame].position_sl_m
        if start not in positions or end not in positions or len(positions) < 8:
            return None
        return fit_position_speed_mps(positions, end, self.clock.physics_step_ns)


class FrozenPpo:
    def __init__(self, model, clock):
        data = _asset(model)
        self.model_id = data['policy_id']
        self.asset_sha256 = model['asset_sha256']
        self.checkpoint_sha256 = data['checkpoint_sha256']
        if self.model_id != 'synthetic_crossing_PPO_v1' or data['input_size'] != 20 or data['action_count'] != 4:
            raise ValueError('PPO requires the frozen two-decision crossing model')
        self.action_speeds = tuple(data['action_speed_mps']['pedestrian_cross'])
        if (len(self.action_speeds) != 4 or not all(math.isfinite(v) for v in self.action_speeds)
                or self.action_speeds[0] != 0 or min(self.action_speeds[1:3]) <= 0 or self.action_speeds[3] >= 0):
            raise ValueError('unexpected PPO action encoding')
        self.network = _Network(data, 20, 4)
        self.step_frames = clock.behavior_period_frames
        self.dt = clock.physics_step_ns / 1e9
        self.step_s = self.step_frames * self.dt
        if self.step_s != .25:
            raise ValueError('PPO requires a 250 ms decision step')
        self.previous = (0.,)*10
        self.last_frame = None
        self.last_speed = None

    def probabilities(self, context, urgency, risk_preference):
        obs = context.observation
        evidence = {'kind': 'ppo', 'model_id': self.model_id, 'asset_sha256': self.asset_sha256,
                    'checkpoint_sha256': self.checkpoint_sha256}
        other = next((item for item in obs.observed_actors if item.valid), None) if obs is not None else None
        if other is None:
            self.last_frame = None
            return None, dict(evidence, fallback='no_observed_vehicle')
        speed = math.hypot(*other.velocity_sl_m)
        continuous = self.last_frame is not None and context.frame-self.last_frame == self.step_frames
        previous = self.previous if continuous else (0.,)*10
        acceleration = (speed-self.last_speed)/self.step_s if continuous else 0.
        lateral = obs.own_state.position_sl_m[1]
        distance = obs.public_map.conflict_s_m-other.position_sl_m[0]
        elapsed = context.frame*self.dt
        x = (distance/30, speed/6, lateral/6, math.hypot(*obs.own_state.velocity_sl_m)/4,
             elapsed/20, urgency, risk_preference, 1., acceleration/4, (4.2-lateral)/10)
        current = tuple(max(-3., min(3., value)) for value in x)
        features = current+previous
        self.previous, self.last_frame, self.last_speed = current, context.frame, speed
        probabilities = tuple(float(p) for p in self.network.probabilities(features))
        return probabilities, dict(evidence, observation_id=obs.observation_id,
                                   features=features, model_probabilities=probabilities)


def _crossing_features(sample, geometry):
    vehicle = next((actor for actor in sample.observed_actors if actor.valid), None)
    if vehicle is None:
        return None
    longitudinal = [vertex[0] for vertex in vehicle.box_vertices_sl_m]
    own = sample.own_state
    lateral = own.position_sl_m[1]
    low, high = geometry.ego_lane_lateral_bounds_m
    values = ((geometry.conflict_s_m-max(longitudinal))/25,
              (geometry.conflict_s_m-min(longitudinal))/25, vehicle.velocity_sl_m[0]/6,
              lateral/6, own.velocity_sl_m[1]/2,
              (own.position_sl_m[0]-geometry.conflict_s_m)/10, max(0., low-lateral, lateral-high)/4)
    return tuple(max(-4., min(4., value)) for value in values)


def temporal_features(observation, decision_frame, clock):
    if observation is None or not observation.observed_frame <= observation.available_frame <= decision_frame:
        return None, {'fallback': 'observation_unavailable'}
    current = _crossing_features(observation, observation.public_map)
    if current is None:
        return None, {'fallback': 'vehicle_unavailable'}
    lag = math.ceil(250_000_000/clock.physics_step_ns)
    eligible = [sample for sample in observation.history
                if observation.observed_frame-2*lag <= sample.observed_frame <= observation.observed_frame-lag
                and sample.observed_frame <= sample.available_frame <= decision_frame]
    previous, previous_frame = None, None
    for sample in sorted(eligible, key=lambda item: item.observed_frame, reverse=True):
        previous = _crossing_features(sample, observation.public_map)
        if previous is not None:
            previous_frame = sample.observed_frame
            break
    values = current + (previous if previous is not None else current) + (float(previous is not None),)
    return values, {'observation_id': observation.observation_id, 'observed_frame': observation.observed_frame,
                    'history_observed_frame': previous_frame}


class TemporalPolicyModel:
    def __init__(self, model, clock):
        data = _asset(model)
        if (data.get('policy_id') != 'shared_crossing_temporal_v1'
                or tuple(data.get('feature_layout', ())) != _TEMPORAL_LAYOUT
                or data.get('decision_period_ns') != clock.behavior_period_frames*clock.physics_step_ns
                or data.get('observation_period_ns') != clock.observation_period_frames*clock.physics_step_ns):
            raise ValueError('temporal model feature layout or clock mismatch')
        self.asset_sha256 = model['asset_sha256']
        self.model_id = data['policy_id']
        self.weights = tuple(data['weights'])
        self.bias = data['bias']
        self.threshold = data['probability_threshold']
        if (len(self.weights) != len(_TEMPORAL_LAYOUT) or not all(math.isfinite(v) for v in (*self.weights, self.bias))
                or not 0 < self.threshold < 1):
            raise ValueError('invalid temporal model parameters')

    def probability(self, features):
        logit = self.bias + sum(weight*value for weight, value in zip(self.weights, features))
        return 1/(1+math.exp(-max(-60., min(60., logit))))


def validate_policy_model(actor, clock):
    model = actor.behavior.get('policy_model')
    policy = actor.behavior.get('kind')
    if model is None:
        if policy in ('ppo', 'temporal'):
            raise ValueError('learned policy requires a frozen model')
        return
    kind = model.get('kind')
    if actor.kind != 'pedestrian':
        raise ValueError('N07 policy models support pedestrian actors')
    if kind in ('empirical', 'neural') and policy == 'belief':
        weight = model.get('weight')
        if type(weight) not in (int, float) or not math.isfinite(weight) or weight < 0:
            raise ValueError('invalid speed-prior weight')
        if (500_000_000 % clock.physics_step_ns or clock.observation_period_frames*clock.physics_step_ns != 100_000_000
                or actor.response.horizon_frames*clock.physics_step_ns < 500_000_000):
            raise ValueError('speed prior requires the 0.5 s candidate sample')
        SpeedPrior(model, clock)
        return
    if kind == 'ppo' and policy == 'ppo':
        FrozenPpo(model, clock)
        return
    if kind == 'temporal' and policy == 'temporal':
        TemporalPolicyModel(model, clock)
        return
    raise ValueError('policy_model kind and behavior.kind disagree')
