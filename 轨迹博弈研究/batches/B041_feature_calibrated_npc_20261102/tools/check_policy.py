"""Check deterministic inference, new-state generation and prior calibration before physics."""
from remote import BATCH,save
import sys,json,hashlib,argparse
import numpy as np
sys.path.insert(0,str(BATCH))
from npc_policy import Policy

def simulate(version,family,seed,method):
 p=Policy(BATCH,family,seed,version,[17.5,4.6],[17.5,-5.6]);pos=np.array([17.5,4.6]);speed=0.;heading=-np.pi/2;ego_s=0.;ego_v=0.;records=[];dec=None;limited=0.;goal=None
 for step in range(640):
  t=step*.05;target=3 if t<2 else 0 if method=='yield' and t<7 else 4.5
  ego_v+=np.clip(target-ego_v,-3*.05,2*.05);ego_s+=ego_v*.05
  if t>=2 and step%5==0:dec=p.decide((step-40)//5,t-2,17.5-ego_s,ego_v,pos,speed,heading)
  desired=0 if dec is None or goal is not None else dec['target_speed_mps'];rate=2.5 if family=='pedestrian_cross' else 1.8
  limited+=np.clip(desired-limited,-rate*.05,rate*.05)
  if dec is not None:
   turn=(dec['target_heading_rad']-heading+np.pi)%(2*np.pi)-np.pi;heading+=np.clip(turn,-np.pi*.05,np.pi*.05)
  speed=limited;pos=pos+speed*.05*np.array([np.cos(heading),np.sin(heading)])
  if np.linalg.norm(pos-np.array([17.5,-5.6]))<1.2 and goal is None:goal=t
  records.append([t,float(pos[0]),float(pos[1]),float(speed),float(heading)])
  if goal is not None and t>=goal+2:break
 return np.asarray(records),goal

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--version',default='v1');args=ap.parse_args()
 assert (BATCH/'configs/motion_prior.json').is_file()
 features=json.loads((BATCH/'configs/motion_features.json').read_text());prior=json.loads((BATCH/'configs/motion_prior.json').read_text())
 assert not features['source_states_exported'] and not prior['source_states_used']
 source_bytes=(BATCH/'configs/motion_features.json').read_bytes()
 # Compare the NumPy export with the independently saved training-runtime probabilities.
 audit=json.loads((BATCH/('results/prior_fit_'+args.version+'/export_reference.json')).read_text())
 maxerr=0.
 for family in ['pedestrian_cross','bicycle_cross']:
  p=Policy(BATCH,family,4187,'learned',[17.5,4.6],[17.5,-5.6])
  for r in audit[family]:maxerr=max(maxerr,float(np.max(abs(p.prior(r['vbin'],r['abin'])-np.asarray(r['probabilities'])))))
 assert maxerr<2e-6,maxerr
 outcomes=[]
 for family in ['pedestrian_cross','bicycle_cross']:
  for version in ['baseline','empirical','learned']:
   for seed in [1841,2963,4079,5191]:
    for method in ['hold','yield']:
     a,g=simulate(version,family,seed,method);b,_=simulate(version,family,seed,method)
     assert np.array_equal(a,b) and np.isfinite(a).all()
     assert np.max(np.abs(np.diff(a[:,3])))<=(2.5 if family=='pedestrian_cross' else 1.8)*.05+1e-10
     outcomes.append({'family':family,'version':version,'seed':seed,'method':method,'goal_s':g,'max_speed_mps':float(a[:,3].max()),
       'max_longitudinal_deviation_m':float(abs(a[:,1]-17.5).max()),'max_yaw_change_deg':float(np.degrees(abs(a[:,4]+np.pi/2).max()))})
 save(BATCH/('results/CPU_checks_'+args.version+'/check.json'),{'passed':True,'NumPy_torch_max_probability_error':maxerr,
   'repeated_synthetic_rollouts':len(outcomes),'source_states_used':False,'outcomes':outcomes,
   'note':'Synthetic point-mass dynamics checks only; physical transfer evaluated separately'})
 print(json.dumps({'passed':True,'max_export_error':maxerr,'rollouts':len(outcomes),'goals':sum(x['goal_s'] is not None for x in outcomes)}))
if __name__=='__main__':main()
