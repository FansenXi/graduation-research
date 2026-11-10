"""Synchronous CPU crossing with causal observation and three information conditions."""
import argparse
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
BASELINE = ROOT / 'batches/B052_n07_temporal_holdout_20261103/results/acceptance.json'
DT = .05
ZONE_END = .7
MAX_FRAMES = 260
OBS_DELAY = 2
OBS_MAX_AGE = 4
FALLBACK_FRAME = 60
LEASE_END = 64
ACK_DEADLINE = 20


@dataclass
class Actor:
    x: float
    speed_cap: float
    acceleration: float
    speed: float = 0.
    wait_frames: int = 0
    first_motion: int | None = None
    entered: int | None = None
    cleared: int | None = None


@dataclass(frozen=True)
class Observation:
    sampled: int
    available: int
    peer_x: float
    peer_speed: float


@dataclass(frozen=True)
class Envelope:
    kind: str
    sender: str
    recipient: str
    zone: str
    round_id: str
    sent: int
    available: int
    expires: int


def clear_steps(actor):
    x, v, steps = actor.x, actor.speed, 0
    while x < ZONE_END:
        v = min(actor.speed_cap, v + actor.acceleration*DT)
        x += v*DT
        steps += 1
    return steps


def physical_gate(actor, peer, observation, frame):
    if observation is None or not observation.available <= frame or frame-observation.sampled > OBS_MAX_AGE:
        return 'stale_observation'
    if observation.peer_x >= ZONE_END:
        return 'clear'
    horizon = (clear_steps(actor) + frame-observation.sampled + 1) * DT
    reachable = observation.peer_x + observation.peer_speed*horizon
    reachable += .5*peer.acceleration*horizon*(horizon+DT)
    return 'clear' if reachable < 0 else 'reachable_conflict'


def zone_fraction(start, end):
    if start >= ZONE_END or end <= 0:
        return None
    if end == start:
        return (0., 1.)
    return (max(0., -start/(end-start)), min(1., (ZONE_END-start)/(end-start)))


def collect_baseline():
    payload = BASELINE.read_bytes()
    cases = [row for row in json.loads(payload)['cases']
             if row['name'] in ('belief_reactive_s7301', 'belief_reactive_s9203')]
    assert len(cases) == 2 and all(row['outcome'] == 'timeout' for row in cases)
    fields = ('name', 'frames', 'outcome', 'reactive_yield_frames', 'min_clearance_m',
              'contact_events', 'goals', 'first_blocked_frame')
    return {'path': BASELINE.relative_to(ROOT).as_posix(), 'sha256': hashlib.sha256(payload).hexdigest(),
            'cases': [{k: row[k] for k in fields} for row in cases]}


