"""Plot every matched physical pair, retaining contact and incomplete outcomes."""
import argparse,hashlib,json
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--run',type=Path,required=True);ap.add_argument('--audit',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);a=ap.parse_args()
    audit=json.loads(a.audit.read_text());assert audit['status']=='passed' and not a.out.exists()
    cases=audit['cases'];groups=sorted({(c['family'],c['variant']) for c in cases});seeds=sorted({c['seed'] for c in cases})
    fig,axes=plt.subplots(len(groups),len(seeds),figsize=(max(7.,4.5*len(seeds)),3.0*len(groups)+1.5),squeeze=False,sharex=True,sharey=True)
    color={'hold':'#8653a5','yield':'#168b8b'};inputs={};all_y=[]
    for ri,key in enumerate(groups):
        for ci,seed in enumerate(seeds):
            ax=axes[ri,ci];selected=[c for c in cases if (c['family'],c['variant'],c['seed'])==(*key,seed)]
            for case in selected:
                path=a.run/case['episode_id']/'steps.jsonl';data=[json.loads(x) for x in path.read_text().splitlines()]
                inputs[case['episode_id']]=hashlib.sha256(path.read_bytes()).hexdigest()
                t=[x['time_s'] for x in data];y=[x['NPC_projection']['lateral_m'] for x in data];all_y+=y
                ax.plot(t,y,color=color[case['method']],lw=1.8,label=case['method'])
                ax.plot(t[-1],y[-1],marker='o' if case['status']=='completed' else 'x',color=color[case['method']],ms=7)
                ax.text(.98,.96-(0 if case['method']=='hold' else .11),case['method']+': '+case['status'],ha='right',va='top',transform=ax.transAxes,color=color[case['method']],fontsize=9)
            family='Pedestrian' if key[0]=='pedestrian_cross' else 'Cyclist'
            ax.set_title(f'{family} / {key[1]} / seed {seed}',fontsize=10);ax.axhline(0,color='#9ca9b2',lw=.7,ls=':');ax.axhline(-6,color='#9ca9b2',lw=.7,ls='--')
            ax.set_xlim(0,25);ax.grid(alpha=.2)
            if ci==0:ax.set_ylabel('Measured lateral position (m)')
            if ri==len(groups)-1:ax.set_xlabel('Simulation time (s)')
    axes[0,0].set_ylim(min(-6.5,min(all_y)-.4),5)
    fig.suptitle('Learned VRU: paired motion',x=.09,y=.985,ha='left',fontsize=17,fontweight='bold',color='#233d4d')
    fig.text(.09,.945,f'{len(cases)} episodes | matched initial states and random draws',fontsize=10,color='#607383')
    fig.text(.09,.045,'Curves: measured motion. Dashed line: crossing goal.',fontsize=9,color='#607383')
    fig.text(.09,.02,'Crosses retain contact, overlap and incomplete outcomes.',fontsize=9,color='#607383')
    fig.subplots_adjust(left=.09,right=.98,bottom=.14,top=.88,hspace=.38,wspace=.20);a.out.mkdir(parents=True)
    for ext in ['svg','png']:fig.savefig(a.out/('VRU_pairs.'+ext),dpi=160,facecolor='white')
    proof={'status':'rendered','cases':len(cases),'audit_sha256':hashlib.sha256(a.audit.read_bytes()).hexdigest(),
           'input_steps_sha256':inputs,'analysis_source_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
           'figure_sha256':{ext:hashlib.sha256((a.out/('VRU_pairs.'+ext)).read_bytes()).hexdigest() for ext in ['svg','png']}}
    (a.out/'figure_receipt.json').write_text(json.dumps(proof,indent=2)+'\n');print(json.dumps({'status':'rendered','cases':len(cases)}))


if __name__=='__main__':main()
