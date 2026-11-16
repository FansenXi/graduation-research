"""Compare synthetic common-prefix projections without opening episode files."""
from copy import deepcopy
import math


MATCHING = {'position_m': 0.01, 'speed_mps': 0.01, 'heading_rad': 0.01, 'control': 1e-5}
_SCOPE = ('schema_version', 'plan_id', 'run_id', 'episode_id', 'episode_attempt_id', 'registry_sha256')
_STATE = ('actor_id', 'position_sl_m', 'velocity_sl_m', 'body_heading_rad', 'motion_heading_rad',
          'box_vertices_sl_m', 'availability')
_FEEDBACK = ('actor_id', 'frame', 'own_state', 'applied_command_id', 'control_readback', 'tracking_error')
_COMMAND = ('actor_id', 'command_id', 'plan_id', 'intent_id', 'issued_frame', 'apply_frame',
            'valid_through_frame', 'control_type', 'control_values', 'saturation')


def _fields(value, names, label):
    if type(value) is not dict or any(type(key) is not str for key in value) or set(value) != set(names):
        raise ValueError(label + ' fields invalid')


def _name(value, label):
    if type(value) is not str or not value or '\x00' in value:
        raise ValueError(label + ' invalid')
    return value


def _int(value, label, minimum=None):
    if type(value) is not int or (minimum is not None and value < minimum):
        raise ValueError(label + ' invalid')
    _number(value, label)
    return value


def _number(value, label):
    try:
        finite = type(value) in (int, float) and math.isfinite(value)
    except OverflowError:
        finite = False
    if not finite:
        raise ValueError(label + ' invalid')
    return value


def _scope(value):
    _fields(value, _SCOPE, 'scope')
    if type(value['schema_version']) is not str or value['schema_version'] != 'replay_run_scope.v1':
        raise ValueError('scope schema invalid')
    for key in ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id'):
        _name(value[key], 'scope ' + key)
    digest = value['registry_sha256']
    if type(digest) is not str or len(digest) != 64 or any(c not in '0123456789abcdef' for c in digest):
        raise ValueError('scope registry digest invalid')


def _vector(value, label):
    if type(value) not in (tuple, list) or len(value) != 2:
        raise ValueError(label + ' invalid')
    return tuple(_number(item, label) for item in value)


def _state(value, actor):
    _fields(value, _STATE, 'actor state')
    if type(value['actor_id']) is not str or value['actor_id'] != actor:
        raise ValueError('actor state identity invalid')
    _vector(value['position_sl_m'], 'position')
    _vector(value['velocity_sl_m'], 'velocity')
    _number(value['body_heading_rad'], 'body heading')
    if value['motion_heading_rad'] is not None:
        _number(value['motion_heading_rad'], 'motion heading')
    vertices = value['box_vertices_sl_m']
    if type(vertices) not in (tuple, list) or len(vertices) < 3:
        raise ValueError('actor polygon invalid')
    for vertex in vertices:
        _vector(vertex, 'actor polygon vertex')
    if type(value['availability']) is not str:
        raise ValueError('actor availability invalid')
    return value['availability'] == 'live'


def _control_value(value):
    if type(value) is bool:
        return
    if type(value) in (int, float):
        _number(value, 'control value')
        return
    if type(value) in (tuple, list):
        for item in value:
            _control_value(item)
        return
    raise ValueError('control value invalid')


def _control_map(value):
    if type(value) is not dict:
        raise ValueError('control mapping invalid')
    for key, item in value.items():
        _name(key, 'control field')
        _control_value(item)


def _feedback(value, actor, frame, state):
    _fields(value, _FEEDBACK, 'feedback')
    if (type(value['actor_id']) is not str or value['actor_id'] != actor
            or type(value['frame']) is not int or value['frame'] != frame):
        raise ValueError('feedback identity or frame invalid')
    command = value['applied_command_id']
    if command is not None:
        _name(command, 'applied command id')
    _control_map(value['control_readback'])
    errors = value['tracking_error']
    if type(errors) is not dict:
        raise ValueError('tracking error mapping invalid')
    for key, item in errors.items():
        _name(key, 'tracking error field')
        _number(item, 'tracking error')
    if value['own_state'] is None:
        return False
    live = _state(value['own_state'], actor)
    return live and value['own_state'] == state


