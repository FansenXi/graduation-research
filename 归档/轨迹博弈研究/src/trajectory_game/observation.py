"""Participant-local observations and causal motion features."""
from __future__ import annotations
from collections import deque
import math
from .contracts import Observation, ObservationSample, ObservedActor, FeatureFrame
__all__=['ObservationBuilder','FeatureEncoder','fit_position_speed_mps']


def fit_position_speed_mps(positions, end_frame, physics_step_ns):
    """Fit the planar displacement slope on the supplied causal window."""
    if len(positions) < 2:
        return None
    dt = physics_step_ns / 1e9
    times = [(frame-end_frame)*dt for frame in positions]
    mean = sum(times)/len(times)
    denominator = sum((time-mean)**2 for time in times)
    if denominator <= 0:
        return None
    slopes = [sum((time-mean)*position[axis] for time, position in zip(times, positions.values()))/denominator
              for axis in range(2)]
    return math.hypot(*slopes)

class ObservationBuilder:
    def __init__(self,clock,public_geometry):
        self.clock=clock;self.geometry=public_geometry
    def reset(self,actor_spec,rng):
        self.actor=actor_spec;self.spec=actor_spec.observation;self.rng=rng
        self.pending=[];self.history=deque();self.bias={};self.initialized=False;self.last_frame=None
    def update(self,world):
        if self.last_frame is not None and world.frame<=self.last_frame:raise ValueError('observation frames must increase')
        self.last_frame=world.frame
        sampling=world.frame%self.clock.observation_period_frames==0
        acquire=sampling and (not self.initialized or self.rng.uniform(self.actor.actor_id,world.frame,'attention')<self.spec.attention_probability)
        if acquire:
            own=world.actors[self.actor.actor_id];seen=[];noise=self.spec.noise
            rho=noise.get('correlation',0.);factor=math.sqrt(max(0.,1-rho*rho))
            for key,other in sorted(world.actors.items()):
                if key==self.actor.actor_id or math.dist(own.position_sl_m,other.position_sl_m)>self.spec.range_m:continue
                previous=self.bias.get(key,(0.,0.,0.,0.));errors=[]
                for i in range(4):
                    sigma=noise.get('position_sigma_m' if i<2 else 'speed_sigma_mps',0.)
                    errors.append(rho*previous[i]+sigma*factor*self.rng.normal(self.actor.actor_id,world.frame,'perception.'+key,i))
                self.bias[key]=tuple(errors)
                pos=tuple(other.position_sl_m[i]+errors[i] for i in range(2));vel=tuple(other.velocity_sl_m[i]+errors[i+2] for i in range(2))
                polygon=tuple((v[0]+errors[0],v[1]+errors[1]) for v in other.box_vertices_sl_m)
                seen.append(ObservedActor(key,pos,vel,other.body_heading_rad,math.atan2(vel[1],vel[0]) if math.hypot(*vel)>.1 else None,
                    polygon,world.frame,world.frame+self.spec.delay_frames,True,{'position_sigma_m':noise.get('position_sigma_m',0.),'speed_sigma_mps':noise.get('speed_sigma_mps',0.)}))
            oid=f'{self.actor.actor_id}.obs.{world.frame}'
            self.pending.append(ObservationSample(oid,world.frame,world.frame+self.spec.delay_frames,own,tuple(seen)));self.initialized=True
        due=[s for s in self.pending if s.available_frame<=world.frame]
        self.pending=[s for s in self.pending if s.available_frame>world.frame]
        if not due:return None
        for sample in sorted(due,key=lambda s:s.observed_frame):self.history.append(sample)
        latest=due[-1];window=max(60,self.actor.feature_spec.fit_window_frames*3) if self.actor.feature_spec else 60
        while self.history and self.history[0].observed_frame<latest.observed_frame-window:self.history.popleft()
        return Observation(self.actor.actor_id,latest.observation_id,latest.observed_frame,latest.available_frame,
            latest.own_state,latest.observed_actors,self.geometry,tuple(self.history))

class FeatureEncoder:
    def __init__(self,clock):self.clock=clock
    def encode(self,obs,spec):
        if spec.fit_window_frames*self.clock.physics_step_ns!=1000000000:raise ValueError('feature window must cover exactly one second')
        samples={s.observed_frame:s for s in obs.history if obs.observed_frame-spec.fit_window_frames<=s.observed_frame<=obs.observed_frame and s.available_frame<=obs.available_frame}
        samples[obs.observed_frame]=ObservationSample(obs.observation_id,obs.observed_frame,obs.available_frame,obs.own_state,obs.observed_actors)
        history=[samples[f] for f in sorted(samples)]
        complete=len(history)>=spec.minimum_samples and history[0].observed_frame<=obs.observed_frame-spec.fit_window_frames
        fitted=None
        if complete:
            positions = {sample.observed_frame: sample.own_state.position_sl_m for sample in history}
            fitted = fit_position_speed_mps(positions, obs.observed_frame, self.clock.physics_step_ns)
        return FeatureFrame(obs.actor_id,spec.spec_id,obs.observed_frame,obs.available_frame,
            {'speed_instant':math.hypot(*obs.own_state.velocity_sl_m),'speed_fit_past_1s':fitted},
            {'speed_instant':True,'speed_fit_past_1s':fitted is not None})
