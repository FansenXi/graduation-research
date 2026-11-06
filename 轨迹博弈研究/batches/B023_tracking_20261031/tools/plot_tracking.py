"""Render audited speed and stopping trajectories using CPU Matplotlib."""
import argparse
import hashlib
import json
from pathlib import Path

def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--run', type=Path, required=True); parser.add_argument('--audit', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True); args = parser.parse_args()
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    audit = json.loads(args.audit.read_text()); assert audit['status'] == 'passed' and audit['run_id'] == args.run.name
    args.out.mkdir(exist_ok=False)
    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 10, 'svg.fonttype': 'none', 'svg.hashsalt': 'B023_tracking_v1'})
    fig, axes = plt.subplots(3, 2, figsize=(12, 10), gridspec_kw={'width_ratios': [1.35, 1.]})
    labels = {'p': 'P', 'p_hold': 'P + stop hold', 'pi_hold': 'PI + stop hold'}
    colors = {'p': '#64748b', 'p_hold': '#2563eb', 'pi_hold': '#b45309'}
    styles = {'p': '-', 'p_hold': '--', 'pi_hold': '-'}; panels = []
    for index, target in enumerate([1.5, 3., 6.]):
        for proof in audit['episodes']:
            if proof['target_speed_mps'] != target: continue
            path = args.run / proof['episode_id'] / 'frames.jsonl'; assert sha(path) == proof['frames_sha256']
            rows = [json.loads(line) for line in path.read_text().splitlines()]; mode = proof['controller']
            t = [r['time_s'] for r in rows]; speeds = [r['projection']['speed_mps'] for r in rows]
            stops = [r for r in rows if r['time_s'] >= 8.]; origin = stops[0]['projection']['s_m']
            kwargs = dict(color=colors[mode], linestyle=styles[mode], linewidth=2.6 if mode == 'p' else 1.8, alpha=.75 if mode == 'p' else 1.)
            axes[index, 0].plot(t, speeds, label=labels[mode], **kwargs)
            axes[index, 1].plot([r['time_s'] - 8. for r in stops], [r['projection']['s_m'] - origin for r in stops], **kwargs)
            panels.append({'controller': mode, 'target_mps': target, 'frames_sha256': proof['frames_sha256'],
                           'steady_MAE_mps': proof['steady_speed_mae_mps'], 'stop_peak_advance_m': proof['stop_peak_advance_m']})
        axes[index, 0].plot([0., 8., 8., 12.], [target, target, 0., 0.], color='#111827', linestyle=':', linewidth=1.2, label='Target')
        axes[index, 0].axvline(8., color='#cbd5e1', linewidth=.8)
        axes[index, 0].set_xlim(0., 12.); axes[index, 0].set_ylim(-.05, target * 1.2)
        axes[index, 0].set_title(f'Target {target:g} m/s, then stop at 8 s', loc='left', fontsize=11)
        axes[index, 0].set_ylabel('Speed (m/s)'); axes[index, 0].set_xlabel('Simulation time (s)')
        axes[index, 1].set_xlim(0., 4.); axes[index, 1].set_ylabel('Advance after stop command (m)')
        axes[index, 1].set_xlabel('Time after stop command (s)')
        axes[index, 1].set_title(f'Stopping from target {target:g} m/s', loc='left', fontsize=11)
        for axis in axes[index]:
            axis.grid(axis='y', color='#e2e8f0'); axis.set_axisbelow(True); axis.tick_params(length=0)
            for side in ['top', 'right', 'left']: axis.spines[side].set_visible(False)
            axis.spines['bottom'].set_color('#cbd5e1')
    fig.suptitle('Actual speed tracking and stopping in CARLA', x=.075, ha='left', fontsize=17, y=.985)
    handles, names = axes[0, 0].get_legend_handles_labels()
    fig.legend(handles, names, frameon=False, ncol=4, loc='upper left', bbox_to_anchor=(.065, .96))
    fig.subplots_adjust(left=.075, right=.98, top=.9, bottom=.06, hspace=.58, wspace=.3)
    for suffix in ['svg', 'png']: fig.savefig(args.out / ('speed_tracking.' + suffix), dpi=170, facecolor='white')
    result = {'status': 'passed', 'audit_sha256': sha(args.audit), 'panels': panels,
              'outputs': {suffix: sha(args.out / ('speed_tracking.' + suffix)) for suffix in ['svg', 'png']}}
    (args.out / 'figure_data.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({'status': 'passed', 'curves': len(panels), 'outputs': result['outputs']}))


if __name__ == '__main__': main()
