"""A measured local mapping from GNSS coordinates to the simulator map frame."""
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class GpsMapFrame:
    world_origin:tuple
    gps_origin:tuple
    world_basis:tuple
    inverse_geo_basis:tuple

    @classmethod
    def from_points(cls,world_points,gps_points):
        if len(world_points)!=3 or len(gps_points)!=3:raise ValueError('Three map calibration points required')
        if any(len(p)!=3 or not all(math.isfinite(v) for v in p) for p in (*world_points,*gps_points)):
            raise ValueError('Map calibration requires finite XYZ and latitude/longitude/altitude triples')
        world0,gps0=tuple(world_points[0]),tuple(gps_points[0])
        world_basis=tuple(tuple(world_points[j][i]-world0[i] for i in range(2)) for j in (1,2))
        a,b=gps_points[1][0]-gps0[0],gps_points[2][0]-gps0[0]
        c,d=gps_points[1][1]-gps0[1],gps_points[2][1]-gps0[1]
        det=a*d-b*c
        if abs(det)<1e-20:raise ValueError('GNSS calibration basis is singular')
        return cls(world0,gps0,world_basis,((d/det,-b/det),(-c/det,a/det)))

    def to_world(self,gps):
        if len(gps)!=3 or not all(math.isfinite(v) for v in gps):raise ValueError('Finite GNSS triple required')
        delta=(gps[0]-self.gps_origin[0],gps[1]-self.gps_origin[1])
        weights=tuple(sum(row[i]*delta[i] for i in range(2)) for row in self.inverse_geo_basis)
        return tuple(self.world_origin[i]+sum(weights[j]*self.world_basis[j][i] for j in range(2)) for i in range(2))+(self.world_origin[2]+gps[2]-self.gps_origin[2],)
