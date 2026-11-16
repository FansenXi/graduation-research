"""CPU-only preparation of common-schema history and repeat-call diagnostics."""
import argparse
from collections import Counter,defaultdict
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
from types import SimpleNamespace

BATCH=Path(__file__).resolve().parent
ROOT=BATCH.parents[1]
sys.path[:0]=[str(BATCH),str(ROOT/'src')]
from probe import (RULE, OPTION_MARKER, QUERY_LABEL, STATE_LABEL, compact, deduplicate,
                   matrix_for_sample, model_input)
from trajectory_game.role_vision_adapter import _build_prompt

HISTORY_LABEL='Your previous action records: '
CONDITIONS=('empty','init_only','event_no_init','event_with_init','query','query_dedup')
PAIRS=(('empty','init_only'),('empty','event_no_init'),('event_no_init','event_with_init'),
       ('query','query_dedup'),('query_dedup','event_no_init'),('empty','event_with_init'))
REPEATS=('physical_memory_v1/memory_none/000055','physical_memory_v1/memory_none/000175',
         'physical_memory_v1/memory_none/000275','physical_memory_v1/memory_none/000315',
         'physical_memory_v2/memory_recent/000035')
EXPECTED={'empty->init_only':58,'empty->event_no_init':28,'event_no_init->event_with_init':58,
          'query->query_dedup':30,'query_dedup->event_no_init':47,'empty->event_with_init':64}


def digest(data):return sha256(data if isinstance(data,bytes) else data.encode('utf-8')).hexdigest()


def verified_source(inputs):
    raw=inputs.read_bytes();dataset=json.loads(raw)
    pre=json.loads((BATCH/'records/cpu_preflight.json').read_text(encoding='utf-8'))
    side_path=BATCH/'records/bundle_provenance_v4.json';side=json.loads(side_path.read_text(encoding='utf-8'))
    if (digest(raw)!=pre['inputs_sha256'] or digest(raw)!=side['full_role_extraction_sha256']
            or dataset['missing'] or dataset['training_performed']):
        raise ValueError('supplement source does not match frozen role extraction')
    samples=dataset['samples']
    if len(samples)!=68 or len({s['sample_id'] for s in samples})!=68:
        raise ValueError('supplement requires all 68 distinct source times')
    return raw,dataset,side_path,side


def validate_capture_record(record):
    evidence={'capture_module_sha256':BATCH/'supplement_capture.py',
              'test_module_sha256':BATCH/'tests/test_supplement_capture.py',
              'test_runner_sha256':BATCH/'tests/run_capture_cpu_check.py',
              'finite_grammar_source_sha256':ROOT/'src/trajectory_game/role_vision_adapter.py',
              'choice_processor_source_sha256':ROOT/'src/trajectory_game/role_model_adapter.py'}
    if (record.get('status')!='passed' or record.get('tests_passed')!=5 or record.get('tests_skipped')!=0
            or record.get('cuda_initialized') is not False or record.get('real_model_loaded') is not False
            or record.get('gpu_job_performed') is not False or record.get('training_performed') is not False
            or any(record.get(name)!=digest(path.read_bytes()) for name,path in evidence.items())):
        raise ValueError('capture CPU evidence does not match the frozen source')


def validate_preflight_record(record,preflight):
    evidence={'generator_sha256':BATCH/'supplement.py',
              'generator_tests_sha256':BATCH/'tests/test_supplement.py',
              'capture_cpu_record_sha256':BATCH/'records/supplement_capture_cpu.json',
              'summary_sha256':preflight/'summary.json',
              'matrix_sha256':preflight/'matrix.jsonl',
              'repeat_schedule_sha256':preflight/'repeat_schedule.json'}
    if (record.get('status')!='passed' or record.get('model_inference_performed') is not False
            or record.get('gpu_job_performed') is not False or record.get('training_performed') is not False
            or any(record.get(name)!=digest(path.read_bytes()) for name,path in evidence.items())):
        raise ValueError('supplement preflight record does not match source or inputs')


