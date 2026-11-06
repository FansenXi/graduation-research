"""Join complete region scores to the same immutable motion/identity array cohort."""
import argparse
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest,save
from consolidate_motion_scores import check_new_indexes,validate_score_block

IDENTITY=('index','clip_code','receipt_row','track_id','timestamp_us','role_code','input_valid')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['scores','motion','output']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();started=time.time();summary=json.loads((args.scores/'summary.json').read_text());region_protocol=json.loads((args.scores/'protocol.json').read_text())
    motion=json.loads((args.motion/'array_manifest.json').read_text())
    if summary['status']!='COMPLETE' or not summary['source_kernel_parity_passed'] or digest(args.motion/'array_manifest.json')!=region_protocol['linked_motion_arrays_sha256']:raise ValueError('Complete aligned source region/motion scores required')
    total=motion['inputs'];protocol=dict(motion['source_protocol'],**region_protocol);descriptors=dict(motion['arrays']);source_arrays={}
    for key in [*IDENTITY,'trajectory_metrics','trajectory_eligible','mode_probabilities']:
        item=descriptors[key]
        if digest(Path(item['path']))!=item['sha256']:raise ValueError('Inherited motion array changed')
        source_arrays[key]=np.load(item['path'],mmap_mode='r',allow_pickle=False)
    args.output.mkdir(parents=True,exist_ok=False);(args.output/'arrays').mkdir();arrays={};seen=np.zeros(total,bool);chunks=[]
    for n,line in enumerate((args.scores/'chunks.jsonl').open(),1):
        entry=json.loads(line);path=Path(entry['output_path'])
        if digest(path)!=entry['output_sha256']:raise ValueError('Source region score shard changed')
        with np.load(path,allow_pickle=False) as z:data={k:z[k] for k in z.files}
        index=data['index'];check_new_indexes(index,seen)
        for key in IDENTITY:
            if not np.array_equal(source_arrays[key][index],data[key]):raise ValueError('Region and motion scoring input identity differs')
        validate_score_block(dict(data,trajectory_metrics=source_arrays['trajectory_metrics'][index],trajectory_eligible=source_arrays['trajectory_eligible'][index],mode_probabilities=source_arrays['mode_probabilities'][index]),protocol)
        for key,value in data.items():
            if key in IDENTITY:continue
            if key not in arrays:
                target=args.output/'arrays'/(key+'.npy');shape=(total,*value.shape[1:]);arrays[key]=np.lib.format.open_memmap(target,mode='w+',dtype=value.dtype,shape=shape);descriptors[key]=dict(path=str(target),dtype=str(value.dtype),shape=list(shape))
            arrays[key][index]=value
        seen[index]=True;chunks.append(dict(path=str(path),sha256=entry['output_sha256'],inputs=len(index)))
        if n%16==0:save(args.output/'status.json',dict(status='RUNNING',completed_chunks=n,expected_chunks=summary['chunks'],merged_inputs=int(seen.sum()),expected_inputs=total,elapsed_s=time.time()-started))
    if not seen.all() or len(chunks)!=summary['chunks']:raise ValueError('Full region input coverage incomplete')
    for key,value in arrays.items():value.flush();descriptors[key]['sha256']=digest(Path(descriptors[key]['path']))
    save(args.output/'array_manifest.json',dict(status='COMPLETE',event_family='environment',inputs=total,methods=motion['methods'],arrays=descriptors,source_scores=str(args.scores),source_summary_sha256=digest(args.scores/'summary.json'),source_protocol=protocol,
        source_protocol_sha256=digest(args.scores/'protocol.json'),source_chunks=chunks,linked_motion_manifest_sha256=digest(args.motion/'array_manifest.json')))
    result=dict(status='COMPLETE',inputs=total,chunks=len(chunks),all_indexes_once=True,all_input_and_output_bytes_verified=True,event_family='environment',source_kernel_parity_passed=True,
        array_manifest_sha256=digest(args.output/'array_manifest.json'),elapsed_s=time.time()-started)
    save(args.output/'summary.json',result);save(args.output/'status.json',result);print(json.dumps(result))


if __name__=='__main__':main()
