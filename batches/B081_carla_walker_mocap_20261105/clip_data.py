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
        ('turn', '47_01', 1.45, 4.05, 'Left', (2.4916567, 2.6749893)),
        ('side', 'normal_sidestep', 4.05, 6.65, 'Left', (4.374825, 4.558151)),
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
        initial_direction = coords['Hips'][10,:2] if name == 'turn' else coords['Hips'][-1,:2]
        clips[name] = {
            'source': source, 'bvh_sha256': digest, 'source_frames': frame.tolist(),
            'source_start_s': begin, 'dt': .05,
            'support': {'side': side, 'relative_s': [x-begin for x in support]},
            'heading_rad': float(np.arctan2(initial_direction[1],initial_direction[0])),
            'joints': {key: value.tolist() for key,value in coords.items()},
        }
    return clips


if __name__ == '__main__':
    print(json.dumps(prepare(), separators=(',', ':')))
