"""Check shared module contracts and replay the archived merge numerical kernel."""

import ast
from copy import deepcopy
import importlib
import json
from pathlib import Path
import runpy

from client import BATCH, read, write
from trajectory_game.contracts import MergeGeometry
from trajectory_game.merge import MergeBody, assess_merge, merge_lateral_reference, speed_reference_step

ROOT = BATCH.parents[1]
REPLAY = runpy.run_path(str(ROOT/'batches/B054_n08_actor_contract_20261103/tools/check_merge_kernel.py'))


def verify_modules():
    modules = read(ROOT/'plans/architecture/modules.json')['modules']
    for record in modules:
        module = importlib.import_module('trajectory_game.'+record['id'])
        assert set(module.__all__) == set(record['symbols']), record['id']
        tree = ast.parse((ROOT/record['path']).read_text(encoding='utf-8'), feature_version=(3, 10))
        dependencies = {n.module.split('.')[0] for n in ast.walk(tree)
                        if isinstance(n, ast.ImportFrom) and n.level and n.module}
        assert dependencies <= set(record['dependencies']), (record['id'], dependencies)
    return len(modules)


def verify_legacy_kernel():
    protocol = read(REPLAY['LEGACY']/'configs/response6.json')
    baseline = protocol['npc_policy']
    geometry = MergeGeometry(baseline['target_lateral_m']-baseline['lane_width_m'], baseline['target_lateral_m'],
                             baseline['lane_width_m'], 0., 38.)
    episodes, frames, delta = 0, 0, 0.
    for case in sorted(REPLAY['RAW'].glob('vehicle_merge_*')):
        cfg = deepcopy(baseline)
        style = protocol['npc_styles'][0]
        cfg['idm'].update(style['idm'])
        cfg['politeness'] = style['politeness']
        previous = None
        with (case/'steps.jsonl').open(encoding='utf-8') as stream:
            for line in stream:
                row = json.loads(line)
                legacy = row.get('npc_decision') or {}
                if legacy.get('policy_family') != 'independent_IDM_MOBIL':
                    continue
                observation = legacy['observation']
                own = MergeBody(**observation['own'])
                neighbors = tuple(MergeBody(**v) for v in observation['neighbors'])
                actual = assess_merge(own, neighbors, geometry, cfg)
                delta = max(delta, REPLAY['compare'](actual, legacy['assessment'], (case.name, row['step'])))
                ref = legacy['speed_reference']
                previous = speed_reference_step(own.speed_mps, ref['IDM_acceleration_mps2'], .05,
                                                cfg['idm']['desired_speed_mps'], cfg['reference_maximum_braking_mps2'],
                                                cfg['reference_braking_preview_s'], previous)
                delta = max(delta, REPLAY['compare'](previous, ref['reference_after_mps'], (case.name, row['step'], 'reference')))
                frames += 1
        episodes += 1
    assert episodes == 6 and frames == 1700
    assert merge_lateral_reference(0., 2., -3.5, 0., 10.) == (-3.5, 0.)
    assert merge_lateral_reference(12., 2., -3.5, 0., 10.) == (0., 0.)
    return {'episodes': episodes, 'frames': frames, 'max_numeric_difference': delta}


def main():
    result = {'status': 'passed', 'module_checks': verify_modules(), 'legacy_kernel': verify_legacy_kernel()}
    out = BATCH/'results'
    out.mkdir(exist_ok=True)
    write(out/'preflight.json', result)
    print(json.dumps(result))


if __name__ == '__main__':
    main()
