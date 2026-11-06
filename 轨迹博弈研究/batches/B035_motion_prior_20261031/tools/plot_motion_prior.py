"""Plot audited error scales and a fixed-state candidate-risk change as SVG/PNG."""
import argparse
import hashlib
import json
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np


def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--data', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(); data = json.loads(args.data.read_text()); args.out.mkdir(exist_ok=False)
    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 11, 'axes.titlesize': 12,
                         'axes.spines.top': False, 'axes.spines.right': False, 'svg.fonttype': 'none',
                         'svg.hashsalt': 'motion_prior_evidence_v1'})
    colors = ['#687f96', '#9a6589', '#298779']; labels = ['CV', 'MLP', 'MLP + prior']
    fig, axes = plt.subplots(1, 3, figsize=(14, 4.5), gridspec_kw={'width_ratios': [1.05, .9, 1.2]})
    fig.subplots_adjust(left=.055, right=.985, bottom=.22, top=.82, wspace=.36)
    x = np.arange(2); width = .24
    for i, (method, color, label) in enumerate(zip(data['model_order'], colors, labels)):
        values = [data['metrics'][method][key] for key in ['FDE0_2_m', 'FDE1_m']]
        bars = axes[0].bar(x+(i-1)*width, values, width, color=color, label=label)
        axes[0].bar_label(bars, fmt='%.3f', fontsize=9, padding=3)
    axes[0].set(xticks=x, xticklabels=['0.2 s', '1.0 s'], ylim=(0, .27), ylabel='Position error (m)', title='(a) Near-term prediction')
    axes[0].legend(frameon=False, fontsize=9, loc='upper left')
    values = [data['metrics'][m]['ADE6_m'] for m in data['model_order']]
    bars = axes[1].bar(np.arange(3), values, .62, color=colors)
    axes[1].bar_label(bars, fmt='%.3f', fontsize=10, padding=4)
    axes[1].set(xticks=np.arange(3), xticklabels=['CV', 'MLP', 'MLP\n+ prior'], ylim=(0, 1.65), ylabel='ADE over 0.2-6.0 s (m)', title='(b) Six-second trajectory')
    x = np.arange(4); width = .34; state = data['fixed_state']
    for offset, key, color, label in [(-.5, 'original_overlap_s', colors[1], 'MLP'), (.5, 'prior_overlap_s', colors[2], 'MLP + prior')]:
        bars = axes[2].bar(x+offset*width, state[key], width, color=color)
        axes[2].bar_label(bars, fmt='%.1f', fontsize=9, padding=3)
    axes[2].set(xticks=x, xticklabels=['cruise', 'slow', 'stop', 'model'], ylim=(0, 2.7),
                ylabel='Predicted overlap (s)', title='(c) Replanning at t=8.0 s (P)')
    axes[2].text(.97, .91, 'Chosen speed\n6.0 to 0.0 m/s', transform=axes[2].transAxes, ha='right', va='top', fontsize=11, color='#233b4b')
    for ax in axes:
        ax.set_axisbelow(True); ax.grid(axis='y', color='#dce3e8', linewidth=.7)
        ax.tick_params(axis='x', length=0)
    fig.text(.055, .95, 'Current motion prior: prediction and decision evidence', fontsize=16, weight='bold', color='#203a4e')
    fig.text(.055, .06, '536 development windows; equal trace-cluster weights within each traffic class. Panel (c): one fixed recorded state.', fontsize=10, color='#556775')
    for suffix in ['svg', 'png']:
        fig.savefig(args.out/('motion_prior_evidence.'+suffix), dpi=160, facecolor='white', metadata={'Date': None} if suffix == 'svg' else None)
    plt.close(fig)
    proof = {'status': 'rendered', 'data_sha256': sha(args.data), 'plot_source_sha256': sha(Path(__file__)),
             'source_evidence_sha256': data['source_evidence_sha256'],
             'figure_sha256': {suffix: sha(args.out/('motion_prior_evidence.'+suffix)) for suffix in ['svg', 'png']}}
    (args.out/'figure_receipt.json').write_text(json.dumps(proof, indent=2)+'\n')
    print(json.dumps({'status': 'rendered', 'figures': ['svg', 'png']}))


if __name__ == '__main__': main()
