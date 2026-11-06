"""World-frame forecast region events with source-equivalent buffered route geometry."""
import math
import numpy as np
from numba import njit
from shapely.geometry import Polygon
from shapely.ops import unary_union
from motion_events import match_queries
from scene_geometry import paired_ego_clearance

KINDS=('crosswalk_entry','road_area_entry','ego_route_corridor_entry','geometric_conflict_candidate')


@njit
def ring_distances(points,vertices,offsets):
    result=np.full(len(points),np.nan)
    for i in range(len(points)):
        x,y=points[i,0],points[i,1]
        if not math.isfinite(x) or not math.isfinite(y):continue
        distance=math.inf;inside=False
        for ring in range(len(offsets)-1):
            first,last=offsets[ring],offsets[ring+1]
            for j in range(first,last):
                k=first if j+1==last else j+1
                ax,ay=vertices[j,0],vertices[j,1];dx,dy=vertices[k,0]-ax,vertices[k,1]-ay
                norm=dx*dx+dy*dy
                if norm<=0:continue
                f=max(0.,min(1.,((x-ax)*dx+(y-ay)*dy)/norm))
                distance=min(distance,math.sqrt((x-ax-f*dx)**2+(y-ay-f*dy)**2))
                if (ay>y)!=(vertices[k,1]>y) and x<ax+(y-ay)*dx/dy:inside=not inside
        result[i]=distance if inside else -distance
    return result


def prepare_recorded_route(ego_xy,ego_yaw,length_m,width_m):
    if not len(ego_xy):return dict(vertices=np.empty((0,2)),offsets=np.array([0],np.int64))
    corners=np.array([[length_m/2,width_m/2],[-length_m/2,width_m/2],[-length_m/2,-width_m/2],[length_m/2,-width_m/2]])
    polygons=[]
    for xy,yaw in zip(ego_xy,ego_yaw):
        c,s=np.cos(yaw),np.sin(yaw);polygons.append(Polygon(corners@np.array([[c,s],[-s,c]])+xy))
    union=unary_union(polygons);parts=[union] if union.geom_type=='Polygon' else list(union.geoms)
    rings=[];offsets=[0]
    for polygon in parts:
        if polygon.geom_type!='Polygon' or polygon.is_empty or not polygon.is_valid:raise ValueError('Invalid exact ego footprint union')
        for ring in [polygon.exterior,*polygon.interiors]:
            xy=np.asarray(ring.coords)[:-1,:2];rings.append(xy);offsets.append(offsets[-1]+len(xy))
    return dict(vertices=np.concatenate(rings),offsets=np.asarray(offsets,np.int64))


def static_signed_distance(points,family,regions,route,target_radius,config):
    points=np.asarray(points,dtype=np.float64)
    if family in ['crosswalk','road_area']:
        values=np.full(len(points),np.nan)
        for item in regions:
            if item['family']!=family:continue
            vertices=np.asarray(item['vertices'],dtype=np.float64)
            values=np.fmax(values,ring_distances(points,vertices,np.array([0,len(vertices)],np.int64)))
        return values
    if family!='ego_route_corridor':raise ValueError('Unknown static region family')
    if len(route['offsets'])<2:return np.full(len(points),np.nan)
    signed=ring_distances(points,route['vertices'],route['offsets'])
    # The reference entry boundary lies outside the raw ego union: margin+radius > band.
    # Outside-union distance equals min oriented-rectangle clearance exactly; deep interior
    # values can be clipped because both representations are confidently inside.
    return config['default_clearance_margin_m']+np.asarray(target_radius)-np.maximum(-signed,0.)


@njit
def _region_query(values,horizon,dt,band,min_steps,min_count,max_interval_steps):
    length=len(values);states=np.empty(length,np.int8);starts=np.empty(length,np.int64);ends=np.empty(length,np.int64)
    counts=np.empty(length,np.int64);segments=np.empty(length,np.int64);nr=0;segment=0;missing=False
    for j in range(length):
        value=values[j]
        if not math.isfinite(value):segment+=1;missing=True;continue
        state=0 if value < -band else 1 if value > band else -1
        if state<0:continue
        if nr==0 or states[nr-1]!=state or segments[nr-1]!=segment:
            states[nr]=state;starts[nr]=j;ends[nr]=j;counts[nr]=1;segments[nr]=segment;nr+=1
        else:ends[nr-1]=j;counts[nr-1]+=1
    present=False;ambiguous=missing;onset=np.full(3,np.nan)
    for r in range(nr-1):
        if states[r]!=0 or states[r+1]!=1:continue
        lo,hi=ends[r],starts[r+1];lower=(lo-20)*dt;upper=(hi-20)*dt
        supported=segments[r]==segments[r+1] and counts[r]>=min_count and counts[r+1]>=min_count and ends[r]-starts[r]>=min_steps and ends[r+1]-starts[r+1]>=min_steps and hi-lo<=max_interval_steps
        if upper>0 and lower<=horizon:ambiguous=True
        if supported and lower>0 and upper<=horizon:
            reference=hi
            for j in range(lo,hi+1):
                if math.isfinite(values[j]) and values[j]>=0:reference=j;break
            center=(reference-20)*dt
            if not present or center<onset[0]:onset[0]=center;onset[1]=lower;onset[2]=upper
            present=True
    if present:ambiguous=False
    return present,ambiguous,onset


