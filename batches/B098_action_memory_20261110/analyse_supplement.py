"""Verify and summarize the frozen B098 supplemental paired inference."""
import argparse
from collections import Counter,defaultdict
from hashlib import sha256
import io
import json
from pathlib import Path
import statistics
import sys
import tarfile
import tempfile
import xml.etree.ElementTree as ET

BATCH=Path(__file__).resolve().parent
EXPECTED_BUNDLE='8bc35b5e166e8a337c7270537900ac7214ba2cb822e5da88f87bce25bda95249'
GPU='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
CONDITIONS=('empty','init_only','event_no_init','event_with_init','query','query_dedup')
PAIRS=(('empty','init_only'),('empty','event_no_init'),('event_no_init','event_with_init'),
       ('query','query_dedup'),('query_dedup','event_no_init'),('empty','event_with_init'))


def digest(data):return sha256(data).hexdigest()
def file_sha(path):
    h=sha256()
    with path.open('rb') as stream:
        for block in iter(lambda:stream.read(8<<20),b''):h.update(block)
    return h.hexdigest()


def read_archive(data):
    with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as archive:
        members=archive.getmembers();named={item.name:item for item in members}
        if len(members)!=len(named) or 'manifest.json' not in named:raise ValueError('invalid archive members')
        manifest=json.load(archive.extractfile(named['manifest.json']))
        if set(named)!=set(manifest['files_sha256'])|{'manifest.json'}:raise ValueError('archive manifest mismatch')
        files={}
        for name,expected in manifest['files_sha256'].items():
            path=Path(name);member=named[name]
            if path.is_absolute() or '..' in path.parts or not member.isfile():raise ValueError('unsafe archive member')
            raw=archive.extractfile(member).read()
            if digest(raw)!=expected:raise ValueError('archive bytes differ from manifest')
            files[name]=raw
    return manifest,files


def json_file(path):return json.loads(path.read_text(encoding='utf-8'))


def verify_files(run,receipt):
    required={'cross_process.json','device/cleanup_status.json','device/container_devices.json',
              'device/lock_after.json','device/lock_snapshot.txt','device/resource_before.json'}
    for process in ('A','B'):
        required|={f'process_{process}/{name}' for name in ('environment.json','first_logits.bin','gpu_verified.json',
                   'hook_equivalence.json','ready.json','receipt.json','results.jsonl','starting.json')}
        required|={f'device/worker_{process}_{name}' for name in ('attribution.json','docker_top.txt',
                   'nvidia_smi.xml','proc_stat.txt','proc_status.txt','resource_start.json','monitor.jsonl','cleanup.json')}
        required.add(f'device/resource_after_{process}.json')
    required.add('process_B/matrix_mode.json')
    files=receipt.get('files_sha256',{})
    if not required<=set(files):raise ValueError('run receipt lacks required evidence')
    for name,expected in files.items():
        relative=Path(name);target=(run/relative).resolve()
        if relative.is_absolute() or '..' in relative.parts or not target.is_relative_to(run.resolve()) or not target.is_file():
            raise ValueError('unsafe or missing result file')
        if file_sha(target)!=expected:raise ValueError('result file hash mismatch: '+name)
    return len(files)


