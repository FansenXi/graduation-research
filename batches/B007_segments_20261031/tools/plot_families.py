"""Export the audited family comparison and resumption streaks as SVG and PNG."""
from pathlib import Path
import argparse
import hashlib
import json
import statistics

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D
import numpy as np


def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--comparison', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    source = json.loads(args.comparison.read_text('utf-8'))
    assert source['checks']['status'] == 'passed' and len(source['episodes']) == 24
    rows = source['episodes']
    assert all(e['status'] == 'completed' and not e['collision'] for e in rows)
    families = ['vehicle_merge', 'pedestrian_cross', 'bicycle_cross']
    labels = ['Vehicle merge', 'Pedestrian crossing', 'Bicycle crossing']
    seeds = [97, 103]
    methods = [('cv', 'constant', 'CV', '#376a9d'),
               ('response', 'constant', 'Response', '#d18a33'),
               ('response', 'segments', 'Response + segments', '#35968b')]
    data = []
    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 10, 'axes.titlesize': 12,
                         'axes.labelsize': 10, 'svg.fonttype': 'none', 'axes.spines.top': False,
                         'axes.spines.right': False, 'axes.edgecolor': '#7c8590'})
    fig, axes = plt.subplots(1, 2, figsize=(11.5, 4.4), gridspec_kw={'width_ratios': [1.65, 1.]})
    for ax in axes:
        ax.set_axisbelow(True)
        ax.grid(axis='y', color='#e4e8ec', linewidth=.7)
    width = .24
    for index, (method, library, label, color) in enumerate(methods):
        means = []
        for family in families:
            selected = sorted([r for r in rows if r['family'] == family and r['method'] == method and r['initial_variant'] == library], key=lambda r: r['seed'])
            assert [r['seed'] for r in selected] == seeds
            values = [r['both_goal_time_s'] for r in selected]
            if method == 'cv':
                other = sorted([r for r in rows if r['family'] == family and r['method'] == method and r['initial_variant'] == 'segments'], key=lambda r: r['seed'])
                assert values == [r['both_goal_time_s'] for r in other]
            means.append(statistics.mean(values))
            data.append({'family': family, 'method': method, 'library': library, 'joint_times_s': dict(zip(seeds, values)), 'mean_s': means[-1]})
        positions = np.arange(len(families)) + (index - 1) * width
        bars = axes[0].bar(positions, means, width=width * .92, color=color, label=label, alpha=.9)
        for fi, bar in enumerate(bars):
            values = data[-len(families) + fi]['joint_times_s']
            axes[0].text(bar.get_x() + bar.get_width() / 2, max(bar.get_height() + .35, max(values.values()) + .5),
                         f'{bar.get_height():.3f}', ha='center', va='bottom', fontsize=8, color='#303842')
            for si, seed in enumerate(seeds):
                axes[0].scatter(positions[fi] + (-.035 if si == 0 else .035), values[seed],
                                marker='o' if si == 0 else 's', s=16, facecolors='white',
                                edgecolors='#26313d', linewidths=.7, zorder=3)
    axes[0].set_xticks(np.arange(3), labels)
    axes[0].set_ylim(0, 25.3)
    axes[0].set_ylabel('Both goals completed (s)')
    axes[0].set_title('A  Completion by participant family', loc='left', pad=30)
    axes[0].legend(frameon=False, fontsize=9, ncol=3, loc='lower left', bbox_to_anchor=(-.015, 1.005), handlelength=1.3, columnspacing=1.)
    streaks = []
    for fi, family in enumerate(families):
        selected = sorted([r for r in rows if r['family'] == family and r['method'] == 'response' and r['initial_variant'] == 'segments'], key=lambda r: r['seed'])
        values = [r['maximum_resumption_deferral_s'] for r in selected]
        assert len(values) == 2
        for si, value in enumerate(values):
            axes[1].scatter(fi + (-.07 if si == 0 else .07), value, marker='o' if si == 0 else 's',
                            s=46, facecolors='#35968b', edgecolors='#215b55', linewidths=.8, zorder=3)
        axes[1].plot([fi - .19, fi + .19], [statistics.mean(values)] * 2, color='#26313d', linewidth=1.8)
        streaks.append({'family': family, 'seed_streaks_s': dict(zip(seeds, values)), 'mean_s': statistics.mean(values)})
    axes[1].set_xticks(np.arange(3), ['Vehicle', 'Pedestrian', 'Bicycle'])
    axes[1].set_ylim(-.1, 2.85)
    axes[1].set_ylabel('Resumption-plan streak (s)')
    axes[1].set_title('B  Response + segments', loc='left', pad=30)
    handles = [Line2D([], [], marker=marker, linestyle='', markerfacecolor='white', markeredgecolor='#26313d', label=f'Seed {seed}') for marker, seed in [('o', 97), ('s', 103)]]
    handles.append(Line2D([], [], color='#26313d', linewidth=1.8, label='Mean'))
    axes[1].legend(handles=handles, frameon=False, fontsize=9, ncol=3, loc='lower left', bbox_to_anchor=(-.02, 1.005), handlelength=1.2, columnspacing=.9)
    fig.subplots_adjust(left=.065, right=.985, bottom=.16, top=.79, wspace=.32)
    args.out.mkdir(exist_ok=True, parents=True)
    svg = args.out / 'family_candidates.svg'
    png = args.out / 'family_candidates.png'
    fig.savefig(svg, metadata={'Date': None})
    fig.savefig(png, dpi=180)
    plt.close(fig)
    result = {'status': 'generated', 'comparison_sha256': sha(args.comparison), 'analysis_script_sha256': sha(Path(__file__)),
              'matplotlib_version': matplotlib.__version__, 'completion_data': data, 'resumption_streak_data': streaks,
              'artifacts': {p.name: sha(p) for p in [svg, png]}, 'visual_review': 'pending'}
    (args.out / 'figure_sources.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({'status': result['status'], 'data_groups': len(data), 'streak_groups': len(streaks)}))


if __name__ == '__main__': main()