def histories(source):
    """Use only observed query frames and ended event activation records."""
    matrix_for_sample(source)
    sample=model_input(source);frame=sample['frame'];init=[];active=[]
    for event in sample['executed_history']:
        if event['ended_frame'] is None or event['ended_frame']>frame:
            raise ValueError('unfinished or future event in history')
        acts=event['intent_activations']
        if not acts:raise ValueError('missing event activation provenance')
        starts=[a for a in acts if a['origin']=='initialization']
        submitted=[a for a in acts if a['origin']=='policy_submission']
        if len(starts)>1 or len(starts)+len(submitted)!=len(acts):
            raise ValueError('invalid event origin')
        if starts:
            init.append({'action':event['action'],'frame':starts[0]['activated_frame'],'origin':'initialization'})
        if submitted:
            active.append({'action':event['action'],'frame':submitted[0]['activated_frame'],'origin':'activation'})
    if len(init)>1:raise ValueError('multiple initialization events')
    combined=sorted(init+active,key=lambda item:(item['frame'],item['origin']))
    if len(combined)>5:
        raise ValueError('initialization comparison would displace a policy event')
    query=[{'action':x['action'],'frame':x['frame'],'origin':'query'} for x in sample['visible_history']]
    reduced=[{'action':x['action'],'frame':x['frame'],'origin':'query'} for x in deduplicate(sample['visible_history'])]
    result={'empty':[],'init_only':init,'event_no_init':active,'event_with_init':combined,
            'query':query,'query_dedup':reduced}
    if any(len(values)>5 or any(x['frame']>=frame or x['frame']<0 for x in values) for values in result.values()):
        raise ValueError('history is too long or not strictly before the query')
    return result


def prompt_for(sample, actions, history, with_state):
    safe=model_input(sample)
    frames=[(x['frame'],x['native_frame'],None) for x in safe['images']]
    req=SimpleNamespace(frame=safe['frame'],candidates=[SimpleNamespace(action=a) for a in actions],
                        action_contract={'physics_step_s':safe['physics_step_s']},recent_choices=[])
    prompt,_=_build_prompt(req,frames,'recent')
    if prompt.count(QUERY_LABEL+'[]\n')!=1 or prompt.count(OPTION_MARKER)!=1:
        raise ValueError('unexpected old prompt structure')
    line=HISTORY_LABEL+compact(history)+'\n'
    if with_state:
        line=STATE_LABEL+compact(safe['own_action_state'])+'\n'+line
    return prompt.replace(QUERY_LABEL+'[]\n',line,1).replace(OPTION_MARKER,RULE+'\n'+OPTION_MARKER,1)


def repeat_schedule(samples):
    by_id={s['sample_id']:s for s in samples}
    if any(key not in by_id for key in REPEATS):raise ValueError('one of five original mismatch samples is missing')
    rows=[]
    modes_by_process={'A':('no_hook','io_hook','full_hook','no_hook','full_hook'),
                      'B':('full_hook','no_hook','full_hook','io_hook','no_hook')}
    for process in ('A','B'):
        modes=modes_by_process[process]
        for round_no in range(5):
            order=list(REPEATS[round_no:]+REPEATS[:round_no])
            if process=='B':order.reverse()
            for position,key in enumerate(order):
                sample=by_id[key];safe=model_input(sample)
                rows.append({'process':process,'round':round_no,'position':position,'sample_id':key,
                    'hook_mode':modes[round_no],'choices':safe['choices'],
                    'image_sha256':[x['sha256'] for x in safe['images']],
                    'image_frames':[x['frame'] for x in safe['images']],
                    'prompt':sample['original_prompt'],'prompt_sha256':sample['original_prompt_sha256'],
                    'model':safe['model'],'revision':safe['revision'],'weight_sha256':safe['weight_sha256'],
                    'max_new_tokens':safe['max_new_tokens'],
                    'actual_tokens':'not_captured' if modes[round_no]=='no_hook' else 'capture_at_generate',
                    'logits':'capture_allowed_logits' if modes[round_no]=='full_hook' else 'not_captured'})
    if len(rows)!=50:raise ValueError('wrong repeat count')
    for process in ('A','B'):
        for key in REPEATS:
            subset=[row for row in rows if row['process']==process and row['sample_id']==key]
            if len(subset)!=5 or sorted(row['position'] for row in subset)!=list(range(5)):
                raise ValueError('unbalanced repeat order')
    return rows


