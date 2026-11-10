"""Reconstruct baseline plans and test the candidate factor on recorded states."""
from dataclasses import asdict,replace
from pathlib import Path
from types import SimpleNamespace
import copy
import csv
import hashlib
import itertools
import json
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path[:0]=[str(BATCH),str(ROOT/'src'),str(ROOT/'tools')]
from joint_prediction import Actor,Scene,predict
from following_candidates import FollowingSettings,candidates
from planning_bridge import Controller,encode,settings_from_config,validate_planning_protocol
from verify_numbers import assert_payload


def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    original_path=BATCH/'configs/baseline6.json';following_path=BATCH/'configs/following6.json'
    original=read(original_path);following=read(following_path)
    normalized=copy.deepcopy(following);normalized['planning']['following_candidates']['enabled']=False;assert normalized==original
    for protocol in [original,following]:validate_planning_protocol(protocol,.05)
    settings=settings_from_config(original['planning']);config=FollowingSettings.from_config(following['planning']['following_candidates'])
    base={k:(v,)*settings.horizon_steps for k,v in original['planning']['candidate_speeds_mps'].items()};saved_base=copy.deepcopy(base)
    scene=Scene((Actor('ego','vehicle',10.,0.,2.,0.,2.4,1.),Actor('merger','vehicle',20.,0.,2.7,0.,2.4,1.),Actor('crosser','bicycle',26.,4.,0.,0.,.3,.9)))
    expected,metadata=candidates(scene,base,settings,config);assert len(expected)==8 and metadata['eligible'] and base==saved_base
    for order in itertools.permutations(scene.actors):
        actual,record=candidates(replace(scene,actors=order),base,settings,config);assert actual==expected and record==metadata
    gated=0
    for field,value in [('s_m',9.),('lateral_m',1.),('v_s_mps',0.),('v_s_mps',-.1)]:
        actors=tuple(replace(a,**{field:value}) if a.role=='merger' else a for a in scene.actors)
        actual,record=candidates(replace(scene,actors=actors),base,settings,config);assert actual==base and not record['eligible'];gated+=1
    for speed,count in [(3.,7),(8.,4)]:
        actors=tuple(replace(a,v_s_mps=speed) if a.role=='merger' else a for a in scene.actors)
        actual,record=candidates(replace(scene,actors=actors),base,settings,config);assert len(actual)==count and all(0<=x<=6 for v in actual.values() for x in v)
    for targets in expected.values():
        branch=predict(scene,targets,'cv',settings)[0];previous=scene.actor('ego')
        for step in branch['trajectory']:
            ego=step['actors'][0];assert -settings.braking_mps2*settings.dt_s-1e-8<=ego.v_s_mps-previous.v_s_mps<=settings.acceleration_mps2*settings.dt_s+1e-8
            assert abs(ego.s_m-previous.s_m-ego.v_s_mps*settings.dt_s)<1e-8;previous=ego
    rejected=0
    invalid=[{'enabled':'yes'},{'minimum_lead_speed_mps':-1.},{'aligned_lateral_limit_m':float('nan')},
             {'duplicate_tolerance_mps':.1},{'switch_times_s':[.4,.4]},{'switch_times_s':[.3]},
             {'switch_times_s':[6.]},{'switch_times_s':[0.]},{'before_target_mps':7.}]
    for values in invalid:
        try:candidates(scene,base,settings,FollowingSettings.from_config({'enabled':True,**values}))
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid following configuration accepted')
    parent=ROOT/'batches/B015_motion_phase_20261031/records/raw/motion_phase_pilot6_v2'
    audit_path=ROOT/'batches/B015_motion_phase_20261031/results/pilot6/closed_loop_audit.json';audit=read(audit_path);assert audit['checks']['status']=='passed'
    lineage=read(BATCH/'records/source_lineage.json')
    for name,digest in lineage['unchanged_runtime_files'].items():assert sha(parent/'source'/name)==sha(ROOT/'src'/name if name.startswith('trajectory_game/') else BATCH/name)==digest
    cases=[];table=[];frames=plans=0
    for episode in audit['episodes']:
        folder=parent/episode['episode_id'];assert sha(folder/'steps.jsonl')==episode['steps_sha256'] and sha(folder/'plans.jsonl')==episode['plans_sha256']
        baseline=Controller(original['planning'],episode['method'],.05,2.,3.);augmented=Controller(following['planning'],episode['method'],.05,2.,3.)
        recorded=iter((folder/'plans.jsonl').open(encoding='utf-8'));count=active=changes=0
        for line in (folder/'steps.jsonl').open(encoding='utf-8'):
            row=json.loads(line)
            if row['ego_exit_time_s'] is not None:break
            snapshot=SimpleNamespace(time_s=row['time_s'],actors=tuple(Actor(**a) for a in row['executed_snapshot']['actors']))
            target,plan,phase=baseline.advance(snapshot,row['step'],row['frame']);new_target,new_plan,new_phase=augmented.advance(snapshot,row['step'],row['frame']);frames+=1
            assert phase==new_phase==row['planning_phase'] and target==row['ego_target_speed_mps']
            if plan is None:assert new_plan is None;continue
            saved=json.loads(next(recorded));assert_payload(encode({k:v for k,v in plan.items() if k not in ['wall_duration_s','following_candidate_generation']}),{k:v for k,v in saved.items() if k!='wall_duration_s'})
            assert all(new_plan['candidates'][k]==v for k,v in plan['candidates'].items())
            generated=new_plan['following_candidate_generation'];active+=generated['eligible'];changed=abs(target-new_target)>1e-8;changes+=changed
            table.append({'episode_id':episode['episode_id'],'kind':episode['crossing_kind'],'method':episode['method'],'step':row['step'],'time_s':row['time_s'],
                          'following_eligible':generated['eligible'],'added_candidates':len(generated['added_names']),'baseline_selected':plan['selected'],
                          'augmented_selected':new_plan['selected'],'baseline_target_mps':target,'augmented_target_mps':new_target,'target_changed':changed})
            count+=1
        assert next(recorded,None) is None and count==episode['planning_calls'];plans+=count
        cases.append({'episode_id':episode['episode_id'],'plans':count,'following_eligible_states':active,'changed_targets':changes});print(json.dumps(cases[-1]),flush=True)
    assert plans==594
    csv_path=BATCH/'records/following_state_probe.csv'
    with csv_path.open('w',encoding='utf-8',newline='') as stream:
        writer=csv.DictWriter(stream,fieldnames=list(table[0]));writer.writeheader();writer.writerows(table)
    result={'status':'passed','baseline_physical_frames':frames,'baseline_full_plans_reconstructed':plans,'same_state_augmented_plans':len(table),
            'actor_permutations':6,'forward_alignment_and_motion_gates':gated,'duplicate_and_cap_cases':2,'candidate_dynamics_cases':len(expected),
            'invalid_configuration_rejections':rejected,'cases':cases,'physical_source_files_unchanged':len(lineage['unchanged_runtime_files']),
            'parent_audit_sha256':sha(audit_path),'state_probe_sha256':sha(csv_path),
            'configuration_sha256':{p.name:sha(p) for p in [original_path,following_path]},
            'source_sha256':{p.relative_to(BATCH).as_posix():sha(p) for p in [Path(__file__),BATCH/'following_candidates.py',BATCH/'planning_bridge.py']}}
    (BATCH/'records/following_checks.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8');print(json.dumps({k:v for k,v in result.items() if k not in ['cases','source_sha256']}))


if __name__=='__main__':main()
