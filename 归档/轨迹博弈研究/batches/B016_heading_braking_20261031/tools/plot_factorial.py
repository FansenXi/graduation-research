"""Render audited physical progress and footprint clearance as SVG and PNG."""
from pathlib import Path
import argparse
import hashlib
import json


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--audit', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    audit = json.loads(args.audit.read_text())
    assert audit['checks']['status'] == 'passed' and audit['run_id'] == args.run.name
    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 10,
                         'svg.fonttype': 'none', 'svg.hashsalt': 'B016_factorial_v1'})
    fig, axes = plt.subplots(1, 2, figsize=(12, 4.7))
    labels = {'legacy_constant': 'Original / 4 candidates', 'legacy_braking': 'Original / + braking',
              'stable_constant': 'Stable / 4 candidates', 'stable_braking': 'Stable / + braking'}
    colors = {'legacy_constant': '#8A94A3', 'legacy_braking': '#C47831',
              'stable_constant': '#4876A0', 'stable_braking': '#5C4887'}
    panels = {}
    for entry in audit['episodes']:
        path = args.run / entry['episode_id'] / 'steps.jsonl'
        assert sha(path) == entry['steps_sha256']
        rows = [json.loads(line) for line in path.read_text().splitlines()]
        factor = entry['factor']; t = [r['time_s'] for r in rows]
        progress = [r['ego_progress_m'] for r in rows]
        clearance = [r['footprint_clearance_m'] for r in rows]
        style = '-' if factor.endswith('braking') else '--'
        axes[0].plot(t, progress, color=colors[factor], linestyle=style, linewidth=1.8, label=labels[factor])
        axes[1].plot(t, clearance, color=colors[factor], linestyle=style, linewidth=1.8)
        axes[0].scatter([t[-1]], [progress[-1]], color=colors[factor], s=25, zorder=4)
        overlaps = [r for r in rows if r['footprint_intersection_area_m2'] > 0]
        if overlaps:
            axes[1].scatter([overlaps[0]['time_s']], [0], marker='x', color='#A63B32', s=65, zorder=5)
        panels[factor] = {'frames': len(rows), 'final_progress_m': progress[-1], 'minimum_clearance_m': min(clearance),
                          'maximum_clearance_m': max(clearance),
                          'first_overlap_time_s': overlaps[0]['time_s'] if overlaps else None,
                          'peak_overlap_area_m2': entry['peak_footprint_intersection_area_m2'],
                          'steps_sha256': entry['steps_sha256']}
    axes[0].axhline(40, color='#263244', linewidth=.9, linestyle=':')
    axes[0].text(1, 40.8, 'Goal: 40 m', fontsize=9, color='#263244')
    axes[0].set_ylim(-1, 45); axes[0].set_ylabel('Ego progress (m)')
    axes[0].set_title('Progress toward the checkpoint', loc='left', pad=12)
    axes[1].set_ylim(-.4, max(p['maximum_clearance_m'] for p in panels.values()) * 1.05)
    axes[1].set_ylabel('Footprint clearance (m)')
    axes[1].set_title('Clearance to the stopped lead vehicle', loc='left', pad=12)
    for ax in axes:
        ax.set_xlim(0, 30); ax.set_xlabel('Simulation time (s)')
        ax.grid(axis='y', color='#E2E6EA'); ax.set_axisbelow(True); ax.tick_params(length=0)
        for side in ['top', 'right', 'left']: ax.spines[side].set_visible(False)
        ax.spines['bottom'].set_color('#CDD3DB')
    fig.suptitle('Stationary-lead factorial: heading stability and braking candidates',
                 x=.065, ha='left', fontsize=15, y=.98)
    handles, names = axes[0].get_legend_handles_labels()
    fig.legend(handles, names, loc='lower center', ncol=4, frameon=False, bbox_to_anchor=(.5, .005), fontsize=9)
    fig.subplots_adjust(left=.065, right=.985, bottom=.19, top=.81, wspace=.22)
    args.out.mkdir(parents=True, exist_ok=True)
    svg, png = args.out / 'stationary_factorial.svg', args.out / 'stationary_factorial.png'
    fig.savefig(svg, metadata={'Date': None}); fig.savefig(png, dpi=180); plt.close(fig)
    receipt = {'status': 'passed', 'run_id': args.run.name, 'audit_sha256': sha(args.audit),
               'plot_script_sha256': sha(Path(__file__)), 'panels': panels,
               'red_cross': 'First actual footprint projection overlap',
               'output_sha256': {'svg': sha(svg), 'png': sha(png)}}
    (args.out / 'figure_receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps({'status': 'passed', 'episodes': 4, 'frames': sum(p['frames'] for p in panels.values())}))


if __name__ == '__main__':
    main()
