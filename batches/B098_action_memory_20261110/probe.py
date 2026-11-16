"""Prepare and run paired frozen-model prompts on causal B096 role inputs."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import importlib.metadata
import inspect
import os
from pathlib import Path
import sys
import time
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'src'))
from trajectory_game.role_vision_adapter import _build_prompt, _finite_allowed
from trajectory_game.role_model_adapter import _choice_logits_processor

RULE = ('Repeating the same side step maintains its target, including after arrival. '
        'You may choose a different action using the new images.')
STATE_LABEL = 'Your current action and execution state: '
QUERY_LABEL = 'Your recent decisions: '
EVENT_LABEL = 'Your recently active actions: '
OPTION_MARKER = 'Choose your next action from these options:\n'
CONDITIONS = ('legacy', 'legacy_shared', 'dedup', 'no_state_no_history', 'state_only',
              'state_legacy', 'state_dedup', 'no_state_events', 'state_events')
DESIRED = {'PROCEED', 'STOP', 'RETREAT', 'SIDE_LEFT', 'SIDE_RIGHT'}
MODEL_INPUT_FIELDS = ('sample_id','run','case','frame','images','choices','physics_step_s','attention_lag_frames',
                      'history_frames','stride_frames','visible_history',
                      'own_action_state','executed_history','model','revision','weight_sha256','max_new_tokens')
STATE_FIELDS = ('actor_id','frame','time_s','action','active_intent_id','proposed_frame','activated_frame',
    'elapsed_s','status','motion_phase','speed_mps','goal_ref','distance_to_goal_m','goal_radius_m','arrived',
    'applied_intent_id','origin','goal_owner_actor_id','active_first_control_readback_frame','active_first_motion_feedback_frame','pending_intents')
EVENT_FIELDS = ('actor_id','action','goal_ref','desired_speed_mps','intent_ids','proposed_frame','activated_frame',
    'activated_s','duration_s','status','origin','goal_owner_actor_id','intent_activations','first_control_readback_frame',
    'first_motion_feedback_frame','ended_frame','ended_s','end_status')
PENDING_FIELDS = ('actor_id','intent_id','action','proposed_frame','eligible_frame','remaining_s')
ACTIVATION_FIELDS = ('intent_id','origin','proposed_frame','activated_frame','first_control_readback_frame','first_motion_feedback_frame')


def compact(data):
    return json.dumps(data, separators=(',', ':'), allow_nan=False)


def sha(data):
    return sha256(data if isinstance(data, bytes) else data.encode('utf-8')).hexdigest()


def file_sha(path):
    digest = sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024*1024), b''):
            digest.update(block)
    return digest.hexdigest()


def deduplicate(history):
    """Keep the latest frame in each consecutive run of the same query action."""
    result = []
    for item in history:
        if result and result[-1]['action'] == item['action']:
            result[-1] = item
        else:
            result.append(item)
    return result


def model_input(sample):
    """Copy only pre-decision role-local fields; audit and source answers stay outside prompts."""
    safe={key:sample[key] for key in MODEL_INPUT_FIELDS}
    safe['images']=[{key:image[key] for key in ('frame','native_frame','sha256','path')} for image in safe['images']]
    safe['visible_history']=[{key:item[key] for key in ('frame','action')} for item in safe['visible_history']]
    own={key:safe['own_action_state'][key] for key in STATE_FIELDS if key in safe['own_action_state']}
    if 'pending_intents' in own:
        own['pending_intents']=[{key:item[key] for key in PENDING_FIELDS} for item in own['pending_intents']]
    safe['own_action_state']=own
    events=[]
    for source in safe['executed_history']:
        event={key:source[key] for key in EVENT_FIELDS if key in source}
        if 'intent_activations' in event:
            event['intent_activations']=[{key:item[key] for key in ACTIVATION_FIELDS} for item in event['intent_activations']]
        events.append(event)
    safe['executed_history']=events
    return safe


def valid_activation(origin, proposed_frame, activated_frame):
    if origin == 'initialization':
        return proposed_frame == 0 and activated_frame == 0
    return origin == 'policy_submission' and 0 <= proposed_frame < activated_frame


def with_state(prompt, state):
    marker = EVENT_LABEL if EVENT_LABEL in prompt else QUERY_LABEL
    if prompt.count(marker) != 1:
        raise ValueError('cannot identify unique history field')
    return prompt.replace(marker, STATE_LABEL + compact(state) + '\n' + marker, 1)


def matrix_for_sample(sample):
    original_prompt=sample['original_prompt']
    original_prompt_sha256=sample['original_prompt_sha256']
    original_response=sample['original_response']
    sample=model_input(sample)
    original = sample['choices']
    if len(original) != 5 or set(original) != DESIRED:
        raise ValueError('sample does not have five distinct actions')
    cutoff=sample['frame']-sample['attention_lag_frames']
    if any(i['frame'] > cutoff or i['frame'] < cutoff-sample['history_frames']
           or (cutoff-i['frame'])%sample['stride_frames'] for i in sample['images']):
        raise ValueError('future or misaligned image')
    if any(i['frame'] >= sample['frame'] for i in sample['visible_history']):
        raise ValueError('future or current query in visible history')
    if (sample['own_action_state']['frame'] != sample['frame']
            or any(e['ended_frame'] is None or e['ended_frame'] > sample['frame']
                   for e in sample['executed_history'])):
        raise ValueError('noncausal action state or history')
    state=sample['own_action_state'];actor=state['actor_id']
    if (actor!='ped_01' or state.get('goal_owner_actor_id') not in (None,actor)
            or not valid_activation(state['origin'],state['proposed_frame'],state['activated_frame'])
            or state['activated_frame']>sample['frame']):
        raise ValueError('foreign or noncausal current state')
    readback=state.get('active_first_control_readback_frame')
    feedback=state.get('active_first_motion_feedback_frame')
    if ((readback is None)!=(feedback is None)
            or (readback is not None and not state['activated_frame']<=readback<=feedback<=sample['frame'])):
        raise ValueError('noncausal current control feedback')
    for pending in state['pending_intents']:
        if (pending['actor_id']!=actor or pending['proposed_frame']>=sample['frame']
                or pending['eligible_frame']<=sample['frame']):
            raise ValueError('foreign or noncausal pending intent')
    for event in sample['executed_history']:
        if (event['actor_id']!=actor or event.get('goal_owner_actor_id') not in (None,actor)
                or not valid_activation(event['origin'],event['proposed_frame'],event['activated_frame'])
                or not event['activated_frame']<=event['ended_frame']<=sample['frame']):
            raise ValueError('foreign or noncausal completed event')
        first=event.get('first_control_readback_frame');first_feedback=event.get('first_motion_feedback_frame')
        if ((first is None)!=(first_feedback is None)
                or (first is not None and not event['activated_frame']<=first<=first_feedback<=event['ended_frame'])):
            raise ValueError('noncausal event control feedback')
        for activation in event.get('intent_activations',[]):
            start=activation['activated_frame'];end=event['ended_frame']
            readback=activation['first_control_readback_frame'];feedback=activation['first_motion_feedback_frame']
            if (not valid_activation(activation['origin'],activation['proposed_frame'],start) or start>end
                    or (readback is not None and not start<=readback<=end)
                    or ((readback is None)!=(feedback is None))
                    or (feedback is not None and not readback<=feedback<=end)):
                raise ValueError('noncausal activation or own control feedback')
    frames = [(i['frame'], i['native_frame'], None) for i in sample['images']]
    history = sample['visible_history']
    reduced = deduplicate(history)
    all_rows = []
    positions = Counter()
    for order in range(5):
        actions = original[order:] + original[:order]
        for position, action in enumerate(actions):
            positions[(action, position)] += 1
        request = SimpleNamespace(frame=sample['frame'], candidates=[SimpleNamespace(action=a) for a in actions],
                action_contract={'physics_step_s':sample['physics_step_s']}, recent_choices=history)
        old, _ = _build_prompt(request, frames, 'recent')
        if order == 0 and (old != original_prompt or sha(old) != original_prompt_sha256):
            raise ValueError('original prompt is not exactly reproducible')
        if old.count(OPTION_MARKER) != 1:
            raise ValueError('old prompt option marker is not unique')
        shared = old.replace(OPTION_MARKER, RULE+'\n'+OPTION_MARKER, 1)
        old_line = QUERY_LABEL + compact(history)
        reduced_line = QUERY_LABEL + compact(reduced)
        empty_line = QUERY_LABEL + '[]'
        event_line = EVENT_LABEL + compact(sample['executed_history'])
        if shared.count(old_line+'\n') != 1:
            raise ValueError('visible history does not match original prompt')
        dedup = shared.replace(old_line+'\n', reduced_line+'\n', 1)
        empty = shared.replace(old_line+'\n', empty_line+'\n', 1)
        events = shared.replace(old_line+'\n', event_line+'\n', 1)
        state = sample['own_action_state']
        prompts = {'legacy':old, 'legacy_shared':shared, 'dedup':dedup,
                   'no_state_no_history':empty, 'state_only':with_state(empty,state),
                   'state_legacy':with_state(shared,state), 'state_dedup':with_state(dedup,state),
                   'no_state_events':events, 'state_events':with_state(events,state)}
        for left, right in (('legacy_shared','state_legacy'), ('dedup','state_dedup'),
                            ('no_state_no_history','state_only'), ('no_state_events','state_events')):
            if prompts[right] != with_state(prompts[left], state):
                raise ValueError('state pair changes more than the current state field')
        if dedup != shared.replace(old_line+'\n', reduced_line+'\n', 1):
            raise ValueError('dedup pair changes other prompt text')
        common = {'sample_id':sample['sample_id'], 'run':sample['run'], 'case':sample['case'],
                  'frame':sample['frame'], 'order':order, 'choices':actions,
                  'image_frames':[i['frame'] for i in sample['images']],
                  'image_sha256':[i['sha256'] for i in sample['images']],
                  'model':sample['model'], 'revision':sample['revision'],
                  'weight_sha256':sample['weight_sha256'], 'max_new_tokens':sample['max_new_tokens'],
                  'decode':{'do_sample':False,'grammar':'finite_json_actions.v1'},
                  'preprocess':'RGB 448x448 bicubic, ImageNet mean/std, bfloat16',
                  'source_original_response':original_response,
                  'source_original_prompt_sha256':original_prompt_sha256}
        common['pair_fingerprint'] = sha(compact({k:common[k] for k in
            ('sample_id','order','choices','image_frames','image_sha256','model','revision','weight_sha256','max_new_tokens','decode','preprocess')}))
        for condition in CONDITIONS:
            prompt = prompts[condition]
            if condition in ('legacy','legacy_shared','state_legacy'):
                used = history
            elif condition in ('dedup','state_dedup'):
                used = reduced
            elif condition in ('no_state_events','state_events'):
                used = sample['executed_history']
            else:
                used = []
            label = ('legacy_exact' if order == 0 else 'legacy_order_counterfactual') if condition == 'legacy' else condition
            all_rows.append(dict(common, condition=label, condition_family=condition,
                prompt=prompt, prompt_sha256=sha(prompt), prompt_bytes=len(prompt.encode('utf-8')),
                state_present=condition in ('state_only','state_legacy','state_dedup','state_events'),
                history_kind=('executed_events' if condition in ('state_events','no_state_events') else 'visible_queries'),
                history=used, history_count=len(used), dedup_changed=history != reduced,
                original_order=order == 0, legacy_prompt_exact=condition == 'legacy' and order == 0))
    if any(positions[(action, position)] != 1 for action in original for position in range(5)):
        raise ValueError('cyclic option position imbalance')
    return all_rows


def prepare(inputs, out):
    dataset = json.loads(inputs.read_text(encoding='utf-8'))
    samples = dataset['samples']
    if len({s['sample_id'] for s in samples}) != len(samples):
        raise ValueError('duplicate sample id')
    if len({(s['model'],s['revision'],s['weight_sha256'],s['max_new_tokens']) for s in samples}) != 1:
        raise ValueError('model, revision, weight or decoding settings differ')
    counts = Counter()
    failures = []
    out.mkdir(parents=True, exist_ok=True)
    output = out/'matrix.jsonl'
    with output.open('w', encoding='utf-8', newline='\n') as stream:
        for sample in samples:
            try:
                for image in sample['images']:
                    path = (inputs.parent/image['path']).resolve()
                    if not path.is_relative_to(inputs.parent.resolve()) or not path.is_file() or sha(path.read_bytes()) != image['sha256']:
                        raise ValueError('missing, unsafe or mismatched image')
                records = matrix_for_sample(sample)
                if len(records) != 45:
                    raise ValueError('incomplete 9 x 5 matrix')
                for record in records:
                    stream.write(json.dumps(record,ensure_ascii=False,allow_nan=False)+'\n')
                counts['samples'] += 1
                counts['queries'] += len(records)
                counts['dedup_changed_samples' if records[0]['dedup_changed'] else 'dedup_unchanged_samples'] += 1
                counts[f"source:{sample['run']}/{sample['case']}"] += 1
            except (KeyError,ValueError,OSError) as error:
                failures.append({'sample_id':sample.get('sample_id'),'reason':str(error)})
    summary = {'status':'passed' if not failures and not dataset['missing'] else 'incomplete',
               'counts':dict(counts),'source_missing':dataset['missing'],'matrix_missing':failures,
               'candidate_queries':dataset['candidate_queries'],'matrix_sha256':sha(output.read_bytes()),
               'order_coverage':'five cyclic orders; all five positions, 5 of 20 directed adjacent pairs',
               'tokenizer_comparison':'B096 did not record tokenizer byte hashes', 'training_performed':False}
    (out/'prepare.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(summary,ensure_ascii=False))
    return summary


def infer(inputs, matrix, out, checkpoint, slot_id):
    if not slot_id or os.environ.get('B098_GPU_LOCK_HELD') != 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487':
        raise RuntimeError('a centrally scheduled GPU4 slot and held operator lock are required')
    import numpy as np
    from PIL import Image
    import torch
    from transformers import AutoModel, AutoTokenizer
    dataset = json.loads(inputs.read_text(encoding='utf-8'))
    samples = {s['sample_id']:s for s in dataset['samples']}
    records = [json.loads(line) for line in matrix.read_text(encoding='utf-8').splitlines()]
    if len(records) != len(samples)*45 or any(r['sample_id'] not in samples for r in records):
        raise ValueError('matrix does not cover every sample')
    expected_records = [row for sample in dataset['samples'] for row in matrix_for_sample(sample)]
    if records != expected_records:
        raise ValueError('matrix differs from the causal, paired prompt reconstruction')
    expected = {(s['revision'],s['weight_sha256']) for s in samples.values()}
    if len(expected) != 1:
        raise ValueError('inconsistent model identity')
    revision, weight = next(iter(expected))
    if checkpoint.name != revision or file_sha(checkpoint/'model.safetensors') != weight:
        raise ValueError('checkpoint revision or weight hash mismatch')
    checkpoint_files = {p.relative_to(checkpoint).as_posix():(weight if p.name=='model.safetensors' else file_sha(p))
                        for p in sorted(checkpoint.rglob('*')) if p.is_file()}
    tokenizer_files = {name:value for name,value in checkpoint_files.items()
                       if Path(name).name.startswith('tokenizer') or Path(name).name in ('vocab.json','merges.txt','special_tokens_map.json','added_tokens.json')}
    if not tokenizer_files:
        raise ValueError('tokenizer files missing')
    if torch.cuda.device_count() != 1:
        raise RuntimeError('the inference container must expose exactly one GPU')
    model = AutoModel.from_pretrained(str(checkpoint),torch_dtype=torch.bfloat16,low_cpu_mem_usage=True,
                                      use_flash_attn=False,trust_remote_code=True,local_files_only=True).eval().cuda()
    tokenizer = AutoTokenizer.from_pretrained(str(checkpoint),trust_remote_code=True,use_fast=False,local_files_only=True)
    loaded_code={}
    for label,instance in (('model_class',model),('tokenizer_class',tokenizer)):
        location=inspect.getsourcefile(type(instance))
        if not location or not Path(location).is_file():
            raise ValueError(f'cannot identify loaded {label} source')
        loaded_code[label]={'path':str(location),'sha256':file_sha(Path(location)),
                            'class':type(instance).__module__+'.'+type(instance).__name__}
    prefix=type(model).__module__.rsplit('.',1)[0]+'.'
    for name,module in list(sys.modules.items()):
        location=getattr(module,'__file__',None)
        if name.startswith(prefix) and location and Path(location).is_file():
            local_name=Path(location).name
            actual=file_sha(Path(location))
            if local_name in checkpoint_files and checkpoint_files[local_name]!=actual:
                raise ValueError(f'loaded model code differs from pinned snapshot: {name}')
            loaded_code[name]={'path':str(location),'sha256':actual}
    if checkpoint_files.get(Path(loaded_code['model_class']['path']).name)!=loaded_code['model_class']['sha256']:
        raise ValueError('loaded model class is not the pinned snapshot code')
    mean=torch.tensor((.485,.456,.406),device='cuda',dtype=torch.bfloat16)[:,None,None]
    std=torch.tensor((.229,.224,.225),device='cuda',dtype=torch.bfloat16)[:,None,None]
    out.mkdir(parents=True,exist_ok=True)
    started=time.time()
    with (out/'results.jsonl').open('x',encoding='utf-8',newline='\n') as stream:
        cached_sample = None
        pixels = None
        for index, record in enumerate(records):
            sample=model_input(samples[record['sample_id']])
            if cached_sample != sample['sample_id']:
                tensors=[]
                for image in sample['images']:
                    path=(inputs.parent/image['path']).resolve()
                    if not path.is_relative_to(inputs.parent.resolve()) or sha(path.read_bytes()) != image['sha256']:
                        raise ValueError('image changed after matrix preparation')
                    array=np.asarray(Image.open(path).convert('RGB').resize((448,448),Image.Resampling.BICUBIC)).copy()
                    tensor=torch.from_numpy(array).permute(2,0,1).cuda().to(torch.bfloat16)/255.
                    tensors.append((tensor-mean)/std)
                pixels=torch.stack(tensors)
                cached_sample=sample['sample_id']
            if sha(record['prompt']) != record['prompt_sha256']:
                raise ValueError('prompt hash changed')
            texts=[compact({'action':name}) for name in record['choices']]
            generation={'max_new_tokens':record['max_new_tokens'],'do_sample':False}
            generation['logits_processor']=[_choice_logits_processor(_finite_allowed(tokenizer,texts,generation))]
            torch.cuda.synchronize();start=time.perf_counter()
            with torch.inference_mode():
                raw=model.chat(tokenizer,pixels,record['prompt'],generation,
                               num_patches_list=[1]*len(sample['images']),history=None,return_history=False)
            torch.cuda.synchronize();elapsed=(time.perf_counter()-start)*1000
            try:
                value=json.loads(raw)
                action=value['action'] if set(value)=={'action'} and value['action'] in record['choices'] else None
            except (ValueError,TypeError,KeyError):
                action=None
            output=dict(record,raw_response=raw,action=action,inference_ms=elapsed,
                        legacy_answer_matches=(raw==record['source_original_response']) if record['legacy_prompt_exact'] else None)
            stream.write(json.dumps(output,ensure_ascii=False,allow_nan=False)+'\n')
            stream.flush()
            if (index+1)%100==0:
                print(json.dumps({'completed':index+1,'total':len(records)}),flush=True)
    versions={}
    for package in ('torch','transformers','Pillow','numpy','accelerate','safetensors','timm','huggingface-hub'):
        try:versions[package]=importlib.metadata.version(package)
        except importlib.metadata.PackageNotFoundError:versions[package]=None
    receipt={'status':'passed','queries':len(records),'samples':len(samples),'slot_id':slot_id,
             'weight_sha256':weight,'revision':revision,'tokenizer_sha256':tokenizer_files,'checkpoint_files_sha256':checkpoint_files,
             'tokenizer_comparison':'original byte hashes unavailable',
             'runtime_versions':versions,'python_version':sys.version,'torch_cuda_version':torch.version.cuda,
             'visible_device_name':torch.cuda.get_device_name(0),'loaded_code_sha256':loaded_code,
             'results_sha256':sha((out/'results.jsonl').read_bytes()),'duration_s':time.time()-started,
             'training_performed':False}
    (out/'inference.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(receipt),flush=True)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--inputs',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    modes=parser.add_mutually_exclusive_group(required=True)
    modes.add_argument('--prepare-only',action='store_true')
    modes.add_argument('--infer',action='store_true')
    parser.add_argument('--matrix',type=Path)
    parser.add_argument('--checkpoint',type=Path)
    parser.add_argument('--slot-id')
    args=parser.parse_args()
    if args.prepare_only:
        prepare(args.inputs,args.out)
    else:
        if not args.matrix or not args.checkpoint or not args.slot_id:
            parser.error('--infer requires --matrix, --checkpoint and --slot-id')
        infer(args.inputs,args.matrix,args.out,args.checkpoint,args.slot_id)


if __name__=='__main__':
    main()
