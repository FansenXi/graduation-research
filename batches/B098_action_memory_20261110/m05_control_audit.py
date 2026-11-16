"""Independently compare synthetic role commands, readbacks and own feedback."""
from contextlib import contextmanager
from hashlib import sha256
from io import BytesIO
import json
import math
from pathlib import Path, PurePosixPath
import re
import stat
import zipfile


class _ControlEvidenceError(ValueError):
    def __init__(self, message, *, issues=None):
        super().__init__(message)
        self.issues = list(issues or [])


class ControlMismatch(_ControlEvidenceError):
    """Available control evidence contradicts another supplied record."""


class ControlGap(_ControlEvidenceError):
    """The supplied control evidence is insufficient to decide."""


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
        gap = ControlGap('control fixture archive cannot be entered')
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
            raise ControlGap('control fixture archive cannot be closed') from exc


def _typed(value):
    if not isinstance(value, dict):
        raise ControlGap('typed control value is unavailable')
    kind = value.get('type')
    if kind is None:
        raise ControlGap('typed control type is unavailable')
    if kind == 'vector':
        if 'length' not in value or 'items' not in value:
            raise ControlGap('typed control vector is incomplete')
        if (set(value) != {'type', 'length', 'items'} or type(value['length']) is not int
                or not isinstance(value['items'], list) or value['length'] != len(value['items'])):
            raise ControlMismatch('typed control vector is malformed')
        return [_typed(item) for item in value['items']]
    if 'value' not in value:
        raise ControlGap('typed control value is unavailable')
    if set(value) != {'type', 'value'}:
        raise ControlMismatch('typed control scalar is malformed')
    result = value['value']
    if kind == 'bool' and type(result) is bool:
        return result
    if kind == 'int' and type(result) is int:
        return result
    if kind == 'float' and type(result) is float and math.isfinite(result):
        return result
    raise ControlMismatch('typed control scalar has an invalid type or value')


def _fields(value):
    if not isinstance(value, dict) or any(not isinstance(key, str) or not key for key in value):
        raise ControlGap('typed control fields are unavailable')
    return {key: _typed(item) for key, item in value.items()}


def _same_control(left, right, *, tolerance=1e-5):
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(_same_control(a, b, tolerance=tolerance) for a, b in zip(left, right))
    if type(left) is not type(right):
        return False
    if type(left) is float:
        return math.isfinite(left) and math.isfinite(right) and abs(left - right) <= tolerance
    return type(left) in (bool, int) and left == right


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _vector(value, length):
    return isinstance(value, list) and len(value) == length and all(_number(item) for item in value)


def _walker_projection(capture, actual):
    conversion = capture.get('conversion')
    if not isinstance(conversion, dict) or set(conversion) != {'frame_id', 'axis_s_world_xy', 'axis_l_world_xy'}:
        raise ControlGap('walker direction conversion is unavailable')
    s, lateral = conversion['axis_s_world_xy'], conversion['axis_l_world_xy']
    world, road = actual.get('direction_world_xyz'), actual.get('direction_sl')
    if (conversion['frame_id'] != 'road_s_l_right_v1' or not _vector(s, 2) or not _vector(lateral, 2)
            or not _vector(world, 3) or not _vector(road, 2)):
        raise ControlGap('walker direction or road axes are unavailable')
    if (abs(math.hypot(*s) - 1) > 1e-6 or abs(math.hypot(*lateral) - 1) > 1e-6
            or abs(s[0] * lateral[0] + s[1] * lateral[1]) > 1e-6
            or abs(s[0] * lateral[1] - s[1] * lateral[0] - 1) > 1e-6):
        raise ControlMismatch('walker road axes are inconsistent')
    projected = [world[0] * s[0] + world[1] * s[1], world[0] * lateral[0] + world[1] * lateral[1]]
    if math.dist(projected, road) > 1e-5:
        raise ControlMismatch('walker world and road directions disagree')
    return road


def _periodic_heading(value, road):
    if not _number(value) or math.hypot(*road) < 1e-9:
        raise ControlGap('walker direction cannot establish a heading')
    return abs(math.remainder(value - math.atan2(road[1], road[0]), 2 * math.pi)) <= 1e-5


def _walker_values(values, names, label):
    for name in names:
        if name not in values:
            raise ControlGap('walker ' + label + ' field is unavailable: ' + name)
        value = values[name]
        if name == 'jump':
            valid = type(value) is bool
        elif name == 'speed_mps':
            valid = _number(value) and value >= 0
        elif name == 'direction_sl':
            valid = _vector(value, 2)
        elif name == 'heading_rad':
            valid = _number(value)
        else:
            valid = False
        if not valid:
            raise ControlMismatch('walker ' + label + ' field has invalid semantics: ' + name)


