"""Read BVH trajectories and calculate root, shoulder and foot diagnostics."""

from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path
import json
import re

import numpy as np


BATCH = Path(__file__).resolve().parent
CMU_METRES_PER_UNIT = .0254 / .45
TURN_WINDOWS = {
    '16_17': ((1.50, 2.25), (3.50, 4.25)),
    '16_19': ((.75, 1.50), (2.75, 3.38)),
    '47_01': ((.50, 1.50), (3.75, 4.75)),
}
HOLD_WINDOWS = {
    'normal_sidestep': (4., 10.),
    'Walk_Random_Take_002': (17., 19.),
    'Backward_Walk_Align_Take_001': (3.25, 5.75),
}


@dataclass
class Joint:
    name: str
    parent: int | None
    offset: np.ndarray = field(default_factory=lambda: np.zeros(3))
    channels: tuple[str, ...] = ()


def read_bvh(path):
    hierarchy, motion = path.read_text(encoding='utf-8').split('MOTION', maxsplit=1)
    tokens = iter(re.findall(r'[^\s{}]+|[{}]', hierarchy))
    if next(tokens) != 'HIERARCHY' or next(tokens) != 'ROOT':
        raise ValueError(f'{path}: expected a BVH hierarchy')
    joints = []

    def read_joint(name, parent):
        index = len(joints)
        joint = Joint(name, parent)
        joints.append(joint)
        if next(tokens) != '{':
            raise ValueError(f'{name}: missing joint body')
        for token in tokens:
            if token == '}':
                return
            if token == 'OFFSET':
                joint.offset = np.array([float(next(tokens)) for _ in range(3)])
            elif token == 'CHANNELS':
                joint.channels = tuple(next(tokens) for _ in range(int(next(tokens))))
            elif token == 'JOINT':
                read_joint(next(tokens), index)
            elif token == 'End' and next(tokens) == 'Site':
                read_joint(f'{name}_end', index)
            else:
                raise ValueError(f'{name}: unknown token {token}')

    read_joint(next(tokens), None)
    match = re.match(r'\s*Frames:\s*(\d+)\s+Frame Time:\s*([\d.]+)\s*', motion)
    count, step = int(match[1]), float(match[2])
    width = sum(len(joint.channels) for joint in joints)
    frames = np.fromstring(motion[match.end():], sep=' ').reshape(count, width)
    return joints, frames, step


def rotation(axis, angle):
    result = np.tile(np.eye(3), (len(angle), 1, 1))
    a, b = (axis + 1) % 3, (axis + 2) % 3
    result[:, a, a] = result[:, b, b] = np.cos(angle)
    result[:, a, b], result[:, b, a] = -np.sin(angle), np.sin(angle)
    return result


def world_positions(joints, frames):
    cursor = 0
    positions, rotations = [], []
    for joint in joints:
        offset = np.tile(joint.offset, (len(frames), 1))
        orient = np.tile(np.eye(3), (len(frames), 1, 1))
        for channel in joint.channels:
            axis = 'XYZ'.index(channel[0])
            if channel.endswith('position'):
                offset[:, axis] += frames[:, cursor]
            else:
                orient = orient @ rotation(axis, np.deg2rad(frames[:, cursor]))
            cursor += 1
        if joint.parent is not None:
            parent_rotation = rotations[joint.parent]
            offset = positions[joint.parent] + (parent_rotation @ offset[..., None])[..., 0]
            orient = parent_rotation @ orient
        positions.append(offset)
        rotations.append(orient)
    return dict(zip((joint.name for joint in joints), positions))


def analysis_data(path):
    joints, frames, step = read_bvh(path)
    positions = world_positions(joints, frames)
    hold = joints[0].name == 'Z_UP_WORLD_ORIGIN'
    if not hold:
        positions = {name: points[:, [0, 2, 1]] * CMU_METRES_PER_UNIT for name, points in positions.items()}
    pelvis = positions['Hips']
    radius = round(.10 / step)
    index = np.arange(len(pelvis))
    lo, hi = np.maximum(index - radius, 0), np.minimum(index + radius, len(pelvis) - 1)
    velocity = (pelvis[hi, :2] - pelvis[lo, :2]) / ((hi - lo) * step)[:, None]
    return joints, positions, velocity, step


def frame_range(window, dt):
    return slice(*(round(time / dt) for time in window))


