"""Run the frozen CPU comparison, repeats, and a retreat/resume episode."""
from pathlib import Path
import argparse,collections,hashlib,json,sys
ROOT=Path(__file__).resolve().parents[3];sys.path.insert(0,str(ROOT/'src'))
from trajectory_game.cli import main as run_episode
from audit_cpu_runs import audit_run

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--label',default='cpu_matrix_v1');args=parser.parse_args()
    batch=ROOT/'batches/B045_modular_mvp_20261102';run_root=batch/'runs'/args.label;run_root.mkdir(parents=True,exist_ok=False)
    configs=batch/'configs'/args.label;configs.mkdir(parents=True,exist_ok=False);result_dir=batch/'results'/args.label;result_dir.mkdir(parents=True,exist_ok=False)
    source=json.loads((ROOT/'plans/architecture/run_spec.example.json').read_text('utf-8'))
    source_hashes={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in (ROOT/'src/trajectory_game').glob('*.py')}
    records=[];by_case={};paths={}
    def execute(config,path,kind):
        out=run_root/kind/path.stem
        code=run_episode(['--config',str(path),'--out',str(out)])
        audit=audit_run(out)
        if code or audit['status']!='passed':raise RuntimeError('CPU run failed: '+str(out)+' '+str(audit['issues']))
        if {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in (ROOT/'src/trajectory_game').glob('*.py')}!=source_hashes:raise RuntimeError('Source changed during comparison')
        record=audit['episodes'][0];record.update(kind=kind,run=str(out.relative_to(ROOT)).replace('\\','/'))
        records.append(record);return record
    for policy in ['rule','belief']:
        for method in ['hold','yield']:
            for seed in [1841,2963]:
                d=json.loads(json.dumps(source));d['episodes']=[{'episode_id':f'{policy}_{method}_s{seed}','seed':seed}]
                d['scene']['actors'][1]['behavior']['kind']=policy
                if method=='hold':d['scene']['actors'][0]['ego_segments']=[{'from_frame':0,'until_frame':40,'target_speed_mps':3.},{'from_frame':40,'until_frame':680,'target_speed_mps':4.5}]
                name=d['episodes'][0]['episode_id'];path=configs/(name+'.json');path.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n','utf-8')
                record=execute(d,path,'main');record.update(policy=policy,method=method,seed=seed);by_case[name]=record;paths[name]=path
                print(json.dumps({'case':name,'outcome':record['task_outcome'],'frames':record['frames']},ensure_ascii=False),flush=True)
    repeats=[]
    for name,path in paths.items():
        if not name.endswith('s1841'):continue
        record=execute(None,path,'repeat');same=record['steps_sha256']==by_case[name]['steps_sha256'];repeats.append({'case':name,'identical_trace':same})
        if not same:raise RuntimeError('Repeat trace differs: '+name)
    retreat_config=batch/'configs/point_retreat_case.json';retreat=execute(None,retreat_config,'mechanism')
    events=retreat['goal_events']['ped_01'];temporary=next((e for e in events if e['kind']=='temporary'),None);final=next((e for e in events if e['kind']=='final'),None)
    resume=next((i for i in retreat['intent_changes'] if i['action']=='PROCEED'),None)
    mechanism=bool(temporary and final and resume and temporary['frame']<resume['frame']<final['frame'])
    if not mechanism:raise RuntimeError('Retreat/resume event ordering did not pass')
    pairs=[]
    for policy in ['rule','belief']:
        for seed in [1841,2963]:
            a=by_case[f'{policy}_hold_s{seed}'];b=by_case[f'{policy}_yield_s{seed}'];prefix=all(x==y for x,y in zip(a['positions'][:40],b['positions'][:40]))
            first=next((x['frame'] for x,y in zip(a['positions'],b['positions']) if sum((v-w)**2 for v,w in zip(x['ped_sl_m'],y['ped_sl_m']))>.02**2),None)
            pairs.append({'policy':policy,'seed':seed,'common_prefix_identical':prefix,'first_ped_difference_over_2cm_frame':first})
            if not prefix:raise RuntimeError('Paired common prefix differs')
    for record in records:record.pop('positions',None)
    summary={'status':'passed','scope':'CPU_point_closed_loop_not_CARLA','architecture_id':source['architecture_id'],'source_sha256':source_hashes,'main_episodes':8,'repeats':repeats,'mechanism_case':{'passed':mechanism,'temporary_frame':temporary['frame'],'resume_frame':resume['frame'],'final_frame':final['frame']},'paired_response':pairs,'outcomes':dict(collections.Counter(r['task_outcome'] for r in records if r['kind']=='main')),'records':records,'GPU_experiments':0}
    (result_dir/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({'status':'passed','main_outcomes':summary['outcomes'],'repeats':len(repeats),'mechanism':summary['mechanism_case']},ensure_ascii=False),flush=True)

if __name__=='__main__':main()
