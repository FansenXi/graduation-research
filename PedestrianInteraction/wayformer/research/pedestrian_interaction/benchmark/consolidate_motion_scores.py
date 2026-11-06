"""Merge every source-bound score shard into immutable globally indexed arrays."""
import argparse
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest,save


def validate_score_block(data,protocol):
    n=len(data['index']);m=len(protocol['methods']);trajectory=data['trajectory_metrics'];p=data['event_probability']
    if trajectory.shape!=(n,m,3,4) or p.shape!=trajectory.shape:raise ValueError('Score axes differ from the frozen method protocol')
    eligible=np.broadcast_to(data['trajectory_eligible'][:,None,:,None],trajectory.shape)
    if not np.isfinite(trajectory[eligible]).all() or np.isfinite(trajectory[~eligible]).any():raise ValueError('Trajectory scores violate source coverage')
    native=np.array([[h in protocol['native_event_horizons'].get(name,[1,3,6]) for h in [1,3,6]] for name in protocol['methods']])
    context=data['event_context_coverage'];context_axes=context[:,None] if context.ndim==3 else context[:,None,:,None]
    available=np.broadcast_to(context_axes&native[None,:,:,None],p.shape)
    for field in ['event_probability','event_ambiguity_mass']:
        values=data[field]
        if not np.array_equal(np.isfinite(values),available) or (values[available]<0).any() or (values[available]>1).any():raise ValueError('Event probabilities violate coverage or probability range')
    if data['reference_event_labels'].shape!=(n,2,3,4) or not np.isin(data['reference_event_labels'],[-1,0,1]).all():raise ValueError('Invalid reference event labels')
    if np.any((data['reference_event_labels']!=-1)&~context_axes):raise ValueError('Known reference lacks observed context')
    if not np.isfinite(data['mode_probabilities']).all() or not np.allclose(data['mode_probabilities'].sum(axis=2),1.,atol=1e-6):raise ValueError('Declared candidate probabilities changed')
    if np.any(data['mode_probabilities']<0) or data['mode_probabilities'].shape!=(n,m,6):raise ValueError('Candidate budget differs')
    return n


def check_new_indexes(indexes,seen):
    indexes=np.asarray(indexes)
    if indexes.ndim!=1 or indexes.dtype.kind not in 'iu' or len(np.unique(indexes))!=len(indexes):raise ValueError('Duplicate or invalid block indexes')
    if (indexes<0).any() or (indexes>=len(seen)).any() or seen[indexes].any():raise ValueError('Repeated or out-of-range global scoring input')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['scores','output']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();started=time.time();summary=json.loads((args.scores/'summary.json').read_text());protocol=json.loads((args.scores/'protocol.json').read_text())
    if summary['status']!='COMPLETE' or digest(args.scores/'protocol.json')!=summary['protocol_sha256']:raise ValueError('Complete unchanged scores required')
    total=summary['counts']['inputs']
    if total!=protocol['input_count']:raise ValueError('Frozen input count differs')
    args.output.mkdir(parents=True,exist_ok=False);(args.output/'arrays').mkdir();arrays={};descriptors={};seen=np.zeros(total,bool);chunks=[]
    for n,line in enumerate((args.scores/'chunks.jsonl').open(),1):
        entry=json.loads(line);path=Path(entry['output_path'])
        if digest(path)!=entry['output_sha256']:raise ValueError('Source score shard changed')
        with np.load(path,allow_pickle=False) as z:data={key:z[key] for key in z.files}
        validate_score_block(data,protocol);index=data['index'];check_new_indexes(index,seen)
        if not arrays:
            for key,value in data.items():
                destination=args.output/'arrays'/(key+'.npy');shape=(total,*value.shape[1:])
                arrays[key]=np.lib.format.open_memmap(destination,mode='w+',dtype=value.dtype,shape=shape)
                descriptors[key]=dict(path=str(destination),dtype=str(value.dtype),shape=list(shape))
        if set(arrays)!=set(data):raise ValueError('Score block fields changed')
        for key,value in data.items():
            if value.dtype!=arrays[key].dtype or value.shape[1:]!=arrays[key].shape[1:]:raise ValueError('Score block layout changed')
            arrays[key][index]=value
        seen[index]=True;chunks.append(dict(path=str(path),sha256=entry['output_sha256'],inputs=len(index)))
        if n%16==0:save(args.output/'status.json',dict(status='RUNNING',completed_chunks=n,expected_chunks=summary['chunks'],merged_inputs=int(seen.sum()),expected_inputs=total,elapsed_s=time.time()-started))
    if not seen.all() or len(chunks)!=summary['chunks']:raise ValueError('Scoring input coverage incomplete')
    if not np.array_equal(arrays['index'],np.arange(total)):raise ValueError('Global scoring index layout changed')
    for key,value in arrays.items():value.flush();descriptors[key]['sha256']=digest(Path(descriptors[key]['path']))
    save(args.output/'array_manifest.json',dict(status='COMPLETE',inputs=total,methods=protocol['methods'],arrays=descriptors,
        source_scores=str(args.scores),source_summary_sha256=digest(args.scores/'summary.json'),source_protocol=protocol,
        source_protocol_sha256=digest(args.scores/'protocol.json'),source_chunks=chunks))
    result=dict(status='COMPLETE',inputs=total,chunks=len(chunks),all_indexes_once=True,all_input_and_output_bytes_verified=True,
        fields=len(descriptors),role_counts={str(role):int((arrays['role_code']==role).sum()) for role in [0,1]},
        array_manifest_sha256=digest(args.output/'array_manifest.json'),elapsed_s=time.time()-started)
    save(args.output/'summary.json',result);save(args.output/'status.json',result);print(json.dumps(result))


if __name__=='__main__':main()
