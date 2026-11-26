"""Verify executable module boundaries and pre-simulation configuration checks."""
from pathlib import Path
from dataclasses import replace,FrozenInstanceError
import ast,importlib,json,sys,tempfile

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'src'))
from trajectory_game.configuration import load_run_spec,assemble
from trajectory_game.contracts import SimulatorPort,BehaviorPolicyPort,ClockSpec,DecisionContext

def main():
    manifest=json.loads((ROOT/'plans/architecture/modules.json').read_text('utf-8'));results=[]
    def check(name,passed):results.append({'name':name,'passed':bool(passed)})
    for record in manifest['modules']:
        module=importlib.import_module('trajectory_game.'+record['id'])
        check('public_symbols:'+record['id'],set(module.__all__)==set(record['symbols']) and all(hasattr(module,s) for s in record['symbols']))
        tree=ast.parse((ROOT/record['path']).read_text('utf-8'))
        dependencies={n.module.split('.')[0] for n in ast.walk(tree) if isinstance(n,ast.ImportFrom) and n.level and n.module}
        check('dependencies:'+record['id'],dependencies<=set(record['dependencies']))
    source=json.loads((ROOT/'plans/architecture/run_spec.example.json').read_text('utf-8'))
    with tempfile.TemporaryDirectory(prefix='trajectory_framework_') as scratch:
        scratch=Path(scratch);path=scratch/'run.json';path.write_text(json.dumps(source),encoding='utf-8')
        spec=load_run_spec(path);one=replace(spec,resources=dict(spec.resources,output=str(scratch/'episode')))
        components=assemble(one)
        check('simulator_port',isinstance(components.simulator,SimulatorPort))
        check('participant_assembly',set(components.participants)=={'ego','ped_01'} and isinstance(components.participants['ped_01'].policy,BehaviorPolicyPort))
        check('assembly_has_no_world_or_output_side_effect',components.simulator.closed and not(scratch/'episode').exists())
        immutable=False
        try:spec.scene.actors[1].task.final_goal.region['radius_m']=999
        except TypeError:immutable=True
        check('nested_configuration_immutable',immutable)
        mutations={
            'unknown_architecture':lambda d:d.update(architecture_id='unknown'),
            'invalid_clock':lambda d:d['clock'].update(control_application_lag_frames=2),
            'unknown_field':lambda d:d['scene']['actors'][1].update(undocumented=True),
            'invalid_goal_owner':lambda d:d['scene']['actors'][1]['task']['final_goal'].update(owner_actor_id='ego'),
            'unknown_policy':lambda d:d['scene']['actors'][1]['behavior'].update(kind='not_registered'),
            'belief_not_normalized':lambda d:d['scene']['actors'][1]['belief'].update(initial_probabilities=[1.,1.,1.]),
            'invalid_feature_window':lambda d:d['scene']['actors'][1]['feature_spec'].update(fit_window_frames=21),
            'zero_delay':lambda d:d['scene']['actors'][1]['reaction_delay'].update(frames=0),
            'unimplemented_backend':lambda d:d['resources'].update(backend='carla'),
            'ego_gap':lambda d:d['scene']['actors'][0]['ego_segments'][1].update(from_frame=41)}
        for name,mutation in mutations.items():
            altered=json.loads(json.dumps(source));mutation(altered);path.write_text(json.dumps(altered),encoding='utf-8');rejected=False
            try:load_run_spec(path)
            except (ValueError,TypeError,KeyError):rejected=True
            check('reject_before_simulation:'+name,rejected)
    check('decision_input_excludes_world',not(set(DecisionContext.__dataclass_fields__)&{'world','simulator','scene','other_private'}))
    check('import_does_not_load_carla','carla' not in sys.modules)
    receipt={'status':'passed' if all(r['passed'] for r in results) else 'failed','architecture_id':manifest['architecture_id'],'scope':'N04_module_interfaces_assembly_and_preflight','checks':results,'GPU_experiments':0}
    output=ROOT/'batches/B045_modular_mvp_20261102/results/framework_check.json';output.parent.mkdir(parents=True,exist_ok=True);output.write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({'status':receipt['status'],'checks':len(results),'failed':[r['name'] for r in results if not r['passed']]}))
    if receipt['status']!='passed':raise SystemExit(1)

if __name__=='__main__':main()
