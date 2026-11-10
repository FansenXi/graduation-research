"""Instance-mask visibility and a track updated only by visible measurements."""
from dataclasses import dataclass
import math


def visible_pixels(bgra,actor_id,semantic_tags):
    import numpy as np
    if not isinstance(bgra,np.ndarray) or bgra.dtype!=np.uint8 or bgra.ndim!=3 or bgra.shape[2]!=4 or min(bgra.shape[:2])<1:raise ValueError('BGRA uint8 image required')
    if type(actor_id) is not int or not 0<actor_id<=65535:raise ValueError('Instance encoding requires an unambiguous16bit actor ID')
    if not isinstance(semantic_tags,tuple) or not semantic_tags or len(set(semantic_tags))!=len(semantic_tags) or any(type(t) is not int or not 0<=t<=255 for t in semantic_tags):raise ValueError('Semantic class tags required')
    # CARLA0.9.16 Tagger: R=class, G=low ID byte, B=high ID byte. Raw images are BGRA.
    identifiers=bgra[:,:,1].astype(np.uint16)+(bgra[:,:,0].astype(np.uint16)<<8)
    mask=(identifiers==actor_id)&np.isin(bgra[:,:,2],semantic_tags)
    y,x=np.nonzero(mask);count=int(mask.sum())
    return {'pixel_count':count,'pixel_bounds_xyxy':[int(x.min()),int(y.min()),int(x.max()),int(y.max())] if count else None,
        'semantic_pixel_counts':{str(tag):int((mask&(bgra[:,:,2]==tag)).sum()) for tag in semantic_tags}}


@dataclass(frozen=True)
class Measurement:
    frame: int
    time_s: float
    s_m: float
    lateral_m: float
    v_s_mps: float
    v_lateral_mps: float

    def __post_init__(self):
        if type(self.frame) is not int or self.frame<0:raise ValueError('Invalid measurement frame')
        if any(type(v) not in [int,float] or not math.isfinite(v) for v in [self.time_s,self.s_m,self.lateral_m,self.v_s_mps,self.v_lateral_mps]) or self.time_s<0:raise ValueError('Invalid measurement state')


@dataclass(frozen=True)
class Observation:
    current_frame: int
    current_time_s: float
    visible: bool
    pixel_count: int
    sample: Measurement|None
    age_s: float|None
    valid_for_planning: bool


class VisibleTrack:
    def __init__(self,minimum_pixels=4,maximum_age_s=2.):
        if type(minimum_pixels) is not int or minimum_pixels<1:raise ValueError('Positive visibility threshold required')
        if type(maximum_age_s) not in [int,float] or not math.isfinite(maximum_age_s) or maximum_age_s<0:raise ValueError('Invalid track age limit')
        self.minimum_pixels=minimum_pixels;self.maximum_age_s=maximum_age_s;self.last=None;self.last_frame=None;self.last_time=None

    def update(self,frame,time_s,pixel_count,measurement_reader):
        if type(frame) is not int or frame<0 or type(time_s) not in [int,float] or not math.isfinite(time_s) or time_s<0:raise ValueError('Invalid observation clock')
        if type(pixel_count) is not int or pixel_count<0:raise ValueError('Invalid pixel count')
        if self.last_frame is not None and (frame<=self.last_frame or time_s<=self.last_time):raise ValueError('Observation clock must advance')
        visible=pixel_count>=self.minimum_pixels;sample=self.last
        if visible:
            # The world-state reader is invoked only after the image establishes visibility.
            sample=measurement_reader()
            if not isinstance(sample,Measurement) or sample.frame!=frame or abs(sample.time_s-time_s)>1e-8:raise ValueError('Visible measurement must match the image frame')
        self.last=sample;self.last_frame=frame;self.last_time=time_s
        age=None if sample is None else time_s-sample.time_s
        return Observation(frame,time_s,visible,pixel_count,sample,age,sample is not None and age<=self.maximum_age_s+1e-8)
