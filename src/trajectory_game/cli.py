"""Shared entry point for local and frozen remote episode runs."""
from dataclasses import replace,fields,is_dataclass
from collections.abc import Mapping
from pathlib import Path
import argparse,hashlib,json,sys,traceback,shutil
from .configuration import load_run_spec,assemble
from .runtime import EpisodeRunner
__all__=['main']

def _payload(value):
    if is_dataclass(value):return {f.name:_payload(getattr(value,f.name)) for f in fields(value)}
    if isinstance(value,Mapping):return {k:_payload(v) for k,v in value.items()}
    if isinstance(value,(list,tuple)):return [_payload(v) for v in value]
    return value

def main(argv=None):
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args(argv)
    spec=load_run_spec(args.config);output=args.out.resolve();output.mkdir(parents=True,exist_ok=False)
    source_root=output/'source';package=source_root/'trajectory_game';package.mkdir(parents=True)
    hashes={}
    for p in Path(__file__).parent.glob('*.py'):
        data=p.read_bytes();(package/p.name).write_bytes(data);hashes[p.name]=hashlib.sha256(data).hexdigest()
    entry=Path(__file__).parent.parent/'run_core.py'
    if not entry.is_file():entry=Path(__file__).resolve().parents[2]/'tools/run_core.py'
    if entry.is_file():shutil.copyfile(entry,source_root/'run_core.py')
    shutil.copyfile(args.config,source_root/'input_config.json')
    source=dict(spec.source_manifest,runtime_source_sha256=hashes,config_sha256=hashlib.sha256(args.config.read_bytes()).hexdigest(),status='runtime_frozen')
    summaries=[];fault=None
    try:
        for episode in spec.episodes:
            one=replace(spec,episodes=(episode,),resources=dict(spec.resources,output=str(output/episode['episode_id'])),source_manifest=source)
            summary=EpisodeRunner().run(one,assemble(one));summaries.append(_payload(summary))
            if summary.fault:fault=summary.fault;break
    except Exception as exc:
        fault={'type':type(exc).__name__,'message':str(exc),'traceback':traceback.format_exc()}
    result={'status':'failed' if fault else 'passed','architecture_id':spec.architecture_id,'episodes':summaries,'fault':_payload(fault),'source_manifest':_payload(source)}
    (output/'pilot_summary.json').write_text(json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf-8')
    print(json.dumps({'status':result['status'],'episodes':len(summaries),'out':str(output)},ensure_ascii=False))
    return int(fault is not None)

if __name__=='__main__':raise SystemExit(main())