def verify_device(run,receipt,require_idle,require_worker_only):
    if receipt['gpu_uuid']!=GPU or receipt['container']!='xfs-grad-trajectory169-gpu4-v2':
        raise ValueError('wrong GPU or container')
    device=run/'device';before=json_file(device/'resource_before.json');require_idle(before,GPU)
    requests=json_file(device/'container_devices.json')
    if [item for request in requests for item in (request.get('DeviceIDs') or [])]!=[GPU]:
        raise ValueError('container GPU binding differs')
    if 'FLOCK' not in (device/'lock_snapshot.txt').read_text(encoding='utf-8'):
        raise ValueError('held operator-lock snapshot missing')
    if json_file(device/'lock_after.json')['status']!='released_and_reacquired_for_check':
        raise ValueError('operator lock release not verified')
    if json_file(device/'cleanup_status.json')['status']!='clear':raise ValueError('cleanup incomplete')
    proofs=[]
    for process in ('A','B'):
        output=run/('process_'+process);ready=json_file(output/'ready.json')
        if ready!=json_file(output/'starting.json'):raise ValueError('worker initial identity changed')
        proof=json_file(device/f'worker_{process}_attribution.json')
        if proof!=json_file(output/'gpu_verified.json') or proof not in receipt['workers']:
            raise ValueError('worker attribution is not bound to receipt')
        if (proof['process']!=process or proof['gpu_uuid']!=GPU or proof['container_pid']!=ready['container_pid']
                or proof['start_ticks']!=ready['start_ticks']):raise ValueError('worker identity mismatch')
        top=(device/f'worker_{process}_docker_top.txt').read_text(encoding='utf-8')
        entries=[line.strip().split(maxsplit=1) for line in top.splitlines()[1:]]
        matching=[entry for entry in entries if len(entry)==2 and entry[0]==str(proof['host_pid'])
                  and '/supplement_worker.py' in entry[1] and f'--process {process}' in entry[1]
                  and receipt['run_id'] in entry[1]]
        if len(matching)!=1:raise ValueError('docker process evidence mismatch')
        xml=ET.parse(device/f'worker_{process}_nvidia_smi.xml').getroot();gpus=xml.findall('gpu')
        if len(gpus)!=1 or gpus[0].findtext('uuid')!=GPU:raise ValueError('raw NVML GPU evidence mismatch')
        pids=[int(item.findtext('pid','-1')) for item in gpus[0].findall('./processes/process_info')]
        if pids!=[proof['host_pid']]:raise ValueError('raw NVML worker PID mismatch')
        status=(device/f'worker_{process}_proc_status.txt').read_text(encoding='utf-8')
        nspid=next((line.split()[1:] for line in status.splitlines() if line.startswith('NSpid:')),[])
        stat=(device/f'worker_{process}_proc_stat.txt').read_text(encoding='utf-8')
        ticks=int(stat[stat.rfind(')')+2:].split()[19])
        if not nspid or int(nspid[-1])!=ready['container_pid'] or ticks!=ready['start_ticks']:
            raise ValueError('raw process namespace or start ticks mismatch')
        require_worker_only(json_file(device/f'worker_{process}_resource_start.json'),GPU,proof['host_pid'])
        for line in (device/f'worker_{process}_monitor.jsonl').read_text(encoding='utf-8').splitlines():
            state=json.loads(line);fields=[item.strip() for item in state['card'].split(',')]
            if len(fields)!=4 or fields[:2]!=['4',GPU] or state['carla_ports']:
                raise ValueError('resource monitor reports wrong GPU or occupied CARLA port')
            for item in state['compute_processes']:
                parts=[value.strip() for value in item.split(',')]
                if len(parts)<2 or parts[:2]!=[GPU,str(proof['host_pid'])]:
                    raise ValueError('resource monitor reports another compute process')
        if json_file(device/f'worker_{process}_cleanup.json')['status']!='gone':raise ValueError('worker cleanup missing')
        after=json_file(device/f'resource_after_{process}.json')
        if after['status']!='clear':raise ValueError('worker GPU cleanup incomplete')
        require_idle(after['resource_state'],GPU);proofs.append(proof)
    cleanup=json_file(device/'cleanup_status.json');require_idle(cleanup['resource_state'],GPU)
    if proofs[0]['host_pid']==proofs[1]['host_pid'] or proofs[0]['container_pid']==proofs[1]['container_pid']:
        raise ValueError('workers were not independent processes')
    return proofs


def _numbers(values):
    if not values:return {'count':0,'min':None,'median':None,'max':None}
    return {'count':len(values),'min':min(values),'median':statistics.median(values),'max':max(values)}


def _counts(items):
    changed=[item for item in items if item['input_changed']]
    noop=[item for item in items if not item['input_changed']]
    return {'pairs':len(items),'input_changed_pairs':len(changed),'empty_intervention_pairs':len(noop),
            'action_changes':sum(item['action_changed'] for item in items),
            'action_changes_when_input_changed':sum(item['action_changed'] for item in changed),
            'action_changes_when_input_unchanged':sum(item['action_changed'] for item in noop),
            'distinct_times_with_change':len({item['sample_id'] for item in changed if item['action_changed']})}


