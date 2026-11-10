"""Plot audited held-candidate errors beside matched closed-loop completion times."""
from pathlib import Path
import argparse
import hashlib
import json
import math
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    out=args.out;pairs_file=out/'factor_pairs.json';probe_file=out/'compensation_prediction_probe.json'
    pairs=read(pairs_file);probe=read(probe_file)
    assert pairs['run_id']==probe['run_id']=='observation24_v1'
    assert pairs['checks']['status']==probe['checks']['status']=='passed'
    families=['vehicle_merge','pedestrian_cross','bicycle_cross'];names=['Vehicle','Pedestrian','Bicycle']
    rows=[]
    for family,name in zip(families,names):
        for method,label in [('cv','CV'),('response','Response')]:
            samples=[r for r in probe['cases'] if r['family']==family and r['planner_age_s']==.5 and r['source_method'] in [method,method+'_compensated']]
            assert len(samples)==2 and all(r['held_candidate_samples']>0 for r in samples)
            count=sum(r['held_candidate_samples'] for r in samples)
            before=sum(r['held_candidate_samples']*r['mean_error_before_compensation_m'] for r in samples)/count
            after=sum(r['held_candidate_samples']*r['mean_error_after_compensation_m'] for r in samples)/count
            matched=[p for p in pairs['pairs'] if p['kind']=='compensation' and p['family']==family and p['first']['planner_age_s']==.5 and p['first']['metrics']['method']==method]
            assert len(matched)==1
            first=matched[0]['first']['metrics'];second=matched[0]['second']['metrics']
            rows.append({'label':name+' / '+label,'held_candidate_samples':count,'error_before_m':before,'error_after_m':after,
                'first':{k:first[k] for k in ['status','collision','both_goal_time_s','simulation_duration_s']},
                'second':{k:second[k] for k in ['status','collision','both_goal_time_s','simulation_duration_s']}})
    data={'run_id':pairs['run_id'],'observation_age_s':.5,'prediction_interval_s':.2,'rows':rows,
        'inputs':{'factor_pairs_sha256':sha(pairs_file),'prediction_probe_sha256':sha(probe_file)},
        'plot_script_sha256':sha(Path(__file__))}
    datafile=out/'observation_figure_data.json';datafile.write_text(json.dumps(data,indent=2)+'\n','utf-8')
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':10,'svg.fonttype':'none','axes.spines.top':False,'axes.spines.right':False})
    fig,axes=plt.subplots(1,2,figsize=(12.5,5.4),gridspec_kw={'wspace':.44})
    old='#9299a1';new='#087e8b'
    for i,row in enumerate(rows):
        ax=axes[0];a,b=row['error_before_m'],row['error_after_m']
        assert all(math.isfinite(v) and v>=0 for v in [a,b])
        ax.plot([a,b],[i,i],color='#cdd4da',lw=2,zorder=1)
        ax.scatter([a],[i],color=old,s=46,zorder=3);ax.scatter([b],[i],color=new,s=46,zorder=4)
        ax.annotate('n='+str(row['held_candidate_samples']),(max(a,b),i),xytext=(8,-3),textcoords='offset points',fontsize=8,color='#4c5964')
        ax=axes[1]
        for key,color,offset in [('first',old,-.075),('second',new,.075)]:
            value=row[key];completed=value['status']=='completed'
            assert value['status'] in ['completed','timeout'] and not value['collision']
            t=value['both_goal_time_s'] if completed else value['simulation_duration_s']
            marker='o' if completed else '>'
            ax.scatter([t],[i+offset],color=color,marker=marker,s=52,zorder=4)
            if not completed and (key=='first' or row['first']['status']!='timeout'):
                ax.annotate('timeout',(t,i),xytext=(7,-3),textcoords='offset points',fontsize=8,color='#545f69')
        if row['first']['status']==row['second']['status']=='completed':
            ax.plot([row['first']['both_goal_time_s'],row['second']['both_goal_time_s']],[i-.075,i+.075],color='#cdd4da',lw=2,zorder=1)
    max_error=max(max(r['error_before_m'],r['error_after_m']) for r in rows)
    axes[0].set_xlim(0,max_error*1.55);axes[0].set_xlabel('Mean position error (m)')
    axes[1].set_xlim(0,max(max(r[k]['simulation_duration_s'],r[k]['both_goal_time_s'] or 0.) for r in rows for k in ['first','second'])*1.25)
    axes[1].set_xlabel('Simulation time (s)')
    for ax in axes:
        ax.set_yticks(range(len(rows)));ax.set_yticklabels([r['label'] for r in rows]);ax.set_ylim(len(rows)-.5,-.5)
        ax.grid(axis='x',color='#e8edf1',lw=.8);ax.set_axisbelow(True);ax.spines['left'].set_visible(False);ax.tick_params(axis='y',length=0)
    axes[0].set_title('(a) Same states and executed candidate',loc='left',fontsize=12,pad=16)
    axes[1].set_title('(b) Matched closed-loop outcomes',loc='left',fontsize=12,pad=16)
    fig.legend(handles=[Line2D([0],[0],marker='o',ls='',color=old,label='No compensation'),
        Line2D([0],[0],marker='o',ls='',color=new,label='Compensated'),
        Line2D([0],[0],marker='>',ls='',color='#545f69',label='Timeout at simulation budget')],
        loc='upper center',ncol=3,frameon=False,bbox_to_anchor=(.53,.985))
    fig.text(.085,.035,'Other-agent tracked state age: 0.5 s.  Error: one held 0.2 s interval, before ego goal and first contact risk.',fontsize=9,color='#4c5964')
    fig.subplots_adjust(left=.14,right=.96,top=.81,bottom=.15)
    files=[]
    for suffix in ['svg','png']:
        path=out/('observation_compensation.'+suffix);fig.savefig(path,dpi=170,facecolor='white');files.append(path)
    plt.close(fig)
    receipt={'status':'generated','run_id':pairs['run_id'],'data_sha256':sha(datafile),'plot_script_sha256':sha(Path(__file__)),
        'outputs':{p.name:sha(p) for p in files}}
    (out/'observation_figure_receipt.json').write_text(json.dumps(receipt,indent=2)+'\n','utf-8')
    print(json.dumps(receipt))


if __name__=='__main__':main()
