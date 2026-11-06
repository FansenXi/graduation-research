"""Summarize candidate support strata and associate the recorded case inspections."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
from calibrate_event_features import digest, save


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('support-results', 'inspections', 'rules', 'config', 'output'):
        parser.add_argument('--' + arg, type=Path, required=True)
    args = parser.parse_args()
    summary = json.loads((args.support_results / 'summary.json').read_text())
    if summary['status'] != 'COMPLETE' or not summary['accounting_matches'] or summary['held_out_caches_opened']:
        raise ValueError('Complete calibration-only support measurements required')
    rules, config = json.loads(args.rules.read_text()), json.loads(args.config.read_text())
    inspections = {e['event_id']: e for e in json.loads(args.inspections.read_text())['records']}
    counts, sensitivity, selected = defaultdict(Counter), defaultdict(Counter), []
    for line in (args.support_results / 'events.jsonl').open():
        event = json.loads(line)
        kind, support = event['event_type'], event['motion_support']
        tag = event['reference_status'] + '/' + kind
        sides = ['future'] if kind == 'start' else ['past'] if kind == 'stop' else ['past', 'future']
        complete = all(support[s]['status'] == 'MEASURED' and support[s]['covers_requested_flank'] and
                       support[s]['continuous_source'] for s in sides)
        robust = complete and all(support[s]['robust_speed_mps'] >= rules['moving_speed_lower_mps'] for s in sides)
        angle = support.get('robust_direction_angle_deg')
        robust = robust and (kind in ('start', 'stop') or (angle is not None and angle >=
                             rules['reverse_angle_lower_deg' if kind == 'reverse' else 'turn_angle_lower_deg']))
        strict = complete and not event['support_diagnostic_flags'] and robust and not event['review_flags']
        count = counts[tag]
        count['total'] += 1
        count['flanks_complete'] += complete
        count['robust_motion_agrees'] += robust
        count['diagnostic_flagged'] += bool(event['support_diagnostic_flags'])
        count['strict_geometry_stratum'] += strict
        for cut in config['step_concentration_sensitivity']:
            flagged = any(support[s]['status'] == 'MEASURED' and support[s]['largest_step_fraction'] >= cut for s in sides)
            sensitivity[tag]['largest_step_fraction_ge_' + str(cut)] += flagged
        if event['event_id'] in inspections:
            selected.append({'inspection': inspections[event['event_id']],
                'candidate_occurrence_id': event['candidate_occurrence_id'], 'motion_support': support,
                'annotation_attributes': event['annotation_attributes'],
                'support_diagnostic_flags': event['support_diagnostic_flags'],
                'original_review_flags': event['review_flags'], 'diagnostic_strict_geometry': strict})
    if {e['inspection']['event_id'] for e in selected} != set(inspections):
        raise ValueError('Reviewed cases missing from support ledger')
    if sum(c['total'] for c in counts.values()) != summary['expected_candidates']:
        raise ValueError('Support summary accounting differs')
    args.output.mkdir(parents=True, exist_ok=False)
    save(args.output / 'summary.json', {'status': 'COMPLETE', 'counts': {k: dict(v) for k, v in counts.items()},
         'step_concentration_sensitivity': {k: dict(v) for k, v in sensitivity.items()},
         'strict_geometry_definition': 'Moving flanks continuous; robust velocity supports class; original and support flags empty',
         'strict_geometry_status': 'DIAGNOSTIC_PROPOSAL_PENDING_REVIEW',
         'identity_audit': summary['identity_audit'], 'held_out_caches_opened': 0,
         'support_summary_sha256': digest(args.support_results / 'summary.json'),
         'support_ledger_sha256': digest(args.support_results / 'events.jsonl'),
         'inspection_sha256': digest(args.inspections), 'rules_sha256': digest(args.rules),
         'config_sha256': digest(args.config), 'inspection_records': len(selected)})
    save(args.output / 'review_support_join.json', {'status': 'COMPLETE', 'records': selected,
         'inspection_sha256': digest(args.inspections), 'support_summary_sha256': digest(args.support_results / 'summary.json')})
    print(json.dumps({'status': 'COMPLETE', 'counts': {k: dict(v) for k, v in counts.items()}, 'reviewed': len(selected)}))


if __name__ == '__main__':
    main()
