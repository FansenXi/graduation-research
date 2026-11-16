"""CPU-only M05 receipt and owned-process diagnostics; dispatch is not implemented."""
import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import re

SCHEDULE_SHA256 = 'd8c936a2ad8e66976037ac31c9c36ef9435b119f2edcfe8bcc73d00b25525b6e'
GPU_UUID = 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
CHECKS = ('main_trace', 'capture', 'role_audit', 'evaluation_replay', 'device', 'cleanup')
RESOURCE_CHECKS = ('known_processes_released', 'container_processes_checked', 'gpu4_released',
                   'lock_released', 'ports_released')
TIERS = ('trusted_host', 'enhanced')
_HASH = re.compile(r'[0-9a-f]{64}\Z')
_ID = re.compile(r'[A-Za-z0-9_-]+\Z')


class SupervisorEvidenceError(ValueError):
    """Synthetic inputs do not meet the independently specified gate."""


def _object(value, fields, label):
    if not isinstance(value, dict) or set(value) != set(fields):
        raise SupervisorEvidenceError(label + ' fields invalid')


def _hash(value, label):
    if not isinstance(value, str) or not _HASH.fullmatch(value):
        raise SupervisorEvidenceError(label + ' SHA-256 invalid')


def _identifier(value, label):
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise SupervisorEvidenceError(label + ' identifier invalid')


def _json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise SupervisorEvidenceError('duplicate schedule JSON key')
            result[key] = value
        return result
    def finite(value):
        result = float(value)
        if not math.isfinite(result):
            raise SupervisorEvidenceError('nonfinite schedule JSON number')
        return result
    def constant(_):
        raise SupervisorEvidenceError('nonfinite schedule JSON number')
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=pairs, parse_float=finite, parse_constant=constant)
    except (UnicodeDecodeError, json.JSONDecodeError, AttributeError) as exc:
        raise SupervisorEvidenceError('invalid schedule JSON') from exc


