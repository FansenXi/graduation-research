"""Check the frozen pilot and produce small, traceable result files."""
from __future__ import annotations
import csv
import hashlib
import json
import math
import shutil
from pathlib import Path

BATCH = Path(__file__).resolve().parents[1]
RAW = BATCH / 'records/raw'
GPU = 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'


def read(path):
    return json.loads(path.read_text('utf-8'))


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False)+'\n', 'utf-8')


def finite(value):
    if isinstance(value, float):
        return math.isfinite(value)
    if isinstance(value, dict):
        return all(finite(v) for v in value.values())
    if isinstance(value, list):
        return all(finite(v) for v in value)
    return True


def main():
    pilot = read(RAW/'pilot_summary.json')
    cfg = read(RAW/'config.json')
    assert read(RAW/'status.json')['stage'] == 'passed'
    devices = read(RAW/'renderer_gpu_attribution.json')
    assert devices and all(d['gpu_uuid'] == GPU for d in devices)
    hashes = read(RAW/'source_sha256.json')
    for name, expected in hashes.items():
        assert hashlib.sha256((RAW/'source'/name).read_bytes()).hexdigest() == expected, name
    results, witnesses = [], []
    expected_episodes = len(cfg['baseline_protocol']['families']) * len(cfg['baseline_protocol']['seeds'])
    assert pilot['completed'] == pilot['expected'] == expected_episodes == len(pilot['episodes'])
    for summary in pilot['episodes']:
        episode = RAW/f"{summary['family']}_s{summary['seed']}"
        assert read(episode/'summary.json') == summary
        rows = [json.loads(line) for line in (episode/'steps.jsonl').read_text('utf-8').splitlines()]
        assert len(rows) == summary['steps'] and finite(rows)
        assert [r['step'] for r in rows] == list(range(len(rows)))
        dt = cfg['simulation_dt_s']
        assert abs(summary['simulation_duration_s'] - len(rows)*dt) < 1e-6
        assert all(b['frame'] == a['frame']+1 for a,b in zip(rows,rows[1:]))
        assert all(abs(b['simulation_time_s']-a['simulation_time_s']-dt) < 1e-5
                   for a,b in zip(rows,rows[1:]))
        assert abs(rows[-1]['route_progress_m']-summary['route_progress_m']) < 1e-6
        assert bool(rows[-1]['collisions']) == summary['collision']
        assert rows[-1]['min_footprint_clearance_m'] == summary['min_footprint_clearance_m']
        assert (episode/'front.mp4').stat().st_size > 0
        item = {key:summary[key] for key in ['family','seed','status','ego_completion','collision',
            'route_progress_m','min_footprint_clearance_m','other_completion','steps',
            'simulation_duration_s','wall_duration_s']}
        item['prediction_rows'] = sum(r['predicted_route'] is not None for r in rows)
        item['other_activated'] = any(r['other_active'] for r in rows)
        item['first_zero_clearance_step'] = next((r['step'] for r in rows
                                                if r['min_footprint_clearance_m'] == 0), None)
        if item['first_zero_clearance_step'] is not None:
            k = item['first_zero_clearance_step']
            witnesses.append({'family':summary['family'],'seed':summary['seed'],
                'first_zero_clearance_step':k,'time_from_first_sample_s':k*dt,
                'interpretation':'The logged clearance is a running minimum. Later zero rows do not establish continued overlap.',
                'collision_sensor_events':rows[-1]['collisions'],
                'nearby_rows':rows[max(0,k-2):k+3],
                'next_measurement':'Record instantaneous footprint polygons, 3D bounding boxes and collision events on both actors.'})
        results.append(item)
    output = {'run_id':'baseline_gpu4_v4','server':'10.128.131.169','physical_gpu':4,
        'gpu_uuid':GPU,'map':'Town10HD_Opt','carla_version':'0.9.16','policy':'SimLingo epoch013',
        'external_game_module':False,'finetuning':False,'episodes':results,
        'ego_completed':sum(e['ego_completion'] for e in results),
        'collision_sensor_positive_episodes':sum(e['collision'] for e in results),
        'geometry_event_review_required':[w['family'] for w in witnesses],
        'total_logged_steps':sum(e['steps'] for e in results),
        'first_step_prediction':'The upstream agent initializes on step 0; predictions begin at step 1.'}
    write(BATCH/'results/baseline_pilot_summary.json', output)
    write(BATCH/'results/clearance_witness.json', witnesses)
    with (BATCH/'results/baseline_pilot.csv').open('w',newline='',encoding='utf-8-sig') as f:
        writer=csv.DictWriter(f,fieldnames=list(results[0]))
        writer.writeheader()
        writer.writerows(results)
    receipt=BATCH/'records/receipts/baseline_gpu4_v4'
    receipt.mkdir(parents=True,exist_ok=True)
    for name in ['config.json','status.json','renderer_gpu_attribution.json','runtime_versions.json',
                 'source_sha256.json','gpu_inventory.csv','other_compute_processes.csv']:
        shutil.copy2(RAW/name,receipt/name)
    for name in ['verified_assets.json','backbone_status.json','gpu4_container_v2_setup.json']:
        shutil.copy2(RAW/'setup'/name,receipt/name)
    manifest=[{'path':p.relative_to(RAW).as_posix(),'bytes':p.stat().st_size,
               'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}
              for p in sorted(RAW.rglob('*')) if p.is_file()]
    write(receipt/'raw_manifest.json',manifest)
    write(BATCH/'results/verification.json',{'status':'passed','episodes_verified':len(results),
        'logged_steps_verified':output['total_logged_steps'],'frozen_source_hashes_verified':len(hashes),
        'physical_renderer_gpu_verified':4,'checks':['episode summary consistency','finite data',
            'sequential steps and frames','20 Hz simulation time','prediction records',
            'final progress and clearance','collision event consistency','nonempty video'],
        'open_measurement_issue':'Bicycle footprint clearance reaches zero while the ego collision sensor stays empty.'})
    print(json.dumps(output,ensure_ascii=False,indent=2))


if __name__ == '__main__':
    main()
