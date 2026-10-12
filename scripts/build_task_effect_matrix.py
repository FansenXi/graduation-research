"""Combine labelled fixed-pool evidence fragments without pooling repeated episodes."""
import argparse
import hashlib
import json
from pathlib import Path


def build(root):
    root=Path(root);old_path=root/'experiments/next_round/results/first-batch-summary.json'
    old=json.loads(old_path.read_text())
    old=next(b for b in old['branches'] if b['branch_id']=='dev-r0p5-lr5e-05-s1702')['comparisons']['child500']
    drawer_path=root/'experiments/task-comparison-20261011/report.json';drawer=json.loads(drawer_path.read_text());current=drawer['session']
    stove_path=root/'experiments/confirmation-20261011/report.json';stove=json.loads(stove_path.read_text())['session']
    if not current['completed'] or current['stage']!='complete':raise ValueError('Current comparison incomplete')
    expected={p:current['identities'][p]['sha256'] for p in ('parent','child')}
    for p in expected:
        if old[p]['policy_sha256']!=expected[p] or stove['identities'][p]['sha256']!=expected[p]:
            raise ValueError('Cannot mix different policy versions')
    rows=[]
    for group in old['groups']:
        rows.append({'task':group['task'],'initial_state_pool':[10,30],'pool_role':'development',
                     'parent_successes':group['n11']+group['n10'],'child_successes':group['n11']+group['n01'],
                     'valid_pairs':group['valid_pairs'],'n10':group['n10'],'n01':group['n01'],
                     'source':'experiments/next_round/results/first-batch-summary.json','repeat_scope':'Original paired task evaluation; stove later reproduced twice'})
    if stove['confirmation_accessed']:
        c=stove['confirmation']['counts'];rows.append({'task':'put_the_bowl_on_the_stove','initial_state_pool':[30,50],'pool_role':'confirmation',
            **{k:c[k] for k in ('parent_successes','child_successes','valid_pairs','n10','n01')},
            'source':'experiments/confirmation-20261011/report.json','repeat_scope':'One disjoint initial-state pool; not presumed iid'})
    for repeat in current['repeat_results'][1:]:
        c=repeat['counts'];rows.append({'task':current['execution']['task'],'initial_state_pool':[10,30],'pool_role':'development',
            **{k:c[k] for k in ('parent_successes','child_successes','valid_pairs','n10','n01')},
            'source':'experiments/task-comparison-20261011/report.json','repeat_scope':'Two repetitions agree; show 20 pairs once, not 40 independent cases'})
    if current['confirmation_accessed']:
        c=current['confirmation']['counts'];rows.append({'task':current['execution']['task'],'initial_state_pool':[30,50],'pool_role':'confirmation',
            **{k:c[k] for k in ('parent_successes','child_successes','valid_pairs','n10','n01')},
            'source':'experiments/task-comparison-20261011/report.json','repeat_scope':'One disjoint initial-state pool; not presumed iid'})
    keys=[(r['task'],tuple(r['initial_state_pool'])) for r in rows]
    if len(keys)!=len(set(keys)):raise ValueError('Duplicate task/pool fragments')
    for row in rows:
        if row['valid_pairs']!=20:raise ValueError('Unexpected pool size')
        row['net_success_change']=(row['child_successes']-row['parent_successes'])/row['valid_pairs']
    return {'policy_versions':expected,'rows':rows,'evidence_kind':'Actual model updates, LIBERO simulation closed-loop',
            'aggregate_computed':False,'method_value_proven':False,'deployment_decision':'UNDECIDED',
            'source_sha256':{str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in (old_path,drawer_path,stove_path)},
            'scope':'Different sessions retain their source identities; pools and repeated executions are not merged into iid samples',
            'opening_scope':'Evidence of heterogeneous update effects and executable experiments; not completed cross-lineage validation'}


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',default='.');p.add_argument('--output',required=True);a=p.parse_args()
    result=build(a.root);out=Path(a.output);out.mkdir(parents=True,exist_ok=False)
    (out/'task-effect-matrix.json').write_text(json.dumps(result,indent=2))
    labels={'put_the_bowl_on_the_plate':'碗放盘子','put_the_bowl_on_the_stove':'碗放炉子','put_the_cream_cheese_in_the_bowl':'奶酪放碗','put_the_wine_bottle_on_the_rack':'酒瓶放架子','open_the_top_drawer_and_put_the_bowl_inside':'开抽屉并放碗'}
    lines=['# 同一更新的多任务与初态池变化','',
           '同一父模型与50%回放、500步候选。各来源会话分别保留身份和成本，不把重复执行或不同初态池合并成独立样本。','',
           '| 任务 | 初态池 | 用途 | 父成功 | 子成功 | 成功丢失 / 失败修复 | 净变化 |','|---|---|---|---:|---:|---:|---:|']
    for r in result['rows']:
        lo,hi=r['initial_state_pool'];n=r['valid_pairs'];lines.append(f"| {labels[r['task']]} | [{lo},{hi}) | {r['pool_role']} | {r['parent_successes']}/{n} | {r['child_successes']}/{n} | {r['n10']} / {r['n01']} | {100*r['net_success_change']:+.1f} pp |")
    lines.extend(['','## 开题所需证据','',
                  '已有真实微调、仿真闭环、内容身份与配对记录。变化包括保持、成功丢失与失败修复，且不同条件池的方向可能不同。它们支持研究问题与可行性，尚不证明稳定总体退化、预测器有效、预算优势或部署接受。','',
                  '正式研究保留任务×条件的收益与损害结构。较难任务用于补齐覆盖，不替代多任务评价；难度与更新敏感性分别检验。','',
                  '开题前停止扩大参数网格及扰动训练。后续重点是文献中的直接近邻、可检验假设、独立更新谱系划分、相同全成本的固定/随机基线、技术错误与未决结果的处理。完整跨任务/谱系比较、有效状态恢复与短程探测收益留给开题后的主实验。'])
    (out/'RESULTS.md').write_text('\n'.join(lines)+'\n');print(out/'RESULTS.md')


if __name__=='__main__':main()
