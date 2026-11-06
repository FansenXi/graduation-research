"""Index collected physical runs and CPU studies from verified byte manifests."""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(path): return json.loads(path.read_text('utf-8'))


def sha(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(8*1024*1024), b''): digest.update(block)
    return digest.hexdigest()


def relative(path): return path.relative_to(ROOT).as_posix()
def link(label, path): return '['+label+'](../'+path+')'


def render(result):
    runs = result['runs']; physical = [r for r in runs if r['kind'] == 'physical']
    passed = [r for r in physical if r['stage'] == 'passed']; failed = [r for r in physical if r['stage'] == 'failed']
    cpu = [r for r in runs if r['kind'] == 'CPU']
    lines = ['# 实验总览','', '核对时间：'+result['checked_at']+'。', '',
             f"已回传{len(runs)}次运行，逐一核对{result['verified_files']}个清单文件、{result['verified_bytes']:,}字节。物理运行中{len(passed)}次执行结束、{len(failed)}次保留运行故障；CPU训练和分析{len(cpu)}次。", '',
             f"执行结束的物理运行记录{sum(r['recorded_episodes'] for r in passed)}个回合，故障运行另保留{sum(r['recorded_episodes'] for r in failed)}个已记录回合。运行与重复按run-id计数，策略和去重轨迹覆盖见"+link('B025数据核查','batches/B025_data_coverage_20261031/report.md')+'。', '',
             '每个物理回合保留自己的任务终态；各方法的安全、完成与等待结果由批次报告给出。', '',
             '## 已结束的物理运行', '', '| 批次 | 运行数／回合数 | 已记录终态 | 证据 |', '|---|---:|---|---|']
    grouped = defaultdict(list)
    for run in passed: grouped[run['batch']].append(run)
    for batch, subset in sorted(grouped.items()):
        counts = sum((Counter(r['outcomes']) for r in subset), Counter())
        names = {'completed':'完成','collision':'接触','timeout':'超时','geometry_passed':'几何通过','calibration_passed':'标定通过'}
        statuses = '、'.join(f'{names.get(name,name)} {count}' for name,count in sorted(counts.items())) or '接口探针'
        lines.append('| '+Path(batch).name.split('_',1)[0]+' | '+str(len(subset))+'／'+str(sum(r['recorded_episodes'] for r in subset))+' | '+statuses+' | '+link('批次报告',batch+'/report.md')+' |')
    lines += ['', '## 保留的运行故障', '', '| 运行 | 已记录／登记回合 | 证据 |', '|---|---:|---|']
    for run in failed:
        lines.append('| '+run['run_id']+' | '+str(run['recorded_episodes'])+'／'+str(run['expected_episodes'])+' | '+link('回执',run['receipt_manifest'])+'、'+link('批次分析',run['batch']+'/report.md')+' |')
    lines += ['', '## CPU训练与分析', '', '| 运行 | 内容 | 证据 |', '|---|---|---|']
    for run in cpu:
        title = '条件／去条件MLP训练' if run['run_id'] == 'response_mlp_cpu_v1' else '近期运动先验验证组选型与评价'
        lines.append('| '+run['run_id']+' | '+title+' | '+link('报告',run['batch']+'/report.md')+'、'+link('原始清单',run['receipt_manifest'])+' |')
    lines += ['', '## 正在运行与等待的批次', '', '| 运行 | 最近核对进度 | 进程／回执 |', '|---|---|---|']
    for run in result['active_and_queued']:
        count = str(run.get('completed','—'))+'／'+str(run.get('expected',run.get('expected_episodes','—')))
        lines.append('| '+run['run_id']+' | '+count+'，'+run.get('last_checked_at','')+' | '+str(run.get('supervisor_pid') or run.get('queue_pid'))+'，'+link('批次报告',run['local_batch']+'/report.md')+' |')
    if not result['active_and_queued']: lines.append('| — | 无 | — |')
    lines += ['', '## 研究问题与主要证据', '', '| 问题 | 当前证据入口 |', '|---|---|',
              '| 哪些场景有实际动作响应 | '+link('三类配对','batches/B001_response_20261030/report.md')+'、'+link('独立NPC六动作','batches/B034_independent_response_20261031/report.md')+' |',
              '| 原模型与辅助规划的能力缺口 | '+link('四类基线','batches/B000_baseline_20261030/report.md')+'、'+link('学习预测与接触','batches/B028_learned_game_20261031/report.md')+'、'+link('控制校准','batches/B023_tracking_20261031/report.md')+' |',
              '| 动作条件和分支怎样改变决策 | '+link('27回合对照','batches/B002_methods_20261030/report.md')+'、'+link('分支24回合','batches/B029_contingency_20261031/report.md')+'、'+link('先验因素16','batches/B036_prior_fallback_20261031/report.md')+' |',
              '| 下一阶段选择什么模块 | '+link('候选outline','plans/候选方法实施与判据.md')+'、'+link('阶段报告','progress/阶段研究报告.md')+'、'+link('两周计划','plans/后续两周计划.md')+' |', '',
              '本表对应的机器清单与源码回执见'+link('清单JSON',result['result_path'])+'。复跑入口见'+link('实验指南','infrastructure/复现实验指南.md')+'，任务状态见'+link('显式完成清单','progress/任务清单.md')+'。', '']
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--verify-bytes',action='store_true'); parser.add_argument('--write-overview',action='store_true')
    args = parser.parse_args(); output = args.out.resolve()
    assert output.is_relative_to(ROOT/'progress') and not output.exists()
    runs = []; count = size = 0
    for manifest_path in sorted(ROOT.glob('batches/*/records/receipts/*/raw_manifest.json')):
        folder = manifest_path.parent; batch = folder.parents[2]
        raw = batch/'records/raw'/folder.name
        if folder.name == 'baseline_gpu4_v4': raw = batch/'records/raw'
        assert raw.is_dir(), relative(manifest_path)
        status_path = raw/'status.json'; cfg_path = raw/'config.json'
        stage = read(status_path)['stage']; assert stage in ['passed','failed']
        cfg = read(cfg_path); assert cfg['server'] == '10.128.131.169'
        manifest = read(manifest_path); assert len({m['path'] for m in manifest}) == len(manifest)
        for item in manifest:
            path = (raw/item['path']).resolve(); assert path.is_relative_to(raw.resolve()) and path.is_file()
            assert path.stat().st_size == item['bytes'], str(path)
            if args.verify_bytes: assert sha(path) == item['sha256'], str(path)
            count += 1; size += item['bytes']
        pilot_path = raw/'pilot_summary.json'
        if pilot_path.is_file():
            pilot = read(pilot_path); episodes = pilot['episodes']; expected = pilot['expected']
            assert pilot['completed'] == len(episodes)
            if stage == 'passed': assert len(episodes) == expected
            kind = 'physical'
            assert cfg['gpu_index'] == 4 and cfg['gpu_uuid'] == 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
            outcomes = dict(Counter(e['status'] for e in episodes))
        else:
            assert folder.name in ['response_mlp_cpu_v1','motion_prior_cpu_v1']
            assert stage == 'passed'; episodes = []; expected = None; outcomes = {}; kind = 'CPU'
        runs.append({'batch':relative(batch),'run_id':folder.name,'kind':kind,'stage':stage,
                     'recorded_episodes':len(episodes),'expected_episodes':expected,'outcomes':outcomes,
                     'raw_files':len(manifest),'raw_bytes':sum(i['bytes'] for i in manifest),
                     'raw_root':relative(raw),'receipt_manifest':relative(manifest_path),
                     'manifest_sha256':sha(manifest_path),'status_sha256':sha(status_path),'config_sha256':sha(cfg_path),
                     'pilot_summary_sha256':sha(pilot_path) if pilot_path.is_file() else None})
    state_path = ROOT/'progress/goal_state.json'; state = read(state_path)
    active = state['active_experiment_processes']+state.get('queued_experiment_processes',[])
    fields = ['run_id','local_batch','supervisor_pid','queue_pid','completed','expected','expected_episodes','last_checked_at','observed_stage']
    result = {'status':'passed','checked_at':datetime.now(timezone.utc).isoformat(),
              'verification':'sha256_of_all_manifest_files' if args.verify_bytes else 'all_manifest_paths_and_sizes',
              'verified_files':count,'verified_bytes':size,'runs':runs,
              'active_and_queued':[{k:r[k] for k in fields if k in r} for r in active],
              'goal_file_sha256':sha(ROOT/'GOAL.md'),'state_sha256':sha(state_path),
              'analysis_source_sha256':sha(Path(__file__)),'result_path':relative(output/'experiment_inventory.json')}
    output.mkdir(parents=True)
    (output/'experiment_inventory.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    (output/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    if args.write_overview: (ROOT/'progress/实验总览.md').write_text(render(result),'utf-8')
    print(json.dumps({'status':'passed','runs':len(runs),'files':count,'bytes':size,
                      'physical_runs':sum(r['kind']=='physical' for r in runs),'CPU_runs':sum(r['kind']=='CPU' for r in runs)}))


if __name__ == '__main__': main()
