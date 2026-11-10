"""Exercise all three policies on archived B037 observations; no simulator is started."""
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
RELEASE = BATCH/'release'
sys.path.insert(0, str(RELEASE))
import auxiliary_policy as policy
from method_loop import validate
from planning import Scene


def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def main():
    p = read(RELEASE/'configs/three_arm.json')
    server = read(RELEASE/'configs/server169_b067.json')
    validate(p, server['simulation_dt_s'])
    require(p['expected_episodes'] == 3 and p['paired_groups'] == 1, 'three-arm budget')
    require(p['seeds'] == [97] and [x['id'] for x in p['initial_variants']] == ['approach6']
            and [x['id'] for x in p['npc_styles']] == ['courteous'], 'scene group')
    root = ROOT/'batches/B037_independent_transfer_20261031/records/raw/independent_NPC_blind30_v1'
    episode = 'vehicle_merge_s97_vapproach6_courteous_pi_hold_cv'
    paths = [root/episode/'plans.jsonl', root/episode/'steps.jsonl']
    receipt = ROOT/'batches/B037_independent_transfer_20261031/records/receipts/independent_NPC_blind30_v1/raw_manifest.json'
    manifest = {x['path']:x for x in read(receipt)}
    for path in paths:
        ref = manifest[path.relative_to(root).as_posix()]
        require(path.stat().st_size == ref['bytes'] and sha(path) == ref['sha256'], 'archive input mismatch')
    with paths[0].open(encoding='utf-8') as stream:
        plans = [json.loads(line) for line in stream]
    with paths[1].open(encoding='utf-8') as stream:
        rows = [json.loads(line) for line in stream]
    replay, changed = [], []
    for plan in plans:
        frame = plan['step']; row = rows[frame]
        require(plan['frame'] == row['frame'] and plan['model_proposal_speed_mps'] == row['model_proposal_speed_mps'], 'plan/frame alignment')
        scene = Scene(**plan['scene']); proposal = plan['model_proposal_speed_mps']
        outputs = [policy.decide(name, scene, p['planning'], proposal) for name in policy.METHODS]
        def signature(output):
            return [{'candidate':asdict(item['candidate']), 'forecasts':[asdict(f) for f in item['forecasts']],
                     'cost':item['cost']} for item in output['options']]
        require(signature(outputs[0]) == signature(outputs[1]) == signature(outputs[2]), 'shadow inputs or costs differ')
        require(outputs[1]['selected_candidate'] == 'model_proposal'
                and outputs[1]['target_speed_mps'] == max(0., min(6., proposal)), 'neutral proposal bridge')
        require(outputs[2]['selected_candidate'] == outputs[2]['shadow_selected'], 'response ranking')
        delta = outputs[2]['target_speed_mps']-outputs[1]['target_speed_mps']
        item = {'step':frame, 'frame':row['frame'], 'proposal_mps':proposal,
                'neutral_target_mps':outputs[1]['target_speed_mps'],
                'response_selected':outputs[2]['selected_candidate'], 'response_target_mps':outputs[2]['target_speed_mps'],
                'target_difference_mps':delta}
        replay.append(item)
        if abs(delta) > 1e-9:
            changed.append(item)
    require(len(plans) == 49 and len(rows) == 313, 'historical trace length')
    native_checks = 0
    for row in rows[120:]:
        native = row.get('model_control')
        if native is None:
            continue
        values, source, override = policy.control('native_after_prefix', False, native, None, row.get('goal_brake_reason'))
        if row.get('goal_brake_reason'):
            require(source == 'route_boundary_override' and values['brake'] == 1.0, 'boundary override')
        else:
            require(source == 'native_official' and values == native and override is None, 'native passthrough')
        native_checks += 1
    output = {'schema':'n08.simlingo_auxiliary.offline_preflight.v1','status':'passed',
        'scope':'fixed archived states and synthetic control dispatch; no physical or model inference was run',
        'protocol_sha256':sha(RELEASE/'configs/three_arm.json'),
        'source_files':[{'path':x.relative_to(ROOT).as_posix(),'sha256':sha(x)} for x in paths],
        'archived_case':episode,'archived_frames':len(rows),'queries':len(replay),
        'three_way_candidate_and_cost_equality':len(replay),'native_control_routing_checks':native_checks,
        'neutral_vs_response_target_changes':len(changed),'first_target_change':changed[0] if changed else None,
        'queries_detail':replay}
    (BATCH/'results/offline_preflight.json').write_text(json.dumps(output,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({k:output[k] for k in ['status','archived_frames','queries','three_way_candidate_and_cost_equality',
                                           'native_control_routing_checks','neutral_vs_response_target_changes','first_target_change']}))


if __name__ == '__main__':
    main()
