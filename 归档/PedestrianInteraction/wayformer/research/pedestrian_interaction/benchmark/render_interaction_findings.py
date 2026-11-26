"""Summarize audited paired responses, closed-loop outcomes and deterministic cases."""
import argparse,json
from pathlib import Path
import statistics
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from calibrate_event_features import digest,save
from interaction_mechanism import pack_parameters,trajectory_clearances,ACTIONS,PREDICTORS

PHASES=['approach','waiting','committed','no_route_overlap']
PHASE_LABELS=['Approaching','Waiting','Crossing','No route\noverlap']
METHOD_LABELS=['History CV','State response','Plan-conditioned']
COLORS=['#34678d','#49917a','#c78a35']


def summarize(source,data,scenarios,sensitivity,predictions,paired,replay,rolling):
    phase_rows=[]
    for phase in PHASES:
        variation=[r for r in sensitivity if r['phase']==phase]
        phase_rows.append(dict(phase=phase,states=len(variation),changed_responses=sum(r['maximum_pair_mean_response_difference_m']>1e-8 for r in variation),mean_maximum_pair_response_difference_m=statistics.mean(r['maximum_pair_mean_response_difference_m'] for r in variation)))
    groups=[]
    for phase in PHASES:
        for method in PREDICTORS:
            rows=[r['metrics'] for r in rolling if r['phase']==phase and r['predictor']==method];complete=[r for r in rows if r['ego_delay_s'] is not None and r['pedestrian_delay_s'] is not None];pr=[r for r in predictions if r['phase']==phase and r['predictor']==method]
            groups.append(dict(phase=phase,predictor=method,runs=len(rows),collisions=sum(r['collision'] for r in rows),both_complete=len(complete),
                               joint_delay_complete_mean_s=statistics.mean(r['ego_delay_s']+r['pedestrian_delay_s'] for r in complete) if complete else None,
                               joint_delay_proxy_all_mean_s=statistics.mean(r['ego_delay_proxy_s']+r['pedestrian_delay_proxy_s'] for r in rows),
                               response_prediction_comparisons=len(pr),mean_hypothesis_ADE_m=statistics.mean(r['mean_hypothesis_ADE_m'] for r in pr),risk_brier=statistics.mean(r['collision_brier'] for r in pr)))
    actions=data['decision_actions'];order=np.argsort(data['decision_scores'],axis=-1);rmap={(r['scenario_id'],r['action']):r for r in replay}
    disagreement=[dict(scenario_id=r['scenario_id'],phase=r['phase'],action=r['action'],responsive_collision=r['metrics']['collision'],fixed_replay_collision=rmap[(r['scenario_id'],r['action'])]['metrics']['collision']) for r in paired if r['metrics']['collision']!=rmap[(r['scenario_id'],r['action'])]['metrics']['collision']]
    return dict(status='COMPLETE',scenarios=len(scenarios),phase_response_sensitivity=phase_rows,predictor_phase_metrics=groups,
                state_vs_conditioned_changed_action_scenarios=int(np.any(actions[:,1]!=actions[:,2],axis=1).sum()),state_vs_conditioned_changed_action_decisions=int((actions[:,1]!=actions[:,2]).sum()),
                CV_vs_state_changed_action_scenarios=int(np.any(actions[:,0]!=actions[:,1],axis=1).sum()),
                state_vs_conditioned_changed_ranking_scenarios=int(np.any(order[:,1]!=order[:,2],axis=(1,2)).sum()),state_vs_conditioned_changed_rankings=int(np.any(order[:,1]!=order[:,2],axis=2).sum()),
                forced_plan_collisions=sum(r['metrics']['collision'] for r in paired),forced_plan_runs=len(paired),rolling_collisions=sum(r['metrics']['collision'] for r in rolling),rolling_runs=len(rolling),
                fixed_replay_collision_disagreements=disagreement,source_summary_sha256=digest(source/'summary.json'))


