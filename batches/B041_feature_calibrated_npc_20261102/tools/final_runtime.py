from remote import host,BASE,BATCH,save
import json
script='''from pathlib import Path
import json,subprocess,time
base=Path(BASE)
def read(p):return json.loads(p.read_text())
def live(pid,run):
 p=Path('/proc')/str(pid)/'cmdline'
 return p.is_file() and run.encode() in p.read_bytes().split(bytes([0]))
main=read(base/'runs/feature_NPC_comparison36_v2/status.json');repeat=read(base/'runs/feature_NPC_repeat4_v2/status.json')
job=read(base/'records/jobs/feature_NPC_repeat4_v2.json')
gpu=subprocess.check_output(['nvidia-smi','-i','4','--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'],text=True).strip().split(',')
out={'checked_unix':time.time(),'main_stage':main['stage'],'repeat_stage':repeat['stage'],
 'main_live':live(MAINPID,'feature_NPC_comparison36_v2'),
 'repeat_queue_live':live(job['queue_pid'],'feature_NPC_repeat4_v2'),
 'repeat_supervisor_live':live(job.get('supervisor_pid',-1),'feature_NPC_repeat4_v2'),
 'repeat_job':job,'gpu4':{'index':int(gpu[0]),'uuid':gpu[1].strip(),'memory_MiB':int(gpu[2]),'utilization_percent':int(gpu[3])},
 'container_processes':subprocess.check_output(['docker','top','xfs-grad-trajectory169-gpu4-v2','-eo','pid,comm'],text=True)}
print(json.dumps(out))
'''.replace('Path(BASE)','Path('+repr(BASE)+')').replace('MAINPID','2559178')
r=json.loads(host(script));save(BATCH/'records/final_runtime.json',r)
print(json.dumps({k:v for k,v in r.items() if k not in ['repeat_job','container_processes']}))