def _issued_command(command, actor_id, issued_frame):
    required = {'actor_id', 'command_id', 'intent_id', 'issued_frame', 'apply_frame',
                'valid_through_frame', 'control_type', 'control_values'}
    if not isinstance(command, dict) or not required <= set(command):
        raise ControlGap('control command fields are unavailable')
    if (command['actor_id'] != actor_id
            or any(type(command[key]) is not int for key in ('issued_frame', 'apply_frame', 'valid_through_frame'))
            or command['issued_frame'] != issued_frame or command['apply_frame'] != issued_frame + 1
            or command['valid_through_frame'] != issued_frame + 1 or command['control_type'] != 'walker'):
        raise ControlMismatch('control command identity, timing or type differs')
    command_id, intent_id = command['command_id'], command['intent_id']
    if not isinstance(command_id, str) or not command_id or not isinstance(intent_id, str) or not intent_id:
        raise ControlGap('control command or intent identity is unavailable')
    expected = _fields(command['control_values'])
    if not {'speed_mps', 'direction_sl', 'jump'} <= set(expected) or set(expected) - {
            'speed_mps', 'direction_sl', 'jump', 'heading_rad'}:
        raise ControlGap('walker command control fields are unavailable')
    _walker_values(expected, expected, 'command')
    if 'heading_rad' in expected and not _periodic_heading(expected['heading_rad'], expected['direction_sl']):
        raise ControlMismatch('walker command heading differs from its direction')
    return command_id, intent_id, expected


def _command_and_capture(previous, capture, actor_id, episode_id, frame, first_native):
    if not isinstance(previous, dict) or not isinstance(capture, dict):
        raise ControlGap('control command or readback is unavailable')
    for item, expected_frame, schema in ((previous, frame - 1, 'after_decision_capture.v1'),
                                         (capture, frame, 'control_readback_capture.v1')):
        _frame_identity(item, schema, actor_id, episode_id, expected_frame, first_native)
    if previous.get('submission_status') != 'accepted':
        raise ControlGap('previous control command was not confirmed')
    command_id, intent_id, expected = _issued_command(previous.get('issued_command'), actor_id, frame - 1)
    capture_fields = {'status', 'reason', 'command_id_origin', 'control_type', 'attributed_command_id',
                      'control_values', 'conversion'}
    if not capture_fields <= set(capture):
        raise ControlGap('control readback fields are unavailable')
    if capture['status'] in (None, 'unavailable'):
        raise ControlGap('control readback is unavailable')
    if capture.get('status') != 'available' or capture.get('reason') is not None:
        raise ControlMismatch('control readback status is inconsistent')
    origin = capture.get('command_id_origin')
    if origin in (None, 'unknown'):
        raise ControlGap('control command attribution is unavailable')
    if origin not in ('adapter_pending_attribution', 'backend_independent_id'):
        raise ControlMismatch('control command attribution is invalid')
    if capture.get('control_type') != 'walker' or capture.get('attributed_command_id') != command_id:
        raise ControlMismatch('control command attribution differs')
    actual = _fields(capture.get('control_values'))
    _walker_values(actual, ('speed_mps', 'direction_sl', 'jump'), 'readback')
    road = _walker_projection(capture, actual)
    compared = {}
    for name, value in expected.items():
        if name == 'heading_rad':
            if not _periodic_heading(value, road):
                raise ControlMismatch('walker heading differs from the recorded direction')
            compared[name] = 'matched_periodic_derived'
        else:
            if name not in actual:
                raise ControlGap('walker control readback field is unavailable: ' + name)
            if not _same_control(value, actual[name]):
                raise ControlMismatch('walker command and control readback differ: ' + name)
            compared[name] = 'matched'
    return command_id, intent_id, origin, expected, actual, road, compared


def _reported_comparison(comparison, compared):
    if not isinstance(comparison, dict) or 'status' not in comparison or 'fields' not in comparison:
        raise ControlGap('control comparison is unavailable')
    if comparison.get('status') != 'matched' or comparison.get('fields') != compared:
        raise ControlMismatch('reported control comparison differs from independent comparison')


