"""Measure actual CARLA motion using the same 10 Hz / 1 s feature definition."""
from pathlib import Path
from collections import defaultdict
import argparse,json,hashlib,math
import numpy as np

ap=argparse.ArgumentParser();ap.add_argument('--run',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);args=ap.parse_args()
def read(p):return json.loads(Path(p).read_text())
cfg=read(args.run/'config.json');p=cfg['baseline_protocol'];data=read(args.run/'source/configs/motion_features.json');c=data['config'];shape=tuple(data['hist_shape'])
hist=defaultdict(lambda:np.zeros(shape,np.int64));speeds=defaultdict(list);turns=defaultdict(list);case_features=[]
def b(x,edge):return int(np.clip(np.searchsorted(edge,x,side='right')-1,0,len(edge)-2))
def js(a,b):
 a=a/a.sum();b=b/b.sum();m=(a+b)/2
 return float(.5*((a[a>0]*np.log(a[a>0]/m[a>0])).sum()+(b[b>0]*np.log(b[b>0]/m[b>0])).sum()))
for e in read(args.run/'pilot_summary.json')['episodes']:
 rows=[json.loads(x) for x in (args.run/e['episode_id']/'steps.jsonl').read_text().splitlines()]
 end=e['other_goal_time_s'] if e['other_goal_time_s'] is not None else rows[-1]['time_s']
 rr=[r for r in rows if p['ego_prefix_duration_s']<=r['time_s']<=end and r['step']%2==0]
 key=(e['family'],e['NPC_version']);features=[]
 for i in range(0,len(rr)-10,5):
  ts=np.array([r['time_s'] for r in rr[i:i+11]]);xy=np.array([[r['NPC_projection']['s_m'],r['NPC_projection']['lateral_m']] for r in rr[i:i+11]])
  z=ts-ts.mean();v=(z[:,None]*(xy-xy.mean(0))).sum(0)/(z@z);speed=float(np.linalg.norm(v));features.append((float(ts[5]),speed,float(np.arctan2(v[1],v[0]))));speeds[key].append(speed)
 age=0.;previous=None;count=0
 for a,bval in zip(features,features[1:]):
  state=a[1]<.2;age=age+.5 if previous==state else .5;previous=state
  angle=(bval[2]-a[2]+math.pi)%(2*math.pi)-math.pi
  supported=min(a[1],bval[1])>=.5
  if not supported:angle=0.
  else:turns[key].append(math.degrees(angle))
  idx=(b(a[1],c['speed_edges_mps']),b(age,c['age_edges_s']),b(bval[1],c['speed_edges_mps']),b(math.degrees(angle),c['turn_edges_deg']))
  hist[key][idx]+=1;count+=1
 case_features.append({'episode_id':e['episode_id'],'physical_1s_velocity_windows':len(features),'transitions':count,
  'speed_q10_q50_q90_mps':np.quantile([x[1] for x in features],[.1,.5,.9]).tolist() if features else None})
metrics={}
for key,h in hist.items():
 kind='pedestrian' if key[0]=='pedestrian_cross' else 'bicycle';source=np.asarray(data['joint_histograms']['fit/'+kind],float)
 total=h.sum();covered=0.;weighted=0.;speed_js=0.;turn_js=0.
 for v in range(h.shape[0]):
  for age in range(h.shape[1]):
   n=h[v,age].sum()
   if n and source[v,age].sum():
    covered+=n;weighted+=n*js(h[v,age].ravel().astype(float),source[v,age].ravel())
    speed_js+=n*js(h[v,age].sum(1).astype(float),source[v,age].sum(1))
    turn_js+=n*js(h[v,age].sum(0).astype(float),source[v,age].sum(0))
 x=np.asarray(speeds[key]);angles=np.asarray(turns[key]);moving=x[x>=.5]
 metrics['/'.join(key)]={'physical_transitions':int(total),'source_supported_context_coverage':float(covered/total) if total else None,
  'conditional_JS_nats':weighted/covered if covered else None,'conditional_speed_JS_nats':speed_js/covered if covered else None,
  'conditional_turn_JS_nats':turn_js/covered if covered else None,'low_speed_window_fraction':float((x<.2).mean()),
  'speed_q10_q50_q90_mps':np.quantile(x,[.1,.5,.9]).tolist(),
  'moving_speed_q10_q50_q90_mps':np.quantile(moving,[.1,.5,.9]).tolist() if len(moving) else None,
  'supported_turn_abs_q50_q90_deg':np.quantile(abs(angles),[.5,.9]).tolist() if len(angles) else None}
out={'metrics':metrics,'case_features':case_features,
 'definition':'Physical positions sampled at 10 Hz; 1 s least-squares velocity, successive 0.5 s transitions; before NPC goal and after common prefix',
 'source_reference':'fit-role aggregate motion features from sustained-moving recorded tracks',
 'interpretation':'Descriptive transfer diagnostic on synthetic crossing contexts; source context coverage reported with conditional divergence',
 'source_sha256':hashlib.sha256((args.run/'source/configs/motion_features.json').read_bytes()).hexdigest()}
args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_text(json.dumps(out,indent=2)+'\n');print(json.dumps(metrics))
