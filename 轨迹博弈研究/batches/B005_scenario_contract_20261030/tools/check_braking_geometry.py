"""Compare the independent geometry probe against Shapely on CPU."""
import argparse
import ast
import hashlib
import json
import math
from pathlib import Path
import random
import sys
import shapely
from shapely.geometry import MultiPoint,Polygon


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--source',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    text=args.source.read_text('utf-8');tree=ast.parse(text);functions=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in ['hull','overlap']];assert len(functions)==2
    namespace={};exec(compile(ast.Module(body=functions,type_ignores=[]),'geometry_probe_functions','exec'),namespace)
    rng=random.Random(235);compared=0
    for _ in range(800):
        polygons=[]
        for role in range(2):
            x,y=[rng.uniform(-6.,6.) for _ in range(2)];a,b=[rng.uniform(.2,3.) for _ in range(2)];angle=rng.uniform(-math.pi,math.pi);c,s=math.cos(angle),math.sin(angle)
            corners=[(x+u*c-v*s,y+u*s+v*c) for u,v in [(-a,-b),(-a,b),(a,b),(a,-b)]]
            points=corners+[(x,y),corners[0],corners[2]];rng.shuffle(points);h=namespace['hull'](points)
            assert abs(Polygon(h).area-MultiPoint(points).convex_hull.area)<1e-8;polygons.append(h)
        assert namespace['overlap'](*polygons)==Polygon(polygons[0]).intersects(Polygon(polygons[1]));compared+=1
    box=[(0.,0.),(2.,0.),(2.,2.),(0.,2.)]
    assert namespace['overlap'](box,box) and namespace['overlap'](box,[(x+2.,y) for x,y in box]) and not namespace['overlap'](box,[(x+2.01,y) for x,y in box]);compared+=3
    result={'status':'passed','execution':'CPU, independent Shapely/GEOS comparison','random_convex_hulls_and_overlap_pairs':800,'explicit_overlap_touch_and_separation':3,'checks':compared,'shapely_version':shapely.__version__,'python':sys.version,'probe_source_sha256':hashlib.sha256(args.source.read_bytes()).hexdigest(),'check_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result))


if __name__=='__main__':main()
