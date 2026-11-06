"""Deploy a frozen source package and launch one new GPU4 run."""
from remote import host,copy,BATCH,ROOT,BASE,save
import argparse,hashlib,json,subprocess
ap=argparse.ArgumentParser();ap.add_argument('--run-id',required=True);ap.add_argument('--protocol',required=True);a=ap.parse_args()
assert a.run_id.replace('_','').isalnum() and a.protocol in ['pilot12.json','comparison36.json','pilot8_v2.json','comparison36_v2.json','repeat4_v2.json']
py=r'C:\Users\UID06604\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
subprocess.run([py,'-X','utf8','-B',str(ROOT/'tools/package_batch.py'),'--batch',str(BATCH)],check=True)
archive=BATCH/'work/source.tar.gz';copy(archive,BASE+'/source_'+a.run_id+'.tar.gz')
script='''from pathlib import Path
import hashlib,json,subprocess,tarfile,time
base=Path(BASE);arc=base/ARCHIVE
assert hashlib.sha256(arc.read_bytes()).hexdigest()==SHA
inv=subprocess.check_output(['nvidia-smi','-i','4','--query-gpu=index,uuid,memory.used','--format=csv,noheader,nounits'],text=True).strip()
assert 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487' in inv and int(inv.split(',')[-1])<512,inv
devices=json.loads(subprocess.check_output(['docker','inspect','xfs-grad-trajectory169-gpu4-v2','--format','{{json .HostConfig.DeviceRequests}}'],text=True))
assert devices[0]['DeviceIDs']==['GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487']
assert not (base/'runs'/RUN).exists()
with tarfile.open(arc) as tar:
 for m in tar.getmembers():assert m.isfile() and (base/m.name).resolve().is_relative_to(base.resolve())
 tar.extractall(base)
cmd=['python3',str(base/'launch.py'),'--config',str(base/'configs/server169.json'),'--protocol',str(base/'configs'/PROTOCOL),'--run-id',RUN]
with (base/'logs'/(RUN+'.launcher.log')).open('xb') as log:
 p=subprocess.Popen(cmd,cwd=base,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
print(json.dumps({'supervisor_pid':p.pid,'run_id':RUN,'command':cmd,'GPU4_preflight':inv,'source_archive_sha256':SHA,'started_unix':time.time()}))
'''
for key,value in [('BASE',BASE),('ARCHIVE','source_'+a.run_id+'.tar.gz'),('SHA',hashlib.sha256(archive.read_bytes()).hexdigest()),('RUN',a.run_id),('PROTOCOL',a.protocol)]:
 script=script.replace(key,repr(value))
r=json.loads(host(script));save(BATCH/'records/jobs'/('dispatch_'+a.run_id+'.json'),r);print(json.dumps(r))
