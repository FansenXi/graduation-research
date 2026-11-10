"""Measure body, head, camera and foot motion on the shared side-step path."""
import argparse
import json
import math
from pathlib import Path
from statistics import median


def angle_delta(a,b):return (a-b+180.)%360.-180.
def distance(a,b):return math.dist(a,b)


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();pilot=json.loads((args.run/'pilot_summary.json').read_bytes());assert pilot['status']=='passed'
    names=('native_root','mocap_root','mocap_head');traces={}
    for name in names:
        traces[name]=json.loads((args.run/name/'trace.json').read_bytes())
        t=traces[name];assert t['case']['id']==name and t['dt']==.05 and t['rows']
        for row in [t['branch'],*t['rows']]:assert row['camera_native_frame']==row['native_frame']
        times=[r['camera_timestamp_s'] for r in t['rows']]
        assert all(abs((b-a)-.05)<1e-5 for a,b in zip(times,times[1:]))
    cases={}
    for name,t in traces.items():
        rows=t['rows'];branch=t['branch'];offset=angle_delta(branch['camera_yaw_deg'],branch['head_yaw_deg'])
        errors=[abs(angle_delta(angle_delta(r['camera_yaw_deg'],r['head_yaw_deg']),offset)) for r in rows]
        position_errors=[distance(r['camera_xyz'],r['head_xyz']) for r in rows]
        torso_changes=[abs(angle_delta(r['torso_yaw_deg'],branch['torso_yaw_deg'])) for r in rows]
        head_changes=[abs(angle_delta(r['head_yaw_deg'],branch['head_yaw_deg'])) for r in rows]
        root_changes=[abs(angle_delta(r['walker_yaw_deg'],branch['walker_yaw_deg'])) for r in rows]
        track_errors=[distance(r['walker_xyz'][:2],r['reference_xy']) for r in rows]
        support=[r for r in rows if r['t_s']<=t['support_end_s']+1e-6]
        foot=[distance(r['right_toe_xyz'][:2],branch['right_toe_xyz'][:2]) for r in support]
        cases[name]={'frames':len(rows),'root_yaw_change_max_deg':max(root_changes),
                     'torso_yaw_change_max_deg':max(torso_changes),'head_yaw_change_max_deg':max(head_changes),
                     'camera_relative_to_head_yaw_error_median_deg':median(errors),
                     'camera_relative_to_head_yaw_error_max_deg':max(errors),
                     'camera_head_distance_median_m':median(position_errors),'camera_head_distance_max_m':max(position_errors),
                     'right_toe_support_displacement_max_m':max(foot,default=0.),
                     'center_reference_error_max_m':max(track_errors),
                     'branch_xyz':branch['walker_xyz'],'final_xyz':rows[-1]['walker_xyz'],
                     'bvh_sha256':t['bvh_sha256'],'native_frame_start':branch['native_frame'],
                     'native_frame_end':rows[-1]['native_frame']}
    baseline=traces['native_root'];path_differences={}
    for name in names[1:]:
        left=baseline['rows'];right=traces[name]['rows'];assert len(left)==len(right)
        origin_a=baseline['branch']['walker_xyz'];origin_b=traces[name]['branch']['walker_xyz']
        differences=[]
        for a,b in zip(left,right):
            pa=[a['walker_xyz'][i]-origin_a[i] for i in range(2)]
            pb=[b['walker_xyz'][i]-origin_b[i] for i in range(2)]
            differences.append(distance(pa,pb))
        path_differences[name]=max(differences)
    output={'status':'passed','cases':cases,'max_relative_path_difference_m':path_differences,
            'pose_conditions':'same reference trajectory; actual path differences reported',
            'training_performed':False}
    args.out.write_text(json.dumps(output,indent=2,allow_nan=False)+'\n',encoding='utf-8')
    print(json.dumps({'status':'passed','frames':{k:v['frames'] for k,v in cases.items()}}))


if __name__=='__main__':main()
