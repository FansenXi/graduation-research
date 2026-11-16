"""Exact first-step logits and repeat checks for the supplemental inference."""
from collections import Counter, defaultdict
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import sys
from array import array

try:
    import numpy as _np
except ImportError:
    _np=None

from supplement_capture import CaptureLogits


def make_repeat_schedule(original,expected_samples):
    """Keep the old sample order and cross three modes within each position."""
    if len(original)!=50 or len(set(expected_samples))!=5:raise ValueError('invalid original repeat plan')
    modes=('no_hook','io_hook','full_hook');rows=[]
    for process in ('A','B'):
        subset=[row for row in original if row.get('process')==process]
        if len(subset)!=25:raise ValueError('original process plan incomplete')
        for round_no in range(5):
            group=[row for row in subset if row.get('round')==round_no]
            if (len(group)!=5 or [row['position'] for row in group]!=list(range(5))
                    or {row['sample_id'] for row in group}!=set(expected_samples)):
                raise ValueError('original sample order is not a five-position rotation')
        for cycle in range(3):
            for item in subset:
                row=dict(item);sample_index=expected_samples.index(row['sample_id'])
                mode=modes[(cycle+sample_index+row['position']+(process=='B'))%3]
                row.update(cycle=cycle,hook_mode=mode,
                           actual_tokens='not_captured' if mode=='no_hook' else 'capture_at_generate',
                           logits='capture_allowed_logits' if mode=='full_hook' else 'not_captured')
                rows.append(row)
    if len(rows)!=150:raise ValueError('new repeat plan incomplete')
    for process in ('A','B'):
        for sample in expected_samples:
            for position in range(5):
                cells=[row for row in rows if row['process']==process and row['sample_id']==sample and row['position']==position]
                if len(cells)!=3 or {row['cycle'] for row in cells}!={0,1,2} or {row['hook_mode'] for row in cells}!=set(modes):
                    raise ValueError('repeat modes do not cover each process, sample and position')
    return rows


def count_nonfinite_bits(data,dtype,byte_order):
    specs={'torch.float16':('H','u2',0x7c00,0x03ff,0x8000),
           'torch.bfloat16':('H','u2',0x7f80,0x007f,0x8000),
           'torch.float32':('I','u4',0x7f800000,0x007fffff,0x80000000),
           'torch.float64':('Q','u8',0x7ff0000000000000,0x000fffffffffffff,0x8000000000000000)}
    if dtype not in specs or byte_order not in ('little','big'):raise ValueError('unsupported logits encoding')
    typecode,np_type,exponent,mantissa,sign=specs[dtype]
    size=array(typecode).itemsize
    if len(data)%size:raise ValueError('misaligned logits bytes')
    if _np is not None:
        words=_np.frombuffer(data,dtype=('<' if byte_order=='little' else '>')+np_type)
        special=(words&exponent)==exponent;has_mantissa=(words&mantissa)!=0;negative=(words&sign)!=0
        return {'nan':int(_np.count_nonzero(special&has_mantissa)),
                'positive_infinity':int(_np.count_nonzero(special&~has_mantissa&~negative)),
                'negative_infinity':int(_np.count_nonzero(special&~has_mantissa&negative))}
    words=array(typecode);words.frombytes(data)
    if byte_order!=sys.byteorder:words.byteswap()
    counts={'nan':0,'positive_infinity':0,'negative_infinity':0}
    for value in words:
        if value&exponent==exponent:
            if value&mantissa:counts['nan']+=1
            elif value&sign:counts['negative_infinity']+=1
            else:counts['positive_infinity']+=1
    return counts


