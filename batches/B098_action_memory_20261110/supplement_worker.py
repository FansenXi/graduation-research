"""One frozen-model process for the scheduled B098 supplement."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import importlib.metadata
import inspect
import json
import os
from pathlib import Path
import sys
import time
import traceback

BATCH=Path(__file__).resolve().parent
ROOT=BATCH.parents[1]
sys.path[:0]=[str(BATCH),str(ROOT/'src')]
from supplement import REPEATS, compact
from supplement_capture import capture_generate, pixel_tensor_digest
from supplement_trace import (FullLogitsCapture, build_matrix_mode, check_repeat_equivalence,
                              make_repeat_schedule, validate_trace_shape, verify_worker_output)
from trajectory_game.role_model_adapter import _choice_logits_processor
from trajectory_game.role_vision_adapter import _finite_allowed


def digest(data):return sha256(data).hexdigest()
def file_sha(path):
    h=sha256()
    with path.open('rb') as stream:
        for block in iter(lambda:stream.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def write_new(path,value):
    temporary=path.with_name('.'+path.name+'.tmp.'+str(os.getpid()))
    try:
        with temporary.open('x',encoding='utf-8',newline='\n') as stream:
            json.dump(value,stream,ensure_ascii=True,indent=2,allow_nan=False);stream.write('\n')
            stream.flush();os.fsync(stream.fileno())
        os.link(temporary,path)
    finally:
        if temporary.exists():temporary.unlink()


def process_identity(process,slot_id):
    stat=Path('/proc/self/stat').read_text(encoding='utf-8')
    fields=stat[stat.rfind(')')+2:].split()
    return {'process':process,'container_pid':os.getpid(),'start_ticks':int(fields[19]),
            'started_utc':datetime.now(timezone.utc).isoformat(),'slot_id':slot_id,
            'pid_namespace':os.readlink('/proc/self/ns/pid')}


def load_inputs(run_dir):
    root=run_dir/'role_input';data=json.loads((root/'input/samples.json').read_text(encoding='utf-8'))
    samples={row['sample_id']:row for row in data['samples']}
    rows=[json.loads(line) for line in (root/'preflight/matrix.jsonl').read_text(encoding='utf-8').splitlines()]
    original=json.loads((root/'preflight/repeat_schedule.json').read_text(encoding='utf-8'))
    repeats=json.loads((root/'preflight/repeat_schedule_v2.json').read_text(encoding='utf-8'))
    summary=json.loads((root/'preflight/summary.json').read_text(encoding='utf-8'))
    revised=json.loads((root/'preflight/repeat_summary_v2.json').read_text(encoding='utf-8'))
    preprocessing=json.loads((root/'preflight/preprocessing_v1.json').read_text(encoding='utf-8'))
    if (len(samples)!=68 or len(data['samples'])!=68 or len(rows)!=4080 or len(original)!=50 or len(repeats)!=150
            or summary['matrix_sha256']!=file_sha(root/'preflight/matrix.jsonl')
            or summary['repeat_schedule_sha256']!=file_sha(root/'preflight/repeat_schedule.json')
            or revised['matrix_sha256']!=summary['matrix_sha256']
            or revised['repeat_schedule_sha256']!=file_sha(root/'preflight/repeat_schedule_v2.json')
            or revised['preprocessing_spec']!=preprocessing_spec() or preprocessing!=preprocessing_spec()
            or repeats!=make_repeat_schedule(original,REPEATS)):
        raise ValueError('prepared input counts or hashes differ')
    for row in [*rows,*repeats]:
        sample=samples[row['sample_id']]
        if (row['prompt_sha256']!=digest(row['prompt'].encode('utf-8'))
                or row['image_frames']!=[image['frame'] for image in sample['images']]
                or row['image_sha256']!=[image['sha256'] for image in sample['images']]
                or any(row[key]!=sample[key] for key in ('model','revision','weight_sha256','max_new_tokens'))):
            raise ValueError('prepared query differs from role-local input')
    return root,samples,rows,repeats


def preprocess_rgb(path,torch,np,Image,mean,std,*,device='cuda'):
    array=np.asarray(Image.open(path).convert('RGB').resize((448,448),Image.Resampling.BICUBIC)).copy()
    tensor=torch.from_numpy(array).permute(2,0,1)
    tensor=tensor.cuda() if device=='cuda' else tensor.to(device)
    tensor=tensor.to(torch.bfloat16)/255.
    return (tensor-mean)/std


def preprocessing_spec():
    original=file_sha(BATCH/'probe.py')
    if original!='114517db6db8e22e308752b88416f97be38dc15088c17911d799ba21147efab7':
        raise ValueError('original frozen preprocessing source differs')
    return {'color_mode':'RGB','resize_px':[448,448],'resample':'Pillow.Image.Resampling.BICUBIC',
            'layout':'CHW','dtype':'bfloat16','steps':['uint8_to_device','cast_bfloat16','divide_255',
            'subtract_bfloat16_mean','divide_bfloat16_std','stack_images'],
            'mean':[.485,.456,.406],'std':[.229,.224,.225],
            'original_probe_sha256':original,'worker_source_sha256':file_sha(Path(__file__))}


def load_environment(checkpoint,samples,torch,model,tokenizer):
    expected={(row['revision'],row['weight_sha256']) for row in samples.values()}
    if len(expected)!=1:raise ValueError('multiple model identities')
    revision,weight=next(iter(expected))
    files={path.relative_to(checkpoint).as_posix():file_sha(path) for path in sorted(checkpoint.rglob('*')) if path.is_file()}
    if checkpoint.name!=revision or files.get('model.safetensors')!=weight:raise ValueError('model weight mismatch')
    tokenizer_files={name:value for name,value in files.items() if Path(name).name.startswith('tokenizer')
                     or Path(name).name in ('vocab.json','merges.txt','special_tokens_map.json','added_tokens.json')}
    if not tokenizer_files:raise ValueError('tokenizer resources unavailable')
    loaded={}
    for label,instance in (('model_class',model),('tokenizer_class',tokenizer)):
        location=inspect.getsourcefile(type(instance))
        if not location or not Path(location).is_file():raise ValueError('loaded code source unavailable')
        loaded[label]={'path':str(location),'sha256':file_sha(Path(location)),
                       'class':type(instance).__module__+'.'+type(instance).__name__}
    prefix=type(model).__module__.rsplit('.',1)[0]+'.'
    for name,module in list(sys.modules.items()):
        location=getattr(module,'__file__',None)
        if name.startswith(prefix) and location and Path(location).is_file():
            actual=file_sha(Path(location));base=Path(location).name
            if base in files and files[base]!=actual:raise ValueError('loaded model code differs from snapshot')
            loaded[name]={'path':str(location),'sha256':actual}
    if files.get(Path(loaded['model_class']['path']).name)!=loaded['model_class']['sha256']:
        raise ValueError('loaded model class is not the pinned snapshot code')
    versions={}
    for package in ('torch','transformers','Pillow','numpy','accelerate','safetensors','timm','huggingface-hub'):
        try:versions[package]=importlib.metadata.version(package)
        except importlib.metadata.PackageNotFoundError:versions[package]=None
    return {'revision':revision,'weight_sha256':weight,'checkpoint_files_sha256':files,
            'tokenizer_files_sha256':tokenizer_files,'loaded_code_sha256':loaded,'versions':versions,
            'python_version':sys.version,'torch_cuda_version':torch.version.cuda,
            'visible_device_name':torch.cuda.get_device_name(0),'preprocessing':preprocessing_spec(),
            'training_performed':False}


def run_worker(run_dir,process,checkpoint,slot_id):
    if process not in ('A','B'):raise ValueError('unknown worker')
    if os.environ.get('B098_GPU_LOCK_HELD')!='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487' or not slot_id:
        raise RuntimeError('scheduled GPU4 slot and held operator lock required')
    identity=process_identity(process,slot_id)
    output=run_dir/('process_'+process);output.mkdir(exist_ok=False)
    results_path=output/'results.jsonl';logits_path=output/'first_logits.bin'
    try:
        write_new(output/'starting.json',identity)
        import numpy as np
        from PIL import Image
        import torch
        from transformers import AutoModel,AutoTokenizer
        root,samples,matrix,schedule=load_inputs(run_dir)
        if torch.cuda.device_count()!=1:raise RuntimeError('container must expose exactly one GPU')
        expected={(row['revision'],row['weight_sha256']) for row in samples.values()}
        if len(expected)!=1:raise ValueError('multiple model identities')
        revision,weight=next(iter(expected))
        if checkpoint.name!=revision or file_sha(checkpoint/'model.safetensors')!=weight:
            raise ValueError('model weight or revision mismatch')
        model=AutoModel.from_pretrained(str(checkpoint),torch_dtype=torch.bfloat16,low_cpu_mem_usage=True,
                                        use_flash_attn=False,trust_remote_code=True,local_files_only=True).eval().cuda()
        tokenizer=AutoTokenizer.from_pretrained(str(checkpoint),trust_remote_code=True,use_fast=False,local_files_only=True)
        mean=torch.tensor((.485,.456,.406),device='cuda',dtype=torch.bfloat16)[:,None,None]
        std=torch.tensor((.229,.224,.225),device='cuda',dtype=torch.bfloat16)[:,None,None]
        torch.cuda.synchronize()
        environment=load_environment(checkpoint,samples,torch,model,tokenizer)
        environment.update(identity=identity,prepared_summary_sha256=file_sha(root/'preflight/summary.json'))
        write_new(output/'environment.json',environment);environment_hash=file_sha(output/'environment.json')
        write_new(output/'ready.json',identity)
        gate=output/'gpu_verified.json';deadline=time.monotonic()+120
        while not gate.is_file():
            if time.monotonic()>deadline:raise TimeoutError('GPU attribution not confirmed')
            time.sleep(.2)
        permission=json.loads(gate.read_text(encoding='utf-8'))
        if (permission.get('process')!=process or permission.get('container_pid')!=identity['container_pid']
                or permission.get('start_ticks')!=identity['start_ticks'] or permission.get('status')!='verified'):
            raise ValueError('GPU attribution belongs to another process')
        repeats=[dict(row,kind='repeat') for row in schedule if row['process']==process]
        if len(repeats)!=75:raise ValueError('worker repeat schedule incomplete')
        selected=repeats+([dict(row,kind='matrix') for row in matrix] if process=='B' else [])
        cached_id=None;pixels=None;repeat_results=[];sample_pixels={};proof=None;matrix_mode=None;mode_record=None;mode_sha=None
        with results_path.open('x',encoding='utf-8',newline='\n') as results,logits_path.open('xb') as logits:
            for index,planned in enumerate(selected):
                row=dict(planned)
                if row['kind']=='matrix':
                    if matrix_mode not in ('full_hook','no_hook'):raise ValueError('repeat equivalence not yet assessed')
                    row['hook_mode']=matrix_mode
                sample=samples[row['sample_id']]
                if cached_id!=sample['sample_id']:
                    tensors=[]
                    for image in sample['images']:
                        path=(root/'input'/image['path']).resolve()
                        if not path.is_relative_to((root/'input').resolve()) or file_sha(path)!=image['sha256']:
                            raise ValueError('actual image changed or escaped role input')
                        tensors.append(preprocess_rgb(path,torch,np,Image,mean,std))
                    pixels=torch.stack(tensors);cached_id=sample['sample_id']
                pixel_proof=pixel_tensor_digest(pixels)
                if sample_pixels.setdefault(row['sample_id'],pixel_proof)!=pixel_proof:
                    raise ValueError('same-sample input image tensor changed')
                texts=[compact({'action':name}) for name in row['choices']]
                generation={'max_new_tokens':row['max_new_tokens'],'do_sample':False}
                allowed=_finite_allowed(tokenizer,texts,generation);processor=_choice_logits_processor(allowed)
                token_records=[];step_records=[];trace=None
                if row['hook_mode']=='full_hook':
                    trace=FullLogitsCapture(processor,allowed,step_records,logits);processor=trace
                generation['logits_processor']=[processor]
                torch.cuda.synchronize();started=time.perf_counter()
                with torch.inference_mode():
                    if row['hook_mode']=='no_hook':
                        raw=model.chat(tokenizer,pixels,row['prompt'],generation,
                                       num_patches_list=[1]*len(sample['images']),history=None,return_history=False)
                    else:
                        with capture_generate(model,token_records):
                            raw=model.chat(tokenizer,pixels,row['prompt'],generation,
                                           num_patches_list=[1]*len(sample['images']),history=None,return_history=False)
                torch.cuda.synchronize();elapsed=(time.perf_counter()-started)*1000
                try:
                    value=json.loads(raw);action=value['action'] if set(value)=={'action'} and value['action'] in row['choices'] else None
                except (ValueError,TypeError,KeyError):action=None
                if action is None:raise ValueError('invalid model response')
                if row['hook_mode']!='no_hook' and (len(token_records)!=1 or token_records[0]['pixel_tensor']!=pixel_proof):
                    raise ValueError('generate input was not captured exactly once')
                if trace is not None and (trace.first_logits is None or not step_records):
                    raise ValueError('first logits or grammar trace missing')
                entry=dict(row,process=process,container_pid=identity['container_pid'],start_ticks=identity['start_ticks'],
                           sequence=index,environment_sha256=environment_hash,pixel_tensor=pixel_proof,
                           token_capture=token_records[0] if token_records else None,
                           first_logits=trace.first_logits if trace else None,allowed_logits=step_records,
                           raw_response=raw,action=action,inference_ms=elapsed,
                           recorded_utc=datetime.now(timezone.utc).isoformat())
                if row['kind']=='matrix':
                    entry['matrix_mode_sha256']=mode_sha
                    entry['matrix_repeat_evidence_sha256']={key:mode_record['evidence_sha256'][key] for key in ('repeat_A','repeat_B')}
                    entry['matrix_mode_reasons']=mode_record['decision']['reasons']
                validate_trace_shape(entry)
                results.write(json.dumps(entry,ensure_ascii=True,allow_nan=False)+'\n');results.flush();logits.flush()
                if row['kind']=='repeat':repeat_results.append(entry)
                if len(repeat_results)==75 and row['kind']=='repeat':
                    proof=check_repeat_equivalence(repeat_results,REPEATS,process)
                    write_new(output/'hook_equivalence.json',proof)
                    if process=='B':
                        prior=run_dir/'process_A';prior_identity=json.loads((prior/'ready.json').read_text(encoding='utf-8'))
                        verify_worker_output(prior,prior_identity,schedule,[],REPEATS)
                        mode_record=build_matrix_mode(prior,output,schedule,REPEATS)
                        write_new(output/'matrix_mode.json',mode_record)
                        mode_sha=file_sha(output/'matrix_mode.json');matrix_mode=mode_record['decision']['hook_mode']
                if (index+1)%100==0:print(json.dumps({'process':process,'completed':index+1,'total':len(selected)}),flush=True)
            os.fsync(results.fileno());os.fsync(logits.fileno())
        receipt={'status':'passed','identity':identity,'queries':len(selected),'repeat_queries':75,
                 'matrix_queries':len(matrix) if process=='B' else 0,'environment_sha256':environment_hash,
                 'results_sha256':file_sha(results_path),'first_logits_sha256':file_sha(logits_path),
                 'hook_equivalence_sha256':file_sha(output/'hook_equivalence.json'),
                 'matrix_hook_mode':matrix_mode,'matrix_mode_sha256':mode_sha,
                 'matrix_repeat_evidence_sha256':({key:mode_record['evidence_sha256'][key] for key in ('repeat_A','repeat_B')}
                                                  if mode_record is not None else None),
                 'matrix_mode_reasons':mode_record['decision']['reasons'] if mode_record is not None else None,
                 'training_performed':False}
        write_new(output/'receipt.json',receipt)
    except Exception as error:
        write_new(output/'failure.json',{'status':'failed','identity':identity,'error':str(error),
                                         'traceback':traceback.format_exc(),'training_performed':False})
        raise


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run-dir',type=Path,required=True)
    parser.add_argument('--process',choices=('A','B'),required=True)
    parser.add_argument('--checkpoint',type=Path,required=True);parser.add_argument('--slot-id',required=True)
    args=parser.parse_args();run_worker(args.run_dir,args.process,args.checkpoint,args.slot_id)


if __name__=='__main__':main()
