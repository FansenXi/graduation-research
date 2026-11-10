"""Project visible actor measurements and retain the measured footprint with them."""
from dataclasses import dataclass
import math
from visibility import Measurement
from joint_prediction import Actor


@dataclass(frozen=True)
class ShapeMeasurement(Measurement):
    half_s_m: float
    half_lateral_m: float
    kind: str

    def __post_init__(self):
        super().__post_init__()
        if self.kind not in ['pedestrian','bicycle']:raise ValueError('Invalid observed class')
        if any(type(x) not in [int,float] or not math.isfinite(x) or x<=0 for x in [self.half_s_m,self.half_lateral_m]):raise ValueError('Invalid observed footprint')


def project_actor(state,origin,road_yaw_deg,role,kind):
    angle=math.radians(road_yaw_deg);c,s=math.cos(angle),math.sin(angle)
    x,y,_=state['position_m'];vx,vy,_=state['velocity_mps'];vertices=state['bounding_box_world_vertices_m']
    along=[(p[0]-origin[0])*c+(p[1]-origin[1])*s for p in vertices]
    lateral=[-(p[0]-origin[0])*s+(p[1]-origin[1])*c for p in vertices]
    return Actor(role,kind,(x-origin[0])*c+(y-origin[1])*s,-(x-origin[0])*s+(y-origin[1])*c,
        vx*c+vy*s,-vx*s+vy*c,(max(along)-min(along))*.5,(max(lateral)-min(lateral))*.5)


def measure_visible(state,frame,time_s,origin,road_yaw_deg,kind):
    actor=project_actor(state,origin,road_yaw_deg,'crosser',kind)
    return ShapeMeasurement(frame,time_s,actor.s_m,actor.lateral_m,actor.v_s_mps,actor.v_lateral_mps,actor.half_s_m,actor.half_lateral_m,actor.kind)


def observed_actor(sample,age_s,compensated):
    if not isinstance(sample,ShapeMeasurement) or type(age_s) not in [int,float] or not math.isfinite(age_s) or age_s<0:raise ValueError('Valid cached measurement and age required')
    age=age_s if compensated else 0.
    return Actor('crosser',sample.kind,sample.s_m+sample.v_s_mps*age,sample.lateral_m+sample.v_lateral_mps*age,
        sample.v_s_mps,sample.v_lateral_mps,sample.half_s_m,sample.half_lateral_m)


def mounted_position(ego_state,offset):
    roll,pitch,yaw=[math.radians(x) for x in ego_state['rotation_deg']];cr,sr=math.cos(roll),math.sin(roll);cp,sp=math.cos(pitch),math.sin(pitch);cy,sy=math.cos(yaw),math.sin(yaw)
    rotation=((cp*cy,cy*sp*sr-sy*cr,-cy*sp*cr-sy*sr),(cp*sy,sy*sp*sr+cy*cr,-sy*sp*cr+cy*sr),(sp,-cp*sr,cp*cr))
    return [ego_state['position_m'][i]+sum(rotation[i][j]*offset[j] for j in range(3)) for i in range(3)]
