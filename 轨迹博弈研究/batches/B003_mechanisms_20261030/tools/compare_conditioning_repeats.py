"""Compare the four original nominal crossing pairs with their independent repeat."""
from pathlib import Path
import hashlib
import json
import math
import statistics

batch=Path(__file__).resolve().parents[1]


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def sign(v):return 'tie' if abs(v)<1e-6 else ('conditioned_faster' if v<0 else 'unconditioned_faster')


def main():
    a=batch/'records/raw/action_condition24_v1';b=batch/'records/raw/action_repeat8_v1'
    for run in [a,b]:assert read(run/'status.json')['stage']=='passed'
    assert read(a/'source_sha256.json')==read(b/'source_sha256.json')
    sa={e['episode_id']:e for e in read(a/'pilot_summary.json')['episodes']}
    sb={e['episode_id']:e for e in read(b/'pilot_summary.json')['episodes']};assert len(sb)==8 and set(sb)<=set(sa)
    episodes=[];groups={}
    for name in sorted(sb):
        old=sa[name];new=sb[name];assert old['status']==new['status']=='completed'
        ia=read(a/name/'initial_state.json');ib=read(b/name/'initial_state.json')
        assert ia['npc_parameters']==ib['npc_parameters'] and old['sensor_specifications']==new['sensor_specifications']
        for key in ['planning','planning_interval_frames','conflict_s_m','merge_conflict_s_m','ego_goal_s_m','other_goal_s_m','npc_exit_s_m']:
            assert ia['protocol'][key]==ib['protocol'][key]
        for role in ['ego','other']:
            assert math.dist(ia[role]['position_m'],ib[role]['position_m'])<.01
            assert math.dist(ia[role]['velocity_mps'],ib[role]['velocity_mps'])<.01
            assert max(abs((x-y+180)%360-180) for x,y in zip(ia[role]['rotation_deg'],ib[role]['rotation_deg']))<.1
        ra=[json.loads(x) for x in (a/name/'steps.jsonl').read_text('utf-8').splitlines()]
        rb=[json.loads(x) for x in (b/name/'steps.jsonl').read_text('utf-8').splitlines()]
        assert all(x['time_s']==y['time_s'] for x,y in zip(ra,rb))
        errors=[math.dist(x['ego']['position_m'][:2],y['ego']['position_m'][:2]) for x,y in zip(ra,rb)]
        episodes.append({'episode_id':name,'ego_trajectory_rmse_m':math.sqrt(statistics.mean(e*e for e in errors)),
            'ego_goal_time_repeat_minus_original_s':new['ego_goal_time_s']-old['ego_goal_time_s'],
            'inputs':[{ 'run_id':r.name,'steps_sha256':sha(r/name/'steps.jsonl'),'initial_sha256':sha(r/name/'initial_state.json'),
                'summary_sha256':sha(r/name/'summary.json')} for r in [a,b]]})
        groups.setdefault((old['family'],old['seed']),{})[old['method']]=(old,new)
    pairs=[]
    for key,methods in sorted(groups.items()):
        assert set(methods)=={'response','response_unconditioned'};differences=[]
        for index,run in enumerate([a,b]):
            c=methods['response'][index];u=methods['response_unconditioned'][index]
            delta={'ego_goal_time_s':c['ego_goal_time_s']-u['ego_goal_time_s'],
                'both_goal_time_s':max(c['ego_goal_time_s'],c['other_goal_time_s'])-max(u['ego_goal_time_s'],u['other_goal_time_s']),
                'sum_goal_times_s':c['ego_goal_time_s']+c['other_goal_time_s']-u['ego_goal_time_s']-u['other_goal_time_s']}
            differences.append({'run_id':run.name,'conditioned_minus_unconditioned':delta,
                'joint_completion_direction':sign(delta['both_goal_time_s']),'sum_goal_times_direction':sign(delta['sum_goal_times_s'])})
        pairs.append({'family':key[0],'seed':key[1],'replicates':differences,
            'joint_completion_direction_repeated':differences[0]['joint_completion_direction']==differences[1]['joint_completion_direction'],
            'sum_goal_times_direction_repeated':differences[0]['sum_goal_times_direction']==differences[1]['sum_goal_times_direction']})
    result={'run_a':a.name,'run_b':b.name,'checks':{'status':'passed','base_groups':len(pairs),'replicates_per_group':2,
        'matched_episode_repetitions':len(episodes),'runtime_sources_byte_identical':True,'initial_states_and_parameters_matched':True},
        'same_joint_completion_direction_groups':sum(p['joint_completion_direction_repeated'] for p in pairs),
        'same_sum_goal_times_direction_groups':sum(p['sum_goal_times_direction_repeated'] for p in pairs),
        'pairs':pairs,'episodes':episodes,'analysis_script_sha256':sha(Path(__file__))}
    output=batch/'results/repeats';output.mkdir(parents=True,exist_ok=True)
    (output/'conditioning_repeat_pairs.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ['pairs','episodes','analysis_script_sha256']}))


if __name__=='__main__':main()
