"""Plot all audited prior/fallback outcomes and actual target-change counts."""
import argparse
import hashlib
import json
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle, Patch


def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(); data = json.loads(args.data.read_text())
    assert data['status'] == 'passed' and len(data['cases']) == 16
    args.out.mkdir(exist_ok=False)
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':11,'svg.fonttype':'none',
                         'svg.hashsalt':'prior_fallback_factorial16_v1','axes.spines.top':False,'axes.spines.right':False})
    fig, (matrix, counts) = plt.subplots(1,2,figsize=(13.5,5.5),gridspec_kw={'width_ratios':[2.5,1.4]})
    fig.subplots_adjust(left=.19,right=.97,top=.76,bottom=.24,wspace=.25)
    colors = {'completed':'#c9e4d7','collision':'#f1c2c0','timeout':'#f4dfae'}
    methods = ['mlp_conditional','mlp_conditional_motionblend','mlp_conditional_cv_fallback','mlp_conditional_motionblend_cv_fallback']
    labels = ['Conditional MLP','+ motion prior','+ CV fallback','+ prior and fallback']
    columns = [('early_small','p_hold'),('early_small','pi_hold'),('late_large','p_hold'),('late_large','pi_hold')]
    indexed = {(c['variant'],c['controller'],c['method']):c for c in data['cases']}
    assert len(indexed) == 16
    for i, method in enumerate(methods):
        for j, (variant, controller) in enumerate(columns):
            case = indexed[variant,controller,method]
            status = 'collision' if case['collision'] else case['status']
            value = case['first_sensor_contact_s'] if status == 'collision' else case['both_goals_time_s']
            assert value is not None
            matrix.add_patch(Rectangle((j-.48,i-.45),.96,.9,facecolor=colors[status],edgecolor='white'))
            matrix.text(j,i,'%.2f'%value+('*' if status == 'collision' else ''),ha='center',va='center',fontsize=13,color='#233746')
    matrix.set(xlim=(-.5,3.5),ylim=(3.5,-.5),yticks=range(4),yticklabels=labels,
               xticks=range(4),xticklabels=['Early-small\nP','Early-small\nPI','Late-large\nP','Late-large\nPI'])
    matrix.xaxis.tick_top(); matrix.tick_params(axis='both',length=0,pad=11)
    for spine in matrix.spines.values(): spine.set_visible(False)
    summaries = {s['method']:s for s in data['method_summaries']}
    prior = [summaries[m]['prior_changes_pre_gate_target_plans'] for m in methods]
    gate = [summaries[m]['gate_changes_target_plans'] for m in methods]
    for offset, values, color in [(-.17,prior,'#587d9c'),(.17,gate,'#ce895b')]:
        bars = counts.barh([i+offset for i in range(4)],values,.28,color=color)
        counts.bar_label(bars,fmt='%d',padding=3,fontsize=10)
    counts.set(ylim=(3.5,-.5),yticks=[],xlabel='Planning queries',xlim=(0,max([1]+prior+gate)*1.25))
    counts.set_title('Target changed by each module',fontsize=11,pad=28)
    counts.spines['left'].set_visible(False); counts.set_axisbelow(True);counts.grid(axis='x',color='#e1e7eb',linewidth=.7)
    fig.text(.045,.94,'Motion prior and fallback in closed loop',fontsize=17,weight='bold',color='#203a4e')
    fig.text(.045,.875,'16 episodes  |  frozen weights and prior parameters  |  two fixtures, two ego controllers',fontsize=11,color='#536878')
    fig.legend(handles=[Patch(facecolor=colors[s],label=label) for s,label in [('completed','Completed'),('collision','Contact')]],
               loc='lower left',bbox_to_anchor=(.18,.13),ncol=2,frameon=False,fontsize=10)
    counts.legend(handles=[Patch(facecolor='#587d9c',label='Prior, before fallback'),Patch(facecolor='#ce895b',label='Fallback')],
                  loc='upper left',bbox_to_anchor=(-.02,-.16),frameon=False,fontsize=9)
    fig.text(.19,.08,'Cell values: both-goal time (s); * first sensor contact. Completion includes 2 s of safety observation.',fontsize=9,color='#536878')
    fig.text(.19,.04,'Counts compare the saved original, prior-adjusted and final target at the same planning query.',fontsize=9,color='#536878')
    for suffix in ['svg','png']:
        fig.savefig(args.out/('factorial16.'+suffix),dpi=160,facecolor='white',metadata={'Date':None} if suffix == 'svg' else None)
    plt.close(fig)
    receipt = {'status':'rendered','data_sha256':sha(args.data),'plot_source_sha256':sha(Path(__file__)),
               'audit_sha256':data['audit_sha256'],'factor_definition_sha256':data['factor_definition_sha256'],
               'figure_sha256':{s:sha(args.out/('factorial16.'+s)) for s in ['svg','png']}}
    (args.out/'figure_receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
    print(json.dumps({'status':'rendered','episodes':16}))


if __name__ == '__main__': main()
