from remote import host,BATCH,save
import json
script=r'''
from pathlib import Path
import subprocess,json
out={}
out['gpu4']=subprocess.check_output(['nvidia-smi','--id=4','--query-gpu=index,uuid,name,memory.used,utilization.gpu','--format=csv,noheader'],text=True)
out['gpu_apps']=subprocess.check_output(['nvidia-smi','--query-compute-apps=pid,gpu_uuid,process_name,used_gpu_memory','--format=csv,noheader'],text=True)
out['container']=json.loads(subprocess.check_output(['docker','inspect','xfs-grad-trajectory169-gpu4-v2','--format','{{json .HostConfig.DeviceRequests}}'],text=True))
paths=['/desay2PB/ct/archive/wayformer_label_dataset',
 '/desay2PB/ct/archive/wayformer_label_dataset/raw_v3',
 '/desay2PB/ct/archive/wayformer_label_dataset/temporal_v1',
 '/desay200T/ct/dev/uid06604/dev/repositories/peanut-pedestrian',
 '/desay200T/ct/dev/uid06604/dev/grad/pedestrian_interaction/batches/B020_20261029_dataset_generation/active_generation_project',
 '/desay200T/ct/dev/uid06604/dev/grad/pedestrian_interaction/batches/B020_20261029_dataset_generation',
 '/desay200T/ct/dev/uid06604/dev/repositories/peanut-pedestrian/wayformer/configs']
for path in paths:
    p=Path(path);out[path]=[x.name for x in p.iterdir()][:60] if p.is_dir() else 'MISSING'
repo='/desay200T/ct/dev/uid06604/dev/repositories/peanut-pedestrian/wayformer'
hits=[]
for p in Path(repo+'/configs').rglob('*'):
    if p.suffix in ['.yaml','.json'] and p.stat().st_size<100000:
        for i,line in enumerate(p.read_text(errors='replace').splitlines(),1):
            if any(k in line for k in ['bicycle_train_set','bicycle_val_set','data_root','dataset_path']):hits.append(str(p)+':'+str(i)+':'+line)
out['data_config_hits']='\n'.join(hits)[:16000]
out['processes']=[line for line in subprocess.check_output(['ps','-eo','pid,args'],text=True).splitlines() if 'trajectory_game_research' in line and ('launch' in line or 'supervis' in line)]
print(json.dumps(out))
'''
d=json.loads(host(script));save(BATCH/'records/source_probe_v1.json',d)
print(json.dumps(d,ensure_ascii=False)[:18000])
