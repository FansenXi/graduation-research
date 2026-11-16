"""Independent, role-local reconstruction for M05 consumption evidence.

The functions in this module operate on decoded records and import no policy or
model implementation. Formal run acceptance also requires the independently
anchored capture and process evidence described in m05_audit_design.md.
"""
import argparse
from contextlib import contextmanager
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
import math
from pathlib import Path, PurePosixPath
import re
import stat
import zipfile

BATCH = Path(__file__).absolute().parent


ACTIONS = ('PROCEED', 'STOP', 'RETREAT', 'SIDE_LEFT', 'SIDE_RIGHT')
ROLE_ACTIONS = ('WAIT', *ACTIONS)
DESCRIPTIONS = {
    'PROCEED': 'walk toward the opposite side',
    'STOP': 'stop and wait',
    'RETREAT': 'go back toward the starting side',
    'SIDE_LEFT': 'step to your body left',
    'SIDE_RIGHT': 'step to your body right',
}


class AuditMismatch(ValueError):
    """Available evidence contradicts the registered role behavior."""


class EvidenceGap(ValueError):
    """Required evidence is unavailable, so reconstruction cannot continue."""


def _note_fixture_close_failure(primary, close_error):
    note = 'fixture close also failed: ' + type(close_error).__name__
    try:
        if callable(getattr(primary, 'add_note', None)):
            primary.add_note(note)
        else:
            primary.__notes__ = [*getattr(primary, '__notes__', []), note]
    except Exception:
        pass


@contextmanager
def _fixture_stream(stream):
    try:
        entered = stream.__enter__()
    except OSError as exc:
        gap = EvidenceGap('synthetic fixture archive cannot be entered')
        try:
            stream.close()
        except Exception as close_error:
            _note_fixture_close_failure(gap, close_error)
        raise gap from exc
    try:
        yield entered
    except BaseException as primary:
        try:
            stream.__exit__(type(primary), primary, primary.__traceback__)
        except Exception as close_error:
            _note_fixture_close_failure(primary, close_error)
        raise
    else:
        try:
            stream.__exit__(None, None, None)
        except OSError as exc:
            raise EvidenceGap('synthetic fixture archive cannot be closed') from exc


def canonical_bytes(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(',', ':'), allow_nan=False).encode('utf-8')


def _same(left, right):
    """Compare JSON values without treating booleans as integers."""
    return canonical_bytes(left) == canonical_bytes(right)


def _finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def _vector(value):
    return isinstance(value, (list, tuple)) and len(value) == 2 and all(_finite(x) for x in value)


def _goal(goal, actor):
    if (not isinstance(goal, dict) or goal.get('owner_actor_id') != actor
            or not isinstance(goal.get('goal_ref'), str) or not goal['goal_ref']
            or goal.get('kind') not in ('final', 'temporary')
            or not isinstance(goal.get('region'), dict)
            or set(goal['region']) != {'center_sl_m', 'radius_m'}
            or not _vector(goal['region']['center_sl_m'])
            or not _finite(goal['region']['radius_m']) or goal['region']['radius_m'] <= 0):
        raise AuditMismatch('invalid or foreign role goal')
    return goal


def reconstruct_candidates(actor, context, previous_intent):
    """Rebuild candidates from the previous policy proposal, including pending proposals."""
    actor_id = actor['actor_id']
    if (context.get('actor_id') != actor_id or context['task']['actor_id'] != actor_id
            or context['own_feedback']['actor_id'] != actor_id
            or context['own_feedback']['own_state']['actor_id'] != actor_id):
        raise AuditMismatch('candidate context is not owned by the role')
    frame = context['frame']
    if type(frame) is not int or frame < 0:
        raise AuditMismatch('invalid candidate frame')
    cfg = actor['behavior']['pure_visual_model']
    mode = cfg.get('memory_mode')
    if mode not in ('m05', 'none', 'recent'):
        raise AuditMismatch('unsupported role memory mode')
    enabled = cfg['enabled_actions']
    if (not isinstance(enabled, (tuple, list)) or len(set(enabled)) != len(enabled)
            or any(action not in ACTIONS for action in enabled)):
        raise AuditMismatch('invalid enabled actions')
    goal = _goal(context['task']['final_goal'], actor_id)
    temporary = context['task']['allowed_temporary_goals']
    if not isinstance(temporary, (tuple, list)):
        raise AuditMismatch('invalid role temporary goals')
    for item in temporary:
        _goal(item, actor_id)
    desired = actor['motion']['desired_speed_mps']
    distance = cfg['side_step_distance_m']
    radius = cfg['side_step_radius_m']
    state = context['own_feedback']['own_state']
    if (not _finite(desired) or desired < 0 or not _finite(distance) or distance <= 0
            or not _finite(radius) or radius <= 0 or not _vector(state['position_sl_m'])
            or not _finite(state['body_heading_rad'])):
        raise AuditMismatch('invalid role motion or side-step parameters')
    if not isinstance(previous_intent, dict) or previous_intent.get('actor_id') != actor_id:
        raise EvidenceGap('previous role policy proposal is unavailable')

    result = []
    def add(action, target, speed):
        result.append({'candidate_id': f"{action}.{target['goal_ref']}.{speed:.4f}",
                       'action': action, 'goal': deepcopy(target), 'desired_speed_mps': speed})

    if 'PROCEED' in enabled:
        add('PROCEED', goal, desired)
    if 'STOP' in enabled:
        add('STOP', goal, 0.)
    if 'RETREAT' in enabled and temporary:
        add('RETREAT', temporary[0], desired)
    s, lateral = state['position_sl_m']
    heading = state['body_heading_rad']
    for action, sign in (('SIDE_LEFT', 1), ('SIDE_RIGHT', -1)):
        if action not in enabled:
            continue
        previous = previous_intent.get('goal_snapshot') if previous_intent.get('action') == action else None
        if previous is not None:
            target = _goal(previous, actor_id)
        else:
            target = {'goal_ref': f'{actor_id}.{action.lower()}.{frame}', 'owner_actor_id': actor_id,
                      'region': {'center_sl_m': [s + sign * distance * math.sin(heading),
                                                lateral - sign * distance * math.cos(heading)],
                                 'radius_m': radius}, 'kind': 'temporary'}
        add(action, target, desired)
    if not result:
        raise AuditMismatch('no enabled role candidates')
    return result