class FullLogitsCapture(CaptureLogits):
    """Preserve the original grammar processor and save the first input scores."""
    def __init__(self,delegate,allowed,records,blob):
        super().__init__(delegate,allowed,records)
        self.blob=blob
        self.first_logits=None

    def __call__(self,input_ids,scores):
        if self.first_logits is None:
            import torch
            if len(scores.shape)!=2 or scores.shape[0]!=1:
                raise ValueError('first logits require exactly one request')
            bits=scores.detach().contiguous().view(torch.uint8).cpu().numpy().tobytes()
            counts=count_nonfinite_bits(bits,str(scores.dtype),sys.byteorder)
            if counts['nan'] or counts['positive_infinity']:
                raise ValueError('first logits contain NaN or positive infinity: '+json.dumps(counts))
            offset=self.blob.tell()
            if self.blob.write(bits)!=len(bits):raise OSError('incomplete first-logits write')
            self.first_logits={'offset':offset,'length':len(bits),'sha256':sha256(bits).hexdigest(),
                               'shape':list(scores.shape),'dtype':str(scores.dtype),
                               'byte_order':sys.byteorder,'nonfinite_counts':counts}
        return super().__call__(input_ids,scores)


def validate_trace_shape(row):
    pixel=row.get('pixel_tensor');capture=row.get('token_capture');logits=row.get('first_logits')
    steps=row.get('allowed_logits');mode=row.get('hook_mode')
    if (not isinstance(pixel,dict) or pixel.get('dtype')!='bfloat16' or pixel.get('byte_order') not in ('little','big')
            or not isinstance(pixel.get('shape'),list) or not pixel['shape']
            or any(type(n) is not int or n<1 for n in pixel['shape'])
            or pixel.get('bytes')!=2*math.prod(pixel['shape'])
            or not isinstance(pixel.get('sha256'),str) or not re.fullmatch('[0-9a-f]{64}',pixel['sha256'])):
        raise ValueError('image tensor proof is incomplete')
    try:answer=json.loads(row['raw_response'])
    except (ValueError,TypeError,KeyError) as error:raise ValueError('invalid raw response') from error
    if answer!={'action':row.get('action')} or row.get('action') not in row['choices']:
        raise ValueError('response action does not match raw output')
    if mode=='no_hook':
        if capture is not None or logits is not None or steps:raise ValueError('no-hook evidence was invented')
        return
    if mode not in ('io_hook','full_hook') or not isinstance(capture,dict) or capture.get('pixel_tensor')!=pixel:
        raise ValueError('actual generate evidence missing')
    for key in ('input_ids','attention_mask','generated_token_ids'):
        value=capture.get(key)
        if (not isinstance(value,list) or len(value)!=1 or not isinstance(value[0],list) or not value[0]
                or any(type(token) is not int or token<0 for token in value[0])):
            raise ValueError('actual input or output tokens are empty or malformed')
    if (len(capture['input_ids'][0])!=len(capture['attention_mask'][0])
            or any(value not in (0,1) for value in capture['attention_mask'][0])):
        raise ValueError('actual input attention mask is malformed')
    if mode=='io_hook':
        if logits is not None or steps:raise ValueError('io hook has invented logits')
        return
    sizes={'torch.float16':2,'torch.bfloat16':2,'torch.float32':4,'torch.float64':8}
    shape=logits.get('shape') if isinstance(logits,dict) else None
    if (not isinstance(shape,list) or len(shape)!=2 or shape[0]!=1 or type(shape[1]) is not int or shape[1]<1
            or logits.get('dtype') not in sizes or type(logits.get('offset')) is not int or logits['offset']<0
            or logits.get('length')!=shape[1]*sizes[logits['dtype']] or logits.get('byte_order') not in ('little','big')
            or not isinstance(logits.get('sha256'),str) or not re.fullmatch('[0-9a-f]{64}',logits['sha256'])
            or not isinstance(steps,list) or not steps):
        raise ValueError('first logits or grammar trace metadata is incomplete')
    counts=logits.get('nonfinite_counts')
    if (not isinstance(counts,dict) or set(counts)!={'nan','positive_infinity','negative_infinity'}
            or any(type(value) is not int or value<0 for value in counts.values())
            or counts['nan'] or counts['positive_infinity'] or counts['negative_infinity']>shape[1]):
        raise ValueError('first logits contain nonfinite numerical errors')
    for step in steps:
        if (not isinstance(step.get('input_ids'),list)
                or any(type(token) is not int or token<0 for token in step['input_ids'])
                or not isinstance(step.get('allowed_token_ids'),list) or not step['allowed_token_ids']
                or any(type(token) is not int or token<0 or token>=shape[1] for token in step['allowed_token_ids'])
                or not isinstance(step.get('pre_mask_logits'),list)
                or len(step['allowed_token_ids'])!=len(step['pre_mask_logits'])
                or any(type(value) not in (int,float) or not math.isfinite(value) for value in step['pre_mask_logits'])):
            raise ValueError('allowed-token trace is incomplete')


