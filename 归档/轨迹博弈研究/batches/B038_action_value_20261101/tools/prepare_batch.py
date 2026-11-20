"""Prepare fixed four-action measurements from the frozen independent-NPC release."""
import ast
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path, PurePosixPath
import shutil

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
SOURCE = ROOT/'batches/B037_independent_transfer_20261031'


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n','utf-8')


def main():
    assert not (BATCH/'method_loop.py').exists(), 'Inspect existing preparation before repeating it'
    manifest = read(SOURCE/'work/source_manifest.json'); lineage = {}; copied = {}
    for item in manifest['files']:
        name = item['path']
        path = ROOT/'src'/name if name.startswith('trajectory_game/') else SOURCE/name
        assert sha(path) == item['sha256'], name
        lineage[name] = {'path':path.relative_to(ROOT).as_posix(),'sha256':item['sha256']}
        if name.startswith('trajectory_game/'): continue
        target = BATCH/name; target.parent.mkdir(parents=True,exist_ok=True); shutil.copyfile(path,target)
    for name in ['audit_independent_game.py','audit_on_server.py','summarize_independent_game.py','preflight_release.py','analyze_merge_modes.py']:
        shutil.copyfile(SOURCE/'tools'/name,BATCH/'tools'/name)
    shutil.copyfile(SOURCE/'records/proposal_config.json',BATCH/'records/proposal_config.json')
    write(BATCH/'records/analysis_input_sources.json',{'proposal_config.json':{
          'path':(SOURCE/'records/proposal_config.json').relative_to(ROOT).as_posix(),
          'sha256':sha(SOURCE/'records/proposal_config.json')}})
    actions = {'action_hold':1.5,'action_yield':0.,'action_medium':3.,'action_fast':6.}
    source_protocol = read(SOURCE/'configs/blind30.json'); protocol = deepcopy(source_protocol)
    protocol.update(protocol_id='independent_action_value24_v1',methods=list(actions),expected_episodes=24,
                    model_inference=False,experiment_kind='action_response')
    protocol['planning']['action_target_speeds_mps'] = actions
    protocol['design_basis'] = {'question':'Which fixed actions change the independent NPC response and improve task outcomes?',
                              'actions':actions,'duration_s':6.,'after_action_target_mps':6.,
                              'matrix':'3 approach states x 2 NPC styles x 4 fixed actions',
                              'source_protocol_sha256':sha(SOURCE/'configs/blind30.json'),
                              'primary_measures':['all_scientific_statuses','both_goals_time','both_waiting_times','minimum_clearance','NPC_commit_and_merge_order']}
    assert protocol['action_intervention_s'] == 6. and protocol['action_release_target_mps'] == 6.
    write(BATCH/'configs/action24.json',protocol)
    cfg = read(SOURCE/'configs/server169.json')
    cfg['remote_root'] = str(PurePosixPath(cfg['remote_root']).parent/BATCH.name)
    cfg['capture_inference_gpu'] = False
    cfg['source_files'] = list(dict.fromkeys(cfg['source_files']+['configs/action24.json']))
    write(BATCH/'configs/server169.json',cfg)
    path = BATCH/'game_planning.py'; text = path.read_text('utf-8')
    old = "ACTIONS = ['action_hold', 'action_yield']"; assert old in text
    text = text.replace(old,'ACTIONS = '+repr(list(actions)))
    old = "target = (intervention['action_hold_target_mps'] if method == 'action_hold' else 0.) if inside else intervention['action_release_target_mps']"
    assert old in text
    text = text.replace(old,"target = config['action_target_speeds_mps'][method] if inside else intervention['action_release_target_mps']")
    path.write_text(text,'utf-8')
    path = BATCH/'method_loop.py'; text = path.read_text('utf-8')
    insertion = "    expected_methods = ACTIONS if p['experiment_kind'] == 'action_response' else METHODS"
    assert insertion in text
    text = text.replace(insertion,"    if p['planning'].get('action_target_speeds_mps') != "+repr(actions)+": raise ValueError('Registered four-action mapping required')\n"+insertion)
    path.write_text(text,'utf-8')
    old_tree = ast.parse((SOURCE/'method_loop.py').read_text('utf-8'))
    new_tree = ast.parse(path.read_text('utf-8'))
    for name in ['episode','main']:
        before = next(n for n in old_tree.body if isinstance(n,ast.FunctionDef) and n.name == name)
        after = next(n for n in new_tree.body if isinstance(n,ast.FunctionDef) and n.name == name)
        assert ast.dump(before,include_attributes=False) == ast.dump(after,include_attributes=False), name
    changed = {'configs/server169.json','game_planning.py','method_loop.py','records/copied_sources.json','records/release_lineage.json'}
    for name,item in lineage.items():
        if name.startswith('trajectory_game/') or name in changed: continue
        assert sha(BATCH/name) == item['sha256']; copied[name] = item
    write(BATCH/'records/copied_sources.json',copied)
    write(BATCH/'records/release_lineage.json',{'status':'prepared','created_at':datetime.now(timezone.utc).isoformat(),
          'source_batch':SOURCE.relative_to(ROOT).as_posix(),'source_package_sha256':manifest['sha256'],
          'source_files':lineage,'changed_files':sorted(changed),'new_protocol':'configs/action24.json',
          'actions':actions,'episode_and_main_AST_identical':True,
          'NPC_controller_styles_physics_goals_and_prefix':'Copied unchanged from the original independent-NPC release'})
    write(BATCH/'batch.json',{'batch_id':BATCH.name,'title':'独立NPC四动作价值测量','status':'prepared_for_CPU_checks',
          'protocol':'configs/action24.json','run_id':'independent_action_value24_v1','expected_episodes':24,'paired_groups':6,
          'research_plan':'../../plans/四动作价值与场景筛选.md','resource':'server169 physical GPU4 only'})
    print(json.dumps({'status':'prepared','copied_files':len(copied),'episodes':24,'episode_and_main_AST_identical':True}))


if __name__ == '__main__': main()
