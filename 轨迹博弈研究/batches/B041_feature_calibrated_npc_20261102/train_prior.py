"""Fit a motion prior to aggregate conditional histograms using CPU only."""
import argparse,hashlib,json,time
from pathlib import Path
import numpy as np
import torch
from torch import nn

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--features',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);a=ap.parse_args()
 a.out.mkdir(parents=True,exist_ok=False);torch.set_num_threads(2);torch.manual_seed(4187)
 assert torch.cuda.device_count()==0
 d=json.loads(a.features.read_text());shape=d['hist_shape'];nv,na,_,nt=shape;N=nv+na+2
 def data(split):
  xx=[];yy=[];ww=[]
  for family,kind in enumerate(['pedestrian','bicycle']):
   hist=np.asarray(d['joint_histograms'][split+'/'+kind],float)
   for v in range(nv):
    for age in range(na):
     counts=hist[v,age].reshape(-1);n=counts.sum()
     if n==0:continue
     x=np.zeros(N);x[v]=1;x[nv+age]=1;x[nv+na+family]=1
     xx.append(x);yy.append(counts/n);ww.append(n)
  return torch.tensor(np.array(xx),dtype=torch.float32),torch.tensor(np.array(yy),dtype=torch.float32),torch.tensor(ww,dtype=torch.float32)
 x,y,w=data('fit');dx,dy,dw=data('development')
 net=nn.Sequential(nn.Linear(N,64),nn.Tanh(),nn.Linear(64,64),nn.Tanh(),nn.Linear(64,nv*nt));opt=torch.optim.Adam(net.parameters(),lr=.006)
 def score(x,y,w):return (-(y*torch.log_softmax(net(x),-1)).sum(-1)*w).sum()/w.sum()
 initial={'fit_nll':float(score(x,y,w)),'development_nll':float(score(dx,dy,dw))};history=[];best=None;best_loss=float('inf');beg=time.time()
 for epoch in range(800):
  loss=score(x,y,w);opt.zero_grad();loss.backward();opt.step()
  if (epoch+1)%20==0:
   with torch.no_grad():dev=float(score(dx,dy,dw));fit=float(score(x,y,w))
   history.append({'epoch':epoch+1,'fit_nll':fit,'development_nll':dev})
   if dev<best_loss:best_loss=dev;best={k:v.detach().clone() for k,v in net.state_dict().items()};selected=epoch+1
 net.load_state_dict(best)
 exported={'policy_id':'aggregate_motion_prior_v1','input_size':N,'speed_bins':nv,'age_bins':na,'turn_bins':nt,
  'weights':{k:v.numpy().tolist() for k,v in best.items()},'selected_epoch':selected,
  'source_sha256':hashlib.sha256(a.features.read_bytes()).hexdigest(),'training_source':'aggregate motion features only',
  'source_states_used':False,'fit_classes':['PEDESTRIAN','BICYCLE/CYCLIST'],'config':d['config']}
 (a.out/'motion_prior.json').write_text(json.dumps(exported,indent=2))
 reference={}
 for family,name in enumerate(['pedestrian_cross','bicycle_cross']):
  entries=[]
  for vi in [0,2,4,6,9]:
   for ai in [0,2,4,6]:
    xx=torch.zeros(1,N);xx[0,vi]=1;xx[0,nv+ai]=1;xx[0,nv+na+family]=1
    with torch.no_grad():prob=torch.softmax(net(xx),-1).reshape(nv,nt).numpy().tolist()
    entries.append({'vbin':vi,'abin':ai,'probabilities':prob})
  reference[name]=entries
 (a.out/'export_reference.json').write_text(json.dumps(reference))
 (a.out/'training.json').write_text(json.dumps({'initial':initial,'history':history,'selected_epoch':selected,'selected_development_nll':best_loss,
  'fit_transitions':int(w.sum()),'development_transitions':int(dw.sum()),'CPU_only':True,'wall_s':time.time()-beg,'torch':torch.__version__},indent=2))
 print(json.dumps({'selected_epoch':selected,'initial':initial,'development_nll':best_loss,'wall_s':time.time()-beg}))
if __name__=='__main__':main()
