"""Read recorded states in-place and export only aggregate motion distributions."""
from collections import Counter,defaultdict
from pathlib import Path
import hashlib,json,sys,time
import numpy as np

ROOT=Path(__file__).resolve().parent
REF=Path('/desay200T/ct/dev/uid06604/dev/grad/pedestrian_interaction')
OUT=ROOT/'results/source_aggregate_v3'
cfg=json.loads((ROOT/'configs/feature_scope.json').read_bytes())
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def save(p,d):
 p=Path(p);p.parent.mkdir(parents=True,exist_ok=True);q=p.with_suffix('.tmp');q.write_text(json.dumps(d,allow_nan=False,indent=2));q.replace(p)
def h(s):return hashlib.sha256(s.encode()).hexdigest()
def binof(x,edges):return int(np.clip(np.searchsorted(edges,x,side='right')-1,0,len(edges)-2))

def main():
 OUT.mkdir(parents=True,exist_ok=False);began=time.time()
 ar=REF/'batches/B050_behavior_benchmark_design/runs/R0009_annotation_attribute_audit/results/clips.jsonl'
 groups=defaultdict(list)
 for line in ar.open():
  e=json.loads(line)
  if e.get('status')=='COMPLETE' and e.get('source_label_path'):
   groups['/'.join(e['clip'].split('/')[:2])].append(e)
 selected=[]
 for group in sorted(groups,key=h)[:cfg['source_groups']]:
  selected.extend(sorted(groups[group],key=lambda x:h(x['clip']))[:cfg['clips_per_group']])
 save(OUT/'selection.json',{'source_manifest_sha256':sha(ar),'selection':selected,'config':cfg})
 shape=(len(cfg['speed_edges_mps'])-1,len(cfg['age_edges_s'])-1,len(cfg['speed_edges_mps'])-1,len(cfg['turn_edges_deg'])-1)
 hist=defaultdict(lambda:np.zeros(shape,dtype=np.int64));counts=Counter();raw_classes=Counter();track_counts=Counter();clips=[];seen=set()
 for n,e in enumerate(selected):
  label=Path(e['source_label_path']);raw=label.read_bytes()
  if hashlib.sha256(raw).hexdigest()!=e['source_label_sha256']:raise ValueError('Source label changed')
  d=json.loads(raw);root=label.parents[4]
  syncp=root/'post_proc/Map/R1/sync_clips_10hz.json'
  if not syncp.is_file():syncp=root/'sync_clips_10hz.json'
  sync=json.loads(syncp.read_bytes());poses={int(x['LIDAR_TOP']['timestamp']):np.asarray(x['RTK']['transform_matrix'],float) for c in sync for x in c}
  group='/'.join(e['clip'].split('/')[:2]);split='development' if int(h(group),16)%5==0 else 'fit'
  tracks=defaultdict(list)
  for ts,frame in d.items():
   stamp=int(ts)
   if stamp not in poses:continue
   boxes=frame.get('adj_bboxes') or frame.get('bboxes') or [];labels=frame.get('labels',[]);ids=frame.get('tracking_id',[]);valid=frame.get('valid',[])
   if not(len(boxes)==len(labels)==len(ids)):counts['unaligned_frames']+=1;continue
   for i,(box,lab,tid) in enumerate(zip(boxes,labels,ids)):
    lab=str(lab).upper();raw_classes[lab]+=1
    kind='pedestrian' if lab=='PEDESTRIAN' else 'motorcycle' if 'MOTOR' in lab else 'bicycle' if any(s in lab for s in ['BICYCLE','CYCLIST','BIKE']) else None
    if kind is None:continue
    if valid and not valid[i]:counts['invalid_observations']+=1;continue
    key=(group,int(tid),stamp,kind)
    if key in seen:counts['duplicate_observations']+=1;continue
    seen.add(key)
    xyz=np.asarray(box[:3],float)
    if not np.isfinite(xyz).all():counts['nonfinite_observations']+=1;continue
    # The frozen generator's od_frame is ego; remove ego motion with its RTK transform.
    xy=(poses[stamp]@np.r_[xyz,1])[:2]
    tracks[(int(tid),kind)].append((stamp,xy))
  for (_,kind),rows in tracks.items():
   rows.sort(key=lambda x:x[0]);track_counts[split+'/'+kind]+=1
   if len(rows)<16:counts['short_tracks']+=1;continue
   t=np.asarray([r[0] for r in rows],np.int64);xy=np.asarray([r[1] for r in rows]);motions=[]
   for i in range(0,len(t)-10,5):
    tt=(t[i:i+11]-t[i])/1000;xx=xy[i:i+11]
    if abs(tt[-1]-1)>.006 or np.diff(tt).max()>cfg['max_source_gap_s']:counts['discontinuous_windows']+=1;continue
    steps=np.linalg.norm(np.diff(xx,axis=0),axis=1);arc=steps.sum()
    if arc>.2 and steps.max()/arc>=cfg['largest_step_fraction_upper']:counts['concentrated_windows']+=1;continue
    z=tt-tt.mean();v=(z[:,None]*(xx-xx.mean(0))).sum(0)/(z@z);speed=float(np.linalg.norm(v))
    if speed>(5 if kind=='pedestrian' else 20):counts['speed_outliers']+=1;continue
    motions.append((int(t[i+5]),speed,float(np.arctan2(v[1],v[0]))))
   moving_run=0.;longest=0.;previous_t=None
   for stamp,speed,angle in motions:
    continuous=previous_t is not None and .49<=(stamp-previous_t)/1000<=.51
    moving_run=(moving_run+.5 if continuous else .5) if speed>=cfg['active_track_moving_speed_lower_mps'] else 0.
    longest=max(longest,moving_run);previous_t=stamp
   if longest<cfg['active_track_min_continuous_moving_s']:
    counts['excluded_no_sustained_motion/'+kind]+=1;continue
   counts['active_tracks/'+split+'/'+kind]+=1
   age=0.;previous=None
   for a,b in zip(motions,motions[1:]):
    dt=(b[0]-a[0])/1000
    if not .49<=dt<=.51:age=0.;previous=None;continue
    state=a[1]<.2
    age=age+.5 if previous==state else .5;previous=state
    delta=(b[2]-a[2]+np.pi)%(2*np.pi)-np.pi
    if min(a[1],b[1])<.5:delta=0.;counts['low_speed_direction_unknown']+=1
    idx=(binof(a[1],cfg['speed_edges_mps']),binof(age,cfg['age_edges_s']),binof(b[1],cfg['speed_edges_mps']),binof(np.degrees(delta),cfg['turn_edges_deg']))
    hist[split+'/'+kind][idx]+=1;counts['transitions/'+split+'/'+kind]+=1
  clips.append({'clip':e['clip'],'group':group,'split':split,'label_sha256':e['source_label_sha256'],'sync_sha256':sha(syncp)})
  if n%16==0 or n+1==len(selected):save(OUT/'status.json',{'stage':'running','completed_clips':n+1,'expected_clips':len(selected),'elapsed_s':time.time()-began,'counts':dict(counts)})
 result={'config':cfg,'scope_clips':len(selected),'scope_groups':len({x['group'] for x in clips}),'raw_label_observations':dict(raw_classes),
  'counts':dict(counts),'track_counts':dict(track_counts),'hist_shape':shape,
  'joint_histograms':{k:v.tolist() for k,v in hist.items()},'source_states_exported':False,
  'coordinate_frame':'world positions formed in source process using frozen ego-frame RTK convention',
  'units':'1s least-squares displacement velocity, 0.5s transitions; overlapping source observations deduplicated',
  'source_code_sha256':sha(__file__),'elapsed_s':time.time()-began}
 save(OUT/'aggregate_features.json',result);save(OUT/'source_files.json',clips)
 save(OUT/'status.json',{'stage':'complete','completed_clips':len(selected),'elapsed_s':time.time()-began})
 print(json.dumps({'counts':dict(counts),'classes':dict(raw_classes),'elapsed_s':time.time()-began}))
if __name__=='__main__':main()