def check_stage1_receipts(schedule_bytes, receipts, binding, attempts):
    """Check a synthetic set of externally authenticated receipt summaries.

    This function cannot authenticate its inputs and always returns a
    non-dispatchable diagnostic, even if all structural checks succeed.
    """
    binding_fields = {'plan_id', 'schedule_sha256', 'source_manifest_sha256', 'model_resources_sha256',
                      'gpu_uuid', 'cleanup_tier', 'run_spec_sha256_by_episode'}
    _object(binding, binding_fields, 'binding')
    _identifier(binding['plan_id'], 'plan')
    for key in ('schedule_sha256', 'source_manifest_sha256', 'model_resources_sha256'):
        _hash(binding[key], key)
    if (not isinstance(schedule_bytes, bytes) or sha256(schedule_bytes).hexdigest() != SCHEDULE_SHA256
            or binding['schedule_sha256'] != SCHEDULE_SHA256):
        raise SupervisorEvidenceError('schedule bytes or binding differ from registration')
    if binding['gpu_uuid'] != GPU_UUID or binding['cleanup_tier'] not in TIERS:
        raise SupervisorEvidenceError('GPU or cleanup tier differs from registration')
    schedule = _json(schedule_bytes)
    if (schedule.get('schema_version') != 'b098.m05_execution_schedule.v1'
            or schedule.get('first_stage_episodes') != 16 or not isinstance(schedule.get('trials'), list)):
        raise SupervisorEvidenceError('invalid first-stage schedule')
    trials = [row for row in schedule['trials'] if row.get('stage') == 1]
    planned = {row['episode_id']: row for row in trials}
    if len(trials) != 16 or len(planned) != 16:
        raise SupervisorEvidenceError('first-stage schedule does not contain 16 unique episodes')
    specs = binding['run_spec_sha256_by_episode']
    if not isinstance(specs, dict) or set(specs) != set(planned):
        raise SupervisorEvidenceError('frozen RunSpec set differs from first stage')
    for value in specs.values():
        _hash(value, 'RunSpec')
    if not isinstance(receipts, list) or len(receipts) != 16:
        raise SupervisorEvidenceError('exactly 16 accepted receipts are required')
    if not isinstance(attempts, list) or len(attempts) < 16:
        raise SupervisorEvidenceError('complete attempt ledger is required')

    ledger = {key: [] for key in planned}
    run_ids, attempt_ids = set(), set()
    attempt_fields = {'plan_id', 'episode_id', 'run_id', 'attempt_id', 'attempt_index', 'status', 'reason'}
    for item in attempts:
        _object(item, attempt_fields, 'attempt')
        if item['plan_id'] != binding['plan_id'] or item['episode_id'] not in planned:
            raise SupervisorEvidenceError('attempt plan or episode mismatch')
        for key in ('run_id', 'attempt_id'):
            _identifier(item[key], key)
        if item['run_id'] in run_ids or item['attempt_id'] in attempt_ids:
            raise SupervisorEvidenceError('attempt or run identifier was reused')
        run_ids.add(item['run_id'])
        attempt_ids.add(item['attempt_id'])
        if type(item['attempt_index']) is not int or item['attempt_index'] < 1:
            raise SupervisorEvidenceError('attempt index invalid')
        if (item['status'] not in ('failed', 'accepted')
                or (item['status'] == 'failed' and (not isinstance(item['reason'], str) or not item['reason'].strip()))
                or (item['status'] == 'accepted' and item['reason'] is not None)):
            raise SupervisorEvidenceError('attempt is not finally adjudicated')
        ledger[item['episode_id']].append(item)
    selected = {}
    for episode, entries in ledger.items():
        entries.sort(key=lambda item: item['attempt_index'])
        if [item['attempt_index'] for item in entries] != list(range(1, len(entries) + 1)):
            raise SupervisorEvidenceError('attempt sequence has a gap or duplicate')
        if not entries or [item['status'] for item in entries] != ['failed'] * (len(entries) - 1) + ['accepted']:
            raise SupervisorEvidenceError('attempt selection is not the first adjudicated valid attempt')
        selected[episode] = entries[-1]

    receipt_fields = {'schema_version', 'status', 'plan_id', 'schedule_sha256', 'source_manifest_sha256',
                      'model_resources_sha256', 'gpu_uuid', 'cleanup_tier', 'episode_id', 'seed', 'repeat',
                      'pair_id', 'group', 'run_id', 'attempt_id', 'run_spec_sha256', 'checks'}
    evidence_fields = {'status', 'sha256', 'plan_id', 'episode_id', 'run_id', 'attempt_id', 'run_spec_sha256'}
    seen = set()
    for receipt in receipts:
        _object(receipt, receipt_fields, 'receipt')
        episode = receipt['episode_id']
        if episode not in planned or episode in seen:
            raise SupervisorEvidenceError('receipt episode is unexpected or duplicated')
        seen.add(episode)
        if receipt['schema_version'] != 'b098.m05_stage1_receipt_diagnostic.v2' or receipt['status'] != 'accepted':
            raise SupervisorEvidenceError('receipt is not an accepted diagnostic')
        if any(receipt[key] != binding[key] for key in
               ('plan_id', 'schedule_sha256', 'source_manifest_sha256', 'model_resources_sha256', 'gpu_uuid', 'cleanup_tier')):
            raise SupervisorEvidenceError('receipt plan, source, resource, device or tier mismatch')
        trial = planned[episode]
        if (type(receipt['seed']) is not int or type(receipt['repeat']) is not int
                or any(receipt[key] != trial[key] for key in ('seed', 'repeat', 'pair_id', 'group'))):
            raise SupervisorEvidenceError('receipt does not match its scheduled pair or group')
        if (receipt['run_id'] != selected[episode]['run_id'] or receipt['attempt_id'] != selected[episode]['attempt_id']
                or receipt['run_spec_sha256'] != specs[episode]):
            raise SupervisorEvidenceError('receipt differs from selected attempt or frozen RunSpec')
        checks = receipt['checks']
        _object(checks, CHECKS, 'receipt checks')
        for name in CHECKS:
            fields = set(evidence_fields)
            if name in ('role_audit', 'evaluation_replay'):
                fields.update(('main_trace_sha256', 'capture_sha256'))
            if name == 'cleanup':
                fields.update(('evidence_tier', 'lifecycle_coverage', 'lifecycle_proof_sha256', 'resource_checks'))
            item = checks[name]
            _object(item, fields, name + ' check')
            _hash(item['sha256'], name)
            if (item['status'] != 'verified' or any(item[key] != receipt[key] for key in
                    ('plan_id', 'episode_id', 'run_id', 'attempt_id', 'run_spec_sha256'))):
                raise SupervisorEvidenceError(name + ' is not verified for this attempt')
            if name == 'cleanup':
                if item['evidence_tier'] != binding['cleanup_tier']:
                    raise SupervisorEvidenceError('cleanup evidence tier differs from the frozen tier')
                _object(item['resource_checks'], RESOURCE_CHECKS, 'cleanup resource checks')
                if any(value != 'verified' for value in item['resource_checks'].values()):
                    raise SupervisorEvidenceError('cleanup resource release is not verified')
                coverage, proof = item['lifecycle_coverage'], item['lifecycle_proof_sha256']
                if coverage == 'verified_complete':
                    _hash(proof, 'lifecycle proof')
                elif coverage != 'unobserved' or proof is not None or binding['cleanup_tier'] != 'trusted_host':
                    raise SupervisorEvidenceError('lifecycle evidence does not meet the frozen cleanup tier')
            if name in ('role_audit', 'evaluation_replay'):
                if (item['main_trace_sha256'] != checks['main_trace']['sha256']
                        or item['capture_sha256'] != checks['capture']['sha256']):
                    raise SupervisorEvidenceError(name + ' refers to a different trace or capture')
    if seen != set(planned):
        raise SupervisorEvidenceError('accepted receipts do not cover the first stage')
    return {'status': 'diagnostic_only', 'stage1_coverage': 'consistent', 'accepted_episodes': len(seen),
            'attempts': len(attempts), 'cleanup_tier': binding['cleanup_tier'], 'dispatch_ready': False,
            'external_authentication': 'not_checked', 'retry_adjudication': 'not_independently_verified'}


