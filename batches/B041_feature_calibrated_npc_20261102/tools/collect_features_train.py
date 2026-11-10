"""Transfer aggregate counts only, then fit the small motion prior in the CPU runtime."""
from remote import host,cpu,copy,BATCH,BASE,save
from pathlib import Path
import json,hashlib,shutil,argparse
ap=argparse.ArgumentParser();ap.add_argument('--source-version',default='v2');ap.add_argument('--fit-version',default='v1');args=ap.parse_args()
source_name='source_aggregate_'+args.source_version;fit_name='prior_fit_'+args.fit_version
script='''from pathlib import Path
import json
p=Path(BASE)/'results/source_aggregate_v2'
assert json.loads((p/'status.json').read_text())['stage']=='complete'
print((p/'aggregate_features.json').read_text())
'''.replace('Path(BASE)','Path('+repr(BASE)+')').replace('source_aggregate_v2',source_name)
raw=host(script);d=json.loads(raw)
assert d['source_states_exported'] is False
save(BATCH/('results/'+source_name+'/aggregate_features.json'),d)
save(BATCH/'configs/motion_features.json',d)
provenance=host('from pathlib import Path\nprint((Path('+repr(BASE)+')/'+repr('results/'+source_name+'/source_files.json')+').read_text())')
save(BATCH/'records/source_feature_files.json',json.loads(provenance))
copy(BATCH/'train_prior.py',BASE+'/train_prior.py')
host('import os,subprocess\nfrom pathlib import Path\np=Path('+repr(BASE)+')/"results"\nassert p.resolve().is_relative_to(Path('+repr(BASE)+').resolve())\nsubprocess.run(["docker","exec","-u","0","xfs-grad-trajectory169-gpu4-v2","python3","-c","import os;os.chown("+repr(str(p))+","+str(os.getuid())+","+str(os.getgid())+")"],check=True)')
save(BATCH/'records'/('feature_export_'+args.fit_version+'.json'),{'source':source_name,'histograms':{k:sum(map(lambda row:sum(sum(sum(y) for y in z) for z in row),v)) for k,v in d['joint_histograms'].items()},
 'features_sha256':hashlib.sha256((BATCH/'configs/motion_features.json').read_bytes()).hexdigest(),
 'source_states_exported':False,'usage':'independent synthetic generation from aggregate joint distributions'})
command=['python3',BASE+'/train_prior.py','--features',BASE+'/results/'+source_name+'/aggregate_features.json','--out',BASE+'/results/'+fit_name]
r=cpu('import subprocess\nr=subprocess.run('+repr(command)+',text=True,capture_output=True)\nprint(r.stdout,end="")\nif r.returncode:raise RuntimeError(r.stderr)',timeout=100)
print(r)
for filename,target in [('motion_prior.json','configs/motion_prior.json'),('training.json','results/'+fit_name+'/training.json'),('export_reference.json','results/'+fit_name+'/export_reference.json')]:
 value=json.loads(host('from pathlib import Path\nprint((Path('+repr(BASE)+')/'+repr('results/'+fit_name)+'/'+repr(filename)+').read_text())'))
 save(BATCH/target,value)
save(BATCH/('results/'+fit_name+'/motion_prior.json'),json.loads((BATCH/'configs/motion_prior.json').read_text()))
print(json.dumps({'classes':d['raw_label_observations'],'transitions':{k:v for k,v in d['counts'].items() if k.startswith('transitions')},'clips':d['scope_clips'],'groups':d['scope_groups']}))
