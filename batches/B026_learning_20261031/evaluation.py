"""Shared point-forecast baselines, grouped metrics and heldout intervention effects."""
from collections import defaultdict
import numpy as np
import base_planning as rules


FAMILIES = ['vehicle_merge','pedestrian_cross','bicycle_cross']


def baseline_rollouts(history, future):
    results = {name: [] for name in ['cv','rule_conditional','rule_unconditioned']}
    for h, f in zip(history,future):
        family = FAMILIES[int(np.argmax(h[:3]))]; ego_s, ego_v, other_s, y, other_v, other_vy = map(float,h[-6:])
        scene = rules.Scene(family,ego_s,max(0.,ego_v),other_s,y,other_v,other_vy,0.)
        states = [(ego_s,max(0.,ego_v),0.)]
        for ds,speed in f: states.append((ego_s+float(ds),max(0.,float(speed)),0.))
        executed = rules.Candidate('executed_ego_condition',states[-1][1],tuple(states))
        reference = rules.Candidate('observed_velocity',max(0.,ego_v),tuple((ego_s+max(0.,ego_v)*k*.2,max(0.,ego_v),0.) for k in range(31)))
        forecasts = {'cv':rules.constant_velocity(scene,executed,rules.DEFAULTS),
                     'rule_conditional':rules.response_forecast(scene,executed,rules.DEFAULTS),
                     'rule_unconditioned':rules.response_forecast(scene,reference,rules.DEFAULTS)}
        for name, branches in forecasts.items():
            center = sum(branch.weight*np.asarray(branch.states,dtype=np.float64) for branch in branches)
            results[name].append(center[1:]-np.asarray([other_s,y]))
    return {name:np.asarray(values,dtype=np.float32) for name,values in results.items()}


def score(prediction, target, indices, arrays, manifest):
    error = np.linalg.norm(np.asarray(prediction,dtype=np.float64)-target,axis=2)
    def metrics(values):
        return {'windows':len(values),'ADE6_m':float(values.mean()),'FDE1_m':float(values[:,4].mean()),
                'FDE3_m':float(values[:,14].mean()),'FDE6_m':float(values[:,29].mean())}
    result = {'all_windows':metrics(error),'by_family':{},'by_phase':{},'by_episode':{}}
    families = np.argmax(arrays['history'][indices,:3],axis=1)
    for code,family in enumerate(FAMILIES):
        selected = error[families==code]; assert len(selected)>0; result['by_family'][family]=metrics(selected)
    for code,name in enumerate(manifest['phase_names']):
        selected=error[arrays['phase'][indices]==code]
        if len(selected):result['by_phase'][name]=metrics(selected)
    episodes={item['episode_index']:item for item in manifest['episodes']}; clusters=defaultdict(list)
    for episode in np.unique(arrays['episode'][indices]):
        item=episodes[int(episode)]; selected=error[arrays['episode'][indices]==episode]; value=metrics(selected)
        result['by_episode'][item['record_key']]={**value,'family':item['family'],'motion_signature':item['motion_signature']}
        clusters[item['motion_signature']].append(value)
    names=['ADE6_m','FDE1_m','FDE3_m','FDE6_m']
    result['family_macro']={key:float(np.mean([v[key] for v in result['by_family'].values()])) for key in names}
    result['episode_macro']={key:float(np.mean([v[key] for v in result['by_episode'].values()])) for key in names}
    result['trace_cluster_macro']={key:float(np.mean([np.mean([v[key] for v in group]) for group in clusters.values()])) for key in names}
    result['trace_clusters']=len(clusters);return result


def intervention_effects(predictions,target,test_indices,pairs):
    location={int(value):index for index,value in enumerate(test_indices)}; results=[]
    for pair in pairs['pairs']:
        left,right=[location[index] for index in pair['dataset_anchor_indices']]; truth=target[right]-target[left]; axis=0 if pair['family']=='vehicle_merge' else 1
        sign=1. if axis==0 else -1.; methods={}
        for name,prediction in predictions.items():
            change=prediction[right]-prediction[left]; rows=[]
            for step in [4,14,29]:
                actual_progress=sign*float(truth[step,axis]); predicted_progress=sign*float(change[step,axis])
                direction=None if abs(actual_progress)<=.05 else bool(actual_progress*predicted_progress>0.)
                rows.append({'time_s':(step+1)*.2,'actual_progress_effect_m':actual_progress,'predicted_progress_effect_m':predicted_progress,
                             'effect_vector_error_m':float(np.linalg.norm(change[step]-truth[step])),'correct_nonzero_effect_direction':direction})
            if name in ['unconditioned','cv','rule_unconditioned']: assert np.max(np.abs(change))<=1e-5
            methods[name]={'horizons':rows,'effect_ADE6_m':float(np.linalg.norm(change-truth,axis=1).mean())}
        results.append({'family':pair['family'],'source_pairs':pair['episode_keys'],'anchor_step':pair['first_target_difference_step'],
                        'common_history_maximum_difference':pair['maximum_public_history_difference'],'methods':methods})
    return results