def _breakdown(items,key):
    groups=defaultdict(list)
    for item in items:groups[str(item[key])].append(item)
    return {name:_counts(values) for name,values in sorted(groups.items())}


def summarize_matrix(rows):
    table={};samples=set()
    for row in rows:
        if row['kind']!='matrix':raise ValueError('non-matrix record in paired summary')
        key=(row['sample_id'],row['order'],row['state_present'],row['condition'])
        if key in table:raise ValueError('duplicate matrix key')
        table[key]=row;samples.add(row['sample_id'])
    expected={(sample,order,state,condition) for sample in samples for order in range(5)
              for state in (False,True) for condition in CONDITIONS}
    if set(table)!=expected:raise ValueError('incomplete paired matrix')
    history_pairs=[];state_pairs=[]
    def pair(left,right,comparison,dimension):
        token_a=left['token_capture'];token_b=right['token_capture']
        token_delta=(len(token_b['input_ids'][0])-len(token_a['input_ids'][0])
                     if token_a is not None and token_b is not None else None)
        return {'sample_id':left['sample_id'],'source':left['run']+'/'+left['case'],'frame':left['frame'],
                'order':left['order'],'state_present':left['state_present'],'comparison':comparison,'dimension':dimension,
                'input_changed':left['prompt_sha256']!=right['prompt_sha256'],
                'history_changed':left['history']!=right['history'],'left_action':left['action'],
                'right_action':right['action'],'action_changed':left['action']!=right['action'],
                'left_history_length':len(left['history']),'right_history_length':len(right['history']),
                'prompt_byte_delta':right['prompt_bytes']-left['prompt_bytes'],'input_token_delta':token_delta}
    for sample in sorted(samples):
        for order in range(5):
            for state in (False,True):
                for left,right in PAIRS:
                    a=table[(sample,order,state,left)];b=table[(sample,order,state,right)]
                    item=pair(a,b,left+'->'+right,'history')
                    if item['input_changed']!=item['history_changed']:
                        raise ValueError('history pair changes unexpected prompt content')
                    history_pairs.append(item)
            for condition in CONDITIONS:
                a=table[(sample,order,False,condition)];b=table[(sample,order,True,condition)]
                item=pair(a,b,condition,'state')
                if not item['input_changed'] or item['history_changed']:raise ValueError('state pair mismatch')
                state_pairs.append(item)
    def group(items,comparison):
        selected=[item for item in items if item['comparison']==comparison]
        changed=[item for item in selected if item['input_changed']]
        transitions=Counter(item['left_action']+'->'+item['right_action'] for item in changed if item['action_changed'])
        return {'overall':_counts(selected),'by_state':_breakdown(selected,'state_present'),
                'by_source':_breakdown(selected,'source'),'by_order':_breakdown(selected,'order'),
                'action_transitions':dict(sorted(transitions.items())),
                'prompt_byte_delta_changed':_numbers([item['prompt_byte_delta'] for item in changed]),
                'input_token_delta_changed':_numbers([item['input_token_delta'] for item in changed if item['input_token_delta'] is not None])}
    histories={left+'->'+right:group(history_pairs,left+'->'+right) for left,right in PAIRS}
    states={condition:group(state_pairs,condition) for condition in CONDITIONS}
    distributions=defaultdict(Counter);identical=defaultdict(list);order_groups=defaultdict(list)
    for row in rows:
        distributions[(row['state_present'],row['order'])][row['action']]+=1
        identical[(row['sample_id'],row['order'],row['prompt_sha256'],row['pixel_tensor']['sha256'])].append(row)
        order_groups[(row['sample_id'],row['state_present'],row['condition'])].append(row)
    duplicates=[items for items in identical.values() if len(items)>1]
    inconsistent=[items for items in duplicates if len({row['raw_response'] for row in items})>1]
    order_sensitivity=[]
    for (sample,state,condition),items in sorted(order_groups.items()):
        if len(items)!=5 or {item['order'] for item in items}!=set(range(5)):
            raise ValueError('candidate order group incomplete')
        order_sensitivity.append({'sample_id':sample,'state_present':state,'condition':condition,
                                  'source':items[0]['run']+'/'+items[0]['case'],
                                  'order_changes_action':len({item['action'] for item in items})>1})
    def order_counts(items):return {'groups':len(items),'groups_with_action_change':sum(item['order_changes_action'] for item in items)}
    def order_breakdown(key):
        groups=defaultdict(list)
        for item in order_sensitivity:groups[str(item[key])].append(item)
        return {name:order_counts(values) for name,values in sorted(groups.items())}
    summary={'samples':len(samples),'matrix_queries':len(rows),
             'history_comparisons':histories,'state_comparisons':states,
             'action_distribution_by_state_order':{('with_state' if state else 'without_state')+'/'+str(order):dict(sorted(counts.items()))
                                                    for (state,order),counts in sorted(distributions.items())},
             'action_distribution_overall':dict(sorted(Counter(row['action'] for row in rows).items())),
             'candidate_order_sensitivity':{'overall':order_counts(order_sensitivity),
                  'by_state':order_breakdown('state_present'),'by_condition':order_breakdown('condition'),
                  'by_source':order_breakdown('source')},
             'identical_input_groups':{'groups':len(duplicates),'queries':sum(map(len,duplicates)),
                                       'groups_with_different_raw_responses':len(inconsistent)}}
    return summary,history_pairs,state_pairs


