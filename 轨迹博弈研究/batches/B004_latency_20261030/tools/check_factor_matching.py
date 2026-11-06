"""Check that pilot cases with two changing delays cannot enter a one-factor pair."""
from pathlib import Path
import copy
import hashlib
import json
import sys

batch=Path(__file__).resolve().parents[1];sys.path.insert(0,str(batch/'tools'))
from analyze_latency_factors import load_run,entries,matched


def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    run=load_run(batch/'records/raw/latency_pilot4_v1');cases=entries(run,batch/'results/pilot4')
    a=next(e for e in cases if e['metric']['method']=='cv' and e['protocol']['planner_observation_delay_s']==.5)
    b=next(e for e in cases if e['metric']['method']=='cv' and e['protocol']['npc_observation_delay_s']==.5)
    rejected=[]
    for changed in [set(),{'planner_observation_delay_s'},{'npc_observation_delay_s'}]:
        try:matched(a,b,changed)
        except AssertionError:rejected.append(sorted(changed))
        else:raise AssertionError('A two-delay difference entered a single-factor pair')
    matched(a,b,{'planner_observation_delay_s','npc_observation_delay_s'})
    altered=copy.deepcopy(a);altered['protocol']['planning']['collision_weight']+=1.
    try:matched(a,altered,set())
    except AssertionError:rejected.append(['changed_planning_cost'])
    else:raise AssertionError('A planning cost change passed matching')
    altered=copy.deepcopy(a);altered['initial']['npc_parameters']['time_margin_s']+=.1
    try:matched(a,altered,set())
    except AssertionError:rejected.append(['changed_NPC_private_parameter'])
    else:raise AssertionError('A behavior change passed matching')
    result={'status':'passed','actual_source_run':run['path'].name,'rejected_comparisons':rejected,
        'matching_script_sha256':sha(batch/'tools/analyze_latency_factors.py'),
        'check_script_sha256':sha(Path(__file__)),'latency_audit_sha256':sha(batch/'results/pilot4/latency_audit.json')}
    (batch/'records/factor_matching_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps(result))


if __name__=='__main__':main()
