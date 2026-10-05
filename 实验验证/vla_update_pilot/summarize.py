"""Summarize paired rollout JSONL without treating technical errors as task failures."""
import argparse
import json
from pathlib import Path
from pilot_core import summarize_pairs

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--parent',required=True);p.add_argument('--child',required=True)
    p.add_argument('--output',required=True);a=p.parse_args()
    read=lambda f:[json.loads(s) for s in Path(f).read_text(encoding='utf-8').splitlines() if s.strip()]
    parent,child=read(a.parent),read(a.child)
    result={'scope':'fixed-pool descriptive; incomplete pairs require resolution; no acceptance inference',
            'tasks':summarize_pairs(parent,child),
            'cost_seconds':{name:{field:sum(r.get(field,0) for r in rows) for field in
               ['rollout_seconds','inference_seconds','environment_seconds','reset_seconds','trace_write_seconds']}
               for name,rows in [('parent',parent),('child',child)]}}
    result['cost_note']='Episode timing columns overlap; do not sum them. Wall time includes setup and file hashing.'
    result['run_costs']={}
    for name,path in [('parent',a.parent),('child',a.child)]:
        receipt=Path(path).parent/'run.json'
        if receipt.exists():
            meta=json.loads(receipt.read_text())
            result['run_costs'][name]={k:meta.get(k) for k in ['completed','model_load_seconds','wall_seconds']}
        else:result['run_costs'][name]={'status':'run receipt not provided; total cost unavailable'}
    with Path(a.output).open('x',encoding='utf-8') as f:json.dump(result,f,ensure_ascii=False,indent=2)
    print(json.dumps(result,ensure_ascii=False,indent=2))

if __name__=='__main__':main()
