"""Replay actual feedback and verify deadline/late-arrival/safety accounting."""
from dataclasses import replace
from hashlib import sha256
import json
from pathlib import Path
import sys
from types import SimpleNamespace

BATCH=Path(__file__).resolve().parent;ROOT=BATCH.parents[1];sys.path.insert(0,str(ROOT/'src'))
from trajectory_game.configuration import load_run_spec
from trajectory_game.contracts import ActorState
from trajectory_game.evaluation import TaskEvaluator


def world(row):
    r=row['world_frame']
    return SimpleNamespace(frame=r['frame'],episode_id=r['episode_id'],
        actors={k:ActorState(**v) for k,v in r['actors'].items()},contact_events=tuple(SimpleNamespace(**v) for v in r['contact_events']))


def main():
    cases={};spec=None;initial=None
    for name in ['continue_3','stop_resume','creep_resume']:
        folder=BATCH/'runs/vehicle_branches_v1/raw/cases'/name/name;spec=load_run_spec(folder/'resolved_run_spec.json')
        rows=[json.loads(line) for line in (folder/'steps.jsonl').read_bytes().splitlines()]
        evaluator=TaskEvaluator(spec.clock,dict(spec.evaluation,architecture_id=spec.architecture_id));evaluator.reset(spec.scene)
        late_old=[];new_events=[];cutoff=None
        for row in rows:
            state=world(row);actual=evaluator.update(state,{})
            if actual.joint_status!='running' and cutoff is None:cutoff=state.frame
            new_events.extend(actual.goal_events)
            if state.frame>spec.scene.timeout_frames:late_old.extend(row['task_result']['goal_events'])
            assert actual.joint_status==row['task_result']['joint_status']
        assert all(e['frame']<=cutoff for e in new_events)
        assert evaluator.reason=='timeout' and evaluator.complete=={'ego'}
        cases[name]={'outcome_unchanged':True,'terminal_frame':cutoff,'new_goal_event_frames':[e['frame'] for e in new_events],
            'late_recorded_events_excluded':late_old,'final_status':dict(actual.per_actor_status),'steps_sha256':sha256((folder/'steps.jsonl').read_bytes()).hexdigest()}
        initial=world(rows[0])
    tiny=replace(spec.scene,timeout_frames=1);settings=dict(spec.evaluation,architecture_id=spec.architecture_id)
    at_goal={}
    for a in tiny.actors:
        old=initial.actors[a.actor_id];s,l=a.task.final_goal.region['center_sl_m'];s+=3. if a.role=='ego' else 0.
        ds,dl=s-old.position_sl_m[0],l-old.position_sl_m[1]
        at_goal[a.actor_id]=replace(old,position_sl_m=(s,l),velocity_sl_m=(0.,0.),box_vertices_sl_m=tuple((x+ds,y+dl) for x,y in old.box_vertices_sl_m))
    evaluator=TaskEvaluator(spec.clock,settings);evaluator.reset(tiny)
    for frame in [0,1]:result=evaluator.update(SimpleNamespace(frame=frame,episode_id='boundary',actors=at_goal,contact_events=()),{})
    assert result.joint_status=='complete' and set(result.per_actor_status.values())=={'complete'}
    evaluator=TaskEvaluator(spec.clock,settings);evaluator.reset(tiny)
    for frame in [0,1]:evaluator.update(SimpleNamespace(frame=frame,episode_id='boundary',actors=initial.actors,contact_events=()),{})
    counts=dict(evaluator.counts);result=evaluator.update(SimpleNamespace(frame=2,episode_id='boundary',actors=at_goal,contact_events=()),{})
    assert result.joint_status=='timeout' and not result.goal_events and evaluator.counts==counts
    assert set(result.per_actor_status.values())=={'terminated'}
    result=evaluator.update(SimpleNamespace(frame=3,episode_id='boundary',actors=at_goal,contact_events=(SimpleNamespace(event_kind='contact'),)),{})
    assert result.joint_status=='contact' and not result.goal_events
    payload={'status':'passed','cases':cases,'deadline_completion_priority':True,'late_goal_excluded':True,'tail_contact_preserved':True,
        'evaluation_source_sha256':sha256((ROOT/'src/trajectory_game/evaluation.py').read_bytes()).hexdigest()}
    (BATCH/'records/terminal_cpu.json').write_text(json.dumps(payload,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({'status':'passed','physical_replays':len(cases),'boundary_checks':3}))


if __name__=='__main__':main()
