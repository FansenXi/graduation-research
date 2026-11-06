from remote import host,BASE
import sys
run=sys.argv[1]
assert run.replace('_','').isalnum()
script='''from pathlib import Path
import json,subprocess
p=Path(BASE)/'runs'/RUN
for s in ['status.json','pilot_summary.json','client.log','launcher_error.txt']:
 f=p/s
 if not f.is_file():continue
 if s=='pilot_summary.json':
  d=json.loads(f.read_text());print(json.dumps({'completed':d['completed'],'expected':d['expected'],'outcomes':[(e['episode_id'],e['status']) for e in d['episodes']]}))
 else:print(s,f.read_text()[-2200:])
print(subprocess.check_output(['nvidia-smi','-i','4','--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader'],text=True))
'''.replace('Path(BASE)','Path('+repr(BASE)+')').replace('/RUN','/'+repr(run))
print(host(script))
