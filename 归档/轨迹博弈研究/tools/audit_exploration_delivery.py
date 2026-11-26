"""Validate completed task evidence, final studies and preserved project assets."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from collections import Counter
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from progress import validate


def read(path): return json.loads(path.read_text('utf8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();out=args.out.resolve()
    assert out.is_relative_to(ROOT/'progress') and not out.exists()
    evidence={};checks=[]
    def load(rel):
        path=ROOT/rel;evidence[rel]=sha(path);return read(path)
    tasks=load('progress/tasks.json');validate(tasks)
    assert len(tasks['tasks'])==27 and all(t['status']=='done' for t in tasks['tasks'])
    required=[t for t in tasks['tasks'] if t.get('required',True)]
    assert len(required)==15
    for task in tasks['tasks']:
        for rel in task['evidence']:evidence[rel]=sha(ROOT/rel)
    assert sha(ROOT/'GOAL.md')=='3c5ad860ab7403b64eec5ee25e5446343ebbcfb65b3c33e840b46c9184980ffc'
    checks.append({'item':'task_acceptance','status':'passed','required_completed':15,'all_completed':27})
    core=load('progress/completion_checks/core_v4/core_delivery_audit.json')
    assert core['status']=='core_evidence_verified' and all(x['status']=='verified' for x in core['checks'])
    assert core['analysis_script_sha256']==sha(ROOT/'tools/audit_core_delivery.py')
    packs=next(x for x in core['checks'] if x['requirement']=='reproduction_packages_preserve_source_and_protocol')['packages']
    assert len(packs)==5
    checks.append({'item':'core_original_goal_and_five_reproduction_packages','status':'passed','core_checks':len(core['checks'])})
    inv=load('progress/inventories/final_20261101_v1/experiment_inventory.json')
    assert inv['status']=='passed' and inv['verification']=='sha256_of_all_manifest_files'
    assert len(inv['runs'])==62 and inv['verified_files']==14730 and inv['verified_bytes']==7919655366
    physical=[r for r in inv['runs'] if r['kind']=='physical'];cpu=[r for r in inv['runs'] if r['kind']=='CPU']
    passed=[r for r in physical if r['stage']=='passed'];failed=[r for r in physical if r['stage']=='failed']
    assert len(passed)==53 and sum(r['recorded_episodes'] for r in passed)==521
    assert len(failed)==7 and sum(r['recorded_episodes'] for r in failed)==14 and len(cpu)==2
    checks.append({'item':'all_collected_raw_bytes','status':'passed','runs':62,'files':14730,'bytes':7919655366,
                   'ended_physical_runs':53,'ended_physical_episodes':521,'fault_runs':7,'fault_recorded_episodes':14,'CPU_runs':2})
    for batch,run,tag,frames,plans,files,source_count,outcomes in [
        ('B037_independent_transfer_20261031','independent_NPC_blind30_v1','transfer30',11223,1769,599,45,{'completed':25,'timeout':5}),
        ('B038_action_value_20261101','independent_action_value24_v1','action24',9241,1479,468,47,{'completed':20,'collision':4})]:
        b='batches/'+batch;raw=ROOT/b/'records/raw'/run
        audit=load(b+'/results/'+tag+'_audit_v1/independent_game_audit.json')
        assert audit['status']=='passed' and audit['frames_verified']==frames and audit['full_plans_recomputed']==plans
        assert audit['raw_files_verified']==files and dict(Counter(e['status'] for e in audit['episodes']))==outcomes
        assert audit['raw_manifest_sha256']==sha(ROOT/b/'records/receipts'/run/'raw_manifest.json')
        frozen=read(raw/'source_sha256.json');assert len(frozen)==source_count
        for name,digest in frozen.items():assert sha(raw/'source'/name)==digest
        compare=load(b+'/results/'+tag+'_comparison_v1/independent_comparison.json')
        assert compare['status']=='passed' and compare['audit_sha256']==sha(ROOT/b/'results'/ (tag+'_audit_v1')/'independent_game_audit.json')
        for summary in compare['method_summaries']:
            actual=Counter(e['status'] for e in audit['episodes'] if e['method']==summary['method'])
            assert dict(actual)==summary['all_status_counts']
        for folder,stem,data_path in [('outcomes_figures_v1','independent_outcomes',b+'/results/'+tag+'_comparison_v1/independent_comparison.json')]+(
            [('action24_tradeoff_figures_v1','action_values',b+'/results/action24_value_v1/action_values.json')] if tag=='action24' else []):
            base=b+'/results/'+folder;receipt=load(base+'/figure_receipt.json');visual=load(base+'/visual_review.json')
            assert visual['status']=='passed' and receipt['data_sha256']==sha(ROOT/data_path)==visual['data_sha256']
            for ext,digest in receipt['figure_sha256'].items():
                assert sha(ROOT/base/(stem+'.'+ext))==digest==visual[ext+'_sha256']
        checks.append({'item':run,'status':'passed','outcomes':outcomes,'frames':frames,'plans':plans,'frozen_files':source_count})
    b37='batches/B037_independent_transfer_20261031/results/'
    executions=load(b37+'transfer30_execution_v1/execution_comparison.json')
    for other in ['mlp_conditional','observed_tree']:
        pairs=[p for p in executions['comparisons'] if p['methods']==['cv',other]]
        assert len(pairs)==6 and all(p['identical_full_execution'] for p in pairs)
    first=load(b37+'first_choices_v1/first_choices.json')
    assert first['status']=='passed' and first['pairs']==60 and first['model_queries']==120
    assert first['method_difference_preserved_for_both_proposals']==30 and first['proposal_only_first_differences']==0
    wait=load(b37+'transfer30_joint_waiting_v1/joint_waiting.json')
    assert sum(bool(c['sustained_joint_waiting']) for c in wait['cases'])==5
    values=load('batches/B038_action_value_20261101/results/action24_value_v1/action_values.json')
    assert values['status']=='passed' and len(values['groups'])==6
    assert all(g['pareto_actions_on_two_goal_times']==['action_fast'] for g in values['groups'])
    checks.append({'item':'decision_evidence_and_action_value','status':'passed','first_choice_replays':120,'value_groups':6})
    docs=load('documents/manifest.json')
    for item in docs['files']:
        p=ROOT/item['path'];assert p.stat().st_size==item['bytes'] and sha(p)==item['sha256']
    checks.append({'item':'school_documents_and_figures_preserved','status':'passed','files':len(docs['files'])})
    runtime=load('progress/completion_checks/final_runtime_20261101.json')
    assert runtime['status']=='passed' and runtime['container_device_ids']==['GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487']
    assert all(not any(x['registered_processes_live'].values()) for x in runtime['runs'])
    state=read(ROOT/'progress/goal_state.json')
    assert not state['active_experiment_processes'] and not state['queued_experiment_processes']
    checks.append({'item':'terminal_runs_and_GPU4_isolation','status':'passed','registered_processes_live':0})
    for rel in ['README.md','GOAL.md','governance/工作纪律与产物管理.md','references/可援引材料.md',
                'progress/阶段研究报告.md','progress/交付核查.md','plans/候选方法实施与判据.md',
                'plans/下一轮场景与方法选择.md','plans/后续两周计划.md','infrastructure/复现实验指南.md']:
        p=ROOT/rel;assert len(p.read_text('utf8'))>100;evidence[rel]=sha(p)
    result={'status':'passed','checked_at':datetime.now(timezone.utc).isoformat(),
            'decision':'Deliverables satisfy the original goal and accepted extensions; next physical work is specified in the two-week plan',
            'checks':checks,'evidence_sha256':evidence,'goal_file_sha256':sha(ROOT/'GOAL.md'),
            'analysis_source_sha256':sha(Path(__file__))}
    out.mkdir(parents=True);(out/'delivery_audit.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf8')
    (out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({'status':'passed','checks':len(checks),'tasks':27,'required_completed':15,'evidence_files':len(evidence)}))


if __name__=='__main__':main()
