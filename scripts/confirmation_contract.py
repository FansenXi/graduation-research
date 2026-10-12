"""Pure protocol and scheduling checks shared by the GPU confirmation session."""
from pathlib import Path
import math


def validate_design(d):
    if d['repeat_indices'] != [10,30] or d['confirmation_indices'] != [30,50]:
        raise ValueError('Frozen development/confirmation partitions changed')
    if d['repeat_rounds'] != 2 or d['confirmation_rounds'] != 1:
        raise ValueError('Unexpected repeated-measurement schedule')
    if d['task'] != 'put_the_bowl_on_the_stove' or d['child_step'] != 500:
        raise ValueError('Frozen candidate/task changed')
    if d['optimizer_updates'] != 0 or d['retain_local_weights']:
        raise ValueError('No training or local model download in this session')
    if not set(d['profile_indices']).issubset(range(*d['repeat_indices'])):
        raise ValueError('Calibration cannot read reserved confirmation states')
    if len(set(d['profile_indices'])) != len(d['profile_indices']) or len(d['profile_indices'])*4 > d['profile_rollouts_maximum']:
        raise ValueError('Calibration budget exceeded or duplicate cases')
    if d['regression_tolerance'] != 0.1:
        raise ValueError('Frozen tolerance changed')
    if d['planned_formal_rollouts'] != 120 or d['profile_modes'] != [1,2,4]:
        raise ValueError('Schedule differs from frozen design')
    return d


def split_indices(indices, count):
    indices=list(indices)
    if count < 1 or len(set(indices)) != len(indices):
        raise ValueError('Invalid lane count or duplicate cases')
    q,r=divmod(len(indices),count);result=[];start=0
    for i in range(count):
        size=q+int(i<r);result.append(indices[start:start+size]);start+=size
    return result


def paired_counts(parent, child):
    def index(rows):
        result={}
        for row in rows:
            key=(row['task'],row['initial_state_id'])
            if key in result:raise ValueError('Duplicate episode')
            expected={'success':True,'failure':False,'error':None}
            if row['status'] not in expected or row['success'] is not expected[row['status']]:
                raise ValueError('Status/result mismatch')
            result[key]=row
        return result
    a,b=index(parent),index(child)
    if not a or a.keys()!=b.keys():raise ValueError('Missing paired cases')
    counts={k:0 for k in ('n11','n10','n01','n00')};errors=[]
    for k in a:
        for field in ('seed','initial_state_sha256','execution_config_sha256'):
            if a[k][field]!=b[k][field]:raise ValueError('Pair identity mismatch')
        if a[k]['status']=='error' or b[k]['status']=='error':errors.append(k);continue
        counts[f"n{int(a[k]['success'])}{int(b[k]['success'])}"]+=1
    n=sum(counts.values())
    return {**counts,'valid_pairs':n,'technical_error_pairs':len(errors),
            'parent_successes':counts['n11']+counts['n10'],'child_successes':counts['n11']+counts['n01'],
            'observed_net_drop':(counts['n10']-counts['n01'])/n if n else None,
            'complete':not errors,'decision':'UNDECIDED',
            'scope':'Fixed initial-state pool; repeated executions are not independent initial conditions'}


def stable_against_reference(rows, reference):
    observed={row['initial_state_id']:row for row in rows}
    expected={row['initial_state_id']:row for row in reference}
    if len(observed)!=len(rows) or observed.keys()!=expected.keys():
        raise ValueError('Missing/duplicate stability cases')
    changed=[]
    for index in expected:
        a,b=observed[index],expected[index]
        for field in ('task','seed','initial_state_sha256','policy_sha256'):
            if a[field]!=b[field]:raise ValueError('Historical pairing differs')
        if a['status']=='error' or a['success'] is not b['success']:
            changed.append(index)
    return {'stable':not changed,'changed_initial_states':changed,'compared_cases':len(expected)}


def choose_mode(profiles):
    valid=[p for p in profiles if p['equivalent'] and math.isfinite(p['wall_seconds']) and p['wall_seconds']>0]
    if not valid:raise ValueError('No equivalent execution mode')
    baseline=next((p for p in valid if p['mode']==1),None)
    if baseline is None:raise ValueError('Equivalent serial baseline required')
    # Compare every candidate with the same baseline, then choose the fastest.
    faster=[p for p in valid if p['wall_seconds'] < baseline['wall_seconds']*.95]
    return min(faster,key=lambda p:(p['wall_seconds'],p['mode']))['mode'] if faster else 1