def _command(value, actor, frame):
    _fields(value, _COMMAND, 'command')
    if type(value['actor_id']) is not str or value['actor_id'] != actor:
        raise ValueError('command actor invalid')
    _name(value['command_id'], 'command id')
    for key in ('plan_id', 'intent_id'):
        if value[key] is not None:
            _name(value[key], key)
    if (type(value['issued_frame']) is not int or value['issued_frame'] != frame
            or type(value['apply_frame']) is not int or value['apply_frame'] != frame + 1
            or type(value['valid_through_frame']) is not int or value['valid_through_frame'] != frame + 1):
        raise ValueError('command timing invalid')
    if (type(value['control_type']) is not str or value['control_type'] not in ('vehicle', 'walker')
            or type(value['saturation']) is not dict):
        raise ValueError('command type invalid')
    _control_map(value['control_values'])
    if not value['control_values']:
        raise ValueError('command control fields empty')


def _plan(plan):
    _fields(plan, ('schema_version', 'pair_id', 'left_scope', 'right_scope', 'actor_ids', 'warmup_frames',
                   'boundary_frame', 'last_frame', 'physics_step_ns', 'matching'), 'synthetic plan')
    if type(plan['schema_version']) is not str or plan['schema_version'] != 'synthetic_prefix_plan.v1':
        raise ValueError('synthetic plan schema invalid')
    _name(plan['pair_id'], 'pair id')
    _scope(plan['left_scope']); _scope(plan['right_scope'])
    left, right = plan['left_scope'], plan['right_scope']
    if (left['plan_id'] != right['plan_id']
            or (left['run_id'], left['episode_attempt_id']) == (right['run_id'], right['episode_attempt_id'])):
        raise ValueError('paired scopes invalid')
    actors = plan['actor_ids']
    if (type(actors) is not list or not actors or any(type(actor) is not str or not actor or '\x00' in actor for actor in actors)
            or actors != sorted(set(actors))):
        raise ValueError('plan actor ids invalid')
    _int(plan['warmup_frames'], 'warmup frames', 0)
    boundary = _int(plan['boundary_frame'], 'boundary frame', 0)
    if _int(plan['last_frame'], 'last frame', 0) < boundary:
        raise ValueError('last frame precedes boundary')
    _int(plan['physics_step_ns'], 'physics step', 1)
    matching = plan['matching']
    if (type(matching) is not dict or any(type(key) is not str for key in matching)
            or set(matching) != set(MATCHING)
            or any(type(matching[key]) not in (int, float) or matching[key] != value
                   for key, value in MATCHING.items())):
        raise ValueError('matching limits differ from frozen protocol')


def _side(side, expected_scope, plan, side_name):
    _fields(side, ('scope', 'frames'), side_name)
    _scope(side['scope'])
    if side['scope'] != expected_scope or type(side['frames']) is not list:
        raise ValueError(side_name + ' scope or frames invalid')
    result = {}; gaps = []; previous_frame = previous_native = None; command_ids = set()
    allowed = set(plan['actor_ids'])
    for row in side['frames']:
        _fields(row, ('frame', 'native_frame', 'time_ns', 'actors', 'feedback', 'commands'), 'frame')
        frame = _int(row['frame'], 'frame')
        native = _int(row['native_frame'], 'native frame', 0)
        if (frame < -plan['warmup_frames'] or frame > plan['last_frame']
                or (previous_frame is not None and frame <= previous_frame)
                or type(row['time_ns']) is not int or row['time_ns'] != frame * plan['physics_step_ns']):
            raise ValueError(side_name + ' frame order or clock invalid')
        if previous_frame is not None:
            frame_step = frame - previous_frame; native_step = native - previous_native
            if frame_step != 1:
                gaps.append({'side':side_name,'frame':frame,'field':'episode_frame_gap',
                             'previous_frame':previous_frame,'frame_step':frame_step})
            if native_step != frame_step:
                gaps.append({'side':side_name,'frame':frame,'field':'native_frame_step_mismatch',
                             'previous_frame':previous_frame,'frame_step':frame_step,'native_step':native_step})
        previous_frame, previous_native = frame, native
        for key in ('actors', 'feedback', 'commands'):
            if (type(row[key]) is not dict or any(type(actor) is not str for actor in row[key])
                    or not set(row[key]).issubset(allowed)):
                raise ValueError(side_name + ' ' + key + ' invalid')
        if frame < 0 and row['commands']:
            raise ValueError('warmup commands invalid')
        for actor in plan['actor_ids']:
            state = row['actors'].get(actor); feedback = row['feedback'].get(actor)
            if state is None:
                gaps.append({'side': side_name, 'frame': frame, 'actor_id': actor, 'field': 'state'})
            elif not _state(state, actor):
                gaps.append({'side': side_name, 'frame': frame, 'actor_id': actor, 'field': 'availability'})
            if feedback is None or state is None:
                if feedback is not None and not (type(feedback) is dict and not feedback):
                    _feedback(feedback, actor, frame, state)
                gaps.append({'side': side_name, 'frame': frame, 'actor_id': actor, 'field': 'feedback'})
            elif not _feedback(feedback, actor, frame, state):
                gaps.append({'side': side_name, 'frame': frame, 'actor_id': actor, 'field': 'feedback_state'})
            elif frame <= 0 and feedback['applied_command_id'] is not None:
                gaps.append({'side': side_name, 'frame': frame, 'actor_id': actor, 'field': 'unbound_initial_command_id'})
            if actor in row['commands']:
                command = row['commands'][actor]
                _command(command, actor, frame)
                command_key = (actor, command['command_id'])
                if command_key in command_ids:
                    raise ValueError(side_name + ' command id reused')
                command_ids.add(command_key)
        result[frame] = row
    return result, gaps