def _frame_identity(item, schema, actor_id, episode_id, frame, first_native):
    if not isinstance(item, dict):
        raise ControlGap('role control row is unavailable')
    if any(key not in item or item[key] is None for key in
           ('frame', 'actor_id', 'episode_id', 'native_frame', 'schema_version')):
        raise ControlGap('control frame identity is unavailable')
    recorded = item.get('frame')
    if type(recorded) is not int:
        raise ControlMismatch('control frame is invalid')
    if recorded > frame:
        raise ControlGap('control frame is missing')
    if recorded < frame:
        raise ControlMismatch('control frame is duplicated or out of order')
    if (item.get('actor_id') != actor_id or item.get('episode_id') != episode_id
            or type(item.get('native_frame')) is not int or item['native_frame'] != first_native + frame
            or item.get('schema_version') != schema):
        raise ControlMismatch('control actor, episode, schema or native frame differs')


def _own_feedback(prior, actor_id, frame):
    context = prior.get('context')
    if not isinstance(context, dict):
        raise ControlGap('own context is unavailable')
    feedback = context.get('own_feedback')
    if not isinstance(feedback, dict):
        raise ControlGap('own feedback is unavailable')
    if feedback.get('actor_id') is None or feedback.get('frame') is None:
        raise ControlGap('own feedback identity is unavailable')
    if feedback.get('actor_id') != actor_id or type(feedback.get('frame')) is not int or feedback['frame'] != frame:
        raise ControlMismatch('own feedback actor or frame differs')
    return context, feedback


def _linked_readback_issues(capture, feedback, actor_id, episode_id, frame, first_native):
    """Compare two linked readbacks without assuming an original command exists."""
    if feedback is None:
        return []
    try:
        _frame_identity(capture, 'control_readback_capture.v1', actor_id, episode_id, frame, first_native)
    except (ControlMismatch, ControlGap):
        return []
    findings = []
    def add(kind, field, reason):
        findings.append({'kind': kind, 'field': field, 'reason': reason})
    if capture.get('status') in (None, 'unavailable'):
        add('gap', None, 'control readback is unavailable')
        return findings
    if capture.get('status') != 'available':
        add('mismatch', None, 'control readback status is inconsistent')
        return findings
    if 'reason' not in capture:
        add('gap', 'reason', 'control readback reason is unavailable')
    elif capture['reason'] is not None:
        add('mismatch', 'reason', 'control readback status is inconsistent')
    origin = capture.get('command_id_origin')
    if origin in (None, 'unknown'):
        add('gap', 'command_id_origin', 'control readback attribution source is unavailable')
        return findings
    if origin not in ('adapter_pending_attribution', 'backend_independent_id'):
        add('mismatch', 'command_id_origin', 'control readback attribution source is invalid')
        return findings
    if capture.get('control_type') is None:
        add('gap', 'control_type', 'control readback type is unavailable')
        return findings
    if capture['control_type'] != 'walker':
        add('mismatch', 'control_type', 'control readback type differs')
        return findings
    captured_id, feedback_id = capture.get('attributed_command_id'), feedback.get('applied_command_id')
    if not isinstance(captured_id, str) or not captured_id or not isinstance(feedback_id, str) or not feedback_id:
        add('gap', 'applied_command_id', 'readback command identity is unavailable')
        return findings
    if captured_id != feedback_id:
        add('mismatch', 'applied_command_id', 'readback command identities differ')
        return findings
    sources = {'readback': capture.get('control_values'), 'feedback': feedback.get('control_readback')}
    decoded = {}
    for label, raw in sources.items():
        decoded[label] = {}
        if not isinstance(raw, dict):
            add('gap', None, 'walker ' + label + ' fields are unavailable')
            continue
        names = ['speed_mps', 'direction_sl', 'jump']
        if label == 'readback':
            names.append('direction_world_xyz')
        elif 'heading_rad' in raw:
            names.append('heading_rad')
        for name in names:
            if name not in raw:
                add('gap', name, 'walker ' + label + ' field is unavailable: ' + name)
                continue
            try:
                value = _typed(raw[name])
                if name == 'direction_world_xyz':
                    if not _vector(value, 3):
                        raise ControlMismatch('walker readback world direction has invalid semantics')
                else:
                    _walker_values({name: value}, (name,), label)
                decoded[label][name] = value
            except (ControlMismatch, ControlGap) as exc:
                add('mismatch' if isinstance(exc, ControlMismatch) else 'gap', name, str(exc))
            except (TypeError, AttributeError, OverflowError):
                add('gap', name, 'walker ' + label + ' field is unavailable: ' + name)
    for name in ('speed_mps', 'direction_sl', 'jump'):
        if name in decoded['readback'] and name in decoded['feedback']:
            if not _same_control(decoded['readback'][name], decoded['feedback'][name]):
                add('mismatch', name, 'recorded control readback and own feedback differ: ' + name)
    if {'direction_sl', 'direction_world_xyz'} <= set(decoded['readback']):
        try:
            road = _walker_projection(capture, decoded['readback'])
            if 'heading_rad' in decoded['feedback'] and not _periodic_heading(decoded['feedback']['heading_rad'], road):
                add('mismatch', 'heading_rad', 'own feedback heading differs from the recorded direction')
        except (ControlMismatch, ControlGap) as exc:
            add('mismatch' if isinstance(exc, ControlMismatch) else 'gap', 'direction_sl', str(exc))
    for item in findings:
        item['command_id_origin'] = origin
    return findings


