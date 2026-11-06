"""Render source-capped paired event cases from immutable forecasts and dense scores."""
import argparse
from collections import OrderedDict
import json
from pathlib import Path
import time
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from calibrate_event_features import digest, save
from causal_baselines import simple_baselines, damped_state_prediction, history_positions
from forecast_events import mode_probabilities
from score_behavior_motion import trajectory_errors, NATIVE

METHODS = ['history_fit_cv_1s','multimodal_cv_6','bicycle_1s_epoch54','vehicle_v3_2s_6p5s']
LABELS = ['History CV','6-mode CV','Bicycle weights','Vehicle V3']
COLORS = ['#31688e','#47a38e','#d58a24','#a15b9f']
KINDS = ['start','stop','turn','reverse']


def insert_gaps(x,y,max_gap=.15):
    x,y=np.asarray(x,float),np.asarray(y,float)
    breaks=np.flatnonzero(np.diff(x)>max_gap)+1
    return np.insert(x,breaks,np.nan),np.insert(y,breaks,np.nan)


def select_prediction_chunk(index,entries):
    selected=[r for r in entries if index % r['world_size']==r['rank'] and r['first_index']<=index<=r['last_index']]
    if len(selected)!=1:raise ValueError('Case is not in exactly one collected chunk')
    return selected[0]