def _distance(first, second):
    return math.hypot(first[0] - second[0], first[1] - second[1])


def _polygon_matches(first, second, limit):
    if len(first) != len(second):
        return False
    count = len(first)
    return any(all(_distance(first[index], second[(start + direction * index) % count]) <= limit
                   for index in range(count)) for start in range(count) for direction in (1, -1))


def _control_difference(left, right, limit, path=''):
    if type(left) is dict and type(right) is dict:
        if set(left) != set(right):
            return path or 'fields'
        for key in sorted(left):
            difference = _control_difference(left[key], right[key], limit, path + '.' + key if path else key)
            if difference is not None:
                return difference
        return None
    if type(left) in (tuple, list) and type(right) in (tuple, list):
        if len(left) != len(right):
            return path + '.length'
        for index, (first, second) in enumerate(zip(left, right)):
            difference = _control_difference(first, second, limit, path + '[' + str(index) + ']')
            if difference is not None:
                return difference
        return None
    if type(left) is not type(right):
        return path
    if type(left) is float:
        return None if abs(left - right) <= limit else path
    return None if left == right else path


def _state_difference(left, right):
    for key, limit in (('position_sl_m', MATCHING['position_m']), ('velocity_sl_m', MATCHING['speed_mps'])):
        if _distance(left[key], right[key]) > limit:
            return key
    for key in ('body_heading_rad', 'motion_heading_rad'):
        first, second = left[key], right[key]
        if (first is None) != (second is None):
            return key
        if first is not None:
            first = math.remainder(first, 2 * math.pi); second = math.remainder(second, 2 * math.pi)
            if abs(math.remainder(first - second, 2 * math.pi)) > MATCHING['heading_rad']:
                return key
    if not _polygon_matches(left['box_vertices_sl_m'], right['box_vertices_sl_m'], MATCHING['position_m']):
        return 'box_vertices_sl_m'
    return None


def _association_details(rows, frame, actor):
    current, following = rows.get(frame), rows.get(frame + 1)
    command = None if current is None else current['commands'].get(actor)
    feedback = None if following is None else following['feedback'].get(actor)
    state = None if following is None else following['actors'].get(actor)
    if (feedback is not None and (type(feedback) is not dict or set(feedback) != set(_FEEDBACK)
            or feedback.get('actor_id') != actor or type(feedback.get('frame')) is not int
            or feedback['frame'] != frame + 1 or type(feedback.get('control_readback')) is not dict
            or (feedback.get('applied_command_id') is not None
                and (type(feedback['applied_command_id']) is not str or not feedback['applied_command_id']
                     or '\x00' in feedback['applied_command_id'])))):
        feedback = None
    status = 'unknown'
    if (command is not None and feedback is not None and state is not None and state['availability'] == 'live'
            and following['native_frame'] - current['native_frame'] == 1
            and feedback.get('own_state') == state and feedback['applied_command_id'] is not None
            and set(feedback['control_readback']) == set(command['control_values'])):
        matched = (feedback['applied_command_id'] == command['command_id']
                   and _control_difference(command['control_values'], feedback['control_readback'], MATCHING['control']) is None)
        status = 'matched' if matched else 'different'
    return {'command_id':None if command is None else command['command_id'],
            'issued_frame':None if command is None else command['issued_frame'],
            'apply_frame':None if command is None else command['apply_frame'],
            'readback_frame':None if feedback is None else feedback['frame'],
            'attributed_command_id':None if feedback is None else feedback['applied_command_id'],
            'synthetic_association':status,'command_id_origin':'unknown','verified_association':'unknown'}


