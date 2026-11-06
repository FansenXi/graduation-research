"""Recompute saved decisions using bounded goal-braking candidates."""
from pathlib import Path
import argparse
import hashlib
import json
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]
sys.path[:0]=[str(batch),str(batch/'prototypes')]
import base_planning as base
import terminal_candidates as terminal


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,default=batch/'configs/terminal_probe.json')
    parser.add_argument('--out',type=Path,default=batch/'results/terminal_probe');args=parser.parse_args();spec=read(args.config)
    run=root/spec['source_run'];assert read(run/'status.json')['stage']=='passed';protocol=read(run/'config.json')['baseline_protocol']
    config={**base.DEFAULTS,**protocol['planning'],'ego_goal_s_m':protocol['ego_goal_s_m'],
        'terminal_stop_offset_m':spec['terminal_stop_offset_m'],'terminal_lookahead_s':spec['terminal_lookahead_s']}
    results=[];inputs=[]
    for summary in read(run/'pilot_summary.json')['episodes']:
        if summary['method']=='simlingo':continue
        path=run/summary['episode_id']/'plans.jsonl';plans=[json.loads(x) for x in path.read_text('utf-8').splitlines()]
        active=0;changes=0;removed_risk=0;witnesses=[]
        for plan in plans:
            if plan['scene']['ego_s_m']>=config['ego_goal_s_m']:continue
            scene=base.Scene(**plan['scene']);proposal=plan['model_proposal_speed_mps']
            old,old_options=base.choose(scene,summary['method'],config,proposal)
            assert old['candidate'].name==plan['selected']
            saved=next(o for o in plan['options'] if o['candidate']['name']==plan['selected'])
            assert abs(old['cost']['total']-saved['cost']['total'])<1e-8
            new,new_options=terminal.choose(scene,summary['method'],config,proposal)
            active+=1;changed=new['candidate'].name!=old['candidate'].name or abs(new['candidate'].target_speed_mps-old['candidate'].target_speed_mps)>1e-6
            changes+=changed
            def risk(options):
                option=next(o for o in options if o['candidate'].name=='cruise')
                return sum(h['weight']*h['collision_exposure_s'] for h in option['cost']['hypotheses'])
            old_risk=risk(old_options);new_risk=risk(new_options);removed_risk+=old_risk>0 and new_risk==0
            if changed and len(witnesses)<8:
                witnesses.append({'step':plan['step'],'scene':plan['scene'],'old':{'name':old['candidate'].name,'target_mps':old['candidate'].target_speed_mps},
                    'terminal':{'name':new['candidate'].name,'first_target_mps':new['candidate'].target_speed_mps,
                        'predicted_end_s_m':new['candidate'].states[-1][0]},
                    'cruise_collision_exposure_s':{'original':old_risk,'terminal':new_risk}})
        results.append({'episode_id':summary['episode_id'],'method':summary['method'],'active_plans':active,
            'changed_name_or_first_target':changes,'cruise_forecast_risk_removed':removed_risk,'witnesses':witnesses})
        inputs.append({'path':path.relative_to(run).as_posix(),'sha256':sha(path)})
    output={'probe_id':spec['probe_id'],'source_run':run.name,'config':config,
        'measurement':'offline candidate and decision recomputation at identical saved states',
        'analysis_script_sha256':sha(Path(__file__)),'prototype_sha256':sha(batch/'prototypes/terminal_candidates.py'),
        'configuration_sha256':sha(args.config),'base_planner_sha256':sha(batch/'base_planning.py'),
        'episodes':results,'inputs':inputs}
    args.out.mkdir(parents=True,exist_ok=True);(args.out/'terminal_probe.json').write_text(json.dumps(output,indent=2)+'\n','utf-8')
    print(json.dumps([{k:v for k,v in r.items() if k!='witnesses'} for r in results],indent=2))


if __name__=='__main__':main()
