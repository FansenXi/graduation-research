"""Compare same-state branches before the first car enters the conflict."""

import argparse
import json
from math import dist
from pathlib import Path


def first_match(rows, predicate):
    return next((row['world_frame']['frame'] for row in rows if predicate(row)), None)


def compare_pair(hold, intervention, cfg, response_threshold):
    npc = cfg['scene']['actors'][1]['actor_id']
    dt = cfg['clock']['physics_step_ns'] / 1e9
    conflict = cfg['scene']['public_geometry']['conflict_s_m']
    near_lane_edge = cfg['scene']['public_geometry']['ego_lane_lateral_bounds_m'][1]

    def state(row, key):
        return row['world_frame']['actors'][key]

    def time(frame):
        return round(frame*dt, 3) if frame is not None else None

    def events(rows):
        car_entry = first_match(rows, lambda row: max(s for s, _ in state(row, 'ego')['box_vertices_sl_m'])
                                >= conflict)
        npc_entry = first_match(rows, lambda row: min(l for _, l in state(row, npc)['box_vertices_sl_m'])
                                <= near_lane_edge)
        initial = state(rows[0], npc)['position_sl_m']
        departure = first_match(rows, lambda row: dist(state(row, npc)['position_sl_m'], initial)
                                >= response_threshold)
        return {'car_front_s': time(car_entry), 'npc_lane_entry_s': time(npc_entry),
                'npc_departure_s': time(departure)}

    same = hold[0]['world_frame']['actors'] == intervention[0]['world_frame']['actors']
    a, b = events(hold), events(intervention)
    car_front = min((x for x in (a['car_front_s'], b['car_front_s']) if x is not None), default=float('inf'))
    displacement = None
    control = None
    for left, right in zip(hold, intervention):
        frame = left['world_frame']['frame']
        if frame != right['world_frame']['frame']:
            raise ValueError('Pair frame mismatch')
        if frame and control is None:
            left_feedback = left['world_frame']['feedback']['ego']
            right_feedback = right['world_frame']['feedback']['ego']
            if left_feedback['control_readback'] != right_feedback['control_readback']:
                control = frame
        if displacement is None and dist(state(left, npc)['position_sl_m'],
                                         state(right, npc)['position_sl_m']) >= response_threshold:
            displacement = frame
    return {'same_initial_state': same, 'hold': a, 'intervention': b,
            'first_ego_control_readback_difference_s': time(control),
            'first_npc_position_difference_s': time(displacement),
            'npc_responded_before_first_car_front': (control is not None and displacement is not None
                                                    and control < displacement and time(displacement) < car_front)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-dir',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    summary = json.loads((args.run_dir/'pilot_summary.json').read_bytes())
    result = {}
    for case in summary['cases']:
        traces, configs = {}, {}
        for arm, value in case['arms'].items():
            if value.get('fault') is not None:
                continue
            episode = f"{case['case_id']}_{arm}"
            path = args.run_dir/'cases'
            configs[arm] = json.loads((path/f'{episode}.json').read_bytes())
            with (path/episode/'steps.jsonl').open(encoding='utf-8') as stream:
                traces[arm] = [json.loads(line) for line in stream]
        result[case['case_id']] = {arm:compare_pair(traces['hold'],rows,configs[arm],0.05)
                                   for arm,rows in traces.items() if arm != 'hold' and 'hold' in traces}
    with args.out.open('x',encoding='utf-8',newline='\n') as stream:
        json.dump({'case_audits':result},stream,indent=2,allow_nan=False)
        stream.write('\n')


if __name__ == '__main__':
    main()
