"""Export a small original-camera sequence for three preregistered source-QA cases."""
import argparse,json,time
from pathlib import Path
import numpy as np
from pilot_case_pack import digest,save

CAMS={'CAM_FRONT':'CAM_FRONT','CAM_FRONT_30':'CAM_FRONT_MAIN','CAM_BACK':'CAM_REAR','CAM_FRONT_LEFT':'CAM_LEFT_FRONT','CAM_BACK_LEFT':'CAM_LEFT_REAR','CAM_FRONT_RIGHT':'CAM_RIGHT_FRONT','CAM_BACK_RIGHT':'CAM_RIGHT_REAR'}

def project_box(box,cal,source_to_vehicle=None):
 import cv2
 center=np.asarray(box[:3]);l,w,h=box[3:6];yaw=box[6]
 corners=np.array([[x*l/2,y*w/2,z*h/2] for x in [-1,1] for y in [-1,1] for z in [-1,1]])
 c,s=np.cos(yaw),np.sin(yaw);rot=np.array([[c,-s,0],[s,c,0],[0,0,1]])
 vehicle=corners@rot.T+center
 if source_to_vehicle is not None:vehicle=(np.c_[vehicle,np.ones(8)]@np.asarray(source_to_vehicle,float).T)[:,:3]
 camera=np.c_[vehicle,np.ones(8)]@np.linalg.inv(np.asarray(cal['Tvc'])).T
 if np.any(camera[:,2]<=.3):return None
 intr=np.asarray(cal['intrinsics'],float);K=np.array([[intr[0],0,intr[2]],[0,intr[1],intr[3]],[0,0,1.]])
 pts=cv2.projectPoints(np.ascontiguousarray(camera[:,:3],dtype=np.float64),np.zeros(3),np.zeros(3),K,intr[4:])[0].reshape(-1,2)
 if not np.isfinite(pts).all():return None
 width,height=cal['width'],cal['height'];lo=pts.min(axis=0);hi=pts.max(axis=0)
 clipped_lo=np.maximum(lo,0);clipped_hi=np.minimum(hi,[width,height]);wh=clipped_hi-clipped_lo
 if np.any(wh<=0):return None
 if not (0<pts[:,0].mean()<width and 0<pts[:,1].mean()<height):return None
 return dict(rect=[float(x) for x in [*clipped_lo,*clipped_hi]],area=float(np.prod(wh)),unclipped_rect=[*lo.tolist(),*hi.tolist()])

