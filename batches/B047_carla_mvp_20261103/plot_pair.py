"""Plot executed hold/yield pairs from the audited physical traces."""
import argparse
import json
import math
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt


def read_trace(root, name):
    path = root / 'core' / name / name / 'steps.jsonl'
    time, ego, pedestrian = [], [], []
    with path.open(encoding='utf-8') as stream:
        for line in stream:
            world = json.loads(line)['world_frame']
            time.append(world['time_ns'] / 1e9)
            ego.append(math.hypot(*world['actors']['ego']['velocity_sl_m']))
            pedestrian.append(world['actors']['ped_01']['position_sl_m'][1])
    return time, ego, pedestrian


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('run', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    plt.rcParams.update({'font.family': ['Microsoft YaHei', 'DejaVu Sans'],
                         'axes.unicode_minus': False, 'font.size': 11,
                         'axes.spines.top': False, 'axes.spines.right': False,
                         'axes.edgecolor': '#84929e', 'text.color': '#172a39',
                         'axes.labelcolor': '#172a39'})
    fig, axes = plt.subplots(2, 2, figsize=(10, 5.8), sharex=True, sharey='row')
    colors = {'hold': '#176e99', 'yield': '#ad4d2f'}
    labels = {'hold': '自车继续行驶', 'yield': '自车减速停车'}
    for col, (policy, title) in enumerate([('rule', '规则 NPC'), ('belief', '信念 NPC')]):
        speed, lateral = axes[:, col]
        speed.set_title(title, loc='left', fontweight='bold', pad=10)
        lateral.axhspan(-1.75, 1.75, color='#e9edf0', zorder=0)
        for ax in (speed, lateral):
            ax.axvline(2, color='#77848e', linestyle=':', linewidth=1)
            ax.grid(axis='y', alpha=.20)
        for method in ('hold', 'yield'):
            t, ego, ped = read_trace(args.run, f'{policy}_{method}_s1841')
            speed.plot(t, ego, color=colors[method], label=labels[method], linewidth=2)
            lateral.plot(t, ped, color=colors[method], linewidth=2)
        lateral.set_xlabel('仿真时间（秒）')
    axes[0, 0].set_ylabel('自车速度（米/秒）')
    axes[1, 0].set_ylabel('行人横向位置（米）')
    handles, names = axes[0, 0].get_legend_handles_labels()
    fig.legend(handles, names, loc='upper right', bbox_to_anchor=(.985, .985),
               frameon=False, ncol=2)
    fig.text(.11, .958, '自车动作与行人横穿', fontweight='bold', fontsize=16)
    fig.text(.11, .02, '种子 1841。竖虚线标出自车分段指令开始分化的时刻，灰带为自车车道。', fontsize=9)
    fig.subplots_adjust(left=.11, right=.97, top=.86, bottom=.12, wspace=.13, hspace=.25)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(args.output)
    fig.savefig(args.output.with_suffix('.png'), dpi=130)
    plt.close(fig)


if __name__ == '__main__':
    main()
