"""Build a cyclist capture with an observed approach before intervention."""

import argparse
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import sys

BATCH=Path(__file__).resolve().parent
ROOT=BATCH.parents[1]
PRIOR=ROOT/'batches/B085_av2_custom_crossings_20261105'
sys.path.insert(0,str(PRIOR))
from compose import PROTOCOL, make_case
from acquire import read_json, write_json
from prepare_cases import run_pair, steps
from audit import compare_pair


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--point-run',type=Path,required=True)
    parser.add_argument('--point-out',type=Path,required=True)
    parser.add_argument('--case-out',type=Path,required=True)
    args=parser.parse_args()
    if any(p.exists() for p in (args.point_run,args.point_out,args.case_out)):
        parser.error('Use new paths')
    records=PRIOR/'results/road_approaches.json'
    roads=[r for r in read_json(records)['roads'] if 3.8<=r['speed_mps']<=4.5 and r['distance_m']>=17.]
    road=min(roads,key=lambda r:(abs(r['distance_m']-19.)+.7*abs(r['speed_mps']-4.1),
                                r['scenario_id'],r['source_frame']))
    protocol=deepcopy(PROTOCOL)
    protocol['bicycle']['offset_m']=3.6
    case=make_case('bicycle',road,protocol)
    for cfg in case['arms'].values():
        clock=cfg['clock']['physics_step_ns']/1e9
        branch=round(1./clock)
        ego,npc=cfg['scene']['actors']
        ego['initial_state']['position_sl_m'][0]-=road['speed_mps']
        for segment in ego['ego_segments']:
            segment['from_frame']+=branch
            segment['until_frame']+=branch
        ego['ego_segments'].insert(0,{'from_frame':0,'until_frame':branch,'target_speed_mps':road['speed_mps']})
        cfg['scene']['timeout_frames']+=branch
        npc['behavior'].update(rule_time_margin_s=.25,decision_start_frame=branch)
        cfg['source_manifest'].update(batch=BATCH.name,action_branch_frame=branch,
                                      road_catalog_sha256=sha256(records.read_bytes()).hexdigest())
    args.point_run.mkdir(parents=True)
    summary=run_pair(case['arms'],args.point_run)
    traces={arm:steps(args.point_run/f'bicycle_{arm}'/f'bicycle_{arm}'/'steps.jsonl') for arm in case['arms']}
    summary['audit']={arm:compare_pair(traces['hold'],traces[arm],case['arms'][arm],.05)
                      for arm in ('slow','creep')}
    if not any(row['npc_responded_before_first_car_front'] for row in summary['audit'].values()):
        raise ValueError('Pilot did not support early cyclist response')
    write_json(args.point_out,dict(summary,road=road,branch_frame=branch))
    write_json(args.case_out,{'cases':[case]})


if __name__=='__main__':
    main()
