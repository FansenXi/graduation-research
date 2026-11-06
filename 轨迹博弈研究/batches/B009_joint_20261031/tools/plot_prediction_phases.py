"""Export phase-stratified prediction errors as a standalone scientific figure."""
from pathlib import Path
import argparse
import hashlib
import json


def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--short',type=Path,required=True);parser.add_argument('--long',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    values={1.:json.loads(args.short.read_text()),6.:json.loads(args.long.read_text())}
    assert all(v['checks']['status']=='passed' for v in values.values())
    assert len({v['run_id'] for v in values.values()})==1
    plt.rcParams.update({'font.family':'DejaVu Sans','font.size':11,'svg.fonttype':'none','svg.hashsalt':'B009_phases_v1'})
    fig,axes=plt.subplots(2,2,figsize=(10.5,6.8),sharey='row');panels=[];modes=['cv','independent','joint'];colors=['#7D8798','#3578AD','#7F61A8']
    for row,horizon in enumerate([1.,6.]):
        for col,phase in enumerate(['steady','decision_change']):
            ax=axes[row,col];records=[next(x for x in values[horizon]['phase_metrics'] if x['condition']=='responsive' and x['role']=='crosser' and x['horizon_s']==horizon and x['phase']==phase and x['mode']==mode) for mode in modes]
            assert len({x['samples'] for x in records})==1
            heights=[x['expected_distance_m'] for x in records];ax.bar(range(3),heights,color=colors,width=.62,zorder=3)
            ax.set_ylim(0,.8 if row==0 else 4.3);ax.set_xticks(range(3),['Constant velocity','Independent','Joint']);ax.tick_params(axis='both',length=0)
            ax.grid(axis='y',color='#E2E6EA',zorder=0);ax.set_axisbelow(True)
            for spine in ['top','right','left']:ax.spines[spine].set_visible(False)
            ax.spines['bottom'].set_color('#CDD3DB')
            label='steady decisions' if phase=='steady' else 'decision changes'
            ax.set_title(f'{horizon:g} s horizon · {label} (n={records[0]["samples"]})',loc='left',pad=14,fontsize=12)
            for i,y in enumerate(heights):ax.text(i,y+(.025 if row==0 else .13),f'{y:.3f}',ha='center',fontsize=11)
            if col==0:ax.set_ylabel('Expected position error (m)')
            panels.append({'horizon_s':horizon,'phase':phase,'samples':records[0]['samples'],'errors_m':dict(zip(modes,heights))})
    fig.suptitle('Pedestrian prediction across motion phases',x=.075,ha='left',fontsize=17,y=.99)
    fig.subplots_adjust(left=.08,right=.99,top=.90,bottom=.07,hspace=.48,wspace=.12)
    args.out.mkdir(exist_ok=True,parents=True);svg=args.out/'prediction_phases.svg';png=args.out/'prediction_phases.png'
    fig.savefig(svg,metadata={'Date':None});fig.savefig(png,dpi=180);plt.close(fig)
    receipt={'status':'passed','run_id':next(iter(values.values()))['run_id'],'condition':'responsive','role':'crosser','panels':panels,
        'source_sha256':{'short_analysis':sha(args.short),'long_analysis':sha(args.long),'plot_script':sha(Path(__file__))},'output_sha256':{'svg':sha(svg),'png':sha(png)}}
    (args.out/'figure_receipt.json').write_text(json.dumps(receipt,indent=2)+'\n');print(json.dumps({'status':'passed','panels':len(panels)}))


if __name__=='__main__':main()