def check_repeat_equivalence(rows,expected_samples,process):
    """Treat response variation as evidence; reject incorrect or missing inputs."""
    grouped=defaultdict(list)
    for row in rows:
        if row['kind']!='repeat' or row['process']!=process:
            raise ValueError('repeat belongs to another process or query kind')
        validate_trace_shape(row)
        grouped[row['sample_id']].append(row)
    if set(grouped)!=set(expected_samples):raise ValueError('repeat sample set mismatch')
    differences=[]
    for sample,values in grouped.items():
        modes=Counter(row['hook_mode'] for row in values)
        if len(values)!=15 or modes!={'no_hook':5,'io_hook':5,'full_hook':5}:
            raise ValueError(f'repeat hook coverage mismatch: {sample}')
        for position in range(5):
            at_position=[row for row in values if row['position']==position]
            if (len(at_position)!=3 or {row['hook_mode'] for row in at_position}!={'no_hook','io_hook','full_hook'}
                    or {row['cycle'] for row in at_position}!={0,1,2}):
                raise ValueError(f'repeat modes do not cover the same position: {sample}')
        if any(row['action'] is None for row in values):raise ValueError(f'invalid repeat action: {sample}')
        first=values[0]['pixel_tensor']
        if any(row['pixel_tensor']!=first for row in values):
            raise ValueError(f'repeat image tensor differs by call or hook: {sample}')
        observed=[]
        for row in values:
            capture=row['token_capture']
            if row['hook_mode']=='no_hook':
                if capture is not None or row['first_logits'] is not None:raise ValueError('no-hook evidence was invented')
                continue
            if capture is None or capture['pixel_tensor']!=first:
                raise ValueError('generate did not receive the recorded image tensor')
            if (row['hook_mode']=='full_hook') != (row['first_logits'] is not None):
                raise ValueError('first-logits availability differs from hook mode')
            observed.append(tuple(capture[key] for key in ('input_ids','attention_mask','generated_token_ids')))
        if not all(item[:2]==observed[0][:2] for item in observed[1:]):
            raise ValueError(f'actual input token or attention mask differs: {sample}')
        responses={row['raw_response'] for row in values}
        generated={json.dumps(item[2],sort_keys=True) for item in observed}
        if len(responses)>1 or len(generated)>1:
            positions=[]
            for position in range(5):
                at_position=[row for row in values if row['position']==position]
                if len({row['raw_response'] for row in at_position})>1:positions.append(position)
            differences.append({'sample_id':sample,'distinct_responses':len(responses),
                                'distinct_generated_token_sequences':len(generated),
                                'positions_with_response_difference':positions})
    stable=not differences
    return {'status':'equivalent' if stable else 'unresolved','process':process,'samples':len(grouped),
            'queries':len(rows),'recommended_matrix_hook':'full_hook' if stable else 'no_hook',
            'differences':differences}


def file_sha(path):
    h=sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda:stream.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def prefix_sha(path,count):
    h=sha256()
    with Path(path).open('rb') as stream:
        for _ in range(count):
            line=stream.readline()
            if not line:raise ValueError('repeat output is incomplete')
            h.update(line)
    return h.hexdigest()


