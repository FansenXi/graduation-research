"""Run inside the compute container to check PyTorch/CUDA access."""
import json
import platform
import torch

assert torch.cuda.is_available(), 'CUDA is unavailable'
devices = []
for index in range(torch.cuda.device_count()):
    value = (torch.ones(2, device=f'cuda:{index}') * 3).sum().item()
    assert value == 6
    devices.append({'index': index, 'name': torch.cuda.get_device_name(index), 'tensor_check': 'PASS'})
print(json.dumps({'python': platform.python_version(), 'torch': torch.__version__, 'torch_cuda': torch.version.cuda, 'devices': devices}, indent=2))
