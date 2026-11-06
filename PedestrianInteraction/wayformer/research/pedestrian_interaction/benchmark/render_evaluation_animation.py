"""Render case review figures and GIF animations from audited demo data, CPU only."""
import argparse,json,time
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.animation import FuncAnimation,PillowWriter
from calibrate_event_features import digest,save


def bounds(ax,paths):
    xy=np.concatenate(paths);lo=xy.min(axis=0);hi=xy.max(axis=0);mid=(lo+hi)/2;span=max(2.,float((hi-lo).max()))*1.22
    ax.set(xlim=mid[0]+np.array([-.5,.5])*span,ylim=mid[1]+np.array([-.5,.5])*span,xlabel='Local lateral position (m)',ylabel='Local forward position (m)')
    ax.set_aspect('equal',adjustable='box');ax.grid(lw=.5,color='#e6e8eb');ax.spines[['top','right']].set_visible(False)


def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--data',type=Path,required=True);ap.add_argument('--output',type=Path,required=True);a=ap.parse_args();a.output.mkdir(parents=True,exist_ok=False);started=time.time();d=json.loads(a.data.read_text())
    cases={c['id']:c for c in d['real']};selected=[('C006','Starting: a useful alternative is available'),('C007','Stopping: the learned model is closer'),('C012','Turning: direction and timing both matter'),('C001','Reversing: future direction changes')]
    plt.rcParams.update({'font.size':10,'pdf.fonttype':42,'svg.fonttype':'none'})
    fig,axes=plt.subplots(2,2,figsize=(11.5,8.2));moving=[]
    for ax,(identifier,title) in zip(axes.flat,selected):
        c=cases[identifier];m=c['models']['bicycle_1s_epoch54'];history=np.array(c['history']);gt=np.array(c['future']);cv=np.array(c['models']['history_fit_cv_1s']['paths'][0]);pred=np.array(m['paths'][m['top']]);best=np.array(m['paths'][m['best']])
        ax.plot(*history.T,color='#9098a0',lw=2,label='Observed history');ax.plot(*gt.T,color='#25292f',ls='--',lw=2,label='Recorded future');ax.plot(*cv.T,color='#31688e',lw=2,label='Constant velocity');ax.plot(*pred.T,color='#ce8a2e',lw=2.2,label='Model first choice')
        if m['best']!=m['top']:ax.plot(*best.T,color='#49917a',ls=':',lw=1.7,label='Best alternative (after observing truth)')
        markers=[ax.plot([],[],marker='o',color=color,ms=6,ls='')[0] for color in ['#25292f','#31688e','#ce8a2e']]
        moving.append((markers,[gt,cv,pred]));bounds(ax,[history,gt,cv,pred,best]);ax.set_title(title+'\n3s average error: constant velocity %.2fm | model %.2fm'%(c['models']['history_fit_cv_1s']['metrics_3s'][0],m['metrics_3s'][0]))
    time_label=fig.suptitle('Frozen predictions from the same observation time | replay 0.0s',fontsize=13,y=.99)
    handles,labels=axes.flat[0].get_legend_handles_labels();fig.legend(handles,labels,loc='lower center',ncol=3,frameon=False,fontsize=9)
    fig.tight_layout(rect=[0,.075,1,.95])
    def frame(i):
        k=min(i,50)
        for markers,paths in moving:
            for marker,path in zip(markers,paths):marker.set_data([path[k,0]],[path[k,1]])
        time_label.set_text(f'Frozen predictions from the same observation time | replay {k/10:.1f}s')
        return [time_label,*[p for markers,_ in moving for p in markers]]
    frame(30);fig.savefig(a.output/'recorded_behavior_comparison.png',dpi=150);fig.savefig(a.output/'recorded_behavior_comparison.pdf')
    anim=FuncAnimation(fig,frame,frames=61,interval=100,blit=False);anim.save(a.output/'recorded_behavior_comparison.gif',writer=PillowWriter(fps=10),dpi=95);plt.close(fig)
    c=next(c for c in d['mechanism'] if c['id']=='S0026');fig,axes=plt.subplots(1,3,figsize=(12,4.6));moving=[]
    for ax,p,title in zip(axes,c['plans'],['Maintain speed','Decelerate / yield','Proceed']):
        e=np.array(p['ego']);h=np.array(p['pedestrian']);r=np.array(p['replay']);ax.axhspan(e[0,1]-1,e[0,1]+1,color='#e9ecef',zorder=-2)
        ax.plot(e[:,0],e[:,1],color='#31688e',lw=1,alpha=.4);ax.plot(*r.T,color='#91989e',ls='--',lw=2,label='Fixed replay');ax.plot(*h.T,color='#25292f',lw=2,label='Responsive pedestrian')
        car=plt.Rectangle((e[0,0]-2.45,e[0,1]-1),4.9,2,color='#31688e',alpha=.85);ax.add_patch(car);human=ax.plot([],[],marker='o',color='#25292f',ms=7)[0];ghost=ax.plot([],[],marker='o',color='#91989e',ms=7,mfc='none')[0]
        ax.set(xlim=(-16,12),ylim=(-5,5),xlabel='Vehicle travel direction (m)',ylabel='Lateral position (m)',title=title);ax.set_aspect('equal',adjustable='box');ax.grid(lw=.5,color='#e6e8eb');moving.append((car,human,ghost,e,h,r))
    title=fig.suptitle('Same initial state, different vehicle actions | replay 0.0s',fontsize=13);handles,labels=axes[0].get_legend_handles_labels();fig.legend(handles,labels,loc='lower center',ncol=2,frameon=False);fig.tight_layout(rect=[0,.09,1,.91])
    def frame2(i):
        k=min(i,120)
        for car,human,ghost,e,h,r in moving:car.set_xy((e[k,0]-2.45,e[k,1]-1));human.set_data([h[k,0]],[h[k,1]]);ghost.set_data([r[k,0]],[r[k,1]])
        title.set_text(f'Same initial state, different vehicle actions | replay {k/10:.1f}s')
    frame2(40);fig.savefig(a.output/'paired_interaction_comparison.png',dpi=150)
    FuncAnimation(fig,frame2,frames=131,interval=100,blit=False).save(a.output/'paired_interaction_comparison.gif',writer=PillowWriter(fps=10),dpi=95);plt.close(fig)
    files=[dict(path=str(p),sha256=digest(p),bytes=p.stat().st_size) for p in a.output.iterdir()]
    result=dict(status='RENDERED_PENDING_VISUAL_REVIEW',data_sha256=digest(a.data),files=files,elapsed_s=time.time()-started,physical_gpus=[]);save(a.output/'manifest.json',result);print(json.dumps(dict(status='RENDERED',files=len(files),elapsed_s=result['elapsed_s'])))


if __name__=='__main__':main()
