"""Draw error and intervention evidence from frozen, audited response predictions."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    for name in ['run', 'audit', 'projection', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args()
    audit = read(args.audit); projection = read(args.projection)
    assert audit['status'] == projection['status'] == 'passed'
    assert projection['audit_sha256'] == sha(args.audit)
    raw_path = args.run/'test_predictions.npz'; projected_path = args.projection.parent/'projected_predictions.npz'
    raw = np.load(raw_path); projected = np.load(projected_path)
    assert projection['predictions_sha256'] == sha(projected_path)
    assert np.array_equal(raw['test_indices'], projected['test_indices'])
    source = read(args.run/'evaluation.json'); pairs = read(args.run/'data/intervention_pairs.json')['pairs']
    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 10, 'axes.spines.top': False,
                         'axes.spines.right': False, 'svg.fonttype': 'none'})
    colors = {'cv': '#778494', 'rule_conditional': '#d5963a', 'unconditioned': '#b85659', 'conditional': '#336ba5'}
    order = ['cv', 'rule_conditional', 'unconditioned', 'conditional']
    names = ['Constant velocity', 'Rule response', 'MLP without action', 'MLP with action']
    args.out.mkdir(parents=True, exist_ok=False)
    fig, axes = plt.subplots(1, 2, figsize=(11.8, 4.7), gridspec_kw={'width_ratios': [1.1, 1]})
    values = [source['metrics'][k]['family_macro']['ADE6_m'] for k in order]
    axes[0].barh(names[::-1], values[::-1], color=[colors[k] for k in order[::-1]], height=.58)
    for index, value in enumerate(values[::-1]):
        axes[0].text(value+.025, index, f'{value:.3f}', va='center')
    for mode, row in [('unconditioned', 1), ('conditional', 0)]:
        value = projection['metrics'][mode]['family_macro']['ADE6_m']
        axes[0].plot(value, row, 'o', mfc='white', mec='black', ms=7)
    axes[0].plot([], [], 'o', mfc='white', mec='black', label='With route / speed constraints')
    axes[0].set(xlabel='6-second average displacement error (m)', title='Equal weight for each participant family', xlim=(0, 1.65))
    axes[0].legend(loc='lower right', fontsize=8, frameon=False)
    families = ['vehicle_merge', 'pedestrian_cross', 'bicycle_cross']; x = np.arange(3)
    for index, method in enumerate(order):
        y = [source['metrics'][method]['by_family'][family]['ADE6_m'] for family in families]
        axes[1].bar(x+(index-1.5)*.19, y, width=.18, color=colors[method], label=names[index])
    axes[1].set(xticks=x, xticklabels=['Merging car', 'Pedestrian', 'Bicycle'], ylabel='6-second ADE (m)', title='Held-out trajectories by family')
    axes[1].legend(fontsize=8, frameon=False)
    fig.suptitle('Frozen response models: 536 windows from 27 held-out episodes', fontsize=13)
    fig.tight_layout(rect=(0, 0, 1, .93))
    for extension in ['svg', 'png']:
        fig.savefig(args.out/('response_errors.'+extension), dpi=170, facecolor='white')
    plt.close(fig)
    fig, axes = plt.subplots(1, 3, figsize=(12.8, 4.1), sharey=True)
    time = np.arange(31)*.2; positions = {int(k): index for index, k in enumerate(raw['test_indices'])}; curves = []
    for ax, pair in zip(axes, pairs):
        left, right = [positions[k] for k in pair['dataset_anchor_indices']]
        axis = 0 if pair['family'] == 'vehicle_merge' else 1; direction = 1 if axis == 0 else -1
        plot_values = {}
        for label, array, style, color in [
            ('Observed', raw['target'], '-', '#20242a'),
            ('Conditional MLP', raw['conditional'], '--', colors['conditional']),
            ('Conditional + constraints', projected['conditional'], '-', '#47997c'),
            ('MLP without action', raw['unconditioned'], ':', colors['unconditioned'])]:
            effect = np.r_[0., direction*(array[right, :, axis]-array[left, :, axis])]
            ax.plot(time, effect, style, color=color, linewidth=2, label=label); plot_values[label] = effect.tolist()
        ax.axhline(0, color='#c9ced4', linewidth=.7); ax.set(xlabel='Time after action split (s)', title=pair['family'].replace('_', ' ').title())
        ax.grid(axis='y', alpha=.16); curves.append({'family': pair['family'], 'effect_yield_minus_hold_m': plot_values})
    axes[0].set_ylabel('Change in other participant progress (m)')
    axes[-1].legend(frameon=False, fontsize=8)
    fig.suptitle('Same past state, different executed ego actions', fontsize=13)
    fig.tight_layout(rect=(0, 0, 1, .92))
    for extension in ['svg', 'png']:
        fig.savefig(args.out/('paired_action_effects.'+extension), dpi=170, facecolor='white')
    plt.close(fig)
    inputs = [args.audit, args.projection, raw_path, projected_path, args.run/'evaluation.json', args.run/'data/intervention_pairs.json']
    outputs = sorted(args.out.glob('*.svg'))+sorted(args.out.glob('*.png'))
    receipt = {'status': 'passed', 'source_sha256': sha(Path(__file__)), 'matplotlib': matplotlib.__version__,
               'inputs': {str(p): sha(p) for p in inputs}, 'outputs': {p.name: sha(p) for p in outputs},
               'raw_family_macro_ADE6_m': dict(zip(order, values)), 'time_s': time.tolist(), 'paired_curves': curves}
    (args.out/'figure_data.json').write_text(json.dumps(receipt, indent=2, allow_nan=False)+'\n', 'utf-8')
    print(json.dumps({'status': 'passed', 'plots': len(outputs), 'paired_curves': len(curves)}))


if __name__ == '__main__':
    main()
