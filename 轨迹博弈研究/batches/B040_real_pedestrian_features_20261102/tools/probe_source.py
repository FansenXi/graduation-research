"""Read a bounded source inventory over SSH; never write in the source project."""
import json
import os
from pathlib import Path
import subprocess

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
env = dict(os.environ, SSH_ASKPASS=r'C:\Users\UID06604\.ssh\desay-askpass.cmd',
           SSH_ASKPASS_REQUIRE='force', DISPLAY='codex:0')
script = r'''
from pathlib import Path
import json
base = Path('/desay200T/ct/dev/uid06604/dev/grad/pedestrian_interaction')
dirs = ['batches/B051_event_mining/runs/R0002_all_source_canonical_references/results',
        'batches/B050_behavior_benchmark_design/runs/R0012_candidate_motion_support/results']
out = {}
for rel in dirs:
    folder = base / rel
    children = list(folder.iterdir())
    out[rel] = [{'name': p.name, 'size': p.stat().st_size, 'dir': p.is_dir()} for p in children[:20]]
    for p in children:
        if p.is_file() and p.suffix == '.jsonl':
            with p.open() as f: out[rel + '/' + p.name + ':first'] = f.readline()[:16000]
            break
print(json.dumps(out))
'''
command = ['ssh', '-o', 'PreferredAuthentications=password', '-o', 'PubkeyAuthentication=no',
           '-o', 'NumberOfPasswordPrompts=1', '-o', 'ConnectTimeout=10', 'desay@10.128.131.169',
           'python3', '-']
result = subprocess.run(command, input=script, text=True, encoding='utf-8',
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=50, env=env)
folder = BATCH / 'records/source_probe_v1'
folder.mkdir(parents=True, exist_ok=True)
(folder/'stdout.json').write_text(result.stdout, encoding='utf-8')
(folder/'stderr.txt').write_text(result.stderr, encoding='utf-8')
(folder/'receipt.json').write_text(json.dumps({'command': command, 'exit_code': result.returncode,
                                              'source_access': 'read_only', 'gpu': False}, indent=2), encoding='utf-8')
if result.returncode: raise SystemExit(result.stderr)
data = json.loads(result.stdout)
for k, v in data.items(): print(k, str(v)[:4500])
