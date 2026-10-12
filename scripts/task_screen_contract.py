"""Parent-only task selection, exact coverage and frozen-pool contracts."""
import statistics

CANDIDATES={'open_the_middle_drawer_of_the_cabinet','put_the_wine_bottle_on_top_of_the_cabinet',
            'open_the_top_drawer_and_put_the_bowl_inside','put_the_bowl_on_top_of_the_cabinet',
            'push_the_plate_to_the_front_of_the_stove','turn_on_the_stove'}
CONTROLS={'put_the_bowl_on_the_plate','put_the_bowl_on_the_stove'}


def validate_design(d):
    if d['suite']!='libero_goal' or d['optimizer_updates']!=0 or d['child_evaluation_permitted'] or d['retain_local_weights']:
        raise ValueError('Screen must use parent only, no training or local weights')
    if (d['screen_indices'],d['characterise_indices'],d['reserved_indices'])!=([0,10],[10,30],[30,50]):
        raise ValueError('Frozen partitions changed')
    tasks=d['tasks'];names=[t['task'] for t in tasks]
    if len(names)!=len(set(names)) or {t['task'] for t in tasks if t['role']=='candidate'}!=CANDIDATES or {t['task'] for t in tasks if t['role']=='control'}!=CONTROLS:
        raise ValueError('Candidate/control scope changed')
    if len(tasks)!=8 or any(t['role'] not in ('candidate','control') for t in tasks):raise ValueError('Invalid task role')
    if d['characterise_rounds']!=2 or d['max_selected_tasks']!=2 or d['maximum_rollouts']!=172 or d['profile_modes']!=[1,2,4]:
        raise ValueError('Frozen budget changed')
    if d['screen_success_range']!=[.6,.9] or d['characterise_success_range']!=[.6,.9] or d['numeric_atol']!=1e-6:
        raise ValueError('Screen thresholds changed')
    keys=[(c['task'],c['initial_state_id']) for c in d['profile_cases']]
    if len(keys)!=3 or len(set(keys))!=3 or any(t not in CANDIDATES or i not in range(0,10) for t,i in keys):
        raise ValueError('Calibration cannot touch reserved pool')
    return d


def summarise(rows,d,tasks,indices,phase):
    expected={(t,i) for t in tasks for i in indices};seen={};groups={t:[] for t in tasks}
    for row in rows:
        key=(row['task'],row['initial_state_id'])
        if key in seen or key not in expected:raise ValueError('Duplicate/unexpected case')
        if row['policy_sha256']!=d['parent_sha256'] or row['phase']!=phase:raise ValueError('Not parent-only phase evidence')
        if row['status'] not in ('success','failure','error') or row['success'] is not {'success':True,'failure':False,'error':None}[row['status']]:
            raise ValueError('Invalid technical error/success contract')
        seen[key]=row;groups[row['task']].append(row)
    if seen.keys()!=expected:raise ValueError('Missing cases')
    result={}
    for task,values in groups.items():
        errors=sum(r['status']=='error' for r in values);valid=len(values)-errors
        success=sum(r['success'] is True for r in values)
        completed=[r['steps'] for r in values if r['success'] is True]
        result[task]={'cases':len(values),'successes':success,'technical_errors':errors,
                      'success_rate':success/valid if valid else None,'complete':errors==0,
                      'median_success_steps':statistics.median(completed) if completed else None}
    return result


def shortlist(d,summary):
    eligible=[t for t in d['tasks'] if t['role']=='candidate' and summary[t['task']]['complete'] and
              d['screen_success_range'][0]<=summary[t['task']]['success_rate']<=d['screen_success_range'][1]]
    chosen=[];mechanisms=set()
    for task in sorted(eligible,key=lambda t:(t['priority'],t['task'])):
        if task['mechanism'] in mechanisms:continue
        chosen.append(task);mechanisms.add(task['mechanism'])
        if len(chosen)==d['max_selected_tasks']:break
    return chosen


def freeze_selection(d,candidates,rounds):
    if not candidates:
        if rounds:raise ValueError('Unexpected characterisation without shortlist')
        return {'status':'NO_NOMINAL_FRONTIER_FOUND','selected_tasks':[],'reason':'No candidate in parent-only screening interval; keep reserved pools sealed and move to controlled difficulty calibration'}
    names=[t['task'] for t in candidates]
    if len(rounds)!=2:raise ValueError('Two characterisation rounds required')
    summaries=[summarise(rows,d,names,range(*d['characterise_indices']),f'characterise-{n}') for n,rows in enumerate(rounds,1)]
    indexed=[{(r['task'],r['initial_state_id']):r for r in rows} for rows in rounds]
    selected=[];checks={}
    for task in candidates:
        name=task['task'];changed=[]
        for index in range(*d['characterise_indices']):
            a,b=[rows[(name,index)] for rows in indexed]
            for field in ('seed','initial_state_sha256','policy_sha256','execution_config_sha256'):
                if a[field]!=b[field]:raise ValueError('Repeat identity changed')
            if a['status']=='error' or b['status']=='error' or a['success'] is not b['success']:changed.append(index)
        bounded=all(s[name]['complete'] and d['characterise_success_range'][0]<=s[name]['success_rate']<=d['characterise_success_range'][1] for s in summaries)
        checks[name]={'outcome_stable':not changed,'changed_initial_states':changed,'rounds':[s[name] for s in summaries],'in_screening_interval':bounded}
        if not changed and bounded:selected.append(task)
    return {'status':'PARENT_TASKS_FROZEN' if selected else 'NO_STABLE_NOMINAL_FRONTIER',
            'selected_tasks':selected,'characterisation':checks,'confirmation_accessed':False,
            'scope':'Engineering task selection from parent only; independent child comparison and method validation remain future stages'}
