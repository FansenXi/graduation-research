"""Shared entry point for local and frozen remote episode runs."""
from dataclasses import replace,fields,is_dataclass
from collections.abc import Mapping
from pathlib import Path
import argparse,hashlib,json,os,subprocess,sys,traceback
from .configuration import load_run_spec_bytes,assemble
from .runtime import EpisodeRunner
__all__=['main']

def _payload(value):
    if is_dataclass(value):return {f.name:_payload(getattr(value,f.name)) for f in fields(value)}
    if isinstance(value,Mapping):return {k:_payload(v) for k,v in value.items()}
    if isinstance(value,(list,tuple)):return [_payload(v) for v in value]
    return value


def _git_snapshot_source(package: Path, source_bytes: dict[str, bytes], ref: str = 'HEAD', *, complete: bool = True) -> dict:
    """Describe whether the captured package bytes match a local Git commit."""
    def git(*args, directory=package):
        return subprocess.run(['git', '-C', str(directory), *args], capture_output=True,
                              check=True, timeout=5).stdout

    try:
        root = Path(os.fsdecode(git('rev-parse', '--show-toplevel')).strip()).resolve()
        commit = git('rev-parse', '--verify', ref + '^{commit}').decode('ascii').strip()
        object_format = git('rev-parse', '--show-object-format').decode('ascii').strip()
        if object_format not in ('sha1', 'sha256'):
            return {'status': 'unavailable', 'reason': 'unsupported Git object format'}
        relative = package.resolve().relative_to(root).as_posix().rstrip('/')
        tree = git('ls-tree', '-r', '-z', commit, '--', relative, directory=root)
        tracked = {}
        for item in tree.split(b'\0'):
            if not item:
                continue
            metadata, raw_name = item.split(b'\t', 1)
            name = os.fsdecode(raw_name)
            prefix = relative + '/'
            if name.startswith(prefix) and '/' not in name[len(prefix):] and name.endswith('.py'):
                tracked[name[len(prefix):]] = metadata.split()[2].decode('ascii')
        if not tracked:
            return {'status': 'not_tracked', 'repository_commit': commit, 'object_format': object_format}
        differences = []
        names = set(tracked) | set(source_bytes) if complete else set(source_bytes)
        for name in sorted(names):
            data = source_bytes.get(name)
            if data is None:
                differences.append(name)
                continue
            blob = f'blob {len(data)}\0'.encode('ascii') + data
            if hashlib.new(object_format, blob).hexdigest() != tracked.get(name):
                differences.append(name)
        return {'status': 'differs_from_commit' if differences else 'matches_commit',
                'commit': commit, 'object_format': object_format, 'different_files': differences}
    except (OSError, ValueError, UnicodeError, subprocess.SubprocessError) as exc:
        return {'status': 'unavailable', 'reason': type(exc).__name__}

def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--require-git-match', action='store_true')
    args = parser.parse_args(argv)

    config_bytes = args.config.read_bytes()
    normalized_config = config_bytes.replace(b'\r\n', b'\n').replace(b'\r', b'\n')
    spec = load_run_spec_bytes(normalized_config, config_path=args.config)
    output = args.out.resolve()
    output.mkdir(parents=True, exist_ok=False)
    source_root = output / 'source'
    package = source_root / 'trajectory_game'
    package.mkdir(parents=True)
    hashes = {}
    source_bytes = {}
    for path in Path(__file__).parent.glob('*.py'):
        data = path.read_bytes()
        (package / path.name).write_bytes(data)
        hashes[path.name] = hashlib.sha256(data).hexdigest()
        source_bytes[path.name] = data

    entry = Path(__file__).parent.parent / 'run_core.py'
    if not entry.is_file():
        entry = Path(__file__).resolve().parents[2] / 'tools/run_core.py'
    entry_bytes = entry.read_bytes() if entry.is_file() else None
    if entry_bytes is not None:
        (source_root / 'run_core.py').write_bytes(entry_bytes)
        entry_git = _git_snapshot_source(entry.parent, {'run_core.py': entry_bytes}, complete=False)
    else:
        entry_git = {'status': 'unavailable', 'reason': 'entry not found'}
    (source_root / 'input_config.json').write_bytes(config_bytes)
    source = dict(spec.source_manifest,
        runtime_source_sha256=hashes,
        config_sha256=hashlib.sha256(config_bytes).hexdigest(),
        runtime_git_snapshot=_git_snapshot_source(Path(__file__).parent, source_bytes),
        entry_git_snapshot=entry_git,
        entry_sha256=hashlib.sha256(entry_bytes).hexdigest() if entry_bytes is not None else None,
        status='runtime_frozen')

    summaries = []
    fault = None
    try:
        if args.require_git_match and (source['runtime_git_snapshot']['status'] != 'matches_commit' or
                entry_git['status'] != 'matches_commit' or
                source['runtime_git_snapshot']['commit'] != entry_git['commit']):
            raise ValueError('Runtime package and entry snapshots do not match the same Git commit')
        for episode in spec.episodes:
            one = replace(spec, episodes=(episode,),
                          resources=dict(spec.resources, output=str(output / episode['episode_id'])),
                          source_manifest=source)
            summary = EpisodeRunner().run(one, assemble(one))
            summaries.append(_payload(summary))
            if summary.fault:
                fault = summary.fault
                break
    except Exception as exc:
        fault = {'type': type(exc).__name__, 'message': str(exc), 'traceback': traceback.format_exc()}
    result = {'status': 'failed' if fault else 'passed', 'architecture_id': spec.architecture_id,
              'episodes': summaries, 'fault': _payload(fault), 'source_manifest': _payload(source)}
    (output / 'pilot_summary.json').write_text(
        json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    print(json.dumps({'status': result['status'], 'episodes': len(summaries), 'out': str(output)}, ensure_ascii=False))
    return int(fault is not None)

if __name__=='__main__':raise SystemExit(main())
