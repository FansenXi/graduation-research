"""Check the separation rules and the actual B070 near-distance decision."""

from hashlib import sha256
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from client import BATCH, load_scene, make_case, read, write
from trajectory_game.configuration import load_run_spec
from trajectory_game.ego_planning import _separation_checks, compare_predictions


def equal_decisions(a, b):
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(equal_decisions(a[key], b[key]) for key in a)
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(equal_decisions(x, y) for x, y in zip(a, b))
    if type(a) in (int, float) and type(b) in (int, float):
        return math.isclose(a, b, rel_tol=0., abs_tol=1e-8)
    return a == b


def gate_cases(settings):
    cases = [
        ('steady_then_clear', 'ego_crosser', [.28, .28, .31, .35, .4], None),
        ('initial_overlap', 'ego_crosser', [0., .3, .4], 'start_below_separation_floor'),
        ('gets_closer', 'ego_crosser', [.28, .26, .4], 'clearance_decreases_before_recovery'),
        ('never_clears', 'ego_crosser', [.28, .28, .3], 'recovery_deadline'),
        ('clears_too_late', 'ego_crosser', [.28]*21+[.4], 'recovery_deadline'),
        ('falls_back_after_clear', 'ego_crosser', [.28, .36, .33], 'clearance_lost_after_recovery'),
        ('creates_new_close_pair', 'ego_crosser', [.4, .3, .4], 'ordinary_clearance_violation'),
        ('third_party_close', 'merger_crosser', [.28, .4, .5], 'ordinary_clearance_violation'),
    ]
    results = {}
    for label, pair, distances, expected in cases:
        checked = _separation_checks({pair:distances}, .35, settings, 2)[pair]
        assert checked['rejection'] == expected, label
        results[label] = checked
    return results


def main():
    protocol = read(BATCH/'configs/protocol.json')
    scenario = protocol['scenarios'][0]
    frame = protocol['close_separation']['start_frame']
    base = BATCH.parent/'B070_follow_candidates_20261104'
    name = 'triad_crossing_base'
    run = base/'records/raw/follow_candidates_v1/cases'/name/name
    trace = run/'steps.jsonl'
    digest = sha256(trace.read_bytes()).hexdigest()
    assert read(run/'episode_summary.json')['artifact_manifest']['steps_sha256'] == digest
    with trace.open(encoding='utf-8') as stream:
        row = next(r for r in map(json.loads,stream) if r['world_frame']['frame'] == frame)
    observation = row['per_actor_observations']['ego']
    decisions = {}
    with TemporaryDirectory() as folder:
        config = Path(folder)/'case.json'
        for method in protocol['methods']:
            _, spec = make_case(load_scene(scenario),scenario,protocol,method,'point',{})
            write(config,spec)
            parsed = load_run_spec(config)
            context = SimpleNamespace(frame=frame,
                own_feedback=SimpleNamespace(own_state=SimpleNamespace(**row['world_frame']['actors']['ego'])),
                observation=SimpleNamespace(observed_frame=observation['observed_frame'],
                    observed_actors=[SimpleNamespace(**p) for p in observation['observed_actors']],
                    public_map=parsed.scene.public_geometry))
            ego = next(x for x in parsed.scene.actors if x.role == 'ego')
            result = compare_predictions(context,ego,parsed.clock)['conditioned']
            decisions[method['id']] = result
    archived = row['ego_evidence']['ego']['comparisons']['conditioned']
    assert equal_decisions(decisions['base'], archived), 'ordinary decision changed'
    assert decisions['base']['selected_action'] == 'stop'
    changed = decisions['separation']
    assert changed['selected_action'] == 'separate', changed['candidates']['separate']['separation_checks']
    assert all(changed['candidates'][name] == candidate for name,candidate in decisions['base']['candidates'].items())
    result = {'status':'passed','source_trace_sha256':digest,'source_frame':frame,
              'gate_cases':gate_cases(protocol['close_separation']),
              'base_selected':'stop','revised_selected':'separate',
              'separation_checks':changed['candidates']['separate']['separation_checks']}
    out = BATCH/'results/preflight.json'
    out.parent.mkdir(exist_ok=True)
    write(out,result)
    print(json.dumps(result))


if __name__ == '__main__':
    main()