def planar_angle(vector):
    return np.arctan2(vector[..., 1], vector[..., 0])


def turn_metrics(velocity, dt, windows):
    approach, exit_window = (frame_range(window, dt) for window in windows)
    heading = np.unwrap(planar_angle(velocity))
    start_angle, end_angle = np.mean(heading[approach]), np.mean(heading[exit_window])
    fraction = (heading - start_angle) / (end_angle - start_angle)
    frame = np.arange(len(heading))
    search = (frame >= approach.stop) & (frame < exit_window.stop)
    first = int(np.flatnonzero(search & (fraction >= .1))[0])
    last = int(np.flatnonzero(search & (frame > first) & (fraction >= .9))[0])
    speed = np.linalg.norm(velocity, axis=1)
    return (first, last), {
        'heading_change_deg': abs(float(np.rad2deg(end_angle - start_angle))),
        'central_turn_frames': [first, last],
        'central_turn_s': (last - first) * dt,
        'approach_speed_mps': float(np.mean(speed[approach])),
        'min_turn_speed_mps': float(np.min(speed[first:last+1])),
        'exit_speed_mps': float(np.mean(speed[exit_window])),
    }


def pose_metrics(points, velocity, dt, window):
    hips = points['RightUpLeg'] - points['LeftUpLeg']
    shoulders = points['RightArm'] - points['LeftArm']
    twist = planar_angle(shoulders) - planar_angle(hips)
    twist = np.rad2deg(np.arctan2(np.sin(twist), np.cos(twist)))
    begin, end = window
    speed = np.linalg.norm(velocity[begin:end+1], axis=1)
    pelvis = points['Hips'][begin:end+1, :2]
    shoulder_axis = shoulders[begin:end+1, :2]
    moving = speed >= .20
    shoulder_alignment = np.abs(np.sum(velocity[begin:end+1][moving] * shoulder_axis[moving], axis=1))
    shoulder_alignment /= speed[moving] * np.linalg.norm(shoulder_axis[moving], axis=1)
    support = {}
    length = round(.18 / dt)
    for side in ('Left', 'Right'):
        name = side + 'SoleToe_Estimated_end'
        if name not in points:
            name = side + 'ToeBase_end'
        toe = points[name]
        ground = np.quantile(toe[round(.20/dt):, 2], .10)
        intervals = []
        for frame in range(begin, end-length+1):
            foot = toe[frame:frame+length+1]
            drift = float(np.max(np.linalg.norm(foot[:, :2] - foot[0, :2], axis=1)))
            if np.max(foot[:, 2]) <= ground + .04:
                intervals.append((drift, frame))
        if intervals:
            drift, frame = min(intervals)
            support[side] = {
                'toe_joint': name, 'start_s': frame * dt, 'duration_s': length * dt,
                'toe_max_horizontal_drift_m': drift,
                'pelvis_displacement_m': float(np.linalg.norm(
                    points['Hips'][frame+length, :2] - points['Hips'][frame, :2])),
            }
    return {
        'window_s': [begin * dt, end * dt],
        'pelvis_path_m': float(np.sum(np.linalg.norm(np.diff(pelvis, axis=0), axis=1))),
        'median_pelvis_speed_mps': float(np.median(speed)),
        'peak_abs_shoulder_hip_angle_deg': float(np.max(np.abs(twist[begin:end+1]))),
        'median_abs_travel_shoulder_axis_cosine': float(np.median(shoulder_alignment)),
        'toe_support_candidates': support,
    }


def main():
    source = BATCH / 'work/source'
    results = {}
    for stem in (*TURN_WINDOWS, *HOLD_WINDOWS):
        path = source / f'{stem}.bvh'
        joints, points, velocity, dt = analysis_data(path)
        if stem in TURN_WINDOWS:
            window, turn = turn_metrics(velocity, dt, TURN_WINDOWS[stem])
        else:
            window, turn = tuple(round(t/dt) for t in HOLD_WINDOWS[stem]), {}
        results[stem] = {
            'bvh_sha256': sha256(path.read_bytes()).hexdigest(),
            'frame_count': len(velocity),
            'frame_time_s': dt,
            'skeleton': joints[0].name,
            **turn,
            **pose_metrics(points, velocity, dt, window),
        }
    output = BATCH / 'results/clip_metrics.json'
    output.parent.mkdir(exist_ok=True)
    output.write_text(json.dumps(results, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
