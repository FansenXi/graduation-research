"""Plot the completed nominal CV pair and the terminal-profile rear collision."""
from pathlib import Path
import argparse
import hashlib
import json
import os
os.environ['CUDA_VISIBLE_DEVICES']=''
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D


def read(p):return json.loads(p.read_text())
def lines(p):return [json.loads(x) for x in p.read_text().splitlines()]
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=True);inputs=[]
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':10,'axes.spines.top':False,'axes.spines.right':False,'svg.fonttype':'none'})
    fig,axes=plt.subplots(3,2,figsize=(11.5,8.5),sharex=True,sharey='row')
    blue='#1764ad';orange='#cf781f';target='#49958b';red='#b33333';amber='#a17918'
    episodes=[]
    for column,(method,title) in enumerate([('cv','Original candidates'),('cv_terminal','Goal-braking candidates')]):
        name='vehicle_merge_s43_responsive_vnominal_'+method;folder=args.run/name
        summary=read(folder/'summary.json');assert read(folder/'progress.json')['stage'] in ['completed','collision','timeout']
        rows=lines(folder/'steps.jsonl');plans=lines(folder/'plans.jsonl');times=[r['time_s'] for r in rows]
        episodes.append(summary)
        inputs.append({'episode_id':name,'summary_sha256':sha(folder/'summary.json'),'steps_sha256':sha(folder/'steps.jsonl'),'plans_sha256':sha(folder/'plans.jsonl')})
        axes[0,column].plot(times,[r['ego_progress_m'] for r in rows],color=blue,label='Ego')
        axes[0,column].plot(times,[r['other_progress_m'] for r in rows],color=orange,label='Other vehicle')
        axes[0,column].axhline(40.,color='#777777',ls=':',lw=1.)
        axes[0,column].set_title(title+' / '+summary['status'],pad=11)
        axes[1,column].plot(times,[r['ego_speed_mps'] for r in rows],color=blue)
        axes[1,column].plot(times,[r['other_speed_mps'] for r in rows],color=orange)
        axes[1,column].plot(times,[r['ego_target_speed_mps'] or 0. for r in rows],color=target,lw=.9,alpha=.8,label='Ego speed target')
        axes[2,column].plot(times,[r['footprint_clearance_m'] for r in rows],color=blue)
        axes[2,column].axhline(0.,color='#777777',lw=.7)
        all_risky=next((p for p in plans if all(any(h['collision_exposure_s']>0 for h in o['cost']['hypotheses']) for o in p['options'])),None)
        for ax in axes[:,column]:
            ax.grid(alpha=.16);ax.set_xlim(0.,14.3)
            ax.axvline(summary['other_start_time_s'],color='#777777',ls='--',lw=.8)
            if all_risky is not None:ax.axvline(all_risky['step']*.05,color=amber,ls='-.',lw=1.)
            if summary['collision']:ax.axvline(times[-1],color=red,lw=1.3)
        if all_risky is not None:axes[0,column].text(all_risky['step']*.05+.15,46.,'All candidates predict overlap',color=amber,fontsize=8,rotation=0)
        axes[2,column].set_xlabel('Simulation time (s)')
    axes[0,0].set_ylabel('Progress (m)');axes[0,0].set_ylim(-1,49)
    axes[1,0].set_ylabel('Speed (m/s)');axes[1,0].set_ylim(-.25,10.7)
    axes[2,0].set_ylabel('Projected clearance (m)');axes[2,0].set_ylim(-.4,24)
    handles=[Line2D([],[],color=blue,label='Ego'),Line2D([],[],color=orange,label='Other vehicle'),
        Line2D([],[],color=target,lw=1,label='Ego speed target'),Line2D([],[],color='#777777',ls='--',label='Other starts merging'),
        Line2D([],[],color=red,label='Physical collision')]
    fig.legend(handles=handles,loc='upper center',ncol=3,frameon=False,bbox_to_anchor=(.5,.98),fontsize=9)
    fig.tight_layout(rect=[0,0,1,.89]);outputs=[]
    for ext in ['svg','png']:
        path=args.out/('terminal_nominal_cv.'+ext);fig.savefig(path,dpi=170);outputs.append(path)
    plt.close(fig)
    receipt={'run_id':args.run.name,'scope':'Completed nominal CV pair during the ongoing twelve-case run',
        'backend':'Matplotlib Agg CPU','source_sha256':sha(Path(__file__)),'config_sha256':sha(args.run/'config.json'),
        'inputs':inputs,'files':[{'path':p.name,'bytes':p.stat().st_size,'sha256':sha(p)} for p in outputs]}
    (args.out/'terminal_plot_receipt.json').write_text(json.dumps(receipt,indent=2))
    print(json.dumps(receipt))


if __name__=='__main__':main()