def run(mode, fault='none', recovery=True):
    actors = {'pedestrian': Actor(-.6, 1., 1.5), 'vehicle': Actor(-4., 2., 1.)}
    other = {'pedestrian': 'vehicle', 'vehicle': 'pedestrian'}
    seen = {key: Observation(-OBS_DELAY, 0, actors[other[key]].x, 0.) for key in actors}
    pending_obs, pending_envelopes = [], []
    events, trace = [], []
    outstanding = False
    authorization = None
    offer_sent = False
    vehicle_hold_until = 0
    overlap_frames = []
    delivered = 0
    message_count = 0

    def record(frame, event, **details):
        events.append({'frame': frame, 'event': event, **details})

    def send(frame, kind, sender, recipient, delay=3, expires=LEASE_END, round_id='r1', drop=False):
        nonlocal message_count
        envelope = Envelope(kind, sender, recipient, 'crossing_a', round_id, frame, frame+delay, expires)
        assert envelope.available > frame
        message_count += 1
        record(frame, 'send', kind=kind, sender=sender, recipient=recipient,
               available_frame=envelope.available, expires_frame=expires, round_id=round_id, dropped=drop)
        if not drop:
            pending_envelopes.append(envelope)

    for frame in range(MAX_FRAMES):
        outage = fault == 'stale_motion_persistent' or (fault == 'stale_motion' and frame < 80)
        if frame % 2 == 0 and not outage:
            for key, peer in other.items():
                pending_obs.append((key, Observation(frame, frame+OBS_DELAY, actors[peer].x, actors[peer].speed)))
        for key, observation in pending_obs:
            if observation.available == frame:
                seen[key] = observation
        pending_obs = [(key, obs) for key, obs in pending_obs if obs.available > frame]

        if frame == 0 and mode == 'signal' and fault != 'false_signal':
            assert actors['vehicle'].speed == 0. and actors['vehicle'].x < 0.
            vehicle_hold_until = 10 if fault == 'expired_signal' else LEASE_END
            send(frame, 'YIELD_SIGNAL', 'vehicle', 'visible_observers',
                 delay=12 if fault == 'expired_signal' else 3,
                 expires=vehicle_hold_until)
        if frame == 16 and mode == 'signal' and fault == 'false_signal':
            send(frame, 'YIELD_SIGNAL', 'vehicle', 'visible_observers')
        if frame == 0 and mode == 'negotiate':
            assert actors['vehicle'].speed == 0. and actors['vehicle'].x < 0.
            send(frame, 'OFFER', 'vehicle', 'pedestrian')
            outstanding = offer_sent = True
            vehicle_hold_until = LEASE_END

        due = [event for event in pending_envelopes if event.available == frame]
        pending_envelopes = [event for event in pending_envelopes if event.available > frame]
        for envelope in due:
            delivered += 1
            recipient = 'pedestrian' if envelope.kind == 'YIELD_SIGNAL' else envelope.recipient
            record(frame, 'deliver', kind=envelope.kind, round_id=envelope.round_id, recipient=recipient)
            expected = ('pedestrian', 'vehicle') if envelope.kind in ('ACCEPT', 'REJECT') else ('vehicle', 'pedestrian')
            if (envelope.sender, recipient) != expected:
                record(frame, 'discard', kind=envelope.kind, reason='wrong_address')
                continue
            if envelope.zone != 'crossing_a' or envelope.round_id != 'r1' or frame >= envelope.expires:
                reason = 'expired' if frame >= envelope.expires else 'wrong_round_or_zone'
                record(frame, 'discard', kind=envelope.kind, reason=reason)
                continue
            if envelope.kind == 'YIELD_SIGNAL':
                authorization = envelope
            elif envelope.kind == 'OFFER':
                if fault == 'reject':
                    send(frame, 'REJECT', 'pedestrian', 'vehicle', delay=2)
                else:
                    send(frame, 'ACCEPT', 'pedestrian', 'vehicle', delay=ACK_DEADLINE if fault == 'late_accept' else 2,
                         round_id='r0' if fault == 'wrong_round' else 'r1', drop=fault == 'drop_accept')
            elif envelope.kind in ('ACCEPT', 'REJECT'):
                if not outstanding or frame >= ACK_DEADLINE:
                    record(frame, 'discard', kind=envelope.kind, reason='late_or_closed_round')
                    continue
                outstanding = False
                if envelope.kind == 'ACCEPT':
                    send(frame, 'COMMIT', 'vehicle', 'pedestrian', delay=2)
                else:
                    vehicle_hold_until = frame
                    record(frame, 'negotiation_rejected')
            elif envelope.kind == 'COMMIT':
                authorization = envelope
        if offer_sent and outstanding and frame >= ACK_DEADLINE:
            outstanding = False
            vehicle_hold_until = frame
            record(frame, 'negotiation_timeout')
        if authorization is not None and frame >= authorization.expires:
            record(frame, 'authorization_expired', kind=authorization.kind)
            authorization = None

        commands, reasons = {}, {}
        for key, actor in actors.items():
            observation = seen[key]
            gate = physical_gate(actor, actors[other[key]], observation, frame)
            reason, proceed = 'waiting_for_order', False
            if actor.cleared is not None:
                reason = 'finished'
            elif actor.entered is not None:
                reason, proceed = 'clear_occupied_zone', True
            elif key == 'vehicle':
                if observation.peer_x >= ZONE_END and gate == 'clear':
                    reason, proceed = 'observed_pedestrian_clear', True
                elif frame < vehicle_hold_until:
                    reason = 'holding_declared_yield'
                elif gate != 'clear':
                    reason = gate
            elif authorization is not None:
                if gate != 'clear':
                    reason = gate
                elif observation.peer_speed > .02:
                    reason = 'giver_moving'
                elif frame + clear_steps(actor) + 1 >= authorization.expires:
                    reason = 'remaining_validity_too_short'
                else:
                    reason, proceed = authorization.kind, True
            elif recovery and frame >= FALLBACK_FRAME:
                reason, proceed = 'observation_priority' if gate == 'clear' else gate, gate == 'clear'
            elif gate != 'clear':
                reason = gate
            if key == 'vehicle' and fault == 'false_signal' and frame < 20:
                reason, proceed = 'exogenous_roll', True
            commands[key], reasons[key] = proceed, reason

        start = {key: actor.x for key, actor in actors.items()}
        for key, actor in actors.items():
            if actor.cleared is not None:
                continue
            if commands[key]:
                actor.speed = min(actor.speed_cap, actor.speed+actor.acceleration*DT)
            else:
                actor.speed = max(0., actor.speed-2.*DT)
            actor.x += actor.speed*DT
            if actor.speed <= .02:
                actor.wait_frames += 1
            elif actor.first_motion is None:
                actor.first_motion = frame+1
            if actor.entered is None and actor.x >= 0:
                actor.entered = frame+1
            if actor.x >= ZONE_END:
                actor.cleared = frame+1
        occupancy = {key: zone_fraction(start[key], actor.x) for key, actor in actors.items()}
        if all(x is not None for x in occupancy.values()):
            if max(x[0] for x in occupancy.values()) < min(x[1] for x in occupancy.values()):
                overlap_frames.append(frame+1)
        trace.append({'frame': frame, 'reasons': reasons, 'command': commands,
                      'observation_sample': {key: obs.sampled for key, obs in seen.items()},
                      'authorization': authorization.kind if authorization else None,
                      'next_x_m': {key: actor.x for key, actor in actors.items()}})
        if all(actor.cleared is not None for actor in actors.values()):
            break
    summary = {key: {'wait_frames': actor.wait_frames, 'wait_s': actor.wait_frames*DT,
                     'first_motion_frame': actor.first_motion, 'entry_frame': actor.entered,
                     'clear_frame': actor.cleared} for key, actor in actors.items()}
    return {'mode': mode, 'fault': fault, 'recovery': recovery, 'actors': summary,
            'completed': all(actor.cleared is not None for actor in actors.values()),
            'overlap_frames': overlap_frames, 'messages_sent': message_count, 'messages_delivered': delivered,
            'events': events, 'trace': trace}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    plans = [('observe', 'none', False), ('observe', 'none', True), ('signal', 'none', True),
             ('negotiate', 'none', True), ('signal', 'false_signal', True),
             ('observe', 'false_signal', True), ('signal', 'expired_signal', True),
             ('negotiate', 'reject', True), ('negotiate', 'drop_accept', True),
             ('negotiate', 'wrong_round', True), ('negotiate', 'late_accept', True),
             ('negotiate', 'stale_motion', True), ('observe', 'stale_motion', True),
             ('negotiate', 'stale_motion_persistent', True)]
    runs = [run(*plan) for plan in plans]
    assert not runs[0]['completed'] and all(run_['completed'] for run_ in runs[1:-1])
    assert not runs[-1]['completed'] and all(actor['entry_frame'] is None for actor in runs[-1]['actors'].values())
    assert not any(run_['overlap_frames'] for run_ in runs)
    assert runs[2]['actors']['pedestrian']['first_motion_frame'] < runs[3]['actors']['pedestrian']['first_motion_frame']
    assert runs[3]['actors']['pedestrian']['first_motion_frame'] < runs[1]['actors']['pedestrian']['first_motion_frame']
    assert all(run_['actors']['pedestrian']['first_motion_frame'] >= FALLBACK_FRAME for run_ in runs[4:-1])
    assert any(x['authorization'] == 'YIELD_SIGNAL' and x['reasons']['pedestrian'] in ('giver_moving', 'reachable_conflict')
               for x in runs[4]['trace'])
    assert any(x.get('reason') == 'expired' for x in runs[6]['events'])
    assert any(x['event'] == 'negotiation_rejected' for x in runs[7]['events'])
    assert any(x['event'] == 'negotiation_timeout' for x in runs[8]['events'])
    assert any(x.get('reason') == 'wrong_round_or_zone' for x in runs[9]['events'])
    assert any(x.get('reason') == 'late_or_closed_round' for x in runs[10]['events'])
    assert any(x['authorization'] == 'COMMIT' and x['reasons']['pedestrian'] == 'stale_observation'
               for x in runs[11]['trace'])
    assert runs[11]['actors'] == runs[12]['actors']
    for item in runs:
        trace = item.pop('trace')
        item['trace_sha256'] = hashlib.sha256(json.dumps(trace, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        item['trace_transitions'] = [
            row for i, row in enumerate(trace)
            if i == 0 or any(row[k] != trace[i-1][k] for k in ('reasons', 'command', 'authorization'))
        ]
    result = {'status': 'passed', 'scope': 'synthetic shared-zone CPU fixture', 'physical_requirement': collect_baseline(),
              'settings': {'physics_dt_s': DT, 'episode_steps': MAX_FRAMES,
                           'observation_period_frames': 2, 'observation_delay_frames': OBS_DELAY,
                           'observation_max_age_frames': OBS_MAX_AGE, 'fallback_frame': FALLBACK_FRAME,
                           'lease_expiry_frame': LEASE_END, 'accept_deadline_frame': ACK_DEADLINE}, 'runs': runs}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False)+'\n', encoding='utf-8')
    for item in runs:
        print(item['mode'], item['fault'], item['recovery'], item['completed'],
              [v['first_motion_frame'] for v in item['actors'].values()])


if __name__ == '__main__':
    main()
