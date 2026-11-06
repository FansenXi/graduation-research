"""One independently prompted visual model per participant."""
from hashlib import sha256
import json
from pathlib import Path
import time
from .recording import _payload
from .role_decision import RoleDecisionResult, parse_role_choice


def _choice_constraint(tokenizer, count, generation):
    """Constrain generation to one complete JSON choice while leaving its selection to the model."""
    sequences = [tokenizer.encode(json.dumps({'choice':i},separators=(',',':')),
                                 add_special_tokens=False) for i in range(count)]
    prompt_length = None
    def allowed(batch_id, input_ids):
        nonlocal prompt_length
        if batch_id != 0:
            raise ValueError('role decoder supports one independent request at a time')
        if prompt_length is None:
            prompt_length = len(input_ids)
        generated = input_ids.tolist()[prompt_length:]
        options = set()
        for sequence in sequences:
            if sequence[:len(generated)] == generated:
                options.add(sequence[len(generated)] if len(generated)<len(sequence)
                            else generation['eos_token_id'])
        if not options:
            raise RuntimeError('Role decoder left the finite candidate grammar')
        return sorted(options)
    return allowed


def _choice_logits_processor(allowed):
    # InternVL supplies inputs_embeds and starts with zero generated token IDs.
    # Avoid PrefixConstrainedLogitsProcessor's reshape of that empty tensor.
    class ChoiceLogitsProcessor:
        def __call__(self,input_ids,scores):
            if len(input_ids)!=1:
                raise ValueError('role decoder requires a single role request')
            options=allowed(0,input_ids[0])
            masked=scores.new_full(scores.shape,float('-inf'))
            masked[0,options]=scores[0,options]
            return masked
    return ChoiceLogitsProcessor()


