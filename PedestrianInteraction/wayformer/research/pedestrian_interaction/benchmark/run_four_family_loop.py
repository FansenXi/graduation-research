"""Versioned four-family runner using sibling algorithms and canonical methods."""
from datetime import datetime, timezone
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import traceback


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def import_file(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def verified_sources(project, registry):
    data = json.loads(registry.read_text())
    assert data['schema_version'] == 'four_family_source_registry_v1'
    assert data['path_base'] == 'project'
    required = {'engine', 'rolling', 'route_geometry', 'fixed_design', 'fixed_protocol', 'cost'}
    assert set(data['sources']) == required
    result = {}
    for name, reference in data['sources'].items():
        path = (project / reference['path']).resolve()
        assert path.is_relative_to(project.resolve())
        assert sha(path) == reference['sha256'], 'Frozen source changed: ' + str(path)
        result[name] = path
    return result


def main(args):
    if args.device == 'cpu':
        assert os.environ.get('CUDA_VISIBLE_DEVICES') == ''
        assert args.gpu_uuid is None
        gpu = []
    else:
        assert args.device == 'cuda:0' and args.gpu_uuid
        assert os.environ.get('CUDA_VISIBLE_DEVICES') == args.gpu_uuid
        gpu = [args.gpu_uuid]
    restricted = bool(args.scenario_id or args.max_scenarios is not None or args.max_episodes is not None)
    assert not restricted or args.purpose == 'software_regression'
    for limit in (args.max_scenarios, args.max_episodes):
        assert limit is None or limit > 0
    protocol = json.loads(args.protocol.read_text())
    scenarios = protocol['scenarios']
    if args.scenario_id:
        ids = set(args.scenario_id)
        assert ids.issubset({row['scenario_id'] for row in scenarios})
        scenarios = [row for row in scenarios if row['scenario_id'] in ids]
    if args.max_scenarios is not None:
        scenarios = scenarios[:args.max_scenarios]
    tasks = [(scene, method) for scene in scenarios for method in args.methods]
    if args.max_episodes is not None:
        tasks = tasks[:args.max_episodes]
    assert tasks
    # The sibling is the installed canonical module after integration; no B110 path is embedded.
    core_path = Path(__file__).with_name('four_family_loop.py')
    core = import_file(core_path, 'four_family_canonical_core')
    research = args.repo / 'wayformer/research/pedestrian_interaction'
    sys.path.insert(0, str(research / 'methods'))
    import action_time
    import loop_adapter as adapter
    import closed_loop_forecast
    for module in (action_time, adapter, closed_loop_forecast):
        assert Path(module.__file__).resolve().is_relative_to(research.resolve()), module.__file__
    sources = verified_sources(args.project, args.sources)
    engine = import_file(sources['engine'], 'four_family_original_engine')
    rolling = import_file(sources['rolling'], 'four_family_original_rolling')
    geometry = import_file(sources['route_geometry'], 'four_family_original_geometry')
    design = json.loads(sources['fixed_design'].read_text())
    original = json.loads(sources['cost'].read_text())
    fixed_protocol = json.loads(sources['fixed_protocol'].read_text())
    common = engine.shared_parameters(design, original, fixed_protocol)
    deps = (engine, geometry, rolling, adapter, action_time, design, common, original['planning_cost'])
    args.output.mkdir(parents=True, exist_ok=False)
    snapshot = args.output / '_sources'
    snapshot.mkdir()
    source_files = [Path(__file__), core_path, Path(adapter.__file__), Path(action_time.__file__), Path(closed_loop_forecast.__file__), *sources.values(), args.sources, args.protocol]
    source_hashes = {}
    for source in source_files:
        (snapshot / source.name).write_bytes(source.read_bytes())
        source_hashes[str(source)] = sha(source)
    (snapshot / 'source_snapshot.json').write_text(json.dumps(source_hashes, indent=2) + '\n')
    def status(value):
        (args.output / 'status.json').write_text(json.dumps(value, indent=2) + '\n')
    status(dict(state='RUNNING', pid=os.getpid(), started_utc=datetime.now(timezone.utc).isoformat(),
        purpose=args.purpose, tasks=len(tasks), gpu=gpu, threads=1, nice=os.getpriority(os.PRIO_PROCESS, 0)))
    forecaster = closed_loop_forecast.ClosedLoopForecaster(research, args.generator, args.calibration,
        device=args.device, field_budget='full_visible_context')
    results = []
    with (args.output / 'decision_trace.jsonl').open('w') as decision, (args.output / 'evaluation_truth.jsonl').open('w') as truth:
        def emit(stream, row):
            stream.write(json.dumps(core.encode(row), ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n')
            stream.flush()
        for scenario, method in tasks:
            result = core.run_one(scenario, method, deps, forecaster, protocol, lambda row: emit(decision, row), lambda row: emit(truth, row))
            results.append(result)
            status(dict(state='RUNNING', pid=os.getpid(), purpose=args.purpose, completed_runs=len(results), latest=result))
            print(json.dumps(core.encode(result), ensure_ascii=False), flush=True)
    assert len(results) == len(tasks)
    model_integrity = forecaster.model_integrity() if forecaster.models else {}
    assert all(model_integrity.values()), 'Frozen parameters changed during inference'
    for path, frozen in source_hashes.items():
        assert sha(Path(path)) == frozen, 'Source changed during execution: ' + path
    receipt = dict(status='COMPLETED', exit_code=0, purpose=args.purpose, restricted=restricted,
        results=results, source_hashes=source_hashes, argv=sys.argv, methods=args.methods, device=args.device,
        protocol_sha256=sha(args.protocol), cpu_threads=1, gpu=gpu, optimizer_steps=0,
        model_integrity=model_integrity, frozen_model_metadata={name: value[3] for name, value in forecaster.models.items()},
        nice=os.getpriority(os.PRIO_PROCESS, 0), field_budget='full_visible_context',
        pedestrian_delay_role='omitted action-independent constant / unestimated term under shared prediction; not joint-delay game solution',
        priority_role='descriptive v3 field; executable independent right-of-way predicate pending')
    (args.output / 'receipt.json').write_text(json.dumps(core.encode(receipt), ensure_ascii=False, indent=2, allow_nan=False) + '\n')
    status(dict(state='COMPLETE', exit_code=0, purpose=args.purpose, completed_runs=len(results)))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for name in ('project', 'repo', 'protocol', 'generator', 'calibration', 'sources', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--methods', nargs='+', required=True, choices=['cv', 'damped_state', 'vehicle_v3_2s_6p5s'])
    parser.add_argument('--device', choices=['cpu', 'cuda:0'], required=True)
    parser.add_argument('--gpu-uuid')
    parser.add_argument('--purpose', choices=['software_regression', 'development_benchmark'], required=True)
    parser.add_argument('--scenario-id', action='append')
    parser.add_argument('--max-scenarios', type=int)
    parser.add_argument('--max-episodes', type=int)
    args = parser.parse_args()
    try:
        main(args)
    except Exception:
        if args.output.exists():
            (args.output / 'failure.json').write_text(json.dumps(dict(status='FAIL', traceback=traceback.format_exc()), indent=2) + '\n')
        raise