def select_cases(scenarios,sensitivity,paired,analysis,predictions):
    selected=[]
    def add(identifier,reason):
        for r in selected:
            if r['scenario_id']==identifier:r['reasons'].append(reason);return
        selected.append(dict(scenario_id=identifier,reasons=[reason]))
    add(sorted(sensitivity,key=lambda r:(-r['maximum_pair_mean_response_difference_m'],r['scenario_id']))[0]['scenario_id'],'maximum_response_change')
    failures=[r for r in paired if r['metrics']['collision'] and r['phase'] in ['approach','waiting']]
    if failures:add(failures[0]['scenario_id'],'forced_plan_collision_under_declared_response')
    if analysis['fixed_replay_collision_disagreements']:add(analysis['fixed_replay_collision_disagreements'][0]['scenario_id'],'fixed_replay_collision_disagreement')
    committed=[r for r in paired if r['phase']=='committed' and r['metrics']['collision']]
    if committed:add(committed[0]['scenario_id'],'committed_kinematic_control')
    add(next(s['scenario_id'] for s in scenarios if s['phase']=='no_route_overlap'),'nonconflict_invariance')
    prediction_map={(r['scenario_id'],r['action'],r['predictor']):r for r in predictions}
    for row in predictions:
        if row['predictor']=='history_cv' and row['actual_collision_in_prediction_horizon'] and row['predicted_collision_probability']==0:
            other=prediction_map[(row['scenario_id'],row['action'],'independent_response')]
            if other['predicted_collision_probability']>0:
                add(row['scenario_id'],'CV_missed_collision_detected_by_state_response');break
    return selected


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['results','audit','output']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();audit=json.loads((args.audit/'summary.json').read_text());source=json.loads((args.results/'summary.json').read_text())
    if not audit['passed'] or audit['source_summary_sha256']!=digest(args.results/'summary.json') or audit['trajectory_sha256']!=source['trajectories_sha256']:raise ValueError('Matching complete audit required')
    if digest(args.results/'trajectories.npz')!=source['trajectories_sha256']:raise ValueError('Probe trajectories changed')
    with np.load(args.results/'trajectories.npz',allow_pickle=False) as z:data={k:z[k] for k in z.files}
    config=json.loads((args.results/'protocol.json').read_text());p=pack_parameters(config);names=['scenarios','response_sensitivity','initial_prediction_metrics','paired_metrics','replay_metrics','rolling_metrics'];loaded={name:json.loads((args.results/(name+'.json')).read_text()) for name in names}
    scenarios,sensitivity,predictions,paired,replay,rolling=(loaded[name] for name in names);analysis=summarize(args.results,data,scenarios,sensitivity,predictions,paired,replay,rolling)
    args.output.mkdir(parents=True,exist_ok=False);save(args.output/'analysis.json',analysis)
    plt.rcParams.update({'font.size':10,'axes.spines.top':False,'axes.spines.right':False,'pdf.fonttype':42,'svg.fonttype':'none'})
    fig,axes=plt.subplots(1,2,figsize=(11.8,4.8));x=np.arange(4);width=.24
    for m,(method,label,color) in enumerate(zip(PREDICTORS,METHOD_LABELS,COLORS)):
        values=[next(r for r in analysis['predictor_phase_metrics'] if r['phase']==phase and r['predictor']==method) for phase in PHASES]
        for ax,field in zip(axes,['mean_hypothesis_ADE_m','joint_delay_complete_mean_s']):
            heights=[r[field] for r in values];bars=ax.bar(x+(m-1)*width,heights,width=.22,label=label,color=color)
            for bar,value in zip(bars,heights):
                if value>.005:ax.text(bar.get_x()+bar.get_width()/2,value+.025,f'{value:.2f}',ha='center',fontsize=8)
    for ax in axes:
        ax.set_xticks(x,PHASE_LABELS);ax.set_axisbelow(True);ax.grid(axis='y',lw=.7,color='#e4e4e4')
    axes[0].set(ylabel='Expected-hypothesis ADE (m)',title='Response prediction for fixed ego plans',ylim=(0,1.5));axes[1].set(ylabel='Joint delay (s)',title='Rolling decisions',ylim=(0,3.6));axes[0].legend(frameon=False,fontsize=8,loc='upper right')
    fig.text(.5,.015,'144 deterministic initial states; 36 per phase. State and plan-conditioned methods selected identical action traces.',ha='center',fontsize=9,color='#555555')
    fig.tight_layout(rect=[0,.045,1,1]);outputs=[]
    for suffix in ['png','svg','pdf']:
        path=args.output/('response_accuracy_and_closed_loop.'+suffix);fig.savefig(path,dpi=160,bbox_inches='tight');outputs.append(dict(path=str(path),sha256=digest(path)))
    plt.close(fig)
    selected=select_cases(scenarios,sensitivity,paired,analysis,predictions);case_rows=[];lookup={s['scenario_id']:i for i,s in enumerate(scenarios)};times=data['times_s'];forecast_time=times[:data['initial_responses'].shape[-2]]
    for number,item in enumerate(selected,1):
        s=lookup[item['scenario_id']];scene=scenarios[s];fig,axes=plt.subplots(2,3,figsize=(12,7),sharex=True)
        fig.suptitle(f"{scene['scenario_id']} | {scene['phase'].replace('_',' ')} | ego {scene['ego_distance_m']}m, {scene['cruise_speed_mps']}m/s | actual gap margin {scene['actual_gap_margin_s']}s, hold {scene['actual_safe_evidence_s']}s",fontsize=11,y=.99)
        for a,action in enumerate(ACTIONS):
            top,bottom=axes[:,a];actual=data['paired_pedestrian'][s,a];fixed=data['paired_pedestrian'][s,0];ego=data['paired_ego'][s,a]
            top.plot(times,actual[:,1],color='#222222',lw=2,label='Responsive pedestrian')
            top.plot(times,fixed[:,1],color='#999999',ls='--',lw=1.5,label='Fixed maintain replay')
            for m,label,color in [(1,'State response',COLORS[1]),(2,'Plan-conditioned response',COLORS[2])]:
                values=data['initial_responses'][s,m,a,:,:,1];top.fill_between(forecast_time,values.min(axis=0),values.max(axis=0),color=color,alpha=.12)
                top.plot(forecast_time,values.mean(axis=0),color=color,lw=1.6,label=label)
            if scene['route_overlap']:top.axhspan(ego[0,1]-p[2]-p[3],ego[0,1]+p[2]+p[3],color='#eeeeee',alpha=.6,zorder=-2)
            top.set(title=action.title(),ylabel='Pedestrian y (m)' if a==0 else '',ylim=(-4,3.5));top.grid(axis='y',lw=.5,color='#eeeeee')
            actual_clear=trajectory_clearances(ego,actual[:,:2],p);replay_clear=trajectory_clearances(ego,fixed[:,:2],p);mid=.5*(times[:-1]+times[1:]);bottom.plot(mid,actual_clear,color='#222222',lw=2);bottom.plot(mid,replay_clear,color='#999999',ls='--',lw=1.5);bottom.axhline(0,color='#b84a3b',lw=1)
            contact=np.flatnonzero(actual_clear<=0)
            if len(contact):bottom.axvspan(times[contact[0]],times[contact[-1]+1],color='#c85042',alpha=.18)
            minimum=min(actual_clear.min(),replay_clear.min());upper=max(4.,minimum+2.)
            bottom.set(xlabel='Time (s)',ylabel='Swept clearance (m)' if a==0 else '',ylim=(min(-.5,minimum-.15),upper),xlim=(0,times[-1]));bottom.set_xticks([0,3,6,9,12]);bottom.grid(axis='y',lw=.5,color='#eeeeee')
        handles,labels=axes[0,0].get_legend_handles_labels();fig.legend(handles,labels,loc='upper center',bbox_to_anchor=(.5,.955),ncol=4,frameon=False,fontsize=8)
        fig.text(.5,.012,'Fixed ego plans share the same initial state and opponent parameters. Forecast lines show mean and range of three type hypotheses.',ha='center',fontsize=8,color='#555555')
        fig.tight_layout(rect=[0,.035,1,.90]);case_id=f'P{number:03d}';files=[]
        for suffix in ['png','pdf']:
            path=args.output/(case_id+'_'+scene['scenario_id']+'.'+suffix);fig.savefig(path,dpi=150,bbox_inches='tight');files.append(dict(path=str(path),sha256=digest(path)))
        plt.close(fig);case_rows.append(dict(case_id=case_id,scenario=scene,reasons=item['reasons'],paired=[r for r in paired if r['scenario_id']==scene['scenario_id']],prediction=[r for r in predictions if r['scenario_id']==scene['scenario_id']],rolling=[r for r in rolling if r['scenario_id']==scene['scenario_id']],outputs=files))
    save(args.output/'cases.json',dict(status='SELECTED_AND_RENDERED_PENDING_VISUAL_REVIEW',cases=case_rows))
    save(args.output/'manifest.json',dict(status='RENDERED_PENDING_VISUAL_INSPECTION',source_summary_sha256=digest(args.results/'summary.json'),audit_summary_sha256=digest(args.audit/'summary.json'),summary_outputs=outputs,case_count=len(case_rows)))
    print(json.dumps(dict(status='RENDERED_PENDING_VISUAL_INSPECTION',cases=len(case_rows))))


if __name__=='__main__':main()
