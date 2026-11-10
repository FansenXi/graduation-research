"""Replay CV at each audited guard state and locate proposal-driven divergence."""
import argparse
from dataclasses import asdict
import datetime
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT/'tools'))
from compare_audited_motion import load
from verify_numbers import assert_payload


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def target(plan):
    return next(o['candidate']['target_speed_mps'] for o in plan['options'] if o['candidate']['name'] == plan['selected'])


def main():
    parser = argparse.ArgumentParser()
    for name in ['run', 'audit', 'reference-run', 'reference-audit', 'comparison', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args()
    comparison = read(args.comparison)
    assert comparison['status'] == 'passed' and comparison['run_id'] == args.run.name
    assert comparison['reference_run_id'] == args.reference_run.name
    assert comparison['audit_sha256'] == [sha(args.audit), sha(args.reference_audit)]
    protocol, cases = load(args.run, args.audit, 'mlp_conditional_cv_fallback')
    _, references = load(args.reference_run, args.reference_audit, 'cv')
    assert len(cases) == comparison['pairs'] == 4
    frozen = read(args.run/'source_sha256.json')
    for name, value in frozen.items(): assert sha(args.run/'source'/name) == value
    sys.path.insert(0, str(args.run.resolve()/'source'))
    from planning import Scene, choose
    import planning
    assert Path(planning.__file__).resolve() == (args.run/'source/planning.py').resolve()
    dt = read(args.run/'config.json')['simulation_dt_s']
    records, detail, cross_checks = [], [], []
    for key, case in cases.items():
        reference = references[key]
        plans = {p['step']: p for p in case['plans']}
        ref_plans = {p['step']: p for p in reference['plans']}
        common = sorted(plans.keys() & ref_plans.keys())
        changed = [s for s in common if abs(target(plans[s])-target(ref_plans[s])) > 1e-6]
        first = None
        if changed:
            step = changed[0]; a, b = plans[step], ref_plans[step]
            assert a['scene'] == b['scene']
            assert a['selected'] == b['selected'] == 'model_proposal'
            assert a['planner_metadata']['fallback']['active']
            swaps = []
            for origin, plan in [('guard', a), ('CV', b)]:
                selected, _ = choose(Scene(**a['scene']), 'cv', protocol['planning'], plan['model_proposal_speed_mps'])
                assert selected['candidate'].name == plan['selected']
                assert abs(selected['candidate'].target_speed_mps-target(plan)) < 1e-9
                swaps.append({'proposal_from': origin, 'proposal_speed_mps': plan['model_proposal_speed_mps'],
                              'selected': selected['candidate'].name, 'target_speed_mps': selected['candidate'].target_speed_mps})
            first = {'step': step, 'time_s': step*dt, 'scene_identical': True,
                     'both_select_model_proposal': True, 'CV_scorer_proposal_replays': swaps}
        ungated_changes, active_count, query_count = [], 0, 0
        for step, plan in sorted(plans.items()):
            selected, options = choose(Scene(**plan['scene']), 'cv', protocol['planning'], plan['model_proposal_speed_mps'])
            assert_payload([asdict(o['candidate']) for o in options], [o['candidate'] for o in plan['options']])
            gate = plan['planner_metadata']['fallback']; active_count += gate['active']; query_count += 1
            if gate['active']:
                for actual, logged in zip(options, plan['options']): assert_payload(actual['cost'], logged['cost'])
            else:
                assert min(plan['options'], key=lambda o:o['cost']['total'])['candidate']['name'] == plan['selected']
            different = abs(selected['candidate'].target_speed_mps-target(plan)) > 1e-6
            row = {'episode_id': case['audit']['episode_id'], 'step': step, 'time_s': step*dt,
                   'gate_active': gate['active'], 'proposal_speed_mps': plan['model_proposal_speed_mps'],
                   'guard_selected': plan['selected'], 'guard_target_mps': target(plan),
                   'CV_selected_same_state_and_proposal': selected['candidate'].name,
                   'CV_target_same_state_and_proposal_mps': selected['candidate'].target_speed_mps,
                   'different_target': different,
                   'guard_candidate_costs': {o['candidate']['name']:o['cost'] for o in plan['options']},
                   'CV_candidate_costs': {o['candidate'].name:o['cost'] for o in options}}
            detail.append(row)
            if not gate['active'] and different: ungated_changes.append(row)
        trace = []
        for x, y in zip(case['steps'], reference['steps']):
            assert x['step'] == y['step']
            if x['time_s'] < protocol['ego_prefix_duration_s']: continue
            trace.append({'time_s':x['time_s'], 'guard_ego_s_m':x['ego_progress_m'], 'CV_ego_s_m':y['ego_progress_m'],
                          'guard_speed_mps':x['ego_speed_mps'], 'CV_speed_mps':y['ego_speed_mps'],
                          'guard_target_mps':x['ego_target_speed_mps'], 'CV_target_mps':y['ego_target_speed_mps'],
                          'guard_NPC_s_m':x['other_progress_m'], 'CV_NPC_s_m':y['other_progress_m']})
        records.append({'variant':key[3], 'controller':key[4], 'episode_ids':[case['audit']['episode_id'], reference['audit']['episode_id']],
                        'first_executed_target_difference':first, 'CV_replay_queries':query_count, 'gate_active_plans':active_count,
                        'ungated_predictor_target_differences':len(ungated_changes),
                        'first_ungated_predictor_difference':ungated_changes[0] if ungated_changes else None,
                        'trace':trace})
        cross_checks.append({'variant':key[3], 'controller':key[4],
                             'steps_sha256':[case['audit']['steps_sha256'],reference['audit']['steps_sha256']],
                             'plans_sha256':[case['audit']['plans_sha256'],reference['audit']['plans_sha256']]})
    args.out.mkdir(parents=True, exist_ok=False)
    details = args.out/'CV_replay_detail.jsonl'
    details.write_text(''.join(json.dumps(x, allow_nan=False)+'\n' for x in detail), 'utf-8')
    result = {'status':'passed', 'created_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'run_id':args.run.name, 'reference_run_id':args.reference_run.name, 'pairs':len(records),
              'scope':'Post-run same-state and same-proposal CV rescoring of all guard planning queries; recorded physical traces retained.',
              'comparison_sha256':sha(args.comparison), 'audit_sha256':[sha(args.audit),sha(args.reference_audit)],
              'CV_replay_queries':len(detail), 'detail_sha256':sha(details), 'comparisons':records,
              'inputs':cross_checks, 'frozen_run_source_sha256':frozen, 'analysis_script_sha256':sha(Path(__file__))}
    (args.out/'CV_recovery_diagnosis.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n','utf-8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    sources = args.out/'analysis_sources'; sources.mkdir()
    for name in ['compare_audited_motion.py','game_metrics.py','verify_numbers.py']:
        (sources/name).write_bytes((ROOT/'tools'/name).read_bytes())
    print(json.dumps({'status':'passed', 'pairs':len(records), 'CV_replay_queries':len(detail),
                      'ungated_target_differences':[r['ungated_predictor_target_differences'] for r in records]}))


if __name__ == '__main__': main()
