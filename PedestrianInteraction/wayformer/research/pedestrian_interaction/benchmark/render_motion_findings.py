"""Render audited motion-benchmark comparisons as exportable research figures."""
import argparse
import json
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from calibrate_event_features import digest,save

ORDER=['history_fit_cv_1s','multimodal_cv_6','damped_causal_state','bicycle_1s_epoch54','vehicle_v3_2s_6p5s','vehicle_1s_epoch162','stationary']
LABELS=['History CV','6-mode CV','Damped state','Bicycle weights','Vehicle V3','Old vehicle','Stationary']


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['metrics','audit','output']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();audit=json.loads((args.audit/'summary.json').read_text())
    if audit['status']!='COMPLETE' or not audit['passed'] or audit['metric_summary_sha256']!=digest(args.metrics/'summary.json'):raise ValueError('Audited matching metric summary required')
    natural=json.loads((args.metrics/'natural_trajectory_metrics.json').read_text());macro=json.loads((args.metrics/'fixed_lead_macro_metrics.json').read_text());warnings=json.loads((args.metrics/'warning_metrics.json').read_text())
    args.output.mkdir(parents=True,exist_ok=False);plt.rcParams.update({'font.size':10,'axes.spines.top':False,'axes.spines.right':False,'pdf.fonttype':42,'svg.fonttype':'none'})
    overall={r['method']:r for r in natural if r['source_role']=='reserved_test' and r['horizon_s']==6}
    event={r['method']:r for r in macro if r['source_role']=='reserved_test' and r['horizon_s']==3 and r['quality_scope']=='multi_frame_supported' and r['event_type']=='all_classes' and r['lead_s']=='all_leads'}
    fig,axes=plt.subplots(1,2,figsize=(11,4.7),sharey=True);y=np.arange(len(ORDER))
    for ax,records,key,title in [(axes[0],overall,'metrics','6s forecasts: all eligible windows'),(axes[1],event,'trajectory_metrics','3s forecasts: before motion events')]:
        top=[records[m][key][0] for m in ORDER];best=[records[m][key][2] for m in ORDER]
        ax.barh(y-.15,top,height=.28,color='#34678d',label='Top1');ax.barh(y+.15,best,height=.28,color='#a6bed0',label='Best candidate (at most 6)')
        ax.set_title(title,pad=24);ax.set_xlabel('ADE (m)');ax.set_axisbelow(True);ax.grid(axis='x',color='#e4e4e4',linewidth=.7)
        for i,value in enumerate(top):ax.text(value+.015,i-.15,f'{value:.3f}',va='center',fontsize=8,color='#1e4059')
        ax.set_xlim(0,max(top)*1.16)
    axes[0].set_yticks(y,LABELS);axes[0].invert_yaxis();axes[0].text(.5,1.025,f"{overall[ORDER[0]]['windows']:,} windows",transform=axes[0].transAxes,ha='center',fontsize=9,color='#555555')
    e=event[ORDER[0]];axes[1].text(.5,1.025,f"{e['events']:,} event units; {e['associations']:,} anchors; class/event macro",transform=axes[1].transAxes,ha='center',fontsize=9,color='#555555')
    axes[1].legend(loc='lower right',fontsize=8,frameon=False);fig.tight_layout(w_pad=2.5)
    outputs=[]
    for suffix in ['png','svg','pdf']:
        p=args.output/('trajectory_comparison.'+suffix);fig.savefig(p,dpi=180,bbox_inches='tight');outputs.append(p)
    plt.close(fig)
    kinds=['start','stop','turn','reverse'];selected={(r['method'],r['event_type']):r for r in warnings if r['source_role']=='reserved_test' and r['quality_scope']=='multi_frame_supported' and r['horizon_s']==3 and r['budget']==.5}
    values=np.array([[selected[(m,k)]['observable_event_recall']*100 for k in kinds] for m in ORDER])
    counts=[]
    for kind in kinds:
        n={selected[(m,kind)]['observable_events'] for m in ORDER}
        if len(n)!=1:raise ValueError('Warning methods do not share the same observable event cohort')
        counts.append(n.pop())
    fig,ax=plt.subplots(figsize=(7.8,4.6));picture=ax.imshow(values,cmap='Blues',vmin=0,vmax=max(2.1,float(values.max())),aspect='auto')
    ax.set_yticks(np.arange(len(ORDER)),LABELS);ax.set_xticks(np.arange(4),[f'{k.title()}\nN={n}' for k,n in zip(kinds,counts)])
    for i in range(len(ORDER)):
        for j in range(4):ax.text(j,i,'0' if values[i,j]==0 else f'{values[i,j]:.1f}%',ha='center',va='center',color='white' if values[i,j]>1.3 else '#17354a',fontsize=10)
    ax.set_title('Sustained advance warnings on the reserved test set',pad=28)
    ax.text(.5,1.025,'3s query; thresholds frozen at a development budget of 0.5 episodes/person/min',transform=ax.transAxes,ha='center',fontsize=8,color='#555555')
    colorbar=fig.colorbar(picture,ax=ax,pad=.035);colorbar.set_label('Observable event recall (%)');fig.tight_layout()
    for suffix in ['png','svg','pdf']:
        p=args.output/('sustained_warning_recall.'+suffix);fig.savefig(p,dpi=180,bbox_inches='tight');outputs.append(p)
    plt.close(fig)
    result=dict(status='RENDERED_PENDING_VISUAL_INSPECTION',source_metric_summary_sha256=digest(args.metrics/'summary.json'),source_audit_summary_sha256=digest(args.audit/'summary.json'),
        files=[dict(path=str(p),sha256=digest(p)) for p in outputs],trajectory_units='Natural windows; independent event/class macro at fixed leads',warning_units=dict(event_types=kinds,observable_events=counts,budget_selection_role='development'))
    save(args.output/'manifest.json',result);print(json.dumps(dict(status=result['status'],files=len(outputs))))


if __name__=='__main__':main()