def summarize_repeats(rows,old_answers):
    groups=defaultdict(list)
    for row in rows:
        if row['kind']!='repeat':raise ValueError('unexpected repeat kind')
        groups[row['sample_id']].append(row)
    if set(groups)!=set(old_answers) or any(len(items)!=30 for items in groups.values()):
        raise ValueError('repeat samples or counts differ from five old mismatches')
    result={}
    for sample,items in sorted(groups.items()):
        old=old_answers[sample];by_process={};by_hook={}
        for process in ('A','B'):
            selected=[row for row in items if row['process']==process]
            by_process[process]={'queries':len(selected),'raw_responses':dict(Counter(row['raw_response'] for row in selected)),
                                 'distinct_pixel_tensor_sha256':len({row['pixel_tensor']['sha256'] for row in selected})}
        for mode in ('no_hook','io_hook','full_hook'):
            selected=[row for row in items if row['hook_mode']==mode]
            by_hook[mode]={'queries':len(selected),'raw_responses':dict(Counter(row['raw_response'] for row in selected)),
                           'token_capture_count':sum(row['token_capture'] is not None for row in selected)}
        full=[row for row in items if row['hook_mode']=='full_hook']
        result[sample]={'old_response':old['old_response'],'previous_replay_response':old['replay_response'],
                        'queries':len(items),'matches_old':sum(row['raw_response']==old['old_response'] for row in items),
                        'matches_previous_replay':sum(row['raw_response']==old['replay_response'] for row in items),
                        'distinct_first_logit_hashes_full_hook':len({row['first_logits']['sha256'] for row in full}),
                        'by_process':by_process,'by_hook':by_hook}
    return result


def write_json(path,value):
    with path.open('x',encoding='utf-8',newline='\n') as stream:
        json.dump(value,stream,ensure_ascii=False,sort_keys=True,indent=2,allow_nan=False);stream.write('\n')


