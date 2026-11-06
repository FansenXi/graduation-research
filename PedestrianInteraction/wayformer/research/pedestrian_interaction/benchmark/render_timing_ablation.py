"""Render the audited six-candidate motion-transition ablation."""
import argparse,json
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from calibrate_event_features import digest,save


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['original','original-audit','ablation','ablation-audit','output']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args()
    for metrics,audit in [(args.original,args.original_audit),(args.ablation,args.ablation_audit)]:
        check=json.loads((audit/'summary.json').read_text())
        if not check['passed'] or check['metric_summary_sha256']!=digest(metrics/'summary.json'):raise ValueError('Matching full metric audit required')
    records=json.loads((args.original/'fixed_lead_macro_metrics.json').read_text())+json.loads((args.ablation/'fixed_lead_macro_metrics.json').read_text())
    kinds=['start','stop','turn','reverse'];methods=['multimodal_cv_6','immediate_transition_6','delayed_transition_6'];labels=['Constant-motion CV modes','Immediate transitions','Delayed transitions'];colors=['#aab9c2','#34678d','#c78a35']
    chosen={(r['method'],r['event_type']):r for r in records if r['source_role']=='reserved_test' and r['quality_scope']=='multi_frame_supported' and r['horizon_s']==3 and r['lead_s']=='all_leads' and r['event_type'] in kinds and r['method'] in methods}
    args.output.mkdir(parents=True,exist_ok=False);plt.rcParams.update({'font.size':11,'axes.spines.top':False,'axes.spines.right':False,'pdf.fonttype':42,'svg.fonttype':'none'})
    fig,ax=plt.subplots(figsize=(10,4.9));x=np.arange(4);width=.24
    for m,(method,label,color) in enumerate(zip(methods,labels,colors)):
        values=[100*chosen[(method,kind)]['candidate_event_coverage'] for kind in kinds];bars=ax.bar(x+(m-1)*width,values,width=.22,color=color,label=label)
        for bar,value in zip(bars,values):
            ax.text(bar.get_x()+bar.get_width()/2,bar.get_height()+1.4,f'{value:.1f}',ha='center',fontsize=9)
    counts=[chosen[(methods[0],kind)]['probability']['known'] for kind in kinds]
    ax.set_xticks(x,[kind.title()+f'\n{count} anchors' for kind,count in zip(kinds,counts)])
    ax.set(ylabel='Complete-event candidate coverage (%)',ylim=(0,101),title='Six candidates: motion transitions and their start times')
    ax.set_axisbelow(True);ax.grid(axis='y',color='#e4e4e4',lw=.7);ax.legend(frameon=False,loc='upper left',ncol=3,fontsize=9)
    fig.text(.5,.015,'3s event query; reserved source; class/event weights; full confirmation context',ha='center',fontsize=9,color='#555555')
    fig.tight_layout(rect=[0,.04,1,1]);outputs=[]
    for suffix in ['png','svg','pdf']:
        path=args.output/('event_candidate_coverage.'+suffix);fig.savefig(path,dpi=160,bbox_inches='tight');outputs.append(dict(path=str(path),sha256=digest(path)))
    plt.close(fig)
    save(args.output/'manifest.json',dict(status='RENDERED_PENDING_VISUAL_INSPECTION',original_summary_sha256=digest(args.original/'summary.json'),ablation_summary_sha256=digest(args.ablation/'summary.json'),outputs=outputs))
    print(json.dumps(dict(status='RENDERED_PENDING_VISUAL_INSPECTION',outputs=len(outputs))))


if __name__=='__main__':main()
