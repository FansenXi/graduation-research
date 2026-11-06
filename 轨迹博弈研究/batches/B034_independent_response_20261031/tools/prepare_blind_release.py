"""Create a separate 30-case release from qualified six-case frozen runtime sources."""
import argparse
import hashlib
import json
from pathlib import Path,PurePosixPath
import shutil

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def write(path,value):path.write_text(json.dumps(value,indent=2,allow_nan=False)+'\n','utf-8')


def main():
    parser=argparse.ArgumentParser()
    for name in ['response-run','audit','comparison','qualification','destination']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();run=args.response_run.resolve();destination=args.destination.resolve()
    assert run.is_relative_to(ROOT/'batches') and destination.parent==ROOT/'batches' and not destination.exists()
    assert read(run/'status.json')['stage']=='passed'
    audit=read(args.audit);comparison=read(args.comparison);qualification=read(args.qualification)
    assert audit['status']=='passed' and len(audit['episodes'])==6 and audit['run_id']==comparison['run_id']==qualification['run_id']==run.name
    assert comparison['status']==qualification['status']=='passed' and qualification['gate_status']=='response_scene_verified'
    assert comparison['audit_sha256']==qualification['audit_sha256']==sha(args.audit) and qualification['comparison_sha256']==sha(args.comparison)
    frozen=read(run/'source_sha256.json')
    for name,digest in frozen.items():assert sha(run/'source'/name)==digest
    assert qualification['gate_sha256']==frozen['configs/response_acceptance_v1.json']
    shared={name:digest for name,digest in frozen.items() if name.startswith('trajectory_game/')}
    assert set(shared)=={'trajectory_game/'+f.relative_to(ROOT/'src/trajectory_game').as_posix() for f in (ROOT/'src/trajectory_game').rglob('*.py')}
    for name,digest in shared.items():assert sha(ROOT/'src'/name)==digest
    source_cfg=read(run/'source/configs/server169.json');original=read(run/'source/configs/blind30.draft.json')
    physical=read(run/'config.json')['baseline_protocol']
    assert physical['experiment_kind']=='action_response' and physical['expected_episodes']==6
    assert original['expected_episodes']==30 and original['experiment_kind']=='frozen_method_transfer' and original['model_inference']
    assert original['methods']==['cv','mlp_conditional','mlp_unconditioned','segmented_response','observed_tree']
    assert len(original['initial_variants'])==3 and len(original['npc_styles'])==2
    assert sha(run/'source/controller_selection.json')==physical['npc_controller_acceptance']
    selection=read(run/'source/controller_selection.json');assert selection['gate_status']=='qualified' and selection['selected_controller']==physical['npc_controller']
    protocol={**original,'protocol_id':'independent_NPC_blind30_v1','status':'frozen_for_preflight',
              'npc_controller':physical['npc_controller'],'npc_controller_acceptance':physical['npc_controller_acceptance'],
              'scene_response_qualification_sha256':sha(args.qualification)}
    changes=sorted(k for k in set(original)|set(protocol) if original.get(k)!=protocol.get(k))
    assert set(changes)<={'protocol_id','status','npc_controller','npc_controller_acceptance','scene_response_qualification_sha256'}
    cfg={**source_cfg,'remote_root':str(PurePosixPath(source_cfg['remote_root']).parent/destination.name),
         'capture_inference_gpu':True,'model_usage':'Official SimLingo proposals; five frozen methods and an independent IDM/MOBIL participant'}
    assert len(set(cfg['source_files']))==len(cfg['source_files'])
    assert all(not PurePosixPath(name).is_absolute() and '..' not in PurePosixPath(name).parts and '\\' not in name for name in cfg['source_files'])
    assert {name for name in frozen if '/' not in name and name.endswith('.py')}<=set(cfg['source_files'])
    source_files={name:run/'source'/name for name in cfg['source_files']}
    assert all(name in frozen and path.is_file() for name,path in source_files.items())
    for name,proof in read(BATCH/'records/copied_sources.json').items():assert frozen[name]==proof['sha256']
    destination.mkdir()
    for name in ['configs','records','tools','results','work']:(destination/name).mkdir()
    copied={}
    for name,path in source_files.items():
        target=destination/name;target.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(path,target);assert sha(target)==frozen[name];copied[name]=frozen[name]
    cfg['source_files']+=['configs/blind30.json']
    write(destination/'configs/server169.json',cfg);write(destination/'configs/blind30.json',protocol)
    shutil.copyfile(run/'source/configs/evaluation_v1.json',destination/'configs/evaluation_v1.json')
    shutil.copyfile(run/'source/configs/blind30.draft.json',destination/'records/frozen_blind_draft.json')
    shutil.copyfile(args.qualification,destination/'records/response_qualification.json')
    for name in ['copied_sources.json','proposal_config.json']:shutil.copyfile(BATCH/'records'/name,destination/'records'/name)
    for name in ['preflight_release.py','audit_independent_game.py','audit_on_server.py','summarize_independent_game.py']:
        shutil.copyfile(BATCH/'tools'/name,destination/'tools'/name)
    lineage={'status':'prepared_from_qualified_response_run','origin_run':run.name,'origin_path':str(run),
             'source_manifest_sha256':sha(run/'source_sha256.json'),'audit_sha256':sha(args.audit),'comparison_sha256':sha(args.comparison),
             'qualification_sha256':sha(args.qualification),'registered_blind_draft_sha256':frozen['configs/blind30.draft.json'],
             'changed_protocol_fields':changes,'runtime_sources_copied':copied,'shared_source_sha256':shared,
             'analysis_source_sha256':{f.name:sha(f) for f in (destination/'tools').glob('*.py')}}
    write(destination/'records/release_lineage.json',lineage)
    write(destination/'batch.json',{'batch_id':destination.name,'status':'frozen_from_qualified_response_run_waiting_preflight',
          'server':cfg['server'],'gpu_index':4,'expected_episodes':30,'matched_groups':6,'origin_run':run.name,
          'protocol':'configs/blind30.json','methods':protocol['methods']})
    (destination/'report.md').write_text('''# 独立NPC策略迁移\n\n本批沿用通过六回合动作配对验收的独立IDM／MOBIL运行源码，使用预登记的三种接近状态、两种NPC风格和五种冻结方法，共30回合。NPC控制器及其校准证据随源码复制。\n\n恒速与条件／去条件MLP共用四目标候选，普通分段与观测分支共用分段动作和响应假设。五方法使用相同公共历史、代价及PI自车控制，SimLingo提供官方传感器提案。所有GPU运行只使用169物理GPU4。\n\n场景、风格、初态与方法矩阵来自六回合运行中冻结的盲测草案；本次更新运行标识、验收状态和控制选择证据。源码、共享模块、草案及验收哈希见[版本来源](records/release_lineage.json)，完整矩阵见[协议](configs/blind30.json)。当前等待打包、预检和队列派发。\n\n[动作响应验收](records/response_qualification.json)、[评价定义](configs/evaluation_v1.json)、[服务器预检工具](tools/preflight_release.py)、[物理审计](tools/audit_independent_game.py)、[配对汇总](tools/summarize_independent_game.py)\n''','utf-8')
    print(json.dumps({'status':'blind_release_prepared','destination':str(destination),'episodes':30,'runtime_files':len(copied),'changed_protocol_fields':changes}))


if __name__=='__main__':main()