def matrix_decision(rows_a,rows_b,env_a,env_b,gpu_a,gpu_b,expected_samples):
    """Choose one mode from verified A/B repeats and identical actual inputs."""
    proof_a=check_repeat_equivalence(rows_a,expected_samples,'A')
    proof_b=check_repeat_equivalence(rows_b,expected_samples,'B')
    environment_keys=('revision','weight_sha256','checkpoint_files_sha256','tokenizer_files_sha256',
                      'loaded_code_sha256','versions','python_version','torch_cuda_version',
                      'visible_device_name','preprocessing','prepared_summary_sha256')
    if any(key not in env_a or key not in env_b or env_a[key]!=env_b[key] for key in environment_keys):
        raise ValueError('model, tokenizer, preprocessing or runtime differs across processes')
    if (gpu_a.get('status')!='verified' or gpu_b.get('status')!='verified'
            or gpu_a.get('process')!='A' or gpu_b.get('process')!='B'
            or gpu_a.get('gpu_uuid')!='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
            or gpu_a.get('gpu_uuid')!=gpu_b.get('gpu_uuid')
            or any(type(gpu.get(key)) is not int for gpu in (gpu_a,gpu_b) for key in ('host_pid','container_pid','start_ticks'))
            or gpu_a.get('host_pid')==gpu_b.get('host_pid')
            or gpu_a.get('container_pid')==gpu_b.get('container_pid')):
        raise ValueError('actual GPU process identities are missing or not independent')
    for env,gpu,rows in ((env_a,gpu_a,rows_a),(env_b,gpu_b,rows_b)):
        own=env.get('identity',{})
        if (own.get('process')!=gpu['process'] or own.get('container_pid')!=gpu['container_pid']
                or own.get('start_ticks')!=gpu.get('start_ticks')
                or any(row.get('container_pid')!=gpu['container_pid'] or row.get('start_ticks')!=gpu['start_ticks'] for row in rows)):
            raise ValueError('repeat evidence does not belong to the attributed process')
    comparisons=[]
    for sample in expected_samples:
        left=next(row for row in rows_a if row['sample_id']==sample and row['hook_mode']=='full_hook')
        right=next(row for row in rows_b if row['sample_id']==sample and row['hook_mode']=='full_hook')
        ca=left['token_capture'];cb=right['token_capture']
        if (left['pixel_tensor']!=right['pixel_tensor'] or ca['input_ids']!=cb['input_ids']
                or ca['attention_mask']!=cb['attention_mask']):
            raise ValueError('cross-process image tensor or actual model input differs')
        comparisons.append({'sample_id':sample,'raw_equal':left['raw_response']==right['raw_response'],
                            'generated_ids_equal':ca['generated_token_ids']==cb['generated_token_ids'],
                            'pixel_tensor_equal':True,'input_ids_equal':True,'attention_mask_equal':True})
    reasons=[]
    if proof_a['status']!='equivalent':reasons.append('process_A_repeat_variation')
    if proof_b['status']!='equivalent':reasons.append('process_B_repeat_variation')
    if any(not row['raw_equal'] for row in comparisons):reasons.append('cross_process_response_variation')
    if any(not row['generated_ids_equal'] for row in comparisons):reasons.append('cross_process_generated_token_variation')
    return {'hook_mode':'no_hook' if reasons else 'full_hook','reasons':reasons,
            'process_A':proof_a,'process_B':proof_b,'cross_process':comparisons}


