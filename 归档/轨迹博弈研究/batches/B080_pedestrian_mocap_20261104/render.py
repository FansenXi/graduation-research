"""Render synchronized views of three measured motion clips."""

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from audit import BATCH, analysis_data


CLIPS = (
    ('16_17', 1.65, '行走左转', 'CMU 16_17'),
    ('47_01', 1.55, '行走折返', 'CMU 47_01'),
    ('normal_sidestep', 4.05, '侧步', 'HOLD normal_sidestep'),
)
BODY = (
    ('Hips', 'Spine', 'Neck', 'Head'),
    ('Spine', 'LeftArm', 'LeftForeArm', 'LeftHand'),
    ('Spine', 'RightArm', 'RightForeArm', 'RightHand'),
    ('Hips', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase_end'),
    ('Hips', 'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase_end'),
)
INK = '#192c3a'
TEAL = '#087c78'
FPS = 20
DURATION = 2.5


def font(size, bold=False):
    name = 'msyhbd.ttc' if bold else 'msyh.ttc'
    return ImageFont.truetype(str(Path('C:/Windows/Fonts') / name), size)


def prepare(stem, start):
    _, points, velocity, dt = analysis_data(BATCH / 'work/source' / f'{stem}.bvh')
    frames = np.rint((start + np.arange(int(FPS*DURATION))/FPS) / dt).astype(int)
    hip = points['Hips'][frames]
    ground = hip.copy()
    ground[:, 2] = 0
    center = (ground.max(axis=0) + ground.min(axis=0)) / 2
    x = np.array([.81, .59, 0.])
    y = np.array([-.22, .30, .93])
    basis = np.stack((x, -y), axis=1)
    projected = {key: 101 * ((value[frames] - center) @ basis) for key, value in points.items()}
    trace = 101 * ((ground - center) @ basis)
    return projected, trace, np.linalg.norm(velocity[frames], axis=1)


def main():
    data = [prepare(stem, start) for stem, start, _, _ in CLIPS]
    images = []
    large, small = font(23, True), font(15)
    for frame in range(int(DURATION*FPS)):
        image = Image.new('RGB', (936, 392), '#f5f7f7')
        draw = ImageDraw.Draw(image)
        for index, ((_, _, title, source), (joints, trace, speed)) in enumerate(zip(CLIPS, data)):
            left = 12 + index*308
            draw.rounded_rectangle((left, 12, left+296, 380), radius=12, fill='white', outline='#d9e3e4')
            draw.text((left+17, 26), title, fill=INK, font=large)
            draw.text((left+17, 59), source, fill='#49626c', font=small)
            origin = np.array([left+148, 299])
            draw.line([tuple(v) for v in trace+origin], fill='#c1dcdb', width=3)
            if frame:
                draw.line([tuple(v) for v in trace[:frame+1]+origin], fill=TEAL, width=3)
            for chain, color in zip(BODY, (INK, TEAL, '#bd5a39', TEAL, '#bd5a39')):
                coords = [tuple(joints[name][frame]+origin) for name in chain]
                draw.line(coords, fill=color, width=4, joint='curve')
                for x, y in coords[:-1]:
                    draw.ellipse((x-3, y-3, x+3, y+3), fill=color)
            x, y = joints['Head'][frame]+origin
            draw.ellipse((x-8, y-12, x+8, y+4), fill=INK)
            draw.text((left+17, 350), f'{frame/FPS:.2f} 秒     骨盆速度 {speed[frame]:.2f} 米/秒',
                      fill='#49626c', font=small)
        images.append(image)
    output = BATCH / 'results/motion_preview.gif'
    images[0].save(output, save_all=True, append_images=images[1:],
                   duration=[50]*(len(images)-1)+[600], loop=0, optimize=True)


if __name__ == '__main__':
    main()
