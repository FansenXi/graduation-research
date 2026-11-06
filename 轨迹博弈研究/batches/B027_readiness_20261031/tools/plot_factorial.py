"""Plot all audited readiness/gap cells with task time and physical clearance."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--comparison', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(); data = json.loads(args.comparison.read_text()); assert data['status'] == 'passed' and len(data['cases']) == 24
    methods = ['cv', 'response', 'response_unconditioned']; variants = ['early_small', 'early_large', 'late_small', 'late_large']
    indexed = {(x['variant'], x['post_handoff_controller'], x['method']): x for x in data['cases']}
    assert len(indexed) == 24 and all(x['status'] == 'completed' and not x['collision'] for x in data['cases'])
    colors = ['#7e8b9a', '#366fa5', '#b95858']; names = ['Constant velocity', 'Rule response with action', 'Rule response without action']
    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 10, 'svg.fonttype': 'none', 'axes.spines.top': False, 'axes.spines.right': False})
    fig, axes = plt.subplots(2, 2, figsize=(13.8, 8.2)); x = np.arange(4); series = []
    for row, controller in enumerate(['p_hold', 'pi_hold']):
        for col, metric in enumerate(['both_goals_time_s', 'minimum_clearance_m']):
            ax = axes[row, col]
            for index, method in enumerate(methods):
                values = [indexed[v, controller, method][metric] for v in variants]
                centers = x+(index-1)*.24; ax.bar(centers, values, width=.225, color=colors[index], label=names[index])
                for center, value in zip(centers, values):
                    ax.text(center, value+(.3 if col == 0 else .025), f'{value:.1f}' if col == 0 else f'{value:.2f}', ha='center', va='bottom', fontsize=8)
                series.append({'controller': controller, 'metric': metric, 'method': method, 'values': values})
            ax.set_xticks(x); ax.set_xticklabels(['Early\nSmall gap', 'Early\nLarge gap', 'Late\nSmall gap', 'Late\nLarge gap'])
            ax.set_ylim(0, 30.8 if col == 0 else 1.8); ax.grid(axis='y', alpha=.15); ax.set_axisbelow(True)
            ax.set_title(('P with stop hold' if row == 0 else 'PI with stop hold')+' — '+('both goals' if col == 0 else 'closest approach'))
            ax.set_ylabel('Time (s)' if col == 0 else 'Minimum footprint clearance (m)')
    handles, labels = axes[0, 0].get_legend_handles_labels(); fig.legend(handles, labels, loc='upper center', bbox_to_anchor=(.5, .94), ncol=3, frameon=False)
    fig.suptitle('Hidden readiness and accepted gap: 24 matched-handoff closed-loop cases', fontsize=14)
    fig.text(.5, .013, 'Handoff at 7.0 s · NPC ready at 7.1 / 7.5 s · Accepted gap 3.3 / 4.3 s · All cases completed with no contact', ha='center', fontsize=10)
    fig.tight_layout(rect=(0, .04, 1, .9)); args.out.mkdir(parents=True, exist_ok=False)
    for extension in ['svg', 'png']:
        fig.savefig(args.out/('readiness_gap.'+extension), dpi=165, facecolor='white')
    plt.close(fig)
    outputs = {name: sha(args.out/name) for name in ['readiness_gap.svg', 'readiness_gap.png']}
    (args.out/'figure_data.json').write_text(json.dumps({'status': 'passed', 'comparison_sha256': sha(args.comparison),
        'script_sha256': sha(Path(__file__)), 'matplotlib': matplotlib.__version__, 'variants': variants, 'series': series, 'outputs': outputs}, indent=2)+'\n')
    print(json.dumps({'status': 'passed', 'cases': len(indexed), 'plots': 2}))


if __name__ == '__main__':
    main()