def _association(rows, frame, actor):
    return _association_details(rows, frame, actor)['synthetic_association'] == 'matched'


def _difference(frame, actor, field, left, right):
    return {'frame': frame, 'actor_id': actor, 'field': field, 'left': deepcopy(left), 'right': deepcopy(right)}


def _branch_result(status, frame=None, actor=None, covered=None, field=None, left=None, right=None,
                   left_association=None, right_association=None):
    return {'status': status, 'frame': frame, 'actor_id': actor, 'covered_through': covered,
            'field': field, 'left': deepcopy(left), 'right': deepcopy(right),
            'left_association':left_association,'right_association':right_association}


def _branch_difference(left, right, actors, first, last, kind):
    if first > last:
        return _branch_result('unknown')
    common = sorted(frame for frame in set(left) & set(right) if first <= frame <= last)
    expected = first; covered = None
    for frame in common:
        if frame != expected:
            break
        if kind == 'command' and frame > first:
            if (left[frame]['native_frame'] - left[frame - 1]['native_frame'] != 1
                    or right[frame]['native_frame'] - right[frame - 1]['native_frame'] != 1):
                return _branch_result('unknown', covered=covered)
        difference = None
        for actor in actors:
            if kind == 'command':
                lvalue = left[frame]['commands'].get(actor); rvalue = right[frame]['commands'].get(actor)
                if lvalue is None or rvalue is None:
                    return _branch_result('unknown', covered=covered)
                if set(lvalue['control_values']) != set(rvalue['control_values']):
                    return _branch_result('unknown', covered=covered)
                field = ('control_type' if lvalue['control_type'] != rvalue['control_type'] else
                         _control_difference(lvalue['control_values'], rvalue['control_values'], MATCHING['control']))
                if field == 'control_type':
                    lvalue, rvalue = lvalue['control_type'], rvalue['control_type']
                else:
                    lvalue, rvalue = lvalue['control_values'], rvalue['control_values']
            else:
                if not _association(left, frame - 1, actor) or not _association(right, frame - 1, actor):
                    return _branch_result('unknown', covered=covered)
                lvalue = left[frame]['feedback'][actor]['control_readback']
                rvalue = right[frame]['feedback'][actor]['control_readback']
                field = _control_difference(lvalue, rvalue, MATCHING['control'])
            if field is not None and difference is None:
                difference = (actor, field, lvalue, rvalue)
        if difference is not None:
            actor, field, first_value, second_value = difference
            command_frame = frame if kind == 'command' else frame - 1
            return _branch_result('observed', frame, actor, frame, field, first_value, second_value,
                                  _association_details(left, command_frame, actor),
                                  _association_details(right, command_frame, actor))
        covered = frame; expected += 1
    status = 'not_observed' if expected > last else 'unknown'
    return _branch_result(status, covered=covered)


