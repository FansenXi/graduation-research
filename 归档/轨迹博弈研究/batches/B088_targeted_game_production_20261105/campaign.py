"""Produce CARLA response data until each target quota or search budget is reached."""

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

from targets import BATCH, ROOT, candidates, make_case, point_screen, qualify, read_json, write_json
from transport import run_round

sys.path.insert(0,str(ROOT/'tools'))
from produce_response_data import build_sample, read_episode

DATA_PROTOCOL = ROOT/'batches/B086_response_dataset_20261105/configs/production.json'


def select_next(roads, target, used, output, protocol):
    role = target['role']
    for road in list(candidates(roads,target,used))[:protocol['max_point_per_role']]:
        case = make_case(road,target,protocol)
        path = output/'prescreen'/case['case_id']
        result = point_screen(case,path,protocol)
        print(f"{case['case_id']}: point candidate {'selected' if result['qualified'] else 'skipped'}",
              flush=True)
        if result['qualified']:
            return case
    return None


def accept_round(cases, raw, protocol, options):
    summary = raw/'pilot_summary.json'
    if not summary.is_file():
        return [{'case_id':case['case_id'],'category':'failed','reason':'physical_summary_missing'}
                for case in cases]
    rows = {c['case_id']:c for c in read_json(summary)['cases']}
    results = []
    for case in cases:
        name = case['case_id']
        spec = case['arms']['hold']['source_manifest']
        road = spec['road_source']
        result = {'case_id':name,'source':road,'npc_kind':spec['inserted_actor']}
        try:
            physical = rows[name]
            if not physical['calibration']['qualified'] or not physical['arms']['creep']['calibration']['matched_source_branch']:
                raise ValueError('Physical branches failed initial state calibration')
            episodes = {arm:read_episode(raw/'cases'/cfg['episodes'][0]['episode_id'])
                        for arm,cfg in case['arms'].items()}
            source = {'branch_frame':spec['action_branch_frame'],'split':'development',
                      'lineage':'av2/'+road['scenario_id']}
            sample = build_sample(source,name,episodes,options)
            state = sample['inputs']['history'][-1]['ego']
            if abs(-state[0]-road['distance_m'])>.8 or abs(state[2]-road['speed_mps'])>.5:
                raise ValueError('Observed branch differs from the registered road approach')
            qualification = qualify(sample,protocol)
            result.update(qualification)
            result['sample'] = dict(sample,production_target='early_order_change',road_source=road,
                                    qualification=qualification)
        except (FileNotFoundError,KeyError,ValueError,TypeError) as error:
            result.update(category='failed',reason=str(error))
        results.append(result)
    return results


def publish(output, results, targets, stage):
    out = output/'dataset'
    out.mkdir(exist_ok=True)
    hashes = {}
    for category in ('target','control','diagnostic'):
        data = ''.join(json.dumps(r['sample'],ensure_ascii=False,allow_nan=False,separators=(',',':'))+'\n'
                       for r in results if r['category']==category).encode()
        path = out/f'{category}.jsonl'
        temporary = path.with_suffix('.tmp')
        temporary.write_bytes(data)
        temporary.replace(path)
        hashes[path.name] = sha256(data).hexdigest()
    counts = Counter(r['npc_kind'] for r in results if r['category']=='target')
    value = {'stage':stage,'counts':dict(Counter(r['category'] for r in results)),
             'accepted_initial_states':{t['role']:counts[t['role']] for t in targets},
             'remaining':{t['role']:max(0,t['quota']-counts[t['role']]) for t in targets},
             'file_sha256':hashes,'attempts':[{k:v for k,v in row.items() if k!='sample'} for row in results]}
    write_json(out/'manifest.json',value)
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--protocol',type=Path,default=BATCH/'configs/campaign.json')
    parser.add_argument('--run-id',required=True)
    args = parser.parse_args()
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,48}',args.run_id):
        parser.error('Use a simple run ID of at most 48 characters')
    output = BATCH/'runs'/args.run_id
    output.mkdir(parents=True,exist_ok=True)
    protocol = read_json(args.protocol)
    targets = protocol['targets']
    per_round = protocol.get('max_cases_per_role_per_round',1)
    if (not targets or len({t['role'] for t in targets})!=len(targets)
            or min(t['quota'] for t in targets)<1 or protocol['max_physical_rounds']<1 or per_round<1):
        parser.error('Need unique targets, positive quotas and a physical round budget')
    catalog = ROOT/protocol['road_catalog']
    roads = read_json(catalog)['roads']
    options = dict(read_json(DATA_PROTOCOL),**{k:protocol[k]
                   for k in ('history_s','horizon_s','response_displacement_m')})
    fingerprint = {key:sha256(path.read_bytes()).hexdigest() for key,path in
                   [('protocol',args.protocol),('catalog',catalog),('data_protocol',DATA_PROTOCOL),
                    ('producer',ROOT/'tools/produce_response_data.py'),('campaign',Path(__file__)),
                    ('targets',BATCH/'targets.py'),('transport',BATCH/'transport.py')]}
    frozen = output/'campaign_inputs.json'
    if frozen.is_file() and read_json(frozen)!=fingerprint:
        raise ValueError('Campaign inputs changed; use a new run ID')
    write_json(frozen,fingerprint)
    used, results = set(protocol['excluded_sources']), []
    for number in range(1,protocol['max_physical_rounds']+1):
        accepted = Counter(row['npc_kind'] for row in results if row['category']=='target')
        needed = [target for target in targets if accepted[target['role']]<target['quota']]
        if not needed:
            break
        run = f'{args.run_id}_r{number:02}'
        round_dir = output/run
        plan = round_dir/'plan.json'
        if plan.is_file():
            cases = read_json(plan)['cases']
        else:
            cases = []
            for target in needed:
                for _ in range(min(per_round,target['quota']-accepted[target['role']])):
                    case = select_next(roads,target,used,output,protocol)
                    if case is None:
                        break
                    cases.append(case)
                    used.add(case['arms']['hold']['source_manifest']['road_source']['scenario_id'])
            write_json(plan,{'cases':cases,'requested_roles':[t['role'] for t in needed]})
        if not cases:
            break
        used.update(case['arms']['hold']['source_manifest']['road_source']['scenario_id'] for case in cases)
        raw,status = run_round(round_dir,run,cases)
        received = accept_round(cases,raw,protocol,options)
        write_json(round_dir/'acceptance.json',{'physical_status':status,'results':received})
        results.extend(received)
        snapshot = publish(output,results,targets,'running')
        print(f"{run}: {snapshot['accepted_initial_states']}, remaining {snapshot['remaining']}",flush=True)
    result = publish(output,results,targets,'terminal')
    print(json.dumps({'accepted':result['accepted_initial_states'],'remaining':result['remaining']}),flush=True)
    return 2 if any(result['remaining'].values()) else 0


if __name__=='__main__':
    raise SystemExit(main())
