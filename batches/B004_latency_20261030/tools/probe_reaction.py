"""Recompute first NPC commitment using delayed ego observations on saved paths."""
from pathlib import Path
import hashlib
import json
import math
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]
sys.path[:0]=[str(batch),str(root/'src')]
from history import History,Snapshot
from trajectory_game.response_rules import Participant,Observation


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    run=root/'batches/B002_methods_20261030/records/raw/method_comparison27_v1'
    assert read(run/'status.json')['stage']=='passed'
    policy=root/'src/trajectory_game/response_rules.py'
    assert sha(policy)==sha(run/'source/trajectory_game/response_rules.py')
    results=[];inputs=[]
    for summary in read(run/'pilot_summary.json')['episodes']:
        if summary['family']!='vehicle_merge' or summary['method']!='cv':continue
        folder=run/summary['episode_id'];initial=read(folder/'initial_state.json')
        rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
        yaw=math.radians(initial['ego']['rotation_deg'][2]);c=math.cos(yaw);s=math.sin(yaw)
        for delay in [0.,.5,1.]:
            history=History();npc=Participant(summary['family'],summary['condition'],summary['conflict_s_m'],initial['npc_parameters']);first=None
            for row in rows:
                vx,vy,_=row['other']['velocity_mps']
                current=Snapshot(row['frame'],row['time_s'],row['ego_progress_m'],0.,row['ego_speed_mps'],
                    row['other_progress_m'],row['other_lateral_m'],vx*c+vy*s,-vx*s+vy*c,row['other_speed_mps'])
                history.push(current);sample=history.observe(current.time_s,delay)
                if sample is None:continue
                decision=npc.decide(Observation(current.time_s,sample.sample.ego_s_m,sample.sample.ego_speed_mps,
                    current.other_s_m,current.other_lateral_m,current.other_speed_mps))
                if npc.committed:
                    first={'time_s':current.time_s,'sample_time_s':sample.sample.time_s,'age_s':sample.age_s,
                        'observed_ego_s_m':sample.sample.ego_s_m,'observed_ego_speed_mps':sample.sample.ego_speed_mps,
                        'actual_ego_s_m':current.ego_s_m,'actual_ego_speed_mps':current.ego_speed_mps,
                        'estimated_ego_arrival_s':decision.ego_eta_s,'required_gap_s':decision.required_gap_s};break
            if delay==0.:assert abs(first['time_s']-summary['other_start_time_s'])<1e-9
            results.append({'episode_id':summary['episode_id'],'initial_variant':summary['initial_variant'],
                'reaction_observation_delay_s':delay,'first_commit_on_recorded_states':first})
        inputs.append({'episode_id':summary['episode_id'],'steps_sha256':sha(folder/'steps.jsonl'),'initial_sha256':sha(folder/'initial_state.json')})
    output={'status':'passed','source_run':run.name,'measurement':'first commitment on the recorded ego and other states',
        'source_sha256':{p.relative_to(root).as_posix():sha(p) for p in [Path(__file__),policy,batch/'history.py']},
        'cases':results,'inputs':inputs}
    out=batch/'results/reaction_probe';out.mkdir(parents=True,exist_ok=True)
    (out/'first_commit.json').write_text(json.dumps(output,indent=2)+'\n','utf-8')
    print(json.dumps([{'variant':x['initial_variant'],'delay_s':x['reaction_observation_delay_s'],
        'first_commit_s':(x['first_commit_on_recorded_states'] or {}).get('time_s')} for x in results]))


if __name__=='__main__':main()
