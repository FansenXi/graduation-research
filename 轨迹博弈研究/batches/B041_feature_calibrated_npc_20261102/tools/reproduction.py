from remote import BATCH,ROOT,ENV,save
import subprocess,json
py=r'C:\Users\UID06604\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
name='B041_feature_NPC36_v2';run=BATCH/'records/raw/feature_NPC_comparison36_v2'
subprocess.run([py,'-X','utf8','-B',str(ROOT/'tools/prepare_reproduction.py'),'--run',str(run),'--name',name],check=True,env=ENV)
receipt=json.loads((ROOT/'work/reproductions'/name/'receipt.json').read_text('utf-8'));save(BATCH/'records/reproduction_package.json',receipt)
subprocess.run([py,'-X','utf8','-B',str(ROOT/'tools/preflight_reproduction.py'),'--receipt',str(BATCH/'records/reproduction_package.json'),'--out',str(BATCH/'records/reproduction_preflight.json')],check=True,env=ENV)
