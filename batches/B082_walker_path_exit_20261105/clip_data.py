"""Freeze two motion clips from the previously audited BVH files."""

from hashlib import sha256
from pathlib import Path
import json
import sys

import numpy as np

BATCH = Path(__file__).resolve().parent
B080 = BATCH.parent / 'B080_pedestrian_mocap_20261104'
sys.path.insert(0, str(B080))
from audit import analysis_data

JOINTS = ('Hips', 'Spine', 'Spine1', 'Neck', 'Head', 'Head_end', 'LeftArm', 'LeftForeArm', 'LeftHand',
          'RightArm', 'RightForeArm', 'RightHand', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase',
          'LeftToeBase_end', 'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase', 'RightToeBase_end')


def prepare():
    sources = json.loads((B080/'records/sources.json').read_text(encoding='utf-8'))
    clips = {}
    for name, source, begin, end, side, support in (
        ('turn', '47_01', 1.45, 4.05, 'Right', (1.45, 1.75)),
        ('side', 'normal_sidestep', 4.05, 6.65, 'Right', (4.05, 4.35)),
    ):
        path = B080/'work/source'/f'{source}.bvh'
        digest = sha256(path.read_bytes()).hexdigest()
        if digest != sources[source]['bvh_sha256']:
            raise ValueError(f'BVH source hash differs for {source}')
        _, points, _, dt = analysis_data(path)
        times = begin + np.arange(round((end-begin)*20)+1)/20.
        frame = np.rint(times/dt).astype(int)
        origin = points['Hips'][frame[0]].copy()
        coords = {key: points[key][frame]-origin for key in JOINTS}
        if source == 'normal_sidestep':
            for value in coords.values():
                value[:, 1] *= -1
        initial_direction = coords['Hips'][1,:2] if name == 'turn' else coords['Hips'][-1,:2]
        if name == 'side':
            along = initial_direction/np.linalg.norm(initial_direction)
            across = coords['RightArm'][0,:2]-coords['LeftArm'][0,:2]
            if np.dot(across,along) > 0:
                reflected = {}
                for key,value in coords.items():
                    mirrored_key = ('Right'+key[4:] if key.startswith('Left') else
                                    'Left'+key[5:] if key.startswith('Right') else key)
                    reflected[mirrored_key] = value.copy()
                    reflected[mirrored_key][:,:2] = value[:,:2]@(2*np.outer(along,along)-np.eye(2))
                coords = reflected
                initial_direction = coords['Hips'][-1,:2]
        clips[name] = {
            'source': source, 'bvh_sha256': digest, 'source_frames': frame.tolist(),
            'source_start_s': begin, 'dt': .05, 'initial_speed_mps': float(np.linalg.norm(coords['Hips'][1,:2])/.05),
            'support': {'side': side, 'relative_s': [x-begin for x in support]},
            'heading_rad': float(np.arctan2(initial_direction[1],initial_direction[0])),
            'joints': {key: value.tolist() for key,value in coords.items()},
        }
    return clips


if __name__ == '__main__':
    print(json.dumps(prepare(), separators=(',', ':')))
