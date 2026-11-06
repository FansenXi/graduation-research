"""Validate compiled/source motion parity and observed-context label consistency in full."""
import argparse
from collections import Counter, OrderedDict
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest, save
from causal_baselines import history_positions
from forecast_events import kernel_parameters, legacy_motion_query, KINDS
from forecast_motion_kernel import forecast_motion_batch

WORKER = {}


def initialize(root, output, rules, shards, release):
    WORKER.update(root=Path(root), output=Path(output), rules=rules, shards=shards, release=release, cache=OrderedDict())


def source_labels(code):
    cache = WORKER['cache']
    if code not in cache:
        entry = WORKER['shards'][code]
        if digest(Path(entry['sidecar_path'])) != entry['sidecar_sha256']:raise ValueError('Frozen source label sidecar changed')
        with np.load(entry['sidecar_path'], allow_pickle=False) as z:
            cache[code] = {k:z[k] for k in ['track_id','timestamp_us','event_labels','event_context_coverage','natural_receipt_rows']}
        while len(cache)>8:cache.popitem(last=False)
    cache.move_to_end(code);return cache[code]


def audit_chunk(entry):
    path=Path(entry['path'])
    if digest(path)!=entry['sha256']:raise ValueError('Frozen collected input bytes changed')
    keys=['index','clip_code','receipt_row','track_id','timestamp_us','role_code','input_valid','target_history','gt','gt_mask']
    with np.load(path,allow_pickle=False) as z:data={k:z[k] for k in keys}
    n=len(data['index']);y=np.full((n,2,3,4),-1,np.int8);covered=np.zeros((n,3),bool)
    for code in np.unique(data['clip_code']):
        selected=np.flatnonzero(data['clip_code']==code);rows=data['receipt_row'][selected];source=source_labels(int(code))
        if not np.array_equal(source['track_id'][rows],data['track_id'][selected]) or not np.array_equal(source['timestamp_us'][rows],data['timestamp_us'][selected]):raise ValueError('Collected input/label identity mismatch')
        y[selected]=source['event_labels'][rows];covered[selected]=source['event_context_coverage'][rows]
    covered &= data['input_valid'][:,None]
    positions=history_positions(data['target_history']);compiled=np.full((n,3,4),-2,np.int8);onsets=np.full((n,3,4,3),np.nan)
    confusion=np.zeros((2,3,2,4,3,3),np.int64);counts=Counter(inputs=n);parity_errors=[];label_cases=[]
    for h,horizon in enumerate([1.,3.,6.]):
        rows=np.flatnonzero(covered[:,h]);steps=round((horizon+2.)*10)
        if not len(rows):continue
        if not (data['gt_mask'][rows,:steps]==1).all() or not np.isfinite(data['gt'][rows,:steps]).all():raise ValueError('Observed query lacks complete confirmation context')
        joined=np.concatenate([positions[rows],data['gt'][rows,:steps]],axis=1)
        present,ambiguous,onset=forecast_motion_batch(joined,horizon,*kernel_parameters(WORKER['rules']))
        labels=np.where(present,1,np.where(ambiguous,-1,0)).astype(np.int8);compiled[rows,h]=labels;onsets[rows,h]=onset
        counts['query_'+str(int(horizon))+'s']+=len(rows)
        for j,row in enumerate(rows):
            oracle=legacy_motion_query(joined[j],horizon,WORKER['rules'])
            equal=np.array_equal(present[j],oracle[0]) and np.array_equal(ambiguous[j],oracle[1]) and np.allclose(onset[j],oracle[2],atol=1e-8,rtol=0.,equal_nan=True)
            counts['source_kernel_queries_checked']+=1
            if not equal:
                counts['source_kernel_mismatches']+=1
                if len(parity_errors)<8:parity_errors.append(dict(index=int(data['index'][row]),horizon_s=horizon,present=present[j].tolist(),expected_present=oracle[0].tolist(),ambiguous=ambiguous[j].tolist(),expected_ambiguous=oracle[1].tolist(),onset=np.nan_to_num(onset[j],nan=-999.).tolist(),expected_onset=np.nan_to_num(oracle[2],nan=-999.).tolist()))
        for role in [0,1]:
            sel=data['role_code'][rows]==role
            for scope in range(2):
                for kind in range(4):
                    truth=y[rows[sel],scope,h,kind];predicted=labels[sel,kind]
                    confusion[role,h,scope,kind]+=np.bincount((truth.astype(np.int64)+1)*3+predicted.astype(np.int64)+1,minlength=9).reshape(3,3)
        for local,row in enumerate(rows):
            mismatch=np.flatnonzero((y[row,1,h]>=0)&(y[row,1,h]!=labels[local]))
            if len(mismatch) and len(label_cases)<12:
                label_cases.append(dict(index=int(data['index'][row]),clip_code=int(data['clip_code'][row]),receipt_row=int(data['receipt_row'][row]),
                    track_id=int(data['track_id'][row]),timestamp_us=int(data['timestamp_us'][row]),role_code=int(data['role_code'][row]),horizon_s=horizon,
                    event_types=[KINDS[k] for k in mismatch],reference=y[row,1,h].tolist(),adapter=labels[local].tolist()))
    tag=path.parent.parent.name+'_'+path.stem;output=WORKER['output']/'sidecars'/(tag+'.npz')
    np.savez_compressed(output,index=data['index'],clip_code=data['clip_code'],receipt_row=data['receipt_row'],track_id=data['track_id'],timestamp_us=data['timestamp_us'],
                        role_code=data['role_code'],eligible=covered,reference_labels=y,adapter_labels=compiled,adapter_onsets=onsets)
    return dict(status='COMPLETE',input_chunk=str(path),input_chunk_sha256=entry['sha256'],output_path=str(output),output_sha256=digest(output),
                counts=dict(counts),confusion=confusion.tolist(),parity_errors=parity_errors,label_cases=label_cases)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['collection','prediction-audit','benchmark','rules','output']:parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--workers',type=int,default=4);args=parser.parse_args();started=time.time()
    release=json.loads((args.collection/'inputs/release.json').read_text());audit=json.loads((args.prediction_audit/'summary.json').read_text())
    benchmark=json.loads(args.benchmark.read_text());rules=json.loads(args.rules.read_text())
    if audit['status']!='COMPLETE' or not audit['weights_unchanged'] or benchmark['status']!='FROZEN_FOR_BENCHMARK':raise ValueError('Released prediction and benchmark audits required')
    if digest(args.collection/'inputs/release.json')!=audit['release_sha256']:raise ValueError('Prediction release changed')
    if digest(Path(release['registry_path']))!=release['registry_sha256']:raise ValueError('Source registry changed')
    if digest(args.rules)!=benchmark['components']['motion_rules']['sha256']:raise ValueError('Motion reference rules changed')
    registry=json.loads(Path(release['registry_path']).read_text())
    shards=[dict(e,global_offset=release['role_offsets'][e['role']]+e['role_manifest_offset']) for e in registry['shards'] if e['role'] in release['role_offsets'] and e['samples']]
    shards.sort(key=lambda e:e['global_offset']);entries=[]
    for rank in range(4):
        for line in (args.collection/('rank_'+str(rank))/'chunks.jsonl').open():entries.append(json.loads(line))
    if len(entries)!=audit['chunks']:raise ValueError('Prediction chunk ledger incomplete')
    args.output.mkdir(parents=True,exist_ok=False);(args.output/'sidecars').mkdir()
    import numba
    save(args.output/'protocol.json',dict(benchmark_path=str(args.benchmark),benchmark_sha256=digest(args.benchmark),rules=rules,rules_sha256=digest(args.rules),
        input_release_sha256=digest(args.collection/'inputs/release.json'),query_horizons_s=[1,3,6],confirmation_s=2,
        source_kernel_parity_scope='Every complete observed-context query in every released development/reserved input',
        predicted_mode_endpoint='Positive only when the entire canonical event interval lies in (0,H]; overlapping or unresolved candidates tracked separately',
        future_cutoff='Exactly H+2s for each query, for both predictions and observed-adapter checks',numba_version=numba.__version__,training_enabled=False,physical_gpus=[]))
    counts=Counter();confusion=np.zeros((2,3,2,4,3,3),np.int64);cases=[];parity=[];outputs=[]
    with (args.output/'chunks.jsonl').open('x') as out,ProcessPoolExecutor(max_workers=args.workers,initializer=initialize,initargs=(str(args.collection),str(args.output),rules,shards,release)) as pool:
        for n,row in enumerate(pool.map(audit_chunk,entries,chunksize=1),1):
            counts.update(row['counts']);confusion+=np.asarray(row['confusion']);cases.extend(row['label_cases']);parity.extend(row['parity_errors'])
            outputs.append(dict(path=row['output_path'],sha256=row['output_sha256']));out.write(json.dumps({k:v for k,v in row.items() if k not in ['confusion','label_cases','parity_errors']})+'\n')
            if n%4==0 or n==len(entries):out.flush();save(args.output/'status.json',dict(status='RUNNING',completed_chunks=n,expected_chunks=len(entries),counts=dict(counts),elapsed_s=time.time()-started,training_enabled=False,physical_gpus=[]))
    complete=counts['inputs']==audit['counts']['total'] and not counts['source_kernel_mismatches']
    save(args.output/'label_disagreements.json',dict(case_selection='First twelve primary-reference disagreements per input chunk',cases=cases))
    save(args.output/'kernel_parity_disagreements.json',parity)
    result=dict(status='COMPLETE' if complete else 'FAILED',counts=dict(counts),chunks=len(outputs),
        confusion_axes=dict(source_role=['development','reserved_test'],horizon_s=[1,3,6],quality_scope=['all_automatic','multi_frame_supported'],event_type=KINDS,reference_label=[-1,0,1],adapter_label=[-1,0,1]),
        confusion=confusion.tolist(),kernel_source_parity_passed=not counts['source_kernel_mismatches'],elapsed_s=time.time()-started,
        annotation='Adapter/reference differences measure finite-window and nominal-grid recognition consistency; full results retained before model scoring')
    save(args.output/'summary.json',result);save(args.output/'status.json',result)
    if not complete:raise RuntimeError('Compiled/source adapter parity or full input coverage failed')
    print(json.dumps(dict(status=result['status'],counts=result['counts'],elapsed_s=result['elapsed_s'])))


if __name__=='__main__':main()
