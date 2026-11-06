"""Build a local rerun package from a completed run's byte-verified sources."""
from pathlib import Path, PurePosixPath
import argparse
import hashlib
import json
import re
import tarfile


def read(path):return json.loads(path.read_text('utf-8'))
def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--name',required=True)
    args=parser.parse_args();root=Path(__file__).resolve().parents[1];run=args.run.resolve()
    assert run.is_relative_to(root/'batches') and read(run/'status.json')['stage']=='passed'
    assert re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{2,79}',args.name)
    manifest=read(run/'source_sha256.json');cfg=read(run/'config.json')
    assert cfg['server']=='10.128.131.169' and cfg['gpu_index']==4
    assert cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    assert 'launch.py' in manifest
    sources={}
    for name,sha in manifest.items():
        relative=PurePosixPath(name);path=(run/'source'/name).resolve()
        assert not relative.is_absolute() and '..' not in relative.parts and '\\' not in name
        assert path.is_relative_to(run/'source') and path.is_file() and digest(path)==sha
        sources[name]=path
    remote_root='/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/reproductions/'+args.name
    destination=root/'work/reproductions'/args.name;destination.mkdir(parents=True,exist_ok=False)
    configs=destination/'configs';configs.mkdir()
    # Recent runs freeze their original configuration too. Preserve every source
    # entry and put rerun location changes in separate configuration files.
    config_rel='configs/server169.json';protocol_rel='configs/protocol.json'
    if config_rel in sources or protocol_rel in sources:
        config_rel='configs/reproduction_server169.json'
        protocol_rel='configs/reproduction_protocol.json'
    assert config_rel not in sources and protocol_rel not in sources
    cfg['remote_root']=remote_root
    cfg['baseline_protocol_path']=remote_root+'/'+protocol_rel
    (destination/config_rel).write_text(json.dumps(cfg,ensure_ascii=False,indent=2)+'\n','utf-8')
    (destination/protocol_rel).write_text(json.dumps(cfg['baseline_protocol'],ensure_ascii=False,indent=2)+'\n','utf-8')
    files={**sources,config_rel:destination/config_rel,protocol_rel:destination/protocol_rel}
    output=destination/'source.tar.gz'
    with tarfile.open(output,'w:gz') as archive:
        for name,path in sorted(files.items()):archive.add(path,arcname=name,recursive=False)
    receipt={'schema_version':1,'origin_run':run.name,'origin_local_path':str(run),
        'origin_config_sha256':digest(run/'config.json'),'origin_source_manifest_sha256':digest(run/'source_sha256.json'),
        'name':args.name,'remote_root':remote_root,'source_files':len(sources),'runtime_source_bytes_preserved':True,
        'changed_config_fields':['remote_root','baseline_protocol_path'],
        'config_relative':config_rel,'protocol_relative':protocol_rel,
        'files':{name:{'sha256':digest(path),'bytes':path.stat().st_size} for name,path in sorted(files.items())},
        'archive':str(output),'archive_sha256':digest(output),'archive_bytes':output.stat().st_size,
        'launch_command':['python3',remote_root+'/launch.py','--config',remote_root+'/'+config_rel,
            '--protocol',remote_root+'/'+protocol_rel,'--run-id',args.name],
        'resource_roots':{key:cfg[key] for key in ['resources_root','carla_root','carla_python','host_runtime_libs']}}
    original=read(run/'config.json')
    assert {k for k in cfg if cfg[k]!=original.get(k)}==set(receipt['changed_config_fields'])
    with tarfile.open(output) as archive:
        assert set(archive.getnames())==set(files)
        for member in archive.getmembers():
            assert member.isfile()
            assert hashlib.sha256(archive.extractfile(member).read()).hexdigest()==receipt['files'][member.name]['sha256']
        for name,expected in manifest.items():
            assert hashlib.sha256(archive.extractfile(name).read()).hexdigest()==expected
    (destination/'receipt.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in receipt.items() if k not in ['files','resource_roots','launch_command']},ensure_ascii=False))


if __name__=='__main__':main()
