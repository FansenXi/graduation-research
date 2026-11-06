"""Frozen learned actor, keyed randomness, finite perception and motor memory."""
import hashlib,json,math
from pathlib import Path
import numpy as np


def uniform(seed,tick,component):
    word=hashlib.sha256(f'{seed}|{tick}|{component}'.encode()).digest()[:8]
    return (int.from_bytes(word,'big')+.5)/2**64


def normal(seed,tick,component):
    return math.sqrt(-2*math.log(max(1e-12,uniform(seed,tick,component+'u'))))*math.cos(2*math.pi*uniform(seed,tick,component+'v'))


class Policy:
    def __init__(self,path,family,seed):
        self.path=Path(path);self.data=json.loads(self.path.read_text());self.sha256=hashlib.sha256(self.path.read_bytes()).hexdigest()
        self.w={k:np.asarray(v,dtype=np.float32) for k,v in self.data['weights'].items()};self.family=family;self.seed=seed
        self.private={'urgency':uniform(seed,-1,'urgency'),'risk_preference':.7+.6*uniform(seed,-1,'risk'),
                      'attention_probability':.75+.25*uniform(seed,-1,'attention'),
                      'execution_delay_ticks':min(2,int(uniform(seed,-1,'delay')*3)),
                      'initial_goal':'cross_to_opposite_side'}
        self.memory=np.zeros(10,dtype=np.float32);self.bias=np.zeros(2,dtype=np.float32);self.queue=[];self.perceived=None;self.last_v=None;self.last_tick=-1
    def probabilities(self,features):
        x=np.asarray(features,dtype=np.float32)
        for key in ['0','2']:x=np.tanh(x@self.w[key+'.weight'].T+self.w[key+'.bias'])
        x=x@self.w['4.weight'].T+self.w['4.bias'];x-=x.max();p=np.exp(x);return p/p.sum()
    def decide(self,tick,elapsed,distance,ego_speed,lateral,own_signed_speed):
        assert tick==self.last_tick+1;self.last_tick=tick
        observed=self.perceived is None or uniform(self.seed,tick,'attention')<self.private['attention_probability']
        if observed:
            self.bias=self.bias*.8+np.asarray([normal(self.seed,tick,'distance')*.12,normal(self.seed,tick,'speed')*.025],dtype=np.float32)
            self.perceived=[distance+float(self.bias[0]),ego_speed+float(self.bias[1])]
        else:self.perceived[0]-=self.perceived[1]*.25
        d,v=self.perceived;a=0. if self.last_v is None else (v-self.last_v)/.25;self.last_v=v
        # The final feature is goal progress; no ego future, policy or hidden simulator state.
        f=np.asarray([d/30,v/6,lateral/6,own_signed_speed/4,elapsed/20,self.private['urgency'],self.private['risk_preference'],
                      float(self.family=='pedestrian_cross'),a/4,(4.2-lateral)/10],dtype=np.float32).clip(-3,3)
        x=np.concatenate([f,self.memory]);self.memory=f.copy();p=self.probabilities(x);u=uniform(self.seed,tick,'action')
        sampled=min(3,int(np.searchsorted(np.cumsum(p),u)));self.queue.insert(0,sampled);self.queue=self.queue[:3]
        delay=self.private['execution_delay_ticks'];executed=self.queue[min(delay,len(self.queue)-1)] if len(self.queue)>delay else 0
        target=self.data['action_speed_mps'][self.family][executed]
        return {'policy_family':'learned_stochastic_PPO','tick':tick,'elapsed_s':elapsed,'features':x.tolist(),
                'perception_updated':observed,'action_probabilities':p.tolist(),'uniform':u,'sampled_action':sampled,
                'executed_action':executed,'target_speed_mps':target,'private_state':self.private,'checkpoint_sha256':self.sha256}