def analyse(bundle,run,out):
    bundle=bundle.resolve();run=run.resolve();out=out.resolve();work=(BATCH/'work').resolve()
    if not out.is_relative_to(work) or out.exists():raise ValueError('output must be a new B098 work directory')
    if file_sha(bundle)!=EXPECTED_BUNDLE:raise ValueError('unexpected frozen execution bundle')
    manifest,files=read_archive(bundle.read_bytes())
    if manifest['schema']!='b098.supplement_execution.v1' or manifest['total_queries']!=4230:
        raise ValueError('wrong execution bundle manifest')
    receipt=json_file(run/'receipt.json')
    if (receipt['status']!='passed' or receipt['bundle_sha256']!=EXPECTED_BUNDLE
            or receipt['source_commit']!=manifest['source_commit'] or receipt['training_performed'] is not False):
        raise ValueError('run receipt differs from frozen bundle')
    verified_count=verify_files(run,receipt)
    with tempfile.TemporaryDirectory(dir=work) as directory:
        root=Path(directory)
        for name,data in files.items():
            if name.startswith('source/'):
                target=(root/name).resolve()
                if not target.is_relative_to(root.resolve()):raise ValueError('unsafe frozen source')
                target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(data)
        batch=root/'source/batches/B098_action_memory_20261110';sys.path[:0]=[str(batch),str(root/'source/src')]
        from supplement import REPEATS
        from supplement_launch import require_idle,require_worker_only
        from supplement_runner import validate_prepared_bundle
        from supplement_trace import make_repeat_schedule,verify_worker_output
        original=root/'prepared.tar.gz';original.write_bytes(files['prepared/supplement_cpu_v1.tar.gz'])
        _,prepared,samples,matrix,old_schedule=validate_prepared_bundle(original)
        schedule=json.loads(files['prepared/repeat_schedule_v2.json'])
        if schedule!=make_repeat_schedule(old_schedule,REPEATS) or len(matrix)!=4080:
            raise ValueError('frozen schedule or matrix changed')
        if digest(files['prepared/repeat_schedule_v2.json'])!=manifest['repeat_schedule_sha256']:
            raise ValueError('repeat schedule hash mismatch')
        proofs=verify_device(run,receipt,require_idle,require_worker_only)
        verified=[]
        for process in ('A','B'):
            folder=run/('process_'+process);identity=json_file(folder/'ready.json')
            verified.append(verify_worker_output(folder,identity,schedule,matrix,REPEATS))
        environment=json_file(run/'process_B/environment.json')
        if (environment['revision']!=samples[0]['revision'] or environment['weight_sha256']!=samples[0]['weight_sha256']
                or environment['preprocessing']!=json.loads(files['prepared/preprocessing_v1.json'])
                or not environment['tokenizer_files_sha256']):
            raise ValueError('actual model resources or preprocessing differ')
        old_answers=json.loads(prepared['audit/old_answers.json'])
        results_a=[json.loads(line) for line in (run/'process_A/results.jsonl').read_text(encoding='utf-8').splitlines()]
        results_b=[json.loads(line) for line in (run/'process_B/results.jsonl').read_text(encoding='utf-8').splitlines()]
        matrix_rows=[row for row in results_b if row['kind']=='matrix']
        repeat_rows=results_a+[row for row in results_b if row['kind']=='repeat']
        summary,history_pairs,state_pairs=summarize_matrix(matrix_rows)
        summary.update(repeats=summarize_repeats(repeat_rows,old_answers),run_id=receipt['run_id'],
                       bundle_sha256=EXPECTED_BUNDLE,source_commit=manifest['source_commit'],
                       analysis_source_sha256=file_sha(Path(__file__)),
                       result_receipt_sha256=file_sha(run/'receipt.json'),verified_files=verified_count,
                       workers=proofs,worker_verification=verified,matrix_hook_mode=json_file(run/'process_B/matrix_mode.json')['decision']['hook_mode'],
                       scope={'source_episodes':4,'independent_scenes':1,'historical_input_times':68,
                              'candidate_orders_per_time':5,'manual_correctness_labels':False,
                              'historical_token_tensor_logits_available':False,'training_performed':False})
    out.mkdir(parents=True,exist_ok=False)
    write_json(out/'summary.json',summary)
    for name,values in (('history_pairs.jsonl',history_pairs),('state_pairs.jsonl',state_pairs)):
        with (out/name).open('x',encoding='utf-8',newline='\n') as stream:
            for item in values:stream.write(json.dumps(item,ensure_ascii=False,allow_nan=False)+'\n')
    print(json.dumps({'status':'passed','summary':str(out/'summary.json'),'summary_sha256':file_sha(out/'summary.json'),
                      'history_pairs':len(history_pairs),'state_pairs':len(state_pairs)}))


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--bundle',type=Path,required=True)
    parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();analyse(args.bundle,args.run,args.out)


if __name__=='__main__':main()
