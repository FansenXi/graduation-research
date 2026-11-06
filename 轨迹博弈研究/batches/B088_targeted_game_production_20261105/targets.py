"""Select road approaches and classify the corresponding measured game samples."""

from copy import deepcopy
from hashlib import sha256
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/'batches/B085_av2_custom_crossings_20261105'))
from compose import PROTOCOL, make_case as base_case
from acquire import read_json, write_json
from audit import compare_pair
from prepare_cases import run_pair, steps


def candidates(roads, target, excluded):
    def score(road):
        return (abs(road['distance_m']-target['preferred_distance_m'])
                + .7*abs(road['speed_mps']-target['preferred_speed_mps']),
                road['scenario_id'],road['source_frame'])

    seen = set(excluded)
    for road in sorted(roads,key=score):
        source = road['scenario_id']
        if source in seen or not all(target[key][0]<=road[key]<=target[key][1] for key in ('speed_mps','distance_m')):
            continue
        seen.add(source)
        yield road


def make_case(road, target, protocol):
    recipe = deepcopy(PROTOCOL)
    role = target['role']
    recipe[role]['offset_m'] = target['npc_offset_m']
    case = base_case(role,road,recipe)
    key = role+'_'+sha256(road['scenario_id'].encode()).hexdigest()[:8]
    case['case_id'] = key
    for arm,cfg in case['arms'].items():
        dt = cfg['clock']['physics_step_ns']/1e9
        branch = round(protocol['history_s']/dt)
        ego,npc = cfg['scene']['actors']
        ego['initial_state']['position_sl_m'][0] -= protocol['history_s']*road['speed_mps']
        for part in ego['ego_segments']:
            part['from_frame'] += branch
            part['until_frame'] += branch
        ego['ego_segments'].insert(0,{'from_frame':0,'until_frame':branch,'target_speed_mps':road['speed_mps']})
        npc['behavior'].update(rule_time_margin_s=target['npc_time_margin_s'],decision_start_frame=branch)
        cfg['scene']['timeout_frames'] += branch
        cfg['episodes'][0]['episode_id'] = f'{key}_{arm}'
        cfg['source_manifest'].update(batch=BATCH.name,action_branch_frame=branch,target='early_order_change')
    return case


def qualify(sample, protocol):
    comparison = next(p for p in sample['comparisons'] if p['actions']==['hold','creep'])
    labels = [sample['actions'][arm]['labels'] for arm in ('hold','creep')]
    risk, response = (comparison[k] for k in ('first_risk_s','first_npc_displacement_s'))
    lead = None if risk is None or response is None else round(risk-response,3)
    checks = {
        'early_response':comparison['response_class']=='before_risk' and lead is not None and lead>=protocol['min_lead_s'],
        'order_changed':comparison['order_changed'] and [item['center_pass_order'] for item in labels]==['ego','npc'],
        'both_complete':all(item['rollout_outcome']=='complete' for item in labels),
        'clearance':all(item['minimum_box_clearance_m']>=protocol['min_clearance_m'] for item in labels),
    }
    if all(checks.values()):
        category = 'target'
    elif checks['both_complete'] and checks['clearance']:
        category = 'control'
    else:
        category = 'diagnostic'
    return {'category':category,'checks':checks,'lead_s':lead,'comparison':comparison}


def point_screen(case, path, protocol):
    result_path = path/'selection.json'
    if result_path.is_file():
        return read_json(result_path)
    raw = path/'point'
    if raw.exists():
        previous = len(list(path.glob('point_attempt_*')))
        raw = path/f'point_attempt_{previous+1}'
    raw.mkdir(parents=True)
    metrics = run_pair(case['arms'],raw)
    relevant = ('hold','creep')
    traces = []
    for arm in relevant:
        episode = case['arms'][arm]['episodes'][0]['episode_id']
        traces.append(steps(raw/episode/episode/'steps.jsonl'))
    audit = compare_pair(*traces,case['arms']['creep'],protocol['response_displacement_m'])
    hold, creep = (metrics['arms'][arm] for arm in relevant)
    observed_risk = min((t for t in (audit['hold']['car_front_s'],audit['intervention']['car_front_s'])
                         if t is not None),default=None)
    first = audit['first_npc_position_difference_s']
    lead = None if first is None or observed_risk is None else round(observed_risk-first,3)
    qualified = (audit['npc_responded_before_first_car_front'] and lead is not None and lead>=protocol['min_lead_s']
                 and hold['first_center_pass']=='ego' and creep['first_center_pass'] not in (None,'ego')
                 and min(hold['min_box_clearance_m'],creep['min_box_clearance_m'])>=protocol['min_clearance_m'])
    result = {'qualified':qualified,'lead_s':lead,'audit':audit,'rollouts':metrics['arms']}
    write_json(result_path,result)
    return result
