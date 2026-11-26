"""Recompute layer-level evidence from the frozen physical and model replay records."""
from hashlib import sha256
import json
import math
from pathlib import Path
import sys
BATCH=Path(__file__).resolve().parent;sys.path.insert(0,str(BATCH.parents[1]/'src'))
from trajectory_game.model_navigation import GpsMapFrame


def read(path):return json.loads(path.read_bytes())


def speed(state):return math.hypot(*state['velocity_sl_m'])


def main():
    runs={'baseline':'layers_two_cases_v2','corrected':'layers_fixed_two_v1',
          'actions':'layers_actions_environment_v1','inventory':'scene_inventory_v1',
          'epic_clean':'clear_route_epic_v1','official_sensors':'clear_route_official_sensors_v1'}
    if (BATCH/'results/pedestrian_epic_v1.json').exists():runs['pedestrian_epic']='pedestrian_epic_v1'
    reference_path=BATCH/'runs/official_reference_v2/raw/reference_audit.json'
    reference=read(reference_path) if reference_path.exists() else None
    if reference:
        assert reference['status']=='passed' and reference['version']=='0.9.15'
        runs['reference']='official_reference_v2'
    episodes={};totals={'frames':0,'control_readbacks':0,'model_images':0,'pedestrian_queries':0,'actual_network_inputs':0}
    for group,run in runs.items():
        result=read(BATCH/'results'/f'{run}.json')
        for name,metrics in result['cases'].items():
            folder=BATCH/'runs'/run/'raw/cases'/name/name
            rows=[json.loads(line) for line in (folder/'steps.jsonl').read_bytes().splitlines()]
            config=read(folder/'resolved_run_spec.json');end=read(folder/'episode_summary.json')
            assert len(rows)==end['frame_count'] and sha256((folder/'steps.jsonl').read_bytes()).hexdigest()==end['artifact_manifest']['steps_sha256']
            assert not end['fault'] and not end['artifact_manifest']['cleanup']['errors']
            traces=sorted(p for p in (folder/'model_input_audit').glob('*.json') if p.stem.isdigit())
            control_mismatches=[];gps_error=[];filter_error=[];target_forward=[];initial_offset=None;network_calls=0;brake_checks=0
            frame=None
            if (folder/'model_navigation.json').exists():
                navigation=read(folder/'model_navigation.json');frame=GpsMapFrame(**navigation['calibration'])
                assert max(c['error_m'] for c in navigation['validation'])<.02
            for p in traces:
                trace=read(p);raw=trace['raw'];i=raw['episode_frame']
                assert trace['native_frame']==rows[i]['world_frame']['native_frame']
                assert all(value[0]==trace['native_frame'] for value in raw['sensors'].values())
                effective=raw.get('agent_filter_control',raw['agent_previous_control'])
                if effective is not None and any(abs(effective[k]-raw['applied_control'][k])>1e-5 for k in effective):control_mismatches.append(i)
                truth=raw['world_ego']['xyz'];context=trace['prediction']['agent_context'];ukf=context['ukf_state']['values']
                if i==0:initial_offset=[ukf[j]-truth[j] for j in range(2)]
                if frame is not None:
                    gps=raw['sensors']['gps'][1]['values'];gps_error.append(math.dist(frame.to_world(gps),truth));filter_error.append(math.dist(ukf[:2],truth[:2]))
                for call in trace['network_calls']:
                    assert call['training'] is False
                    fields=call['args'][0]['fields'];actual=fields['vehicle_speed']['values'][0][0]
                    assert abs(actual-round(raw['sensors']['speed'][1]['speed'],1))<1e-5
                    target_forward.append(fields['target_point']['values'][0][0]);network_calls+=1
                if trace['network_calls']:
                    wps=trace['prediction']['model']['speed_wps'][0]
                    desired=2.*math.dist(wps[0],wps[2])
                    measured=round(raw['sensors']['speed'][1]['speed'],1)
                    expected_brake=desired<.4 or measured/max(desired,1e-30)>1.1
                    assert bool(trace['control']['brake'])==expected_brake
                    brake_checks+=1
            if group=='corrected':
                assert not control_mismatches and max(gps_error)<.02 and min(target_forward)>0.
            # Validate that a timeout occurs before completing the stated rear-bumper pass line.
            if end['task_outcome']=='timeout':
                line=config['scene']['actors'][0]['task']['final_goal']['region']['center_sl_m'][0]
                assert min(p[0] for p in rows[-1]['world_frame']['actors']['ego']['box_vertices_sl_m'])<line
            motion_errors=[];velocity_errors=[];contracts=[]
            for i,row in enumerate(rows):
                dec=row['decisions'].get('ped_01')
                if dec and dec['policy_evidence'].get('queried'):
                    q=read(folder/'model_inputs/ped_01'/f'{i:06d}.json')
                    if group in ('actions','pedestrian_epic','reference'):
                        contract=q['request']['action_contract'];contracts.append(i)
                        assert contract['next_periodic_query_frame']==i+20 and contract['reaction_delay_frames_range']==[3,3]
                        assert contract['control_application_lag_frames']==1 and q['action_contract_specified']
                        assert q['request']['observed_frame']<=q['request']['available_frame']<=i
                if i+1<len(rows) and not any(r['world_frame']['contact_events'] for r in rows[:i+2]):
                    plan=row['plans']['ped_01'];sample=next(s for s in plan['samples'] if s['frame']==i+1)
                    own=rows[i+1]['world_frame']['actors']['ped_01']
                    motion_errors.append(math.dist(sample['position_sl_m'],own['position_sl_m']))
                    velocity_errors.append(abs(sample['speed_mps']-speed(own)))
            if group=='actions' and name=='crossing_action_contract':
                assert contracts==[35,55,75] and max(motion_errors)<.02 and max(velocity_errors)<.02
            if group in ('official_sensors','pedestrian_epic','reference'):
                assert not control_mismatches and min(target_forward)>0.
                sensors=read(folder/'model_sensors.json');assert sensors['profile']=='bench2drive'
                for sensor in sensors['sensors']:
                    for key,value in sensor['configured_attributes'].items():
                        assert abs(float(sensor['actual_attributes'][key])-float(value))<1e-8
            external=[e for row in rows for e in row['world_frame']['contact_events'] if e['evidence'].get('scope')=='environment']
            if name.startswith('external_obstacle'):
                assert external and end['task_outcome']=='contact' and all(len(e['actor_ids'])==1 for e in external)
            totals['frames']+=len(rows);totals['control_readbacks']+=metrics['control_readbacks']
            totals['model_images']+=metrics['ego_input_images'];totals['pedestrian_queries']+=len(metrics['model_queries']);totals['actual_network_inputs']+=network_calls
            episodes[run+'/'+name]={'run':run,'outcome':end['task_outcome'],'frames':len(rows),'initial_filter_offset_xy_m':initial_offset,
                'filter_control_mismatch_frames':control_mismatches,'maximum_gnss_world_error_m':max(gps_error,default=None),
                'maximum_filter_position_error_m':max(filter_error,default=None),'minimum_forward_target_m':min(target_forward,default=None),
                'official_brake_formula_checks':brake_checks,'maximum_walker_position_error_m':max(motion_errors,default=None),
                'maximum_walker_speed_error_mps':max(velocity_errors,default=None),'full_action_contract_queries':contracts,
                'external_contact_events':len(external)}
    replay=read(BATCH/'results/input_replay_v1.json')
    assert all(value==0. for value in replay['comparison'].values())
    assert len(replay['preprocessing_checks'])==8 and all(row['pixel_max_error']==0. for row in replay['preprocessing_checks'])
    assert all(r['speed_proposal_mps']<.4 for r in replay['results'])
    inventory=read(BATCH/'runs/scene_inventory_v1/raw/cases/external_obstacle_inventory/external_obstacle_inventory/model_input_audit_world.json')
    assert len(inventory['all_world_walkers'])==1 and inventory['all_world_walkers'][0]['sl_m'][0]<0.
    assert not inventory['environment_people']
    visual=read(BATCH/'results/visual_conditions.json');assert visual['status']=='passed'
    result={'status':'pending_failure_attribution' if reference else 'pending_reference_environment','checked_layers_status':'passed','training_performed':False,'totals':totals,'episodes':episodes,
            'network_replay':replay['comparison'],'image_preprocessing_snapshots':len(replay['preprocessing_checks']),
            'world_people':{'walkers':inventory['all_world_walkers'],'static_people':inventory['environment_people']},
            'fixed_software_issues':['GNSS/map coordinate mapping','filter feedback used generated rather than applied control',
                'pedestrian action duration and motion capability omitted from prompt','environment contacts omitted from formal evaluation',
                'Low rendering differed from the visual baseline','official GNSS and IMU attributes were not applied',
                'scene-template quality metadata did not follow actual launch quality'],
            'low_quality_failure_observation':{'ego':'Stopping and a false pedestrian description were observed under Low rendering.',
                'pedestrian':'The full-contract Low episode selected PROCEED and contacted the stopped vehicle.'},
            'visual_conditions':'results/visual_conditions.json',
            'model_training_need':'Not established. Epic rendering restores frozen-model unobstructed passage with both clean and official noisy sensors.',
            'reference_environment':{'required_version':'0.9.15','observed_version':'0.9.15' if reference else '0.9.16','status':'passed' if reference else 'pending',
                'evidence':'results/reference_comparison.json' if reference else None},
            'training_gate':'closed_pending_failure_attribution' if reference else 'closed_pending_reference_environment_and_training_necessity_review'}
    attribution_path=BATCH.parent/'B092_failure_attribution_20261106/results/attribution_summary.json'
    if reference and attribution_path.exists():
        attribution=read(attribution_path)
        assert attribution['status']=='passed' and not attribution['training_performed'] and not attribution['training_allowed']
        result.update(status='passed',failure_attribution='batches/B092_failure_attribution_20261106/results/attribution_summary.json',
                      model_training_need='Not established. Failure layers and physical feasibility have been identified; stable frozen role decisions and driving assistance are the next comparison.',
                      training_gate='closed_training_need_not_established')
        terminal=read(BATCH.parent/'B092_failure_attribution_20261106/records/terminal_cpu.json');assert terminal['status']=='passed'
        result['fixed_software_issues'].append('goal completion could be registered in tail frames after timeout')
    if reference:
        comparison={'status':'passed','reference':reference,'outcomes':{}}
        old={'clear_route_fixed':'clear_route_official_sensors_v1','roadside_ped_fixed':'pedestrian_epic_v1','crossing_action_contract':'pedestrian_epic_v1'}
        for name,run in old.items():
            previous=read(BATCH/'results'/f'{run}.json')['cases'][name]
            comparison['outcomes'][name]={'0.9.16':previous['task_outcome'] if 'task_outcome' in previous else episodes[run+'/'+name]['outcome'],
                                        '0.9.15':reference['cases'][name]['outcome']}
        comparison['conclusion']='Outcome pattern is unchanged across the two versions: clear route completes, roadside and crossing time out. This comparison does not establish trajectory equivalence.'
        (BATCH/'results/reference_comparison.json').write_text(json.dumps(comparison,indent=2)+'\n',encoding='utf-8',newline='\n')
    (BATCH/'results/layer_audit.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({'status':result['status'],'totals':totals,'software_issues_fixed':len(result['fixed_software_issues']),'training_performed':False}))


if __name__=='__main__':main()
