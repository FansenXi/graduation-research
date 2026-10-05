"""Record CPU-only checks. Never launches VLA inference, simulation or training."""
import ast,json,subprocess,sys
from datetime import datetime,timezone
from pathlib import Path
from build_training_entry import build
from prepare import validate_package
from pilot_core import file_hash

ROOT=Path(__file__).resolve().parent
def main():
    validate_package()
    files=sorted(ROOT.glob('*.py'))
    for p in files:ast.parse(p.read_text(encoding='utf-8'))
    if (ROOT/'finetune_pilot.py').read_text()!=build():raise ValueError('Generated training entry is stale')
    tests=subprocess.run([sys.executable,'-m','unittest','discover','-s',str(ROOT/'tests'),'-v'],capture_output=True,text=True)
    report={'at_utc':datetime.now(timezone.utc).isoformat(),
      'scope':'CPU synthetic tests, parsing and source/config checks only; no VLA or real data execution',
      'passed':tests.returncode==0,'test_output':tests.stdout+tests.stderr,
      'file_sha256':{p.name:file_hash(p) for p in files}}
    (ROOT/'local_verification.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(tests.stdout+tests.stderr)
    print('Saved',ROOT/'local_verification.json')
    raise SystemExit(tests.returncode)

if __name__=='__main__':main()
