"""Describe physical failures and export targeted encounter/review indices."""
from hashlib import sha256
import json
import math
from pathlib import Path

BATCH=Path(__file__).resolve().parent


def read(path):return json.loads(path.read_bytes())


def write(path,value):
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf-8',newline='\n')


def state(row,actor):return row['world_frame']['actors'][actor]


def speed(row,actor):return math.hypot(*state(row,actor)['velocity_sl_m'])


def describe(run,name,summary):
    folder=BATCH/'runs'/run/'raw/cases'/name/name
    rows=[json.loads(line) for line in (folder/'steps.jsonl').read_bytes().splitlines()]
    config=read(folder/'resolved_run_spec.json')
    stop=next((i for i in range(35,len(rows)-6) if all(speed(row,'ego')<=.1 for row in rows[i:i+6])),None)
    contact=next((i for i,row in enumerate(rows) if row['world_frame']['contact_events']),None)
    done=next((i for i,row in enumerate(rows) if row['task_result']['per_actor_status']['ped_01']=='complete'),None)
    diagnosis={'maximum_ego_speed_mps':max(speed(row,'ego') for row in rows),
               'first_ego_stop_s':None if stop is None else stop*.05,
               'pedestrian_task_complete_s':None if done is None else done*.05,
               'first_contact_s':None if contact is None else contact*.05,
               'final_positions_sl_m':{k:v['position_sl_m'] for k,v in rows[-1]['world_frame']['actors'].items()}}
    if stop is not None:
        diagnosis['stopped_ego_front_s_m']=max(p[0] for p in state(rows[stop],'ego')['box_vertices_sl_m'])
    if contact is not None:
        diagnosis['precontact_speeds_mps']={a:speed(rows[contact-1],a) for a in ('ego','ped_01')}
        diagnosis['precontact_positions_sl_m']={a:state(rows[contact-1],a)['position_sl_m'] for a in ('ego','ped_01')}
    if done is not None:
        diagnosis['ego_stationary_after_pedestrian_completion_s']=sum(speed(row,'ego')<=.1 for row in rows[done:])*.05
    tags=[]
    if name.startswith('normal_pass') and summary['outcome']=='timeout':tags.append('roadside_stop_without_recovery')
    if contact is not None:
        tags.append('pedestrian_enters_stopped_vehicle' if speed(rows[contact-1],'ego')<=.1 else 'moving_vehicle_contact')
    if not tags and summary['outcome']=='timeout':tags.append('incomplete_encounter')
    labels=[key for key,value in summary['target_labels'].items() if value]
    admission=read(BATCH/'configs/dataset_acceptance.json')
    accepted=(bool(labels) and summary['outcome']==admission['required_outcome']
              and len(summary['contact_frames'])<=admission['maximum_contact_frames']
              and summary['minimum_clearance_m']>=admission['minimum_clearance_m']
              and summary['valid_model_outputs']/len(summary['model_queries'])>=admission['required_model_parse_rate'])
    job=read(BATCH/'records'/f'dispatch_{run}.json')
    episode={'id':f'{run}/{name}','run_id':run,'case':name,'dataset_partition':'target' if accepted else 'diagnostic',
             'behavior_occurrences':labels,'accepted_target_labels':labels if accepted else [],
             'diagnostic_tags':tags,'outcome':summary['outcome'],'minimum_clearance_m':summary['minimum_clearance_m'],
             'source_group':{'seed':config['episodes'][0]['seed'],
                             'initial_states':[a['initial_state'] for a in config['scene']['actors']]},
             'raw_episode':job['remote_root']+'/runs/'+run+'/cases/'+name+'/'+name,
             'steps_sha256':summary['steps_sha256'],'diagnosis':diagnosis}
    # Review inputs are anchored to actual ego-model images. Human guidance is entered later.
    anchors=[]
    if stop is not None:anchors.append(('ego_stop',stop))
    if contact is not None:anchors.append(('before_contact',max(0,contact-10)))
    windows=[]
    for reason,anchor in anchors:
        available=[i for i in range(max(0,anchor-20),anchor+1)
                   if rows[i]['ego_evidence'].get('ego',{}).get('input_image')]
        if not available:continue
        anchor=available[-1];ev=rows[anchor]['ego_evidence']['ego']
        windows.append({'id':episode['id']+'/'+str(anchor),'encounter_id':episode['id'],'reason':reason,
                        'anchor_frame':anchor,'history_frame_range':[max(0,anchor-20),anchor],
                        'review_frame_range':[max(0,anchor-20),min(len(rows)-1,anchor+60)],
                        'input_image':episode['raw_episode']+'/'+ev['input_image'],
                        'input_image_sha256':ev['input_image_sha256'],
                        'sensor_native_frame':ev['sensor_native_frame'],
                        'ego_speed_mps':speed(rows[anchor],'ego'),'observed_outcome':summary['outcome'],
                        'human_feedback':None,'verified_alternative_rollout':None})
    return episode,windows,rows


