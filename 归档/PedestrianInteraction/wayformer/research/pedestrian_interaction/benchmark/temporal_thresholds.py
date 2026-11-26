"""Episode-budget threshold curves and observable sustained event warnings."""
import numpy as np
from event_metrics import known_binary


def false_episode_curve(track_units,times_us,probabilities,labels,thresholds,dt_s=.1,max_gap_s=.15):
    unit,t,p,y,grid=(np.asarray(v) for v in [track_units,times_us,probabilities,labels,thresholds])
    if not (unit.shape==t.shape==p.shape==y.shape) or grid.ndim!=1 or not len(grid) or np.any(np.diff(grid)<=0) or grid[0]<0 or grid[-1]>1:raise ValueError('Invalid sorted episode curve inputs')
    if not len(t):return dict(episodes=np.zeros(len(grid),np.int64),known=0,unknown=0,person_seconds=0.,rates=np.full(len(grid),np.nan))
    _,_,_,known=known_binary(p,y)
    same=unit[1:]==unit[:-1];delta=np.diff(t)
    if np.any(same&(delta<=0)):raise ValueError('Duplicate or unordered track times')
    negative=known&(y==0);connected=np.r_[False,same&(delta<=round(max_gap_s*1e6))&negative[:-1]]
    low=np.zeros(len(t),np.int64);previous=np.r_[0.,p[:-1]]
    selected=negative&connected;low[selected]=np.searchsorted(grid,previous[selected],side='right')
    high=np.searchsorted(grid,p,side='right');valid=negative&(high>low)
    change=np.zeros(len(grid)+1,np.int64);np.add.at(change,low[valid],1);np.add.at(change,high[valid],-1)
    episodes=np.cumsum(change)[:-1];exposure=float(known.sum())*dt_s
    return dict(episodes=episodes,known=int(known.sum()),unknown=int((~known).sum()),person_seconds=exposure,
                rates=episodes*60/exposure if exposure else np.full(len(grid),np.nan))


def sustained_strength(times_us,probabilities,sustain_s=.2,max_gap_s=.15):
    t,p=np.asarray(times_us,np.int64),np.asarray(probabilities,float)
    if t.ndim!=1 or t.shape!=p.shape or np.any(np.diff(t)<=0) or not np.isfinite(p).all() or (p<0).any() or (p>1).any():raise ValueError('Invalid observed warning series')
    best=None;segment_start=0;span=round(sustain_s*1e6);gap=round(max_gap_s*1e6)
    for i in range(len(t)):
        if i and t[i]-t[i-1]>gap:segment_start=i
        first=int(np.searchsorted(t,t[i]-span,side='right'))-1
        if first<segment_start:continue
        strength=float(p[first:i+1].min())
        if best is None or strength>best:best=strength
    return best


def choose_episode_threshold(thresholds,curve,event_strengths,budget):
    grid=np.asarray(thresholds,float);rates=np.asarray(curve['rates'],float);strength=np.asarray(event_strengths,float)
    strength=strength[np.isfinite(strength)];recall=(strength[:,None]>=grid[None]).mean(axis=0) if len(strength) else np.zeros(len(grid))
    eligible=np.flatnonzero(np.isfinite(rates)&(rates<=budget+1e-12))
    if not len(eligible):return dict(enabled=False,threshold=1.,development_recall=0. if len(strength) else None,development_false_alarm_rate=0.,observable_events=len(strength),budget=budget)
    chosen=max(eligible,key=lambda i:(recall[i],-rates[i],grid[i]))
    return dict(enabled=True,threshold=float(grid[chosen]),development_recall=float(recall[chosen]) if len(strength) else None,
                development_false_alarm_rate=float(rates[chosen]),observable_events=len(strength),budget=budget)


def temporal_stability(track_units,times_us,probabilities,labels,threshold,enabled=True,max_gap_s=.15):
    unit,t,p,y=(np.asarray(v) for v in [track_units,times_us,probabilities,labels]);known=np.isin(y,[0,1])&np.isfinite(p)
    paired=(unit[1:]==unit[:-1])&(np.diff(t)>0)&(np.diff(t)<=round(max_gap_s*1e6))&known[1:]&known[:-1]
    difference=np.abs(np.diff(p))[paired];flips=((p[1:]>=threshold)!=(p[:-1]>=threshold))[paired]
    return dict(contiguous_pairs=int(paired.sum()),mean_absolute_probability_delta=float(difference.mean()) if len(difference) else None,
                warning_flip_rate=float(flips.mean()) if len(flips) and enabled else 0. if len(flips) else None)
