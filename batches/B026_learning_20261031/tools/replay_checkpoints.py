"""Reload both frozen CPU checkpoints and reproduce predictions and validation selection."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import numpy as np

def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();run=args.run;args.out.mkdir(exist_ok=False);sys.path.insert(0,str(run/'source'))
    from train import configure_cpu
    from learning import create,predict,predict_rollout,fit_normalization,state_digest
    config=json.loads((run/'source/configs/train_v3.json').read_text());torch=configure_cpu(config)
    with np.load(run/'data/data.npz',allow_pickle=False) as source:arrays={key:source[key] for key in source.files}
    with np.load(run/'test_predictions.npz',allow_pickle=False) as source:saved={key:source[key] for key in source.files}
    train=np.flatnonzero(arrays['split']==0);validation=np.flatnonzero(arrays['split']==1);test=np.flatnonzero(arrays['split']==2)
    mean,scale=fit_normalization(arrays['history'][train],arrays['ego_future'][train]);summary=json.loads((run/'training_summary.json').read_text());records=[]
    families=np.argmax(arrays['history'][validation,:3],axis=1)
    for receipt in summary['models']:
        mode=receipt['mode'];checkpoint=run/(mode+'.pt');assert sha(checkpoint)==receipt['checkpoint_sha256']
        payload=torch.load(checkpoint,map_location='cpu',weights_only=True);assert np.array_equal(mean,payload['mean'].numpy()) and np.array_equal(scale,payload['scale'].numpy())
        model=create(config);model.load_state_dict(payload['model']);model.eval();assert state_digest(model)==receipt['selected_parameter_sha256']
        actual=predict_rollout(model,arrays['history'][test],arrays['ego_future'][test],mode=='conditional',mean,scale,config['target_scale_m'])
        maximum=float(np.max(np.abs(actual-saved[mode])));assert maximum==0.
        prediction=predict(model,arrays['history'][validation],arrays['ego_future'][validation],np.full(len(validation),3.,np.float32),mode=='conditional',mean,scale,config['target_scale_m'])
        error=np.linalg.norm(prediction-arrays['other_future'][validation,14],axis=1);score=float(np.mean([error[families==code].mean() for code in range(3)]))
        assert abs(score-receipt['validation_family_macro_FDE3_m'])<1e-7
        records.append({'mode':mode,'maximum_test_prediction_difference_m':maximum,'validation_score_m':score,'selected_parameter_sha256':state_digest(model),'checkpoint_sha256':sha(checkpoint)})
    result={'status':'passed','execution':'CPU checkpoint replay with empty CUDA_VISIBLE_DEVICES','torch':str(torch.__version__),'CUDA_device_count':torch.cuda.device_count(),
            'normalization_recomputed_from_train_only':True,'test_windows':len(test),'query_points_per_model':len(test)*30,'models':records,
            'source_script_sha256':sha(Path(__file__))}
    (args.out/'checkpoint_replay.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result))


if __name__=='__main__':main()
