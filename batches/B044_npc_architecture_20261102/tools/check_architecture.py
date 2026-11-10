"""Check the designed module graph and artifacts, not runtime behavior."""
from pathlib import Path
from datetime import datetime,timezone,timedelta
import hashlib,json,re,subprocess,sys
import xml.etree.ElementTree as ET

ROOT=Path(__file__).resolve().parents[3]
BASE=ROOT/'plans/architecture'
BATCH=ROOT/'batches/B044_npc_architecture_20261102'

def main():
 checks=[]
 def check(name,value):checks.append({'name':name,'passed':bool(value)})
 d=json.loads((BASE/'modules.json').read_text('utf-8'))
 modules={m['id']:m for m in d['modules']};retained={m['id']:m for m in d['retained_modules']}
 check('unique_module_ids',len(modules)==len(d['modules'])==18 and not(set(modules)&set(retained)))
 check('unique_paths',len({m['path'] for m in modules.values()})==18)
 check('code_paths_match_module_ids',all(m['path']=='src/trajectory_game/'+key+'.py' for key,m in modules.items()))
 check('module_records_complete',all(all(m.get(k) is not None for k in d['module_record_fields']) for m in modules.values()))
 check('symbols_unique_per_module',all(len(m['symbols'])==len(set(m['symbols'])) and all(s.isidentifier() for s in m['symbols']) for m in modules.values()))
 check('dependencies_registered',all(set(m['dependencies'])<=set(modules)|set(retained) for m in modules.values()))
 done=set();active=set()
 def visit(key):
  if key in active:raise ValueError('Dependency cycle: '+key)
  if key in done or key in retained:return
  active.add(key)
  for dep in modules[key]['dependencies']:visit(dep)
  active.remove(key);done.add(key)
 for key in modules:visit(key)
 check('dependency_graph_acyclic',len(done)==18)
 check('business_modules_do_not_read_truth_sinks',all(not(set(modules[k]['dependencies'])&{'recording','evaluation','carla_adapter','point_simulator'}) for k in ['belief','response','behavior','scheduler','motion','execution']))
 check('state_owners_registered',set(d['state_owners'].values())<=set(modules))
 check('activation_and_plan_before_new_decisions',d['frame_order'].index('activate_due_intents')<d['frame_order'].index('generate_or_reuse_current_plans')<d['frame_order'].index('decide_and_submit_new_intents'))
 md=(BASE/'contracts.md').read_text('utf-8')
 type_names=re.findall(r'^\| ([A-Za-z_]\w*) \|',md.split('## 调用与生命周期')[0],re.M)+['SimulatorPort','BehaviorPolicyPort']
 check('contract_symbols_match_document',modules['contracts']['symbols']==type_names)
 checks_in_doc=set(re.findall(r'\| (V\d\d_\w+) \|',md))
 check('acceptance_ids_resolve',len(checks_in_doc)==20 and all(set(m['acceptance'])<=checks_in_doc for m in modules.values()))
 spec=json.loads((BASE/'run_spec.example.json').read_text('utf-8'))
 check('example_architecture_matches',spec['architecture_id']==d['architecture_id'])
 check('integer_frame_clock',all(isinstance(v,int) and v>0 for v in spec['clock'].values()))
 actors=spec['scene']['actors'];ids=[a['actor_id'] for a in actors]
 check('actor_roles_and_ids',len(ids)==len(set(ids))==2 and {a['role'] for a in actors}=={'ego','npc'})
 check('goals_owned_by_actor',all(g['owner_actor_id']==a['actor_id'] for a in actors for g in [a['task']['final_goal']]+a['task']['temporary_goals']))
 npc=next(a for a in actors if a['role']=='npc')
 check('belief_probabilities_normalized',abs(sum(npc['belief']['initial_probabilities'])-1)<1e-12 and all(abs(sum(row)-1)<1e-12 for row in npc['belief']['transition_matrix']))
 check('npc_delay_positive',npc['reaction_delay']['frames']>=1)
 check('turn_feedback_parameters',0<npc['motion']['motion_heading_min_speed_mps']<npc['motion']['turn_speed_mps']<=npc['motion']['max_speed_mps'] and npc['motion']['transition_timeout_frames']>0)
 check('one_goal_radius_authority',all('goal_radius_m' not in a['motion'] for a in actors))
 cases=json.loads((BASE/'behavior_cases.json').read_text('utf-8'))
 check('complete_design_cases',len(cases['cases'])==3 and len(cases['paired_controls'])==3 and all(case['preconditions'] and case['assertions'] and [e['order'] for e in case['events']]==list(range(1,len(case['events'])+1)) and all({'observation','belief','candidate_assessment','proposed_action','active_phase','task_event'}<=set(e) for e in case['events']) for case in cases['cases']))
 check('implementation_status_explicit',not d['implementation_state']['skeleton_created'] and all(m['skeleton_status']==m['implementation_status']==m['verification_status']=='todo' for m in modules.values()))
 diagrams=['软件架构_v2','NPC决策架构_v2','时序与运动阶段_v2']
 for name in diagrams:
  tree=ET.parse(ROOT/f'plans/figures/{name}.svg');tags=[e.tag.rsplit('}',1)[-1] for e in tree.iter()]
  check(name+'_vector',tags.count('text')>10 and 'image' not in tags)
 visual=json.loads((BATCH/'records/visual_review.json').read_text('utf-8'))
 check('visual_review_matches_files',visual['status']=='passed' and all(hashlib.sha256((ROOT/f['path']).read_bytes()).hexdigest()==f['sha256'] for f in visual['files']))
 protected=json.loads((BATCH/'records/protected_files.json').read_text('utf-8'))
 check('old_goal_and_sources_preserved',all(hashlib.sha256((ROOT/p).read_bytes()).hexdigest()==h for p,h in protected['files'].items()))
 check('old_goal_complete',json.loads((ROOT/'progress/goal_state.json').read_text('utf-8'))['status']=='complete')
 check('runtime_source_not_implemented',subprocess.check_output(['git','-C',str(ROOT),'diff','--name-only','HEAD','--','src'],text=True).strip()=='' and all(not(ROOT/m['path']).exists() for m in modules.values()))
 receipt=BATCH/'results/architecture_check.json';receipt.parent.mkdir(parents=True,exist_ok=True)
 receipt.write_text('{"status":"checking"}\n','utf-8')
 docs=[ROOT/'plans/软件架构与收敛方案.md',ROOT/'README.md',BATCH/'report.md',BATCH/'records/任务清单.md']+list(BASE.glob('*.md'))
 missing=[];links=0
 for p in docs:
  if not p.is_file():missing.append(str(p));continue
  for target in re.findall(r'\]\(([^)]+)\)',p.read_text('utf-8')):
   if '://' in target or target.startswith('#'):continue
   links+=1
   if not(p.parent/target.split('#')[0]).is_file():missing.append({'file':str(p),'target':target})
 check('local_document_links',not missing)
 for ledger in ['plans/architecture/implementation_checklist.json','batches/B044_npc_architecture_20261102/records/tasks.json','progress/tasks.json']:
  run=subprocess.run([sys.executable,'-B',str(ROOT/'tools/progress.py'),'check','--ledger',ledger],capture_output=True,text=True,encoding='utf-8')
  check('ledger:'+ledger,run.returncode==0)
 semantic=json.loads(json.dumps(d))
 semantic.pop('status',None);semantic.pop('implementation_state',None)
 for m in semantic['modules']:
  for k in ['design_status','skeleton_status','implementation_status','verification_status']:m.pop(k,None)
 contract_hash=hashlib.sha256((json.dumps(semantic,sort_keys=True,ensure_ascii=False)+md).encode('utf-8')).hexdigest()
 artifacts=[ROOT/'plans/软件架构与收敛方案.md']+[p for p in BASE.iterdir() if p.suffix in ['.md','.json'] and p.name!='implementation_checklist.json']
 result={'status':'passed' if all(c['passed'] for c in checks) else 'failed','at':datetime.now(timezone(timedelta(hours=8))).isoformat(timespec='seconds'),'architecture_id':d['architecture_id'],'architecture_contract_sha256':contract_hash,'artifact_sha256':{p.relative_to(ROOT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in artifacts},'scope':'design_artifacts_and_manual_contract_review','checks':checks,'modules':len(modules),'contract_symbols':len(type_names),'local_links_checked':links,'missing_links':missing,'runtime_behavior_tests':0,'GPU_experiments':0}
 receipt.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
 print(json.dumps({'status':result['status'],'checks':len(checks),'modules':len(modules),'types':len(type_names),'links':links,'failed':[c['name'] for c in checks if not c['passed']]},ensure_ascii=False))
 if result['status']!='passed':raise SystemExit(1)

if __name__=='__main__':main()