def validate_matrix(rows, sample_count):
    grouped=defaultdict(dict)
    for row in rows:
        key=(row['sample_id'],row['order']);variant=(row['state_present'],row['condition'])
        if variant in grouped[key]:raise ValueError('duplicate supplement pair variant')
        grouped[key][variant]=row
    if len(grouped)!=sample_count*5:
        raise ValueError('supplement is missing a sample or action order')
    for key,variants in grouped.items():
        if set(variants)!={(state,condition) for state in (False,True) for condition in CONDITIONS}:
            raise ValueError(f'incomplete supplement conditions: {key}')
        fingerprints={row['pair_fingerprint'] for row in variants.values()}
        if len(fingerprints)!=1:raise ValueError('supplement shared inputs differ')
        common_fields=('sample_id','run','case','frame','order','choices','image_frames','image_sha256',
                       'image_paths','model','revision','weight_sha256','max_new_tokens','decode')
        reference=next(iter(variants.values()))
        identity={field:reference[field] for field in common_fields}
        if (digest(compact(identity))!=reference['pair_fingerprint']
                or any(any(row[field]!=reference[field] for field in common_fields) for row in variants.values())):
            raise ValueError('supplement shared input fingerprint mismatch')
        canonical=set();state_lines=set()
        for (state,condition),row in variants.items():
            prompt=row['prompt']
            if digest(prompt)!=row['prompt_sha256'] or len(prompt.encode())!=row['prompt_bytes']:
                raise ValueError('supplement prompt hash mismatch')
            history_line=HISTORY_LABEL+compact(row['history'])+'\n'
            if prompt.count(history_line)!=1:raise ValueError('supplement history content mismatch')
            normalized=prompt.replace(history_line,HISTORY_LABEL+'<HISTORY>\n',1)
            lines=normalized.splitlines(keepends=True)
            states=[line for line in lines if line.startswith(STATE_LABEL)]
            if len(states)!=int(state):raise ValueError('wrong current-state field count')
            if states:
                state_lines.add(states[0]);normalized=normalized.replace(states[0],'',1)
            canonical.add(normalized)
        if len(canonical)!=1 or len(state_lines)!=1:
            raise ValueError('supplement pair changes text beyond history and state fields')
    return len(grouped)


