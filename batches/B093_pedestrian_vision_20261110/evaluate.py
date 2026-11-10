"""Post-inference comparison; CARLA labels never enter model inputs."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path
from catalog import fov_proxy,radial


def read(path):return json.loads(Path(path).read_bytes())


def digest(path):
    h=sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda:f.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--labels',type=Path,required=True)
    parser.add_argument('--language',type=Path,required=True);parser.add_argument('--tracking',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=False)
    truth=read(args.labels);language=read(args.language);tracking=read(args.tracking)
    assert truth['ground_truth_never_for_model_input'] and language['input_manifest_sha256']==tracking['input_manifest_sha256']
    assert not language['training_performed'] and not tracking['training_performed']
    labels={x['clip_id']:x for x in truth['clips']};lang={};tracks={x['clip_id']:x for x in tracking['predictions']}
    for x in language['predictions']:lang.setdefault(x['clip_id'],{})[x['condition']]=x['prediction']
    assert set(labels)==set(lang)==set(tracks)
    allowed=Path('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/batches').resolve();source_cache={};per_clip=[]
    for clip_id,label in labels.items():
        episode=Path(label['episode']).resolve();assert episode.is_relative_to(allowed)
        if episode not in source_cache:
            data=(episode/'steps.jsonl').read_bytes();summary=read(episode/'episode_summary.json')
            assert sha256(data).hexdigest()==summary['artifact_manifest']['steps_sha256']
            rows=[json.loads(line) for line in data.splitlines()];camera=read(episode/'driver_view.json')['role_ped_01']
            source_cache[episode]=(rows,camera)
        rows,camera=source_cache[episode];width=camera['size_px'][0];fov=camera['fov_deg'];match_candidates=[]
        for track in tracks[clip_id].get('all_tracks',[]):
            matched=[]
            for sample in track['samples']:
                frame=label['frame_start']+round(sample['offset_seconds']*20)
                actors=rows[frame]['world_frame']['actors'];proxy=fov_proxy(actors,camera);angle=proxy['angle_deg']
                if not proxy['center_inside_horizontal_fov']:continue
                pixel=(1+math.tan(math.radians(angle))/math.tan(math.radians(fov/2)))*width/2
                box=sample['box'];margin=max(10.,(box[2]-box[0])*.1)
                if box[0]-margin<=pixel<=box[2]+margin:matched.append((sample,frame,radial(actors)))
            if len(matched)>=4 and len(matched)/len(track['samples'])>=.7:
                span=(matched[-1][1]-matched[0][1])/20
                if span>=.6:
                    change=matched[-1][2]-matched[0][2];threshold=.5*span
                    expected='approaching' if change< -threshold else 'receding' if change>threshold else 'stable'
                    match_candidates.append({'track_id':track['track_id'],'matched_frames':len(matched),'sample_frames':len(track['samples']),
                        'span_s':span,'prediction':track['prediction'],'actual_relative_range_change_m':change,'expected_on_matched_span':expected})
        match_candidates.sort(key=lambda x:(x['matched_frames'],x['span_s']),reverse=True)
        match=match_candidates[0] if match_candidates else None
        if match:match['agreement']=match['prediction']==match['expected_on_matched_span']
        per_clip.append({'clip_id':clip_id,'source':label['source'],'whole_clip_relative_range_label':label['relative_range_label'],
            'fov_proxy_start_end':label['geometry_fov_proxy_start']['center_inside_horizontal_fov'] and label['geometry_fov_proxy_end']['center_inside_horizontal_fov'],
            'pedestrian_displacement_m':label['pedestrian_displacement_m'],'language':lang[clip_id],
            'legacy_largest_box':tracks[clip_id]['prediction'],'target_match_proxy':match,
            'possible_matches':len(match_candidates)})
    modes=language['conditions'];distributions={mode:dict(Counter(c['language'][mode] for c in per_clip)) for mode in modes}
    in_view=[c for c in per_clip if c['fov_proxy_start_end']];matched=[c for c in per_clip if c['target_match_proxy']]
    confident=[c for c in matched if c['target_match_proxy']['prediction']!='uncertain']
    result={'status':'passed','clip_count':len(per_clip),'target_visibility':'horizontal FOV geometry proxy; occlusion and object identity require visual review',
        'image_manifest_sha256':language['input_manifest_sha256'],'detector':tracking['detector'],
        'labels_whole_clip':dict(Counter(c['whole_clip_relative_range_label'] for c in per_clip)),
        'fov_proxy_both_endpoints':len(in_view),'fov_proxy_label_counts':dict(Counter(c['whole_clip_relative_range_label'] for c in in_view)),
        'language_distributions':distributions,
        'language_forward_reverse_changed':sum(c['language']['three_forward']!=c['language']['three_reversed'] for c in per_clip),
        'language_single_multi_changed':sum(c['language']['single_last']!=c['language']['three_forward'] for c in per_clip),
        'language_option_order_changed':sum(c['language']['three_forward']!=c['language']['three_order_swapped'] for c in per_clip),
        'tracking_proxy_matched_clips':len(matched),'tracking_proxy_confident_clips':len(confident),
        'tracking_proxy_agreements':sum(c['target_match_proxy']['agreement'] for c in confident),
        'tracking_proxy_note':'Evaluator matches visual tracks to the known vehicle by horizontal image bearing after inference; this is approximate, not a verified detection benchmark.',
        'per_clip':per_clip,'training_performed':False}
    (args.out/'result.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({k:result[k] for k in ['status','clip_count','detector','tracking_proxy_matched_clips','tracking_proxy_confident_clips','tracking_proxy_agreements']}))


if __name__=='__main__':main()
