"""Test map-frame calibration with positive, reflected and rotated GNSS axes."""
from pathlib import Path
import json
import math
import sys
BATCH=Path(__file__).resolve().parent;sys.path.insert(0,str(BATCH.parents[1]/'src'))
from trajectory_game.model_navigation import GpsMapFrame


def main():
    tested=0
    for matrix in (((0.,1e-5),(1e-5,0.)),((0.,-1e-5),(1e-5,0.)),((3e-6,8e-6),(8e-6,-3e-6))):
        def gps(p):return (42.+matrix[0][0]*p[0]+matrix[0][1]*p[1],2.+matrix[1][0]*p[0]+matrix[1][1]*p[1],p[2]+3.)
        points=((-28.,140.,.2),(-18.,140.,.2),(-28.,150.,.2))
        frame=GpsMapFrame.from_points(points,tuple(gps(p) for p in points))
        for p in ((-28.,140.,.2),(50.,130.,1.4),(-10.,155.,-.3)):
            assert math.dist(frame.to_world(gps(p)),p)<1e-7;tested+=1
    try:GpsMapFrame.from_points(((0,0,0),)*3,((0,0,0),)*3)
    except ValueError:pass
    else:raise AssertionError('Singular map accepted')
    result={'status':'passed','roundtrips':tested,'checks':['axis_sign','axis_rotation','origin_translation','altitude','singular_basis_rejected']}
    (BATCH/'records/navigation_cpu.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps(result))


if __name__=='__main__':main()