def prepare(inputs,out):
    raw,dataset,side_path,side=verified_source(inputs)
    samples=dataset['samples']
    rows=[];counts=Counter();by_source=defaultdict(Counter)
    for source in samples:
        safe=model_input(source);groups=histories(source)
        for image in safe['images']:
            path=(inputs.parent/image['path']).resolve()
            if not path.is_relative_to(inputs.parent.resolve()) or not path.is_file() or digest(path.read_bytes())!=image['sha256']:
                raise ValueError('missing or altered actual role image')
        key=safe['run']+'/'+safe['case']
        for left,right in PAIRS:
            pair=left+'->'+right
            if groups[left]!=groups[right]:counts[pair]+=1;by_source[key][pair]+=1
        positions=Counter()
        for order in range(5):
            actions=safe['choices'][order:]+safe['choices'][:order]
            for pos,action in enumerate(actions):positions[(action,pos)]+=1
            common={'sample_id':safe['sample_id'],'run':safe['run'],'case':safe['case'],'frame':safe['frame'],
                    'order':order,'choices':actions,'image_frames':[x['frame'] for x in safe['images']],
                    'image_sha256':[x['sha256'] for x in safe['images']],
                    'image_paths':[x['path'] for x in safe['images']],
                    'model':safe['model'],'revision':safe['revision'],'weight_sha256':safe['weight_sha256'],
                    'max_new_tokens':safe['max_new_tokens'],'decode':{'do_sample':False,'grammar':'finite_json_actions.v1'}}
            common['pair_fingerprint']=digest(compact(common))
            for state in (False,True):
                for condition in CONDITIONS:
                    prompt=prompt_for(source,actions,groups[condition],state)
                    rows.append(dict(common,state_present=state,condition=condition,history=groups[condition],
                                     prompt=prompt,prompt_sha256=digest(prompt),prompt_bytes=len(prompt.encode())))
        if any(positions[(action,pos)]!=1 for action in safe['choices'] for pos in range(5)):
            raise ValueError('unbalanced cyclic option positions')
    if dict(counts)!=EXPECTED or len(rows)!=4080:
        raise ValueError(f'planned changes or matrix size differ from the audited design: {dict(counts)}')
    validated_keys=validate_matrix(rows,len(samples))
    repeats=repeat_schedule(samples)
    if not out.resolve().is_relative_to((BATCH/'work').resolve()):
        raise ValueError('supplement preparation must remain in B098 work')
    out.mkdir(parents=True,exist_ok=False)
    matrix=out/'matrix.jsonl'
    with matrix.open('x',encoding='utf-8',newline='\n') as stream:
        for row in rows:stream.write(json.dumps(row,ensure_ascii=False,allow_nan=False)+'\n')
    (out/'repeat_schedule.json').write_bytes((json.dumps(repeats,ensure_ascii=False,indent=2)+'\n').encode())
    summary={'status':'passed','samples':len(samples),'history_conditions':6,'states':2,'orders':5,
             'matrix_queries':len(rows),'repeat_queries':len(repeats),'total_queries':len(rows)+len(repeats),
             'validated_sample_order_keys':validated_keys,
             'changed_times':dict(counts),'changed_pairs':{key:value*10 for key,value in counts.items()},
             'total_pairs_each_comparison':680,'changed_times_by_source':{k:dict(v) for k,v in by_source.items()},
             'source_extraction_sha256':digest(raw),'source_provenance_sha256':digest(side_path.read_bytes()),
             'source_bundle_sha256':side['bundle_sha256'],'matrix_sha256':digest(matrix.read_bytes()),
             'repeat_schedule_sha256':digest((out/'repeat_schedule.json').read_bytes()),
             'model_inference_performed':False,'gpu_job_performed':False,'training_performed':False}
    (out/'summary.json').write_bytes((json.dumps(summary,ensure_ascii=False,indent=2)+'\n').encode())
    print(json.dumps(summary,ensure_ascii=False))
    return summary


