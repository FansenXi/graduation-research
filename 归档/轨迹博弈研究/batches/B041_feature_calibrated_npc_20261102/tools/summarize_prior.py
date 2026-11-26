from remote import BATCH,save
import sys,json,math,argparse
import numpy as np
sys.path.insert(0,str(BATCH))
from npc_policy import Policy
ap=argparse.ArgumentParser();ap.add_argument('--version',default='v1');args=ap.parse_args()
d=json.loads((BATCH/'configs/motion_features.json').read_text());edges=np.asarray(d['config']['speed_edges_mps']);centers=(edges[:-1]+edges[1:])/2;centers[0]=0
out={}
for family,kind in [('pedestrian_cross','pedestrian'),('bicycle_cross','bicycle')]:
 metric={}
 for version in ['empirical','learned']:
  model=Policy(BATCH,family,4187,version,[17.5,4.6],[17.5,-5.6]);hist=np.asarray(d['joint_histograms']['development/'+kind],float);loss=0.;n=hist.sum()
  for v in range(hist.shape[0]):
   for a in range(hist.shape[1]):loss-=float((hist[v,a]*np.log(np.maximum(model.prior(v,a),1e-12))).sum())
  metric[version+'_development_nll']=loss/n
 for split in ['fit','development']:
  hist=np.asarray(d['joint_histograms'][split+'/'+kind],float);marg=hist.sum((0,1,3));moving=marg.copy();moving[edges[1:]<=.5]=0
  q=np.searchsorted(np.cumsum(moving)/moving.sum(),[.1,.5,.9])
  metric[split]={'transitions':int(hist.sum()),'next_speed_low_fraction':float(marg[edges[1:]<=.2].sum()/marg.sum()),
    'moving_speed_q10_q50_q90_bins_mps':[[float(edges[i]),float(edges[i+1])] for i in q]}
 out[kind]=metric
files=json.loads((BATCH/'records/source_feature_files.json').read_text());fit={x['group'] for x in files if x['split']=='fit'};dev={x['group'] for x in files if x['split']=='development'};assert not fit&dev
result={'prior_metrics':out,'source_group_split':{'fit':len(fit),'development':len(dev),'overlap':0},
 'source_states_exported':False,'interpretation':'Held-out source-group likelihood of aggregate motion transitions; evaluated before CARLA speed caps and goal following'}
save(BATCH/('results/prior_fit_'+args.version+'/evaluation.json'),result);print(json.dumps(result))