def build_matrix_mode(output_a,output_b,schedule,expected_samples,*,allow_matrix_suffix=False):
    output_a=Path(output_a);output_b=Path(output_b);device=output_a.parent/'device'
    rows_a=[json.loads(line) for line in (output_a/'results.jsonl').read_text(encoding='utf-8').splitlines()]
    with (output_b/'results.jsonl').open(encoding='utf-8') as stream:
        rows_b=[json.loads(stream.readline()) for _ in range(75)]
    if len(rows_a)!=75:raise ValueError('process A repeat evidence incomplete')
    for output in (output_a,output_b):
        identity=json.loads((output/'ready.json').read_text(encoding='utf-8'))
        verify_worker_output(output,identity,schedule,[],expected_samples,repeats_only=True,
                             allow_matrix_suffix=allow_matrix_suffix and output==output_b)
    env_a=json.loads((output_a/'environment.json').read_text(encoding='utf-8'))
    env_b=json.loads((output_b/'environment.json').read_text(encoding='utf-8'))
    gpu_a=json.loads((device/'worker_A_attribution.json').read_text(encoding='utf-8'))
    gpu_b=json.loads((device/'worker_B_attribution.json').read_text(encoding='utf-8'))
    if (json.loads((output_a/'gpu_verified.json').read_text(encoding='utf-8'))!=gpu_a
            or json.loads((output_b/'gpu_verified.json').read_text(encoding='utf-8'))!=gpu_b):
        raise ValueError('worker GPU attribution copies differ')
    decision=matrix_decision(rows_a,rows_b,env_a,env_b,gpu_a,gpu_b,expected_samples)
    for output,proof in ((output_a,decision['process_A']),(output_b,decision['process_B'])):
        if json.loads((output/'hook_equivalence.json').read_text(encoding='utf-8'))!=proof:
            raise ValueError('repeat assessment differs from recorded evidence')
    receipt=json.loads((output_a/'receipt.json').read_text(encoding='utf-8'))
    if (receipt['status']!='passed' or receipt['results_sha256']!=file_sha(output_a/'results.jsonl')
            or receipt['identity']!=env_a['identity'] or receipt['first_logits_sha256']!=file_sha(output_a/'first_logits.bin')
            or receipt['environment_sha256']!=file_sha(output_a/'environment.json')
            or receipt['hook_equivalence_sha256']!=file_sha(output_a/'hook_equivalence.json')):
        raise ValueError('process A repeat receipt differs')
    evidence={'repeat_A':file_sha(output_a/'results.jsonl'),'repeat_B':prefix_sha(output_b/'results.jsonl',75),
              'assessment_A':file_sha(output_a/'hook_equivalence.json'),'assessment_B':file_sha(output_b/'hook_equivalence.json'),
              'environment_A':file_sha(output_a/'environment.json'),'environment_B':file_sha(output_b/'environment.json'),
              'attribution_A':file_sha(device/'worker_A_attribution.json'),'attribution_B':file_sha(device/'worker_B_attribution.json')}
    return {'schema':'b098.supplement_matrix_mode.v1','decision':decision,'evidence_sha256':evidence,
            'workers':{'A':gpu_a,'B':gpu_b}}