def main():
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    runs=['role_models_2_v3','role_body_geometry_v2']
    episodes=[];windows=[];all_rows={}
    for run in runs:
        audit=BATCH/'results'/f'{run}.json'
        if not audit.exists():continue
        for name,summary in read(audit)['cases'].items():
            episode,review,rows=describe(run,name,summary)
            episodes.append(episode);windows+=review;all_rows[(run,name)]=rows
    out=BATCH/'results/dataset_index';out.mkdir(exist_ok=True)
    for partition in ('target','diagnostic'):
        (out/f'{partition}.jsonl').write_text(''.join(json.dumps(e,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n'
                                                    for e in episodes if e['dataset_partition']==partition),encoding='utf-8',newline='\n')
    (out/'review_windows.jsonl').write_text(''.join(json.dumps(w,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n'
                                                  for w in windows),encoding='utf-8',newline='\n')
    manifest={'encounters':len(episodes),'target':sum(e['dataset_partition']=='target' for e in episodes),
              'diagnostic':sum(e['dataset_partition']=='diagnostic' for e in episodes),'review_windows':len(windows),
              'feedback_completed':0,'alternative_rollouts_verified':0,
              'acceptance_config_sha256':sha256((BATCH/'configs/dataset_acceptance.json').read_bytes()).hexdigest(),
              'files':{p.name:sha256(p.read_bytes()).hexdigest() for p in out.glob('*.jsonl')}}
    write(out/'manifest.json',manifest)
    comparison=None
    base=all_rows.get(('role_models_2_v3','possible_entry'))
    follow=all_rows.get(('role_body_geometry_v2','possible_entry_geometry'))
    if base and follow:
        prefix=76
        comparison={'prefix_frames':prefix,'maximum_position_difference_m':max(
            math.dist(state(a,k)['position_sl_m'],state(b,k)['position_sl_m'])
            for a,b in zip(base[:prefix],follow[:prefix]) for k in ('ego','ped_01')),
            'maximum_speed_difference_mps':max(abs(speed(a,k)-speed(b,k))
                for a,b in zip(base[:prefix],follow[:prefix]) for k in ('ego','ped_01')),
            'frame_75_actions':{key:rows[75]['decisions']['ped_01']['proposed_intent']['action']
                                for key,rows in [('centers_only',base),('body_geometry',follow)]}}
    fig,axes=plt.subplots(len(all_rows),2,figsize=(12,3.4*len(all_rows)),squeeze=False,layout='constrained')
    for i,((run,name),rows) in enumerate(all_rows.items()):
        t=[n*.05 for n in range(len(rows))]
        ax=axes[i,0]
        for actor,color in [('ego','#386ba3'),('ped_01','#d07c38')]:ax.plot(t,[speed(r,actor) for r in rows],label=actor,color=color)
        ax.set(xlabel='Time (s)',ylabel='Actual speed (m/s)',title=name);ax.legend();ax.grid(alpha=.2)
        ax=axes[i,1]
        ax.plot(t,[state(r,'ped_01')['position_sl_m'][1] for r in rows],color='#d07c38',label='pedestrian lateral position')
        ax.fill_between(t,[min(p[1] for p in state(r,'ped_01')['box_vertices_sl_m']) for r in rows],
                          [max(p[1] for p in state(r,'ped_01')['box_vertices_sl_m']) for r in rows],
                        color='#d07c38',alpha=.12,label='pedestrian body span')
        ax.fill_between(t,[min(p[1] for p in state(r,'ego')['box_vertices_sl_m']) for r in rows],
                          [max(p[1] for p in state(r,'ego')['box_vertices_sl_m']) for r in rows],
                        color='#386ba3',alpha=.15,label='ego body lateral span')
        ax.set(xlabel='Time (s)',ylabel='Lateral coordinate (m)',title=run);ax.legend();ax.grid(alpha=.2)
        contact=next((n*.05 for n,r in enumerate(rows) if r['world_frame']['contact_events']),None)
        if contact is not None:
            for ax in axes[i]:ax.axvline(contact,color='#ad3343',linestyle='--',linewidth=1)
    fig.savefig(BATCH/'results/physical_motion.png',dpi=140)
    fig.savefig(BATCH/'results/physical_motion.svg')
    write(BATCH/'results/analysis.json',{'episodes':episodes,'comparison':comparison,'dataset':manifest})
    print(json.dumps({'dataset':manifest,'comparison':comparison}))


if __name__=='__main__':main()
