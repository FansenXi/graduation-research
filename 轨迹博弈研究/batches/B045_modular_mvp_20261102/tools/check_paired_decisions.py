"""Paired decisions with one preference or the past evidence changed."""
from collections.abc import Mapping
from dataclasses import fields, is_dataclass, replace
import hashlib
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BATCH = ROOT / 'batches/B045_modular_mvp_20261102'
fixture_path = Path(__file__).with_name('check_cpu_behavior.py')
module_spec = importlib.util.spec_from_file_location('cpu_fixtures', fixture_path)
fixture = importlib.util.module_from_spec(module_spec)
module_spec.loader.exec_module(fixture)


def payload(value):
    if is_dataclass(value):
        return {f.name: payload(getattr(value, f.name)) for f in fields(value)}
    if isinstance(value, Mapping):
        return {k: payload(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [payload(v) for v in value]
    return value


def digest(value):
    return hashlib.sha256(json.dumps(payload(value), sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def decision_record(decision):
    return {'intent': payload(decision.proposed_intent), 'scores': payload(decision.scores),
            'response_sha256': digest(decision.responses)}


def main():
    ctx = fixture.context(position=(17.5, 2.4), velocity=(0., 0.),
                          other=fixture.state(fixture.EGO, (11., 0.), (2., 0.)), frame=20)
    preferences = [replace(fixture.PED.preferences, waiting_weight=w) for w in (0., 3.)]
    preference_decisions = [fixture.policy().decide(replace(ctx, preferences=p)) for p in preferences]
    assert [d.proposed_intent.action for d in preference_decisions] == ['WAIT', 'RETREAT']
    assert preference_decisions[0].responses == preference_decisions[1].responses
    for first, second in zip(preference_decisions[0].scores, preference_decisions[1].scores):
        assert (first.candidate_id, first.feasible, first.progress_cost, first.risk_cost,
                first.effort_cost, first.switch_cost) == (
                    second.candidate_id, second.feasible, second.progress_cost, second.risk_cost,
                    second.effort_cost, second.switch_cost)

    histories = []
    history_decisions = []
    for name, position, speed in [('braking', 8., 4.), ('accelerating', 9.75, .5)]:
        previous = fixture.observation(ctx.own_feedback.own_state,
                                       fixture.state(fixture.EGO, (position, 0.), (speed, 0.)), 0)
        tracker = fixture.BeliefTracker(fixture.CLOCK)
        tracker.reset(fixture.PED.actor_id, fixture.PED.belief)
        tracker.update(previous, 0)
        belief = tracker.update(ctx.observation, 20)
        decision = fixture.policy().decide(replace(ctx, belief=belief))
        history_decisions.append(decision)
        histories.append({'name': name, 'previous_observation': payload(previous),
                          'latest_observation_sha256': digest(ctx.observation),
                          'belief': payload(belief), 'decision': decision_record(decision)})
    assert [d.proposed_intent.action for d in history_decisions] == ['PROCEED', 'WAIT']
    assert histories[0]['belief']['hypothesis_probabilities']['YIELD'] > .99
    assert histories[1]['belief']['hypothesis_probabilities']['RESUME'] > .99
    # Beliefs reweight the same hypothetical trajectories at the same current state.
    for first, second in zip(history_decisions[0].responses.branches, history_decisions[1].responses.branches):
        assert first.trajectory == second.trajectory
    result = {'status': 'passed', 'checks': ['P01_private_waiting_cost', 'P02_past_evidence'],
              'scope': 'synthetic_controlled_decisions', 'GPU_experiments': 0,
              'shared_latest_observation': payload(ctx.observation),
              'shared_preferences': payload(fixture.PED.preferences),
              'P01': [{'preferences': payload(p), 'decision': decision_record(d)}
                      for p, d in zip(preferences, preference_decisions)],
              'P02': histories,
              'fixture_sha256': hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
              'source_sha256': {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                                for p in sorted((ROOT / 'src/trajectory_game').glob('*.py'))}}
    (BATCH / 'results/paired_decisions.json').write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'status': 'passed', 'checks': result['checks'],
                      'preference_actions': ['WAIT', 'RETREAT'],
                      'history_actions': ['PROCEED', 'WAIT']}))


if __name__ == '__main__':
    main()
