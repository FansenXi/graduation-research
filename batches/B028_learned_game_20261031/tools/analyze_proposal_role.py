"""Count model-proposal choices and exact fixed-cost subset decisions in audited logs."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT/'tools'))
from game_metrics import risk


def read(path):
    return json.loads(path.read_text(encoding='utf8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lines(path):
    return [json.loads(x) for x in path.read_text(encoding='utf8').splitlines()]


def main():
    parser = argparse.ArgumentParser()
    for name in ['run', 'audit', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args(); audit = read(args.audit)
    assert audit['status'] == 'passed' and audit['run_id'] == args.run.name
    assert audit['run_fully_audited'] and audit['scope'] == 'complete_registered_run'
    cfg = read(args.run/'config.json'); assert len(audit['episodes']) == cfg['baseline_protocol']['expected_episodes']
    cases, details, inputs = [], [], {}
    for entry in audit['episodes']:
        folder = args.run/entry['episode_id']; summary = read(folder/'summary.json')
        assert sha(folder/'steps.jsonl') == entry['steps_sha256'] and sha(folder/'plans.jsonl') == entry['plans_sha256']
        rows, plans = lines(folder/'steps.jsonl'), lines(folder/'plans.jsonl')
        cutoff = next((r['time_s'] for r in rows if risk(r)), math.inf)
        if summary['both_goals_time_s'] is not None:
            cutoff = min(cutoff, summary['both_goals_time_s'])
        records = []
        for plan in plans:
            if plan['step']*cfg['simulation_dt_s'] >= cutoff:
                continue
            options = plan['options']; assert [o['candidate']['name'] for o in options] == ['cruise', 'slow', 'wait', 'model_proposal']
            selected = min(options, key=lambda o: o['cost']['total']); assert selected['candidate']['name'] == plan['selected']
            subset = min(options[:3], key=lambda o: o['cost']['total'])
            target = selected['candidate']['target_speed_mps']; alternative = subset['candidate']['target_speed_mps']
            record = {'episode_id': entry['episode_id'], 'step': plan['step'], 'time_s': plan['step']*cfg['simulation_dt_s'],
                      'selected': plan['selected'], 'model_proposal_mps': plan['model_proposal_speed_mps'],
                      'selected_target_mps': target, 'without_model_candidate_selected': subset['candidate']['name'],
                      'without_model_candidate_target_mps': alternative,
                      'target_changes_on_subset': abs(target-alternative) > 1e-6,
                      'cost_difference_subset_minus_selected': subset['cost']['total']-selected['cost']['total']}
            records.append(record); details.append(record)
        cases.append({'episode_id': entry['episode_id'], 'method': entry['method'], 'variant': entry['initial_variant'],
                      'controller': entry['post_handoff_controller'], 'status': summary['status'],
                      'task_pre_risk_queries': len(records),
                      'model_proposal_selected_queries': sum(x['selected'] == 'model_proposal' for x in records),
                      'target_changes_without_model_candidate': sum(x['target_changes_on_subset'] for x in records),
                      'first_target_change_without_model_candidate': next((x for x in records if x['target_changes_on_subset']), None)})
        inputs[entry['episode_id']] = {'steps': entry['steps_sha256'], 'plans': entry['plans_sha256']}
    aggregates = [{'method': method, 'cases': sum(c['method'] == method for c in cases),
                   **{field: sum(c[field] for c in cases if c['method'] == method)
                      for field in ['task_pre_risk_queries', 'model_proposal_selected_queries', 'target_changes_without_model_candidate']}}
                  for method in cfg['baseline_protocol']['methods']]
    args.out.mkdir(parents=True, exist_ok=False); path = args.out/'proposal_role_detail.jsonl'
    path.write_text(''.join(json.dumps(x, allow_nan=False)+'\n' for x in details), encoding='utf8')
    result = {'status': 'passed', 'run_id': args.run.name, 'scope': 'audited_task_queries_before_risk_and_both_goals',
              'analysis': 'Retain logged predictions and costs, remove only the fourth model-proposal candidate, and repeat the same minimum-cost choice',
              'cases': cases, 'method_summaries': aggregates, 'input_sha256': inputs,
              'audit_sha256': sha(args.audit), 'detail_sha256': sha(path), 'analysis_source_sha256': sha(Path(__file__)),
              'risk_source_sha256': sha(ROOT/'tools/game_metrics.py')}
    (args.out/'proposal_role.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', encoding='utf8')
    print(json.dumps({'status': 'passed', 'cases': len(cases), 'methods': aggregates}))


if __name__ == '__main__':
    main()
