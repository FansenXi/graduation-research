"""Run the frozen B100 approach calibration in one already locked CARLA service."""
import argparse
import hashlib
import json
import re
import socket
from pathlib import Path, PurePosixPath
import sys
import traceback

from trajectory_game.cli import main as run_core

BATCH = Path(__file__).resolve().parent
MANIFEST = 'configs/preapproach_calibration_manifest_v3.json'
GPU = 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def _relative(value):
    if not isinstance(value, str) or not value or '\\' in value:
        raise ValueError('invalid relative path')
    if any(part in ('', '.', '..') for part in value.split('/')):
        raise ValueError('invalid relative path')
    path = PurePosixPath(value)
    if path.is_absolute() or any(part in ('', '.', '..') for part in path.parts):
        raise ValueError('invalid relative path')
    return path


def _inside(root, relative):
    root = root.resolve(strict=True)
    path = (root / Path(*_relative(relative).parts)).resolve(strict=True)
    if not path.is_relative_to(root):
        raise ValueError('path escapes frozen source root')
    return path


def _validate(manifest, launch, source_root):
    if (manifest['schema_version'] != 'b100.preapproach_calibration_manifest.v3'
            or manifest['carla_quality'] != 'Epic' or manifest['carla_version'] != '0.9.15'
            or manifest['gpu_index'] != 4 or manifest['gpu_uuid'] != GPU
            or manifest['server'] != '10.128.131.169' or manifest['rpc_port'] != 22600
            or manifest['physics_step_ns'] != 50_000_000 or launch['baseline_protocol'] != manifest
            or launch['quality'] != 'Epic' or launch['simulation_dt_s'] != .05
            or launch.get('require_renderer_process_identity') is not True):
        raise ValueError('frozen calibration and launcher resource contract differ')
    source = manifest['runtime_source']
    mapping = source['files']
    if not isinstance(mapping, dict) or not mapping or _digest(_canonical(mapping)) != source['manifest_sha256']:
        raise ValueError('runtime source manifest digest differs')
    actual = {}
    for file in (source_root / 'trajectory_game').glob('*.py'):
        actual[file.name] = _digest(file.read_bytes())
    if actual != mapping:
        raise ValueError('deployed runtime files differ from the frozen source manifest')
    runs = manifest['runs']
    if not isinstance(runs, list) or len(runs) != 14:
        raise ValueError('calibration must contain fourteen registered runs')
    prepared, seen = [], set()
    for item in runs:
        run_id = item['run_id']
        if (not isinstance(run_id, str) or not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,79}', run_id)
                or run_id in seen or item['batch_output_relative'] != 'cases/' + run_id
                or item['audit_input_relative'] != run_id
                or item['config'] != 'configs/preapproach_calibration_v3/' + run_id + '.json'):
            raise ValueError('invalid or duplicate calibration run identity')
        seen.add(run_id)
        config = _inside(source_root, item['config'])
        raw = config.read_bytes()
        if _digest(raw) != item['config_sha256']:
            raise ValueError('calibration config digest differs: ' + run_id)
        data = json.loads(raw)
        resources = data['resources']
        actors = data['scene']['actors']
        source_binding = data['source_manifest']
        if (data['episodes'] != [{'episode_id': run_id, 'seed': item['seed']}]
                or data['carla_quality'] != 'Epic' or data['clock']['physics_step_ns'] != 50_000_000
                or data['scene']['warmup_frames'] != 0 or data['scene']['timeout_frames'] != 120
                or data['scene']['family'] != 'pedestrian_cross'
                or resources['backend'] != 'carla' or resources['server'] != '10.128.131.169'
                or resources['gpu_index'] != 4 or resources['gpu_uuid'] != GPU or resources['rpc_port'] != 22600
                or resources.get('capture_initial_actor_geometry') is not True
                or resources.get('client_container') != launch['client_container']
                or source_binding.get('runtime_source_commit') != source['commit']
                or source_binding.get('runtime_source_manifest_sha256') != source['manifest_sha256']
                or len(actors) != 2 or {actor['actor_id'] for actor in actors} != {'ego', 'ped_01'}
                or any(actor.get('behavior', {}).get('kind', 'fixed') not in ('fixed', 'rule') for actor in actors)):
            raise ValueError('calibration case differs from the frozen execution scope: ' + run_id)
        prepared.append((item, config))
    return prepared


def _write_summary(out, value):
    temp = out / 'pilot_summary.tmp'
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    temp.replace(out / 'pilot_summary.json')


def _health(port):
    with socket.socket() as sock:
        sock.settimeout(2.)
        return sock.connect_ex(('127.0.0.1', port)) == 0


