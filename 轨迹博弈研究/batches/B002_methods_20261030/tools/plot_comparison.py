"""Plot both agents' actual goal times for the common-input planner comparison."""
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


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--summary',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();data=json.loads(args.summary.read_text());args.out.mkdir(parents=True,exist_ok=True)
    entries={(e['family'],e['initial_variant'],e['method']):e for e in data['episodes']}
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':10,'axes.spines.top':False,
        'axes.spines.right':False,'svg.fonttype':'none'})
    fig,axes=plt.subplots(1,3,figsize=(13.6,4.9),sharex=True,sharey=True)
    families=['vehicle_merge','pedestrian_cross','bicycle_cross'];titles=['Vehicle merge','Pedestrian crossing','Bicycle crossing']
    blue='#1764ad';orange='#cf781f';red='#ba3535';labels=[]
    for column,(family,title) in enumerate(zip(families,titles)):
        ax=axes[column];position=0
        for variant in ['nominal','near','far']:
            for method,name in [('cv','CV'),('response','Response')]:
                entry=entries[(family,variant,method)];ego=entry['ego_goal_time_s'];other=entry['other_goal_time_s']
                if column==0:labels.append(f'{variant} / {name}')
                if ego is not None and other is not None:ax.plot([ego,other],[position,position],color='#8b969d',lw=1.6,zorder=1)
                if ego is not None:ax.scatter(ego,position,s=40,color=blue,marker='o',zorder=3)
                else:
                    end=entry['simulation_duration_s'];ax.scatter(end,position,s=44,color=red,marker='>',zorder=3)
                    ax.text(end-.3,position-.16,'timeout',ha='right',va='bottom',fontsize=8,color=red)
                if other is not None:ax.scatter(other,position,s=38,color=orange,marker='s',zorder=3)
                position+=1
            if variant!='far':ax.axhline(position-.5,color='#dddddd',lw=.8)
        ax.set_title(title,pad=12);ax.set_xlim(0,25);ax.set_xticks([0,5,10,15,20,24]);ax.set_ylim(5.6,-.6)
        ax.set_xlabel('Simulation time (s)');ax.grid(axis='x',alpha=.15);ax.tick_params(axis='y',length=0)
    axes[0].set_yticks(range(6));axes[0].set_yticklabels(labels)
    handles=[Line2D([],[],marker='o',color=blue,linestyle='',label='Ego goal'),
        Line2D([],[],marker='s',color=orange,linestyle='',label='Other goal'),
        Line2D([],[],marker='>',color=red,linestyle='',label='Ego goal not reached within budget')]
    fig.legend(handles=handles,loc='upper center',ncol=3,frameon=False,bbox_to_anchor=(.55,1.01),fontsize=10)
    fig.tight_layout(rect=[0,0,1,.91]);outputs=[]
    for extension in ['svg','png']:
        path=args.out/('paired_goal_times.'+extension);fig.savefig(path,dpi=170);outputs.append(path)
    plt.close(fig)
    receipt={'run_id':data['run_id'],'backend':'Matplotlib Agg CPU','matplotlib':matplotlib.__version__,
        'source_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'summary_sha256':hashlib.sha256(args.summary.read_bytes()).hexdigest(),
        'files':[{'path':p.name,'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in outputs]}
    (args.out/'comparison_plot_receipt.json').write_text(json.dumps(receipt,indent=2))
    print(json.dumps(receipt))


if __name__=='__main__':main()