def _independent_field_issues(previous, capture, context, feedback, actor_id, episode_id, frame, first_native):
    """Compare each available field even if another field is missing."""
    try:
        _frame_identity(previous, 'after_decision_capture.v1', actor_id, episode_id, frame - 1, first_native)
        command = previous.get('issued_command')
        if not isinstance(command, dict) or previous.get('submission_status') != 'accepted':
            return []
        if (command.get('actor_id') != actor_id or command.get('control_type') != 'walker'
                or any(type(command.get(key)) is not int for key in ('issued_frame', 'apply_frame', 'valid_through_frame'))
                or command['issued_frame'] != frame - 1 or command['apply_frame'] != frame
                or command['valid_through_frame'] != frame):
            return []
        command_id, intent_id = command.get('command_id'), command.get('intent_id')
        if not isinstance(command_id, str) or not command_id:
            return []
    except (ControlMismatch, ControlGap, KeyError, TypeError, AttributeError, IndexError, OverflowError):
        return []
    capture_linked = False
    try:
        _frame_identity(capture, 'control_readback_capture.v1', actor_id, episode_id, frame, first_native)
        capture_linked = (capture.get('status') == 'available' and capture.get('reason') is None
                          and capture.get('control_type') == 'walker' and capture.get('attributed_command_id') == command_id
                          and capture.get('command_id_origin') in ('adapter_pending_attribution', 'backend_independent_id'))
    except (ControlMismatch, ControlGap, KeyError, TypeError, AttributeError, IndexError, OverflowError):
        pass
    findings = []
    if not isinstance(intent_id, str) or not intent_id:
        findings.append({'kind': 'gap', 'field': 'intent_id', 'reason': 'control command intent identity is unavailable'})
    if feedback is not None:
        if feedback.get('applied_command_id') is None:
            findings.append({'kind': 'gap', 'field': 'applied_command_id',
                             'reason': 'own feedback command attribution is unavailable'})
            feedback = None
        elif feedback.get('applied_command_id') != command_id:
            findings.append({'kind': 'mismatch', 'field': 'applied_command_id',
                             'reason': 'own feedback command attribution differs'})
            feedback = None
        elif 'applied_intent_id' not in context:
            findings.append({'kind': 'gap', 'field': 'applied_intent_id',
                             'reason': 'own feedback intent attribution is unavailable'})
        elif isinstance(intent_id, str) and intent_id and context['applied_intent_id'] != intent_id:
            findings.append({'kind': 'mismatch', 'field': 'applied_intent_id',
                             'reason': 'own feedback intent attribution differs'})
    sources = {'command': command.get('control_values')}
    if capture_linked:
        sources['readback'] = capture.get('control_values')
    if feedback is not None:
        sources['feedback'] = feedback.get('control_readback')
    names = ['speed_mps', 'direction_sl', 'jump']
    if isinstance(sources['command'], dict) and 'heading_rad' in sources['command']:
        names.append('heading_rad')
    decoded = {}
    for label, raw in sources.items():
        decoded[label] = {}
        if not isinstance(raw, dict):
            findings.append({'kind': 'gap', 'field': None, 'reason': 'walker ' + label + ' fields are unavailable'})
            continue
        for name in names:
            if label == 'readback' and name == 'heading_rad':
                continue
            if name not in raw:
                findings.append({'kind': 'gap', 'field': name, 'reason': 'walker ' + label + ' field is unavailable: ' + name})
                continue
            try:
                value = _typed(raw[name])
                _walker_values({name: value}, (name,), label)
                decoded[label][name] = value
            except (ControlMismatch, ControlGap) as exc:
                findings.append({'kind': 'mismatch' if isinstance(exc, ControlMismatch) else 'gap',
                                 'field': name, 'reason': str(exc)})
            except (TypeError, AttributeError, OverflowError):
                findings.append({'kind': 'gap', 'field': name, 'reason': 'walker ' + label + ' field is unavailable: ' + name})
    if 'heading_rad' in names:
        direction = decoded.get('readback', {}).get('direction_sl')
        if direction is not None:
            for label in ('command', 'feedback'):
                if label not in decoded or 'heading_rad' not in decoded[label]:
                    continue
                try:
                    if not _periodic_heading(decoded[label]['heading_rad'], direction):
                        findings.append({'kind': 'mismatch', 'field': 'heading_rad',
                                         'reason': 'walker ' + label + ' heading differs from the recorded direction'})
                except ControlGap:
                    findings.append({'kind': 'gap', 'field': 'heading_rad',
                                     'reason': 'walker direction cannot establish a heading'})
        elif ('heading_rad' in decoded.get('command', {}) and 'heading_rad' in decoded.get('feedback', {})
              and abs(math.remainder(math.remainder(decoded['command']['heading_rad'], 2 * math.pi)
                                     - math.remainder(decoded['feedback']['heading_rad'], 2 * math.pi),
                                     2 * math.pi)) > 2e-5):
            findings.append({'kind': 'mismatch', 'field': 'heading_rad',
                             'reason': 'walker command and feedback headings differ'})
    for name in names:
        if name == 'heading_rad':
            continue
        for left, right in (('command', 'readback'), ('command', 'feedback'), ('readback', 'feedback')):
            if left not in decoded or right not in decoded or name not in decoded[left] or name not in decoded[right]:
                continue
            matches = _same_control(decoded[left][name], decoded[right][name],
                                    tolerance=2e-5 if (left, right) == ('command', 'feedback') else 1e-5)
            if not matches:
                reason = ('walker command and control readback differ: ' if right == 'readback'
                          else 'walker control feedback differs: ')
                findings.append({'kind': 'mismatch', 'field': name,
                                 'reason': reason + name})
    return findings