def main():
 from PIL import Image,ImageDraw
 ap=argparse.ArgumentParser(description=__doc__)
 for k in ['pack','config','output']:ap.add_argument('--'+k,type=Path,required=True)
 a=ap.parse_args();cfg=json.loads(a.config.read_text());manifest=json.loads((a.pack/'manifest.json').read_text());a.output.mkdir(parents=True,exist_ok=False);all_rows=[];started=time.time()
 for case in manifest['cases']:
  if case['case_id'] not in cfg['sensor_review_case_ids']:continue
  cid=case['case_id'];event=case['event'];query=next(json.loads((a.pack/'cases'/q/'case.json').read_text()) for q in case['query_ids'] if json.loads((a.pack/'cases'/q/'case.json').read_text())['anchor_timestamp_us']==case['selected_anchor_timestamp_us'])
  raw=Path(query['raw_clip']);receipt=json.loads(Path(query['source_receipt']['path']).read_text());info_path=raw/'data_proc/4D_marking/clip_info.json';sync_path=raw/'post_proc/Map/R1/sync_clips_10hz.json';labels_path=raw/'post_proc/3D_box/training_pre/R8/labels_occluded_all.json'
  if not info_path.exists():info_path=raw/'clip_info.json'
  if not sync_path.exists():sync_path=raw/'sync_clips_10hz.json'
  if not labels_path.exists():labels_path=raw/'labels_occluded_all.json'
  for name,p in [('calibration',info_path),('sync',sync_path),('labels',labels_path)]:
   if digest(p)!=receipt['input_hashes'][name]:raise ValueError('Original source changed: '+name)
  info=json.loads(info_path.read_text());cals=info['calibration']['cameraParams'];frames=[f for seg in json.loads(sync_path.read_text()) for f in seg];labels=json.loads(labels_path.read_text());ts=np.array([int(f['LIDAR_TOP']['timestamp'])*1000 for f in frames]);rows=[];tiles=[];folder=a.output/cid;folder.mkdir()
  for n,delta in enumerate([-.6,-.4,-.2,0.,.2,.4,.6]):
   requested=event['event_time_us']+round(delta*1e6);j=int(np.abs(ts-requested).argmin());frame=frames[j];source_to_vehicle=np.asarray(cfg['source_ego_to_calibration_vehicle'],float);lab=labels.get(str(int(frame['LIDAR_TOP']['timestamp'])),{});ids=lab.get('tracking_id',[]);ids=[int(v) for v in ids]
   row=dict(case_id=cid,requested_relative_event_s=delta,lidar_timestamp_us=int(ts[j]),requested_match_error_s=(int(ts[j])-requested)/1e6,status='TARGET_NOT_IN_LABEL')
   if event['track_id'] not in ids:rows.append(row);continue
   k=ids.index(event['track_id']);box=np.array((lab.get('adj_bboxes') or lab['bboxes'])[k]);options=[]
   for key,ckey in CAMS.items():
    if key not in frame or ckey not in cals:continue
    cal=cals[ckey]
    if cal.get('model')!='PINHOLE':continue
    proj=project_box(box,cal,source_to_vehicle)
    if proj is not None:options.append((proj['area'],key,ckey,proj))
   row['status']='NO_PROJECTED_PINHOLE_CAMERA'
   if not options:rows.append(row);continue
   _,camera,ckey,proj=max(options,key=lambda x:x[0]);image_path=raw/frame[camera]['org_file_path'];image=Image.open(image_path).convert('RGB');rect=np.array(proj['rect']);width=rect[2]-rect[0];height=rect[3]-rect[1];cx=(rect[0]+rect[2])/2;cy=(rect[1]+rect[3])/2
   side=max(width*2,height*1.4,100.);crop_rect=(max(0,int(cx-side/2)),max(0,int(cy-side/2)),min(image.width,int(cx+side/2)),min(image.height,int(cy+side/2)))
   crop=image.crop(crop_rect);crop.save(folder/f'frame_{n:02d}.jpg',quality=94)
   tile=Image.new('RGB',(300,340),'white');crop.thumbnail((300,300));tile.paste(crop,((300-crop.width)//2,0));draw=ImageDraw.Draw(tile);draw.text((8,304),f'{delta:+.1f}s  {camera}',fill='black');draw.text((8,322),f'box {width:.0f} x {height:.0f}px',fill='black');tiles.append(tile)
   if delta==0.:
    image.save(folder/'source_event_frame.jpg',quality=95)
   row.update(status='EXPORTED',camera=camera,calibration_camera=ckey,camera_timestamp_us=int(frame[camera]['timestamp'])*1000,camera_original_timestamp_fields={k:v for k,v in frame[camera].items() if k.startswith('timestamp')},
    raw_image_path=str(image_path),raw_image_sha256=digest(image_path),projected_box_px=rect.tolist(),crop_rectangle_px=list(crop_rect),source_box=box.tolist(),export_path=str((folder/f'frame_{n:02d}.jpg').relative_to(a.output)),image_dimensions=list(image.size),calibration_sha256=digest(info_path),source_to_vehicle=source_to_vehicle.tolist())
   row['camera_minus_lidar_s']=(row['camera_timestamp_us']-int(ts[j]))/1e6;rows.append(row)
  if tiles:
   sheet=Image.new('RGB',(300*len(tiles),340),'white')
   for i,tile in enumerate(tiles):sheet.paste(tile,(300*i,0))
   sheet.save(folder/'sequence.jpg',quality=94)
  save(folder/'frames.json',dict(case_id=cid,event=event,frames=rows));all_rows.extend(rows)
  save(a.output/'status.json',dict(status='RUNNING',completed_frames=len(all_rows)))
 save(a.output/'manifest.json',dict(status='COMPLETE',reference_images_only=True,projection='source ground-ego FLU box corners via configured FLU-to-RFU axis rotation, then camera Tvc inverse and OpenCV distortion; no LiDAR sensor translation; image/label timestamp difference retained',frames=all_rows,exported=sum(r['status']=='EXPORTED' for r in all_rows),planned=len(cfg['sensor_review_case_ids'])*7,elapsed_s=time.time()-started,training_enabled=False,body_pose_inference=False))
 print(json.dumps(dict(status='COMPLETE',exported=sum(r['status']=='EXPORTED' for r in all_rows),planned=len(cfg['sensor_review_case_ids'])*7)))
if __name__=='__main__':main()