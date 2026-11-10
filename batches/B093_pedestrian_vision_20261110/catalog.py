"""Freeze role-camera clips and write evaluator-only vehicle state labels separately."""
import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import time


def read(path):return json.loads(Path(path).read_bytes())


def write(path, value):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(value,indent=2,allow_nan=False)+'\n',encoding='utf-8',newline='\n')


def digest(path):
    h=sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda:f.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def radial(actors):
    a=actors['ego']['position_sl_m'];b=actors['ped_01']['position_sl_m']
    return math.dist(a,b)


def fov_proxy(actors,camera):
    ego,ped=actors['ego'],actors['ped_01'];heading=ped['body_heading_rad']
    sx,sy=ped['position_sl_m'];ox,oy=camera['location_m'][:2]
    sx+=math.cos(heading)*ox-math.sin(heading)*oy;sy+=math.sin(heading)*ox+math.cos(heading)*oy
    dx=ego['position_sl_m'][0]-sx;dy=ego['position_sl_m'][1]-sy
    angle=(math.atan2(dy,dx)-heading-math.radians(camera['rotation_deg'][1])+math.pi)%(2*math.pi)-math.pi
    return {'angle_deg':math.degrees(angle),'center_inside_horizontal_fov':abs(math.degrees(angle))<camera['fov_deg']/2}


def main():
    import cv2
    import numpy as np
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();cfg=read(args.config);args.out.mkdir(parents=True,exist_ok=False)
    visual=args.out/'visual';labels=args.out/'labels';visual.mkdir();labels.mkdir()
    sample=cfg['sampling'];history=sample['history_frames'];stride=sample['stride_frames'];fps=sample['fps']
    assert history>0 and stride>0 and history%stride==0 and fps==20
    allowed=Path('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/batches').resolve()
    manifests=[];ground=[];sources=[];quality=[];started=time.time()
    for source in cfg['sources']:
        episode=Path(source['episode']).resolve();assert episode.is_relative_to(allowed)
        rows_path=episode/'steps.jsonl';assert digest(rows_path)==source['expected_steps_sha256']
        rows=[json.loads(line) for line in rows_path.read_bytes().splitlines()]
        episode_summary=read(episode/'episode_summary.json');assert episode_summary['artifact_manifest']['steps_sha256']==source['expected_steps_sha256']
        camera=read(episode/'driver_view.json')['role_ped_01'];world=read(episode/'carla_world.json')
        assert camera['fps']==fps and camera['frames']==len(rows) and camera['first_native_frame']==world['first_native_frame']
        assert camera['last_native_frame']==camera['first_native_frame']+len(rows)-1
        assert all(r['world_frame']['frame']==i and r['world_frame']['native_frame']==camera['first_native_frame']+i for i,r in enumerate(rows))
        video=episode/camera['file'];cap=cv2.VideoCapture(str(video));assert cap.isOpened(),video
        assert round(cap.get(cv2.CAP_PROP_FRAME_COUNT))==len(rows)
        ends=source['ends'];assert all(history<=end<len(rows) for end in ends)
        query_paths=sorted((episode/'model_inputs/ped_01').glob('*.json'))
        query_records=[read(p) for p in query_paths]
        picks=[query_records[i] for i in sorted({0,len(query_records)//2,len(query_records)-1})]
        checks={q['image_observed_frame']:q for q in picks}
        needed={f for end in ends for f in range(end-history,end+1,stride)}|set(checks)
        decoded={};frame=0
        while frame<=max(needed):
            ok,image=cap.read();assert ok,(video,frame)
            if frame in needed:decoded[frame]=image
            frame+=1
        cap.release()
        for frame,q in checks.items():
            original=episode/q['input_image'];assert digest(original)==q['input_image_sha256']
            bgr=cv2.imread(str(original),cv2.IMREAD_COLOR);assert bgr is not None and bgr.shape==decoded[frame].shape
            err=np.abs(bgr.astype(np.int16)-decoded[frame].astype(np.int16))
            quality.append({'source':source['name'],'episode_frame':frame,'source_png_sha256':digest(original),
                            'mean_absolute_channel_difference':float(err.mean()),'max_absolute_channel_difference':int(err.max())})
        sources.append({'name':source['name'],'episode':str(episode),'video_sha256':digest(video),'steps_sha256':digest(rows_path),
                        'video_frames':camera['frames'],'first_native_frame':camera['first_native_frame']})
        for end in ends:
            clip_id=f'clip_{len(manifests):04d}';folder=visual/'frames'/clip_id;folder.mkdir(parents=True)
            frames=[]
            for index,frame in enumerate(range(end-history,end+1,stride)):
                file=folder/f'{index:03d}.png';assert cv2.imwrite(str(file),decoded[frame])
                frames.append({'path':file.relative_to(visual).as_posix(),'sha256':digest(file),
                               'offset_seconds':(frame-(end-history))/fps,'source_frame':frame})
            initial=rows[end-history]['world_frame']['actors'];final=rows[end]['world_frame']['actors']
            change=radial(final)-radial(initial);threshold=sample['radial_threshold_m']
            label='approaching' if change< -threshold else 'receding' if change>threshold else 'stable'
            ped_delta=math.dist(initial['ped_01']['position_sl_m'],final['ped_01']['position_sl_m'])
            a=initial['ped_01']['body_heading_rad'];b=final['ped_01']['body_heading_rad'];turn=abs((b-a+math.pi)%(2*math.pi)-math.pi)
            manifests.append({'clip_id':clip_id,'frames':frames,'camera':{'width':camera['size_px'][0],'height':camera['size_px'][1],
                'fov_deg':camera['fov_deg']},'recording':'decoded_lossy_rgb_video'})
            ground.append({'clip_id':clip_id,'source':source['name'],'episode':str(episode),'frame_start':end-history,'frame_end':end,
                'actual_ego_ped_distance_change_m':change,'relative_range_label':label,'threshold_m':threshold,
                'pedestrian_displacement_m':ped_delta,'pedestrian_heading_change_deg':math.degrees(turn),
                'ego_speed_mps_start':math.hypot(*initial['ego']['velocity_sl_m']),
                'ego_speed_mps_end':math.hypot(*final['ego']['velocity_sl_m']),
                'geometry_fov_proxy_start':fov_proxy(initial,camera),'geometry_fov_proxy_end':fov_proxy(final,camera),
                'visibility_note':'Horizontal FOV proxy only; occlusion and actor identity are not established.'})
    write(visual/'manifest.json',{'schema':'pedestrian_rgb_clips.v1','clips':manifests,'sample_rate_hz':fps/stride,
        'input_permission':'Role RGB frames, image-relative timestamps and fixed camera intrinsics only.'})
    write(labels/'ground_truth.json',{'schema':'evaluator_only.v1','label_definition':'Change in ego-pedestrian center distance over the clip.',
                                     'ground_truth_never_for_model_input':True,'clips':ground})
    write(labels/'sources.json',{'sources':sources,'video_vs_original_png':quality})
    result={'status':'passed','sources':len(sources),'clips':len(manifests),'visual_frames':sum(len(c['frames']) for c in manifests),
        'quality_samples':len(quality),'compression_mean_absolute_channel_difference':sum(q['mean_absolute_channel_difference'] for q in quality)/len(quality),
        'video_input_manifest_sha256':digest(visual/'manifest.json'),'truth_labels_sha256':digest(labels/'ground_truth.json'),
        'elapsed_seconds':time.time()-started,'training_performed':False}
    write(args.out/'result.json',result);print(json.dumps(result))


if __name__=='__main__':main()
