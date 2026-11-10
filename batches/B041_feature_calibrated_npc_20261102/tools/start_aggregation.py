from remote import host,copy,BATCH,BASE,save
import json
host('from pathlib import Path\np=Path('+repr(BASE)+')\n(p/"configs").mkdir(parents=True,exist_ok=True)\n(p/"logs").mkdir(exist_ok=True)\n')
for rel in ['aggregate_source.py','configs/feature_scope.json']:copy(BATCH/rel,BASE+'/'+rel)
script='''from pathlib import Path
import subprocess,json,time
base=Path(BASE)
command=['docker','run','--rm','--name','grad-b041-source-cpu-v3','--network','none','--cpus','2','--memory','8g','--entrypoint','python3',
 '-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1','-e','OPENBLAS_NUM_THREADS=1',
 '-v','/desay2PB:/desay2PB:ro','-v','/desay200T:/desay200T:ro','-v',str(base)+':'+str(base)+':rw',
 '2210c44e74c6',str(base/'aggregate_source.py')]
with (base/'logs/source_aggregate_v3.log').open('xb') as log:
 p=subprocess.Popen(command,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
print(json.dumps({'pid':p.pid,'command':command,'started_unix':time.time(),'gpu_used':False}))
'''.replace('Path(BASE)','Path('+repr(BASE)+')')
r=json.loads(host(script));save(BATCH/'records/source_aggregation_job_v3.json',r);print(json.dumps(r))
