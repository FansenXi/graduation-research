"""Generate reviewable, non-dispatchable M05 episode configuration drafts."""
import argparse
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

BATCH=Path(__file__).absolute().parent
ROOT=BATCH.parents[1]
SCHEDULE_SHA256='d8c936a2ad8e66976037ac31c9c36ef9435b119f2edcfe8bcc73d00b25525b6e'
GPU_UUID='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
GROUPS=('A','B','C','D','E','F','historical_none','historical_recent')
ACTIONS=('PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
TEMPLATES={'protocol':'batches/B096_pure_visual_carla_20261110/configs/protocol.json',
           'baseline_none':'batches/B096_pure_visual_carla_20261110/configs/scenes/memory_none.json',
           'baseline_recent':'batches/B096_pure_visual_carla_20261110/configs/scenes/memory_recent.json',
           'server_configuration':'batches/B096_pure_visual_carla_20261110/configs/server169.json'}
RESOURCE_KEYS=('server','gpu_index','gpu_uuid','rpc_port','sensor_timeout_s','carla_root','carla_python',
               'carla_version','resources_root','export_model_rgb','model_input_audit','model_sensor_profile',
               'calibrate_gps_frame','sync_filter_control')


def _hash(data):return sha256(data).hexdigest()


def _json_bytes(value):
    return (json.dumps(value,ensure_ascii=False,sort_keys=True,indent=2,allow_nan=False)+'\n').encode('utf-8')


def _role(config):
    actors=[actor for actor in config['scene']['actors'] if actor.get('kind')=='pedestrian'
            and actor.get('behavior',{}).get('kind')=='pure_visual_role']
    if len(actors)!=1:raise ValueError('expected exactly one pure-visual pedestrian')
    return actors[0]


def validate_schedule(schedule):
    if (schedule.get('schema_version')!='b098.m05_execution_schedule.v1'
            or schedule.get('status')!='planned_no_runs' or schedule.get('seed_order')!=[90501,90502,90503]
            or schedule.get('first_stage_seed')!=90501 or schedule.get('repeats_per_seed')!=2
            or tuple(schedule.get('ordered_groups',()))!=GROUPS
            or tuple(schedule.get('enabled_action_order',()))!=ACTIONS
            or schedule.get('first_stage_episodes')!=16 or schedule.get('total_three_seed_episodes')!=48
            or schedule.get('first_stage_acceptance_required_before_stage_2') is not True
            or schedule.get('training_allowed') is not False):
        raise ValueError('unexpected M05 schedule header')
    gpu=schedule.get('gpu',{})
    if (gpu.get('server')!='10.128.131.169' or gpu.get('physical_index')!=4 or gpu.get('uuid')!=GPU_UUID
            or gpu.get('lock')!='/desay200T/ct/dev/uid06604/dev/gpu169_4_operator.lock'):
        raise ValueError('M05 schedule has wrong GPU or lock')
    quality=schedule.get('visual_quality',{})
    if quality.get('template_carla_quality')!='Low' or quality.get('required_carla_quality')!='Epic':
        raise ValueError('M05 visual quality contract missing')
    templates=schedule.get('source_templates',{})
    if set(templates)!=set(TEMPLATES) or any(templates[name].get('path')!=path for name,path in TEMPLATES.items()):
        raise ValueError('unexpected M05 template paths')
    expected=[]
    for seed_index,seed in enumerate((90501,90502,90503)):
        rotation=GROUPS[2*seed_index:]+GROUPS[:2*seed_index]
        for repeat in (1,2):
            order=rotation if repeat==1 else tuple(reversed(rotation))
            for position,group in enumerate(order,1):
                expected.append({'stage':1 if seed==90501 else 2,'seed':seed,'repeat':repeat,
                    'pair_id':f's{seed}_r{repeat}','group':group,'order_in_repeat':position,
                    'episode_id':f'm05_s{seed}_r{repeat}_{group.lower()}','status':'planned'})
    if schedule.get('trials')!=expected:raise ValueError('M05 trial ordering or pair identity differs')
    return expected


def verified_templates(schedule,root=ROOT):
    result={}
    for name,path in TEMPLATES.items():
        raw=(root/path).read_bytes();expected=schedule['source_templates'][name].get('sha256')
        if not isinstance(expected,str) or _hash(raw)!=expected:raise ValueError('M05 source template hash mismatch: '+name)
        result[name]=json.loads(raw)
    return result


def _template_common(config):
    value=deepcopy(config)
    if (not isinstance(value.get('episodes'),list) or len(value['episodes'])!=1
            or set(value['episodes'][0])!={'episode_id','seed'}):
        raise ValueError('B096 template must have one standard episode')
    value['episodes'][0]['episode_id']='<episode>'
    _role(value)['behavior']['pure_visual_model']['memory_mode']='<mode>'
    return value


def derive_configs(schedule,templates,stage):
    trials=validate_schedule(schedule)
    if stage not in (1,2):raise ValueError('M05 stage must be 1 or 2')
    none=templates['baseline_none'];recent=templates['baseline_recent'];protocol=templates['protocol']
    server=templates['server_configuration']
    if _template_common(none)!=_template_common(recent):raise ValueError('B096 source templates differ outside mode and episode')
    if (_role(none)['behavior']['pure_visual_model']['memory_mode']!='none'
            or _role(recent)['behavior']['pure_visual_model']['memory_mode']!='recent'
            or none['carla_quality']!='Low' or recent['carla_quality']!='Low'
            or protocol['carla_quality']!='Epic' or server['quality']!='Epic'
            or server['server']!='10.128.131.169' or server['gpu_index']!=4 or server['gpu_uuid']!=GPU_UUID
            or server['gpu_lock']!=schedule['gpu']['lock'] or server['client_container']!='xfs-grad-trajectory169-gpu4-v2'
            or server['rpc_port']!=22600 or server['streaming_port']!=22601 or server['carla_version']!='0.9.15'
            or server['model_sensor_profile']!='bench2drive'
            or protocol['clock']!=none['clock'] or server['simulation_dt_s']!=none['clock']['physics_step_ns']/1e9
            or any(server[key]!=protocol['model'][key] for key in
                   ('upstream_source_commit','weights_revision','weights_sha256','backbone_revision'))
            or tuple(_role(none)['behavior']['pure_visual_model']['enabled_actions'])!=ACTIONS):
        raise ValueError('B096 source configuration or GPU quality differs from the schedule')
    resources={key:deepcopy(server[key]) for key in RESOURCE_KEYS if key in server}
    resources.update(backend='carla',degraded_visual_audit=False)
    result=[];common=None
    for trial in trials:
        if trial['stage']!=stage:continue
        group=trial['group'];base=recent if group=='historical_recent' else none
        config=deepcopy(base);config['episodes']=[{'episode_id':trial['episode_id'],'seed':trial['seed']}]
        config['carla_quality']='Epic';config['resources']=deepcopy(resources)
        model=_role(config)['behavior']['pure_visual_model']
        if group in GROUPS[:6]:model.update(memory_mode='m05',m05_arm=group)
        else:model['memory_mode']='recent' if group=='historical_recent' else 'none'
        normalized=deepcopy(config);normalized['episodes']=[{'episode_id':'<episode>','seed':'<seed>'}]
        normalized_model=_role(normalized)['behavior']['pure_visual_model']
        normalized_model['memory_mode']='<mode>';normalized_model.pop('m05_arm',None)
        signature=_hash(_json_bytes(normalized))
        if common is None:common=signature
        elif signature!=common:raise ValueError('derived M05 configurations differ outside registered factors')
        result.append((trial,config))
    if len(result)!=(16 if stage==1 else 32):raise ValueError('M05 stage episode count mismatch')
    return result,common


def _commit(ref):
    if not re.fullmatch('[0-9a-f]{7,40}',ref):raise ValueError('source ref must be a Git commit ID')
    value=subprocess.check_output(['git','rev-parse','--verify',ref+'^{commit}'],cwd=ROOT,text=True).strip()
    if not re.fullmatch('[0-9a-f]{40}',value):raise ValueError('source commit identity invalid')
    return value


def write_draft(out,rows,*,source_commit,schedule_hash,stage,common_hash):
    batch=BATCH.absolute()
    if batch.resolve()!=batch:raise ValueError('M05 batch directory must not be redirected')
    expected_work=batch/'work';work=expected_work.resolve()
    if work!=expected_work:raise ValueError('M05 work directory must not be redirected')
    target=out.resolve()
    if target.parent!=work:raise ValueError('M05 draft must be a direct child of the batch work directory')
    target.mkdir(parents=True,exist_ok=False);(target/'configs').mkdir()
    episodes=[]
    for trial,config in rows:
        data=_json_bytes(config);relative='configs/'+trial['episode_id']+'.json'
        with (target/relative).open('xb') as stream:stream.write(data)
        episodes.append({'stage':trial['stage'],'seed':trial['seed'],'repeat':trial['repeat'],
            'pair_id':trial['pair_id'],'group':trial['group'],'order_in_repeat':trial['order_in_repeat'],
            'episode_id':trial['episode_id'],'config_path':relative,'config_sha256':_hash(data)})
    manifest={'schema_version':'b098.m05_config_draft.v1','status':'draft_not_dispatchable',
        'dispatch_ready':False,'reason':'source package, resources and external run anchors not frozen',
        'stage':stage,'schedule_sha256':schedule_hash,'source_commit':source_commit,
        'common_config_sha256':common_hash,'carla_quality':'Epic','degraded_visual_audit':False,
        'allowed_changes':['episodes[0].episode_id','episodes[0].seed',
                           'pedestrian.pure_visual_model.memory_mode','pedestrian.pure_visual_model.m05_arm'],
        'episodes':episodes,'training_performed':False}
    with (target/'draft_manifest.json').open('xb') as stream:stream.write(_json_bytes(manifest))
    return manifest


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--schedule',required=True,type=Path)
    parser.add_argument('--source-ref',required=True)
    parser.add_argument('--stage',required=True,type=int,choices=(1,2))
    parser.add_argument('--out',required=True,type=Path)
    args=parser.parse_args();raw=args.schedule.read_bytes();schedule_hash=_hash(raw)
    if schedule_hash!=SCHEDULE_SHA256:raise ValueError('M05 schedule differs from the registered SHA-256')
    schedule=json.loads(raw);validate_schedule(schedule)
    rows,common=derive_configs(schedule,verified_templates(schedule),args.stage)
    manifest=write_draft(args.out,rows,source_commit=_commit(args.source_ref),schedule_hash=schedule_hash,
                         stage=args.stage,common_hash=common)
    print(json.dumps({'status':manifest['status'],'stage':args.stage,'episodes':len(rows),
                      'dispatch_ready':False,'out':str(args.out)},ensure_ascii=False))


if __name__=='__main__':main()
