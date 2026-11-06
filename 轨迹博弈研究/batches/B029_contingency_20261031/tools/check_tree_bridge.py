"""Check the physical planning interface against every frozen CPU query."""
from dataclasses import asdict
import hashlib
import json
import math
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT/'src')]
from contingency import choose as solve
from tree_planning import choose, Scene
from method_loop import validate
import base_planning as base


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    summary = read(BATCH/'results/cpu_v1/tree_replay.json'); source = read(BATCH/'configs/sweep_v1.json')
    provenance = read(BATCH/'results/cpu_v1/execution.json')
    assert provenance['summary_sha256'] == sha(BATCH/'results/cpu_v1/tree_replay.json')
    queries = Path(summary['detailed_queries']); assert sha(queries) == summary['detailed_queries_sha256']
    configs = {}; queries_checked = leaves_checked = wrappers = 0; signature = hashlib.sha256()
    for line in queries.read_text('utf-8').splitlines():
        record = json.loads(line); name = record['episode_id']
        if name not in configs:
            initial = ROOT/source['source_run']/name/'initial_state.json'
            assert sha(initial) == summary['input_files'][name]['initial_sha256']
            configs[name] = read(initial)['protocol']['planning']
        scene = Scene(**record['scene']); cfg = {**configs[name], 'branch_time_s': record['branch_time_s'],
                                                'observation_resolution_m': source['observation_position_resolution_m']}
        value = solve(scene, cfg, record['proposal_mps'], cfg['branch_time_s'], cfg['observation_resolution_m'], include_runtime=True)
        core = {k: v for k, v in value.items() if k != 'runtime'}
        assert json.loads(json.dumps(core)) == {k: record[k] for k in core}
        assert len(value['runtime']['segmented_options']) == 16 and len(value['runtime']['observed_tree_options']) == 4
        for option in value['runtime']['observed_tree_options']:
            tree = option['policy_tree']; prefix = option['candidate'].states
            assert len(prefix) == tree['branch_step']+1
            recomputed = []
            for index, leaf in enumerate(tree['leaves']):
                assert leaf.candidate.states[:len(prefix)] == prefix and len(leaf.candidate.states) == 31
                expected = next(x for x in base.response_forecast(scene, leaf.candidate, cfg) if x.hypothesis == leaf.forecast.hypothesis)
                assert expected == leaf.forecast
                single = base.cost(scene, leaf.candidate, [base.Forecast(1., expected.states, expected.hypothesis)], cfg)
                assert single['hypotheses'][0]['value'] == leaf.other_value
                assert math.isclose(single['total']-leaf.other_value, leaf.own_base, abs_tol=1e-8)
                recomputed.append((expected.weight, leaf.own_base, leaf.other_value)); leaves_checked += 1
            for group in tree['observation_groups']:
                assert len({tree['suffix_indices'][i] for i in group}) == 1
            expected_own = sum(w*b for w, b, v in recomputed); expected_other = sum(w*v for w, b, v in recomputed)
            total = expected_own+expected_other+cfg['tail_risk_weight']*max(0., max(v for w, b, v in recomputed)-expected_other)
            assert math.isclose(total, option['cost']['total'], abs_tol=1e-8)
        for method, key in [('response', None), ('segmented_response', 'segmented_openloop'), ('observed_tree', 'observed_cluster_tree')]:
            selected, options = choose(scene, method, cfg, record['proposal_mps']); wrappers += 1
            expected = core['constant_target_response'] if key is None else core['solutions'][key]
            target = expected['target_speed_mps'] if key is None else expected['root_target_speed_mps']
            assert abs(selected['candidate'].target_speed_mps-target) < 1e-8
            assert math.isclose(selected['cost']['total'], expected['cost']['total'], abs_tol=1e-8)
            payload = [{'candidate': asdict(x['candidate']), 'forecasts': [asdict(f) for f in x['forecasts']],
                        'cost': x['cost'], 'policy_tree': x.get('policy_tree')} for x in options]
            json.dumps(payload, allow_nan=False)
        signature.update(json.dumps(core, sort_keys=True).encode()); queries_checked += 1
    assert queries_checked == 2330 and wrappers == 6990 and leaves_checked == 27960
    for name in ['pilot6', 'factorial24']:
        validate(read(BATCH/f'configs/{name}.json'), .05)
    receipt = {'status': 'passed', 'frozen_CPU_queries_reproduced': queries_checked, 'selected_branch_leaves_reconstructed': leaves_checked,
               'physical_planner_wrappers_checked': wrappers, 'same_shared_root_and_objective': True,
               'complete_branch_trace_JSON': True, 'query_signature_sha256': signature.hexdigest(),
               'original_CPU_commit': provenance['resolved_source_commit'],
               'core_source_sha256': sha(BATCH/'contingency.py'), 'bridge_source_sha256': sha(BATCH/'tree_planning.py'),
               'check_source_sha256': sha(Path(__file__))}
    (BATCH/'records/tree_bridge_checks.json').write_text(json.dumps(receipt, indent=2)+'\n', 'utf-8')
    print(json.dumps(receipt))


if __name__ == '__main__':
    main()
