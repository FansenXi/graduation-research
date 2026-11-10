"""Bridge the new references to existing acknowledged physical controller data."""
import hashlib
import json
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT/'src')]
from calibration_reference import Reference
from closed_loop import validate
from speed_control import SpeedController


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    p = json.loads((BATCH/'configs/calibration8.json').read_text('utf-8')); validate(p, .05)
    parent = ROOT/'batches/B023_tracking_20261031'; audit = json.loads((parent/'results/pilot9/tracking_audit.json').read_text('utf-8'))
    source = parent/'records/raw/speed_tracking_steps9_v1'; matches = 0; used = {}
    for case in audit['episodes']:
        if case['controller'] not in p['controllers'] or case['target_speed_mps'] not in [1.5, 3.]:
            continue
        path = source/case['episode_id']/'frames.jsonl'; assert sha(path) == case['frames_sha256']; used[case['episode_id']] = sha(path)
        profile = next(x for x in p['profiles'] if x['kind'] == 'step' and x['maximum_speed_mps'] == case['target_speed_mps'])
        ref = Reference(profile,p); controller = SpeedController(case['controller'])
        for row in map(json.loads, path.read_text('utf-8').splitlines()[:160]):
            target, detail = ref.advance(row['step'], row['projection']['speed_mps'], row['projection']['s_m'], 2.395889759)
            assert target == row['target_speed_mps'] and detail['phase'] == 'speed_step'
            command, state = controller.advance(row['projection']['speed_mps'], target, .05)
            assert command == {key: row['issued_control'][key] for key in ['throttle', 'brake']}
            assert state == row['controller_state']; matches += 1
    assert matches == 640
    profile_steps = 0
    for profile in p['profiles']:
        ref = Reference(profile,p); targets = []
        for k in range(320):
            speed = 0. if k < 5 else min(3., (k-5)*.05); progress = min(15., k*.05)
            target, detail = ref.advance(k, speed, progress, 2.395889759)
            assert 0. <= target <= profile['maximum_speed_mps']; json.dumps(detail, allow_nan=False)
            if k == 240:
                assert (detail['phase'] == 'forced_stop') == (profile['id'] != 'idm_stop')
            targets.append(target); profile_steps += 1
        assert profile['id'] == 'idm_stop' or all(x == 0. for x in targets[240:])
    identical = {name: sha(BATCH/name) for name in ['launch.py','speed_control.py','control_delivery.py','measurements.py']}
    assert all(value == sha(source/'source'/name) for name, value in identical.items())
    proof = {'status': 'passed', 'existing_acknowledged_control_frames_reproduced': matches, 'new_reference_steps_checked': profile_steps,
             'used_existing_frames_sha256': used, 'byte_identical_parent_files': identical,
             'physical_profiles': [x['id'] for x in p['profiles']], 'model_inference': False,
             'reference_source_sha256': sha(BATCH/'calibration_reference.py'), 'check_source_sha256': sha(Path(__file__))}
    (BATCH/'records/calibration_reference_checks.json').write_text(json.dumps(proof, indent=2)+'\n', 'utf-8')
    print(json.dumps({k: proof[k] for k in ['status', 'existing_acknowledged_control_frames_reproduced', 'new_reference_steps_checked', 'physical_profiles', 'model_inference']}))


if __name__ == '__main__':
    main()
