"""Frozen CPU response checkpoints and common causal motion projection."""
import hashlib
from pathlib import Path
import numpy as np
from . import model_base
from .projection import project


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class FrozenModels:
    def __init__(self, specifications, projection):
        import torch
        if set(specifications) != {'conditional', 'unconditioned'}:
            raise ValueError('Both frozen response models required')
        self.models = {}; self.payloads = {}; self.projection = projection; receipts = []
        for mode, spec in specifications.items():
            if sha(spec['path']) != spec['sha256']:
                raise ValueError('Frozen response checkpoint hash differs')
            payload = torch.load(spec['path'], map_location='cpu', weights_only=True)
            assert payload['mode'] == mode and payload['config']['input_dim'] == 100
            with torch.random.fork_rng(devices=[]):
                model = model_base.create(payload['config'])
            model.load_state_dict(payload['model']); model.eval(); model.requires_grad_(False)
            assert model_base.state_digest(model) == spec['selected_parameter_sha256']
            assert all(parameter.device.type == 'cpu' for parameter in model.parameters())
            self.models[mode] = model; self.payloads[mode] = payload
            receipts.append({'mode': mode, 'checkpoint_path': spec['path'], 'checkpoint_sha256': spec['sha256'],
                             'parameter_sha256': model_base.state_digest(model), 'device': 'cpu', 'evaluation_mode': not model.training,
                             'parameter_count': sum(p.numel() for p in model.parameters()),
                             'training_dataset_sha256': payload['dataset_sha256'], 'selected_epoch': payload['epoch']})
        self.receipt = {'status': 'passed', 'device': 'cpu', 'torch': torch.__version__, 'models': receipts,
                        'projection': projection, 'updates_to_model_weights': 0}

    def verify(self):
        for entry in self.receipt['models']:
            assert sha(entry['checkpoint_path']) == entry['checkpoint_sha256']
            assert model_base.state_digest(self.models[entry['mode']]) == entry['parameter_sha256']
            assert all(p.device.type == 'cpu' and not p.requires_grad for p in self.models[entry['mode']].parameters())
        return {'status': 'passed', 'checkpoint_and_parameter_hashes_unchanged': True}

    def forecast_many(self, scene, candidates, public, mode):
        if mode not in self.models:
            raise ValueError('Unknown frozen response mode')
        if public['family'] != scene.family or public['conflict_s_m'] != scene.conflict_s_m:
            raise ValueError('History and current scene geometry differ')
        h = np.asarray(public['values'], np.float32)
        if h.shape != (39,) or any(len(c.states) != 31 for c in candidates):
            raise ValueError('Frozen one-second/30-step response contract required')
        for value, expected in [(h[-6], scene.ego_s_m-scene.conflict_s_m),
                                (h[-4], scene.other_s_m-scene.conflict_s_m), (h[-3], scene.other_lateral_m),
                                (h[-2], scene.other_v_s_mps), (h[-1], scene.other_v_lateral_mps)]:
            if abs(value-expected) > 1e-4:
                raise ValueError('History anchor differs from the current planning state')
        history = np.repeat(h[None, :], len(candidates), axis=0)
        future = np.asarray([[(s-c.states[0][0], v) for s, v, _ in c.states[1:]] for c in candidates], np.float32)
        payload = self.payloads[mode]
        raw = model_base.predict_rollout(self.models[mode], history, future, mode == 'conditional',
                                       payload['mean'].numpy(), payload['scale'].numpy(), payload['config']['target_scale_m'])
        projected = project(history, raw, self.projection)
        return raw, projected
