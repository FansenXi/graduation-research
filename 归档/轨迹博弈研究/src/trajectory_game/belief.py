"""Finite-hypothesis filtering on newly available motion evidence."""
from __future__ import annotations
import math
from .contracts import BeliefState
__all__=['BeliefTracker']

class BeliefTracker:
    def __init__(self,clock):self.clock=clock
    def reset(self,actor_id,model):
        self.actor_id=actor_id;self.model=model;self.prob=list(model.initial_probabilities)
        self.last_frame=None;self.transition_frame=None;self.last_observation_id=None;self.data_frame=None;self.previous={}
    def update(self,obs,frame):
        if self.last_frame is not None and frame<self.last_frame:raise ValueError('belief time moved backwards')
        period=self.clock.observation_period_frames
        if self.transition_frame is None:self.transition_frame=frame
        transitions=(frame-self.transition_frame)//period
        changed=self.last_frame is None or transitions>0
        for _ in range(transitions):
            self.prob=[sum(self.prob[i]*self.model.transition_matrix[i][j] for i in range(len(self.prob))) for j in range(len(self.prob))]
        self.transition_frame+=transitions*period
        evidence={'kind':'prediction_only'}
        if obs is not None:
            if obs.actor_id!=self.actor_id or obs.available_frame>frame or obs.observed_frame>frame:raise ValueError('belief observation actor/time mismatch')
            if obs.observation_id!=self.last_observation_id:
                changed=True
                measured=[]
                for other in obs.observed_actors:
                    before=self.previous.get(other.actor_id)
                    if before is not None and other.observed_frame>before.observed_frame:
                        dt=(other.observed_frame-before.observed_frame)*self.clock.physics_step_ns/1e9
                        delta=math.hypot(*other.velocity_sl_m)-math.hypot(*before.velocity_sl_m)
                        sigma=max(self.model.observation_uncertainty,math.sqrt(2)*other.uncertainty.get('speed_sigma_mps',0.),1e-6)
                        expected={'CRUISE':0.,'YIELD':-min(math.hypot(*before.velocity_sl_m),2.*dt),'RESUME':1.5*dt}
                        likelihood=[math.exp(max(-60.,-.5*((delta-expected[h])/sigma)**2)) for h in self.model.hypothesis_names]
                        self.prob=[p*l for p,l in zip(self.prob,likelihood)];measured.append({'actor_id':other.actor_id,'delta_speed_mps':delta,'dt_s':dt})
                    self.previous[other.actor_id]=other
                self.last_observation_id=obs.observation_id;self.data_frame=obs.observed_frame
                evidence={'kind':'new_observation','measurements':measured}
            else:evidence={'kind':'duplicate_observation'}
        if changed:
            floor=self.model.probability_floor;self.prob=[max(floor,p) for p in self.prob];total=sum(self.prob);self.prob=[p/total for p in self.prob]
        self.last_frame=frame
        return BeliefState(self.actor_id,dict(zip(self.model.hypothesis_names,self.prob)),self.data_frame,frame,self.last_observation_id,self.model.model_version,evidence)
