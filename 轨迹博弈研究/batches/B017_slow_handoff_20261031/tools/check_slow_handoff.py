"""Check a slower common approach and the separate actual participant gate."""
from pathlib import Path
import hashlib
import json
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT / 'src')]
from handoff import Handoff, participant_settings
from planning import Scene, choose
from trajectory_game.response_rules import parameters, Participant, Observation


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    path = BATCH / 'configs/pilot3.json'
    protocol = json.loads(path.read_text('utf-8'))
    lineage = json.loads((BATCH / 'records/source_lineage.json').read_text('utf-8'))
    for name, digest in lineage['byte_identical_runtime_files'].items():
        source = ROOT / 'src' / name if name.startswith('trajectory_game/') else BATCH / name
        assert sha(source) == digest
    assert protocol['methods'] == ['cv', 'response', 'response_unconditioned']
    assert protocol['seeds'] == [97] and protocol['expected_episodes'] == 3
    h = Handoff.from_protocol(protocol, .05)
    assert h.frame == 140 and h.target_speed_mps == 1.8
    for step in range(200):
        assert h.uses_prefix(step) == (step < 140)
        assert h.should_plan(step, 4) == (step >= 140 and (step - 140) % 4 == 0)
    settings = participant_settings(parameters('vehicle_merge', 97), protocol['npc_parameter_overrides'])
    npc = Participant('vehicle_merge', 'responsive', 16., settings)
    observations = 0
    for step in range(150):
        decision = npc.decide(Observation(step * .05, 0., 0., 11.686, -3.5, 0.))
        assert not npc.committed and decision.mode == 'wait'
        observations += 1
    npc.decide(Observation(7.5, 0., 0., 11.686, -3.5, 0.))
    assert npc.committed and npc.commit_time == 7.5
    scene = Scene('vehicle_merge', 8., 1.5, 11.686, -3.5, 0., 0., 16., 2.446, .918, 2.396, 1.082)
    cases = []
    for proposal in [1.5, 3., 6.]:
        choices = {}
        for method in protocol['methods']:
            selected, options = choose(scene, method, protocol['planning'], proposal)
            choices[method] = {'selected': selected['candidate'].name, 'target_mps': selected['candidate'].target_speed_mps}
            assert len(options) == 4
        cases.append({'proposal_mps': proposal, 'choices': choices})
        assert choices['response']['target_mps'] == 0. and choices['response_unconditioned']['target_mps'] == 1.5
    result = {'status': 'passed', 'byte_identical_runtime_files': len(lineage['byte_identical_runtime_files']),
              'handoff_clock_steps': 200, 'private_gate_observations': observations,
              'screened_region_proposal_cases': cases, 'protocol_sha256': sha(path), 'analysis_script_sha256': sha(Path(__file__))}
    (BATCH / 'records/slow_handoff_checks.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
