"""Check the published speed-proposal units before GPU integration."""
from pathlib import Path
from types import SimpleNamespace
import sys
import numpy as np
batch=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(batch),str(batch.parents[1]/'src')]
from model_adapter import official_speed_proposal

config=SimpleNamespace(carla_fps=20,wp_dilation=1,data_save_freq=5)
assert official_speed_proposal(np,[[0.,0.],[1.,0.],[3.,0.]],config)==6.
assert official_speed_proposal(np,[[0.,0.],[1.,1.],[3.,4.]],config)==10.
assert official_speed_proposal(np,[[2.,2.],[2.,2.],[2.,2.]],config)==0.
print('passed: official waypoint offsets, 2D norm and speed units')
