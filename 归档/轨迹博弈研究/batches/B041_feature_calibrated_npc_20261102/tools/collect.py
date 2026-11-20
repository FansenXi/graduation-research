from remote import BATCH,ROOT,ENV
import subprocess,sys
command=[r'C:\Users\UID06604\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe','-X','utf8','-B',str(ROOT/'tools/collect_run.py'),'--batch',str(BATCH),'--run-id',sys.argv[1]]
subprocess.run(command,env=ENV,check=True)
