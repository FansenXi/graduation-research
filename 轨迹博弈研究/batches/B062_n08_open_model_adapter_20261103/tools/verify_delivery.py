"""Verify source provenance, boundaries and deterministic archived-log CPU replay."""
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def main():
    checks = []
    def check(name, passed):
        if not passed:
            raise AssertionError(name)
        checks.append(name)

    freeze = read(BATCH/'records/freeze.json')
    for path, expected in freeze['inputs'].items():
        check('frozen:'+path, digest(BATCH/path) == expected)
    result = read(BATCH/'results/analysis.json')
    witness = read(BATCH/'results/witness.json')
    inputs = read(BATCH/'records/input_manifest.json')
    c = result['counts']
    check('source_agent_hash', digest(ROOT/result['source']['agent_path']) == result['source']['agent_sha256'])
    check('source_config_hash', digest(ROOT/result['source']['upstream_config']) == result['source']['upstream_config_sha256'])
    check('source_adapter_hash', digest(ROOT/result['source']['runtime_adapter']) == result['source']['runtime_adapter_sha256'])
    check('input_manifest_count', inputs['file_count'] == 94 == len(inputs['files']))
    for item in inputs['files']:
        path = ROOT/item['path']
        check('input:'+item['path'], path.is_file() and path.stat().st_size == item['bytes'] and digest(path) == item['sha256'])
    check('four_baseline_episodes', c['baseline_frames'] == 820 and c['baseline_speed_proposals_recomputed'] == 816)
    check('original_low_speed_brake', c['baseline_desired_below_brake_threshold'] == 135)
    check('thirty_episodes', c['planning_episodes'] == 30 and c['planning_frames'] == 11223)
    check('proposal_recalculation', c['planning_speed_proposals_recomputed'] == 11193 and result['calculation']['max_logged_error_mps'] <= 2e-6)
    check('sensor_frame_and_timestamp', c['sensor_frame_matches'] == 11223 and result['max_sensor_timestamp_error_s'] <= 1e-6)
    check('next_frame_shared_readback', c['previous_shared_commands_readback'] == 11193)
    check('candidate_ordering', c['planning_queries'] == c['logged_cost_order_recomputed'] == 1769)
    check('candidate_use', c['explicit_model_speed_candidates'] == 1481 and c['model_candidate_selected'] == 248)
    check('ukf_claim_tagged_as_reconstruction', result['filter_control_discrepancy']['status'] == 'reconstructed_from_source_not_directly_logged'
          and c['post_initialization_ukf_inputs_reconstructed'] == 9993 and c['reconstructed_ukf_longitudinal_diff_over_005'] == 9984)
    check('witness_candidate_is_recorded_minimum', min(witness['options'], key=lambda x:x['logged_total_cost'])['candidate'] == witness['selected'] == 'model_proposal')
    check('witness_proposal', abs(witness['logged_proposal_mps']-witness['recomputed_proposal_mps']) <= 2e-6)
    check('direct_vs_shared_witness_differ', abs(witness['model_raw_control']['throttle']-witness['issued_shared_control']['throttle']) > 0.05)
    outline = read(BATCH/'configs/gpu_acceptance_outline.json')
    check('future_outline_not_dispatched', not outline['execution_authorized'] and outline['base_episodes']+outline['repeat_episodes'] == 8)
    check('same_input_replay_and_closed_loop_distinguished', 'common prefix' in outline['input_matching_note'])
    links = re.findall(r'\]\(([^)]+)\)', (BATCH/'report.md').read_text(encoding='utf-8'))
    # The report links to this script's output, which is created below.
    check('report_links_resolve', bool(links) and all(link == 'records/verification.json' or (BATCH/link).is_file() for link in links))

    env = os.environ.copy()
    env['PYTHONDONTWRITEBYTECODE'] = '1'
    test = subprocess.run([sys.executable, str(BATCH/'tools/test_audit.py')], cwd=ROOT, capture_output=True, text=True, encoding='utf-8', env=env)
    (BATCH/'records/unit_tests.txt').write_text(test.stdout+test.stderr, encoding='utf-8')
    check('three_boundary_tests', test.returncode == 0 and 'Ran 3 tests' in test.stderr)
    outputs = [BATCH/'results/analysis.json', BATCH/'results/witness.json', BATCH/'records/input_manifest.json']
    before = {p.name: digest(p) for p in outputs}
    run = subprocess.run([sys.executable, str(BATCH/'tools/audit_model.py')], cwd=ROOT, capture_output=True, text=True, encoding='utf-8', env=env)
    check('cpu_replay_exit', run.returncode == 0)
    after = {p.name: digest(p) for p in outputs}
    check('cpu_replay_byte_identical', before == after)
    verification = {'schema':'n08.open_model_verification.v1', 'status':'passed', 'checks_passed':len(checks),
        'checks':checks, 'original_archived_files':len(inputs['files']), 'unit_tests':3,
        'cpu_replay': {'exit_code':run.returncode, 'stdout':run.stdout.strip(), 'sha256':after},
        'tests_log':'records/unit_tests.txt'}
    (BATCH/'records/verification.json').write_text(json.dumps(verification,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    if not all((BATCH/link).is_file() for link in links):
        raise AssertionError('report link missing after verification output')
    print(json.dumps({'status':'passed','checks_passed':len(checks),'archive_files':len(inputs['files']),
                      'unit_tests':3,'identical_replay_files':len(after)}))


if __name__ == '__main__':
    main()
