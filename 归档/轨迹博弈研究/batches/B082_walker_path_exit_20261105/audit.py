"""Audit the shared approach and measure full-body exit from the car's strip."""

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


def distance(a,b):
    return float(np.linalg.norm(np.asarray(a)-np.asarray(b)))


def strip_exit(rows,strip,hold):
    outside = [x['walker_l_bounds_m'][1] < strip[0] or x['walker_l_bounds_m'][0] > strip[1] for x in rows]
    if outside[0]:
        return {'initially_inside':False,'exit_frame':None,'exit_s':None,'confirmed_s':None,'reentry':None}
    for i in range(1,len(outside)-hold+1):
        if all(outside[i:i+hold]):
            return {'initially_inside':True,'exit_frame':i,'exit_s':rows[i]['t_s'],
                    'confirmed_s':rows[i+hold-1]['t_s'],'reentry':not all(outside[i:])}
    return {'initially_inside':True,'exit_frame':None,'exit_s':None,'confirmed_s':None,'reentry':None}


def summarize(trace,protocol):
    start,rows,dt = trace['branch'],trace['rows'],trace['dt']
    full = [dict(start,t_s=0.),*rows]
    initial_v = start['walker_velocity_xyz'][:2]
    reference_v = trace['initial_reference_velocity_xyz'][:2]
    deltas = [distance(r['walker_xyz'][:2],r['reference_xy']) for r in rows]
    support = [r for r in full if r['t_s'] <= trace['support_end_s']+1e-6]
    right_toe = support[0]['right_toe_xyz'][:2]
    feet = [r['right_toe_xyz'][2] for r in support]
    hip = [distance(r['hip_offset_xyz'],[0.,0.,0.]) for r in rows]
    if max(hip) > protocol['max_hip_offset_m']+1e-8:
        raise ValueError('hip offset exceeded the frozen limit')
    strip = trace['strip_l_m']
    hold = protocol['exit_hold_frames']
    road = np.asarray(trace['road_axes'])
    origin = np.asarray(trace['origin_xyz'])
    lateral = ((np.asarray([r['walker_xyz'] for r in full])-origin)@road)[:,1]
    result = {'branch_speed_mps':distance(initial_v,[0.,0.]),'reference_initial_speed_mps':distance(reference_v,[0.,0.]),
              'initial_velocity_error_mps':distance(initial_v,reference_v),'start_l_m':float(lateral[0]),
              'start_walker_l_bounds_m':start['walker_l_bounds_m'],'car_strip_l_m':strip,
              'first_030s_peak_tracking_m':max(deltas[:round(.30/dt)]),
              'first_030s_rmse_m':float(np.sqrt(np.mean(np.square(deltas[:round(.30/dt)])))),
              'whole_clip_rmse_m':float(np.sqrt(np.mean(np.square(deltas)))),
              'right_toe_support_s':trace['support_end_s'],
              'right_toe_max_drift_m':max(distance(r['right_toe_xyz'][:2],right_toe) for r in support),
              'right_toe_height_span_m':max(feet)-min(feet),'hip_offset_peak_m':max(hip),
              'exit':strip_exit(full,strip,hold),
              'exit_strip_width_sensitivity':{str(m):strip_exit(full,[strip[0]-m,strip[1]+m],hold)
                                              for m in (-.10,.10)},
              'max_retreat_displacement_m':float(lateral[0]-lateral.min())}
    frame = result['exit']['exit_frame']
    if frame:
        result['exit_position_xyz'] = full[frame]['walker_xyz']
        result['exit_speed_mps'] = distance(full[frame]['walker_velocity_xyz'][:2],[0.,0.])
    return result


def render(run,output,measurements):
    font = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',17)
    frames = []
    arms = (('turn_locked','弧线折返'),('side_locked','侧步'))
    for i in range(0,53,2):
        canvas = Image.new('RGB',(800,252),'#eef3f3')
        draw = ImageDraw.Draw(canvas)
        for column,(arm,label) in enumerate(arms):
            with Image.open(run/arm/'rgb'/f'{i:03d}.png') as image:
                canvas.paste(image.convert('RGB').resize((400,225)),(column*400,27))
            frame = measurements[arm]['exit']['exit_frame']
            text = f'{label}  {i*.05:.2f} 秒'
            if frame is not None and i>=frame:
                text += '  已退出'
            draw.text((10+column*400,2),text,fill='#193b46',font=font)
        frames.append(canvas)
    frames[0].save(output,save_all=True,append_images=frames[1:],duration=100,loop=0,optimize=True)


