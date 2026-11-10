"""Verify six B002/C repetitions across the shared-loop extraction."""
from pathlib import Path
import ast
import hashlib
import json
import math
import statistics

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def function_ast(path,name):
    return next(ast.dump(n,include_attributes=False) for n in ast.walk(ast.parse(path.read_text('utf-8')))
        if isinstance(n,ast.FunctionDef) and n.name==name)


def main():
    a=root/'batches/B002_methods_20261030/records/raw/method_comparison27_v1'
    b=batch/'records/raw/terminal_candidates12_v1'
    for run in [a,b]:assert read(run/'status.json')['stage']=='passed'
    mappings={'planning.py':'base_planning.py','model_adapter.py':'trajectory_game/model_adapter.py',
        'trajectory_game/response_rules.py':'trajectory_game/response_rules.py','trajectory_game/carla_support.py':'trajectory_game/carla_support.py'}
    for old,new in mappings.items():assert sha(a/'source'/old)==sha(b/'source'/new)
    assert function_ast(a/'source/method_loop.py','episode')==function_ast(b/'source/trajectory_game/method_loop.py','episode')
    cfg_a=read(a/'config.json');cfg_b=read(b/'config.json')
    for key in ['simulation_dt_s','upstream_source_commit','weights_revision','weights_sha256','backbone_revision','gpu_uuid','rpc_port']:
        assert cfg_a[key]==cfg_b[key]
    old={e['episode_id']:e for e in read(a/'pilot_summary.json')['episodes'] if e['family']=='vehicle_merge' and e['method'] in ['cv','response']}
    new={e['episode_id']:e for e in read(b/'pilot_summary.json')['episodes'] if e['method'] in ['cv','response']}
    assert set(old)==set(new) and len(new)==6;pairs=[]
    for name in sorted(new):
        ia=read(a/name/'initial_state.json');ib=read(b/name/'initial_state.json')
        assert ia['npc_parameters']==ib['npc_parameters'] and ia['route_start']==ib['route_start']
        for key in ['conflict_s_m','merge_conflict_s_m','other_goal_s_m','ego_goal_s_m','planning_interval_frames','npc_exit_s_m']:
            assert ia['protocol'][key]==ib['protocol'][key]
        assert all(ib['protocol']['planning'][k]==v for k,v in ia['protocol']['planning'].items())
        initial={}
        for role in ['ego','other']:
            errors={'position_m':math.dist(ia[role]['position_m'],ib[role]['position_m']),
                'velocity_mps':math.dist(ia[role]['velocity_mps'],ib[role]['velocity_mps']),
                'yaw_pitch_roll_deg':max(abs((x-y+180)%360-180) for x,y in zip(ia[role]['rotation_deg'],ib[role]['rotation_deg']))}
            assert errors['position_m']<.01 and errors['velocity_mps']<.01 and errors['yaw_pitch_roll_deg']<.1
            initial[role]=errors
        ra=[json.loads(x) for x in (a/name/'steps.jsonl').read_text('utf-8').splitlines()]
        rb=[json.loads(x) for x in (b/name/'steps.jsonl').read_text('utf-8').splitlines()]
        assert all(x['time_s']==y['time_s'] for x,y in zip(ra,rb));errors={}
        for role in ['ego','other']:
            values=[math.dist(x[role]['position_m'][:2],y[role]['position_m'][:2]) for x,y in zip(ra,rb)]
            errors[role]={'common_frames':len(values),'rmse_m':math.sqrt(statistics.mean(e*e for e in values)),'maximum_m':max(values)}
        pairs.append({'episode_id':name,'initial_errors':initial,'trajectory_errors':errors,
            'same_status':old[name]['status']==new[name]['status'],
            'outcomes':[{k:e[k] for k in ['status','ego_goal_time_s','other_start_time_s','other_goal_time_s','ego_progress_m']} for e in [old[name],new[name]]],
            'inputs':[{ 'run_id':r.name,'summary_sha256':sha(r/name/'summary.json'),'steps_sha256':sha(r/name/'steps.jsonl'),
                'initial_sha256':sha(r/name/'initial_state.json')} for r in [a,b]]})
    result={'run_a':a.name,'run_b':b.name,'checks':{'status':'passed','paired_episodes':len(pairs),'episode_function_AST_equal':True,
        'algorithm_adapter_NPC_and_geometry_hashes_equal':True,'initial_states_matched':True},
        'same_outcome_pairs':sum(p['same_status'] for p in pairs),'source_mappings':mappings,'pairs':pairs,
        'analysis_script_sha256':sha(Path(__file__))}
    output=batch/'results/repeats';output.mkdir(parents=True,exist_ok=True)
    (output/'B002_terminal_core_repeats.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({'checks':result['checks'],'same_outcome_pairs':result['same_outcome_pairs'],
        'ego_RMSE_m':{p['episode_id']:p['trajectory_errors']['ego']['rmse_m'] for p in pairs}}))


if __name__=='__main__':main()
