"""Plot audited target divergence and one-second NPC forecast errors."""
import argparse
import hashlib
import json
from pathlib import Path

def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def main():
    parser=argparse.ArgumentParser()
    for name in ['run','audit','out']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();audit=read(args.audit);assert audit['status']=='passed'
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':10,'axes.spines.top':False,'axes.spines.right':False,
                         'svg.fonttype':'none','axes.grid':True,'grid.alpha':.15})
    fig,axes=plt.subplots(2,2,figsize=(11.8,7.2));values=[];inputs={};anchor=164;dt=.05
    for col,mode in enumerate(['p_hold','pi_hold']):
        selected={}
        for method in ['cv','mlp_conditional']:
            entry=next(x for x in audit['episodes'] if x['initial_variant']=='early_small' and x['post_handoff_controller']==mode and x['method']==method)
            folder=args.run/entry['episode_id']
            for name,field in [('steps.jsonl','steps_sha256'),('plans.jsonl','plans_sha256')]:
                assert sha(folder/name)==entry[field];inputs[entry['episode_id']+'/'+name]=entry[field]
            selected[method]={'rows':lines(folder/'steps.jsonl'),'plans':lines(folder/'plans.jsonl')}
        learned=selected['mlp_conditional'];reference=selected['cv']
        first=next((a,b) for a,b in zip(reference['rows'],learned['rows']) if not a['terminal_without_actions'] and not b['terminal_without_actions'] and a['ego_target_speed_mps']!=b['ego_target_speed_mps'])
        assert first[0]['step']==anchor and first[0]['ego_target_speed_mps']==0 and first[1]['ego_target_speed_mps']==6
        ax=axes[0,col]
        for method,color,label in [('cv','#2563eb','CV actual speed'),('mlp_conditional','#dc2626','Learned actual speed')]:
            rows=[x for x in selected[method]['rows'] if 7.<=x['time_s']<=9.4 and 'ego_speed_mps' in x]
            ax.plot([x['time_s'] for x in rows],[x['ego_speed_mps'] for x in rows],color=color,lw=2,label=label)
        ax.axvline(8.2,color='#64748b',ls='--',lw=1);ax.axvline(9.4,color='#dc2626',ls=':',lw=1.5)
        ax.set(xlim=(7.,9.5),ylim=(0.,6.8),xlabel='Simulation time (s)',ylabel='Ego speed (m/s)',title=('P controller' if col==0 else 'PI controller'))
        ax.legend(loc='upper left',frameon=False,fontsize=9)
        record=next(x for x in learned['plans'] if x['step']==anchor);option=next(x for x in record['options'] if x['candidate']['name']==record['selected'])
        row0=learned['rows'][anchor];cur=record['scene'];assert row0['time_s']==anchor*dt
        follow=[r for r in learned['rows'] if anchor<=r['step']<=anchor+24 and 'executed_snapshot' in r]
        ax=axes[1,col]
        ax.plot([(r['step']-anchor)*dt for r in follow],[r['other_progress_m']-cur['other_s_m'] for r in follow],color='#111827',lw=2,label='NPC actual')
        t=[k*.2 for k in range(7)]
        ax.plot(t,[cur['other_v_s_mps']*x for x in t],color='#2563eb',ls='--',lw=2,label='CV forecast')
        ax.plot(t,[x[0]-cur['other_s_m'] for x in option['forecasts'][0]['states'][:7]],color='#dc2626',lw=2,label='Projected learned')
        raw=[0.]+[x[0] for x in option['learned_prediction']['raw_relative_displacement_m'][:6]]
        assert min(raw)>-.9 and max(raw)<3.5
        ax.plot(t,raw,color='#dc2626',ls=':',lw=1.5,label='Raw learned')
        ax.axhline(0.,color='#94a3b8',lw=.8);ax.set(xlim=(0.,1.2),ylim=(-.9,3.5),xlabel='Time after the 8.2 s forecast (s)',ylabel='NPC forward displacement (m)')
        ax.legend(loc='upper left',frameon=False,fontsize=9)
        actual1=learned['rows'][anchor+20]['other_progress_m']-cur['other_s_m']
        values.append({'controller':mode,'anchor_time_s':8.2,'actual_first_target_difference_s':first[0]['time_s'],
                       'actual_NPC_displacement_at1s_m':actual1,'raw_learned_displacement_at1s_m':option['learned_prediction']['raw_relative_displacement_m'][4][0],
                       'projected_learned_displacement_at1s_m':option['forecasts'][0]['states'][5][0]-cur['other_s_m'],
                       'CV_displacement_at1s_m':cur['other_v_s_mps'],
                       'actual_contact_time_s':next(x['time_s'] for x in learned['rows'] if any(x['collisions'].values()))})
    fig.suptitle('Early readiness, small gap: identical states, different actions at 8.2 s',fontsize=14,y=.995)
    fig.tight_layout(pad=1.8);args.out.mkdir(parents=True,exist_ok=False)
    for ext in ['svg','png']:fig.savefig(args.out/('learned_failure.'+ext),dpi=180,bbox_inches='tight')
    plt.close(fig)
    proof={'status':'passed','scope':audit['scope'],'audit_sha256':sha(args.audit),'data':values,'input_sha256':inputs,
           'figure_sha256':{ext:sha(args.out/('learned_failure.'+ext)) for ext in ['svg','png']},'analysis_script_sha256':sha(Path(__file__))}
    (args.out/'figure_data.json').write_text(json.dumps(proof,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({'status':'passed','data':values}))


if __name__=='__main__':main()
