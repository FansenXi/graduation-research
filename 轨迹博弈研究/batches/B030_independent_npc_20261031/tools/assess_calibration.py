"""Apply pre-registered physical tracking and stopping gates to both controllers."""
import argparse
import hashlib
import json
from pathlib import Path

BATCH = Path(__file__).resolve().parents[1]


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--run', type=Path, required=True); parser.add_argument('--audit', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(); gate_path = BATCH/'records/calibration_acceptance_v1.json'; gate = read(gate_path)
    audit = read(args.audit); assert audit['status'] == 'passed' and audit['run_id'] == args.run.name
    actual = {(x['controller'], x['profile_id']): x for x in audit['episodes']}; statuses = []
    for mode in gate['preferred_controller_order']:
        checks = []
        for profile in gate['required_profiles']:
            row = actual[mode, profile]
            checks.extend([{'profile': profile, 'metric': 'maximum_absolute_lateral_m', 'actual': row['maximum_absolute_lateral_m'], 'passed': row['maximum_absolute_lateral_m'] <= gate['all_profiles']['maximum_absolute_lateral_m_lte']},
                           {'profile': profile, 'metric': 'last_second_speed_max_mps', 'actual': row['last_second_speed_max_mps'], 'passed': row['last_second_speed_max_mps'] <= gate['all_profiles']['last_second_speed_max_mps_lte']}])
            if profile.startswith('step'):
                checks.append({'profile': profile, 'metric': 'steady_reference_MAE_mps', 'actual': row['steady_reference_MAE_mps'], 'passed': row['steady_reference_MAE_mps'] <= gate['step_profiles']['steady_reference_MAE_mps_lte']})
            if profile == 'idm_free':
                checks.append({'profile': profile, 'metric': 'maximum_speed_mps', 'actual': row['maximum_speed_mps'], 'passed': row['maximum_speed_mps'] <= gate['idm_free']['maximum_speed_mps_lte']})
            if profile == 'idm_stop':
                folder = args.run/row['episode_id']; last = json.loads((folder/'frames.jsonl').read_text('utf-8').splitlines()[-1]); gap = last['reference_state']['physical_bumper_gap_m']
                checks.extend([{'profile': profile, 'metric': 'minimum_stopline_bumper_gap_m', 'actual': row['minimum_stopline_bumper_gap_m'], 'passed': row['minimum_stopline_bumper_gap_m'] >= gate['idm_stop']['minimum_stopline_bumper_gap_m_gte']},
                               {'profile': profile, 'metric': 'final_progress_m', 'actual': row['final_progress_m'], 'passed': row['final_progress_m'] >= gate['idm_stop']['final_progress_m_gte']},
                               {'profile': profile, 'metric': 'final_stopline_gap_m', 'actual': gap, 'passed': gap <= gate['idm_stop']['final_stopline_gap_m_lte']}])
        statuses.append({'controller': mode, 'qualified': all(x['passed'] for x in checks), 'checks': checks})
    selected = next((x['controller'] for x in statuses if x['qualified']), None)
    result = {'status': 'passed', 'gate_status': 'qualified' if selected else 'control_revision_required',
              'selected_controller': selected, 'controllers': statuses, 'gate_sha256': sha(gate_path),
              'audit_sha256': sha(args.audit), 'source_sha256': sha(Path(__file__))}
    args.out.mkdir(parents=True, exist_ok=False); (args.out/'controller_acceptance.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n','utf-8')
    print(json.dumps({'status': result['status'], 'gate_status': result['gate_status'], 'selected_controller': selected}))


if __name__ == '__main__':
    main()