def audit_role_control_rows(actor_id, episode_id, before, after, readbacks):
    """Check already-decoded synthetic rows for one role; no source is authenticated."""
    if not isinstance(actor_id, str) or not actor_id or not isinstance(episode_id, str) or not episode_id:
        raise ControlMismatch('actor or episode identifier is invalid')
    if not all(isinstance(rows, list) for rows in (before, after, readbacks)) or not before:
        raise ControlGap('role control streams are unavailable')
    provenance = {'adapter_pending_attribution': 0, 'backend_independent_id': 0}
    issues = []
    def remember(frame, exc, *, field=None):
        item = {'frame': frame, 'kind': 'mismatch' if isinstance(exc, ControlMismatch) else 'gap',
                'reason': str(exc)}
        if field is not None:
            item['field'] = field
        issues.append(item)
    def raise_findings():
        first = next((issue for issue in issues if issue['kind'] == 'mismatch'), issues[0])
        message = first['reason'] if first['frame'] is None else f"frame {first['frame']}: {first['reason']}"
        error = ControlMismatch if first['kind'] == 'mismatch' else ControlGap
        raise error(message, issues=issues)
    def index_rows(rows, label):
        indexed, ambiguous = {}, set()
        last = -1
        for item in rows:
            payload = item.get('capture') if label == 'readback' and isinstance(item, dict) else item
            if not isinstance(payload, dict) or payload.get('frame') is None:
                remember(None, ControlGap(label + ' frame is unavailable'))
                continue
            frame = payload['frame']
            if type(frame) is not int or frame < 0:
                remember(None, ControlMismatch(label + ' frame is invalid'))
                continue
            if frame < last:
                remember(frame, ControlMismatch(label + ' frames are out of order'))
            if frame in indexed or frame in ambiguous:
                remember(frame, ControlMismatch(label + ' frame is duplicated'))
                indexed.pop(frame, None)
                ambiguous.add(frame)
            else:
                indexed[frame] = item
            last = frame
        return indexed
    before_by_frame = index_rows(before, 'before')
    after_by_frame = index_rows(after, 'after')
    readback_by_frame = index_rows(readbacks, 'readback')
    initial = before_by_frame.get(0)
    first_native = initial.get('native_frame') if isinstance(initial, dict) else None
    if type(first_native) is not int or first_native < 0:
        remember(None, ControlGap('initial native frame is unavailable'))
        raise_findings()
    coverage = (set(before_by_frame), set(after_by_frame), set(readback_by_frame))
    if coverage[0] != coverage[1] or coverage[0] != coverage[2]:
        remember(None, ControlGap('role control streams have different coverage'))
    frames = sorted(set.union(*coverage))
    last = -1
    for frame in frames:
        if frame > last + 1:
            remember(last + 1, ControlGap('role control frame is missing'))
        last = frame
        prior, following, row = before_by_frame.get(frame), after_by_frame.get(frame), readback_by_frame.get(frame)
        before_ok = capture_ok = False
        frame_issue_count = len(issues)
        capture = row.get('capture') if isinstance(row, dict) else None
        comparison = row.get('comparison') if isinstance(row, dict) else None
        if prior is None:
            remember(frame, ControlGap('before decision row is unavailable'))
        if following is None:
            remember(frame, ControlGap('after decision row is unavailable'))
        if row is None:
            remember(frame, ControlGap('control readback row is unavailable'))
        for label, item, schema in (('before', prior, 'before_decision_capture.v1'),
                                    ('capture', capture, 'control_readback_capture.v1')):
            if item is None:
                continue
            try:
                _frame_identity(item, schema, actor_id, episode_id, frame, first_native)
                if label == 'before': before_ok = True
                if label == 'capture': capture_ok = True
            except (ControlMismatch, ControlGap) as exc:
                remember(frame, exc)
        context = feedback = None
        if before_ok:
            try:
                context, feedback = _own_feedback(prior, actor_id, frame)
                if 'applied_intent_id' not in context:
                    remember(frame, ControlGap('own feedback intent attribution is unavailable'), field='applied_intent_id')
                if 'applied_command_id' not in feedback:
                    remember(frame, ControlGap('own feedback command attribution is unavailable'), field='applied_command_id')
                if 'control_readback' not in feedback:
                    remember(frame, ControlGap('own feedback controls are unavailable'))
            except (ControlMismatch, ControlGap) as exc:
                remember(frame, exc)
        if frame == 0:
            if capture_ok:
                initial_fields = {'status', 'reason', 'command_id_origin', 'control_type', 'attributed_command_id',
                                  'control_values', 'conversion'}
                if not initial_fields <= set(capture) or capture['status'] in (None, 'unavailable'):
                    remember(frame, ControlGap('initial control readback is unavailable'))
                elif (capture.get('status') != 'not_applicable' or capture.get('control_values') is not None
                        or capture.get('attributed_command_id') is not None or capture.get('control_type') is not None
                        or capture.get('conversion') is not None or capture.get('command_id_origin') != 'unknown'
                        or capture.get('reason') is not None):
                    remember(frame, ControlMismatch('initial control readback is not empty'))
            if feedback is not None and ((feedback.get('applied_command_id') is not None)
                    or ('control_readback' in feedback and feedback['control_readback'] != {})
                    or context.get('applied_intent_id') is not None):
                remember(frame, ControlMismatch('initial own feedback is not empty'))
            if not isinstance(comparison, dict) or 'status' not in comparison or 'fields' not in comparison:
                remember(frame, ControlGap('initial control comparison is unavailable'))
            elif comparison['status'] != 'not_applicable' or comparison['fields'] != {}:
                remember(frame, ControlMismatch('initial control comparison differs'))
            continue
        previous = after_by_frame.get(frame - 1)
        if previous is None:
            remember(frame, ControlGap('previous control command row is unavailable'))
        issues.extend(dict(frame=frame, **finding) for finding in _linked_readback_issues(
            capture, feedback, actor_id, episode_id, frame, first_native))
        issues.extend(dict(frame=frame, **finding) for finding in _independent_field_issues(
            previous, capture, context, feedback, actor_id, episode_id, frame, first_native))
        if not capture_ok:
            continue
        try:
            command_id, intent_id, origin, expected, actual, road, compared = _command_and_capture(
                previous, capture, actor_id, episode_id, frame, first_native)
        except (ControlMismatch, ControlGap) as exc:
            remember(frame, exc)
            continue
        except (KeyError, TypeError, AttributeError, IndexError, OverflowError):
            remember(frame, ControlGap('malformed or incomplete control record'))
            continue
        try:
            _reported_comparison(comparison, compared)
        except (ControlMismatch, ControlGap) as exc:
            remember(frame, exc)
        if feedback is not None:
            try:
                if ('applied_command_id' not in feedback or 'applied_intent_id' not in context
                        or 'control_readback' not in feedback):
                    raise ControlGap('own feedback attribution or controls are unavailable')
                if feedback['applied_command_id'] != command_id or context['applied_intent_id'] != intent_id:
                    raise ControlMismatch('own feedback command or intent attribution differs')
                observed = _fields(feedback['control_readback'])
                _walker_values(observed, expected, 'feedback')
                for name in expected:
                    if name == 'heading_rad':
                        if not _periodic_heading(observed[name], road):
                            raise ControlMismatch('walker heading differs from the recorded direction')
                    elif not _same_control(observed[name], actual[name]):
                        raise ControlMismatch('walker control feedback differs: ' + name)
            except (ControlMismatch, ControlGap) as exc:
                remember(frame, exc)
            except (KeyError, TypeError, AttributeError, IndexError, OverflowError):
                remember(frame, ControlGap('malformed or incomplete own feedback'))
        if len(issues) == frame_issue_count:
            provenance[origin] += 1
    for frame, following in sorted(after_by_frame.items()):
        try:
            _frame_identity(following, 'after_decision_capture.v1', actor_id, episode_id, frame, first_native)
            if 'issued_command' not in following or 'submission_status' not in following:
                raise ControlGap('command or submission status is unavailable')
            command, status = following['issued_command'], following['submission_status']
            if command is None:
                if status in ('accepted', 'unknown'):
                    raise ControlGap('submitted control command is unavailable')
                if status != 'not_applicable':
                    raise ControlMismatch('command and submission status disagree')
            else:
                if status not in ('accepted', 'unknown'):
                    raise ControlMismatch('command and submission status disagree')
                _issued_command(command, actor_id, frame)
        except (ControlMismatch, ControlGap) as exc:
            remember(frame, exc)
        except (KeyError, TypeError, AttributeError, IndexError, OverflowError):
            remember(frame, ControlGap('command record is malformed or incomplete'))
    final = after_by_frame.get(frames[-1], {}) if frames else {}
    final_command, final_status = final.get('issued_command'), final.get('submission_status')
    if issues:
        raise_findings()
    unknown = ['external_control_evidence_authentication', 'road_axes_bound_to_frozen_scene',
               'terminal_coverage', 'motion_causality']
    if provenance['adapter_pending_attribution']:
        unknown.append('backend_independent_command_identity')
    if final_command is not None:
        unknown.append('last_command_readback_outside_observed_frames')
    if final_status == 'unknown':
        unknown.append('last_command_submission')
    return {'status': 'diagnostic_control_readback', 'result': 'passed' if sum(provenance.values()) else 'unknown',
            'actor_id': actor_id, 'episode_id': episode_id, 'observed_frames': len(before),
            'observed_readbacks': sum(provenance.values()), 'command_id_origins': provenance,
            'unknown': unknown, 'formal_episode_complete': False}


