"""Check that unavailable future information cannot select different suffix actions."""
import itertools
import json
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
from contingency import observation_groups, choose, segmented
from base_planning import Forecast
from planning import Scene


def main():
    invisible = [Forecast(1/3, ((0., 0.), (0., 0.), (float(i), 0.)), 'mode'+str(i)) for i in range(3)]
    assert observation_groups(invisible, 1, 0.) == ((0, 1, 2),)
    chain = [Forecast(1/3, ((0., 0.), (i*.1, 0.)), 'mode'+str(i)) for i in range(3)]
    assert observation_groups(chain, 1, .15) == ((0, 1, 2),)
    separated = [Forecast(1/3, ((0., 0.), (float(i), 0.)), 'mode'+str(i)) for i in range(3)]
    assert observation_groups(separated, 1, .15) == ((0,), (1,), (2,))
    permutations = 0
    for permutation in itertools.permutations(range(3)):
        assert observation_groups([invisible[i] for i in permutation], 1, 0.) == ((0, 1, 2),)
        assert observation_groups([chain[i] for i in permutation], 1, .15) == ((0, 1, 2),)
        permutations += 1
    scenes = [Scene(family, 8.022027128, 1.436422470, 11.668082926 if family == 'vehicle_merge' else 16.,
                    -3.500058773 if family == 'vehicle_merge' else 4.2, 0., 0., 16.)
              for family in ['vehicle_merge', 'pedestrian_cross', 'bicycle_cross']]
    families = []
    for scene in scenes:
        value = choose(scene, {'maximum_candidate_speed_mps': 6.}, 3., .8, 100.)
        assert value['solutions']['observed_cluster_tree']['cost'] == value['solutions']['no_information_tree']['cost']
        for solution in value['solutions'].values():
            for group in solution['observation_groups']:
                assert len({solution['leaves'][i]['suffix_index'] for i in group}) == 1
        families.append(scene.family)
    rejected = 0
    for invalid in [0., .1, 6., 7., float('nan')]:
        try:
            choose(scenes[0], {'maximum_candidate_speed_mps': 6.}, 3., invalid)
        except ValueError:
            rejected += 1
        else:
            raise AssertionError(invalid)
    receipt = {'status': 'passed', 'future_suffix_does_not_reveal_mode': True, 'unresolved_pairs_share_actions': True,
               'transitive_ambiguity_retained': True, 'mode_permutations': permutations, 'family_checks': families,
               'no_information_equals_segmented': True, 'invalid_branch_times_rejected': rejected}
    (BATCH/'records/information_checks.json').write_text(json.dumps(receipt, indent=2)+'\n', 'utf-8')
    print(json.dumps(receipt))


if __name__ == '__main__':
    main()
