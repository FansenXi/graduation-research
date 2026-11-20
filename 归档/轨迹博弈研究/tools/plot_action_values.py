"""Plot actual two-goal time tradeoffs of safe completed fixed actions."""
import argparse
import hashlib
import json
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D


def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--data',type=Path,required=True); parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args(); data = json.loads(args.data.read_text('utf-8')); assert data['status'] == 'passed'
    groups = data['groups']; variants = list(dict.fromkeys(g['variant'] for g in groups)); styles = list(dict.fromkeys(g['NPC_style'] for g in groups))
    assert len(groups) == len(variants)*len(styles)
    methods = list(dict.fromkeys(c['method'] for g in groups for c in g['cases']))
    colors = {'action_hold':'#4f7c9a','action_yield':'#8a9198','action_medium':'#cf8b51','action_fast':'#4f9675'}
    speeds = data['definition']['action_targets_mps']; assert set(methods) <= set(colors)
    feasible = [c for g in groups for c in g['cases'] if c['method'] in g['feasible_actions']]
    x = [c['ego_goal_time_s'] for c in feasible]; y = [c['NPC_goal_time_s'] for c in feasible]
    xmin,xmax = (min(x)-1.,max(x)+1.) if x else (0.,30.)
    ymin,ymax = (min(y)-1.,max(y)+1.) if y else (0.,30.)
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':10,'svg.fonttype':'none','svg.hashsalt':'fixed_action_values_v1',
                         'axes.spines.top':False,'axes.spines.right':False})
    fig,axes = plt.subplots(len(variants),len(styles),figsize=(5.2*len(styles)+1.2,2.4*len(variants)+2.),squeeze=False,sharex=True,sharey=True)
    fig.subplots_adjust(left=.13,right=.97,top=.80,bottom=.11,wspace=.18,hspace=.43)
    offsets = {'action_hold':(7,6),'action_yield':(7,-13),'action_medium':(-18,7),'action_fast':(7,-13)}
    for i,variant in enumerate(variants):
        for j,style in enumerate(styles):
            group = next(g for g in groups if g['variant']==variant and g['NPC_style']==style);ax = axes[i,j]
            bad = []
            for case in group['cases']:
                method = case['method']
                if method not in group['feasible_actions']:
                    bad.append('%g m/s: %s'%(speeds[method],{'collision':'contact'}.get(case['status'],case['status'])));continue
                px,py = case['ego_goal_time_s'],case['NPC_goal_time_s']
                if method in group['pareto_actions_on_two_goal_times']:
                    ax.scatter([px],[py],s=150,facecolors='none',edgecolors='#253f53',linewidths=1.2,zorder=2)
                ax.scatter([px],[py],s=52,color=colors[method],edgecolors='white',linewidths=.6,zorder=3)
                ax.annotate('%g'%speeds[method],(px,py),xytext=offsets[method],textcoords='offset points',color=colors[method],fontsize=10)
            if bad: ax.text(.025,.97,'\n'.join(bad),transform=ax.transAxes,ha='left',va='top',fontsize=9,color='#a34f4f')
            ax.set(xlim=(xmin,xmax),ylim=(ymin,ymax));ax.set_axisbelow(True);ax.grid(color='#e0e6eb',linewidth=.65)
            ax.set_title(variant.removeprefix('approach')+' s approach / '+style.replace('_',' ').title(),loc='left',fontsize=11,pad=9)
            if j==0: ax.set_ylabel('NPC goal time (s)')
            if i==len(variants)-1: ax.set_xlabel('Ego goal time (s)')
    fig.text(.08,.965,'Fixed targets: goal-time tradeoffs',fontsize=16,weight='bold',color='#203a4e')
    fig.text(.08,.925,'Lower-left points reach both goals earlier; points show safe completions.',fontsize=10,color='#536878')
    handles = [Line2D([0],[0],marker='o',linestyle='',color=colors[m],markersize=6,label='%g m/s'%speeds[m]) for m in methods]
    handles.append(Line2D([0],[0],marker='o',linestyle='',markerfacecolor='none',color='#253f53',markersize=9,label='Time frontier'))
    fig.legend(handles=handles,loc='upper left',bbox_to_anchor=(.07,.90),ncol=min(5,len(handles)),frameon=False,fontsize=9)
    fig.text(.13,.045,'Rings mark the time frontier; notes retain contacts and timeouts.',fontsize=8.5,color='#536878')
    args.out.mkdir(exist_ok=False)
    for suffix in ['svg','png']:
        fig.savefig(args.out/('action_values.'+suffix),dpi=160,facecolor='white',metadata={'Date':None} if suffix=='svg' else None)
    plt.close(fig)
    receipt = {'status':'rendered','data_sha256':sha(args.data),'plot_source_sha256':sha(Path(__file__)),
               'audit_sha256':data['audit_sha256'],'comparison_sha256':data['comparison_sha256'],
               'figure_sha256':{s:sha(args.out/('action_values.'+s)) for s in ['svg','png']}}
    (args.out/'figure_receipt.json').write_text(json.dumps(receipt,indent=2)+'\n','utf-8')
    print(json.dumps({'status':'rendered','groups':len(groups),'cases':sum(len(g['cases']) for g in groups)}))


if __name__ == '__main__': main()
