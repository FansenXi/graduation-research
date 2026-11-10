"""Collect calibration event features and bounded real track excerpts read-only."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
from datetime import datetime, timezone

BATCH = Path(__file__).resolve().parents[1]
env = dict(os.environ, SSH_ASKPASS=r'C:\Users\UID06604\.ssh\desay-askpass.cmd',
           SSH_ASKPASS_REQUIRE='force', DISPLAY='codex:0')
REMOTE_SCRIPT = r'''
from collections import Counter, defaultdict
from pathlib import Path
import hashlib, json, subprocess
base = Path('/desay200T/ct/dev/uid06604/dev/grad/pedestrian_interaction')
source = base/'batches/B051_event_mining/runs/R0002_all_source_canonical_references/results/events.jsonl'
source_bytes = source.read_bytes()
events = [json.loads(x) for x in source_bytes.splitlines()]
rows = []
all_counts = Counter()
sample_pool = defaultdict(list)
for e in events:
    role, kind, stratum = e['source_role'], e['event_type'], e['quality_stratum']
    all_counts[role+'/'+kind+'/'+stratum] += 1
    if role != 'calibration': continue
    row = {k: e.get(k) for k in ['event_id','clip','track_id','source_group','source_role','event_type',
        'quality_stratum','quality_reasons','event_time_us','event_time_lower_us','event_time_upper_us',
        'member_count','boundary_method','past_speed_mps','future_speed_mps']}
    row['motion_support'] = e['motion_support']
    rows.append(row)
    sides = ['future'] if kind=='start' else ['past'] if kind=='stop' else ['past','future']
    clean = stratum=='multi_frame_supported' and all(
        e['motion_support'][s]['largest_step_fraction'] < .3 and
        e['motion_support'][s]['adjacent_median_speed_mps'] >= .2 for s in sides)
    if clean:
        sample_pool[kind].append(e)
selected = []
for kind in ['start','stop','turn','reverse']:
    pool = sorted(sample_pool[kind], key=lambda e: hashlib.sha256(e['event_id'].encode()).hexdigest())
    used = set()
    for e in pool:
        if e['source_group'] in used: continue
        used.add(e['source_group']); selected.append(e)
        if len(used)==8: break
track_script = r"""
import sys,json,hashlib
from pathlib import Path
import numpy as np
selected=json.load(sys.stdin)
out=[]
for e in selected:
    p=Path(e['cache_path'])
    if hashlib.sha256(p.read_bytes()).hexdigest()!=e['cache_sha256']: raise ValueError('Cache changed')
    with np.load(p,allow_pickle=False) as z:
        mask=(z['track_id']==e['track_id']) & (abs(z['timestamp_us']-e['event_time_us'])<=4000000)
        t=z['timestamp_us'][mask]; s=z['state'][mask]
        if str(z['receipt_sha256'])!=e['receipt_sha256']: raise ValueError('Receipt changed')
    if len(t)<3 or np.any(np.diff(t)<=0): raise ValueError('Invalid time sequence')
    out.append({'event_id':e['event_id'],'source_role':'calibration','clip':e['clip'],
        'track_id':e['track_id'],'source_group':e['source_group'],'event_type':e['event_type'],
        'event_time_us':e['event_time_us'],'quality_stratum':e['quality_stratum'],
        'cache_path':str(p),'cache_sha256':e['cache_sha256'],
        'timestamp_us':t.tolist(),'xy_world_m':s[:,:2].tolist()})
print(json.dumps(out,allow_nan=False))
"""
command=['docker','exec','-i','-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1',
         '-e','OPENBLAS_NUM_THREADS=1','-e','OMP_NUM_THREADS=1',
         'xfs-grad-trajectory169-gpu4-v2','python3','-c',track_script]
r=subprocess.run(command,input=json.dumps(selected),text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=60)
if r.returncode: raise RuntimeError(r.stderr)
print(json.dumps({'source_file':str(source),'source_sha256':hashlib.sha256(source_bytes).hexdigest(),
    'source_bytes':len(source_bytes),'all_source_event_counts':dict(all_counts),
    'calibration_events':rows,'track_sample':json.loads(r.stdout),
    'sampling':{'per_kind':8,'selection':'ascending SHA256(event_id), one source_group per kind',
        'pool_counts':{k:len(v) for k,v in sample_pool.items()},
        'extra_support':'moving flank largest_step_fraction < 0.3 and adjacent median speed >=0.2m/s',
        'track_window_s':[-4,4],'kind_specific_sample_not_population_weighted':True},
    'gpu_used':False,'source_project_writes':False},allow_nan=False))
'''
cmd = ['ssh','-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no',
       '-o','NumberOfPasswordPrompts=1','-o','ConnectTimeout=10','desay@10.128.131.169','python3','-']
started = datetime.now(timezone.utc).isoformat()
r = subprocess.run(cmd, input=REMOTE_SCRIPT, encoding='utf-8', text=True,
                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=100, env=env)
folder = BATCH/'records/source_extract_v1'
folder.mkdir(parents=True,exist_ok=False)
(folder/'stderr.txt').write_text(r.stderr,encoding='utf-8')
(folder/'receipt.json').write_text(json.dumps({'command':cmd,'exit_code':r.returncode,
    'started_at':started,'finished_at':datetime.now(timezone.utc).isoformat(),
    'remote_script_sha256':hashlib.sha256(REMOTE_SCRIPT.encode()).hexdigest(),
    'source_access':'read_only','gpu_used':False},indent=2),encoding='utf-8')
if r.returncode: raise SystemExit(r.stderr)
data=json.loads(r.stdout)
raw = BATCH/'records/raw/source_extract_v1'
raw.mkdir(parents=True,exist_ok=False)
(raw/'calibration_events.jsonl').write_text(''.join(json.dumps(e,ensure_ascii=False)+'\n' for e in data.pop('calibration_events')),encoding='utf-8')
tracks=data.pop('track_sample')
(raw/'track_sample.json').write_text(json.dumps(tracks,ensure_ascii=False,indent=2),encoding='utf-8')
(folder/'source_manifest.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'events_file_bytes':(raw/'calibration_events.jsonl').stat().st_size,
    'track_sample':len(tracks),'source_sha256':data['source_sha256'],'counts':data['all_source_event_counts']},ensure_ascii=False))
