"""Fallback SSH binary stream for the completed archive, verified before replacement."""
from remote import host,BASE,BATCH,SSH,ENV,save
import hashlib,json,subprocess,time
run='feature_NPC_comparison36_v2'
receipt=json.loads(host('from pathlib import Path\nprint((Path('+repr(BASE)+')/"exports"/'+repr(run+'.export.json')+').read_text())'))
target=BATCH/'work/transfers'/(run+'.ssh_stream_v1.tar.gz')
script='from pathlib import Path\nimport sys\np=Path('+repr(receipt['archive'])+')\nwith p.open("rb") as f:\n while True:\n  b=f.read(1024*1024)\n  if not b:break\n  sys.stdout.buffer.write(b)\n'
beg=time.time()
with target.open('xb') as out:
 r=subprocess.run(['ssh',*SSH,'desay@10.128.131.169','python3','-'],input=script.encode(),stdout=out,stderr=subprocess.PIPE,timeout=180,env=ENV)
if r.returncode:raise RuntimeError(r.stderr.decode(errors='replace'))
assert target.stat().st_size==receipt['bytes'] and hashlib.sha256(target.read_bytes()).hexdigest()==receipt['sha256']
save(BATCH/'records/archive_stream_v1.json',{'passed':True,'run_id':run,'bytes':target.stat().st_size,'sha256':receipt['sha256'],'elapsed_s':time.time()-beg,'path':str(target)})
print(json.dumps({'verified':True,'bytes':target.stat().st_size,'elapsed_s':time.time()-beg}))
