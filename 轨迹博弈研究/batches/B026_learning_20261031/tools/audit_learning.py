"""Independently verify frozen CPU inputs, all heldout errors and intervention effects."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import sys
import numpy as np

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    run=args.run.resolve();args.out.mkdir(exist_ok=False);sys.path.insert(0,str(ROOT/'tools'));from verify_numbers import assert_payload as equal
    manifest_path=BATCH/'records/receipts'/run.name/'raw_manifest.json';files=read(manifest_path)
    for item in files:
        p=(run/item['path']).resolve();assert p.is_relative_to(run) and p.stat().st_size==item['bytes'] and sha(p)==item['sha256']
    assert read(run/'status.json')['stage']=='passed'
    frozen=read(run/'source_sha256.json');preflight=read(BATCH/'records/cpu_preflight_v1.json')
    for name,digest in frozen.items():assert sha(run/'source'/name)==digest==preflight['source_files'][name]
    manifest=read(run/'data/dataset_manifest.json');pairs=read(run/'data/intervention_pairs.json');config=read(run/'source/configs/train_v3.json')
    assert sha(run/'data/data.npz')==manifest['dataset_sha256']==pairs['dataset_sha256']
    assert sha(run/'data/dataset_manifest.json')==pairs['dataset_manifest_sha256']
    runtime=read(run/'runtime.json');assert runtime['device']=='cpu' and runtime['CUDA_device_count']==0 and runtime['cuda_visible_devices']=='' and runtime['threads']==4
    with np.load(run/'data/data.npz',allow_pickle=False) as archive:data={key:archive[key] for key in archive.files}
    with np.load(run/'test_predictions.npz',allow_pickle=False) as archive:predictions={key:archive[key] for key in archive.files}
    indices=np.flatnonzero(data['split']==2);assert len(indices)==536 and np.array_equal(predictions.pop('test_indices'),indices)
    truth=predictions.pop('target');assert np.array_equal(truth,data['other_future'][indices])
    assert set(predictions)=={'conditional','unconditioned','cv','rule_conditional','rule_unconditioned'}
    assert all(value.shape==(536,30,2) and np.isfinite(value).all() for value in predictions.values())
    test_episodes=set(data['episode'][indices].tolist());assert len(test_episodes)==27
    policy=manifest['split_policy_groups'];assert not set(policy['train'])&(set(policy['validation'])|set(policy['test'])) and not set(policy['validation'])&set(policy['test'])
    summary=read(run/'training_summary.json');models=read(run/'models_frozen.json');evaluation=read(run/'evaluation.json')
    assert summary['status']==models['status']==evaluation['status']=='passed' and models['test_evaluation_started'] is False
    equal(summary['models'],models['models']);assert len(summary['models'])==2
    assert len({m['initial_parameter_sha256'] for m in summary['models']})==len({m['sampling_sha256'] for m in summary['models']})==1
    log=[json.loads(line) for line in (run/'epochs.jsonl').read_text('utf-8').splitlines()];assert len(log)==200
    for model in summary['models']:
        name=model['mode'];records=[r for r in log if r['model']==name];assert [r['epoch'] for r in records]==list(range(1,101))
        validation=[r for r in records if 'validation_family_macro_FDE3_m' in r];assert len(validation)==20
        best=min(validation,key=lambda r:r['validation_family_macro_FDE3_m']);assert best['epoch']==model['selected_epoch']
        equal(best['validation_family_macro_FDE3_m'],model['validation_family_macro_FDE3_m'])
        assert sha(run/(name+'.pt'))==model['checkpoint_sha256'] and model['parameter_count']==29698 and model['trained_epochs']==100
        assert model['checkpoint_roundtrip_exact'] and model['causal_prefix_checks']==29
        assert all(np.isfinite(r['loss_scaled']) and r['loss_scaled']>=0 for r in records)
    families=np.argmax(data['history'][indices,:3],axis=1);episodes={e['episode_index']:e for e in manifest['episodes']};methods={};quality={}
    def metrics(error):return {'windows':len(error),'ADE6_m':float(error.mean()),'FDE1_m':float(error[:,4].mean()),'FDE3_m':float(error[:,14].mean()),'FDE6_m':float(error[:,29].mean())}
    keys=['ADE6_m','FDE1_m','FDE3_m','FDE6_m']
    for name,predicted in predictions.items():
        error=np.sqrt(np.sum((predicted.astype(np.float64)-truth)**2,axis=2));expected={'all_windows':metrics(error),'by_family':{},'by_phase':{},'by_episode':{}}
        for code,family in enumerate(['vehicle_merge','pedestrian_cross','bicycle_cross']):expected['by_family'][family]=metrics(error[families==code])
        for code,phase in enumerate(manifest['phase_names']):
            selected=error[data['phase'][indices]==code]
            if len(selected):expected['by_phase'][phase]=metrics(selected)
        clusters=defaultdict(list)
        for episode in sorted(test_episodes):
            entry=episodes[episode];result=metrics(error[data['episode'][indices]==episode]);expected['by_episode'][entry['record_key']]={**result,'family':entry['family'],'motion_signature':entry['motion_signature']};clusters[entry['motion_signature']].append(result)
        expected['family_macro']={key:float(np.mean([v[key] for v in expected['by_family'].values()])) for key in keys}
        expected['episode_macro']={key:float(np.mean([v[key] for v in expected['by_episode'].values()])) for key in keys}
        expected['trace_cluster_macro']={key:float(np.mean([np.mean([v[key] for v in group]) for group in clusters.values()])) for key in keys};expected['trace_clusters']=len(clusters)
        equal(expected,evaluation['metrics'][name],absolute=1e-6);equal(expected['family_macro'],summary['test_family_macro_metrics'][name],absolute=1e-6);methods[name]=expected['family_macro']
    # The CV check uses a direct displacement formula independently of the wrapper.
    h=data['history'][indices];t=np.arange(1,31,dtype=np.float64)*.2;cv=np.empty_like(truth,dtype=np.float64)
    cv[:,:,0]=h[:,-2,None]*t[None,:];y=h[:,-3,None]+h[:,-1,None]*t[None,:]
    cv[:,:,1]=np.where(families[:,None]==0,np.clip(y,-3.5,0.),np.maximum(y,-4.2))-h[:,-3,None]
    equal(cv.tolist(),predictions['cv'].tolist(),absolute=1e-5)
    pair_records=[];locations={int(index):offset for offset,index in enumerate(indices)}
    for expected,pair in zip(evaluation['intervention_pairs'],pairs['pairs']):
        left,right=[locations[index] for index in pair['dataset_anchor_indices']]
        assert np.array_equal(data['history'][pair['dataset_anchor_indices'][0]],data['history'][pair['dataset_anchor_indices'][1]])
        true_delta=truth[right]-truth[left];axis=0 if pair['family']=='vehicle_merge' else 1;sign=1. if axis==0 else -1.
        values={}
        for name,predicted in predictions.items():
            effect=predicted[right]-predicted[left];rows=[]
            for step in [4,14,29]:
                a=sign*float(true_delta[step,axis]);b=sign*float(effect[step,axis]);direction=None if abs(a)<=.05 else bool(a*b>0.)
                rows.append({'time_s':(step+1)*.2,'actual_progress_effect_m':a,'predicted_progress_effect_m':b,'effect_vector_error_m':float(np.linalg.norm(effect[step]-true_delta[step])),'correct_nonzero_effect_direction':direction})
            value={'horizons':rows,'effect_ADE6_m':float(np.linalg.norm(effect-true_delta,axis=1).mean())};equal(value,expected['methods'][name],absolute=1e-6)
            if name in ['unconditioned','cv','rule_unconditioned']:assert np.max(np.abs(effect))<1e-5
            values[name]=value
        pair_records.append({'family':pair['family'],'anchor_step':pair['first_target_difference_step'],'methods':values})
    assert len(pair_records)==len(evaluation['intervention_pairs'])==3
    for name,predicted in {**predictions,'observed_target':truth}.items():
        displacement=np.diff(np.concatenate([np.zeros((len(predicted),1,2)),predicted],axis=1),axis=1);speed=np.linalg.norm(displacement,axis=2)/.2
        progress=np.where(families[:,None]==0,displacement[:,:,0],-displacement[:,:,1])
        quality[name]={'maximum_step_speed_mps':float(speed.max()),'steps_above6mps':int(np.sum(speed>6.0001)),'backward_progress_steps_over5cm':int(np.sum(progress<-.05)),
                       'total_predicted_steps':int(speed.size)}
    for name,digest in summary['source_files'].items():assert sha(run/'source'/name)==digest
    assert sha(run/'normalization.npz')==summary['normalization_sha256'] and sha(run/'test_predictions.npz')==summary['test_predictions_sha256']
    result={'status':'passed','run_id':run.name,'raw_files_verified':len(files),'raw_manifest_sha256':sha(manifest_path),'trained_epochs':200,'test_windows':536,'test_episodes':27,
            'family_macro_metrics':methods,'intervention_pairs':pair_records,'motion_quality':quality,'source_files':frozen,
            'checks':['all_raw_file_hashes','CPU_device_and_budget','same_initialization_and_sampling','train_validation_test_policy_separation',
                      'full100epochs_per_model','validation_checkpoint_selection','frozen_weights','all_test_targets','all_family_episode_cluster_phase_metrics',
                      'direct_CV_formula','matched_history_intervention_effects','source_and_artifact_hashes'],
            'audit_script_sha256':sha(Path(__file__))}
    (args.out/'learning_audit.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({'status':'passed','files':len(files),'epochs':200,'test_windows':536,'test_episodes':27,'metrics':methods,'motion_quality':quality}))


if __name__=='__main__':main()