@njit
def region_event_batch(signed,horizon,dt,band,min_steps,min_count,max_interval_steps):
    present=np.zeros(len(signed),np.bool_);ambiguous=np.zeros(len(signed),np.bool_);onset=np.full((len(signed),3),np.nan)
    for i in range(len(signed)):present[i],ambiguous[i],onset[i]=_region_query(signed[i],horizon,dt,band,min_steps,min_count,max_interval_steps)
    return present,ambiguous,onset


def region_events_for_signals(signals,horizon_s,config,confirmation_s=2.):
    signals=np.asarray(signals,dtype=np.float64);need=21+round((horizon_s+confirmation_s)/config['dt_s'])
    if signals.ndim!=4 or signals.shape[-1]!=4 or signals.shape[2]<need:raise ValueError('Incomplete regional confirmation signals')
    n,k=signals.shape[:2];present=np.zeros((n,k,4),bool);ambiguous=np.zeros_like(present);onset=np.full((n,k,4,3),np.nan)
    min_steps=math.ceil((config['default_state_duration_s']-config['time_tolerance_s'])/config['dt_s'])
    min_count=round(config['default_state_duration_s']/config['dt_s'])+1
    for family in range(4):
        p,a,o=region_event_batch(signals[:,:,:need,family].reshape(n*k,need),float(horizon_s),config['dt_s'],config['default_boundary_band_m'],min_steps,min_count,round(config['maximum_transition_interval_s']/config['dt_s']))
        present[:,:,family]=p.reshape(n,k);ambiguous[:,:,family]=a.reshape(n,k);onset[:,:,family]=o.reshape(n,k,3)
    return dict(present=present,ambiguous=ambiguous,onset=onset)


def world_region_signals(joined_local,origin,heading,radius,anchor_us,anchor_signed,context,regions,route,config):
    """Evaluate complete causal-history/forecast paths against factual reference regions."""
    local=np.asarray(joined_local,dtype=np.float64);radius=np.asarray(radius);n,k,length=local.shape[:3]
    if local.shape[-1]!=2 or np.any(radius<0) or config['default_clearance_margin_m']<=config['default_boundary_band_m']:raise ValueError('Invalid route inflation geometry')
    angle=np.asarray(heading)-np.pi/2;c=np.cos(angle)[:,None,None];s=np.sin(angle)[:,None,None]
    world=np.stack([local[:,:,:,0]*c-local[:,:,:,1]*s,local[:,:,:,0]*s+local[:,:,:,1]*c],axis=-1)+np.asarray(origin)[:,None,None]
    max_displacement=np.linalg.norm(local,axis=-1).max(axis=2);signals=np.full((n,k,length,4),np.nan);skipped={}
    for family,slot in [('crosswalk',0),('road_area',1),('ego_route_corridor',2)]:
        known=np.isfinite(anchor_signed[:,slot]);safe=known[:,None]&(np.abs(anchor_signed[:,slot,None])>config['default_boundary_band_m']+max_displacement+1e-4)
        active=known[:,None]&~safe;skipped[family]=int(safe.sum())
        signals[:,:,:,slot]=np.where(safe[:,:,None],anchor_signed[:,slot,None,None],np.nan)
        if active.any():
            rows,modes=np.nonzero(active);points=world[rows,modes].reshape(-1,2);radii=np.repeat(np.asarray(radius)[rows],length)
            values=static_signed_distance(points,family,regions,route,radii,config).reshape(len(rows),length)
            signals[rows,modes,:,slot]=values
    if not len(context['ego_timestamp_us']):return signals,skipped
    queries=np.asarray(anchor_us)[:,None]+np.arange(-20,length-20,dtype=np.int64)[None]*round(config['dt_s']*1e6)
    at,valid=match_queries(context['ego_timestamp_us'],queries,round(config['time_tolerance_s']*1e6))
    ego_xy=context['ego_xy'][at];ego_yaw=context['ego_yaw_rad'][at]
    paired=paired_ego_clearance(world.reshape(-1,2),np.broadcast_to(ego_xy[:,None],(n,k,length,2)).reshape(-1,2),
        np.broadcast_to(ego_yaw[:,None],(n,k,length)).reshape(-1),np.broadcast_to(np.asarray(radius)[:,None,None],(n,k,length)).reshape(-1),
        config['ego_length_m'],config['ego_width_m']).reshape(n,k,length)
    signals[:,:,:,3]=np.where(valid[:,None],config['default_clearance_margin_m']-paired,np.nan)
    return signals,skipped
