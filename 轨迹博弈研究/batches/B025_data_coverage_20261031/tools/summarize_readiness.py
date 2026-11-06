"""Separate physical repetition, condition coverage and actual intervention evidence."""
from collections import Counter
import argparse
import hashlib
import json
from pathlib import Path

BATCH = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--coverage', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(); path = args.coverage; corpus = json.loads(path.read_text('utf-8')); assert corpus['status'] == 'passed'
    examples = [entry for entry in corpus['episodes_detail'] if entry['kind'] == 'single_rule_response']
    signatures = {entry['normalized_motion_signature'] for entry in examples}; assert None not in signatures
    responsive = [g for g in corpus['paired_scripted_action_groups'] if g['condition'] == 'responsive']
    witnesses = [w for group in corpus['paired_scripted_action_groups'] for w in group['witnesses']]
    assert all(w['common_state_at_first_target_difference_within_1mm_and_1mmps'] for w in witnesses)
    counts = Counter(str(entry['condition']) for entry in examples)
    result = {'status': 'passed', 'source_sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
              'single_response_episodes': len(examples), 'single_response_unique_full_motion_traces': len(signatures),
              'single_response_duplicate_episode_surplus': len(examples) - len(signatures), 'condition_counts': dict(counts),
              'episodes_with_precommit_positive_windows': sum(e['precommit_positive_anchors'] > 0 for e in examples),
              'episodes_with_precommit_negative_windows': sum(e['precommit_negative_anchors'] > 0 for e in examples),
              'responsive_intervention_groups': [{'family': g['family'], 'actions': g['actions'], 'raw_episodes': g['raw_episodes']} for g in responsive],
              'single_NPC_responsive_intervention_groups': sum(g['family'] in ['vehicle_merge', 'pedestrian_cross', 'bicycle_cross'] for g in responsive),
              'multiple_NPC_responsive_intervention_groups': sum('mix' in g['family'] for g in responsive),
              'paired_first_action_common_state_witnesses': len(witnesses),
              'responsive_seed_counts': dict(Counter(str(e['seed']) for e in examples if e['condition'] == 'responsive')),
              'analysis_script_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    out = args.out
    with out.open('x', encoding='utf-8') as file: file.write(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result))


if __name__ == '__main__': main()
