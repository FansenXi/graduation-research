"""Upload a frozen independent-NPC release and validate it without a world connection."""
import argparse
import hashlib
import json
from pathlib import Path,PurePosixPath
import subprocess
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from collect_run import SSH_OPTIONS
def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--protocol',default='configs/response6.json');args=parser.parse_args()
    protocol_name=PurePosixPath(args.protocol)
    assert not protocol_name.is_absolute() and '..' not in protocol_name.parts and protocol_name.parts[0]=='configs'
    cfg=read(BATCH/'configs/server169.json');protocol=read(BATCH/args.protocol)
    manifest=read(BATCH/'work/source_manifest.json');package=BATCH/'work/source.tar.gz'
    assert cfg['server']=='10.128.131.169' and cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    assert sha(package)==manifest['sha256'] and protocol['status']=='frozen_for_preflight'
    assert sha(BATCH/'controller_selection.json')==protocol['npc_controller_acceptance']
    for item in manifest['files']:
        path=ROOT/'src'/item['path'] if item['path'].startswith('trajectory_game/') else BATCH/item['path']
        assert sha(path)==item['sha256']
    assert cfg['capture_inference_gpu']==protocol['model_inference']
    required={'configs/server169.json',args.protocol,'configs/blind30.draft.json','configs/evaluation_v1.json','configs/response_acceptance_v1.json'}
    assert required<=set(cfg['source_files']), 'Register all downstream frozen inputs in the per-run snapshot'
    names=[item['path'] for item in manifest['files']];assert len(names)==len(set(names))
    remote=cfg['remote_root'];server=cfg['server'];local_receipt=BATCH/'records/import_preflight.json'
    if local_receipt.exists():
        proof=read(local_receipt);assert proof['status']=='passed' and proof['source_package_sha256']==manifest['sha256'] and proof['protocol']==args.protocol
        assert proof['source_files']=={x['path']:x['sha256'] for x in manifest['files']}
        print(json.dumps({'status':'existing_preflight_verified','source_package_sha256':manifest['sha256']}));return
    header='CFG='+repr(cfg)+'\nEXPECTED='+repr(manifest)+'\nPROTOCOL='+repr(args.protocol)+'\nSCRIPT_SHA='+repr(sha(Path(__file__)))+'\n'
    setup=header+'''from pathlib import Path
import json
r=Path(CFG['remote_root']);assert r.parent==Path('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/batches')
r.mkdir(exist_ok=True)
assert not list((r/'runs').glob('*')) and not list((r/'records/jobs').glob('*')), 'Use a separate release root after dispatch'
recovery=(r/'preflight.json').exists()
if recovery:
 proof=json.loads((r/'preflight.json').read_text());assert proof['status']=='passed' and proof['source_package_sha256']==EXPECTED['sha256'] and proof['protocol']==PROTOCOL
else:
 (r/'tools').mkdir(exist_ok=True);(r/'records').mkdir(exist_ok=True)
print(json.dumps({'recover_completed_preflight':recovery}))
'''
    response=subprocess.run(['ssh',*SSH_OPTIONS,server,'python3','-'],input=setup,text=True,capture_output=True,check=True,timeout=30)
    recovery=json.loads(response.stdout)['recover_completed_preflight']
    if not recovery:
        inputs=[(package,'mixed-source.tar.gz'),(BATCH/'tools/audit_independent_game.py','tools/audit_independent_game.py'),
                (ROOT/'tools/verify_numbers.py','tools/verify_numbers.py')]
        inputs += [(BATCH/'records'/name,'records/'+name) for name in ['copied_sources.json','proposal_config.json']]
        for source,name in inputs:subprocess.run(['scp',*SSH_OPTIONS,str(source),server+':'+remote+'/'+name],check=True,timeout=45)
        script=header+'INPUT_SHA='+repr({name:sha(source) for source,name in inputs})+'\n'+'''from pathlib import Path
import datetime,hashlib,json,subprocess,tarfile,time
r=Path(CFG['remote_root']);assert not list((r/'runs').glob('*')) and not list((r/'records/jobs').glob('*'))
for name,digest in INPUT_SHA.items():assert hashlib.sha256((r/name).read_bytes()).hexdigest()==digest
with tarfile.open(r/'mixed-source.tar.gz') as tar:
 for member in tar.getmembers():assert member.isfile() and (r/member.name).resolve().is_relative_to(r) and Path(member.name).suffix in ['.py','.json']
 tar.extractall(r)
for item in EXPECTED['files']:assert hashlib.sha256((r/item['path']).read_bytes()).hexdigest()==item['sha256']
container=json.loads(subprocess.check_output(['docker','inspect',CFG['client_container']],text=True))[0]
assert container['HostConfig']['DeviceRequests'][0]['DeviceIDs']==[CFG['gpu_uuid']]
prefix=['docker','exec','-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1','-e','OMP_NUM_THREADS='+str(CFG['cpu_threads']),CFG['client_container'],str(Path(CFG['resources_root'])/'env/bin/python')]
checks=[]
for name in ['launch.py','method_loop.py','tools/audit_independent_game.py']:
 result=subprocess.run(prefix+[str(r/name),'--help'],capture_output=True,text=True,timeout=45);assert result.returncode==0,result.stderr
 checks.append({'script':name,'returncode':0})
code="import sys,json,os;sys.path[:0]=["+repr(str(r))+","+repr(CFG['carla_python'])+"];import carla,torch;from method_loop import validate;from measurements import control_record,physics_record;from independent_env import IndependentParticipant;from response_learning.model import FrozenModels;p=json.load(open("+repr(str(r/PROTOCOL))+"));cfg=json.load(open("+repr(str(r/'configs/server169.json'))+"));validate(p,.05);assert os.environ['CUDA_VISIBLE_DEVICES']=='' and torch.cuda.device_count()==0;assert hasattr(carla.command,'ApplyVehicleControl');assert hasattr(carla.Actor,'get_acceleration');json.dumps(physics_record(carla.VehiclePhysicsControl()),allow_nan=False);assert set(control_record(carla.VehicleControl()))=={'throttle','brake','steer','gear','reverse','hand_brake','manual_gear_shift'};participants=[IndependentParticipant(p,p['seeds'][0],style) for style in p['npc_styles']];state=torch.random.get_rng_state().clone();models=FrozenModels(cfg['learned_models'],cfg['response_projection']);assert torch.equal(state,torch.random.get_rng_state());print(json.dumps({'status':'passed','NPC_styles':len(participants),'NPC_controller':p['npc_controller'],'frozen_models':models.verify(),'calibration_selection_sha256':p['npc_controller_acceptance']}))"
start=time.time();result=subprocess.run(prefix+['-c',code],capture_output=True,text=True,timeout=60);assert result.returncode==0,result.stderr
runtime=json.loads(result.stdout)
receipt={'status':'passed','checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'execution':'CPU release imports, controller acceptance, CARLA API and frozen models; no world connection; CUDA_VISIBLE_DEVICES empty',
 'source_package_sha256':EXPECTED['sha256'],'source_files':{x['path']:x['sha256'] for x in EXPECTED['files']},'protocol':PROTOCOL,'checks':checks,'runtime_checks':runtime,
 'preflight_script_sha256':SCRIPT_SHA,'analysis_input_sha256':INPUT_SHA,'runtime_check_duration_s':time.time()-start}
(r/'preflight.json').write_text(json.dumps(receipt,indent=2));(r/'records/import_preflight.json').write_text(json.dumps(receipt,indent=2));print(json.dumps({'status':'passed','files':len(EXPECTED['files']),'runtime_checks':runtime}))
'''
        subprocess.run(['ssh',*SSH_OPTIONS,server,'python3','-'],input=script,text=True,check=True,timeout=240)
    subprocess.run(['scp',*SSH_OPTIONS,server+':'+remote+'/preflight.json',str(local_receipt)],check=True,timeout=45)
    proof=read(local_receipt);assert proof['status']=='passed' and proof['source_package_sha256']==manifest['sha256']
    assert proof['source_files']=={x['path']:x['sha256'] for x in manifest['files']}
    print(json.dumps({'status':'release_preflight_verified','protocol':args.protocol,'files':len(manifest['files']),'recovered_existing_receipt':recovery}))


if __name__=='__main__':main()