def _cleanup_ok(summary, target, run_id):
    episodes = summary.get('episodes')
    if (not isinstance(episodes, list) or len(episodes) != 1
            or not isinstance(episodes[0], dict) or episodes[0].get('episode_id') != run_id):
        return False
    cleanup = episodes[0].get('artifact_manifest', {}).get('cleanup')
    if (not isinstance(cleanup, dict) or cleanup.get('errors') != []
            or not isinstance(cleanup.get('owned_actor_ids'), list)
            or not isinstance(cleanup.get('destroyed_actor_ids'), list)
            or type(cleanup.get('world_ticks_requested')) is not int or cleanup['world_ticks_requested'] != 0):
        return False
    owned, destroyed = cleanup['owned_actor_ids'], cleanup['destroyed_actor_ids']
    if (any(not isinstance(item, str) or not item.isdecimal() for item in owned + destroyed)
            or len(set(owned)) != len(owned) or len(set(destroyed)) != len(destroyed)
            or set(owned) != set(destroyed)):
        return False
    if not owned:
        fault = summary.get('fault')
        return (summary.get('status') == 'failed' and isinstance(fault, dict)
                and fault.get('stage') == 'world_reset'
                and 'spawn failed because of collision' in str(fault.get('message', '')).lower())
    try:
        record = json.loads((target / run_id / 'carla_cleanup.json').read_bytes())
        recorded = record['owned_actor_ids']
        absence = record['absence_rpc']
        confirmed = (record['status'] == 'passed' and record['requested_world_tick'] is False
                     and record['errors'] == [] and record['remaining_actor_ids'] == []
                     and isinstance(recorded, list) and all(type(item) is int and item > 0 for item in recorded)
                     and len(recorded) == len(set(recorded)) and {str(item) for item in recorded} == set(owned)
                     and isinstance(absence, dict) and set(absence) == set(owned)
                     and all(value == 'unable to destroy actor: not found' for value in absence.values()))
        if not confirmed:
            return False
        if summary.get('status') == 'passed':
            actor_ids = json.loads((target / run_id / 'carla_world.json').read_bytes())['actor_ids']
            return (isinstance(actor_ids, dict) and set(actor_ids) == {'ego', 'ped_01'}
                    and all(type(value) is int and value > 0 for value in actor_ids.values())
                    and len(set(actor_ids.values())) == 2
                    and {str(value) for value in actor_ids.values()}.issubset(set(owned)))
        return True
    except (OSError, KeyError, TypeError, ValueError):
        return False


def _run_cases(prepared, out, invoke, health, port):
    cases = out / 'cases'
    cases.mkdir(exist_ok=False)
    summary = {'schema_version': 'b100.preapproach_batch.v1', 'status': 'running',
               'total': len(prepared), 'cases': [], 'model_inference': False, 'training': False}
    _write_summary(out, summary)
    for item, config in prepared:
        run_id = item['run_id']
        target = cases / run_id
        row = {'run_id': run_id, 'config_sha256': item['config_sha256'], 'status': 'running'}
        summary['cases'].append(row)
        _write_summary(out, summary)
        try:
            code = invoke(['--config', str(config), '--out', str(target)])
            case = json.loads((target / 'pilot_summary.json').read_bytes())
            row.update(cli_exit_code=code, status=case.get('status', 'unknown'), fault=case.get('fault'))
            if not _cleanup_ok(case, target, run_id):
                raise RuntimeError('case cleanup was not confirmed')
            fault = case.get('fault')
            if (type(code) is not int or code not in (0, 1) or 'fault' not in case
                    or 'fault' not in case['episodes'][0] or case['episodes'][0]['fault'] != fault
                    or case.get('status') != ('passed' if code == 0 else 'failed')
                    or (code == 0 and fault is not None) or (code == 1 and not isinstance(fault, dict))):
                raise RuntimeError('case exit code and terminal record disagree')
            if code:
                message = str(fault.get('message', '')).lower()
                if fault.get('stage') != 'world_reset' or 'spawn failed because of collision' not in message:
                    raise RuntimeError('case failed outside the registered spawn collision condition')
            if not health(port):
                raise RuntimeError('CARLA RPC unavailable after case')
        except Exception:
            row['batch_error'] = traceback.format_exc()
            summary['status'] = 'aborted'
            summary['unattempted'] = len(prepared) - len(summary['cases'])
            _write_summary(out, summary)
            return 1
        _write_summary(out, summary)
    summary['status'] = 'completed'
    summary['unattempted'] = 0
    _write_summary(out, summary)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    launch = json.loads(args.config.read_bytes())
    manifest = json.loads((BATCH / MANIFEST).read_bytes())
    prepared = _validate(manifest, launch, BATCH)
    sys.path.insert(0, launch['carla_python'])
    return _run_cases(prepared, args.out, run_core, _health, launch['rpc_port'])


if __name__ == '__main__':
    raise SystemExit(main())
