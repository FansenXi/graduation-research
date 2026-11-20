"""Measure peer-mediated responses and replay a same-state merger substitution."""
from pathlib import Path
from dataclasses import asdict,replace
import argparse
import hashlib
import json
import math
import sys

BATCH=Path(__file__).resolve().parents[1]


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]


def changed_fields(a,b,prefix=''):
    if isinstance(a,dict):
        assert set(a)==set(b)
        return [p for k in a for p in changed_fields(a[k],b[k],prefix+'.'+k)]
    return [] if a==b else [prefix]


def action(decision):
    if isinstance(decision,dict):return tuple(decision[k] for k in ['mode','target_speed_mps','committed'])
    return decision.mode,decision.target_speed_mps,decision.committed


def safe_end(rows):
    end=len(rows);origin=rows[0]['frame']
    for i,row in enumerate(rows):
        if row['executed_snapshot'] is None or row.get('terminal_without_actions') or row['footprint_intersection_area_m2']>0:end=min(end,i)
        for events in row['collisions'].values():
            for event in events:end=min(end,event['frame']-origin)
    return end


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--physical-audit',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    run=args.run;cfg=read(run/'config.json');protocol=cfg['baseline_protocol'];audit=read(args.physical_audit)
    assert read(run/'status.json')['stage']=='passed' and audit['checks']['status']=='passed' and audit['run_id']==run.name
    assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    sys.path.insert(0,str(run/'source'));from ledger import snapshot_from_states;from mixed_rules import CrossingController
    design_path=BATCH/'configs/peer_audit.json';design=read(design_path);metrics={e['episode_id']:e for e in audit['episodes']};groups={}
    for e in read(run/'pilot_summary.json')['episodes']:
        folder=run/e['episode_id'];assert sha(folder/'steps.jsonl')==metrics[e['episode_id']]['steps_sha256']
        key=(e['crossing_kind'],e['seed'],e['condition'],e['action']);groups.setdefault(key,{})[e['peer_variant']]={'summary':e,'initial':read(folder/'initial_state.json'),'rows':lines(folder/'steps.jsonl')}
    variants=sorted(protocol['peer_gate_variants'],key=protocol['peer_gate_variants'].get);assert len(variants)==2;results=[]
    for key,entries in sorted(groups.items()):
        assert set(entries)==set(variants);early,late=[entries[v] for v in variants];a,b=early['initial'],late['initial'];ar,br=early['rows'],late['rows']
        assert a['protocol']==b['protocol']==protocol and changed_fields(a['private_NPC_settings'],b['private_NPC_settings'])==['.merge.decision_start_s']
        for role in ['ego','merger','crosser']:
            assert math.dist(a['actors'][role]['position_m'],b['actors'][role]['position_m'])<=design['initial_position_tolerance_m']
            assert math.dist(a['actors'][role]['velocity_mps'],b['actors'][role]['velocity_mps'])<=design['initial_velocity_tolerance_mps']
        end=min(safe_end(ar),safe_end(br));assert end>round(design['minimum_common_prefix_sim_s']/cfg['simulation_dt_s'])
        first_merge=None;first_cross=None;witness=None;ego_errors=[];cross_errors=[]
        for i,(x,y) in enumerate(zip(ar[:end],br[:end])):
            assert x['step']==y['step']==i and x['time_s']==y['time_s'] and x['ego_target_speed_mps']==y['ego_target_speed_mps']
            ego_errors.append({'position_m':math.dist(x['actors']['ego']['position_m'],y['actors']['ego']['position_m']),'velocity_mps':math.dist(x['actors']['ego']['velocity_mps'],y['actors']['ego']['velocity_mps'])})
            cross_errors.append({'position_m':math.dist(x['actors']['crosser']['position_m'],y['actors']['crosser']['position_m']),'velocity_mps':math.dist(x['actors']['crosser']['velocity_mps'],y['actors']['crosser']['velocity_mps'])})
            if first_merge is None and x['NPC_decisions']['merger']['target_speed_mps']!=y['NPC_decisions']['merger']['target_speed_mps']:first_merge=i
            if first_cross is None and action(x['NPC_decisions']['crosser'])!=action(y['NPC_decisions']['crosser']):
                first_cross=i
                sx=snapshot_from_states(x['time_s'],x['actors'],a['route_start'],a['road_yaw_deg'],key[0]);sy=snapshot_from_states(y['time_s'],y['actors'],b['route_start'],b['road_yaw_deg'],key[0])
                hybrid=replace(sx,actors=tuple(sy.actor('merger') if actor.role=='merger' else actor for actor in sx.actors))
                original=CrossingController(key[2],a['private_NPC_settings']);swapped=CrossingController(key[2],a['private_NPC_settings'])
                original.committed=swapped.committed=ar[i-1]['NPC_decisions']['crosser']['committed'] if i else False
                actual=original.decide(sx);alternative=swapped.decide(hybrid);assert action(actual)==action(x['NPC_decisions']['crosser'])
                matched=all(e['position_m']<=design['ego_position_tolerance_m'] and e['velocity_mps']<=design['ego_velocity_tolerance_mps'] for e in ego_errors)
                matched=matched and cross_errors[-1]['position_m']<=design['crosser_position_tolerance_m'] and cross_errors[-1]['velocity_mps']<=design['crosser_velocity_tolerance_mps']
                witness={'time_s':x['time_s'],'step':i,'ego_and_crosser_match':matched,'only_replaced_actor':'merger','original_snapshot':asdict(sx),'hybrid_snapshot':asdict(hybrid),
                    'original_decision':asdict(actual),'swapped_decision':asdict(alternative),'late_actual_decision':y['NPC_decisions']['crosser'],
                    'swap_reproduces_actual_action_difference':action(alternative)==action(y['NPC_decisions']['crosser']) and action(actual)!=action(alternative)}
        start_a=metrics[early['summary']['episode_id']]['NPC_start_times_s'];start_b=metrics[late['summary']['episode_id']]['NPC_start_times_s']
        before=(first_cross+1) if first_cross is not None else end
        results.append({'crossing_kind':key[0],'seed':key[1],'condition':key[2],'action':key[3],'early':early['summary']['episode_id'],'late':late['summary']['episode_id'],'common_pre_risk_frames':end,
            'same_ego_target_schedule':'passed','ego_position_RMSE_before_crosser_difference_m':math.sqrt(sum(e['position_m']**2 for e in ego_errors[:before])/before),
            'maximum_ego_position_difference_before_crosser_difference_m':max(e['position_m'] for e in ego_errors[:before]),
            'first_merger_target_difference_s':None if first_merge is None else ar[first_merge]['time_s'],'first_crosser_action_difference_s':None if first_cross is None else ar[first_cross]['time_s'],
            'NPC_start_times_s':{'early':start_a,'late':start_b},'late_minus_early_NPC_start_s':{r:None if start_a[r] is None or start_b[r] is None else start_b[r]-start_a[r] for r in start_a},
            'causal_witness':witness,'peer_response_witnessed':bool(witness and witness['ego_and_crosser_match'] and witness['swap_reproduces_actual_action_difference'])})
    result={'run_id':run.name,'checks':{'status':'passed','pairs':len(results),'single_field_intervention':'passed','physical_trace_hashes':'passed','same_ego_target_schedule':'passed','peer_response_witness_pairs':sum(x['peer_response_witnessed'] for x in results)},
        'pairs':results,'analysis_script_sha256':sha(Path(__file__)),'design_sha256':sha(design_path),'physical_audit_sha256':sha(args.physical_audit)}
    args.out.mkdir(exist_ok=True,parents=True);(args.out/'peer_response_audit.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
