"""Compare frozen visual decisions with paired inputs and actor-local memory."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import time

from decision_policy import ACTIONS, DecisionMemory, VisualHypothesisPolicy, visual_tracks


def digest(path):
    return sha256(Path(path).read_bytes()).hexdigest()


def balanced_orders():
    result = []
    for base in (list(ACTIONS), list(reversed(ACTIONS))):
        result.extend(base[i:]+base[:i] for i in range(len(base)))
    assert all(sum(order[pos] == action for order in result) == 2
               for action in ACTIONS for pos in range(len(ACTIONS)))
    return result


def finite_allowed(tokenizer, texts, generation):
    sequences = [tokenizer.encode(text, add_special_tokens=False) for text in texts]
    assert len({tuple(s) for s in sequences}) == len(texts)
    start = None
    def allowed(batch_id, ids):
        nonlocal start
        assert batch_id == 0
        if start is None:
            start = len(ids)
        generated = ids.tolist()[start:]
        options = {seq[len(generated)] if len(generated)<len(seq) else generation['eos_token_id']
                   for seq in sequences if seq[:len(generated)] == generated}
        if not options:
            raise ValueError('Decoder left the finite semantic grammar')
        return sorted(options)
    return allowed


def build_prompt(order, profile, memory, tracks, mode, ages):
    descriptions = {'PROCEED':'walk toward the opposite side', 'STOP':'stop and wait',
                    'RETREAT':'go back toward the starting side',
                    'SIDE_LEFT':'step to your body left', 'SIDE_RIGHT':'step to your body right'}
    prefix = ('You are a pedestrian who wants to reach the opposite side of a road. '
              'The following images show your own view from oldest to newest.\n')
    for i, age in enumerate(ages):
        prefix += f'Image {i+1}, {age:.1f} seconds ago: <image>\n'
    prefix += ('You are in a hurry.\n' if profile == 'hurried' else 'You are not in a hurry.\n')
    prefix += 'Your recent decisions: '+json.dumps(memory, separators=(',',':'))+'\n'
    if mode == 'rgb_tracks':
        prefix += ('Image-derived object tracks: center_x_fraction is horizontal image position; '
                   'image_size_fraction and log_size_rate_per_s describe apparent size and its change. '
                   'These are image measurements, not road distances or speeds.\n'
                   +json.dumps(tracks, separators=(',',':'))+'\n')
    prefix += 'Choose your next action from these options:\n'
    prefix += '\n'.join(f'{action}: {descriptions[action]}' for action in order)
    prefix += '\nReply only with a JSON object {"action":"ACTION_NAME"} using one listed action.'
    return prefix


def main():
    import numpy as np
    from PIL import Image
    import torch
    from transformers import AutoModel, AutoTokenizer
    from trajectory_game.role_model_adapter import _choice_logits_processor
    parser = argparse.ArgumentParser()
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--resources', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_bytes())
    assert manifest['schema'] == 'pedestrian_visual_decision_inputs.v1'
    args.out.mkdir(parents=True, exist_ok=False)
    revision = '0d75ccd166b1d0b79446ae6c5d1a4a667f1e6187'
    snapshot = args.resources/'assets/hf-cache/models--OpenGVLab--InternVL2-1B/snapshots'/revision
    weight_hash = digest(snapshot/'model.safetensors')
    model = AutoModel.from_pretrained(str(snapshot),torch_dtype=torch.bfloat16,low_cpu_mem_usage=True,
                                      use_flash_attn=False,trust_remote_code=True,local_files_only=True).eval().cuda()
    tokenizer = AutoTokenizer.from_pretrained(str(snapshot),trust_remote_code=True,use_fast=False,local_files_only=True)
    assert not model.training and torch.cuda.device_count() == 1 and torch.cuda.current_device() == 0
    mean = torch.tensor((.485,.456,.406),device='cuda',dtype=torch.bfloat16)[:,None,None]
    std = torch.tensor((.229,.224,.225),device='cuda',dtype=torch.bfloat16)[:,None,None]
    orders = balanced_orders()
    allowed_texts = [json.dumps({'action':a},separators=(',',':')) for a in ACTIONS]
    memory_by_role = {}
    baseline_memory = {}
    reference = VisualHypothesisPolicy()
    results = []
    try:
        for clip_number,clip in enumerate(manifest['clips']):
            frames = clip['frames']
            assert len(frames) == 11
            loaded = {}
            for idx in (0,5,10):
                frame = frames[idx]
                path = Path(frame['path'])
                assert digest(path) == frame['sha256']
                image = Image.open(path).convert('RGB').resize((448,448),Image.Resampling.BICUBIC)
                array = np.asarray(image).copy()
                pixels = torch.from_numpy(array).permute(2,0,1).cuda().to(torch.bfloat16)/255.
                loaded[idx] = (pixels-mean)/std
            for profile in ('normal','distracted','hurried'):
                role = (clip['sequence_id'],profile)
                actor_memory = memory_by_role.setdefault(role,DecisionMemory())
                reference_memory = baseline_memory.setdefault(role,DecisionMemory())
                now = clip['decision_time_s']
                memory = actor_memory.snapshot(now)
                ref_memory = reference_memory.snapshot(now)
                indices = [0,5] if profile == 'distracted' else [0,5,10]
                cutoff = indices[-1]
                tracks = visual_tracks(clip,cutoff)
                ages = [frames[-1]['offset_seconds']-frames[i]['offset_seconds'] for i in indices]
                pixels = torch.stack([loaded[i] for i in indices])
                canonical = None
                baseline = reference.decide(tracks,profile,ref_memory,'|'.join((clip['sequence_id'],profile,clip['clip_id'])))
                for mode in ('raw_rgb','rgb_tracks'):
                    for order_index,order in enumerate(orders):
                        prompt = build_prompt(order,profile,memory,tracks,mode,ages)
                        generation = {'max_new_tokens':64,'do_sample':False}
                        generation['logits_processor'] = [_choice_logits_processor(finite_allowed(tokenizer,allowed_texts,generation))]
                        torch.cuda.synchronize();start = time.perf_counter()
                        with torch.inference_mode():
                            raw = model.chat(tokenizer,pixels,prompt,generation,num_patches_list=[1]*len(indices),
                                             history=None,return_history=False)
                        torch.cuda.synchronize();elapsed = (time.perf_counter()-start)*1000
                        parsed = json.loads(raw)
                        assert set(parsed) == {'action'} and parsed['action'] in ACTIONS
                        if mode == 'rgb_tracks' and order_index == 0:
                            canonical = parsed['action']
                        results.append({'clip_id':clip['clip_id'],'sequence_id':clip['sequence_id'],'time_s':now,
                                        'profile':profile,'mode':mode,'order_index':order_index,'order':order,
                                        'memory':memory,'frame_hashes':[frames[i]['sha256'] for i in indices],
                                        'frame_indices':indices,'ages_s':ages,'tracks':tracks if mode=='rgb_tracks' else None,
                                        'prompt':prompt,'prompt_sha256':sha256(prompt.encode()).hexdigest(),
                                        'raw_response':raw,'action':parsed['action'],'inference_ms':elapsed,
                                        'reference':baseline})
                assert canonical is not None
                actor_memory.advance(now,canonical)
                reference_memory.advance(now,baseline['action'])
            (args.out/'progress.json').write_text(json.dumps({'completed_clips':clip_number+1,'total_clips':len(manifest['clips']),
                                                              'completed_predictions':len(results)})+'\n')
    finally:
        del model
        torch.cuda.empty_cache()
    output = {'status':'passed','algorithm':'internvl2_1b_visual_decision','revision':revision,
              'weight_sha256':weight_hash,'input_manifest_sha256':digest(args.manifest),
              'profiles':['normal','distracted','hurried'],'modes':['raw_rgb','rgb_tracks'],
              'orders':orders,'clips':len(manifest['clips']),'predictions':results,
              'decision_memory':'virtual own actions; recorded video is unchanged', 'training_performed':False}
    (args.out/'result.json').write_text(json.dumps(output,indent=2,allow_nan=False)+'\n',encoding='utf-8')
    print(json.dumps({'status':'passed','clips':len(manifest['clips']),'predictions':len(results)}))


if __name__ == '__main__':
    main()