def plan_owned_cleanup(owned, observed, *, tier):
    """Plan individual synthetic targets; this function never sends a signal."""
    if tier not in TIERS or not isinstance(owned, list) or not owned or not isinstance(observed, list):
        raise SupervisorEvidenceError('invalid cleanup tier or process lists')
    fields = {'pid', 'start_ticks', 'pgid', 'parent_pid', 'parent_start_ticks', 'boot_id', 'pid_namespace', 'container_id'}
    def index(rows, label):
        result = {}
        for item in rows:
            _object(item, fields, label)
            if (any(type(item[key]) is not int or item[key] < 1 for key in ('pid', 'start_ticks', 'pgid'))
                    or (item['parent_pid'] is not None and
                        (type(item['parent_pid']) is not int or item['parent_pid'] < 1 or item['parent_pid'] == item['pid']))
                    or ((item['parent_pid'] is None) != (item['parent_start_ticks'] is None))
                    or (item['parent_start_ticks'] is not None and
                        (type(item['parent_start_ticks']) is not int or item['parent_start_ticks'] < 1))
                    or any(not isinstance(item[key], str) or not item[key] for key in ('boot_id', 'pid_namespace', 'container_id'))
                    or item['pid'] in result):
                raise SupervisorEvidenceError(label + ' identity invalid or duplicated')
            result[item['pid']] = item
        return result
    expected = index(owned, 'owned process')
    current = index(observed, 'observed process')
    scopes = {(item['boot_id'], item['pid_namespace']) for item in (*owned, *observed)}
    if len(scopes) != 1:
        raise SupervisorEvidenceError('process snapshots must use one boot and PID namespace')
    for rows in (expected, current):
        for item in rows.values():
            parent = rows.get(item['parent_pid'])
            if parent is not None and item['parent_start_ticks'] != parent['start_ticks']:
                raise SupervisorEvidenceError('parent process identity mismatch')
    depths = {}
    def depth(pid, visiting):
        if pid in depths:
            return depths[pid]
        if pid in visiting:
            raise SupervisorEvidenceError('owned process parent cycle')
        visiting.add(pid)
        parent = expected[pid]['parent_pid']
        value = 1 + depth(parent, visiting) if parent in expected else 0
        visiting.remove(pid)
        depths[pid] = value
        return value
    for pid in expected:
        depth(pid, set())
    conflicts = []
    exited = []
    for pid, item in expected.items():
        live = current.get(pid)
        if live is None:
            exited.append(pid)
        elif live != item:
            conflicts.append(pid)
    descendants = set(expected)
    while True:
        expanded = descendants | {pid for pid, item in current.items() if item['parent_pid'] in descendants}
        if expanded == descendants:
            break
        descendants = expanded
    unknown = sorted(pid for pid in descendants if pid in current and pid not in expected)
    targets = [] if conflicts or unknown else [dict(expected[pid]) for pid in
              sorted((pid for pid in expected if pid in current), key=lambda value: (-depths[value], value))]
    return {'status': 'diagnostic_only', 'tier': tier, 'targets': targets, 'exited_pids': sorted(exited),
            'identity_conflicts': sorted(conflicts), 'unverified_descendants': unknown,
            'lifecycle_coverage': 'not_established', 'signals_sent': False, 'dispatch_ready': False}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--package', type=Path, required=True)
    parser.add_argument('--slot-id', required=True)
    parser.parse_args(argv)
    raise RuntimeError('M05 supervisor dispatch is not yet implemented')


if __name__ == '__main__':
    main()
