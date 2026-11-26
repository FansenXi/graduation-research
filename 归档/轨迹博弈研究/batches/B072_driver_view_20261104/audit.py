"""Verify that driver footage and overhead footage match the original physical episodes."""

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys

from client import BATCH, make_case, read, write

REFERENCE = BATCH.parent/'B068_triad_ego_branch_20261103'
sys.path.append(str(BATCH.parent/'B070_follow_candidates_20261104'))
from coverage_checks import check_trace, compare_prefix, digest, frozen_runtime, read_map, require


def decoded_frames(ffmpeg, path, size):
    result = subprocess.run([str(ffmpeg),'-hide_banner','-nostats','-progress','pipe:1','-i',str(path),
                             '-f','null','-'],capture_output=True,text=True,check=True)
    info = next(line for line in result.stderr.splitlines() if 'Video:' in line)
    require(f'{size[0]}x{size[1]}' in info and '20 fps' in info, 'encoded resolution or timing differs')
    return int(re.findall(r'^frame=(\d+)',result.stdout,re.M)[-1])


def audit(run, ffmpeg):
    protocol = read(BATCH/'configs/protocol.json')
    require(read(run/'config.json')['baseline_protocol'] == protocol, 'protocol mismatch')
    pilot = read(run/'pilot_summary.json')
    require(pilot['status'] == 'passed' and pilot['backend'] == 'carla', 'physical runner failed')
    runtime = frozen_runtime(run)
    old_run = REFERENCE/'records/raw/triad_branch_v1/cases'
    old_metrics = read(REFERENCE/'results/physical_branch_v1.json')['cases']
    results = {}
    for case in protocol['cases']:
        name = case['name']
        folder = run/'cases'/name
        ep = folder/name
        old = old_run/name/name
        config = read(folder/'source/input_config.json')
        expected = make_case(protocol,case,'carla',{k:v for k,v in config['resources'].items() if k != 'backend'})
        require(config == expected, 'config mismatch')
        result, old_result = read(ep/'episode_summary.json'), read(old/'episode_summary.json')
        require(not result['fault'] and result['frame_count'] == old_result['frame_count']
                and result['participants'] == old_result['participants']
                and result['task_outcome'] == old_result['task_outcome'], 'replay task differs')
        trace, source = ep/'steps.jsonl',old/'steps.jsonl'
        require(digest(trace) == result['artifact_manifest']['steps_sha256'], 'new trace hash mismatch')
        require(digest(source) == next(x['steps_sha256'] for x in old_metrics if x['name'] == name), 'historical trace hash mismatch')
        rows, previous = [[json.loads(line) for line in p.read_text('utf-8').splitlines()] for p in (trace,source)]
        prefix = compare_prefix({'rows':rows},{'rows':previous},len(rows),protocol['audit'])
        require(prefix['matches'] and prefix['position_max_m'] == prefix['velocity_max_mps'] == prefix['heading_max_rad'] == 0.,
                'new camera changed actual physical states or controls')
        require(all(x['issued_commands'] == y['issued_commands'] and x['task_result'] == y['task_result']
                    for x,y in zip(rows,previous,strict=True)), 'new camera changed issued controls or events')
        specs = {a['actor_id']:a for a in read(ep/'resolved_run_spec.json')['scene']['actors']}
        world = read_map(ep,'carla',protocol,specs)
        _, readbacks, _ = check_trace(rows,result,config,specs,protocol,world)
        cameras = read(ep/'driver_view.json')
        native_start = rows[0]['world_frame']['native_frame']
        native_end = rows[-1]['world_frame']['native_frame']
        require(cameras['driver']['parent_actor_id'] == read(ep/'carla_world.json')['actor_ids']['ego'],
                'driver camera is not attached to ego')
        for camera in cameras.values():
            count = decoded_frames(ffmpeg, ep/camera['file'], camera['size_px'])
            require(count == camera['frames'] == len(rows) and camera['fps'] == 20
                    and camera['first_native_frame'] == native_start and camera['last_native_frame'] == native_end,
                    'recording frame range mismatch')
        results[name] = {'frames':len(rows),'readbacks':readbacks,'outcome':result['task_outcome'],
                         'historical_replay':prefix,'cameras':cameras}
    require(len(results) == len(pilot['cases']) == 2, 'unexpected case count')
    return {'status':'passed','runtime':runtime,'cases':results}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--ffmpeg',type=Path,required=True)
    args = parser.parse_args()
    result = audit(args.run,args.ffmpeg)
    args.out.parent.mkdir(exist_ok=True)
    write(args.out,result)
    print(json.dumps({k:v['frames'] for k,v in result['cases'].items()}))