class RoleReplay:
    """Reconstruct own action state and completed activation events from frames."""
    def __init__(self, actor_id, physics_step_s, stop_speed_epsilon):
        if (not isinstance(actor_id, str) or not actor_id or not _finite(physics_step_s)
                or physics_step_s <= 0 or not _finite(stop_speed_epsilon) or stop_speed_epsilon < 0):
            raise AuditMismatch('invalid role replay configuration')
        self.actor_id = actor_id
        self.dt = physics_step_s
        self.stop_epsilon = stop_speed_epsilon
        self.last_frame = -1
        self.events = []
        self.readbacks = {}
        self.queries = []
        self.ended = False

    def observe(self, context, *, episode_end=False):
        if self.ended:
            raise AuditMismatch('frame after episode end')
        actor = self.actor_id
        frame = context['frame']
        if type(frame) is not int or frame != self.last_frame + 1:
            raise EvidenceGap('role frames must be continuous from frame zero')
        if (type(episode_end) is not bool or context.get('actor_id') != actor
                or any(context.get(key) is not None for key in ('observation', 'features', 'belief'))
                or context['task']['actor_id'] != actor or context['own_feedback']['actor_id'] != actor
                or context['own_feedback']['frame'] != frame
                or context['own_feedback']['own_state']['actor_id'] != actor):
            raise AuditMismatch('invalid role-local context')
        scheduler = context['scheduler_snapshot']
        if (not isinstance(scheduler, dict) or scheduler.get('actor_id') != actor
                or scheduler.get('frame') != frame or context['active_intent'] != scheduler.get('active_intent')):
            raise AuditMismatch('invalid decision-before scheduler snapshot')
        active = scheduler['active_intent']
        intent = active['intent']
        activated = active['activated_frame']
        if (intent.get('actor_id') != actor or intent.get('action') not in ROLE_ACTIONS
                or not isinstance(intent.get('intent_id'), str) or not intent['intent_id']
                or type(intent.get('sequence')) is not int or intent['sequence'] < 0
                or type(intent.get('proposed_frame')) is not int or type(activated) is not int
                or not 0 <= intent['proposed_frame'] <= activated <= frame
                or active.get('age_frames') != frame - activated
                or (intent['sequence'] == 0 and (intent['action'] != 'WAIT' or activated != 0
                                                  or intent['proposed_frame'] != 0))
                or (intent['sequence'] > 0 and intent['proposed_frame'] >= activated)):
            raise AuditMismatch('invalid active role intent')
        if frame == 0 and intent['sequence'] != 0:
            raise EvidenceGap('initial role intent is unavailable')
        own = context['own_feedback']['own_state']
        if not _vector(own['position_sl_m']) or not _vector(own['velocity_sl_m']):
            raise AuditMismatch('invalid own motion feedback')
        task = context['task']
        goals = [task['final_goal'], *task['allowed_temporary_goals']]
        for item in goals:
            _goal(item, actor)
        target = intent.get('goal_snapshot')
        if target is not None:
            _goal(target, actor)
            if target['goal_ref'] != intent['goal_ref']:
                raise AuditMismatch('active goal reference does not match snapshot')
        else:
            target = next((item for item in goals if item['goal_ref'] == intent['goal_ref']), None)
        semantic = (intent['action'], intent['goal_ref'], intent['desired_speed_mps'], intent.get('goal_snapshot'))
        if not self.events or self.events[-1]['semantic'] != semantic:
            if self.events:
                self.events[-1]['ended_frame'] = frame
            self.events.append({'semantic': deepcopy(semantic), 'action': intent['action'],
                                'owner': target['owner_actor_id'] if target is not None else None,
                                'activations': [], 'ended_frame': None})
        event = self.events[-1]
        ids = [item['intent_id'] for item in event['activations']]
        if intent['intent_id'] not in ids:
            event['activations'].append({'intent_id': intent['intent_id'],
                                         'origin': 'initialization' if intent['sequence'] == 0 else 'policy_submission',
                                         'proposed_frame': intent['proposed_frame'],
                                         'activated_frame': activated})
        if context.get('applied_intent_id') == intent['intent_id']:
            self.readbacks.setdefault(intent['intent_id'], frame)
        first_readback = self.readbacks.get(intent['intent_id'])
        speed = math.hypot(*own['velocity_sl_m'])
        distance = radius = arrived = None
        if target is not None:
            radius = target['region']['radius_m']
            distance = math.dist(own['position_sl_m'], target['region']['center_sl_m'])
            if intent['action'] not in ('STOP', 'WAIT'):
                arrived = distance <= radius and speed <= self.stop_epsilon
        plan = context.get('active_plan')
        phase = plan['phase'] if plan is not None else None
        if plan is not None and (plan.get('actor_id') != actor or plan.get('intent_id') != intent['intent_id']
                                 or plan.get('generated_frame', frame + 1) > frame):
            raise AuditMismatch('active plan does not belong to the active role intent')
        if phase == 'BLOCKED':
            status = 'blocked'
        elif context.get('applied_intent_id') != intent['intent_id']:
            status = 'awaiting_control'
        elif intent['action'] in ('STOP', 'WAIT'):
            status = 'stopped' if speed <= self.stop_epsilon else 'decelerating'
        elif arrived:
            status = 'arrived'
        elif target is None:
            status = 'goal_unknown'
        else:
            status = 'executing'
        pending = []
        for item in scheduler['pending_intents']:
            queued = item['intent']
            eligible = item['eligible_frame']
            if (queued.get('actor_id') != actor or queued.get('action') not in ROLE_ACTIONS
                    or type(queued.get('proposed_frame')) is not int or queued['proposed_frame'] >= frame
                    or type(eligible) is not int or eligible <= frame):
                raise AuditMismatch('invalid pending role intent')
            pending.append({'actor_id': actor, 'intent_id': queued['intent_id'], 'action': queued['action'],
                            'proposed_frame': queued['proposed_frame'], 'eligible_frame': eligible,
                            'remaining_s': (eligible - frame) * self.dt})
        # Insertion order matches the serialized OwnActionSnapshot in the model prompt.
        state = {'actor_id': actor, 'frame': frame, 'time_s': frame * self.dt,
                 'action': intent['action'], 'active_intent_id': intent['intent_id'],
                 'proposed_frame': intent['proposed_frame'], 'activated_frame': activated,
                 'elapsed_s': (frame - activated) * self.dt, 'status': status, 'motion_phase': phase,
                 'speed_mps': speed, 'goal_ref': intent['goal_ref'], 'distance_to_goal_m': distance,
                 'goal_radius_m': radius, 'arrived': arrived, 'applied_intent_id': context.get('applied_intent_id'),
                 'origin': 'initialization' if intent['sequence'] == 0 else 'policy_submission',
                 'goal_owner_actor_id': event['owner'], 'active_first_control_readback_frame': first_readback,
                 'active_first_motion_feedback_frame': first_readback, 'pending_intents': pending}
        self.last_frame = frame
        self.current_state = state
        if episode_end:
            event['ended_frame'] = frame
            self.ended = True
        return state

    def history(self, arm):
        if arm not in 'ABCDEF' or len(arm) != 1 or self.last_frame < 0:
            raise AuditMismatch('invalid arm or missing role frame')
        if arm in ('A', 'B'):
            return [], None
        if arm in ('C', 'D'):
            values = [dict(action=item['action'], frame=item['frame'], origin='query') for item in self.queries[-5:]]
            if arm == 'D':
                reduced = []
                for item in values:
                    if reduced and reduced[-1]['action'] == item['action']:
                        reduced[-1] = item
                    else:
                        reduced.append(item)
                values = reduced
            return values, None
        initialization = None
        status = 'unknown'
        policy = []
        for event in self.events:
            ended = event['ended_frame'] is not None
            for activation in event['activations']:
                if activation['origin'] == 'initialization':
                    status = 'completed' if ended else 'active'
                    if ended:
                        initialization = {'action': event['action'], 'frame': activation['activated_frame'],
                                          'origin': 'initialization'}
            starts = [item for item in event['activations'] if item['origin'] == 'policy_submission']
            if ended and starts:
                policy.append({'action': event['action'], 'frame': starts[0]['activated_frame'],
                               'origin': 'activation'})
        values = policy[-5:]
        if arm == 'F':
            if status == 'unknown':
                raise EvidenceGap('initialization provenance unavailable for M05 F')
            if initialization is not None:
                values = [initialization, *values]
        if any(item['frame'] >= self.last_frame for item in values):
            raise AuditMismatch('history includes an activation from the query frame')
        return values, status

    def add_answer(self, frame, raw_response, recorded_action, candidates):
        if frame != self.last_frame or not isinstance(raw_response, str):
            raise AuditMismatch('model answer does not belong to the current role frame')
        try:
            value = json.loads(raw_response)
            action = value['action'] if isinstance(value, dict) and set(value) == {'action'} and value['action'] in candidates else None
        except (TypeError, ValueError, KeyError):
            action = None
        if action != recorded_action:
            raise AuditMismatch('recorded model action differs from its response')
        if action is not None:
            self.queries.append({'frame': frame, 'action': action})
        return action


def reconstruct_prompt(frame, image_frames, physics_step_s, arm, own_state, history, candidates):
    """Render the registered prompt without calling the production adapter."""
    if arm not in 'ABCDEF' or len(arm) != 1 or (arm == 'A') != (own_state is None):
        raise AuditMismatch('prompt arm and own action state disagree')
    actions = [candidate['action'] for candidate in candidates]
    if (not actions or len(actions) != len(set(actions)) or any(action not in ACTIONS for action in actions)
            or any(type(item) is not int or item > frame for item in image_frames)):
        raise AuditMismatch('invalid prompt images or candidates')
    prompt = ('You are a pedestrian who wants to reach the opposite side of a road. '
              'These images show your own view from oldest to newest.\n')
    for index, image_frame in enumerate(image_frames, 1):
        age = (frame - image_frame) * physics_step_s
        prompt += f'Image {index}, {age:.2f} seconds ago: <image>\n'
    if arm != 'A':
        prompt += 'Your current action and execution state: ' + json.dumps(
            own_state, separators=(',', ':'), allow_nan=False) + '\n'
    prompt += 'Your previous action records: ' + json.dumps(history, separators=(',', ':'), allow_nan=False) + '\n'
    prompt += ('Repeating the same side step maintains its target, including after arrival. '
               'You may choose a different action using the new images.\n')
    prompt += 'Choose your next action from these options:\n'
    prompt += '\n'.join(f'{action}: {DESCRIPTIONS[action]}' for action in actions)
    prompt += '\nReply only with a JSON object {"action":"ACTION_NAME"} using one listed action.'
    return prompt


