"""Plot four fixed pilot diagnostics from frozen diagnostic trajectories."""
import argparse,json
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from pilot_case_pack import digest,save

def main():
 ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--results',type=Path,required=True);ap.add_argument('--output',type=Path,required=True);a=ap.parse_args();summary=json.loads((a.results/'summary.json').read_text());p=a.results/'diagnostic_trajectories.npz'
 if digest(p)!=summary['trajectory_sha256']:raise ValueError('Diagnostic trajectory bytes changed')
 a.output.mkdir(parents=True,exist_ok=False);chosen=[('C006_lead_1p0','Start: waiting before motion'),('C015_lead_0p5','Turn: selecting an existing mode'),('C016_lead_2p0','Turn: adding a motion candidate'),('C001_lead_1p0','Reverse: check the whole motion')]
 plt.rcParams.update({'font.size':10,'axes.spines.top':False,'axes.spines.right':False});fig,axes=plt.subplots(2,2,figsize=(12,9),constrained_layout=True)
 with np.load(p,allow_pickle=False) as z:
  for ax,(qid,title) in zip(axes.flat,chosen):
   suffixes=['gt','top','native_best','phase_speed_best'];labels=['Recorded reference','Original selected','Best original mode (GT-selected)','Re-timed mode (GT-selected)'];colors=['#222222','#d47b1f','#386e9d','#299271']
   if qid.startswith('C016'):suffixes+=['rule_delayed_best'];labels+=['Rule-bank mode (GT-selected)'];colors+=['#9955a5']
   for suffix,label,color in zip(suffixes,labels,colors):
    xy=np.r_[np.zeros((1,2)),z[qid+'_'+suffix]];ax.plot(xy[:,0],xy[:,1],label=label,color=color,lw=2.3 if suffix=='gt' else 1.7,ls='--' if suffix in ['native_best','phase_speed_best'] else '-');ax.scatter(xy[[10,20,30],0],xy[[10,20,30],1],color=color,s=10)
   ax.scatter([0],[0],c='black',s=18);ax.set_title(title+'\n'+qid);ax.set_xlabel('Target-local x (m)');ax.set_ylabel('Target-local y (m)');ax.set_aspect('equal',adjustable='datalim');ax.legend(fontsize=7,frameon=False,loc='best');ax.grid(alpha=.15)
 fig.suptitle('Three-second paths; dots mark 1, 2 and 3 seconds',fontsize=13);f=a.output/'candidate_diagnosis.png';fig.savefig(f,dpi=135);plt.close(fig)
 save(a.output/'manifest.json',dict(status='RENDERED_PENDING_VISUAL_REVIEW',source_summary_sha256=digest(a.results/'summary.json'),image_sha256=digest(f),case_ids=[x[0] for x in chosen]));print('RENDERED')
if __name__=='__main__':main()