def _json_bytes(raw):
    def pairs(items):
        value = {}
        for key, item in items:
            if key in value:
                raise ControlMismatch('duplicate JSON key in control fixture')
            value[key] = item
        return value
    def finite(text):
        value = float(text)
        if not math.isfinite(value):
            raise ControlMismatch('nonfinite number in control fixture')
        return value
    def constant(_):
        raise ControlMismatch('nonfinite number in control fixture')
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=pairs, parse_float=finite, parse_constant=constant)
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        if isinstance(exc, ControlMismatch):
            raise
        raise ControlMismatch('invalid JSON in control fixture') from exc


def audit_control_fixture(path, group, actor_id, episode_id):
    """Check embedded synthetic manifest hashes and then audit one role's controls."""
    if (not isinstance(group, str) or re.fullmatch(r'[A-Za-z0-9_-]+', group) is None
            or not isinstance(actor_id, str) or not actor_id or not isinstance(episode_id, str) or not episode_id):
        raise ControlMismatch('control fixture group, actor or episode is invalid')
    source = Path(path)
    try:
        available = source.is_file()
    except OSError as exc:
        raise ControlGap('control fixture archive cannot be inspected') from exc
    if not available:
        raise ControlGap('control fixture archive is unavailable')
    try:
        stream = source.open('rb')
    except OSError as exc:
        raise ControlGap('control fixture archive cannot be opened') from exc
    with _fixture_stream(stream) as stream:
        try:
            archive_bytes = stream.read()
        except OSError as exc:
            raise ControlGap('control fixture archive cannot be read') from exc
        fixture_hash = sha256(archive_bytes).hexdigest()
        try:
            archive = zipfile.ZipFile(BytesIO(archive_bytes))
        except (OSError, zipfile.BadZipFile) as exc:
            raise ControlMismatch('control fixture is not a readable ZIP archive') from exc
        with archive:
            members, normalized = set(), set()
            for item in archive.infolist():
                name = item.filename
                segments = name.rstrip('/').split('/')
                logical = '/'.join(segments)
                if (not name or '\\' in name or PurePosixPath(name).is_absolute()
                        or any(part in ('', '.', '..') for part in segments)
                        or name in members or logical in normalized or stat.S_ISLNK(item.external_attr >> 16)):
                    raise ControlMismatch('unsafe or duplicate control fixture archive path')
                members.add(name)
                normalized.add(logical)
            prefix = group + '/capture/'
            def read(relative):
                name = prefix + relative
                if name not in members:
                    raise ControlGap('control fixture file unavailable: ' + relative)
                try:
                    return archive.read(name)
                except (OSError, RuntimeError, zipfile.BadZipFile) as exc:
                    raise ControlMismatch('control fixture file could not be read: ' + relative) from exc
            manifest_raw = read('manifest.json')
            manifest = _json_bytes(manifest_raw)
            if not isinstance(manifest, dict):
                raise ControlMismatch('control fixture manifest schema differs')
            if manifest.get('schema_version') is None or manifest.get('episode_id') is None or manifest.get('status') is None:
                raise ControlGap('control fixture manifest identity or status is unavailable')
            if manifest['schema_version'] != 'evidence_capture_manifest.v1':
                raise ControlMismatch('control fixture manifest schema differs')
            if manifest['status'] not in ('complete', 'incomplete'):
                raise ControlMismatch('control fixture manifest status is invalid')
            if manifest.get('episode_id') != episode_id:
                raise ControlMismatch('control fixture manifest episode differs')
            if not isinstance(manifest.get('partitions'), list) or not isinstance(manifest.get('item_counts'), dict):
                raise ControlGap('control fixture manifest partitions are unavailable')
            partitions = {}
            for item in manifest['partitions']:
                if not isinstance(item, dict) or not isinstance(item.get('relative_path'), str):
                    raise ControlMismatch('control fixture partition identity is invalid')
                relative = item['relative_path']
                if relative in partitions:
                    raise ControlMismatch('control fixture partition is duplicated')
                partitions[relative] = item
            role_prefix = 'roles/' + sha256(actor_id.encode('utf-8')).hexdigest() + '/'
            def rows(relative, permission):
                item = partitions.get(relative)
                if item is None:
                    raise ControlGap('control fixture partition unavailable: ' + relative)
                if item.get('permission') is None:
                    raise ControlGap('control fixture partition permission is unavailable: ' + relative)
                if item.get('permission') != permission:
                    raise ControlMismatch('control fixture partition permission differs: ' + relative)
                expected = item.get('sha256')
                if not isinstance(expected, str) or re.fullmatch(r'[0-9a-f]{64}', expected) is None:
                    raise ControlGap('control fixture partition hash is unavailable: ' + relative)
                raw = read(relative)
                if sha256(raw).hexdigest() != expected:
                    raise ControlMismatch('control fixture partition hash differs: ' + relative)
                if 'nbytes' in item and (type(item['nbytes']) is not int or item['nbytes'] != len(raw)):
                    raise ControlMismatch('control fixture partition byte count differs: ' + relative)
                lines = raw.splitlines()
                if any(not line.strip() for line in lines):
                    raise ControlMismatch('blank control fixture JSONL row: ' + relative)
                values = [_json_bytes(line) for line in lines]
                if any(not isinstance(value, dict) for value in values):
                    raise ControlMismatch('control fixture JSONL row is not an object: ' + relative)
                if item.get('count') is None or manifest['item_counts'].get(relative) is None:
                    raise ControlGap('control fixture partition row count is unavailable: ' + relative)
                if (type(item['count']) is not int or item['count'] != len(values)
                        or type(manifest['item_counts'][relative]) is not int
                        or manifest['item_counts'][relative] != len(values)):
                    raise ControlMismatch('control fixture partition row count differs: ' + relative)
                return values
            before = rows(role_prefix + 'before.jsonl', 'role:' + actor_id)
            after = rows(role_prefix + 'after.jsonl', 'role:' + actor_id)
            control = rows('control/readbacks.jsonl', 'control_audit')
            own = []
            for row in control:
                capture = row.get('capture')
                if not isinstance(capture, dict) or not isinstance(capture.get('actor_id'), str) or not capture['actor_id']:
                    raise ControlGap('control fixture row actor is unavailable')
                if capture['actor_id'] == actor_id:
                    own.append(row)
            result = audit_role_control_rows(actor_id, episode_id, before, after, own)
            result.update(fixture_sha256=fixture_hash, capture_manifest_sha256=sha256(manifest_raw).hexdigest(),
                          capture_manifest_status=manifest.get('status'),
                          embedded_partition_integrity='matched', external_anchor_authentication='not_checked')
            return result
