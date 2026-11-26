"""Plot every scientific outcome and planner cost in an audited independent run."""
import argparse
import hashlib
import json
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle,Patch


def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--data',type=Path,required=True); parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args(); data = json.loads(args.data.read_text('utf-8'))
    assert data['status'] == 'passed' and data['audit_sha256'] and data['evaluation_sha256']
    methods = [s['method'] for s in data['method_summaries']]
    fixtures = list(dict.fromkeys((c['variant'],c['NPC_style']) for c in data['cases']))
    indexed = {(c['variant'],c['NPC_style'],c['method']):c for c in data['cases']}
    assert len(indexed) == len(data['cases']) == len(methods)*len(fixtures)
    assert data['matched_groups'] == len(fixtures)
    args.out.mkdir(exist_ok=False)
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':11,'svg.fonttype':'none',
                         'svg.hashsalt':'independent_outcomes_v1','axes.spines.top':False,'axes.spines.right':False})
    fig,(matrix,cost) = plt.subplots(1,2,figsize=(max(11.8,len(fixtures)*1.1+7.5),max(4.8,len(methods)*.6+2.4)),
                                   gridspec_kw={'width_ratios':[max(2.3,len(fixtures)*.63),1.2]})
    fig.subplots_adjust(left=.19,right=.97,top=.74,bottom=.27,wspace=.28)
    colors = {'completed':'#c9e4d7','collision':'#f1c2c0','timeout':'#f4dfae','overlap':'#e0c8e6'}
    names = {'cv':'CV','mlp_conditional':'Conditional MLP','mlp_unconditioned':'Unconditioned MLP',
             'segmented_response':'Segmented response','observed_tree':'Observed tree',
             'action_hold':'Hold 1.5 m/s','action_yield':'Stop 0 m/s','action_medium':'Target 3 m/s','action_fast':'Target 6 m/s'}
    used = set()
    for i,method in enumerate(methods):
        for j,fixture in enumerate(fixtures):
            case = indexed[fixture[0],fixture[1],method]
            status = 'collision' if case['collision'] else ('overlap' if case['peak_overlap_m2'] > 1e-10 else case['status'])
            assert status in colors; used.add(status)
            label = '%.2f'%case['both_goals_time_s'] if status == 'completed' else {'collision':'Contact','timeout':'Timeout','overlap':'Overlap'}[status]
            matrix.add_patch(Rectangle((j-.48,i-.45),.96,.9,facecolor=colors[status],edgecolor='white'))
            matrix.text(j,i,label,ha='center',va='center',fontsize=11,color='#233746')
    labels = [(''+v.removeprefix('approach')+' s approach\n'+s.replace('_',' ').title()) for v,s in fixtures]
    matrix.set(xlim=(-.5,len(fixtures)-.5),ylim=(len(methods)-.5,-.5),yticks=range(len(methods)),
               yticklabels=[names.get(m,m) for m in methods],xticks=range(len(fixtures)),xticklabels=labels)
    matrix.xaxis.tick_top(); matrix.tick_params(axis='both',length=0,pad=10,labelsize=10)
    for spine in matrix.spines.values(): spine.set_visible(False)
    means = [s['mean_planning_ms'] for s in data['method_summaries']]
    bars = cost.barh(range(len(methods)),means,.56,color='#657f98');cost.bar_label(bars,fmt='%.3f',padding=4,fontsize=10)
    cost.set(ylim=(len(methods)-.5,-.5),yticks=[],xlim=(0,max([.001]+means)*1.28),xlabel='Planning time (ms)')
    cost.set_title('Mean per case',fontsize=11,pad=26);cost.spines['left'].set_visible(False)
    cost.set_axisbelow(True);cost.grid(axis='x',color='#e1e7eb',linewidth=.7)
    fig.text(.04,.94,'Independent NPC: actions, methods and task outcomes',fontsize=17,weight='bold',color='#203a4e')
    fig.text(.04,.875,f"{len(data['cases'])} episodes  |  {len(fixtures)} matched approach/style groups  |  PI ego control",fontsize=11,color='#536878')
    fig.legend(handles=[Patch(facecolor=colors[s],label=l) for s,l in [('completed','Completed'),('collision','Contact'),('timeout','Timeout'),('overlap','Footprint overlap')] if s in used],
               loc='lower left',bbox_to_anchor=(.18,.14),ncol=4,frameon=False,fontsize=10)
    fig.text(.19,.09,'Cells: both-goal time (s), or the recorded terminal/risk status. Completion includes the required safety observation.',fontsize=9,color='#536878')
    fig.text(.19,.045,'Planning cost covers the decision module; sensor capture and driving-model inference are recorded separately.',fontsize=9,color='#536878')
    for suffix in ['svg','png']:
        fig.savefig(args.out/('independent_outcomes.'+suffix),dpi=160,facecolor='white',metadata={'Date':None} if suffix == 'svg' else None)
    plt.close(fig)
    proof = {'status':'rendered','run_id':data['run_id'],'cases':len(data['cases']),
             'data_sha256':sha(args.data),'plot_source_sha256':sha(Path(__file__)),
             'audit_sha256':data['audit_sha256'],'evaluation_sha256':data['evaluation_sha256'],
             'figure_sha256':{s:sha(args.out/('independent_outcomes.'+s)) for s in ['svg','png']}}
    (args.out/'figure_receipt.json').write_text(json.dumps(proof,indent=2)+'\n','utf-8')
    print(json.dumps({'status':'rendered','cases':len(data['cases']),'groups':len(fixtures)}))


if __name__ == '__main__': main()