def reconstruct_legacy_prompt(frame, image_frames, physics_step_s, mode, choices, candidates):
    """Render the historical none/recent prompt from independently replayed choices."""
    actions = [candidate['action'] for candidate in candidates]
    if (mode not in ('none', 'recent') or not actions or len(actions) != len(set(actions))
            or any(action not in ACTIONS for action in actions)
            or any(type(item) is not int or item > frame for item in image_frames)):
        raise AuditMismatch('invalid historical prompt mode, images or candidates')
    prompt = ('You are a pedestrian who wants to reach the opposite side of a road. '
              'These images show your own view from oldest to newest.\n')
    for index, image_frame in enumerate(image_frames, 1):
        age = (frame - image_frame) * physics_step_s
        prompt += f'Image {index}, {age:.2f} seconds ago: <image>\n'
    memory = choices if mode == 'recent' else []
    prompt += 'Your recent decisions: ' + json.dumps(memory, separators=(',', ':')) + '\n'
    prompt += 'Choose your next action from these options:\n'
    prompt += '\n'.join(f'{action}: {DESCRIPTIONS[action]}' for action in actions)
    prompt += '\nReply only with a JSON object {"action":"ACTION_NAME"} using one listed action.'
    return prompt


def validate_sensor_stream(sensors, *, actor_id, episode_id, first_native=None):
    """Validate the full arrival stream and locate errors by sensor capture frame."""
    by_frame = {}
    for sensor in sensors:
        if (sensor.get('schema_version') != 'sensor_availability_capture.v1'
                or sensor.get('actor_id') != actor_id or sensor.get('episode_id') != episode_id
                or sensor.get('sensor_id') != 'role_' + actor_id):
            raise AuditMismatch('sensor arrival is not owned by the role')
        captured, available, native = sensor.get('capture_frame'), sensor.get('available_frame'), sensor.get('native_frame')
        if (type(captured) is not int or type(available) is not int or type(native) is not int
                or captured > available or (first_native is not None and native != first_native + captured)
                or sensor.get('availability') not in ('available', 'unavailable')):
            raise AuditMismatch(f'role sensor frame {captured}: invalid timing or native frame')
        if captured in by_frame:
            raise AuditMismatch(f'role sensor frame {captured}: duplicate arrival')
        by_frame[captured] = sensor
    return by_frame


def select_images(sensors, *, actor_id, episode_id, frame, config, first_native=None):
    """Rebuild the entire selected frame list from the role's recorded arrivals."""
    history = config['history_frames']
    stride = config['stride_frames']
    lag = config['attention_lag_frames']
    max_lag = config['max_attention_lag_frames']
    if (any(type(value) is not int for value in (frame, history, stride, lag, max_lag))
            or frame < 0 or history < 1 or not 1 <= stride <= history or not 0 <= lag <= max_lag):
        raise AuditMismatch('invalid image selection configuration')
    by_frame = validate_sensor_stream(sensors, actor_id=actor_id, episode_id=episode_id,
                                      first_native=first_native)
    cutoff = frame - lag
    oldest_cache = frame - history - max_lag - 2
    selected = []
    for captured, sensor in sorted(by_frame.items()):
        if (sensor['availability'] == 'available' and sensor['available_frame'] <= frame
                and captured >= oldest_cache and cutoff - history <= captured <= cutoff
                and (cutoff - captured) % stride == 0):
            if sensor.get('encoding') != 'rgb8' or not isinstance(sensor.get('content_sha256'), str):
                raise EvidenceGap('available role image lacks RGB evidence')
            selected.append(sensor)
    return selected


def verify_memory_snapshot(replay, snapshot, frame, *, last_frame):
    """Check the independently reconstructable identity and timing of memory events."""
    if (not isinstance(snapshot, dict) or snapshot.get('schema_version') != 'own_action_memory.v1'
            or snapshot.get('actor_id') != replay.actor_id or snapshot.get('frame') != frame
            or not isinstance(snapshot.get('history'), list)
            or not _same(snapshot.get('recent_choices'), replay.queries[-5:])):
        raise AuditMismatch('role memory identity or recent query choices differ')
    history = snapshot['history']
    ended = [event for event in replay.events if event['ended_frame'] is not None]
    # A final snapshot may include the just-closed current event; terminal status
    # remains unknown until independently recorded episode-end evidence exists.
    if history and replay.events and replay.events[-1]['ended_frame'] is None:
        active_ids = [item['intent_id'] for item in replay.events[-1]['activations']]
        if history[-1].get('intent_ids') == active_ids and history[-1].get('ended_frame') == frame:
            if not last_frame:
                raise AuditMismatch('role memory closes the current event before the last recorded frame')
            current = deepcopy(replay.events[-1])
            current['ended_frame'] = frame
            ended.append(current)
    ended = ended[-5:]
    if len(history) != len(ended):
        raise AuditMismatch('role memory completed event count differs')
    for actual, event in zip(history, ended):
        activations = event['activations']
        first = activations[0]
        finish = event['ended_frame']
        expected = {'actor_id': replay.actor_id, 'action': event['action'], 'goal_ref': event['semantic'][1],
                    'desired_speed_mps': event['semantic'][2],
                    'intent_ids': [item['intent_id'] for item in activations],
                    'proposed_frame': first['proposed_frame'], 'activated_frame': first['activated_frame'],
                    'activated_s': first['activated_frame'] * replay.dt,
                    'duration_s': (finish - first['activated_frame']) * replay.dt,
                    'origin': first['origin'], 'goal_owner_actor_id': event['owner'],
                    'ended_frame': finish, 'ended_s': finish * replay.dt}
        if any(key not in actual or not _same(actual[key], value) for key, value in expected.items()):
            raise AuditMismatch('role memory completed event identity or timing differs')
        recorded = actual.get('intent_activations')
        if not isinstance(recorded, list) or len(recorded) != len(activations):
            raise AuditMismatch('role memory activation count differs')
        for item, activation in zip(recorded, activations):
            if any(key not in item or not _same(item[key], value) for key, value in activation.items()):
                raise AuditMismatch('role memory activation identity or timing differs')


def reconstruct_request(actor, clock, context, previous_intent, replay):
    """Rebuild role request fields from frozen settings and role-local state."""
    cfg = actor['behavior']['pure_visual_model']
    mode = cfg.get('memory_mode')
    arm = cfg.get('m05_arm')
    if (mode == 'm05' and arm not in ('A', 'B', 'C', 'D', 'E', 'F')) or mode not in ('m05', 'none', 'recent'):
        raise AuditMismatch('role is not configured for an audited memory mode')
    frame = context['frame']
    if replay.last_frame != frame:
        raise EvidenceGap('role state was not reconstructed for this query')
    candidates = reconstruct_candidates(actor, context, previous_intent)
    history, status = replay.history(arm) if mode == 'm05' else ([], None)
    delay = actor['reaction_delay']
    if delay['kind'] == 'fixed':
        delay_range = [delay['frames'], delay['frames']]
    else:
        values = delay['values']
        if not values:
            raise AuditMismatch('reaction delay distribution is empty')
        delay_range = [min(values), max(values)]
    motion = actor['motion']
    contract = {'physics_step_s': clock['physics_step_ns'] / 1e9,
                'next_periodic_query_frame': frame + cfg['query_period_frames'],
                'reaction_delay_frames_range': delay_range,
                'control_application_lag_frames': clock['control_application_lag_frames'],
                'maximum_speed_mps': motion['max_speed_mps'],
                'acceleration_limit_mps2': motion['acceleration_limit'],
                'deceleration_limit_mps2': motion['deceleration_limit'],
                'turn_rate_limit_radps': motion['heading_rate_limit']}
    result = {'actor_id': actor['actor_id'], 'frame': frame,
            'own_state': deepcopy(context['own_feedback']['own_state']),
            'final_goal': deepcopy(context['task']['final_goal']), 'candidates': candidates,
            'recent_choices': [] if mode == 'm05' else deepcopy(replay.queries[-5:]), 'history_frames': cfg['history_frames'],
            'stride_frames': cfg['stride_frames'], 'attention_lag_frames': cfg['attention_lag_frames'],
            'action_contract': contract, 'own_action_state': deepcopy(replay.current_state) if mode == 'm05' and arm != 'A' else None,
            'executed_action_history': []}
    if mode == 'm05':
        result.update(m05_arm=arm, m05_history=history, m05_initialization_status=status)
    return result


