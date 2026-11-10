"""Keep the P baseline equivalent and verify PI holding and saturation."""
from pathlib import Path
import hashlib
import json
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path.insert(0, str(BATCH))
from speed_control import Settings, SpeedController


def main():
    protocol = json.loads((ROOT / 'batches/B022_execution_20261031/configs/fit_protocol.json').read_text('utf-8'))
    count = 0
    for source in protocol['source_runs']:
        raw = ROOT / source['run']
        summary = json.loads((raw / 'pilot_summary.json').read_text('utf-8'))
        for episode in summary['episodes']:
            controller = SpeedController('p')
            for line in (raw / episode['episode_id'] / 'steps.jsonl').read_text('utf-8').splitlines():
                row = json.loads(line)
                if row['goal_brake_reason'] is not None: continue
                control, state = controller.advance(row['ego_speed_mps'], row['ego_target_speed_mps'], .05)
                assert abs(control['throttle'] - row['ego_control']['throttle']) < 1e-10
                assert abs(control['brake'] - row['ego_control']['brake']) < 1e-10
                assert state['integral_after'] == 0.; count += 1
    p, hold = SpeedController('p'), SpeedController('p_hold')
    for speed in [0., .5, 1.5, 3., 6.]:
        for target in [1.5, 3., 6.]:
            assert p.advance(speed, target, .05)[0] == hold.advance(speed, target, .05)[0]
        assert hold.advance(speed, 0., .05)[0] == {'throttle': 0., 'brake': 1.}
    pi = SpeedController('pi_hold')
    for _ in range(100):
        control, state = pi.advance(0., 6., .05)
        assert control == {'throttle': .7, 'brake': 0.} and state['integral_after'] == 0.
        assert state['integration_blocked_by_saturation']
    first = pi.advance(1.4, 1.5, .05)[0]['throttle']
    second = pi.advance(1.4, 1.5, .05)[0]['throttle']; assert second > first
    assert pi.advance(.01, 0., .05)[0] == {'throttle': 0., 'brake': 1.} and pi.integral == 0.
    invalid = 0
    for action in [lambda: SpeedController('unknown'), lambda: Settings(integral_gain=-1.),
                   lambda: p.advance(-1., 0., .05), lambda: p.advance(0., 7., .05),
                   lambda: p.advance(0., 1., float('nan')), lambda: p.advance(0., 1., 0.)]:
        try: action()
        except ValueError: invalid += 1
        else: raise AssertionError('Invalid control accepted')
    result = {'status': 'passed', 'recorded_P_controls_reconstructed': count,
              'positive_target_P_and_P_hold_equivalence': True, 'stationary_full_brake_hold': True,
              'saturation_anti_windup_and_integral_reset': True, 'invalid_inputs_rejected': invalid,
              'source_sha256': hashlib.sha256((BATCH / 'speed_control.py').read_bytes()).hexdigest(),
              'check_script_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (BATCH / 'records/control_checks.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps(result))


if __name__ == '__main__': main()
