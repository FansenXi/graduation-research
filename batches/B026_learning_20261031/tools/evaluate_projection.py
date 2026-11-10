"""Measure a fixed public-route projection without changing the fitted checkpoints."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import numpy as np

BATCH=Path(__file__).resolve().parents[1];sys.path.insert(0,str(BATCH))
from projection import project
from evaluation import score,intervention_effects
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--audit',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();audit=json.loads(args.audit.read_text('utf-8'));assert audit['status']=='passed';args.out.mkdir(exist_ok=False)
    config_path=BATCH/'configs/projection_v1.json';config=json.loads(config_path.read_text('utf-8'));manifest=json.loads((args.run/'data/dataset_manifest.json').read_text('utf-8'))
    with np.load(args.run/'data/data.npz',allow_pickle=False) as archive:arrays={key:archive[key] for key in archive.files}
    with np.load(args.run/'test_predictions.npz',allow_pickle=False) as archive:saved={key:archive[key] for key in archive.files}
    indices=saved['test_indices'];truth=saved['target'];h=arrays['history'][indices];outputs={};metrics={};checks={}
    for mode in ['conditional','unconditioned']:
        value=project(h,saved[mode],config);outputs[mode]=value;metrics[mode]=score(value,truth,indices,arrays,manifest)
        delta=np.diff(np.concatenate([np.zeros((len(value),1,2)),value],axis=1),axis=1);speed=np.linalg.norm(delta,axis=2)/.2;family=np.argmax(h[:,:3],axis=1)
        progress=np.where(family[:,None]==0,delta[:,:,0],-delta[:,:,1]);assert progress.min()>=-1e-5
        maximum=float(speed.max());assert maximum<=6.0001
        causal=0
        for split in range(1,30):
            altered=saved[mode][:1].copy();altered[:,split:]+=100.
            assert np.array_equal(project(h[:1],saved[mode][:1],config)[:,:split],project(h[:1],altered,config)[:,:split]);causal+=1
        checks[mode]={'causal_prefix_checks':causal,'maximum_step_speed_mps':maximum,'backward_progress_steps_over5cm':int(np.sum(progress<-.05)),
                      'raw_to_projected_point_mean_distance_m':float(np.linalg.norm(value-saved[mode],axis=2).mean())}
    pairs=json.loads((args.run/'data/intervention_pairs.json').read_text('utf-8'));effects=intervention_effects(outputs,truth,indices,pairs)
    np.savez_compressed(args.out/'projected_predictions.npz',test_indices=indices,target=truth,**outputs)
    result={'status':'passed','audit_sha256':sha(args.audit),'projection_config_sha256':sha(config_path),'projection_source_sha256':sha(BATCH/'projection.py'),
            'metrics':metrics,'checks':checks,'intervention_pairs':effects,'predictions_sha256':sha(args.out/'projected_predictions.npz'),
            'checkpoint_sha256':{mode:sha(args.run/(mode+'.pt')) for mode in outputs}}
    (args.out/'projection_comparison.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({'status':'passed','metrics':{key:value['family_macro'] for key,value in metrics.items()},'checks':checks}))


if __name__=='__main__':main()
