"""Compare frozen visual estimates against separately stored CARLA depth labels."""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np


def _sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    p=argparse.ArgumentParser();p.add_argument('--estimates',type=Path,required=True);p.add_argument('--labels',type=Path,required=True);p.add_argument('--out',type=Path,required=True);args=p.parse_args()
    predictions=json.loads(args.estimates.read_text());truth=json.loads(args.labels.read_text());by_id={x['id']:x for x in truth['samples']};rows=[]
    if set(by_id)!={x['id'] for x in predictions['samples']}:raise ValueError('Estimate/label IDs differ')
    for result in predictions['samples']:
        label=by_id[result['id']];dp=args.labels.parent/label['depth'];array=args.estimates.parent/result['disparity_file']
        if _sha(dp)!=label['depth_sha256'] or _sha(array)!=result['disparity_sha256']:raise ValueError('Frozen evidence hash mismatch')
        im=cv2.imread(str(dp),cv2.IMREAD_UNCHANGED)
        if im is None or im.ndim!=3 or im.shape[2]<3:raise ValueError('Depth image is invalid')
        raw=im[:,:,:3].astype(np.float64);depth=1000*(raw[:,:,2]+256*raw[:,:,1]+65536*raw[:,:,0])/(256**3-1)
        disparity=np.load(array,allow_pickle=False);x1,y1,x2,y2=result['roi_xyxy'];mask=disparity[y1:y2,x1:x2]>0
        region=depth[y1:y2,x1:x2];matching=region[mask];selected=matching if matching.size else region.ravel()
        times=label['sensor_timestamps_s'];same_frame=all(f==label['world_frame'] for f in label['sensor_frames'].values())
        same_time=all(abs(t-label['world_time_s'])<=1e-6 for t in times.values())
        reference=float(np.median(selected));q10,q90=[float(x) for x in np.percentile(selected,[10,90])]
        row={'id':result['id'],'center_distance_m':label['center_distance_m'],'world_frame':label['world_frame'],
            'same_frame':same_frame,'same_timestamp':same_time,'actual_baseline_m':label['camera_baseline_m'],
            'depth_reference_median_m':reference,'depth_reference_p10_p90_m':[q10,q90],
            'reference_pixel_count':int(selected.size),'visual_status':result['status'],'valid_pixels':result['valid_pixels']}
        if result['status']=='estimated':
            row.update(disparity_px=result['disparity_px'],depth_estimate_m=result['depth_m'],depth_interval_m=result['depth_interval_m'],
                signed_error_m=result['depth_m']-reference)
        rows.append(row)
    args.out.parent.mkdir(parents=True,exist_ok=True)
    output={'status':'passed' if all(r['same_frame'] and r['same_timestamp'] for r in rows) else 'failed',
        'estimate_sha256':_sha(args.estimates),'labels_sha256':_sha(args.labels),'label_use':'evaluation only after estimates were frozen',
        'reference':'CARLA depth camera for the same valid ROI pixels; per-ROI p10/p90 indicates mixed surfaces',
        'samples':rows,'training_performed':False}
    args.out.write_text(json.dumps(output,indent=2,allow_nan=False)+'\n')


if __name__=='__main__':main()
