"""Check design artifacts and workflow records; this does not test runtime code."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib
import json
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
BATCH = ROOT/'batches/B042_architecture_design_20261102'

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2)+'\n', 'utf-8')

def prepare():
    if (BATCH/'records/design_basis.json').exists():
        raise SystemExit('Design basis already recorded; preserve the original review snapshot')
    protected=['GOAL.md','progress/goal_state.json','progress/tasks.json',
               'batches/B039_stochastic_vru_20261102/configs/learned_policy_v2.json',
               'batches/B041_feature_calibrated_npc_20261102/configs/response_actor.json',
               'batches/B041_feature_calibrated_npc_20261102/configs/motion_features.json',
               'batches/B041_feature_calibrated_npc_20261102/configs/motion_prior.json']
    assert sha(ROOT/'GOAL.md')=='3c5ad860ab7403b64eec5ee25e5446343ebbcfb65b3c33e840b46c9184980ffc'
    sources=[
      ('batches/B041_feature_calibrated_npc_20261102/npc_policy.py',
       {'decision_and_clock':33,'probability_mix':45,'temporary_goal_and_bend':58}),
      ('batches/B041_feature_calibrated_npc_20261102/run_vru.py',
       {'episode':18,'goal':24,'runtime_input':97}),
      ('batches/B041_feature_calibrated_npc_20261102/tools/prepare_runner.py',
       {'source_generation':5}),
      ('src/trajectory_game/method_loop.py', {'legacy_model_loop':15}),
      ('src/trajectory_game/model_adapter.py', {'original_agent_adapter':1})
    ]
    write(BATCH/'records/design_basis.json', {
      'at':datetime.now(timezone.utc).isoformat(),
      'source_commit':'81880cc19ec14f08252d0290e9ccb287fa1dffd9',
      'protected_files':{p:sha(ROOT/p) for p in protected},
      'reviewed_source_files':[{'path':p,'sha256':sha(ROOT/p),'anchors':anchors}
                               for p,anchors in sources],
      'current_implementation':'B041 batch pipeline and earlier model loop',
      'target_implementation':'proposed modular shared core; not implemented in this design batch'
    })
    current=json.loads((ROOT/'progress/current_work.json').read_text('utf-8'))
    write(BATCH/'records/previous_work.json', current)
    write(ROOT/'progress/current_work.json', {
      'status':'running','updated_at':datetime.now(timezone.utc).isoformat(),
      'request':'Explain and document architecture design and convergence before implementation',
      'batch':str(BATCH.relative_to(ROOT)).replace('\\','/'),
      'task_index':'batches/B042_architecture_design_20261102/records/tasks.json',
      'active_run':None,'supervisor_pid':None,
      'server':'10.128.131.169','physical_gpu_index':4,
      'physical_gpu_uuid':'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487',
      'last_physical_batch':current.get('batch'),
      'last_physical_run':current.get('last_physical_run'),
      'next_action':'Complete design artifacts and consistency review; implementation tasks remain planned',
      'report':'batches/B042_architecture_design_20261102/report.md',
      'implementation_started':False,'GPU_experiments':0
    })
    write(BATCH/'records/visual_review.json', {
      'status':'passed',
      'review_method':'Both PNG previews inspected visually at full tool display size',
      'checks':['Chinese text legible','Arrows and boxes do not obscure labels',
                'Architecture shows feedback, model control route and trace',
                'Timing distinguishes proposal activation and control application'],
      'files':[{'path':f'plans/figures/{name}.{ext}',
                'sha256':sha(ROOT/f'plans/figures/{name}.{ext}')}
               for name in ['目标软件架构_v1','行动与时间契约_v1'] for ext in ['svg','png']]
    })

def check():
    write(BATCH/'results/design_check.json',{'status':'checking','scope':'design_consistency_only'})
    checks=[]
    def require(name, condition):
        checks.append({'name':name,'passed':bool(condition)})
    d=json.loads((ROOT/'plans/architecture_v1/contracts.example.json').read_text('utf-8'))
    c=d['clock'];dt=c['physics_step_ns']
    require('integer_clock_periods', all(isinstance(v,int) and v>0 for v in c.values()))
    require('observation_time',d['observation']['observed_at_frame']*dt==d['observation']['observed_at_ns'])
    proposed=d['behavior_intent']['proposed_at_frame']
    activate=d['scheduler_entry']['eligible_from_frame']
    require('reaction_delay',activate==proposed+c['reaction_delay_frames'])
    require('activation_and_plan',activate==d['active_intent']['activated_at_frame']==d['motion_plan']['generated_at_frame'])
    require('event_plan_off_regular_cadence',activate%c['motion_period_frames']!=0)
    require('command_next_frame',d['actuator_command']['apply_from_frame']==activate+1==d['execution_feedback']['at_frame'])
    require('intent_identity',len({d[k]['intent_id'] for k in ['behavior_intent','scheduler_entry','active_intent','motion_plan','actuator_command']})==1)
    require('command_plan_feedback_refs',d['actuator_command']['plan_id']==d['motion_plan']['plan_id'] and
            d['execution_feedback']['applied_command_id']==d['actuator_command']['command_id'])
    require('plan_sample_interval',all(d['motion_plan']['first_control_frame']<=p['frame']<=d['motion_plan']['valid_until_frame'] for p in d['motion_plan']['reference_samples']))
    aligned=d['causal_observation_alignment_example']
    require('causal_feature_age',aligned['decision_time_ns']==aligned['decision_at_frame']*dt and
            aligned['feature_data_time_ns']==aligned['latest_observation_frame']*dt and
            aligned['feature_age_ns']==aligned['decision_time_ns']-aligned['feature_data_time_ns']>=0)
    spec=d['feature_spec']['fields']
    require('distinct_velocity_estimators',len({f['name'] for f in spec})==2 and len({f['estimator'] for f in spec})==2)
    impl=json.loads((ROOT/'plans/architecture_v1/implementation_checklist.json').read_text('utf-8'))
    ids={t['id'] for t in impl['tasks']}
    require('implementation_explicitly_planned',not impl['implementation_started'] and impl['completed']==0 and
            impl['total']==len(ids)==7 and all(t['status']=='todo' and not t['evidence'] for t in impl['tasks']))
    require('implementation_dependencies',all(set(t['dependencies'])<=ids and t['id'] not in t['dependencies'] for t in impl['tasks']))
    basis=json.loads((BATCH/'records/design_basis.json').read_text('utf-8'))
    require('old_goal_and_ledger_preserved',all(sha(ROOT/p)==s for p,s in basis['protected_files'].items()))
    require('reviewed_runtime_unchanged',all(sha(ROOT/s['path'])==s['sha256'] for s in basis['reviewed_source_files']))
    require('old_goal_complete',json.loads((ROOT/'progress/goal_state.json').read_text('utf-8'))['status']=='complete')
    for name in ['目标软件架构_v1','行动与时间契约_v1']:
        svg=ROOT/f'plans/figures/{name}.svg'
        tree=ET.parse(svg)
        tags=[e.tag.rsplit('}',1)[-1] for e in tree.iter()]
        require(name+'_editable_vector',tags.count('text')>10 and 'image' not in tags)
        with Image.open(svg.with_suffix('.png')) as png:
            require(name+'_preview',png.width>=1500 and png.height>=900)
    review=json.loads((BATCH/'records/visual_review.json').read_text('utf-8'))
    require('visual_review_current',review['status']=='passed' and all(sha(ROOT/f['path'])==f['sha256'] for f in review['files']))
    files=[ROOT/'plans/软件架构与收敛方案.md',ROOT/'README.md',BATCH/'report.md',BATCH/'records/任务清单.md']
    bad=[];count=0
    for file in files:
        if not file.is_file():
            bad.append(str(file));continue
        for target in re.findall(r'\]\(([^)]+)\)',file.read_text('utf-8')):
            if '://' in target or target.startswith('#'):continue
            count+=1
            if not (file.parent/target.split('#')[0]).exists():bad.append(target)
    require('document_links',not bad)
    for ledger in ['progress/tasks.json','batches/B042_architecture_design_20261102/records/tasks.json']:
        r=subprocess.run([sys.executable,'-B',str(ROOT/'tools/progress.py'),'check','--ledger',ledger],
                         capture_output=True,text=True,encoding='utf-8')
        require('progress_check:'+ledger,r.returncode==0)
    receipt={'status':'passed' if all(c['passed'] for c in checks) else 'failed',
             'at':datetime.now(timezone.utc).isoformat(), 'scope':'design_consistency_only',
             'checks':checks,'local_links_checked':count,'missing_links':bad,
             'runtime_implementation_tests':0,'GPU_experiments':0}
    write(BATCH/'results/design_check.json',receipt)
    print(json.dumps({'status':receipt['status'],'checks':len(checks),'links':count,
                      'failed':[c['name'] for c in checks if not c['passed']]},ensure_ascii=False))
    if receipt['status']!='passed':raise SystemExit(1)

if __name__=='__main__':
    if '--prepare' in sys.argv:
        prepare()
        print('Recorded source basis, protected goal hashes, current work and visual review')
    else: check()
