"""Measure the selected route's deviation from the planner's straight frame."""
from pathlib import Path
import hashlib
import json
import math

batch=Path(__file__).resolve().parents[1]


def main():
    source=batch/'records/route_probe.json';data=json.loads(source.read_text('utf-8'))
    route=next(c for c in data['choices'] if c['length_m']==80. and c['status']=='found')['waypoints']
    origin=route[0]['position_m'];angle=math.radians(route[0]['yaw_deg']);c=math.cos(angle);s=math.sin(angle)
    x=[(w['position_m'][0]-origin[0])*c+(w['position_m'][1]-origin[1])*s for w in route]
    y=[-(w['position_m'][0]-origin[0])*s+(w['position_m'][1]-origin[1])*c for w in route]
    result={'status':'passed','route_length_m':80.,'maximum_lateral_deviation_m':max(abs(v) for v in y),
        'maximum_yaw_deviation_deg':max(abs(w['yaw_deg']-route[0]['yaw_deg']) for w in route),
        'end_s_m':x[-1],'end_lateral_m':y[-1],'route_receipt_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),
        'measurement_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'lateral_tolerance_m':.5,'yaw_tolerance_deg':5.}
    assert result['maximum_lateral_deviation_m']<.5 and result['maximum_yaw_deviation_deg']<5. and x[-1]>=79.9
    (batch/'records/route_straightness.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps(result))


if __name__=='__main__':main()
