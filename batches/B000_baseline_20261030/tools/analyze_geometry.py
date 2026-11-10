"""Audit instantaneous geometry, contact channels and paired reset behavior."""
from __future__ import annotations
import argparse
import hashlib
import json
import math
from pathlib import Path


def read(path):
    return json.loads(path.read_text('utf-8'))


def write(path, value):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')


def angle_error(a,b):
    return abs((a-b+180)%360-180)


def reset_comparison(left,right):
    comparisons={}
    for role in ['ego','other']:
        a,b=left[role],right[role]
        position=math.dist(a['position_m'],b['position_m'])
        velocity=math.dist(a['velocity_mps'],b['velocity_mps'])
        rotation=max(angle_error(x,y) for x,y in zip(a['rotation_deg'],b['rotation_deg']))
        comparisons[role]={'position_difference_m':position,'velocity_difference_mps':velocity,
            'maximum_rotation_difference_deg':rotation,
            'within_initial_tolerance':position<=.01 and velocity<=.01 and rotation<=.1}
    comparisons['same_route']=left['route']==right['route']
    comparisons['passed']=comparisons['same_route'] and all(comparisons[r]['within_initial_tolerance'] for r in ['ego','other'])
    return comparisons


def witness_svg(row, destination):
    """Render the measured polygons as a small engineering diagram."""
    geometry=row['geometry']
    ego=geometry['ego_polygon_world_xy_m']; other=geometry['other_polygon_world_xy_m']
    points=ego+other
    xmin=min(p[0] for p in points)-.4; xmax=max(p[0] for p in points)+.4
    ymin=min(p[1] for p in points)-.4; ymax=max(p[1] for p in points)+.4
    scale=min(700/(xmax-xmin),420/(ymax-ymin))
    def point(p):return 50+(p[0]-xmin)*scale,65+(p[1]-ymin)*scale
    svg=['<svg xmlns="http://www.w3.org/2000/svg" width="800" height="560" viewBox="0 0 800 560">',
        '<rect width="800" height="560" fill="white"/>',
        f'<text x="32" y="32" font-family="sans-serif" font-size="19">Measured footprints at step {row["step"]}</text>']
    for polygon,color,label in [(ego,'#2468b4','Ego'),(other,'#d77817','Bicycle')]:
        coords=' '.join(f'{x:.3f},{y:.3f}' for x,y in map(point,polygon))
        svg.append(f'<polygon points="{coords}" fill="{color}" fill-opacity="0.22" stroke="{color}" stroke-width="2"/>')
        cx=sum(p[0] for p in polygon[:-1])/len(polygon[:-1])
        cy=sum(p[1] for p in polygon[:-1])/len(polygon[:-1])
        x,y=point((cx,cy))
        svg.append(f'<text x="{x:.2f}" y="{y:.2f}" fill="{color}" font-family="sans-serif" font-size="15">{label}</text>')
    svg += [f'<text x="32" y="520" font-family="sans-serif" font-size="15">Intersection area {geometry["intersection_area_m2"]:.6f} m²; +x right, +y down; scale {scale:.1f} px/m</text>',
            '</svg>']
    destination.write_text('\n'.join(svg),'utf-8')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--audit',type=Path,required=True)
    parser.add_argument('--contact',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    for run in [args.audit,args.contact]:
        assert read(run/'status.json')['stage']=='passed'
        devices=read(run/'renderer_gpu_attribution.json')
        assert devices and all(d['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487' for d in devices)
        for name,digest in read(run/'source_sha256.json').items():
            assert hashlib.sha256((run/'source'/name).read_bytes()).hexdigest()==digest
    pilot=read(args.audit/'pilot_summary.json')
    assert pilot['completed']==pilot['expected']==2
    summaries=[]; trajectories=[]; initials=[]
    for episode in pilot['episodes']:
        directory=args.audit/episode['episode_id']
        rows=[json.loads(l) for l in (directory/'steps.jsonl').read_text().splitlines()]
        assert len(rows)==episode['steps']
        assert all(b['frame']==a['frame']+1 for a,b in zip(rows,rows[1:]))
        assert all(abs(b['simulation_time_s']-a['simulation_time_s']-.05)<1e-5 for a,b in zip(rows,rows[1:]))
        minimum=None
        for row in rows:
            minimum=row['footprint_clearance_m'] if minimum is None else min(minimum,row['footprint_clearance_m'])
            assert abs(minimum-row['min_footprint_clearance_m'])<1e-8
            assert row['action_applies_from_frame']==row['frame']+1
        overlap=[r for r in rows if r['geometry']['intersection_area_m2']>0]
        peak=max(rows,key=lambda r:r['geometry']['intersection_area_m2'])
        summary={k:episode[k] for k in ['episode_id','status','steps','route_progress_m','simulation_duration_s',
            'min_footprint_clearance_m','first_zero_clearance_step','peak_footprint_intersection_area_m2',
            'ego_collision_events','other_collision_events']}
        summary.update(positive_area_overlap_steps=[r['step'] for r in overlap],
            other_activation_step=next((r['step'] for r in rows if r['other_active']),None),
            first_frame_png_sha256=hashlib.sha256((directory/'front_first.png').read_bytes()).hexdigest())
        summaries.append(summary); trajectories.append(rows); initials.append(read(directory/'initial_state.json'))
        if overlap:
            write(args.out/(episode['episode_id']+'_peak_witness.json'),peak)
            witness_svg(peak,args.out/(episode['episode_id']+'_footprints.svg'))
    reset=reset_comparison(*initials)
    paired={}
    for role in ['ego','other']:
        distances=[math.dist(a[role]['position_m'][:2],b[role]['position_m'][:2])
                   for a,b in zip(*trajectories)]
        paired[role]={'common_steps':len(distances),'xy_rmse_m':math.sqrt(sum(d*d for d in distances)/len(distances)),
            'maximum_xy_difference_m':max(distances)}
    contact=read(args.contact/'contact_checks/contact_summary.json')
    assert len(contact['checks'])==2
    channels=all(c['both_sensors_observed_contact'] for c in contact['checks'])
    from PIL import Image
    import numpy as np
    first_images=[np.asarray(Image.open(args.audit/e['episode_id']/'front_first.png').convert('RGB'),dtype=np.int16)
                  for e in pilot['episodes']]
    delta=np.abs(first_images[0]-first_images[1])
    image_comparison={'same_pixels':bool(np.array_equal(*first_images)),
        'mean_absolute_channel_difference_0_255':float(delta.mean()),
        'fraction_pixels_with_any_difference':float(np.any(delta,axis=2).mean()),
        'maximum_channel_difference_0_255':int(delta.max())}
    write(args.out/'geometry_audit_summary.json',{'episodes':summaries,'reset_comparison':reset,
        'closed_loop_repeat_difference':paired,'collision_positive_controls':contact,
        'first_rgb_repeat_comparison':image_comparison,
        'both_collision_channels_verified':channels,
        'frame_and_running_minimum_checks':'passed',
        'measurement_convention':{'collision':'Event from either collision sensor; retain actor type and impulse.',
            'footprint_overlap':'Positive area intersection of projected 3D bounding boxes, reported separately.',
            'near_miss':'Instantaneous geometry and motion record, with the first event and peak witness.'}})
    print(json.dumps({'reset_passed':reset['passed'],'collision_channels_verified':channels,
        'episodes':summaries,'repeat_difference':paired},ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
