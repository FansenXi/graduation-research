"""Create vector response plots from terminal CARLA experiment records (CPU)."""
from pathlib import Path
import argparse
import json
import hashlib
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=True)
    pilot=json.loads((args.run/'pilot_summary.json').read_text())
    assert json.loads((args.run/'status.json').read_text())['stage']=='passed'
    config=json.loads((args.run/'config.json').read_text())['baseline_protocol']
    families=['vehicle_merge','pedestrian_cross','bicycle_cross']
    labels=['Vehicle merge','Pedestrian crossing','Bicycle crossing']
    colors={'hold':'#2369a4','yield':'#d17b23'}
    plt.rcParams.update({'font.family':'DejaVu Sans','svg.fonttype':'none','font.size':11,
                         'axes.spines.top':False,'axes.spines.right':False})
    fig,axes=plt.subplots(3,2,figsize=(13,10),constrained_layout=True)
    for i,(family,label) in enumerate(zip(families,labels)):
        for action in ['hold','yield']:
            episode=next(e for e in pilot['episodes'] if e['family']==family and e['condition']=='responsive' and e['action']==action)
            rows=[json.loads(s) for s in (args.run/episode['episode_id']/'steps.jsonl').read_text().splitlines()]
            t=[r['time_s'] for r in rows]
            axes[i,0].plot(t,[r['ego_speed_mps'] for r in rows],color=colors[action],label=f'Ego {action}',linewidth=2)
            axes[i,0].plot(t,[r['other_speed_mps'] for r in rows],color=colors[action],label=f'Other {action}',linestyle='--',linewidth=1.6)
            axes[i,1].plot(t,[r['other_lateral_m'] for r in rows],color=colors[action],label=action.title(),linewidth=2)
        axes[i,0].axvspan(config['intervention_start_s'],config['intervention_end_s'],color='#edf0f2',zorder=-1)
        shared=1.75 if family=='vehicle_merge' else 1.8
        axes[i,1].axhspan(-shared,shared,color='#edf0f2',zorder=-1)
        axes[i,0].set_title(label+' speeds',loc='left',fontweight='bold')
        axes[i,1].set_title(label+' lateral position',loc='left',fontweight='bold')
        axes[i,0].set_ylabel('Speed (m/s)');axes[i,1].set_ylabel('Other lateral position (m)')
        for ax in axes[i]:ax.set_xlabel('Time (s)');ax.grid(alpha=.18);ax.set_xlim(left=0)
        axes[i,0].legend(loc='upper right',ncol=2,fontsize=9)
        axes[i,1].legend(loc='upper right',fontsize=10)
    fig.suptitle('Executed ego actions change independent participant responses',fontsize=16,fontweight='bold')
    paths=[]
    for suffix in ['svg','png']:
        path=args.out/('paired_response_curves.'+suffix);fig.savefig(path,dpi=150);paths.append(path)
    plt.close(fig)
    receipt={'matplotlib_version':matplotlib.__version__,'run_id':args.run.name,
        'source_episodes':[e['episode_id'] for e in pilot['episodes']],
        'files':[{'path':p.name,'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in paths]}
    (args.out/'plot_receipt.json').write_text(json.dumps(receipt,indent=2))
    print(json.dumps(receipt))


if __name__=='__main__':main()
