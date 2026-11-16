"""CPU preparation and, after central scheduling, launch of the supplement."""
import argparse
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

BATCH=Path(__file__).resolve().parent
ROOT=BATCH.parents[1]
sys.path.insert(0,str(BATCH))
from launch import (CHECKPOINT, CONTAINER, GPU, HOST, LOCK, REMOTE_ROOT, RESOURCES,
                    SSH_OPTIONS, safe_id, ssh_environment)
from supplement import CONDITIONS, digest, histories, prompt_for, repeat_schedule, validate_matrix
from supplement_launch import verified_archive
from supplement_trace import make_repeat_schedule
from supplement_worker import preprocessing_spec

PREPARED_SHA='5bead28a3fe1a5e5bae42f86db75260cb20e9ab83853e7bd6e46c448d8812706'
ORIGINAL_PROBE_SHA='114517db6db8e22e308752b88416f97be38dc15088c17911d799ba21147efab7'
from supplement import REPEATS


def file_sha(path):
    h=sha256()
    with path.open('rb') as stream:
        for block in iter(lambda:stream.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def write_new(path,data):
    with path.open('xb') as stream:stream.write(data)


def checked_work_path(path):
    resolved=path.resolve()
    if not resolved.is_relative_to((BATCH/'work').resolve()):raise ValueError('output must remain in B098 work')
    return resolved


def validate_prepared_bundle(path):
    data=path.read_bytes()
    if digest(data)!=PREPARED_SHA:raise ValueError('not the reviewed original CPU bundle')
    manifest,files=verified_archive(data)
    if (manifest['schema']!='b098.supplement_bundle.v1' or manifest['samples']!=68
            or manifest['matrix_queries']!=4080 or manifest['repeat_queries']!=50
            or manifest['model_inference_performed'] is not False):
        raise ValueError('original CPU bundle metadata differs')
    if digest(files['source/batches/B098_action_memory_20261110/probe.py'])!=ORIGINAL_PROBE_SHA:
        raise ValueError('original preprocessing source differs')
    samples=json.loads(files['input/samples.json'])['samples'];lookup={row['sample_id']:row for row in samples}
    rows=[json.loads(line) for line in files['preflight/matrix.jsonl'].splitlines()]
    schedule=json.loads(files['preflight/repeat_schedule.json'])
    summary=json.loads(files['preflight/summary.json'])
    if (len(samples)!=68 or len(lookup)!=68 or len(rows)!=4080 or len(schedule)!=50
            or any('original_response' in sample for sample in samples)
            or summary['matrix_sha256']!=digest(files['preflight/matrix.jsonl'])
            or summary['repeat_schedule_sha256']!=digest(files['preflight/repeat_schedule.json'])
            or schedule!=repeat_schedule(samples)):
        raise ValueError('original input or preflight differs')
    validate_matrix(rows,len(samples))
    groups={}
    for sample in samples:
        if digest(sample['original_prompt'])!=sample['original_prompt_sha256']:
            raise ValueError('old prompt hash differs')
        for image in sample['images']:
            name='input/'+image['path']
            if name not in files or digest(files[name])!=image['sha256']:raise ValueError('role image differs')
        source=dict(sample,original_response='')
        groups[sample['sample_id']]=histories(source)
    for row in rows:
        sample=lookup[row['sample_id']];order=row['order']
        if not 0<=order<5 or row['condition'] not in CONDITIONS:raise ValueError('invalid matrix key')
        choices=sample['choices'][order:]+sample['choices'][:order]
        common={'run':sample['run'],'case':sample['case'],'frame':sample['frame'],'choices':choices,
                'image_frames':[image['frame'] for image in sample['images']],
                'image_sha256':[image['sha256'] for image in sample['images']],
                'image_paths':[image['path'] for image in sample['images']],
                'model':sample['model'],'revision':sample['revision'],'weight_sha256':sample['weight_sha256'],
                'max_new_tokens':sample['max_new_tokens'],
                'decode':{'do_sample':False,'grammar':'finite_json_actions.v1'}}
        if any(row[key]!=value for key,value in common.items()):raise ValueError('matrix differs from role input')
        history=groups[row['sample_id']][row['condition']]
        if row['history']!=history or row['prompt']!=prompt_for(sample,choices,history,row['state_present']):
            raise ValueError('matrix prompt differs from reconstructed role history')
    return manifest,files,samples,rows,schedule


def preflight(input_bundle,out):
    _,files,samples,rows,original=validate_prepared_bundle(input_bundle)
    revised=make_repeat_schedule(original,REPEATS)
    out=checked_work_path(out);out.mkdir(parents=True,exist_ok=False)
    schedule_data=(json.dumps(revised,ensure_ascii=True,indent=2)+'\n').encode()
    write_new(out/'repeat_schedule_v2.json',schedule_data)
    summary={'schema':'b098.supplement_repeat.v2','status':'passed','original_bundle_sha256':PREPARED_SHA,
             'matrix_sha256':digest(files['preflight/matrix.jsonl']),'original_repeat_sha256':digest(files['preflight/repeat_schedule.json']),
             'repeat_schedule_sha256':digest(schedule_data),'samples':len(samples),'matrix_queries':len(rows),
             'repeat_queries':len(revised),'total_queries':len(rows)+len(revised),
             'processes':2,'samples_per_process':5,'positions':5,'hook_modes':3,
             'runner_sha256':file_sha(Path(__file__)),'trace_sha256':file_sha(BATCH/'supplement_trace.py'),
             'preprocessing_spec':preprocessing_spec(),
             'model_inference_performed':False,'gpu_job_performed':False,'training_performed':False}
    write_new(out/'repeat_summary_v2.json',(json.dumps(summary,indent=2)+'\n').encode())
    print(json.dumps(summary));return summary


def validate_preflight(input_bundle,directory):
    _,files,samples,rows,original=validate_prepared_bundle(input_bundle)
    schedule_path=directory/'repeat_schedule_v2.json';summary_path=directory/'repeat_summary_v2.json'
    schedule=json.loads(schedule_path.read_text(encoding='utf-8'));summary=json.loads(summary_path.read_text(encoding='utf-8'))
    expected={'schema':'b098.supplement_repeat.v2','status':'passed','original_bundle_sha256':PREPARED_SHA,
              'matrix_sha256':digest(files['preflight/matrix.jsonl']),'original_repeat_sha256':digest(files['preflight/repeat_schedule.json']),
              'repeat_schedule_sha256':file_sha(schedule_path),'samples':68,'matrix_queries':4080,'repeat_queries':150,
              'total_queries':4230,'processes':2,'samples_per_process':5,'positions':5,'hook_modes':3,
              'runner_sha256':file_sha(Path(__file__)),'trace_sha256':file_sha(BATCH/'supplement_trace.py'),
              'preprocessing_spec':preprocessing_spec(),
              'model_inference_performed':False,'gpu_job_performed':False,'training_performed':False}
    if summary!=expected or schedule!=make_repeat_schedule(original,REPEATS):
        raise ValueError('new repeat preflight differs from reconstructed plan')
    return summary


def validate_cpu_record(record,preflight_dir):
    files={name:(ROOT/name) for name in record.get('source_sha256',{})}
    required=[(BATCH/name).relative_to(ROOT).as_posix() for name in
              ('supplement_runner.py','supplement_launch.py','supplement_worker.py','supplement_trace.py',
               'tests/test_supplement_runner.py','tests/test_supplement_trace.py','tests/run_supplement_trace_cpu_check.py')]
    if (record.get('status')!='passed' or set(files)!=set(required)
            or any(record['source_sha256'][name]!=file_sha(path) for name,path in files.items())
            or record.get('repeat_summary_sha256')!=file_sha(preflight_dir/'repeat_summary_v2.json')
            or record.get('original_bundle_sha256')!=PREPARED_SHA
            or record.get('local_cpu_tests',{}).get('status')!='passed'
            or record.get('local_cpu_tests',{}).get('total',0)<40
            or record.get('local_cpu_tests',{}).get('passed',0)+record.get('local_cpu_tests',{}).get('skipped',0)
               !=record.get('local_cpu_tests',{}).get('total')
            or record.get('torch_cpu_tests',{}).get('passed')!=5
            or record.get('torch_cpu_tests',{}).get('skipped')!=0
            or record.get('torch_cpu_tests',{}).get('cuda_initialized') is not False
            or record.get('prior_capture_record_sha256')!=file_sha(BATCH/'records/supplement_capture_cpu.json')
            or record.get('model_inference_performed') is not False
            or record.get('gpu_job_performed') is not False or record.get('training_performed') is not False):
        raise ValueError('runner CPU receipt differs from source or preflight')


def add_bytes(archive,name,data):
    info=tarfile.TarInfo(name);info.size=len(data);info.mtime=0;info.mode=0o644
    archive.addfile(info,io.BytesIO(data))


def prepare(input_bundle,preflight_dir,out):
    summary=validate_preflight(input_bundle,preflight_dir)
    cpu_record=BATCH/'records/supplement_runner_cpu_v2.json'
    validate_cpu_record(json.loads(cpu_record.read_text(encoding='utf-8')),preflight_dir)
    out=checked_work_path(out);receipt_path=out.with_suffix('.manifest.json')
    if out.exists() or receipt_path.exists():raise FileExistsError('execution bundle already exists')
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    tests=('test_supplement.py','test_supplement_capture.py','test_pairing.py','run_capture_cpu_check.py',
           'test_supplement_runner.py','test_supplement_trace.py','run_supplement_trace_cpu_check.py')
    code=[*sorted((ROOT/'src/trajectory_game').glob('*.py')),*sorted(BATCH.glob('*.py')),
          *(BATCH/'tests'/name for name in tests)]
    paths=[path.relative_to(ROOT).as_posix() for path in [*code,cpu_record]]
    tracked=set(subprocess.check_output(['git','ls-files','-z','--',*paths],cwd=ROOT).decode().split('\0'))
    if subprocess.run(['git','diff','--quiet','HEAD','--',*paths],cwd=ROOT).returncode or not set(paths)<=tracked:
        raise ValueError('execution bundle requires committed and unchanged code and CPU receipt')
    files={'prepared/supplement_cpu_v1.tar.gz':input_bundle.read_bytes(),
           'prepared/repeat_schedule_v2.json':(preflight_dir/'repeat_schedule_v2.json').read_bytes(),
           'prepared/repeat_summary_v2.json':(preflight_dir/'repeat_summary_v2.json').read_bytes(),
           'prepared/preprocessing_v1.json':(json.dumps(preprocessing_spec(),indent=2)+'\n').encode(),
           'audit/supplement_runner_cpu_v2.json':cpu_record.read_bytes()}
    files.update({f'source/{path.relative_to(ROOT).as_posix()}':path.read_bytes() for path in code})
    manifest={'schema':'b098.supplement_execution.v1','source_commit':commit,'prepared_bundle_sha256':PREPARED_SHA,
              'matrix_queries':4080,'repeat_queries':150,'total_queries':4230,
              'repeat_schedule_sha256':summary['repeat_schedule_sha256'],
              'original_preprocess_probe_sha256':ORIGINAL_PROBE_SHA,
              'preprocessing_spec_sha256':digest(files['prepared/preprocessing_v1.json']),'training_performed':False,
              'files_sha256':{name:digest(data) for name,data in sorted(files.items())}}
    out.parent.mkdir(parents=True,exist_ok=True)
    with out.open('xb') as stream:
        with tarfile.open(fileobj=stream,mode='w:gz') as archive:
            for name,data in sorted(files.items()):add_bytes(archive,name,data)
            add_bytes(archive,'manifest.json',(json.dumps(manifest,indent=2)+'\n').encode())
    receipt={'bundle':str(out),'bundle_sha256':file_sha(out),'source_commit':commit,
             'original_bundle_sha256':PREPARED_SHA,'matrix_queries':4080,'repeat_queries':150,
             'total_queries':4230,'files':len(files),'model_inference_performed':False,
             'gpu_job_performed':False,'training_performed':False}
    write_new(receipt_path,(json.dumps(receipt,ensure_ascii=True,indent=2)+'\n').encode())
    print(json.dumps(receipt));return receipt


def run(bundle,run_id,slot_id):
    run_id=safe_id(run_id);slot_id=safe_id(slot_id);bundle=checked_work_path(bundle)
    manifest,files=verified_archive(bundle.read_bytes())
    if (manifest.get('schema')!='b098.supplement_execution.v1' or manifest.get('prepared_bundle_sha256')!=PREPARED_SHA
            or manifest.get('total_queries')!=4230 or manifest.get('training_performed') is not False):
        raise ValueError('unexpected execution package')
    if shutil.disk_usage(BATCH/'work').free<5*1024**3:raise RuntimeError('less than 5 GiB free for results')
    local=BATCH/'work/gpu_runs'/run_id
    if local.exists():raise FileExistsError('local run already exists')
    local.mkdir(parents=True,exist_ok=False)
    remote=REMOTE_ROOT+'/'+run_id;env=ssh_environment()
    subprocess.run(['ssh',*SSH_OPTIONS,HOST,'mkdir','-p',REMOTE_ROOT],check=True,env=env,timeout=40)
    subprocess.run(['ssh',*SSH_OPTIONS,HOST,'mkdir',remote],check=True,env=env,timeout=40)
    subprocess.run(['scp',*SSH_OPTIONS,str(bundle),f'{HOST}:{remote}/bundle.tar.gz'],check=True,env=env,timeout=600)
    cfg={'run_dir':remote,'run_id':run_id,'slot':slot_id,'gpu':GPU,'container':CONTAINER,'lock':LOCK,
         'resources':RESOURCES,'checkpoint':CHECKPOINT,'bundle_sha256':file_sha(bundle)}
    manager=files['source/batches/B098_action_memory_20261110/supplement_launch.py']
    program=('CONFIG='+repr(json.dumps(cfg))+'\n').encode()+manager
    result=subprocess.run(['ssh',*SSH_OPTIONS,HOST,'python3','-'],input=program,capture_output=True,env=env,timeout=7200)
    if result.returncode:raise RuntimeError('remote supervisor failed: '+result.stderr.decode(errors='replace'))
    receipt=json.loads(result.stdout)
    write_new(local/'receipt.json',(json.dumps(receipt,ensure_ascii=True,indent=2)+'\n').encode())
    for name,expected in receipt['files_sha256'].items():
        target=local/name
        if target.exists() or Path(name).is_absolute() or '..' in Path(name).parts:raise ValueError('unsafe downloaded result path')
        target.parent.mkdir(parents=True,exist_ok=True)
        subprocess.run(['scp',*SSH_OPTIONS,f'{HOST}:{remote}/{name}',str(target)],check=True,env=env,timeout=3600)
        if file_sha(target)!=expected:raise ValueError('downloaded result hash mismatch')
    if receipt['status']!='passed':raise RuntimeError(receipt.get('error','supplement failed'))
    print(json.dumps({'status':'passed','run_id':run_id,'queries':4230,'local_results':str(local)}))


def main():
    parser=argparse.ArgumentParser();mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--preflight',action='store_true');mode.add_argument('--prepare',action='store_true')
    mode.add_argument('--run',action='store_true')
    parser.add_argument('--input-bundle',type=Path);parser.add_argument('--preflight-dir',type=Path)
    parser.add_argument('--out',type=Path);parser.add_argument('--bundle',type=Path)
    parser.add_argument('--run-id');parser.add_argument('--slot-id');args=parser.parse_args()
    if args.preflight:
        if not args.input_bundle or not args.out:parser.error('--preflight requires --input-bundle and --out')
        preflight(args.input_bundle,args.out)
    elif args.prepare:
        if not args.input_bundle or not args.preflight_dir or not args.out:parser.error('--prepare requires input bundle, preflight directory and output')
        prepare(args.input_bundle,args.preflight_dir,args.out)
    else:
        if not args.bundle or not args.run_id or not args.slot_id:parser.error('--run requires bundle, run-id and scheduled slot-id')
        run(args.bundle,args.run_id,args.slot_id)


if __name__=='__main__':main()