def load_prediction(index,entries,cache):
    entry=select_prediction_chunk(index,entries);path=entry['path']
    if path not in cache:
        if digest(Path(path))!=entry['sha256']:raise ValueError('Collected prediction chunk changed')
        with np.load(path,allow_pickle=False) as z:cache[path]={key:z[key] for key in ['index','clip_code','track_id','timestamp_us','target_history','gt','gt_mask',*['trajectories_'+m for m in NATIVE],*['logits_'+m for m in NATIVE]]}
        while len(cache)>2:cache.popitem(last=False)
    cache.move_to_end(path);data=cache[path];positions=np.flatnonzero(data['index']==index)
    if len(positions)!=1:raise ValueError('Case global index repeated or absent')
    return {key:values[positions[0]:positions[0]+1] for key,values in data.items()},entry


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['cases','merged','collection','output']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();started=time.time();cases=json.loads(args.cases.read_text());manifest=json.loads((args.merged/'array_manifest.json').read_text())
    source_summary=json.loads((args.merged/'summary.json').read_text())
    if source_summary['array_manifest_sha256']!=digest(args.merged/'array_manifest.json'):raise ValueError('Score release changed')
    data={}
    for key,ref in manifest['arrays'].items():
        if digest(Path(ref['path']))!=ref['sha256']:raise ValueError('Score bytes changed: '+key)
        data[key]=np.load(ref['path'],mmap_mode='r',allow_pickle=False)
    entries=[]
    for path in sorted(args.collection.glob('rank_*/chunks.jsonl')):
        protocol=json.loads((path.parent/'protocol.json').read_text())
        entries.extend(dict(json.loads(line),rank=protocol['rank'],world_size=protocol['world_size']) for line in path.open())
    methods=manifest['methods'];config=manifest['source_protocol']['method_config'];calibration=manifest['source_protocol']['calibration']
    args.output.mkdir(parents=True,exist_ok=False);cache=OrderedDict();records=[]
    plt.rcParams.update({'font.size':10,'axes.spines.top':False,'axes.spines.right':False,'pdf.fonttype':42,'svg.fonttype':'none'})
    for case in cases['cases']:
        index=case['anchor_index'];event=case['event'];kind=KINDS.index(event['event_type']);raw,chunk=load_prediction(index,entries,cache)
        if (int(raw['index'][0])!=index or int(raw['clip_code'][0])!=int(data['clip_code'][index]) or int(raw['timestamp_us'][0])!=case['anchor_timestamp_us'] or int(raw['track_id'][0])!=event['track_id']):raise ValueError('Case source identity differs')
        if not np.all(raw['gt_mask'][0,:50]==1):raise ValueError('Case lacks full confirmation trajectory')
        predictions=simple_baselines(raw['target_history'],80,config)
        predictions['damped_causal_state']=damped_state_prediction(raw['target_history'],80,config,calibration)
        predictions.update({m:raw['trajectories_'+m] for m in NATIVE})
        weights={m:(mode_probabilities(raw['logits_'+m]) if m in NATIVE else np.asarray(config['multimodal_cv']['probabilities'])[None] if m=='multimodal_cv_6' else np.ones((1,1))) for m in methods}
        for m,name in enumerate(methods):
            computed=trajectory_errors(predictions[name],weights[name],raw['gt'],data['trajectory_eligible'][index:index+1])
            if not np.allclose(computed[0,1],data['trajectory_metrics'][index,m,1],atol=1e-6,rtol=1e-6):raise ValueError('Rendered trajectory differs from published score')
        history=history_positions(raw['target_history'])[0];gt=np.concatenate([np.zeros((1,2)),raw['gt'][0,:50]])
        anchor=case['anchor_timestamp_us'];relative_event=(event['event_time_us']-anchor)/1e6
        lo=(event['event_time_lower_us']-anchor)/1e6;hi=(event['event_time_upper_us']-anchor)/1e6
        fig,axes=plt.subplots(2,2,figsize=(12,8),layout='constrained');spatial,speed,prob,onset=axes.flat
        fig.suptitle(f"{case['case_id']}  {event['event_type'].title()} | {case['reason'].replace('_',' ')}\n{event['clip']}  track {event['track_id']} | requested lead {case['requested_lead_s']:g}s",fontsize=12)
        spatial.plot(history[:,0],history[:,1],color='#999999',lw=2,label='Observed history')
        spatial.plot(gt[:,0],gt[:,1],color='#222222',lw=2.5,label='Recorded future')
        spatial.scatter([0],[0],s=24,c='black',zorder=5)
        bike=predictions['bicycle_1s_epoch54'][0,:,:50];top=int(weights['bicycle_1s_epoch54'][0].argmax());oracle=int(np.linalg.norm(bike[:,:30]-gt[None,1:31],axis=2).mean(axis=1).argmin())
        for k,trajectory in enumerate(bike):
            if k not in {top,oracle}:spatial.plot(trajectory[:,0],trajectory[:,1],color='#e8cfa8',lw=.7,alpha=.7)
        cv=predictions['history_fit_cv_1s'][0,0,:50]
        spatial.plot(cv[:,0],cv[:,1],color=COLORS[0],lw=2,label='History CV')
        spatial.plot(bike[top,:,0],bike[top,:,1],color=COLORS[2],lw=2,label=f'Bicycle top1 (mode {top})')
        if oracle!=top:spatial.plot(bike[oracle,:,0],bike[oracle,:,1],color='#b26412',lw=1.8,ls='--',label=f'Bicycle best (mode {oracle})')
        event_xy=np.array([np.interp(relative_event,np.arange(51)*.1,gt[:,d]) for d in range(2)])
        spatial.scatter(*event_xy,marker='x',s=60,c='black',label='Reference event')
        focus=np.concatenate([history,gt,cv,bike[top],bike[oracle]],axis=0)
        bounds=np.stack([focus.min(axis=0),focus.max(axis=0)]);span=np.full(2,max(float((bounds[1]-bounds[0]).max()),2.));center=bounds.mean(axis=0)
        spatial.set(xlabel='Target-local x (m)',ylabel='Target-local y (m)',title='5s trajectories; scores use first 3s',xlim=center[0]+np.array([-.62,.62])*span[0],ylim=center[1]+np.array([-.62,.62])*span[1]);spatial.set_aspect('equal',adjustable='box');spatial.legend(fontsize=8,frameon=False)
        joined=np.concatenate([history,gt[1:]],axis=0);t=np.arange(-20,51)*.1
        speed.plot(t[1:],np.linalg.norm(np.diff(joined,axis=0),axis=1)/.1,color='#aaaaaa',lw=.8,alpha=.7,label='Recorded position increments')
        fit_time=np.arange(11)*.1;fit_time-=fit_time.mean()
        fit_speed=[np.linalg.norm((joined[i-10:i+1]*fit_time[:,None]).sum(axis=0)/(fit_time@fit_time)) for i in range(10,len(joined))]
        speed.plot(t[10:],fit_speed,color='#222222',lw=1.8,label='Recorded 1s position fit')
        for name,k,label,color in [('history_fit_cv_1s',0,'History CV',COLORS[0]),('bicycle_1s_epoch54',top,'Bicycle top1',COLORS[2]),('bicycle_1s_epoch54',oracle,'Bicycle best','#b26412')]:
            xy=np.concatenate([np.zeros((1,2)),predictions[name][0,k,:50]])
            speed.plot(np.arange(1,51)*.1,np.linalg.norm(np.diff(xy,axis=0),axis=1)/.1,color=color,ls='--' if label.endswith('best') else '-',lw=1.3,label=label)
        speed.axvspan(lo,hi,color='#dddddd',alpha=.7);speed.axvline(0,color='#aaaaaa',ls=':');speed.set(xlabel='Time from selected anchor (s)',ylabel='Speed on nominal 10Hz grid (m/s)',title='Motion before and after the event');speed.legend(fontsize=8,frameon=False)
        ix=np.flatnonzero((data['clip_code']==data['clip_code'][index])&(data['track_id']==event['track_id'])&(data['timestamp_us']>=event['event_time_us']-3000000)&(data['timestamp_us']<=event['event_time_us']+500000))
        ix=ix[np.argsort(data['timestamp_us'][ix])];x=(data['timestamp_us'][ix]-event['event_time_us'])/1e6
        onset_values=0
        for name,label,color in zip(METHODS,LABELS,COLORS):
            m=methods.index(name);p=data['event_probability'][ix,m,1,kind]
            prob.plot(*insert_gaps(x,p),color=color,lw=1.5,label=label)
            estimate=data['top1_event_onset_interval_s'][ix,m,1,kind,0]
            y=x+estimate;onset_values+=int(np.isfinite(y).sum())
            onset.plot(*insert_gaps(x,y),color=color,lw=1.4,label=label)
        for ax in [prob,onset]:
            ax.axvspan((event['event_time_lower_us']-event['event_time_us'])/1e6,(event['event_time_upper_us']-event['event_time_us'])/1e6,color='#dddddd',alpha=.7)
            ax.axvline(0,color='#aaaaaa',ls=':');ax.axvline((anchor-event['event_time_us'])/1e6,color='#777777',ls=':',lw=.8);ax.set_xlim(-3.1,.6);ax.set_xlabel('Forecast anchor time relative to reference event (s)')
        prob.set(title='Probability of this event within the next 3s',ylabel='Complete-event probability',ylim=(-.03,1.03));prob.legend(fontsize=8,frameon=False)
        onset.axhline(0,color='#222222',ls='--',lw=1);onset.set(title='Top1 event-time prediction over adjacent anchors',ylabel='Predicted event time relative to reference (s)')
        if not onset_values:onset.text(.5,.55,'No complete future event forecast',transform=onset.transAxes,ha='center',color='#666666')
        record=dict(case_id=case['case_id'],event=event,reason=case['reason'],anchor_index=index,
                    chunk=dict(path=chunk['path'],sha256=chunk['sha256']),selected_bicycle_mode=top,best_bicycle_mode=oracle,
                    actual_lead_s=relative_event,three_second_trajectory_metrics={name:data['trajectory_metrics'][index,m,1].tolist() for m,name in enumerate(methods)},
                    adjacent_anchors=len(ix),finite_top1_event_time_points=onset_values,outputs=[])
        for suffix in ['png','pdf']:
            path=args.output/(case['case_id']+'.'+suffix);fig.savefig(path,dpi=150,bbox_inches='tight');record['outputs'].append(dict(path=str(path),sha256=digest(path)))
        plt.close(fig);records.append(record)
    save(args.output/'manifest.json',dict(status='RENDERED_PENDING_VISUAL_INSPECTION',source_cases_sha256=digest(args.cases),merged_manifest_sha256=digest(args.merged/'array_manifest.json'),cases=records,elapsed_s=time.time()-started))
    print(json.dumps(dict(status='RENDERED_PENDING_VISUAL_INSPECTION',cases=len(records),elapsed_s=time.time()-started)))


if __name__=='__main__':main()
