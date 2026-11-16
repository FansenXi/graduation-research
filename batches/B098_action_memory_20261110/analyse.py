"""Compare action choices within matched frame, model and action-order pairs."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import math
from pathlib import Path
import sys
import tarfile

sys.path.insert(0,str(Path(__file__).resolve().parent))
from probe import matrix_for_sample

GPU='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'

PAIRS = (('legacy','legacy_shared'), ('legacy_shared','dedup'),
         ('state_legacy','state_dedup'), ('state_dedup','state_events'),
         ('state_legacy','state_events'),
         ('no_state_no_history','state_only'), ('no_state_events','state_events'),
         ('no_state_no_history','no_state_events'),
         ('legacy_shared','state_legacy'), ('dedup','state_dedup'),
         ('state_only','state_legacy'), ('state_only','state_events'))
MATCHED = ('sample_id','run','case','frame','order','choices','image_frames','image_sha256',
           'model','revision','weight_sha256','max_new_tokens','decode','preprocess','pair_fingerprint')


def sha(path):
    return sha256(path.read_bytes()).hexdigest()


def event_history_class(history):
    if not history:return 'empty'
    origins={event['origin'] for event in history}
    origins.update(activation['origin'] for event in history for activation in event.get('intent_activations',[]))
    return 'initialization_only' if origins=={'initialization'} else 'contains_policy_submission'


def verified_records(results,bundle,receipt):
    proof=json.loads(receipt.read_text(encoding='utf-8'))
    if (proof.get('status')!='passed' or proof.get('training_performed') is not False
            or proof.get('gpu_uuid')!=GPU or proof.get('container')!='xfs-grad-trajectory169-gpu4-v2'
            or proof.get('lock')!='/desay200T/ct/dev/uid06604/dev/gpu169_4_operator.lock'
            or proof.get('lock_held_during_run') is not True
            or proof.get('bundle_sha256')!=sha(bundle)
            or proof.get('inference',{}).get('results_sha256')!=sha(results)):
        raise ValueError('resource receipt, frozen bundle or result hash mismatch')
    gpu_records=proof.get('inference_gpu',{}).get('records',[])
    if not gpu_records or any(row.get('gpu_uuid')!=GPU for row in gpu_records):
        raise ValueError('missing physical GPU4 attribution')
    before=proof.get('resource_before') or {}
    after=proof.get('resource_after') or {}
    if (before.get('card','').replace(' ','')!='4,'+GPU+',0,0'
            or before.get('compute_processes') or before.get('carla_ports')
            or after.get('compute_processes') or after.get('card','').replace(' ','')!='4,'+GPU+',0,0'):
        raise ValueError('incomplete or conflicting pre/post resource evidence')
    with tarfile.open(bundle,'r:gz') as archive:
        items=archive.getmembers();members={item.name:item for item in items}
        if len(members)!=len(items) or 'manifest.json' not in members:
            raise ValueError('malformed frozen bundle')
        manifest=json.load(archive.extractfile(members['manifest.json']))
        expected_files=manifest['files_sha256']
        if set(members)!=set(expected_files)|{'manifest.json'}:
            raise ValueError('frozen bundle member list mismatch')
        data={}
        for name,expected in expected_files.items():
            item=members[name]
            if not item.isfile() or name.startswith('/') or '..' in Path(name).parts:
                raise ValueError('unsafe frozen bundle member')
            raw=archive.extractfile(item).read()
            if sha256(raw).hexdigest()!=expected:
                raise ValueError(f'frozen file hash mismatch: {name}')
            data[name]=raw
    if (manifest['source_commit']!=proof.get('source_commit') or manifest['device_uuid']!=GPU
            or manifest['container']!=proof['container'] or manifest['training_performed']):
        raise ValueError('frozen source or device mismatch')
    dataset=json.loads(data['input/inputs.json'])
    if dataset['missing'] or dataset['training_performed']:
        raise ValueError('incomplete frozen role inputs')
    for sample in dataset['samples']:
        for image in sample['images']:
            name='input/'+image['path']
            if name not in data or sha256(data[name]).hexdigest()!=image['sha256']:
                raise ValueError('frozen image and sample hash differ')
    matrix=[json.loads(line) for line in data['matrix/matrix.jsonl'].decode('utf-8').splitlines()]
    rebuilt=[row for sample in dataset['samples'] for row in matrix_for_sample(sample)]
    if matrix != rebuilt or len(matrix)!=manifest['queries'] or len(dataset['samples'])!=manifest['samples']:
        raise ValueError('frozen matrix is inconsistent with role inputs')
    inference=proof['inference']
    checkpoint=inference.get('checkpoint_files_sha256',{})
    required={'config.json','configuration_internvl_chat.py','modeling_internvl_chat.py',
              'tokenizer_config.json','vocab.json','merges.txt','model.safetensors'}
    if (not required<=set(checkpoint) or not inference.get('runtime_versions')
            or not {'model_class','tokenizer_class'}<=set(inference.get('loaded_code_sha256',{}))
            or not inference.get('tokenizer_sha256')
            or any(checkpoint.get(name)!=value for name,value in inference['tokenizer_sha256'].items())
            or any(sample['revision']!=inference.get('revision') or sample['weight_sha256']!=inference.get('weight_sha256')
                   for sample in dataset['samples'])
            or checkpoint['model.safetensors']!=inference.get('weight_sha256')):
        raise ValueError('checkpoint, tokenizer or runtime provenance mismatch')
    records=[json.loads(line) for line in results.read_text(encoding='utf-8').splitlines()]
    if len(records)!=len(matrix) or proof['inference']['queries']!=len(matrix):
        raise ValueError('result count differs from frozen matrix')
    for result,expected in zip(records,matrix):
        if any(result.get(key)!=value for key,value in expected.items()):
            raise ValueError('result is not bound to its frozen prompt, image and model metadata')
        identity={key:result[key] for key in ('sample_id','order','choices','image_frames','image_sha256',
                    'model','revision','weight_sha256','max_new_tokens','decode','preprocess')}
        recomputed=sha256(json.dumps(identity,separators=(',',':'),allow_nan=False).encode()).hexdigest()
        if recomputed!=result['pair_fingerprint']:
            raise ValueError('pair fingerprint does not match shared inputs')
        try:
            decoded=json.loads(result['raw_response'])
            parsed=decoded['action'] if set(decoded)=={'action'} and decoded['action'] in result['choices'] else None
        except (ValueError,TypeError,KeyError):
            parsed=None
        if parsed!=result.get('action') or not math.isfinite(result.get('inference_ms',float('nan'))) or result['inference_ms']<0:
            raise ValueError('parsed action or inference time disagrees with raw result')
        expected_match=(result['raw_response']==result['source_original_response']) if result['legacy_prompt_exact'] else None
        if result.get('legacy_answer_matches')!=expected_match:
            raise ValueError('legacy reproduction flag disagrees with raw answers')
    return records


def analyse(results, out, receipt, bundle):
    if out.exists():
        raise FileExistsError('analysis output directory already exists')
    records=verified_records(results,bundle,receipt)
    original_matches={row['sample_id']:row['legacy_answer_matches'] for row in records if row['legacy_prompt_exact']}
    if set(original_matches)!={row['sample_id'] for row in records}:
        raise ValueError('each sample needs one original-order legacy replay')
    groups = defaultdict(dict)
    for row in records:
        key=(row['sample_id'],row['order'])
        family=row['condition_family']
        if family in groups[key]:
            raise ValueError(f'duplicate pair condition {key} {family}')
        groups[key][family]=row
    same_input_groups=defaultdict(list)
    for row in records:
        same_input_groups[(row['pair_fingerprint'],row['prompt_sha256'])].append(row)
    repeated=[items for items in same_input_groups.values() if len(items)>1]
    repeated_disagreements=[{'sample_id':items[0]['sample_id'],'order':items[0]['order'],
        'prompt_sha256':items[0]['prompt_sha256'],
        'outputs':[{'condition':row['condition'],'raw_response':row['raw_response']} for row in items]}
        for items in repeated if len({row['raw_response'] for row in items})>1]
    comparisons=defaultdict(Counter)
    by_source=defaultdict(Counter)
    by_order=defaultdict(Counter)
    by_source_order=defaultdict(Counter)
    by_replay_match=defaultdict(Counter)
    dedup_by_source_order=defaultdict(Counter)
    event_history_strata=defaultdict(Counter)
    transitions=defaultdict(Counter)
    order_patterns=defaultdict(dict)
    legacy_mismatch=[]
    invalid=[]
    differences=[]
    for key, conditions in sorted(groups.items()):
        if len(conditions)!=9:
            raise ValueError(f'incomplete condition set at {key}')
        reference=conditions['legacy']
        for row in conditions.values():
            if any(row[field] != reference[field] for field in MATCHED):
                raise ValueError(f'paired input mismatch at {key}')
            if sha256(row['prompt'].encode('utf-8')).hexdigest() != row['prompt_sha256']:
                raise ValueError(f'prompt hash mismatch at {key}')
            if row['action'] is None:
                invalid.append({'sample_id':key[0],'order':key[1],'condition':row['condition'],
                                'raw_response':row['raw_response']})
        if key[1]==0 and not reference['legacy_answer_matches']:
            legacy_mismatch.append({'sample_id':key[0], 'old_response':reference['source_original_response'],
                                    'replay_response':reference['raw_response'],
                                    'prompt_sha256':reference['prompt_sha256']})
        for before,after in PAIRS:
            left,right=conditions[before],conditions[after]
            name=f'{before}->{after}'
            valid=left['action'] is not None and right['action'] is not None
            changed=valid and left['action']!=right['action']
            bucket=comparisons[name]
            bucket['pairs']+=1;bucket['valid']+=int(valid);bucket['changed']+=int(changed)
            if before in ('legacy_shared','state_legacy') and after in ('dedup','state_dedup'):
                suffix='dedup_changed' if left['dedup_changed'] else 'dedup_unchanged'
                bucket[suffix+'_pairs']+=1;bucket[suffix+'_valid']+=int(valid);bucket[suffix+'_changed']+=int(changed)
            src=f"{name}|{left['run']}/{left['case']}"
            by_source[src]['pairs']+=1;by_source[src]['valid']+=int(valid);by_source[src]['changed']+=int(changed)
            seq=f'{name}|order_{left["order"]}'
            by_order[seq]['pairs']+=1;by_order[seq]['valid']+=int(valid);by_order[seq]['changed']+=int(changed)
            source_seq=f"{name}|{left['run']}/{left['case']}|order_{left['order']}"
            by_source_order[source_seq]['pairs']+=1;by_source_order[source_seq]['valid']+=int(valid)
            by_source_order[source_seq]['changed']+=int(changed)
            stratum='legacy_match' if original_matches[key[0]] else 'legacy_mismatch'
            match_key=f'{name}|{stratum}'
            by_replay_match[match_key]['pairs']+=1;by_replay_match[match_key]['valid']+=int(valid)
            by_replay_match[match_key]['changed']+=int(changed)
            if before in ('legacy_shared','state_legacy') and after in ('dedup','state_dedup') and left['dedup_changed']:
                dedup_by_source_order[source_seq]['pairs']+=1;dedup_by_source_order[source_seq]['valid']+=int(valid)
                dedup_by_source_order[source_seq]['changed']+=int(changed)
            if after in ('state_events','no_state_events'):
                event_key=f'{name}|{event_history_class(right["history"])}'
                event_history_strata[event_key]['pairs']+=1;event_history_strata[event_key]['valid']+=int(valid)
                event_history_strata[event_key]['changed']+=int(changed)
            if changed:
                transitions[name][f"{left['action']}->{right['action']}"]+=1
            order_patterns[(name,key[0])][key[1]]=(changed if valid else None)
            differences.append({'sample_id':key[0], 'order':key[1], 'pair':name,
                'pair_fingerprint':left['pair_fingerprint'], 'before_action':left['action'],
                'after_action':right['action'], 'before_raw':left['raw_response'], 'after_raw':right['raw_response'],
                'before_prompt_sha256':left['prompt_sha256'],'after_prompt_sha256':right['prompt_sha256'],
                'before_prompt_bytes':left['prompt_bytes'],'after_prompt_bytes':right['prompt_bytes'],
                'before_history_count':left['history_count'],'after_history_count':right['history_count'],
                'before_history_kind':left['history_kind'],'after_history_kind':right['history_kind'],
                'dedup_changed':left['dedup_changed'],'valid':valid,'action_changed':changed})
    out.mkdir(parents=True,exist_ok=False)
    with (out/'paired_differences.jsonl').open('x',encoding='utf-8',newline='\n') as stream:
        for row in differences:
            stream.write(json.dumps(row,ensure_ascii=False,allow_nan=False)+'\n')
    original_cases=[row for row in records if row['legacy_prompt_exact']]
    patterns=defaultdict(Counter)
    for (name,sample),values in order_patterns.items():
        if set(values) != set(range(5)):
            raise ValueError(f'missing order at {name} {sample}')
        pattern=''.join('?' if values[i] is None else '1' if values[i] else '0' for i in range(5))
        patterns[name][pattern]+=1
    summary={'status':'passed' if not invalid else 'invalid_outputs_present',
             'paired_sample_orders':len(groups),'source_samples':len({key[0] for key in groups}),
             'source_episodes':len({(r['run'],r['case']) for r in records}),
             'queries':len(records),'pairs':{k:dict(v) for k,v in comparisons.items()},
             'by_source':{k:dict(v) for k,v in by_source.items()},
             'by_order':{k:dict(v) for k,v in by_order.items()},
             'by_source_and_order':{k:dict(v) for k,v in by_source_order.items()},
             'by_original_replay_match':{k:dict(v) for k,v in by_replay_match.items()},
             'dedup_changed_by_source_and_order':{k:dict(v) for k,v in dedup_by_source_order.items()},
             'event_history_strata':{k:dict(v) for k,v in event_history_strata.items()},
             'changed_action_transitions':{k:dict(v) for k,v in transitions.items()},
             'per_sample_order_patterns':{k:dict(v) for k,v in patterns.items()},
             'legacy_original_order':{'attempted':len(original_cases),
                  'same_raw_answer':len(original_cases)-len(legacy_mismatch),
                  'different_raw_answer':len(legacy_mismatch),'mismatches':legacy_mismatch,
                  'tokenizer_original_byte_comparison':'unavailable; hashes not recorded in B096'},
             'same_input_repeats':{'groups':len(repeated),'queries':sum(len(items) for items in repeated),
                                   'disagreement_groups':len(repeated_disagreements),'disagreements':repeated_disagreements},
             'invalid_outputs':invalid,
             'interpretation':'counts are paired observations clustered within source episodes, not independent trajectories',
             'order_coverage':'5 cyclic permutations, 5/20 directed adjacent pairs; not all 120 permutations',
             'history_limit':'dedup changes count, span and tokens; query and event histories differ in format and information',
             'analysis_source_sha256':sha(Path(__file__).resolve()),'results_sha256':sha(results),
             'frozen_bundle_sha256':sha(bundle),'resource_receipt_sha256':sha(receipt),
             'training_performed':False}
    with (out/'summary.json').open('x',encoding='utf-8',newline='\n') as stream:
        stream.write(json.dumps(summary,ensure_ascii=False,indent=2)+'\n')
    print(json.dumps({'status':summary['status'],'queries':len(records),'paired_sample_orders':len(groups),
                      'legacy_mismatches':len(legacy_mismatch),'invalid_outputs':len(invalid)}))
    return summary


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--results',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--receipt',type=Path,required=True)
    parser.add_argument('--bundle',type=Path,required=True)
    args=parser.parse_args()
    analyse(args.results,args.out,args.receipt,args.bundle)


if __name__=='__main__':
    main()