def compare(run):
    dispatch = read(BATCH/'records/dispatch.json')
    commit = dispatch.get('run_sources',{}).get(run.name,dispatch['source_commit'])
    manifest = read(run/'source_sha256.json')
    for name,digest in manifest.items():
        rel = ('src/' if name.startswith('trajectory_game/') else BATCH.relative_to(ROOT).as_posix()+'/')+name
        raw = (run/'source'/name).read_bytes()
        blob = subprocess.check_output(['git','show',f'{commit}:{rel}'],cwd=ROOT)
        if sha256(raw).hexdigest()!=digest or raw!=blob:
            raise ValueError(f'source file differs: {name}')
    gpu = read(run/'renderer_gpu_attribution.json')
    if not gpu or any(item['gpu_uuid']!=dispatch['physical_gpu_uuid'] for item in gpu):
        raise ValueError('render process is not on GPU4')
    if read(run/'status.json')['stage']!='passed' or read(run/'cleanup.log')['remaining']:
        raise ValueError('launcher or cleanup did not pass')
    protocol = read(BATCH/'configs/protocol.json')
    clips = read(BATCH/'configs/clips.json')
    if read(run/'config.json')['baseline_protocol']!=protocol:
        raise ValueError('runtime protocol differs')
    cases = {}
    for case in protocol['cases']:
        folder = run/case['id']
        trace = read(folder/'trace.json')
        clip = clips[case['clip']]
        if trace['case']!=case or trace['bvh_sha256']!=clip['bvh_sha256']:
            raise ValueError(f"{case['id']}: input mismatch")
        if len(trace['rows'])!=len(clip['source_frames'])-1 or len(list((folder/'rgb').glob('*.png')))!=len(clip['source_frames']):
            raise ValueError(f"{case['id']}: incomplete camera or motion frames")
        for i,row in enumerate(trace['rows'],1):
            if row['frame']!=i or row['native_frame']!=trace['branch']['native_frame']+i or row['source_frame']!=clip['source_frames'][i]:
                raise ValueError(f"{case['id']}: inconsistent clock at {i}")
        cases[case['id']] = trace
    warm = [cases[key] for key in ('turn_walk','turn_locked','side_locked')]
    reference = warm[0]['prefix']
    if any(len(x['prefix'])!=protocol['approach_frames'] for x in warm):
        raise ValueError('approach length differs')
    common = {}
    for key in ('walker_xyz','walker_velocity_xyz','right_toe_xyz','left_toe_xyz','car_xyz','car_velocity_xyz','walker_l_bounds_m'):
        common[key] = max(distance(a[key],b[key]) for case in warm[1:] for a,b in zip(reference,case['prefix']))
    common['walker_yaw_deg'] = max(abs(a['walker_yaw_deg']-b['walker_yaw_deg'])
                                    for case in warm[1:] for a,b in zip(reference,case['prefix']))
    if max(common.values())>.001 or any(x['strip_l_m']!=warm[0]['strip_l_m'] for x in warm):
        raise ValueError(f'warm prefix or path strip differs: {common}')
    measurements = {name:summarize(trace,protocol) for name,trace in cases.items()}
    if not all(measurements[key]['exit']['initially_inside'] for key in ('turn_locked','side_locked')):
        raise ValueError('path exit pair starts outside the strip')
    preview = BATCH/'work/previews'/f'{run.name}.gif'
    preview.parent.mkdir(parents=True,exist_ok=True)
    render(run,preview,measurements)
    return {'status':'passed','gpu':gpu,'verified_sources':len(manifest),
            'common_prefix_max_abs_differences':common,'cases':measurements,
            'preview':{'path':preview.relative_to(BATCH).as_posix(),'sha256':sha256(preview.read_bytes()).hexdigest()}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    result = compare(args.run)
    args.out.parent.mkdir(parents=True,exist_ok=True)
    args.out.write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