def verify_worker_output(output,identity,schedule,matrix,expected_samples,*,repeats_only=False,allow_matrix_suffix=False):
    """Bind every response and first-logits slice to the scheduled query and process."""
    output=Path(output);process=identity['process']
    if allow_matrix_suffix and (not repeats_only or process!='B'):
        raise ValueError('matrix suffix is only valid when checking B repeat prefix')
    all_rows=[json.loads(line) for line in (output/'results.jsonl').read_text(encoding='utf-8').splitlines()]
    if repeats_only and not allow_matrix_suffix and len(all_rows)!=75:
        raise ValueError('repeat output contains extra or missing records before the matrix')
    rows=all_rows[:75] if repeats_only else all_rows
    proof=check_repeat_equivalence(rows[:75],expected_samples,process)
    expected=[dict(row,kind='repeat') for row in schedule if row['process']==process]
    mode_record=None;mode_sha=None
    if process=='B' and not repeats_only:
        identity_a=json.loads((output.parent/'process_A/ready.json').read_text(encoding='utf-8'))
        verify_worker_output(output.parent/'process_A',identity_a,schedule,[],expected_samples)
        mode_record=json.loads((output/'matrix_mode.json').read_text(encoding='utf-8'))
        if mode_record!=build_matrix_mode(output.parent/'process_A',output,schedule,expected_samples,allow_matrix_suffix=True):
            raise ValueError('matrix mode differs from two-process repeat evidence')
        mode_sha=file_sha(output/'matrix_mode.json')
        expected += [dict(row,kind='matrix',hook_mode=mode_record['decision']['hook_mode']) for row in matrix]
    wanted=75 if repeats_only or process=='A' else 4155
    if len(rows)!=len(expected) or len(expected)!=wanted:
        raise ValueError('worker output count differs from schedule')
    environment_sha=sha256((output/'environment.json').read_bytes()).hexdigest()
    next_offset=0;pixels_by_sample={}
    with (output/'first_logits.bin').open('rb') as blob:
        for index,(row,planned) in enumerate(zip(rows,expected)):
            if any(row.get(key)!=value for key,value in planned.items()):
                raise ValueError('worker output differs from scheduled input')
            if (row.get('sequence')!=index or row.get('process')!=process
                    or row.get('container_pid')!=identity['container_pid']
                    or row.get('start_ticks')!=identity['start_ticks']
                    or row.get('environment_sha256')!=environment_sha):
                raise ValueError('worker output has wrong process or environment')
            if row['kind']=='matrix' and (row.get('matrix_mode_sha256')!=mode_sha
                    or row.get('matrix_repeat_evidence_sha256')!={key:mode_record['evidence_sha256'][key] for key in ('repeat_A','repeat_B')}
                    or row.get('matrix_mode_reasons')!=mode_record['decision']['reasons']):
                raise ValueError('matrix query is not bound to the frozen A/B decision')
            previous=pixels_by_sample.setdefault(row['sample_id'],row['pixel_tensor'])
            if previous!=row['pixel_tensor']:
                raise ValueError('same-sample image tensor differs across conditions')
            validate_trace_shape(row)
            capture=row.get('token_capture');logits=row.get('first_logits');steps=row.get('allowed_logits')
            hook_mode=row['hook_mode']
            if hook_mode=='no_hook':
                if capture is not None or logits is not None or steps:raise ValueError('no-hook evidence was invented')
            elif hook_mode in ('io_hook','full_hook'):
                if (not isinstance(capture,dict) or capture.get('pixel_tensor')!=row['pixel_tensor']
                        or any(not isinstance(capture.get(key),list) or not capture[key]
                               for key in ('input_ids','attention_mask','generated_token_ids'))):
                    raise ValueError('actual generate input or output missing')
                if hook_mode=='io_hook' and (logits is not None or steps):raise ValueError('io hook has invented logits')
                if hook_mode=='full_hook':
                    sizes={'torch.float16':2,'torch.bfloat16':2,'torch.float32':4,'torch.float64':8}
                    shape=logits.get('shape') if isinstance(logits,dict) else None
                    if (not isinstance(shape,list) or len(shape)!=2 or shape[0]!=1 or type(shape[1]) is not int
                            or shape[1]<1 or logits.get('dtype') not in sizes or logits.get('offset')!=next_offset
                            or logits.get('length')!=shape[1]*sizes[logits['dtype']]
                            or logits.get('byte_order') not in ('little','big') or not steps):
                        raise ValueError('first-logits metadata is incomplete')
                    raw=blob.read(logits['length']);next_offset+=logits['length']
                    if len(raw)!=logits['length'] or sha256(raw).hexdigest()!=logits['sha256']:
                        raise ValueError('first-logits bytes differ from recorded hash')
                    if count_nonfinite_bits(raw,logits['dtype'],logits['byte_order'])!=logits['nonfinite_counts']:
                        raise ValueError('first-logits nonfinite counts differ from actual bits')
                    for step in steps:
                        if (not isinstance(step.get('input_ids'),list) or not isinstance(step.get('allowed_token_ids'),list)
                                or not step['allowed_token_ids'] or len(step['allowed_token_ids'])!=len(step.get('pre_mask_logits',[]))):
                            raise ValueError('allowed-token trace is incomplete')
            else:raise ValueError('unknown hook mode')
    blob_size=(output/'first_logits.bin').stat().st_size
    if (not allow_matrix_suffix and blob_size!=next_offset) or (allow_matrix_suffix and blob_size<next_offset):
        raise ValueError('unreferenced or missing first-logits bytes')
    if json.loads((output/'hook_equivalence.json').read_text(encoding='utf-8'))!=proof:
        raise ValueError('hook equivalence receipt differs from results')
    return {'process':process,'queries':len(rows),'full_hook':sum(row['hook_mode']=='full_hook' for row in rows),
            'logit_bytes':next_offset,'hook_equivalence':proof}