class VisualRoleAdapter:
    def __init__(self, resources, output, actor):
        import torch
        from transformers import AutoModel, AutoTokenizer
        self.torch = torch
        self.cfg = actor.behavior['visual_model']
        self.actor_id = actor.actor_id
        self.output = Path(output)/'model_inputs'/actor.actor_id
        self.output.mkdir(parents=True)
        snapshot = (Path(resources['resources_root'])/'assets/hf-cache'/
                    'models--OpenGVLab--InternVL2-1B'/'snapshots'/self.cfg['revision'])
        self.model = AutoModel.from_pretrained(str(snapshot), torch_dtype=torch.bfloat16,
                                              low_cpu_mem_usage=True, use_flash_attn=False,
                                              trust_remote_code=True, local_files_only=True).eval().cuda()
        self.tokenizer = AutoTokenizer.from_pretrained(str(snapshot), trust_remote_code=True,
                                                       use_fast=False, local_files_only=True)
        self.mean = torch.tensor((.485, .456, .406), device='cuda', dtype=torch.bfloat16)[:, None, None]
        self.std = torch.tensor((.229, .224, .225), device='cuda', dtype=torch.bfloat16)[:, None, None]

    def _prompt(self, request):
        own = request.own_state
        def body_geometry(state):
            s,l = zip(*state.box_vertices_sl_m)
            return {'s_bounds_m':[min(s),max(s)],'l_bounds_m':[min(l),max(l)]}
        def neighbor(other):
            values={'id':other.actor_id,'sl_m':other.position_sl_m,'velocity_sl_mps':other.velocity_sl_m}
            if self.cfg.get('body_geometry',False):
                values['occupied_sl_m']=body_geometry(other)
            return values
        history = []
        for sample in request.history[::2]:
            history.append({'frame': sample.observed_frame,
                            'own_sl_m': sample.own_state.position_sl_m,
                            'neighbors': [neighbor(other) for other in sample.observed_actors]})
        latest = request.history[-1]
        if not history or history[-1]['frame'] != latest.observed_frame:
            history.append({'frame':latest.observed_frame,
                            'own_sl_m':latest.own_state.position_sl_m,
                            'neighbors':[neighbor(a) for a in latest.observed_actors]})
        options = [{'choice': i, 'action': c.action, 'goal_sl_m': c.goal.region['center_sl_m'],
                    'speed_mps': c.desired_speed_mps} for i,c in enumerate(request.candidates)]
        data = {'frame':request.frame, 'camera_observed_frame':request.observed_frame,
                'own_sl_m':own.position_sl_m, 'own_velocity_sl_mps':own.velocity_sl_m,
                'own_body_heading_rad':own.body_heading_rad,'own_motion_heading_rad':own.motion_heading_rad,
                'camera_rotation_in_body_deg':self.cfg['camera']['rotation_deg'],
                'action_contract':_payload(request.action_contract),
                'destination_sl_m':request.final_goal.region['center_sl_m'],
                'past_observations':history, 'own_recent_choices':_payload(request.recent_choices),
                'options':options}
        geometry_instruction = ''
        if self.cfg.get('body_geometry',False):
            data['own_occupied_sl_m']=body_geometry(own)
            geometry_instruction = ('occupied_sl_m gives the full body rectangle in road coordinates. '
                                    'A stopped vehicle still occupies this whole rectangle. '
                                    'Your walking path must account for both your body and the vehicle body.\n')
        return ('<image>\nYou control this pedestrian in a road simulation. This is your own camera view.\n'
                'Choose your next high-level walking action using the image and your local observations.\n'
                'Road coordinates are meters: s runs along traffic and l is lateral to its right. '
                'Velocities use the same axes. There are 20 frames per second.\n'
                'PROCEED walks toward your destination. RETREAT walks toward the listed temporary refuge. '
                'WAIT and STOP request zero speed; a moving body decelerates using the listed limit. '
                'The controller follows a direct, acceleration-limited route toward the chosen goal. '
                'Your action continues until you change it. Choose walking, stopping or retreating using your reaction delay and the next query time.\n'
                +self.cfg['instruction']+'\n'+geometry_instruction
                +'Select one listed option. Output only a JSON object {"choice": integer}.\n'
                +json.dumps(data, separators=(',', ':'), allow_nan=False))

    def decide(self, request, rgb, native_frame):
        from PIL import Image
        import numpy as np
        torch = self.torch
        prompt = self._prompt(request)
        image = Image.fromarray(rgb, mode='RGB')
        file = self.output/f'{request.frame:06d}.png'
        image.save(file)
        array = np.asarray(image.resize((448,448), Image.Resampling.BICUBIC)).copy()
        pixels = torch.from_numpy(array).permute(2,0,1).to('cuda', dtype=torch.bfloat16)/255.
        pixels = ((pixels-self.mean)/self.std).unsqueeze(0)
        torch.cuda.synchronize()
        start = time.perf_counter()
        generation = {'max_new_tokens':self.cfg['max_new_tokens'], 'do_sample':False}
        generation['logits_processor'] = [_choice_logits_processor(
            _choice_constraint(self.tokenizer,len(request.candidates),generation))]
        with torch.inference_mode():
            raw = self.model.chat(self.tokenizer, pixels, prompt, generation,
                                  history=None, return_history=False)
        torch.cuda.synchronize()
        elapsed = (time.perf_counter()-start)*1000.
        selected = parse_role_choice(raw, request)
        evidence = {'model':'InternVL2-1B', 'revision':self.cfg['revision'],
                    'inference_ms':elapsed, 'sensor_native_frame':native_frame,
                    'image_observed_frame':request.observed_frame,
                    'input_image':str(file.relative_to(self.output.parents[1])),
                    'input_image_sha256':sha256(file.read_bytes()).hexdigest(),
                    'parse_status':'valid' if selected is not None else 'invalid',
                    'decoder':'finite_json_choices.v2',
                    'body_geometry':self.cfg.get('body_geometry',False),
                    'action_contract_specified':bool(request.action_contract),
                    'input_modalities':['own_rgb','local_range_history','own_goal','own_decision_history']}
        record = {'request':_payload(request), 'prompt':prompt, 'raw_response':raw,
                  'selected_candidate_id':selected, **evidence}
        file.with_suffix('.json').write_text(json.dumps(record,indent=2,allow_nan=False)+'\n',
                                            encoding='utf-8',newline='\n')
        return RoleDecisionResult(selected,raw,evidence)

    def release_model(self):
        del self.model
        self.torch.cuda.empty_cache()
