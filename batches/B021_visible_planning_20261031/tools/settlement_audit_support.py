"""Audit preparation, stable pose reuse and acknowledged setup controls."""
import itertools
import json
import math


def read(path):
    return json.loads(path.read_text('utf-8'))


def audit_fixture(folder, protocol, summary, rows, check_delivery, assert_payload):
    from settlement import StabilitySettings, evaluate_window, acknowledge_spawn
    initial = read(folder / 'initial_state.json')
    case = initial['case']; fixture = read(folder / 'occluder_fixture.json')
    trace = read(folder / 'occluder_settling_trace.json')
    assert len(trace) == protocol['occluder_settle_frames']
    for i, item in enumerate(trace):
        assert item['setup_step'] == i and (not i or item['world_frame'] == trace[i - 1]['world_frame'] + 1)
        assert_payload(item['speed_mps'], math.sqrt(sum(v * v for v in item['state']['velocity_mps'])))
    stability = evaluate_window(trace, StabilitySettings.from_protocol(protocol))
    assert stability['accepted'] and stability['frames'] == protocol['settling_required_frames']
    window = trace[-protocol['settling_required_frames']:]
    assert all(math.sqrt(sum(v * v for v in item['state']['velocity_mps'])) <= protocol['maximum_settling_speed_mps'] for item in window)
    assert all(math.dist(a['state']['position_m'], b['state']['position_m']) <= protocol['maximum_settling_position_span_m']
               for a, b in itertools.combinations(window, 2))
    assert_payload(fixture['stability'], stability)
    assert_payload(fixture['state'], trace[-1]['state'])
    assert fixture['source_actor_id'] == fixture['state']['id']
    assert fixture['removed_before_episode'] == (case != 'static')
    attempts = read(folder / 'occluder_freeze_attempts.json')
    assert len(attempts) == 1 and attempts[0]['accepted'] and attempts[0]['stage'] == 'preparation'
    assert_payload(attempts[0]['state'], fixture['state'])
    assert_payload(attempts[0]['stability'], stability)
    prepared = summary['occluder_settlements'][0]
    assert prepared['stage'] == 'preparation'
    assert_payload(prepared['state'], fixture['state'])
    assert_payload(prepared['stability'], stability)
    assert len(summary['occluder_settlements']) == (2 if case == 'blink' else 1)
    expected = [(role, initial['actors'][role]['id']) for role in ['ego', 'crosser']]
    expected.append(('occluder', fixture['source_actor_id']))
    if case == 'blink':
        reuse = read(folder / 'grounded_spawn_receipt.json')
        assert reuse['status'] == 'passed'
        assert_payload(reuse, acknowledge_spawn(reuse, reuse['state'], reuse['acknowledged_world_frame'], protocol['maximum_settling_speed_mps']))
        first_row = next(row for row in rows if row['occluder_present'])
        assert first_row['frame'] == reuse['acknowledged_world_frame'] == reuse['requested_world_frame'] + 1
        assert_payload(first_row['actors']['occluder'], reuse['state'])
        assert reuse['source_actor_id'] == fixture['source_actor_id'] and reuse['actor_id'] != fixture['source_actor_id']
        assert reuse['physics_enabled'] is False and reuse['speed_mps'] <= protocol['maximum_settling_speed_mps']
        assert_payload(reuse['position_error_m'], math.dist(reuse['state']['position_m'], fixture['state']['position_m']))
        assert reuse['position_error_m'] <= 1e-4 and reuse['rotation_error_deg'] <= 1e-4
        assert_payload(summary['occluder_settlements'][1]['state'], reuse['state'])
        expected.append(('occluder', reuse['actor_id']))
    else:
        assert not (folder / 'grounded_spawn_receipt.json').exists()
    for row in rows:
        if row['occluder_present']:
            state = row['actors']['occluder']
            assert math.dist(state['position_m'], fixture['state']['position_m']) <= 1e-4
            assert state['id'] == (fixture['source_actor_id'] if case == 'static' else reuse['actor_id'])
    setups = read(folder / 'setup_control_deliveries.json')
    assert len(setups) == len(expected)
    for setup, (role, identifier) in zip(setups, expected):
        assert setup['stage'] == role + '_setup'
        check_delivery(setup['receipt'], {role: identifier})
    return {'status': 'passed', 'case': case, 'initialization_frames': len(trace), 'stability': stability}
