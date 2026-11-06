from remote import host,copy,BATCH,ROOT,BASE,save
import json
p=json.loads((BATCH/'configs/comparison36_v2.json').read_text());p.update(protocol_id='feature_NPC_repeat4_v2',seeds=[1841],versions=['learned'],expected_episodes=4,paired_groups=2)
save(BATCH/'configs/repeat4_v2.json',p)
copy(BATCH/'configs/repeat4_v2.json',BASE+'/configs/repeat4_v2.json')
copy(ROOT/'tools/launch_after_run.py',BASE+'/queue_after.py')
job=json.loads((BATCH/'records/jobs/dispatch_feature_NPC_comparison36_v2.json').read_text())
script='''from pathlib import Path
import json,subprocess,time
base=Path(BASE)
cmd=['python3',str(base/'queue_after.py'),'--root',str(base),'--run-id','feature_NPC_repeat4_v2',
 '--protocol',str(base/'configs/repeat4_v2.json'),'--dependency',str(base/'runs/feature_NPC_comparison36_v2'),
 '--dependency-pid',str(PID),'--source-commit','2dc308c']
with (base/'logs/feature_NPC_repeat4_v2.queue.log').open('xb') as log:
 p=subprocess.Popen(cmd,cwd=base,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
print(json.dumps({'queue_pid':p.pid,'command':cmd,'queued_unix':time.time()}))
'''.replace('Path(BASE)','Path('+repr(BASE)+')').replace('str(PID)','str('+str(job['supervisor_pid'])+')')
r=json.loads(host(script));save(BATCH/'records/jobs/queue_feature_NPC_repeat4_v2.json',r);print(json.dumps(r))
