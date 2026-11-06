"""Show every audited closed-loop outcome and its case-level planning cost."""
import argparse
import hashlib
import json
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle, Patch


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    data = json.loads(args.data.read_text()); args.out.mkdir(exist_ok=False)
    plt.rcParams.update({'font.family':'DejaVu Sans', 'font.size':11, 'svg.fonttype':'none',
                         'svg.hashsalt':'frozen_factorial24_outcomes_v1', 'axes.spines.top':False,
                         'axes.spines.right':False})
    fig, (matrix, cost) = plt.subplots(1, 2, figsize=(14, 4.7), gridspec_kw={'width_ratios':[3.8,1.]})
    fig.subplots_adjust(left=.15, right=.97, top=.75, bottom=.22, wspace=.3)
    colors = {'completed':'#c9e4d7', 'collision':'#f1c2c0', 'timeout':'#f4dfae'}
    variants = ['early_small','early_large','late_small','late_large']; controllers = ['p_hold','pi_hold']
    methods = ['cv','mlp_conditional','mlp_unconditioned']
    names = ['CV\n8 completed','Conditional MLP\n6 completed / 2 contacts','Unconditioned MLP\n8 timeouts']
    indexed = {(c['variant'],c['post_handoff_controller'],c['method']):c for c in data['cases']}
    assert len(indexed) == 24
    for i, method in enumerate(methods):
        for j, (variant, controller) in enumerate((v,c) for v in variants for c in controllers):
            case = indexed[variant,controller,method]; status = 'collision' if case['collision'] else case['status']
            value = case['first_sensor_contact_s'] if status == 'collision' else case['both_goals_time_s']
            assert value is not None
            matrix.add_patch(Rectangle((j-.48,i-.45),.96,.9,facecolor=colors[status],edgecolor='white',linewidth=1))
            matrix.text(j,i,('%.2f'%value)+('*' if status == 'collision' else ''),ha='center',va='center',fontsize=12,color='#233746')
    matrix.set(xlim=(-.5,7.5),ylim=(2.5,-.5),yticks=range(3),yticklabels=names,xticks=range(8),
               xticklabels=[name+'\n'+controller for name in ['Early-small','Early-large','Late-small','Late-large'] for controller in ['P','PI']])
    matrix.xaxis.tick_top(); matrix.tick_params(axis='both',length=0,pad=10,labelsize=10)
    for spine in matrix.spines.values():spine.set_visible(False)
    means = [next(x['mean_case_planning_ms'] for x in data['method_summaries'] if x['method'] == m) for m in methods]
    bars = cost.barh(range(3),means,.55,color='#657f98')
    cost.bar_label(bars,fmt='%.3f',padding=4,fontsize=10)
    cost.set(ylim=(2.5,-.5),xlim=(0,3.65),yticks=[],xlabel='Planning time (ms)')
    cost.set_title('Mean per case',fontsize=11,pad=25);cost.spines['left'].set_visible(False)
    cost.set_axisbelow(True);cost.grid(axis='x',color='#e1e7eb',linewidth=.7)
    fig.text(.04,.94,'Frozen prediction models in closed loop',fontsize=17,weight='bold',color='#203a4e')
    fig.text(.04,.875,'24 episodes  |  four readiness-gap fixtures  |  P and PI ego controllers',fontsize=11,color='#536878')
    fig.legend(handles=[Patch(facecolor=colors[s],label=label) for s,label in [('completed','Completed'),('collision','Contact'),('timeout','Timeout')]],
               loc='lower left',bbox_to_anchor=(.14,.105),ncol=3,frameon=False,fontsize=10)
    fig.text(.15,.065,'Cell values: both-goal time (s); * first sensor contact. Completed episodes include the required 2 s safety observation.',fontsize=9,color='#536878')
    fig.text(.15,.025,'Timeout episodes reached both goals but had only 0.60-1.70 s of safety observation within the 30 s budget.',fontsize=9,color='#536878')
    for suffix in ['svg','png']:
        fig.savefig(args.out/('factorial24_outcomes.'+suffix),dpi=160,facecolor='white',metadata={'Date':None} if suffix == 'svg' else None)
    plt.close(fig)
    proof = {'status':'rendered','data_sha256':sha(args.data),'plot_source_sha256':sha(Path(__file__)),
             'source_evidence_sha256':data['source_evidence_sha256'],
             'figure_sha256':{suffix:sha(args.out/('factorial24_outcomes.'+suffix)) for suffix in ['svg','png']}}
    (args.out/'figure_receipt.json').write_text(json.dumps(proof,indent=2)+'\n')
    print(json.dumps({'status':'rendered','episodes':24}))


if __name__ == '__main__':
    main()
