"""Plot paired measured action and response traces before physical risk."""
import argparse
import hashlib
import json
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D


def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--data',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();data=json.loads(args.data.read_text());assert len(data['cases'])==6
    args.out.mkdir(exist_ok=False)
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':10,'svg.fonttype':'none',
        'svg.hashsalt':'independent_response_geometry_v1','axes.spines.top':False,'axes.spines.right':False})
    fig,axes=plt.subplots(3,2,figsize=(12.5,8.5))
    fig.subplots_adjust(left=.075,right=.98,top=.865,bottom=.14,wspace=.22,hspace=.35)
    colors={'action_hold':'#496f91','action_yield':'#c77746'}
    for i,variant in enumerate(['approach6','approach7','approach8']):
        pair=next(p for p in data['pairs'] if p['variant']==variant)
        for method in ['action_hold','action_yield']:
            case=next(c for c in data['cases'] if c['variant']==variant and c['method']==method)
            t=[x['time_s'] for x in case['samples']]
            style='-' if method=='action_hold' else '--'
            axes[i,0].plot(t,[x['ego_speed_mps'] for x in case['samples']],color=colors[method],linewidth=2,linestyle=style)
            axes[i,1].plot(t,[x['other_progress_m'] for x in case['samples']],color=colors[method],linewidth=2,linestyle=style)
            commit=case['commit_time_s'];axes[i,1].axvline(commit,color=colors[method],linestyle=':',linewidth=1.2)
            axes[i,1].text(commit,.94,'%.2f s'%commit,transform=axes[i,1].get_xaxis_transform(),ha='center',va='top',
                           color=colors[method],fontsize=10,bbox={'facecolor':'white','edgecolor':'none','alpha':.85,'pad':1.})
        handoff=case['handoff_s']
        for j,ax in enumerate(axes[i]):
            ax.axvspan(handoff,handoff+case['action_duration_s'],color='#a9b6be',alpha=.16,zorder=-1)
            ax.set_xlim(*pair['plot_window_s']);ax.set_axisbelow(True);ax.grid(color='#e0e6eb',linewidth=.65)
            ax.set_xlabel('Simulation time (s)');ax.tick_params(length=3)
        axes[i,0].set_ylim(-.25,6.65);axes[i,0].set_ylabel('Ego speed (m/s)')
        axes[i,1].set_ylabel('NPC progress (m)')
        axes[i,0].text(.02,.88,'%d s approach'%int(handoff),transform=axes[i,0].transAxes,color='#253f53',weight='bold',fontsize=11)
    axes[0,0].set_title('Measured ego action',fontsize=12,pad=12)
    axes[0,1].set_title('Measured NPC response and commit time',fontsize=12,pad=12)
    fig.text(.075,.965,'Independent NPC: the same stop action has different effects',fontsize=16,weight='bold',color='#203a4e')
    handles=[Line2D([0],[0],color=colors[m],linewidth=2,linestyle='-' if m=='action_hold' else '--',label=label) for m,label in
             [('action_hold','Hold 1.5 m/s for 6 s'),('action_yield','Stop for 6 s')]]
    fig.legend(handles=handles,loc='upper left',bbox_to_anchor=(.068,.945),ncol=2,frameon=False,fontsize=11)
    fig.text(.075,.052,'Shading: action interval, followed by a 6 m/s release target. Dotted lines: NPC commit times.',fontsize=10,color='#536878')
    fig.text(.075,.025,'All plotted samples precede either paired episode\'s first contact or projected overlap.',fontsize=9,color='#536878')
    for suffix in ['svg','png']:
        fig.savefig(args.out/('response_geometry.'+suffix),dpi=160,facecolor='white',metadata={'Date':None} if suffix=='svg' else None)
    plt.close(fig)
    proof={'status':'rendered','data_sha256':sha(args.data),'plot_source_sha256':sha(Path(__file__)),
        'source_evidence_sha256':data['source_evidence_sha256'],
        'figure_sha256':{suffix:sha(args.out/('response_geometry.'+suffix)) for suffix in ['svg','png']}}
    (args.out/'figure_receipt.json').write_text(json.dumps(proof,indent=2)+'\n')
    print(json.dumps({'status':'rendered','cases':6,'panels':6}))


if __name__=='__main__':main()