def advance_scheduler(previous, frame):
    """Independently advance the prior post-submission queue to this frame."""
    if previous is None:
        raise EvidenceGap('previous scheduler state is unavailable')
    active = deepcopy(previous['active_intent'])
    pending = deepcopy(previous['pending_intents'])
    due = [item for item in pending if item['eligible_frame'] <= frame
           and item['intent']['sequence'] > active['intent']['sequence']]
    if due:
        chosen = max(due, key=lambda item: item['intent']['sequence'])
        active = {'intent': chosen['intent'], 'activated_frame': frame, 'age_frames': 0}
    pending = [item for item in pending if item['intent']['sequence'] > active['intent']['sequence']]
    active['age_frames'] = frame - active['activated_frame']
    return {'actor_id': previous['actor_id'], 'frame': frame, 'active_intent': active, 'pending_intents': pending}


def verify_submission(actor, frame, before, after, decision, submission, last_sequence):
    """Verify the recorded queue delta without trusting its reported status."""
    if decision is None:
        if submission is not None or after != before:
            raise AuditMismatch('scheduler changed without a role decision')
        return last_sequence
    if submission is None:
        raise EvidenceGap('role scheduler submission is missing')
    intent = decision['proposed_intent']
    if (submission.get('schema_version') != 'scheduler_submission_capture.v1'
            or submission.get('intent') != intent or submission.get('scheduler_before') != before
            or submission.get('scheduler_after') != after or submission.get('frame') != frame
            or submission.get('actor_id') != actor['actor_id']):
        raise AuditMismatch('scheduler submission does not match decision and snapshots')
    sequence = intent['sequence']
    expected = deepcopy(before)
    if sequence <= last_sequence:
        status = 'no_op'
        eligible = None
    else:
        eligible = submission.get('eligible_frame')
        if type(eligible) is not int:
            raise EvidenceGap('accepted role intent lacks an eligibility frame')
        delay = eligible - frame
        allowed = actor['reaction_delay']
        if ((allowed['kind'] == 'fixed' and delay != allowed['frames'])
                or (allowed['kind'] != 'fixed' and delay not in allowed['values']) or delay < 1):
            raise AuditMismatch('role reaction delay differs from frozen configuration')
        expected['pending_intents'].append({'intent': deepcopy(intent), 'eligible_frame': eligible, 'delay_frames': delay})
        status = 'accepted'
        last_sequence = sequence
    if (after != expected or submission.get('status') != status or submission.get('eligible_frame') != eligible
            or submission.get('evidence_source') != 'snapshot_delta'):
        raise AuditMismatch('role scheduler submission delta differs')
    return last_sequence


def _selected_candidate(actor, context, previous, candidates, action, blocked):
    """Rebuild the candidate selected by the policy, including its fallback."""
    status = context['task']['own_task_status']
    speed = math.hypot(*context['own_feedback']['own_state']['velocity_sl_m'])
    stop = 'STOP' if speed > actor['motion']['stop_speed_epsilon'] else 'WAIT'
    if status in ('complete', 'terminated'):
        target = context['task']['final_goal']
        prefix = 'task_' + status + '.'
    elif context['frame'] < actor['behavior'].get('decision_start_frame', 0) or action not in [x['action'] for x in candidates]:
        active, plan = context['active_intent'], context['active_plan']
        temporary = context['task']['allowed_temporary_goals']
        if (active is not None and plan is not None and plan['phase'] == 'BLOCKED'
                and plan['intent_id'] == active['intent']['intent_id']):
            ref = active['intent']['goal_ref']
            if any(goal['goal_ref'] == ref for goal in temporary):
                blocked.add(ref)
        target = next((goal for goal in temporary if goal['goal_ref'] == previous['goal_ref']
                       and goal['goal_ref'] not in blocked), context['task']['final_goal'])
        prefix = 'perception_stale.'
    else:
        selected = next(candidate for candidate in candidates if candidate['action'] == action)
        return candidates, selected
    selected = {'candidate_id': f"{prefix}{stop}.{target['goal_ref']}.0.0000", 'action': stop,
                'goal': deepcopy(target), 'desired_speed_mps': 0.}
    return [selected], selected


def _next_proposal(actor, frame, previous, selected):
    tolerance = actor['behavior']['semantic_speed_tolerance_mps']
    changed = (previous['action'] != selected['action'] or previous['goal_ref'] != selected['goal']['goal_ref']
               or abs(previous['desired_speed_mps'] - selected['desired_speed_mps']) > tolerance)
    if not changed:
        return deepcopy(previous)
    sequence = previous['sequence'] + 1
    snapshot = deepcopy(selected['goal']) if selected['action'] in ('SIDE_LEFT', 'SIDE_RIGHT') else None
    return {'actor_id': actor['actor_id'], 'intent_id': f"{actor['actor_id']}.intent.{sequence}",
            'sequence': sequence, 'action': selected['action'], 'goal_ref': selected['goal']['goal_ref'],
            'desired_speed_mps': selected['desired_speed_mps'], 'proposed_frame': frame,
            'replaces': previous['intent_id'], 'goal_snapshot': snapshot}


