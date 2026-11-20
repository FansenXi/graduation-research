"""Plot audited boundary interventions and a same-candidate forecast witness."""
from pathlib import Path
import argparse
import hashlib
import importlib.util
import json
import sys
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();out=args.out;diagnosis=read(out/'exit_failure_witnesses.json')
    assert diagnosis['run_id']==args.run.name and diagnosis['checks']['status']=='passed'
    assert sha(out/'contract_pairs.json')==diagnosis['contract_audit_sha256']
    for name,digest in read(args.run/'source_sha256.json').items():assert sha(args.run/'source'/name)==digest
    sys.path.insert(0,str(args.run/'source'))
    spec=importlib.util.spec_from_file_location('exit_plot_frozen_planner',args.run/'source/planning.py')
    planner=importlib.util.module_from_spec(spec);sys.modules[spec.name]=planner;spec.loader.exec_module(planner)
    series=[];stored={}
    for boundary in [45.,75.]:
        name=f'vehicle_merge_s89_responsive_vexit{boundary:g}_response';folder=args.run/name
        entry=next(e for e in diagnosis['cases'] if e['episode_id']==name)
        assert sha(folder/'steps.jsonl')==entry['steps_sha256'] and sha(folder/'plans.jsonl')==entry['plans_sha256']
        rows=lines(folder/'steps.jsonl');stored[boundary]=rows
        series.append({'NPC_stop_boundary_m':boundary,'time_s':[r['time_s'] for r in rows],
            'ego_s_m':[r['ego_progress_m'] for r in rows],'other_s_m':[r['other_progress_m'] for r in rows],
            'ego_speed_mps':[r['ego_speed_mps'] for r in rows],'other_speed_mps':[r['other_speed_mps'] for r in rows]})
    folder=args.run/'vehicle_merge_s89_responsive_vexit45_response';protocol=read(folder/'initial_state.json')['protocol']
    plan=next(p for p in lines(folder/'plans.jsonl') if p['step']==401);scene=planner.Scene(**plan['scene'])
    selected,options=planner.choose(scene,'response',protocol['planning'],plan['model_proposal_speed_mps'])
    _,observed=planner.choose(scene,'response_observed',protocol['planning'],plan['model_proposal_speed_mps'])
    assert selected['candidate'].name==plan['selected']=='slow'
    alternative=next(o for o in observed if o['candidate'].name=='slow');candidate=selected['candidate']
    half=scene.ego_half_length_m+scene.other_half_length_m
    def gap(option):return [sum(f.weight*f.states[k][0] for f in option['forecasts'])-e[0]-half for k,e in enumerate(candidate.states)]
    at=plan['step']*.05;actual=[r for r in stored[45.] if at<=r['time_s']<=at+6.]
    witness={'time_s':at,'lookahead_s':[k*protocol['planning']['dt_s'] for k in range(len(candidate.states))],
        'fixed_prior_gap_m':gap(selected),'observed_motion_gap_m':gap(alternative),
        'actual_lookahead_s':[r['time_s']-at for r in actual],
        'actual_gap_m':[r['other_progress_m']-r['ego_progress_m']-half for r in actual],
        'selected_target_mps':candidate.target_speed_mps}
    event=next(c for c in diagnosis['cases'] if c['npc_exit_s_m']==45. and c['method']=='response')
    data={'run_id':args.run.name,'series':series,'forecast_witness':witness,
        'stop_override_time_s':event['NPC_stop_override_time_s'],'contact_time_s':event['first_collision_event_time_s'],
        'input_diagnosis_sha256':sha(out/'exit_failure_witnesses.json'),'plot_script_sha256':sha(Path(__file__))}
    datafile=out/'exit_figure_data.json';datafile.write_text(json.dumps(data,indent=2)+'\n','utf-8')
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':10,'svg.fonttype':'none','axes.spines.top':False,'axes.spines.right':False})
    fig=plt.figure(figsize=(13,7.1));grid=fig.add_gridspec(2,2,width_ratios=[1.3,1],hspace=.36,wspace=.30)
    position=fig.add_subplot(grid[0,0]);velocity=fig.add_subplot(grid[1,0],sharex=position);forecast=fig.add_subplot(grid[:,1])
    colors={45.:'#bd4b43',75.:'#087e8b'}
    for line in series:
        boundary=line['NPC_stop_boundary_m'];color=colors[boundary]
        position.plot(line['time_s'],line['ego_s_m'],color=color,lw=1.9,label=f'Ego / stop {boundary:g}m')
        position.plot(line['time_s'],line['other_s_m'],color=color,ls='--',lw=1.5,label=f'Other / stop {boundary:g}m')
        velocity.plot(line['time_s'],line['ego_speed_mps'],color=color,lw=1.5)
        velocity.plot(line['time_s'],line['other_speed_mps'],color=color,ls='--',lw=1.4)
    position.axhline(40.,color='#8f969d',lw=.8,ls=':');position.text(.5,41.5,'Checkpoint 40m',color='#5c6872',fontsize=8)
    position.legend(loc='upper left',ncol=2,frameon=False,fontsize=8)
    for ax in [position,velocity]:
        ax.axvline(event['NPC_stop_override_time_s'],color='#89939b',lw=1,ls=':')
        ax.axvline(event['first_collision_event_time_s'],color=colors[45.],lw=1,ls=':')
        ax.grid(color='#e8edf1',lw=.7);ax.set_axisbelow(True);ax.set_xlim(0,26)
    position.set_ylabel('Progress (m)');position.set_ylim(0,76)
    velocity.set_ylabel('Speed (m/s)');velocity.set_xlabel('Simulation time (s)')
    position.set_title('(a) Stop boundary changes later motion',loc='left',fontsize=11)
    velocity.set_title('(b) Executed vehicle speeds',loc='left',fontsize=11)
    forecast.axhspan(-8,0,color='#fbefee');forecast.axhline(0,color='#77818b',lw=1)
    forecast.plot(witness['lookahead_s'],witness['fixed_prior_gap_m'],color='#a58038',lw=2,label='Fixed motion prior / same slow candidate')
    forecast.plot(witness['lookahead_s'],witness['observed_motion_gap_m'],color='#087e8b',lw=2,label='Observed motion / same slow candidate')
    forecast.plot(witness['actual_lookahead_s'],witness['actual_gap_m'],color='#343d46',ls='--',lw=1.6,label='Executed motion')
    forecast.set_xlabel('Lookahead from 20.05s (s)');forecast.set_ylabel('Longitudinal bumper gap (m)')
    forecast.set_title('(c) A stopped vehicle predicted to advance',loc='left',fontsize=11,pad=15)
    forecast.set_xlim(0,6);forecast.set_ylim(-5,16);forecast.grid(color='#e8edf1',lw=.7);forecast.set_axisbelow(True)
    forecast.legend(loc='upper left',frameon=False,fontsize=8)
    fig.text(.075,.025,'Matched source, seed, controls and task.  The first 301 frames match exactly; NPC stop override begins at 15.05s.',fontsize=9,color='#52616c')
    fig.subplots_adjust(left=.075,right=.98,top=.93,bottom=.12)
    outputs=[]
    for suffix in ['svg','png']:
        path=out/('npc_exit_motion.'+suffix);fig.savefig(path,dpi=170,facecolor='white');outputs.append(path)
    plt.close(fig)
    receipt={'status':'generated','run_id':args.run.name,'data_sha256':sha(datafile),'plot_script_sha256':sha(Path(__file__)),
        'outputs':{p.name:sha(p) for p in outputs}}
    (out/'exit_figure_receipt.json').write_text(json.dumps(receipt,indent=2)+'\n','utf-8');print(json.dumps(receipt))


if __name__=='__main__':main()
