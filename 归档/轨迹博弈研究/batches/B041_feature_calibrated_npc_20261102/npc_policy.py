"""Closed-loop response policy plus persistent motion calibrated from aggregate data."""
import hashlib,json,math
from pathlib import Path
import numpy as np
from response_policy import Policy as ResponsePolicy,uniform

def binof(x,edges):return int(np.clip(np.searchsorted(edges,x,side='right')-1,0,len(edges)-2))
def wrap(x):return (x+math.pi)%(2*math.pi)-math.pi

class Policy:
 def __init__(self,root,family,seed,version,initial,goal):
  self.root=Path(root);self.family=family;self.seed=seed;self.version=version
  self.response=ResponsePolicy(self.root/'configs/response_actor.json',family,seed)
  d=json.loads((self.root/'configs/motion_features.json').read_text());self.cfg=d['config']
  kind='pedestrian' if family=='pedestrian_cross' else 'bicycle';hist=np.asarray(d['joint_histograms']['fit/'+kind],float)
  self.hist=hist;self.nv,self.na,_,self.nt=hist.shape
  self.learned=json.loads((self.root/'configs/motion_prior.json').read_text());self.w={k:np.asarray(v,dtype=np.float32) for k,v in self.learned['weights'].items()}
  edges=np.asarray(self.cfg['speed_edges_mps']);self.centers=(edges[:-1]+edges[1:])/2;self.centers[0]=0
  self.turns=np.radians((np.asarray(self.cfg['turn_edges_deg'])[:-1]+np.asarray(self.cfg['turn_edges_deg'])[1:])/2)
  self.goal=np.asarray(goal,float);self.initial=np.asarray(initial,float);self.mode_age=0.;self.was_low=True;self.temporary_until=-1.;self.bend=0.;self.last_record=None;self.last_motion=None
  self.private=dict(self.response.private,goal=self.goal.tolist(),initial_goal='synthetic_opposite_goal',
       synthetic_bend_sign=-1 if uniform(seed,-1,'bend_sign')<.5 else 1)
  self.sha256=hashlib.sha256((self.root/'configs/motion_prior.json').read_bytes()).hexdigest() if version=='learned' else hashlib.sha256((self.root/'configs/motion_features.json').read_bytes()).hexdigest() if version=='empirical' else self.response.sha256
 def prior(self,vbin,abin):
  if self.version=='learned':
   x=np.zeros(self.nv+self.na+2,np.float32);x[vbin]=1;x[self.nv+abin]=1;x[self.nv+self.na+int(self.family!='pedestrian_cross')]=1
   for k in ['0','2']:x=np.tanh(x@self.w[k+'.weight'].T+self.w[k+'.bias'])
   z=x@self.w['4.weight'].T+self.w['4.bias'];z-=z.max();p=np.exp(z).reshape(self.nv,self.nt);return p/p.sum()
  c=self.hist[vbin,abin].copy()
  if c.sum()<20:c=self.hist[vbin].sum(0)
  if c.sum()<20:c=self.hist.sum((0,1))
  c+=.02;return c/c.sum()
 def decide(self,tick,elapsed,distance,ego_speed,pos,own_speed,heading):
  low=own_speed<.2;self.mode_age=self.mode_age+.25 if low==self.was_low else .25;self.was_low=low
  r=self.response.decide(tick,elapsed,distance,ego_speed,float(pos[1]),float(own_speed))
  if self.version=='baseline':
   speed=r['target_speed_mps'];goal=self.goal.copy();goal=pos-(self.goal-pos) if speed<0 else goal
   return dict(r,version=self.version,target_speed_mps=abs(speed),target_heading_rad=math.atan2(goal[1]-pos[1],goal[0]-pos[0]),
       active_goal=goal.tolist(),action_age_s=self.mode_age,prior_used=False)
  vi=binof(own_speed,self.cfg['speed_edges_mps']);ai=binof(self.mode_age,self.cfg['age_edges_s']);joint=self.prior(vi,ai)
  p_speed=joint.sum(1);ped=self.family=='pedestrian_cross';cap=1.8 if ped else 4.5
  mapped=np.array([0.,1.05,1.6,.65] if ped else [0.,2.2,3.2,4.2])
  sigma=.25 if ped else .55
  likelihood=sum(float(p)*np.exp(-.5*((self.centers-s)/sigma)**2) for p,s in zip(r['action_probabilities'],mapped))
  likelihood/=likelihood.sum();ps=.45*p_speed+.55*likelihood
  ps[self.centers>cap]=0.;ps/=ps.sum()
  u=uniform(self.seed,tick,'motion_speed');idx=min(self.nv-1,int(np.searchsorted(np.cumsum(ps),u)))
  speed=float(self.centers[idx]);angles=joint[idx].copy();angles/=angles.sum()
  angle_idx=min(self.nt-1,int(np.searchsorted(np.cumsum(angles),uniform(self.seed,tick,'motion_turn'))))
  delta=float(self.turns[angle_idx]);delta=max(-.5,min(.5,delta))
  update=tick%2==0 or self.last_motion is None
  if update:
   self.last_motion=(speed,ps.copy(),idx,angle_idx,u,uniform(self.seed,tick,'motion_turn'),vi,ai)
   self.bend=.85*self.bend+.15*delta
  else:
   speed,ps,idx,angle_idx,u,turn_u,vi,ai=self.last_motion
  # A temporary retreat is selected by the trained response actor and held before reassessment.
  if r['executed_action']==3 and ped and elapsed>self.temporary_until+1.:
   self.temporary_until=elapsed+1.;self.retreat_goal=np.asarray([pos[0],min(self.initial[1]+.2,pos[1]+.8)])
  if elapsed<self.temporary_until:goal=self.retreat_goal
  else:
   progress=np.clip((self.initial[1]-pos[1])/(self.initial[1]-self.goal[1]),0,1)
   offset=self.private['synthetic_bend_sign']*.9*math.sin(math.pi*progress)
   goal=self.goal.copy();goal[0]+=offset
  bearing=math.atan2(goal[1]-pos[1],goal[0]-pos[0])
  return dict(r,version=self.version,target_speed_mps=speed,target_heading_rad=bearing+self.bend,
      active_goal=goal.tolist(),action_age_s=self.mode_age,motion_speed_probabilities=ps.tolist(),
      sampled_speed_bin=idx,sampled_turn_bin=angle_idx,prior_used=True,
      motion_uniforms=[u,self.last_motion[5]],turn_residual_rad=self.bend,prior_updated=update,
      speed_cap_mps=cap,empirical_context=[vi,ai])
