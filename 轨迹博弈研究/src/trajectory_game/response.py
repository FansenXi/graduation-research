"""Candidate-conditioned ego-response rollouts with call-local state."""
import math
from .contracts import PreviewTiming, ReferenceSample, ReferenceTrajectory, ResponseBranch, ResponseBundle
from .motion import preview_candidate
from .scenario import clearance_m
__all__=['ResponseModel']

class ResponseModel:
    def __init__(self,clock,model,own_delay):self.clock=clock;self.model=model;self.own_delay=own_delay
    def predict(self,context,candidates,motion_spec):
        if context.observation is None or context.belief is None:raise ValueError('response requires an observation and belief')
        obs=context.observation
        if obs.available_frame>context.frame:raise ValueError('future observation in response')
        delay=self.own_delay.frames if self.own_delay.kind=='fixed' else math.ceil(sum(v*p for v,p in zip(self.own_delay.values,self.own_delay.probabilities)))
        timing=PreviewTiming(context.frame,delay,self.clock.control_application_lag_frames,self.model.horizon_frames,self.model.step_frames,self.clock.physics_step_ns)
        branches=[];dt=self.clock.physics_step_ns/1e9
        for candidate in candidates:
            own=preview_candidate(candidate,context,motion_spec,timing)
            own_by_frame={s.frame:s for s in own.samples}
            for other in obs.observed_actors:
                if not other.valid:continue
                age=(context.frame-other.observed_frame)*dt
                heading=other.body_heading_rad
                initial_speed=max(0.,other.velocity_sl_m[0]*math.cos(heading)+other.velocity_sl_m[1]*math.sin(heading))
                origin=(other.position_sl_m[0]+other.velocity_sl_m[0]*age,other.position_sl_m[1]+other.velocity_sl_m[1]*age)
                half_length=max(abs(v[0]-other.position_sl_m[0]) for v in other.box_vertices_sl_m)
                half_width=max(abs(v[1]-other.position_sl_m[1]) for v in other.box_vertices_sl_m)
                own_half_width=max(abs(v[1]-context.own_feedback.own_state.position_sl_m[1]) for v in context.own_feedback.own_state.box_vertices_sl_m)
                for hypothesis,p in context.belief.hypothesis_probabilities.items():
                    position=origin;speed=initial_speed;values=[ReferenceSample(context.frame,position,speed,heading)]
                    for step in range(1,self.model.horizon_frames+1):
                        frame=context.frame+step
                        sample=own_by_frame.get(frame)
                        if sample is None:
                            sample=min(own.samples,key=lambda s:abs(s.frame-frame))
                        lateral=sample.position_sl_m[1]-position[1]
                        clearance=abs(lateral)-half_width-own_half_width-obs.public_map.conflict_margin_m
                        closing=-math.copysign(1.,lateral or 1.)*sample.speed_mps*math.sin(sample.heading_rad)
                        approaching=clearance<=0 or closing>0 and clearance/closing<=self.model.horizon_frames*dt
                        before_conflict=position[0]-half_length<obs.public_map.conflict_s_m
                        acceleration=0.
                        if step>self.model.other_reaction_delay_frames:
                            if hypothesis=='YIELD' and before_conflict and approaching:
                                stop_s=obs.public_map.conflict_s_m-half_length-obs.public_map.conflict_margin_m
                                distance=max(0.,stop_s-position[0])
                                target=math.sqrt(2*self.model.yield_deceleration_mps2*distance)
                                if speed>target or sample.speed_mps>motion_spec.stop_speed_epsilon:acceleration=-self.model.yield_deceleration_mps2
                            elif hypothesis=='RESUME' and clearance>0:
                                acceleration=self.model.resume_acceleration_mps2
                        if acceleration>0:acceleration=min(acceleration,max(0.,(self.model.max_speed_mps-speed)/dt))
                        speed=max(0.,speed+acceleration*dt)
                        position=(position[0]+speed*math.cos(heading)*dt,position[1]+speed*math.sin(heading)*dt)
                        if step%self.model.step_frames==0 or step==self.model.horizon_frames:values.append(ReferenceSample(frame,position,speed,heading))
                    trajectory=ReferenceTrajectory('road_s_l_right_v1',context.frame,context.frame+self.model.horizon_frames,tuple(values))
                    branches.append(ResponseBranch(candidate.candidate_id,other.actor_id,hypothesis,p,trajectory,True,self.model.model_version))
        return ResponseBundle(context.actor_id,context.frame,tuple(c.candidate_id for c in candidates),tuple(branches),self.model.model_version,
            {'own_delay_frames':delay,'own_delay_estimator':'fixed' if self.own_delay.kind=='fixed' else 'mean_ceiling','other_reaction_delay_frames':self.model.other_reaction_delay_frames})
