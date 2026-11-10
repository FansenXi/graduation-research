"""Compare actual CARLA trajectories, rendering and contact across each pose pair."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageFont

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def maximum_gap(left, right):
    return float(np.max(np.linalg.norm(np.asarray(left)-np.asarray(right),axis=1)))


def measure(trace):
    rows = trace['rows']
    support = trace['support']
    toe = 'crl_toeEnd__'+support['side'][0]
    first,last = support['relative_s']
    support_points = [row['bones'][toe] for row in rows
                      if toe in row['bones'] and first-.025 <= row['time_s'] <= last+.025]
    points = [point[:2] for point in support_points]
    positions = np.asarray([row['walker_xyz'][:2] for row in rows])
    targets = np.asarray([row['target_xyz'][:2] for row in rows])
    errors = np.linalg.norm(positions-targets,axis=1)
    start = rows[0]['native_frame']-1
    mask_width = [row['mask_bbox'][2]-row['mask_bbox'][0]+1 if row['mask_bbox'] else None for row in rows]
    return {'frames':len(rows),'tracking_rmse_m':float(np.sqrt(np.mean(errors**2))),
            'tracking_peak_m':float(np.max(errors)),
            'low_toe_window_frames':len(points),
            'toe_drift_m':maximum_gap(points,[points[0]]*len(points)) if len(points)>1 else None,
            'toe_world_height_range_m':[min(p[2] for p in support_points),max(p[2] for p in support_points)] if points else None,
            'contact_frames':sorted({e['native_frame']-start for e in trace['contacts']}),
            'peak_contact_impulse':max((float(np.linalg.norm(e['impulse'])) for e in trace['contacts']),default=None),
            'mask_widths_px':mask_width,'mask_pixels':[row['mask_pixels'] for row in rows]}


def render(run, name, output, common_frames):
    fonts = Path('C:/Windows/Fonts')
    font = ImageFont.truetype(str(fonts/'msyh.ttc'),18)
    frames = []
    for index in sorted(set(range(1,common_frames+1,2)) | {common_frames}):
        canvas = Image.new('RGB',(800,256),'#eff3f3')
        draw = ImageDraw.Draw(canvas)
        for arm, label, x in (('native','原生姿态',0),('mocap','动捕重定向',400)):
            with Image.open(run/f'{name}_{arm}'/'rgb'/f'{index:03d}.png') as image:
                canvas.paste(image.convert('RGB').resize((400,225)),(x,31))
            draw.text((x+12,3),label,fill='#153540',font=font)
        draw.text((712,3),f'{index*.05:.2f} s',fill='#153540',font=font)
        frames.append(canvas)
    frames[0].save(output/f'{name}.gif',save_all=True,append_images=frames[1:],loop=0,duration=100,optimize=True)


def audit(run):
    dispatch = read(BATCH/'records/dispatch.json')
    source_commit = dispatch.get('run_sources',{}).get(run.name,dispatch['source_commit'])
    archive_line_ending_conversions = []
    for name, digest in read(run/'source_sha256.json').items():
        rel = ('src/' if name.startswith('trajectory_game/') else BATCH.relative_to(ROOT).as_posix()+'/')+name
        blob = subprocess.check_output(['git','show',f'{source_commit}:{rel}'],cwd=ROOT)
        snapshot = (run/'source'/name).read_bytes()
        if sha256(snapshot).hexdigest() != digest:
            raise ValueError(f'frozen snapshot hash mismatch: {name}')
        if blob == snapshot:
            continue
        if name.startswith('trajectory_game/') and snapshot.replace(b'\r\n',b'\n') == blob:
            archive_line_ending_conversions.append(name)
        else:
            raise ValueError(f'frozen source hash mismatch: {name}')
    gpu = read(run/'renderer_gpu_attribution.json')
    if not gpu or any(row['gpu_uuid'] != dispatch['physical_gpu_uuid'] for row in gpu):
        raise ValueError('wrong render GPU')
    if read(run/'status.json')['stage'] != 'passed' or read(run/'cleanup.log')['remaining']:
        raise ValueError('run or cleanup did not pass')
    clips = read(BATCH/'configs/clips.json')
    config = read(run/'config.json')
    protocol = config['baseline_protocol']
    expected_protocol = Path(config['baseline_protocol_path']).name
    if protocol != read(BATCH/'configs'/expected_protocol):
        raise ValueError('run protocol differs from recorded input')
    groups = dict.fromkeys(case['id'].rsplit('_',1)[0] for case in protocol['cases'])
    results = {}
    previews = BATCH/'work/previews'
    previews.mkdir(parents=True,exist_ok=True)
    for name in groups:
        contact_probe = name.startswith('contact')
        raw, measured = [], []
        for arm in ('native','mocap'):
            folder = run/f'{name}_{arm}'
            trace = read(folder/'trace.json')
            case = next(case for case in protocol['cases'] if case['id']==f'{name}_{arm}')
            clip = clips[case['clip']]
            rows = trace['rows']
            if trace['case'] != case or trace['bvh_sha256']!=clip['bvh_sha256']:
                raise ValueError(f'{name}_{arm}: case input differs')
            full_frames = len(clip['source_frames'])-1
            if len(list((folder/'rgb').glob('*.png'))) != len(rows):
                raise ValueError(f'{name}_{arm}: incomplete physical or camera frames')
            if (not contact_probe and len(rows) != full_frames) or (contact_probe and not trace['contacts']):
                raise ValueError(f'{name}_{arm}: incomplete motion or missing contact receipt')
            for i,row in enumerate(rows,1):
                if row['frame']!=i or row['native_frame']!=rows[0]['native_frame']+i-1 or row['source_frame']!=clip['source_frames'][i]:
                    raise ValueError(f'{name}_{arm}: frame mismatch at {i}')
            raw.append(rows)
            measured.append(measure(trace))
        native,mocap = raw
        common = min(len(native),len(mocap))
        widths = [(i+1,n,m) for i,(n,m) in enumerate(zip(*(row['mask_widths_px'] for row in measured))) if n and m]
        first_contact = min((i for row in measured for i in row['contact_frames']),default=common+1)
        before = max(1,first_contact-1)
        metrics = {
            'native':measured[0], 'mocap':measured[1],
            'precontact_walker_delta_m':maximum_gap([x['walker_xyz'] for x in native[:before]],[x['walker_xyz'] for x in mocap[:before]]),
            'precontact_vehicle_delta_m':maximum_gap([x['car_xyz'] for x in native[:before]],[x['car_xyz'] for x in mocap[:before]]),
            'precontact_target_delta_m':maximum_gap([x['target_xyz'] for x in native[:before]],[x['target_xyz'] for x in mocap[:before]]),
            'precontact_speed_request_delta_mps':max(abs(x['speed_request_mps']-y['speed_request_mps']) for x,y in zip(native[:before],mocap[:before])),
            'walker_delta_m':maximum_gap([x['walker_xyz'] for x in native[:common]],[x['walker_xyz'] for x in mocap[:common]]),
            'walker_box_delta_m':maximum_gap([x['actor_box_extent_xyz'] for x in native[:common]],[x['actor_box_extent_xyz'] for x in mocap[:common]]),
            'both_masks_frames':len(widths),
            'largest_width_change_frame':max(widths,key=lambda pair:abs(pair[1]-pair[2])) if widths else None,
        }
        metrics['matched_precontact_positions'] = max(metrics['precontact_walker_delta_m'],
                                                      metrics['precontact_vehicle_delta_m']) <= .001
        render(run,name,previews,common)
        preview = previews/f'{name}.gif'
        metrics['preview'] = {'path':preview.relative_to(BATCH).as_posix(),'sha256':sha256(preview.read_bytes()).hexdigest()}
        results[name] = metrics
    return {'status':'passed','gpu':gpu,'archive_crlf_conversions':archive_line_ending_conversions,'groups':results}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    result = audit(args.run)
    (args.out/'comparison.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