def bind_preflight(inputs,preflight):
    raw,dataset,side_path,side=verified_source(inputs)
    summary=json.loads((preflight/'summary.json').read_text(encoding='utf-8'))
    matrix=preflight/'matrix.jsonl';schedule=preflight/'repeat_schedule.json'
    if (summary['status']!='passed' or summary['source_extraction_sha256']!=digest(raw)
            or summary['source_provenance_sha256']!=digest(side_path.read_bytes())
            or summary['source_bundle_sha256']!=side['bundle_sha256']
            or summary['matrix_sha256']!=digest(matrix.read_bytes())
            or summary['repeat_schedule_sha256']!=digest(schedule.read_bytes())
            or summary['model_inference_performed'] is not False or summary['gpu_job_performed'] is not False
            or summary['training_performed'] is not False):
        raise ValueError('supplement preflight source or output hash mismatch')
    samples=dataset['samples'];lookup={s['sample_id']:s for s in samples}
    groups={key:histories(value) for key,value in lookup.items()}
    rows=[json.loads(line) for line in matrix.read_text(encoding='utf-8').splitlines()]
    validated_keys=validate_matrix(rows,len(samples))
    if len(rows)!=4080 or json.loads(schedule.read_text(encoding='utf-8'))!=repeat_schedule(samples):
        raise ValueError('supplement matrix or repeat schedule is incomplete')
    counts=Counter();by_source=defaultdict(Counter)
    for source in samples:
        safe=model_input(source);key=safe['run']+'/'+safe['case'];history=groups[safe['sample_id']]
        for left,right in PAIRS:
            pair=left+'->'+right
            if history[left]!=history[right]:counts[pair]+=1;by_source[key][pair]+=1
    expected_summary={'samples':len(samples),'history_conditions':6,'states':2,'orders':5,
        'matrix_queries':len(rows),'repeat_queries':50,'total_queries':len(rows)+50,
        'validated_sample_order_keys':validated_keys,'changed_times':dict(counts),
        'changed_pairs':{key:value*10 for key,value in counts.items()},'total_pairs_each_comparison':680,
        'changed_times_by_source':{key:dict(value) for key,value in by_source.items()}}
    if dict(counts)!=EXPECTED or any(summary.get(key)!=value for key,value in expected_summary.items()):
        raise ValueError('supplement summary differs from reconstructed histories')
    for row in rows:
        original=lookup[row['sample_id']];safe=model_input(original);order=row['order']
        if not 0<=order<5:raise ValueError('invalid action order')
        choices=safe['choices'][order:]+safe['choices'][:order]
        expected={'run':safe['run'],'case':safe['case'],'frame':safe['frame'],'choices':choices,
                  'image_frames':[x['frame'] for x in safe['images']],
                  'image_sha256':[x['sha256'] for x in safe['images']],
                  'image_paths':[x['path'] for x in safe['images']],
                  'model':safe['model'],'revision':safe['revision'],'weight_sha256':safe['weight_sha256'],
                  'max_new_tokens':safe['max_new_tokens'],
                  'decode':{'do_sample':False,'grammar':'finite_json_actions.v1'}}
        if any(row[key]!=value for key,value in expected.items()):
            raise ValueError('supplement row differs from source role input')
        history=groups[row['sample_id']][row['condition']]
        if row['history']!=history or row['prompt']!=prompt_for(original,choices,history,row['state_present']):
            raise ValueError('supplement prompt differs from source history')
    return dataset,summary


def add_bytes(archive,name,data):
    item=tarfile.TarInfo(name);item.size=len(data);item.mtime=0;item.mode=0o644
    archive.addfile(item,io.BytesIO(data))


