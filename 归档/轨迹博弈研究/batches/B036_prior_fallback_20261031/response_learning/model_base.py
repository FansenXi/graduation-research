"""CPU point-query network, fitted normalization and deterministic inference helpers."""
import hashlib
import numpy as np
from .features import build


def create(config):
    import torch
    dims = [config['input_dim'], *config['hidden'], config['output_dim']]; layers = []
    for index, (left, right) in enumerate(zip(dims, dims[1:])):
        layers.append(torch.nn.Linear(left, right))
        if index < len(dims)-2: layers.append(torch.nn.ReLU())
    return torch.nn.Sequential(*layers).to('cpu')


def state_digest(model):
    digest = hashlib.sha256()
    for key, value in sorted(model.state_dict().items()):
        array = value.detach().cpu().contiguous().numpy()
        digest.update(key.encode()); digest.update(str(array.shape).encode()); digest.update(array.tobytes())
    return digest.hexdigest()


def predict(model, history, future, query, conditional, mean, scale, target_scale, batch_size=4096):
    import torch
    values = build(history, future, query, conditional, mean, scale); outputs = []
    model.eval()
    with torch.no_grad():
        for start in range(0, len(values), batch_size):
            outputs.append(model(torch.from_numpy(values[start:start+batch_size])).cpu().numpy() * target_scale)
    result = np.concatenate(outputs)
    if not np.isfinite(result).all(): raise ValueError('Nonfinite predicted displacement')
    return result


def predict_rollout(model, history, future, conditional, mean, scale, target_scale):
    h = np.repeat(history, 30, axis=0); f = np.repeat(future, 30, axis=0)
    query = np.tile(np.arange(1,31,dtype=np.float32)*.2, len(history))
    return predict(model,h,f,query,conditional,mean,scale,target_scale).reshape(-1,30,2)


def fit_normalization(history, future):
    h = np.repeat(history,30,axis=0); f = np.repeat(future,30,axis=0)
    query = np.tile(np.arange(1,31,dtype=np.float32)*.2,len(history)); value = build(h,f,query,True)
    return value.mean(axis=0).astype(np.float32), np.maximum(value.std(axis=0),.001).astype(np.float32)
