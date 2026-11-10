"""Frozen detector, image-space tracking and background optical-flow comparison."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path
import time


def digest(path):
    h=sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda:f.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def iou(a,b):
    x1,y1=max(a[0],b[0]),max(a[1],b[1]);x2,y2=min(a[2],b[2]),min(a[3],b[3])
    intersection=max(0.,x2-x1)*max(0.,y2-y1)
    area=lambda x:max(0.,x[2]-x[0])*max(0.,x[3]-x[1])
    return intersection/max(area(a)+area(b)-intersection,1e-8)


def choose(detections, previous, width, height):
    if not detections:return None,False
    area=lambda d:max(0.,d['box'][2]-d['box'][0])*max(0.,d['box'][3]-d['box'][1])
    if previous is None:return max(detections,key=lambda d:area(d)*d['score']),False
    ranked=sorted(((iou(previous['box'],d['box']),d) for d in detections),key=lambda x:x[0],reverse=True)
    if ranked[0][0]>=.05:return ranked[0][1],True
    def center(b):return ((b[0]+b[2])/2,(b[1]+b[3])/2)
    pc=center(previous['box']);near=min(detections,key=lambda d:math.dist(pc,center(d['box'])))
    if math.dist(pc,center(near['box']))<.15*math.hypot(width,height):return near,True
    return max(detections,key=lambda d:area(d)*d['score']),False


def background_motion(previous_gray,current_gray,excluded):
    import cv2
    import numpy as np
    mask=np.full(previous_gray.shape,255,dtype=np.uint8)
    for d in excluded:
        x1,y1,x2,y2=map(int,d['box']);cv2.rectangle(mask,(max(x1-4,0),max(y1-4,0)),(max(x2+4,0),max(y2+4,0)),0,-1)
    points=cv2.goodFeaturesToTrack(previous_gray,maxCorners=400,qualityLevel=.01,minDistance=7,mask=mask)
    if points is None or len(points)<8:return None
    moved,status,_=cv2.calcOpticalFlowPyrLK(previous_gray,current_gray,points,None,winSize=(21,21),maxLevel=3)
    if moved is None:return None
    valid=status[:,0].astype(bool);a=points[valid,0,:];b=moved[valid,0,:]
    if len(a)<8:return None
    cv2.setRNGSeed(2311);matrix,inliers=cv2.findHomography(a,b,cv2.RANSAC,3.)
    if matrix is None or not np.isfinite(matrix).all():return None
    count=int(inliers.sum()) if inliers is not None else 0
    if count<6:return None
    return {'homography':matrix.tolist(),'features':int(len(a)),'inliers':count,
            'median_displacement_px':np.median(b-a,axis=0).tolist()}


def warped_size(box,matrix):
    import cv2
    import numpy as np
    x1,y1,x2,y2=box;points=np.asarray([[[x1,y1]],[[x2,y1]],[[x2,y2]],[[x1,y2]]],dtype=np.float32)
    warped=cv2.perspectiveTransform(points,np.asarray(matrix,dtype=np.float64));area=abs(cv2.contourArea(warped))
    return math.sqrt(area) if area>1e-6 else None


def classify(slope,threshold=.035):
    if slope is None:return 'uncertain'
    return 'approaching' if slope>threshold else 'receding' if slope< -threshold else 'stable'


def append_tracks(tracks,detections,frame_index,offset,width,height):
    def center(box):return ((box[0]+box[2])/2,(box[1]+box[3])/2)
    pairs=[];diag=math.hypot(width,height)
    for index,track in enumerate(tracks):
        if frame_index-track['last_frame']>2:continue
        previous=track['samples'][-1]['box']
        for candidate,d in enumerate(detections):
            overlap=iou(previous,d['box']);distance=math.dist(center(previous),center(d['box']))/diag
            if overlap>=.05 or distance<.045:
                pairs.append((2*overlap-distance,index,candidate))
    assigned_tracks=set();assigned_detections=set()
    for _,index,candidate in sorted(pairs,reverse=True):
        if index in assigned_tracks or candidate in assigned_detections:continue
        track=tracks[index];d=detections[candidate]
        track['samples'].append({'frame_index':frame_index,'offset_seconds':offset,**d});track['last_frame']=frame_index
        assigned_tracks.add(index);assigned_detections.add(candidate)
    for candidate,d in enumerate(detections):
        if candidate in assigned_detections:continue
        tracks.append({'track_id':f'visual_{len(tracks):03d}','last_frame':frame_index,
                       'samples':[{'frame_index':frame_index,'offset_seconds':offset,**d}]})


def summarize_tracks(tracks):
    import numpy as np
    result=[]
    for track in tracks:
        samples=track['samples'];slope=None
        if len(samples)>=4 and samples[-1]['offset_seconds']-samples[0]['offset_seconds']>=.6:
            times=np.asarray([x['offset_seconds'] for x in samples]);sizes=[]
            for item in samples:
                b=item['box'];sizes.append(math.sqrt(max((b[2]-b[0])*(b[3]-b[1]),1e-6)))
            slope=float(np.polyfit(times,np.log(sizes),1)[0])
        result.append({'track_id':track['track_id'],'prediction':classify(slope),'raw_log_scale_rate_per_s':slope,
                       'samples':samples})
    return result


def main():
    import cv2
    import numpy as np
    import torch
    import torchvision
    parser=argparse.ArgumentParser();parser.add_argument('--manifest',type=Path,required=True);parser.add_argument('--weights',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--detector',choices=['ssdlite','fasterrcnn'],default='ssdlite')
    args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=False);manifest=json.loads(args.manifest.read_bytes())
    assert set(manifest)=={'schema','clips','sample_rate_hz','input_permission'} and manifest['schema']=='pedestrian_rgb_clips.v1'
    weight_hash=digest(args.weights);assert weight_hash.startswith({'ssdlite':'a79551df','fasterrcnn':'907ea3f9'}[args.detector])
    if args.detector=='ssdlite':
        model=torchvision.models.detection.ssdlite320_mobilenet_v3_large(weights=None,weights_backbone=None,score_thresh=.12)
    else:
        model=torchvision.models.detection.fasterrcnn_mobilenet_v3_large_320_fpn(weights=None,weights_backbone=None,box_score_thresh=.12)
    model.load_state_dict(torch.load(args.weights,map_location='cpu',weights_only=True));model.eval().cuda()
    assert not model.training and torch.cuda.device_count()==1 and torch.cuda.current_device()==0
    vehicle_classes={2:'bicycle',3:'car',4:'motorcycle',6:'bus',8:'truck'};cache={};outputs=[]
    try:
        for clip in manifest['clips']:
            assert set(clip)=={'clip_id','frames','camera','recording'}
            tracking=[];previous=None;previous_gray=None;previous_detections=[];segment=0;all_tracks=[]
            for frame_index,frame in enumerate(clip['frames']):
                assert set(frame)=={'path','sha256','offset_seconds','source_frame'}
                file=(args.manifest.parent/frame['path']).resolve();assert file.is_relative_to(args.manifest.parent.resolve()) and digest(file)==frame['sha256']
                image=cv2.imread(str(file),cv2.IMREAD_COLOR);assert image is not None
                gray=cv2.cvtColor(image,cv2.COLOR_BGR2GRAY);height,width=gray.shape;elapsed=0.
                if frame['sha256'] not in cache:
                    rgb=cv2.cvtColor(image,cv2.COLOR_BGR2RGB)
                    tensor=torch.from_numpy(rgb.copy()).permute(2,0,1).cuda().float()/255.
                    torch.cuda.synchronize();start=time.perf_counter()
                    with torch.inference_mode():det=model([tensor])[0]
                    torch.cuda.synchronize();elapsed=(time.perf_counter()-start)*1000.
                    detections=[]
                    for box,label,score in zip(det['boxes'].detach().cpu().tolist(),det['labels'].detach().cpu().tolist(),det['scores'].detach().cpu().tolist()):
                        if int(label) in vehicle_classes and score>=.20:
                            detections.append({'box':[float(v) for v in box],'label':vehicle_classes[int(label)],'score':float(score)})
                    cache[frame['sha256']]=detections
                detections=cache[frame['sha256']];chosen,matched=choose(detections,previous,width,height)
                append_tracks(all_tracks,detections,frame_index,frame['offset_seconds'],width,height)
                motion=background_motion(previous_gray,gray,previous_detections) if previous_gray is not None else None
                if chosen is not None and not matched:segment+=1
                item={'offset_seconds':frame['offset_seconds'],'image_sha256':frame['sha256'],'detections':detections,
                    'selected':chosen,'segment':segment if chosen is not None else None,'matched_previous':matched,
                    'background_motion':motion,'detector_inference_ms':elapsed,'cache_hit':elapsed==0.}
                if chosen is not None and previous is not None and matched and motion:
                    expected=warped_size(previous['box'],motion['homography']);box=chosen['box'];current=math.sqrt(max((box[2]-box[0])*(box[3]-box[1]),0.))
                    if expected and current:item['background_adjusted_log_scale_change']=math.log(current/expected)
                tracking.append(item);previous=chosen;previous_gray=gray;previous_detections=detections
            counts=Counter(x['segment'] for x in tracking if x['segment'] is not None)
            dominant=max(counts,key=counts.get) if counts else None
            matched=[x for x in tracking if x['segment']==dominant and x['selected'] is not None]
            raw_slope=None
            if len(matched)>=5 and matched[-1]['offset_seconds']-matched[0]['offset_seconds']>=.8:
                times=np.asarray([x['offset_seconds'] for x in matched]);sizes=[]
                for x in matched:
                    b=x['selected']['box'];sizes.append(math.sqrt(max((b[2]-b[0])*(b[3]-b[1]),1e-6)))
                raw_slope=float(np.polyfit(times,np.log(sizes),1)[0])
            adjusted=[x['background_adjusted_log_scale_change'] for x in tracking if 'background_adjusted_log_scale_change' in x]
            adjusted_slope=float(np.median(adjusted)*manifest['sample_rate_hz']) if len(adjusted)>=4 else None
            outputs.append({'clip_id':clip['clip_id'],'prediction':classify(raw_slope),'raw_log_scale_rate_per_s':raw_slope,
                'background_adjusted_prediction':classify(adjusted_slope),'background_adjusted_log_scale_rate_per_s':adjusted_slope,
                'selected_track_frames':len(matched),'segments':len(counts),'frames':tracking,'all_tracks':summarize_tracks(all_tracks)})
            if len(outputs)%10==0:(args.out/'progress.json').write_text(json.dumps({'completed_clips':len(outputs),'total_clips':len(manifest['clips'])}))
    finally:del model;torch.cuda.empty_cache()
    result={'status':'passed','algorithm':args.detector+'_multi_object_tracking_lk_homography','detector':args.detector,'weight_sha256':weight_hash,
        'input_manifest_sha256':digest(args.manifest),'input_permission':'Role RGB frames and timing only',
        'sample_rate_hz':manifest['sample_rate_hz'],'threshold_log_scale_per_s':.035,'clips':len(outputs),'predictions':outputs,
        'description':'Image box-scale change estimates relative apparent motion; background-adjusted result is a separate diagnostic.',
        'training_performed':False}
    (args.out/'result.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({'status':'passed','clips':len(outputs),'unique_frames_inferred':len(cache)}))


if __name__=='__main__':main()
