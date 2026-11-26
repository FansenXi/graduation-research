"""Check checkpoint latching, tail timing and observed legacy goal controls."""
from pathlib import Path
import ast
import hashlib
import json
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1];sys.path.insert(0,str(batch))
from goals import GoalSpec,Checkpoint


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    run=root/'batches/B002_methods_20261030/records/raw/method_comparison27_v1';checked=0;control_checks=0;inputs=[]
    for summary in read(run/'pilot_summary.json')['episodes']:
        folder=run/summary['episode_id'];tracker=Checkpoint(GoalSpec('legacy_checkpoint_brake',40.,75.,0.))
        for line in (folder/'steps.jsonl').read_text('utf-8').splitlines():
            row=json.loads(line);other=summary['other_goal_time_s']
            tracker.update(row['time_s'],row['ego_progress_m'],other if other is not None and row['time_s']>=other else None)
            if tracker.brake_reason() is not None:
                assert row['ego_control']=={'steer':0.,'throttle':0.,'brake':1.};control_checks+=1
            checked+=1
        assert tracker.ego_goal_time_s==summary['ego_goal_time_s']
        assert tracker.ready()==(summary['status']=='completed')
        inputs.append({'episode_id':summary['episode_id'],'steps_sha256':sha(folder/'steps.jsonl')})
    passed=Checkpoint(GoalSpec('pass_through',40.,75.,2.))
    passed.update(0.,39.,None);assert not passed.ready() and passed.brake_reason() is None
    passed.update(.05,40.1,None);assert passed.ego_goal_time_s==.05 and passed.brake_reason() is None
    passed.update(.1,39.99,.1);assert passed.ego_goal_time_s==.05 and passed.both_goals_time_s==.1
    passed.update(2.05,74.,.1);assert not passed.ready() and passed.brake_reason() is None
    passed.update(2.1,75.01,.1);assert passed.ready() and passed.brake_reason()=='route_exit_boundary'
    passed.update(2.15,74.99,.1);assert passed.brake_reason()=='route_exit_boundary'
    rejected=0
    for operation in [lambda:GoalSpec('unknown',40.,75.,2.),lambda:GoalSpec('pass_through',40.,35.,2.),
        lambda:passed.update(2.15,75.,.1),lambda:passed.update(3.,75.,4.)]:
        try:operation()
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid goal state accepted')
    tree=ast.parse((batch/'method_loop.py').read_text('utf-8'))
    loop=next(n for n in ast.walk(tree) if isinstance(n,ast.For) and isinstance(n.target,ast.Name) and n.target.id=='step')
    collision_index=next(i for i,n in enumerate(loop.body) if isinstance(n,ast.If) and ast.unparse(n.test)=="events['ego'] or events['other']")
    ready_index=next(i for i,n in enumerate(loop.body) if isinstance(n,ast.If) and ast.unparse(n.test)=='goal.ready()')
    assert collision_index<ready_index
    result={'status':'passed','source_run':run.name,'observed_frames':checked,'legacy_goal_control_checks':control_checks,
        'checks':['recorded crossing time reproduced','legacy goal braking reproduced','passage continues until route exit',
            'checkpoint and exit latch across small backwards motion','tail measured after the later goal','same-step collision precedes success in the harness'],
        'invalid_state_rejections':rejected,'inputs':inputs,
        'source_sha256':{p.relative_to(root).as_posix():sha(p) for p in [Path(__file__),batch/'goals.py',batch/'method_loop.py']}}
    (batch/'records/goal_checks.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ['inputs','source_sha256']},ensure_ascii=False))


if __name__=='__main__':main()
