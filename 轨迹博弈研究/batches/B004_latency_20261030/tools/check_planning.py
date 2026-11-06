"""Verify original decisions, zero-age compensation and the isolated speed update."""
from pathlib import Path
import ast
import hashlib
import json
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1];sys.path.insert(0,str(batch))
import planning
import base_planning as base


def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    run=root/'batches/B002_methods_20261030/records/raw/method_comparison27_v1'
    assert sha(batch/'base_planning.py')==sha(run/'source/planning.py')
    config=json.loads((run/'config.json').read_text('utf-8'))['baseline_protocol']['planning']
    checked=0;compensated=0
    for file in sorted(run.glob('*/plans.jsonl')):
        for line in file.read_text('utf-8').splitlines():
            record=json.loads(line);scene=planning.Scene(**record['scene']);method=record['method'];proposal=record['model_proposal_speed_mps']
            original=base.choose(scene,method,config,proposal)
            selected,options=planning.choose(scene,method,config,proposal)
            assert selected['candidate']==original[0]['candidate'] and selected['cost']==original[0]['cost']
            assert options==original[1]
            aligned,aligned_options=planning.choose(scene,method+'_compensated',config,proposal)
            assert aligned_options==options and aligned['candidate']==selected['candidate']
            delayed=planning.Scene(**record['scene'],other_observation_age_s=.5)
            predicted,predicted_options=planning.choose(delayed,method+'_compensated',config,proposal)
            meta=predicted['metadata']['effective_scene']
            assert meta['other_s_m']==delayed.other_s_m+delayed.other_v_s_mps*.5
            assert meta['other_lateral_m']==delayed.other_lateral_m+delayed.other_v_lateral_mps*.5
            expected_y=meta['other_lateral_m']
            if method=='cv':expected_y=min(0.,max(-3.5,expected_y)) if scene.family=='vehicle_merge' else max(-4.2,expected_y)
            assert predicted_options[0]['forecasts'][0].states[0]==(meta['other_s_m'],expected_y)
            compensated+=1;checked+=1
    cfg={**base.DEFAULTS};stopped=planning.Scene('vehicle_merge',0.,1.,20.,0.,0.,0.,18.)
    candidate=base.candidates(stopped,cfg)[0]
    forecasts=planning.observed_axis_response(stopped,candidate,cfg)
    assert len(forecasts)==3 and sum(f.weight for f in forecasts)==1.
    assert all(all(s==20. for s,y in f.states) for f in forecasts)
    for family,speed in [('pedestrian_cross',1.3),('bicycle_cross',1.9)]:
        scene=planning.Scene(family,2.,3.,22.,2.,0.,-speed,22.)
        candidate=base.candidates(scene,cfg)[0]
        old=base.response_forecast(scene,candidate,cfg);new=planning.observed_axis_response(scene,candidate,cfg)
        assert all(abs(a[1]-b[1])<1e-12 for fa,fb in zip(old,new) for a,b in zip(fa.states,fb.states))
    def control_ast(path):
        tree=ast.parse(path.read_text('utf-8'))
        return next(ast.dump(n,include_attributes=False) for n in ast.walk(tree) if isinstance(n,ast.FunctionDef) and n.name=='control')
    assert control_ast(batch/'method_loop.py')==control_ast(root/'src/trajectory_game/method_loop.py')
    result={'status':'passed','recorded_decisions':checked,'age_compensation_cases':compensated,
        'checks':['original CV and response decisions preserved','zero-age compensation identity',
            'compensation uses sampled velocity and age','three hypotheses retained','stopped-axis prediction',
            'prior-speed equivalence','physical controller AST unchanged'],
        'source_sha256':{p.relative_to(root).as_posix():sha(p) for p in [Path(__file__),batch/'planning.py',batch/'method_loop.py',batch/'base_planning.py']}}
    (batch/'records/planning_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k!='source_sha256'}))


if __name__=='__main__':main()