def compare_synthetic_prefix(plan, left, right):
    """Diagnose synthetic states and controls; overall pairing is always unknown."""
    _plan(plan)
    lrows, lgaps = _side(left, plan['left_scope'], plan, 'left')
    rrows, rgaps = _side(right, plan['right_scope'], plan, 'right')
    actors = plan['actor_ids']; boundary = plan['boundary_frame']; start = -plan['warmup_frames']
    gaps = [gap for gap in lgaps + rgaps if gap['frame'] <= boundary]; differences = []
    common = sorted(frame for frame in set(lrows) & set(rrows) if start <= frame <= boundary)
    if len(common) != boundary - start + 1:
        gaps.append({'field': 'prefix_frame_coverage', 'expected': boundary - start + 1, 'actual': len(common)})
    for frame in common:
        for actor in actors:
            ls = lrows[frame]['actors'].get(actor); rs = rrows[frame]['actors'].get(actor)
            lf = lrows[frame]['feedback'].get(actor); rf = rrows[frame]['feedback'].get(actor)
            if ls is None or rs is None or lf is None or rf is None or lf.get('own_state') is None or rf.get('own_state') is None:
                continue
            field = _state_difference(ls, rs)
            if field is not None:
                differences.append(_difference(frame, actor, 'state.' + field, ls[field], rs[field]))
            if frame <= 0 and (not lf['control_readback'] or not rf['control_readback']):
                gaps.append({'frame': frame, 'actor_id': actor, 'field': 'initial_readback_status_unknown'})
            elif set(lf['control_readback']) != set(rf['control_readback']):
                gaps.append({'frame': frame, 'actor_id': actor, 'field': 'readback_fields_incomplete'})
            else:
                field = _control_difference(lf['control_readback'], rf['control_readback'], MATCHING['control'])
                if field is not None:
                    differences.append(_difference(frame, actor, 'readback.' + field,
                                                   lf['control_readback'], rf['control_readback']))
            if (set(lf['tracking_error']) | set(rf['tracking_error'])) - {'speed_mps'}:
                gaps.append({'frame': frame, 'actor_id': actor, 'field': 'tracking_error_units_unregistered'})
            else:
                first, second = lf['tracking_error'], rf['tracking_error']
                if set(first) != set(second):
                    gaps.append({'frame': frame, 'actor_id': actor, 'field': 'tracking_error_fields_incomplete'})
                elif 'speed_mps' in first and abs(first['speed_mps'] - second['speed_mps']) > MATCHING['speed_mps']:
                    differences.append(_difference(frame, actor, 'tracking_error.speed_mps',
                                                   lf['tracking_error'], rf['tracking_error']))
    for frame in common:
        if frame < 0 or frame >= boundary:
            continue
        for actor in actors:
            lc = lrows[frame]['commands'].get(actor); rc = rrows[frame]['commands'].get(actor)
            if lc is None or rc is None or not _association(lrows, frame, actor) or not _association(rrows, frame, actor):
                gaps.append({'frame': frame, 'actor_id': actor, 'field': 'command_readback_association'})
                continue
            if set(lc['control_values']) != set(rc['control_values']):
                gaps.append({'frame': frame, 'actor_id': actor, 'field': 'command_fields_incomplete'})
                continue
            field = ('control_type' if lc['control_type'] != rc['control_type'] else
                     _control_difference(lc['control_values'], rc['control_values'], MATCHING['control']))
            if field is not None:
                first = lc['control_type'] if field == 'control_type' else lc['control_values']
                second = rc['control_type'] if field == 'control_type' else rc['control_values']
                differences.append(_difference(frame, actor, 'command.' + field, first, second))
    differences.sort(key=lambda item: (item['frame'], item['field'].startswith('command.'), item['actor_id'], item['field']))
    status = 'unknown' if gaps else 'different' if differences else 'matched'
    difference_scope = ('first_observed' if gaps else 'first_in_complete_prefix') if differences else (
        'unknown' if gaps else 'not_observed')
    observed_command_frames=sorted(frame for frame in set(lrows) | set(rrows) if 0<=frame<boundary)
    links=[{'command_frame':frame,'actor_id':actor,'left':_association_details(lrows,frame,actor),
            'right':_association_details(rrows,frame,actor)} for frame in observed_command_frames for actor in actors]
    before = {}
    for name, rows in (('left', lrows), ('right', rrows)):
        row = rows.get(boundary)
        before[name] = None if row is None else {'actors': deepcopy(row['actors']), 'feedback': deepcopy(row['feedback'])}
    return {'schema_version': 'synthetic_prefix_comparison.v1', 'diagnostic_only': True, 'pair_id': plan['pair_id'],
            'left_scope': deepcopy(plan['left_scope']), 'right_scope': deepcopy(plan['right_scope']),
            'pair_status': 'unknown', 'physical_control': {'status': status, 'first_frame': start,
                'last_frame': boundary, 'frames_compared': len(common), 'first_difference': differences[0] if differences else None,
                'first_difference_scope':difference_scope,'command_readbacks':links,'gaps': gaps},
            'branch': {'boundary_frame': boundary, 'state_before': before,
                'first_command_difference': _branch_difference(lrows, rrows, actors, boundary, plan['last_frame'] - 1, 'command'),
                'first_readback_difference': _branch_difference(lrows, rrows, actors, boundary + 1, plan['last_frame'], 'readback'),
                'input_until_readback': 'unknown'},
            'missing': ['role_inputs', 'model_inputs', 'source_provenance', 'restricted_file_readers',
                        'coordinate_origin', 'physical_contact_events', 'control_id_origin']}