def freeze(inputs,preflight,bundle):
    bundle=bundle.resolve();work=(BATCH/'work').resolve()
    if not bundle.is_relative_to(work):raise ValueError('supplement bundle must be inside B098 work')
    manifest_file=bundle.with_suffix('.manifest.json')
    if bundle.exists() or manifest_file.exists():raise FileExistsError('supplement bundle or manifest already exists')
    dataset,summary=bind_preflight(inputs,preflight)
    validate_capture_record(json.loads((BATCH/'records/supplement_capture_cpu.json').read_text(encoding='utf-8')))
    validate_preflight_record(json.loads((BATCH/'records/supplement_preflight.json').read_text(encoding='utf-8')),preflight)
    samples=dataset['samples']
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    code=[*sorted((ROOT/'src/trajectory_game').glob('*.py')),*sorted(BATCH.glob('*.py')),
          *(BATCH/'tests'/name for name in ('test_supplement.py','test_supplement_capture.py',
                                            'test_pairing.py','run_capture_cpu_check.py'))]
    evidence=[BATCH/'records'/name for name in ('bundle_provenance_v4.json','cpu_preflight.json',
              'supplement_capture_cpu.json','supplement_preflight.json','b098_paired_v1_summary.json')]
    paths=[path.relative_to(ROOT).as_posix() for path in [*code,*evidence]]
    tracked=set(subprocess.check_output(['git','ls-files','-z','--',*paths],cwd=ROOT).decode('utf-8').split('\0'))
    if subprocess.run(['git','diff','--quiet','HEAD','--',*paths],cwd=ROOT).returncode or not set(paths)<=tracked:
        raise ValueError('supplement bundle requires committed, unchanged source')
    files={f'source/{path.relative_to(ROOT).as_posix()}':path.read_bytes() for path in code}
    cleaned=[]
    for sample in dataset['samples']:
        item=model_input(sample)
        item.update({key:sample[key] for key in ('original_prompt','original_prompt_sha256')})
        cleaned.append(item)
        for image in item['images']:
            path=(inputs.parent/image['path']).resolve()
            if not path.is_relative_to(inputs.parent.resolve()) or not path.is_file():raise ValueError('unsafe source image')
            data=path.read_bytes()
            if digest(data)!=image['sha256']:raise ValueError('source image hash mismatch')
            name='input/'+image['path']
            if name in files and files[name]!=data:raise ValueError('conflicting image identity')
            files[name]=data
    files['input/samples.json']=(json.dumps({'samples':cleaned},ensure_ascii=False,indent=2)+'\n').encode()
    results=json.loads((BATCH/'records/b098_paired_v1_summary.json').read_text(encoding='utf-8'))
    mismatches={row['sample_id']:row for row in results['legacy_original_order']['mismatches']}
    if set(mismatches)!=set(REPEATS):raise ValueError('five-case audit set changed')
    files['audit/old_answers.json']=(json.dumps(mismatches,ensure_ascii=False,indent=2)+'\n').encode()
    for name in ('matrix.jsonl','repeat_schedule.json','summary.json'):
        files['preflight/'+name]=(preflight/name).read_bytes()
    for name in ('bundle_provenance_v4.json','cpu_preflight.json','supplement_capture_cpu.json','supplement_preflight.json'):
        files['audit/'+name]=(BATCH/'records'/name).read_bytes()
    manifest={'schema':'b098.supplement_bundle.v1','source_commit':commit,'samples':len(samples),
              'matrix_queries':4080,'repeat_queries':50,'model_inference_performed':False,
              'files_sha256':{name:digest(data) for name,data in sorted(files.items())}}
    bundle.parent.mkdir(parents=True,exist_ok=True)
    with bundle.open('xb') as stream:
        with tarfile.open(fileobj=stream,mode='w:gz') as tar:
            for name,data in sorted(files.items()):add_bytes(tar,name,data)
            add_bytes(tar,'manifest.json',(json.dumps(manifest,indent=2)+'\n').encode())
    report={'bundle':str(bundle),'bundle_sha256':digest(bundle.read_bytes()),'source_commit':commit,
            'samples':len(samples),'matrix_queries':4080,'repeat_queries':50,'files':len(files),
            'original_answers':'audit/old_answers.json; excluded from model input and prompts',
            'model_inference_performed':False,'gpu_job_performed':False,'training_performed':False}
    with manifest_file.open('x',encoding='utf-8',newline='\n') as stream:stream.write(json.dumps(report,indent=2)+'\n')
    print(json.dumps(report))
    return report


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--inputs',type=Path,required=True)
    parser.add_argument('--out',type=Path)
    parser.add_argument('--freeze',action='store_true')
    parser.add_argument('--preflight',type=Path)
    parser.add_argument('--bundle',type=Path)
    args=parser.parse_args()
    if args.freeze:
        if not args.preflight or not args.bundle:parser.error('--freeze requires --preflight and --bundle')
        freeze(args.inputs,args.preflight,args.bundle)
    else:
        if not args.out:parser.error('CPU preparation requires --out')
        prepare(args.inputs,args.out)


if __name__=='__main__':main()
