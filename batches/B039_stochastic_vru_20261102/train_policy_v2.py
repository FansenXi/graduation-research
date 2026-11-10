"""CPU PPO for partially observed crossing; frozen actor exports to NumPy runtime."""
import argparse,hashlib,json,time
from pathlib import Path
import numpy as np
import torch
from torch import nn


class Network(nn.Module):
    def __init__(self):
        super().__init__();self.actor=nn.Sequential(nn.Linear(20,64),nn.Tanh(),nn.Linear(64,64),nn.Tanh(),nn.Linear(64,4))
        self.critic=nn.Sequential(nn.Linear(20,64),nn.Tanh(),nn.Linear(64,64),nn.Tanh(),nn.Linear(64,1))
    def forward(self,x):return self.actor(x),self.critic(x).squeeze(-1)


class Worlds:
    def __init__(self,n,dt=.25,collision_penalty=80.):
        self.n=n;self.dt=dt;self.collision_penalty=collision_penalty;self.s=torch.zeros(n,12);self.memory=torch.zeros(n,10);self.bias=torch.zeros(n,2)
        self.obs=torch.zeros(n,20);self.ego_acc=torch.zeros(n);self.perceived=torch.zeros(n,2)
        self.attention=torch.zeros(n);self.yielding_type=torch.zeros(n,dtype=torch.bool)
        self.reset(torch.ones(n,dtype=torch.bool))
    def reset(self,m):
        k=int(m.sum());v=torch.rand(k,12)
        # d, ego speed, lateral position, crossing speed, time, urgency,
        # risk preference, type, initial ego target, yield start, yield end, delay.
        self.s[m]=torch.stack([6+v[:,0]*32,2+v[:,1]*4,3.8+v[:,2]*.8,torch.zeros(k),torch.zeros(k),
                              v[:,5],.7+v[:,6]*.6,(v[:,7]>.5).float(),2+v[:,8]*4,
                              .5+v[:,9]*3,4+v[:,10]*4,v[:,11]],dim=1)
        self.memory[m]=0.;self.bias[m]=0.;self.ego_acc[m]=0.
        self.perceived[m]=self.s[m,:2];self.attention[m]=.75+.25*torch.rand(k);self.yielding_type[m]=torch.rand(k)>.45
        if not hasattr(self,'pending'):self.pending=torch.zeros(self.n,3,dtype=torch.long)
        self.pending[m]=0;self.observe(m)
    def observe(self,m):
        s=self.s[m];k=len(s);old=self.bias[m];self.bias[m]=old*.8+torch.randn(k,2)*torch.tensor([.12,.025])
        update=(torch.rand(k)<self.attention[m])|(s[:,4]==0)
        estimate=self.perceived[m].clone();estimate[:,0]-=estimate[:,1]*self.dt
        estimate[update]=s[update,:2]+self.bias[m][update];self.perceived[m]=estimate
        feature=torch.stack([estimate[:,0]/30,estimate[:,1]/6,s[:,2]/6,s[:,3]/4,
                              s[:,4]/20,s[:,5],s[:,6],1-s[:,7],self.ego_acc[m]/4,(4.2-s[:,2])/10],dim=1).clamp(-3,3)
        self.obs[m]=torch.cat([feature,self.memory[m]],dim=1);self.memory[m]=feature
    def step(self,action):
        s=self.s;dt=self.dt;before=s[:,2].clone()
        self.pending=torch.cat([action[:,None],self.pending[:,:2]],dim=1)
        delay=(s[:,11]*3).long().clamp(max=2);executed=self.pending[torch.arange(self.n),delay]
        speeds=torch.tensor([[0.,1.25,2.6,-.65],[0.,1.2,2.8,4.]])
        target=speeds[s[:,7].long(),executed]
        accel=torch.where(s[:,7]>0,torch.full_like(target,1.8),torch.full_like(target,2.5))
        s[:,3]+=(target-s[:,3]).clamp(-accel*dt,accel*dt)
        s[:,2]-=s[:,3]*dt
        yielding=self.yielding_type&(s[:,4]>=s[:,9])&(s[:,4]<s[:,10])
        egotarget=torch.where(yielding,torch.zeros(self.n),s[:,8])
        self.ego_acc=(egotarget-s[:,1]).clamp(-3*dt,2*dt)/dt
        s[:,1]+=self.ego_acc*dt;s[:,0]-=s[:,1]*dt;s[:,4]+=dt
        radius=torch.where(s[:,7]>0,torch.full((self.n,),1.9),torch.full((self.n,),1.25))
        hit=(s[:,0].abs()<2.8)&(s[:,2].abs()<radius)
        complete=s[:,2]<=-6;timeout=s[:,4]>=22
        reward=(before-s[:,2])*.6-(.035+.22*s[:,5])*dt-.012*s[:,3].square()*dt
        reward-=hit.float()*(self.collision_penalty*s[:,6]);reward+=complete.float()*8
        # A smooth proximity cost rewards clearing the vehicle corridor, without a go threshold.
        reward-=torch.exp(-s[:,0].square()/18)*torch.exp(-s[:,2].square()/3)*.15
        done=hit|complete|timeout;summary={'hit':hit.clone(),'complete':complete.clone(),'done':done.clone()}
        self.observe(torch.ones(self.n,dtype=torch.bool));self.reset(done)
        return self.obs.clone(),reward,done.float(),summary


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--config',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);args=ap.parse_args()
    assert not args.out.exists();args.out.mkdir(parents=True);cfg=json.loads(args.config.read_text());torch.set_num_threads(cfg['torch_threads'])
    assert torch.cuda.device_count()==0,'Training must run with empty CUDA_VISIBLE_DEVICES'
    torch.manual_seed(cfg['seed']);np.random.seed(cfg['seed']);net=Network();opt=torch.optim.Adam(net.parameters(),lr=cfg['learning_rate'])
    env=Worlds(cfg['envs'],cfg['dt_s'],cfg['collision_penalty']);obs=env.obs.clone();log=[];began=time.time();T=cfg['rollout_steps'];N=cfg['envs']
    for update in range(cfg['updates']):
        xs=[];acts=[];lps=[];values=[];rs=[];ds=[];hits=finished=done_count=0
        for _ in range(T):
            with torch.no_grad():
                logits,value=net(obs);dist=torch.distributions.Categorical(logits=logits);a=dist.sample();lp=dist.log_prob(a)
            xs.append(obs);acts.append(a);lps.append(lp);values.append(value)
            obs,reward,done,info=env.step(a);rs.append(reward);ds.append(done)
            hits+=int(info['hit'].sum());finished+=int(info['complete'].sum());done_count+=int(info['done'].sum())
        with torch.no_grad():last=net(obs)[1]
        adv=torch.zeros(T,N);gae=torch.zeros(N)
        for i in reversed(range(T)):
            nxt=last if i==T-1 else values[i+1];delta=rs[i]+.99*nxt*(1-ds[i])-values[i]
            gae=delta+.99*.95*(1-ds[i])*gae;adv[i]=gae
        ret=(adv+torch.stack(values)).reshape(-1);a=torch.stack(acts).reshape(-1);old=torch.stack(lps).reshape(-1);x=torch.stack(xs).reshape(-1,20)
        advantage=adv.reshape(-1);advantage=(advantage-advantage.mean())/(advantage.std()+1e-8)
        for epoch in range(cfg['epochs']):
            for idx in torch.randperm(T*N).split(1024):
                logits,value=net(x[idx]);dist=torch.distributions.Categorical(logits=logits);ratio=(dist.log_prob(a[idx])-old[idx]).exp()
                pg=-torch.minimum(ratio*advantage[idx],ratio.clamp(.8,1.2)*advantage[idx]).mean()
                loss=pg+.5*(value-ret[idx]).square().mean()-.018*dist.entropy().mean()
                opt.zero_grad();loss.backward();nn.utils.clip_grad_norm_(net.parameters(),.5);opt.step()
        item={'update':update+1,'sampled_steps':(update+1)*T*N,'done_episodes':done_count,'contacts':hits,'goals':finished,'loss':float(loss),'elapsed_s':time.time()-began};log.append(item)
        if (update+1)%20==0:print(json.dumps(item),flush=True)
    torch.save({'state_dict':net.state_dict(),'config':cfg},args.out/'policy.pt')
    actor={k:v.detach().numpy().tolist() for k,v in net.actor.state_dict().items()}
    exported={'policy_id':'synthetic_crossing_PPO_v1','input_size':20,'hidden_size':64,'action_count':4,
              'weights':actor,'training_config':cfg,'training_steps':cfg['updates']*T*N,
              'action_speed_mps':{'pedestrian_cross':[0.,1.25,2.6,-.65],'bicycle_cross':[0.,1.2,2.8,4.]},
              'training_domain':'Partially observed synthetic 2D crossing, no human trajectories','checkpoint_sha256':hashlib.sha256((args.out/'policy.pt').read_bytes()).hexdigest()}
    (args.out/'learned_policy.json').write_text(json.dumps(exported,indent=2)+'\n')
    (args.out/'training_log.json').write_text(json.dumps(log,indent=2)+'\n')
    (args.out/'receipt.json').write_text(json.dumps({'status':'passed','CPU_only':True,'torch':torch.__version__,'config':cfg,
      'training_wall_s':time.time()-began,'policy_sha256':hashlib.sha256((args.out/'learned_policy.json').read_bytes()).hexdigest(),
      'training_source_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()},indent=2)+'\n')
    print(json.dumps({'status':'passed','elapsed_s':time.time()-began,'steps':cfg['updates']*T*N}),flush=True)


if __name__=='__main__':main()
