"""Archive only diagnostic steps 0/1 after their final validation.

The development runner never loads these steps after all final validations.
Evaluated steps 100/500 remain materialised. No candidate is discarded.
"""
import argparse
import json
from pathlib import Path
import sys
import time
from checkpoint_delta import pack,sha


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root',default='/root/autodl-tmp/graduation-research')
    p.add_argument('--branch',required=True)
    a=p.parse_args();root=Path(a.root);branch=root/'runs'/a.branch
    if branch.resolve().parent != (root/'runs').resolve():
        raise ValueError('Branch must be an immediate run directory')
    deadline=time.monotonic()+1800
    while True:
        progress=json.loads((branch/'progress.json').read_text())
        if progress['stage']=='failed':raise RuntimeError('Branch failed; diagnostics preserved')
        passed={s['name']:s['result'] for s in progress['stages'] if s['status']=='passed'}
        if all(f'checkpoint_{step}_final_validation' in passed for step in (1,100,500)):break
        if time.monotonic()>deadline:raise TimeoutError('Final checkpoint validation not completed')
        time.sleep(15)
    receipts=[]
    for name,stage in [('zero-init--0_chkpt','zero_checkpoint_validation'),(a.branch+'--1_chkpt','checkpoint_1_final_validation')]:
        directory=branch/'checkpoints'/name
        expected=passed[stage]['identity']['files']
        for source in sorted(directory.glob('model-*.safetensors')):
            if sha(source)!=expected[source.name]:raise ValueError('Diagnostic shard changed since validation')
            print('PACK',source,flush=True)
            receipt=pack(source,root/'models/parent-original'/source.name,
                         source.with_suffix(source.suffix+'.vladelta'),retire_source=True)
            receipts.append(receipt)
            result={'branch':a.branch,'receipts':receipts,'completed':False,'scope':'Lossless diagnostics only; steps 100/500 remain materialised'}
            out=root/'results'/f'{a.branch}-diagnostic-compaction.json'
            temporary=out.with_suffix('.tmp');temporary.write_text(json.dumps(result,indent=2));temporary.replace(out)
            print('VERIFIED',source.name,flush=True)
    result['completed']=True
    temporary=out.with_suffix('.tmp');temporary.write_text(json.dumps(result,indent=2));temporary.replace(out)
    print('DIAGNOSTIC_COMPACTION_COMPLETE',flush=True)


if __name__=='__main__':main()