def _parse_json(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise AuditMismatch('duplicate JSON key: ' + key)
            result[key] = value
        return result
    def invalid(value):
        raise AuditMismatch('non-finite JSON value: ' + value)
    try:
        text = raw.decode('utf-8') if isinstance(raw, bytes) else raw
        return json.loads(text, object_pairs_hook=unique, parse_constant=invalid)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise AuditMismatch('invalid JSON evidence') from exc


def _jsonl(raw):
    lines = raw.splitlines()
    if any(not line.strip() for line in lines):
        raise AuditMismatch('blank record in JSONL evidence')
    return [_parse_json(line) for line in lines]


def _verify_consumption(record, expected, sensors, read_artifact, *, mode):
    """Verify available request, selected frame list, prompt and stored bytes."""
    actor, frame = expected['actor_id'], expected['frame']
    record_keys = {'schema_version', 'episode_id', 'actor_id', 'frame', 'status', 'prompt', 'prompt_sha256',
                   'attention_cutoff_frame', 'images', 'image_tensor', 'resources', 'generation', 'token_status',
                   'token_capture', 'raw_response', 'action', 'error', 'capture_gaps'}
    if mode == 'm05':
        record_keys.update(('request', 'request_sha256'))
    version = 'role_model_consumption_capture.v2' if mode == 'm05' else 'role_model_consumption_capture.v1'
    if (set(record) != record_keys or record.get('schema_version') != version
            or record.get('actor_id') != actor or record.get('frame') != frame
            or record.get('status') != 'completed' or record.get('error') is not None):
        raise AuditMismatch('invalid completed role consumption identity')
    if mode == 'm05':
        request = record.get('request')
        if not isinstance(request, dict) or sha256(canonical_bytes(request)).hexdigest() != record.get('request_sha256'):
            raise AuditMismatch('M05 request hash mismatch')
        if not _same(request, expected):
            fields = sorted(set(request) ^ set(expected) | {key for key in set(request) & set(expected)
                                                           if not _same(request[key], expected[key])})
            raise AuditMismatch('M05 request differs in fields: ' + ', '.join(fields))
    generation = record.get('generation')
    actions = [item['action'] for item in expected['candidates']]
    if (not isinstance(generation, dict) or generation.get('memory_mode') != mode
            or (mode == 'm05' and generation.get('m05_arm') != expected['m05_arm'])
            or (mode != 'm05' and 'm05_arm' in generation) or generation.get('candidate_actions') != actions
            or generation.get('do_sample') is not False or generation.get('grammar') != 'finite_json_actions.v1'):
        raise AuditMismatch('generation settings differ from reconstructed request')
    preprocessing = {'color_mode': 'RGB', 'resize': [448, 448], 'resampling': 'bicubic', 'layout': 'CHW',
                     'dtype': 'bfloat16', 'divisor': 255., 'mean': [.485, .456, .406], 'std': [.229, .224, .225]}
    if not _same(generation.get('preprocessing'), preprocessing):
        raise AuditMismatch('model preprocessing settings differ from the registered template')
    token_status, token_capture = record.get('token_status'), record.get('token_capture')
    if token_status == 'captured':
        if not isinstance(token_capture, dict) or set(token_capture) != {'input_ids', 'attention_mask', 'generated_token_ids'}:
            raise AuditMismatch('captured token fields are invalid')
        for key in ('input_ids', 'attention_mask', 'generated_token_ids'):
            value = token_capture[key]
            if (not isinstance(value, list) or len(value) != 1 or not isinstance(value[0], list) or not value[0]
                    or any(type(item) is not int or item < 0 for item in value[0])):
                raise AuditMismatch('captured token batch is invalid')
        if (len(token_capture['input_ids'][0]) != len(token_capture['attention_mask'][0])
                or any(item not in (0, 1) for item in token_capture['attention_mask'][0])):
            raise AuditMismatch('captured token attention mask is invalid')
    elif token_status != 'unknown' or token_capture is not None:
        raise AuditMismatch('token capture status is invalid')
    if not isinstance(record['capture_gaps'], list) or any(not isinstance(x, str) for x in record['capture_gaps']):
        raise AuditMismatch('consumption gap list is invalid')
    if (type(record.get('attention_cutoff_frame')) is not int
            or record['attention_cutoff_frame'] != frame - expected['attention_lag_frames']):
        raise AuditMismatch('consumption attention cutoff differs from the request')
    images = record.get('images')
    if not isinstance(images, list) or [item.get('capture_frame') for item in images] != [x['capture_frame'] for x in sensors]:
        raise AuditMismatch('actual image selection differs from role arrivals')
    from PIL import Image
    for image, sensor in zip(images, sensors):
        if (set(image) != {'sensor_id', 'capture_frame', 'native_frame', 'available_frame', 'width', 'height',
                           'rgb_sha256', 'png_sha256', 'relative_path'}
                or image.get('sensor_id') != sensor['sensor_id'] or image.get('native_frame') != sensor['native_frame']
                or image.get('available_frame') != sensor['available_frame']
                or image.get('rgb_sha256') != sensor['content_sha256']):
            raise AuditMismatch('consumed image differs from role arrival')
        raw = read_artifact(image['relative_path'], image['png_sha256'])
        try:
            with Image.open(BytesIO(raw)) as png:
                if (png.format != 'PNG' or png.mode != 'RGB' or png.size != (image['width'], image['height'])
                        or getattr(png, 'n_frames', 1) != 1):
                    raise AuditMismatch('consumed PNG format or dimensions differ')
                png.load()
                if sha256(png.tobytes()).hexdigest() != image['rgb_sha256']:
                    raise AuditMismatch('consumed PNG pixels differ from recorded RGB')
        except (OSError, KeyError, TypeError) as exc:
            raise AuditMismatch('consumed PNG could not be decoded') from exc
    tensor = record.get('image_tensor')
    if not isinstance(tensor, dict):
        raise EvidenceGap('consumed tensor is unavailable')
    shape = [len(images), 3, 448, 448]
    if (set(tensor) != {'shape', 'dtype', 'byte_order', 'nbytes', 'relative_path', 'sha256'}
            or not _same(tensor.get('shape'), shape) or tensor.get('dtype') != 'bfloat16'
            or tensor.get('byte_order') not in ('little', 'big') or tensor.get('nbytes') != math.prod(shape) * 2):
        raise AuditMismatch('consumed tensor metadata differs')
    tensor_bytes = read_artifact(tensor['relative_path'], tensor['sha256'])
    if len(tensor_bytes) != tensor['nbytes']:
        raise AuditMismatch('consumed tensor byte count differs')
    image_frames = [item['capture_frame'] for item in sensors]
    step = expected['action_contract']['physics_step_s']
    if mode == 'm05':
        prompt = reconstruct_prompt(frame, image_frames, step, expected['m05_arm'],
                                    expected['own_action_state'], expected['m05_history'], expected['candidates'])
    else:
        prompt = reconstruct_legacy_prompt(frame, image_frames, step, mode,
                                           expected['recent_choices'], expected['candidates'])
    if (record.get('prompt') != prompt or sha256(prompt.encode('utf-8')).hexdigest() != record.get('prompt_sha256')):
        raise AuditMismatch('actual prompt differs from independently reconstructed prompt')


def audit_streams(actor, clock, episode, before_rows, after_rows, submissions, sensors, read_artifact):
    """Audit one synthetic role trace; missing upstream evidence remains a gap."""
    if not before_rows or len(before_rows) != len(after_rows):
        raise EvidenceGap('before and after role frame coverage is incomplete')
    by_frame = {}
    for item in submissions:
        frame = item.get('frame')
        if type(frame) is not int or frame in by_frame:
            raise AuditMismatch('duplicate or invalid scheduler submission frame')
        by_frame[frame] = item
    replay = RoleReplay(actor['actor_id'], clock['physics_step_ns'] / 1e9, actor['motion']['stop_speed_epsilon'])
    previous = {'actor_id': actor['actor_id'], 'intent_id': actor['actor_id'] + '.intent.0', 'sequence': 0,
                'action': 'WAIT', 'goal_ref': actor['task']['final_goal']['goal_ref'], 'desired_speed_mps': 0.,
                'proposed_frame': 0, 'replaces': None, 'goal_snapshot': None}
    cfg = actor['behavior']['pure_visual_model']
    mode = cfg.get('memory_mode')
    if mode not in ('m05', 'none', 'recent'):
        raise AuditMismatch('unsupported role memory mode')
    previous_scheduler = None
    last_sequence = 0
    last_query = None
    cached_candidates = None
    cached_action = None
    blocked = set()
    queries = pending_queries = 0
    consumption_gaps = set()
    dimension_mismatches = []
    model_identity_mismatches = []
    recorded_weight_sha256 = None
    cached_raw = None
    cached_frames = cached_native = cached_prompt_sha = None
    cached_model_identity = None
    first_native = before_rows[0].get('native_frame')
    if type(first_native) is not int or first_native < 0:
        raise EvidenceGap('initial native frame is unavailable')
    validate_sensor_stream(sensors, actor_id=actor['actor_id'], episode_id=episode, first_native=first_native)
    for frame, (before, after) in enumerate(zip(before_rows, after_rows)):
        try:
            before_frame, after_frame = before.get('frame'), after.get('frame')
            if type(before_frame) is not int or type(after_frame) is not int:
                raise AuditMismatch('role frame number is invalid')
            if before_frame > frame or after_frame > frame:
                raise EvidenceGap('role frame is missing')
            if before_frame < frame or after_frame < frame:
                raise AuditMismatch('role frame is duplicated or out of order')
            if (before.get('schema_version') != 'before_decision_capture.v1'
                    or after.get('schema_version') != 'after_decision_capture.v1'
                    or before.get('episode_id') != episode or after.get('episode_id') != episode
                    or before.get('actor_id') != actor['actor_id'] or after.get('actor_id') != actor['actor_id']
                    or before.get('native_frame') != first_native + frame
                    or before.get('native_frame') != after.get('native_frame')):
                raise AuditMismatch('role frame identity or native frame mismatch')
            context = before['context']
            if not _same(context['task']['final_goal'], actor['task']['final_goal']):
                raise AuditMismatch('role final goal differs from the frozen task')
            if any(not any(_same(goal, allowed) for allowed in actor['task']['temporary_goals'])
                   for goal in context['task']['allowed_temporary_goals']):
                raise AuditMismatch('role temporary goal differs from the frozen task')
            if frame == 0:
                if context['scheduler_snapshot']['active_intent']['intent'] != previous:
                    raise AuditMismatch('initial scheduler intent differs from frozen role policy')
            elif context['scheduler_snapshot'] != advance_scheduler(previous_scheduler, frame):
                raise AuditMismatch('decision-before scheduler does not follow prior queue')
            state = replay.observe(context)
            if before.get('memory_status') != 'available' or before.get('memory_snapshot') is None:
                raise EvidenceGap('role action memory snapshot unavailable')
            if not _same(before['memory_snapshot'].get('current'), state):
                raise AuditMismatch('role action snapshot differs from independent reconstruction')
            verify_memory_snapshot(replay, before['memory_snapshot'], frame, last_frame=frame == len(before_rows) - 1)
            decision = after.get('decision')
            if after.get('policy_called') is not (decision is not None):
                raise AuditMismatch('policy call and decision record disagree')
            query_status = after.get('model_query_status')
            ref = after.get('consumed_evidence_ref')
            if query_status == 'unknown':
                raise EvidenceGap('model query status is unknown')
            if query_status not in ('queried', 'not_queried') or (query_status == 'not_queried' and ref is not None):
                raise AuditMismatch('invalid query status or stale consumption reference')
            if decision is not None:
                evidence = decision.get('policy_evidence')
                if (not isinstance(evidence, dict) or evidence.get('model_query_status') != query_status
                        or evidence.get('consumed_evidence_ref') != ref):
                    raise AuditMismatch('policy and collector query evidence disagree')
                terminal = context['task']['own_task_status'] in ('complete', 'terminated')
                before_start = frame < actor['behavior'].get('decision_start_frame', 0)
                scheduled = not terminal and not before_start and (last_query is None or frame - last_query >= cfg['query_period_frames'])
                if not terminal and not before_start and evidence.get('queried') is not scheduled:
                    raise AuditMismatch('policy query flag differs from the configured period')
                if scheduled:
                    cached_candidates = reconstruct_candidates(actor, context, previous)
                    selected_images = select_images(sensors, actor_id=actor['actor_id'], episode_id=episode,
                                                    frame=frame, config=cfg, first_native=first_native)
                    cached_frames = [item['capture_frame'] for item in selected_images]
                    cached_native = [item['native_frame'] for item in selected_images]
                    if query_status == 'queried':
                        if not isinstance(ref, dict) or set(ref) != {'relative_path', 'sha256'}:
                            raise EvidenceGap('queried role lacks its same-frame consumption reference')
                        raw = read_artifact(ref['relative_path'], ref['sha256'])
                        record = _parse_json(raw)
                        if record.get('episode_id') != episode:
                            raise AuditMismatch('consumption episode differs')
                        expected = reconstruct_request(actor, clock, context, previous, replay)
                        _verify_consumption(record, expected, selected_images, read_artifact, mode=mode)
                        camera = cfg['camera']
                        for image in record['images']:
                            if (image['width'], image['height']) != (camera['width'], camera['height']):
                                dimension_mismatches.append({'query_frame': frame, 'capture_frame': image['capture_frame'],
                                    'expected': [camera['width'], camera['height']],
                                    'actual': [image['width'], image['height']]})
                        resources = record['resources']
                        if (not isinstance(resources, dict) or any(not isinstance(resources.get(key), str) or not resources[key]
                                for key in ('model_id', 'revision', 'weight_sha256'))):
                            raise EvidenceGap('consumed model identity is unavailable')
                        weight = resources['weight_sha256']
                        if re.fullmatch(r'[0-9a-f]{64}', weight) is None:
                            raise EvidenceGap('recorded model weight SHA-256 is unavailable or invalid')
                        if recorded_weight_sha256 is not None and weight != recorded_weight_sha256:
                            raise AuditMismatch('recorded model weight SHA-256 changes between queries')
                        recorded_weight_sha256 = weight
                        weight_status = resources.get('weight_evidence_status')
                        pre, post = resources.get('weight_sha256_pre'), resources.get('weight_sha256_post')
                        for snapshot in (pre, post):
                            if snapshot is not None and (not isinstance(snapshot, str)
                                                         or re.fullmatch(r'[0-9a-f]{64}', snapshot) is None):
                                raise EvidenceGap('recorded model weight file snapshot is invalid')
                            if snapshot is not None and snapshot != weight:
                                raise AuditMismatch('reported weight file snapshots differ from the recorded weight')
                        if weight_status == 'pre_post_file_match':
                            if pre is None or post is None:
                                raise EvidenceGap('reported weight file snapshots are unavailable')
                        elif weight_status == 'changed':
                            raise AuditMismatch('reported model weight file changed during loading')
                        else:
                            consumption_gaps.add('model_weight_pre_post_file_status_not_confirmed')
                        cached_model_identity = {'model': resources['model_id'], 'revision': resources['revision'],
                                                 'weight_sha256': resources['weight_sha256']}
                        if (resources['model_id'], resources['revision']) != (cfg['model'], cfg['revision']):
                            model_identity_mismatches.append({'query_frame': frame,
                                'expected': {'model': cfg['model'], 'revision': cfg['revision']},
                                'recorded': {'model': resources['model_id'], 'revision': resources['revision']}})
                        if not _same(record['generation'].get('max_new_tokens'), cfg['max_new_tokens']):
                            raise AuditMismatch('maximum generated tokens differ from frozen configuration')
                        consumption_gaps.update(record['capture_gaps'])
                        cached_raw = record['raw_response']
                        cached_prompt_sha = record['prompt_sha256']
                        cached_action = replay.add_answer(frame, record['raw_response'], record['action'],
                                                          [item['action'] for item in cached_candidates])
                        if decision['policy_evidence'].get('raw_response') != record['raw_response']:
                            raise AuditMismatch('decision and consumed model response differ')
                        queries += 1
                        pending_queries += bool(context['scheduler_snapshot']['pending_intents'])
                    elif len(selected_images) < cfg['min_images']:
                        cached_action = None
                        cached_raw = ''
                        cached_prompt_sha = None
                        cached_model_identity = None
                    else:
                        raise EvidenceGap('scheduled model query has no verified consumption')
                    last_query = frame
                elif query_status == 'queried':
                    raise AuditMismatch('model query occurred outside its configured period')
                elif not terminal and not before_start and cached_candidates is None:
                    raise EvidenceGap('cached role candidates are unavailable')
                if not terminal and not before_start and (evidence.get('query_frame') != last_query
                                                          or evidence.get('raw_response') != cached_raw):
                    raise AuditMismatch('policy cached query frame or response differs')
                if not terminal and not before_start and (evidence.get('frame_numbers') != cached_frames
                                                          or evidence.get('native_frames') != cached_native
                                                          or evidence.get('prompt_sha256') != cached_prompt_sha):
                    raise AuditMismatch('policy image frames or prompt hash differ from actual consumption')
                if (not terminal and not before_start and cached_model_identity is not None
                        and any(evidence.get(key) != value for key, value in cached_model_identity.items())):
                    raise AuditMismatch('policy model identity differs from actual consumption')
                actual_candidates, selected = _selected_candidate(actor, context, previous,
                    cached_candidates or [], cached_action, blocked)
                expected_intent = _next_proposal(actor, frame, previous, selected)
                if (decision.get('actor_id') != actor['actor_id'] or decision.get('frame') != frame
                        or decision.get('candidates') != actual_candidates
                        or decision.get('selected_candidate_id') != selected['candidate_id']
                        or decision.get('proposed_intent') != expected_intent):
                    raise AuditMismatch('role decision or proposal differs from reconstructed policy')
                previous = expected_intent
            elif query_status != 'not_queried' or ref is not None:
                raise AuditMismatch('model query recorded without a policy call')
            submission = by_frame.pop(frame, None)
            if submission is not None and submission.get('episode_id') != episode:
                raise AuditMismatch('scheduler submission episode differs')
            last_sequence = verify_submission(actor, frame, context['scheduler_snapshot'],
                                              after['scheduler_after'], decision, submission, last_sequence)
            previous_scheduler = after['scheduler_after']
        except (AuditMismatch, EvidenceGap) as exc:
            raise type(exc)(f'frame {frame}: {exc}') from exc
        except (KeyError, TypeError, IndexError, OverflowError) as exc:
            raise AuditMismatch(f'frame {frame}: malformed role evidence ({type(exc).__name__})') from exc
    if by_frame:
        raise AuditMismatch('scheduler submissions fall outside the role frame stream')
    verified = ['role_current_state_and_event_identity_against_context', 'recent_query_choices',
                'scheduler_queue', 'selected_frames_from_recorded_arrivals', 'prompt',
                'stored_png_and_tensor_hashes', 'policy_proposals', 'policy_image_frame_and_prompt_evidence']
    unknown = ['sensor_stream_completeness', 'control_readback_provenance', 'rgb_to_tensor_recomputation',
               'token_decode_to_response', 'runtime_source_and_device', 'terminal_and_resource_cleanup',
               'historical_event_status_and_readbacks', 'policy_evidence_saved_image_file_hashes',
               'model_weight_resource_manifest_binding']
    if mode == 'm05':
        verified.append('request_fields')
    else:
        unknown.append('historical_actual_request_fields_not_in_v1_capture')
    return {'status': 'diagnostic_reconstruction', 'result': 'passed', 'frames': len(before_rows),
            'queries': queries, 'queries_with_pending_intent': pending_queries,
            'verified': verified, 'unknown': unknown,
            'image_dimensions_vs_config': ('unknown' if not queries else
                                            'different' if dimension_mismatches else 'matched'),
            'image_dimension_mismatches': dimension_mismatches,
            'model_identity_vs_config': ('unknown' if not queries else
                                          'different' if model_identity_mismatches else 'matched'),
            'model_identity_config_scope': 'name_and_revision_only',
            'model_identity_mismatches': model_identity_mismatches,
            'recorded_weight_sha256': recorded_weight_sha256,
            'recorded_weight_consistency': 'stable' if queries else 'unknown',
            'weight_manifest_binding': 'unknown',
            'consumption_gaps': sorted(consumption_gaps),
            'formal_episode_complete': False}


def audit_fixture(path, group, *, return_trace=False):
    """Read a synthetic B099 ZIP without extracting it or trusting expected answers."""
    if group not in ('A', 'B', 'C', 'D', 'E', 'F', 'historical_none', 'historical_recent'):
        raise AuditMismatch('fixture group is not registered')
    path = Path(path)
    try:
        available = path.is_file()
    except OSError as exc:
        raise EvidenceGap('synthetic fixture archive cannot be inspected') from exc
    if not available:
        raise EvidenceGap('synthetic fixture archive is unavailable')
    try:
        stream = path.open('rb')
    except OSError as exc:
        raise EvidenceGap('synthetic fixture archive cannot be opened') from exc
    with _fixture_stream(stream) as stream:
        try:
            archive_bytes = stream.read()
        except OSError as exc:
            raise EvidenceGap('synthetic fixture archive cannot be read') from exc
        fixture_hash = sha256(archive_bytes).hexdigest()
        try:
            archive = zipfile.ZipFile(BytesIO(archive_bytes))
        except zipfile.BadZipFile as exc:
            raise AuditMismatch('synthetic fixture is not a ZIP archive') from exc
        with archive:
            names = set()
            for item in archive.infolist():
                name = item.filename
                parts = PurePosixPath(name)
                if (not name or '\\' in name or parts.is_absolute() or '..' in parts.parts
                        or name in names or stat.S_ISLNK(item.external_attr >> 16)):
                    raise AuditMismatch('unsafe or duplicate fixture archive path')
                names.add(name)
            def read(relative):
                if relative not in names:
                    raise EvidenceGap('fixture file unavailable: ' + relative)
                try:
                    return archive.read(relative)
                except (OSError, zipfile.BadZipFile, RuntimeError) as exc:
                    raise AuditMismatch('fixture file could not be read: ' + relative) from exc
            spec = _parse_json(read(group + '/run_spec.json'))
            role = _parse_json(read(group + '/role_actor_spec.json'))
            clock = _parse_json(read(group + '/clock_spec.json'))
            episodes = spec.get('episodes')
            if not isinstance(episodes, list) or len(episodes) != 1 or not isinstance(episodes[0].get('episode_id'), str):
                raise AuditMismatch('fixture RunSpec must name one episode')
            episode = episodes[0]['episode_id']
            actors = [item for item in spec['scene']['actors'] if item.get('actor_id') == role.get('actor_id')]
            if len(actors) != 1 or actors[0] != role or spec.get('clock') != clock:
                raise AuditMismatch('fixture role or clock differs from RunSpec')
            cfg = role['behavior']['pure_visual_model']
            if ((group in 'ABCDEF' and (cfg.get('memory_mode') != 'm05' or cfg.get('m05_arm') != group))
                    or (group.startswith('historical_') and cfg.get('memory_mode') != group.removeprefix('historical_'))):
                raise AuditMismatch('fixture role mode differs from selected group')
            manifest_raw = read(group + '/capture/manifest.json')
            manifest = _parse_json(manifest_raw)
            if manifest.get('episode_id') != episode:
                raise AuditMismatch('capture manifest episode differs from RunSpec')
            prefix = 'roles/' + sha256(role['actor_id'].encode('utf-8')).hexdigest() + '/'
            partitions = {}
            for item in manifest.get('partitions', []):
                relative = item.get('relative_path')
                if not isinstance(relative, str) or relative in partitions:
                    raise AuditMismatch('duplicate or invalid capture partition')
                partitions[relative] = item
            def read_artifact(relative, expected_hash):
                if (not isinstance(relative, str) or not relative.startswith(prefix) or '\\' in relative
                        or any(part in ('', '.', '..') for part in relative.split('/'))):
                    raise AuditMismatch('evidence path is outside the role partition')
                entry = partitions.get(relative)
                if entry is None:
                    raise EvidenceGap('role artifact is missing from the capture manifest')
                if entry.get('permission') != 'role:' + role['actor_id'] or entry.get('sha256') != expected_hash:
                    raise AuditMismatch('role artifact manifest ownership or hash differs')
                data = read(group + '/capture/' + relative)
                if sha256(data).hexdigest() != expected_hash:
                    raise AuditMismatch('role artifact bytes differ from their recorded hash')
                if 'nbytes' in entry and entry['nbytes'] != len(data):
                    raise AuditMismatch('role artifact byte count differs from the manifest')
                return data
            def rows(name):
                relative = prefix + name
                entry = partitions.get(relative)
                if entry is None:
                    raise EvidenceGap('missing role partition: ' + name)
                values = _jsonl(read_artifact(relative, entry['sha256']))
                if entry.get('count') != len(values):
                    raise AuditMismatch('role partition row count differs: ' + name)
                return values
            before, after = rows('before.jsonl'), rows('after.jsonl')
            submissions, sensors = rows('scheduler_submissions.jsonl'), rows('sensors.jsonl')
            report = audit_streams(role, clock, episode, before, after, submissions, sensors, read_artifact)
            report.update(group=group, episode_id=episode, fixture_sha256=fixture_hash,
                          capture_manifest_sha256=sha256(manifest_raw).hexdigest(),
                          capture_manifest_status=manifest.get('status'))
            if return_trace:
                query_inputs = {}
                for row in after:
                    decision = row['decision']
                    if decision is None or decision['policy_evidence'].get('queried') is not True:
                        continue
                    frame = row['frame']
                    selected = select_images(sensors, actor_id=role['actor_id'], episode_id=episode,
                                             frame=frame, config=cfg, first_native=before[0]['native_frame'])
                    images = [{key: item[key] for key in ('capture_frame', 'native_frame', 'available_frame',
                                                          'content_sha256')} for item in selected]
                    tensor_sha = None
                    if row['model_query_status'] == 'queried':
                        ref = row['consumed_evidence_ref']
                        record = _parse_json(read_artifact(ref['relative_path'], ref['sha256']))
                        tensor_sha = record['image_tensor']['sha256']
                        for image, actual in zip(images, record['images']):
                            image.update(width=actual['width'], height=actual['height'])
                    else:
                        for image in images:
                            image.update(width=None, height=None)
                    query_inputs[frame] = {'model_query_status': row['model_query_status'],
                                           'images': images, 'tensor_sha256': tensor_sha}
                trace = {'spec': spec, 'actor_id': role['actor_id'], 'before': before, 'after': after,
                         'query_inputs': query_inputs}
                return report, trace
            return report


def _common_pair_spec(spec, actor_id):
    value = deepcopy(spec)
    if not isinstance(value.get('episodes'), list) or len(value['episodes']) != 1:
        raise AuditMismatch('pair RunSpec must contain one episode')
    value['episodes'][0]['episode_id'] = '<episode>'
    value.pop('source_manifest', None)
    value['resources'].pop('output', None)
    value['resources'].pop('_config_path', None)
    matches = [item for item in value['scene']['actors'] if item.get('actor_id') == actor_id]
    if len(matches) != 1:
        raise AuditMismatch('pair role is missing or duplicated')
    cfg = matches[0]['behavior']['pure_visual_model']
    cfg['memory_mode'] = '<registered_condition>'
    cfg.pop('m05_arm', None)
    return value


def compare_pair(left, right, *, pair_id):
    """Compare two already reconstructed synthetic role traces through divergence."""
    if not isinstance(pair_id, str) or not pair_id:
        raise AuditMismatch('pair identifier is required')
    l_report, l_trace = left
    r_report, r_trace = right
    if any(item.get('status') != 'diagnostic_reconstruction' or item.get('result') != 'passed'
           or item.get('formal_episode_complete') is not False for item in (l_report, r_report)):
        raise EvidenceGap('both role reconstructions must pass before pairing')
    actor = l_trace['actor_id']
    if actor != r_trace['actor_id']:
        raise AuditMismatch('paired role identities differ')
    if not _same(_common_pair_spec(l_trace['spec'], actor), _common_pair_spec(r_trace['spec'], actor)):
        raise AuditMismatch('paired frozen common conditions differ')
    l_before, r_before = l_trace['before'], r_trace['before']
    l_after, r_after = l_trace['after'], r_trace['after']
    count = min(len(l_before), len(r_before), len(l_after), len(r_after))
    proposal_divergence = physical_divergence = None
    for frame in range(count):
        la, ra = l_after[frame], r_after[frame]
        l_decision, r_decision = la['decision'], ra['decision']
        l_proposal = l_decision['proposed_intent'] if l_decision is not None else None
        r_proposal = r_decision['proposed_intent'] if r_decision is not None else None
        if proposal_divergence is None and (not _same(l_proposal, r_proposal)
                                             or not _same(la['scheduler_after']['pending_intents'],
                                                          ra['scheduler_after']['pending_intents'])):
            proposal_divergence = frame
        lb, rb = l_before[frame]['context'], r_before[frame]['context']
        physical_keys = ('active_intent', 'own_feedback', 'applied_intent_id')
        if physical_divergence is None and any(not _same(lb[key], rb[key]) for key in physical_keys):
            physical_divergence = frame
    proposal_limit = count if proposal_divergence is None else proposal_divergence + 1
    physical_limit = count if physical_divergence is None else physical_divergence
    prefix_count = min(count, proposal_limit, physical_limit)
    differences = []
    left_weight, right_weight = l_report.get('recorded_weight_sha256'), r_report.get('recorded_weight_sha256')
    weight_comparison = ('unknown' if left_weight is None or right_weight is None else
                         'matched' if left_weight == right_weight else 'different')
    if weight_comparison == 'different':
        differences.append({'frame': None, 'field': 'recorded_model_weight_sha256'})
    for frame in range(prefix_count):
        lc, rc = l_before[frame]['context'], r_before[frame]['context']
        for key in ('own_feedback', 'task', 'active_intent', 'active_plan', 'scheduler_snapshot', 'applied_intent_id'):
            if not _same(lc[key], rc[key]):
                differences.append({'frame': frame, 'field': key})
        def relative_query(trace):
            query = deepcopy(trace['query_inputs'].get(frame))
            if query is not None:
                for image in query['images']:
                    image.pop('native_frame', None)
            return query
        l_query, r_query = relative_query(l_trace), relative_query(r_trace)
        if not _same(l_query, r_query):
            differences.append({'frame': frame, 'field': 'query_images_or_tensor'})
    if physical_divergence == 0:
        differences.append({'frame': 0, 'field': 'initial_activation_or_role_feedback'})
    unequal_coverage = len(l_before) != len(r_before)
    no_boundary = proposal_divergence is None and physical_divergence is None
    resources_ready = all(report.get('image_dimensions_vs_config') == 'matched'
                          and report.get('model_identity_vs_config') == 'matched' for report in (l_report, r_report))
    result = 'different' if differences else 'unknown' if no_boundary or not resources_ready or weight_comparison == 'unknown' else 'passed'
    unknown = set(l_report.get('unknown', ())) | set(r_report.get('unknown', ())) | {
        'formal_pair_schedule_binding', 'other_participants_and_world_feedback',
        'independent_evaluation_and_resource_cleanup', 'terminal_coverage'}
    if any(image['width'] is None for trace in (l_trace, r_trace) for query in trace['query_inputs'].values()
           for image in query['images']):
        unknown.add('image_dimensions_without_model_consumption')
    if weight_comparison == 'unknown':
        unknown.add('between_run_recorded_weight_comparison')
    unknown = sorted(unknown)
    proposal_scope = ('not_observed' if proposal_divergence is None else
                      'outside_common_prefix' if physical_divergence is not None and physical_divergence <= proposal_divergence
                      else 'inside_prefix_with_different_inputs' if differences else
                      'inside_prefix_with_unverified_model_weight' if weight_comparison == 'unknown' else
                      'inside_observed_matched_prefix')
    return {'status': 'diagnostic_pair', 'result': result,
            'pair_id': pair_id, 'groups': [l_report['group'], r_report['group']],
            'common_conditions': 'different' if weight_comparison == 'different' else
                                 'unknown' if weight_comparison == 'unknown' else 'matched',
            'recorded_weight_sha256_comparison': weight_comparison,
            'weight_manifest_binding': 'unknown',
            'common_input_prefix': 'different' if differences else 'unknown' if weight_comparison == 'unknown' else 'matched',
            'common_input_differences': differences, 'compared_frames': prefix_count,
            'first_proposal_or_queue_divergence': proposal_divergence,
            'first_activation_or_role_feedback_divergence': physical_divergence,
            'proposal_frame_input_scope': proposal_scope,
            'recorded_frame_counts': [len(l_before), len(r_before)],
            'coverage': 'unequal_recorded_lengths' if unequal_coverage else 'equal_recorded_lengths',
            'terminal_coverage': 'unknown', 'unknown': unknown,
            'inputs': [{'group': report['group'], 'fixture_sha256': report['fixture_sha256'],
                        'capture_manifest_sha256': report['capture_manifest_sha256'],
                        'unknown': report['unknown'], 'consumption_gaps': report['consumption_gaps'],
                        'image_dimensions_vs_config': report['image_dimensions_vs_config'],
                        'model_identity_vs_config': report['model_identity_vs_config'],
                        'model_identity_config_scope': report['model_identity_config_scope'],
                        'recorded_weight_sha256': report['recorded_weight_sha256'],
                        'recorded_weight_consistency': report['recorded_weight_consistency'],
                        'weight_manifest_binding': report['weight_manifest_binding']}
                       for report in (l_report, r_report)],
            'formal_pair_complete': False}


def audit_pair_fixtures(left_path, left_group, right_path, right_group, *, pair_id):
    """Reconstruct both fixture groups before producing a role-level pair diagnosis."""
    left = audit_fixture(left_path, left_group, return_trace=True)
    right = audit_fixture(right_path, right_group, return_trace=True)
    return compare_pair(left, right, pair_id=pair_id)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Reconstruct M05 synthetic role input evidence.')
    groups = (*tuple('ABCDEF'), 'historical_none', 'historical_recent')
    parser.add_argument('--fixture', type=Path)
    parser.add_argument('--group', choices=groups)
    parser.add_argument('--left-fixture', type=Path)
    parser.add_argument('--left-group', choices=groups)
    parser.add_argument('--right-fixture', type=Path)
    parser.add_argument('--right-group', choices=groups)
    parser.add_argument('--pair-id')
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(argv)
    single = args.fixture is not None and args.group is not None
    pair = all(value is not None for value in (args.left_fixture, args.left_group,
                                               args.right_fixture, args.right_group, args.pair_id))
    if single == pair or (single and any(value is not None for value in
                                        (args.left_fixture, args.left_group, args.right_fixture, args.right_group, args.pair_id))) \
            or (pair and (args.fixture is not None or args.group is not None)):
        parser.error('provide either --fixture with --group, or both pair fixtures, groups and --pair-id')
    batch = BATCH.absolute()
    work = batch / 'work'
    if batch.resolve() != batch or work.resolve() != work or args.out.resolve().parent != work:
        raise ValueError('audit output must be a new direct child of the batch work directory')
    output = args.out.resolve()
    output.mkdir(parents=True, exist_ok=False)
    try:
        report = (audit_fixture(args.fixture, args.group) if single else
                  audit_pair_fixtures(args.left_fixture, args.left_group, args.right_fixture, args.right_group,
                                      pair_id=args.pair_id))
    except (AuditMismatch, EvidenceGap) as exc:
        report = {'status': 'diagnostic_reconstruction' if single else 'diagnostic_pair',
                  'result': 'unknown' if isinstance(exc, EvidenceGap) else 'failed',
                  'reason': str(exc), 'formal_episode_complete': False, 'formal_pair_complete': False}
        if getattr(exc, '__notes__', None):
            report['notes'] = list(exc.__notes__)
        if single:
            report['group'] = args.group
        else:
            report.update(pair_id=args.pair_id, groups=[args.left_group, args.right_group])
    with (output / 'audit.json').open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(report, stream, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False)
        stream.write('\n')
    print(json.dumps({'result': report['result'], 'group': args.group, 'pair_id': args.pair_id,
                      'out': str(output)}, ensure_ascii=False))
    return 0 if report['result'] == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
