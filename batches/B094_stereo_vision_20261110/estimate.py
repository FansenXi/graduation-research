"""Stereo estimates use only the supplied visual manifest, RGB and image-only ROIs."""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np


def _sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def _visual_file(root,name):
    path=(root/name).resolve()
    if path.parent!=root.resolve() or not path.is_file():raise ValueError('RGB path must be a file directly under the visual directory')
    return path


def main():
    p=argparse.ArgumentParser();p.add_argument('--manifest',type=Path,required=True);p.add_argument('--rois',type=Path,required=True);p.add_argument('--out',type=Path,required=True)
    args=p.parse_args();root=args.manifest.resolve().parent
    if args.rois.resolve().parent!=root:raise ValueError('ROIs must be image-only annotations under the visual directory')
    manifest=json.loads(args.manifest.read_text());rois=json.loads(args.rois.read_text());config=rois['estimator'];cam=manifest['camera']
    if rois['source']!='manual_left_rgb_only':raise ValueError('ROI source must be explicit')
    out=args.out.resolve();out.mkdir(parents=True,exist_ok=False);records=[]
    k=float(cam['focal_px'])*float(cam['baseline_m']);b=int(config['block_size'])
    matcher=cv2.StereoSGBM_create(minDisparity=int(config['min_disparity']),numDisparities=int(config['num_disparities']),blockSize=b,
        P1=8*b*b,P2=32*b*b,disp12MaxDiff=1,uniquenessRatio=int(config['uniqueness_ratio']),speckleWindowSize=0,speckleRange=0,
        mode=cv2.STEREO_SGBM_MODE_SGBM_3WAY)
    for sample in manifest['samples']:
        name=sample['id'];left=_visual_file(root,sample['left']);right=_visual_file(root,sample['right'])
        if _sha(left)!=sample['left_sha256'] or _sha(right)!=sample['right_sha256']:raise ValueError('Image hash mismatch')
        roi=rois['samples'][name];x1,y1,x2,y2=roi['xyxy'];
        if roi['left_sha256']!=sample['left_sha256']:raise ValueError('ROI references wrong image')
        if not (0<=x1<x2<=cam['width'] and 0<=y1<y2<=cam['height']):raise ValueError('ROI outside image')
        a=cv2.imread(str(left),cv2.IMREAD_GRAYSCALE);bimg=cv2.imread(str(right),cv2.IMREAD_GRAYSCALE)
        if a is None or bimg is None or a.shape!=bimg.shape or a.shape!=(cam['height'],cam['width']):raise ValueError('Invalid stereo image')
        raw=matcher.compute(a,bimg);array_path=out/f'{name}_disparity.npy';np.save(array_path,raw,allow_pickle=False)
        disparity=raw[y1:y2,x1:x2].astype(np.float64)/16.;valid=disparity[disparity>0]
        row={'id':name,'frame':sample['frame'],'simulation_time_s':sample['simulation_time_s'],'roi_xyxy':[x1,y1,x2,y2],
            'roi_area_pixels':int(disparity.size),'valid_pixels':int(valid.size),'disparity_file':array_path.name,'disparity_sha256':_sha(array_path),
            'left_sha256':_sha(left),'right_sha256':_sha(right),'status':'unknown'}
        if valid.size>=int(config['min_valid_pixels']):
            median=float(np.median(valid));mad=float(np.median(np.abs(valid-median)))
            sigma=max(float(config['assumed_disparity_floor_px']),float(config['mad_scale'])*mad)
            row.update(status='estimated',disparity_px=median,disparity_mad_px=mad,assumed_error_px=sigma,
                depth_m=k/median,depth_interval_m=[k/(median+sigma),None if median<=sigma else k/(median-sigma)])
        records.append(row)
    result={'status':'passed','training_performed':False,'method':'OpenCV StereoSGBM, visual-only','opencv_version':cv2.__version__,
        'localization':'manual left RGB ROI; diagnostic upper-bound target localization','uncertainty':'diagnostic disparity floor and spatial MAD, not calibrated confidence',
        'input_permission':['left_rgb','right_rgb','capture_time','fixed_camera_parameters','manual_left_image_roi'],
        'input_sha256':{'visual_manifest':_sha(args.manifest),'rois':_sha(args.rois)},'samples':records}
    (out/'estimates.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n')


if __name__=='__main__':main()
