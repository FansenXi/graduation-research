"""CPU Torch, model serialization, baseline wrapper and actual-window integration checks."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import numpy as np

BATCH=Path(__file__).resolve().parents[1];sys.path.insert(0,str(BATCH))
from train import configure_cpu
from learning import create,predict,fit_normalization,state_digest
from evaluation import baseline_rollouts,score,intervention_effects


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--out',type=Path,required=True);args=parser.parse_args();args.out.mkdir(exist_ok=False)
    config=json.loads((BATCH/'configs/train_v3.json').read_text());manifest=json.loads((BATCH/'records/dataset_v2.json').read_text());pairs=json.loads((BATCH/'records/intervention_pairs_v1.json').read_text())
    torch=configure_cpu(config)
    with np.load(BATCH/manifest['dataset_file'],allow_pickle=False) as archive:arrays={key:archive[key] for key in archive.files}
    assert hashlib.sha256((BATCH/manifest['dataset_file']).read_bytes()).hexdigest()==manifest['dataset_sha256']
    train=np.flatnonzero(arrays['split']==0);test=np.flatnonzero(arrays['split']==2);mean,scale=fit_normalization(arrays['history'][train[:100]],arrays['ego_future'][train[:100]])
    torch.manual_seed(config['seed']);model=create(config);assert sum(p.numel() for p in model.parameters())==29698;before=state_digest(model)
    optimizer=torch.optim.Adam(model.parameters(),lr=.001)
    from features import build
    value=build(arrays['history'][train[:8]],arrays['ego_future'][train[:8]],np.ones(8,np.float32),True,mean,scale)
    loss=torch.nn.functional.smooth_l1_loss(model(torch.from_numpy(value)),torch.from_numpy(arrays['other_future'][train[:8],4]/10.))
    loss.backward();optimizer.step();assert state_digest(model)!=before
    checkpoint=args.out/'software_probe.pt';torch.save({'model':model.state_dict(),'mean':torch.from_numpy(mean),'scale':torch.from_numpy(scale),'config':config},checkpoint)
    payload=torch.load(checkpoint,map_location='cpu',weights_only=True);other=create(config);other.load_state_dict(payload['model'])
    original=predict(model,arrays['history'][train[:8]],arrays['ego_future'][train[:8]],np.ones(8,np.float32),True,mean,scale,10.)
    restored=predict(other,arrays['history'][train[:8]],arrays['ego_future'][train[:8]],np.ones(8,np.float32),True,payload['mean'].numpy(),payload['scale'].numpy(),10.)
    assert np.array_equal(original,restored)
    baseline=baseline_rollouts(arrays['history'][test[:8]],arrays['ego_future'][test[:8]])
    assert all(value.shape==(8,30,2) and np.isfinite(value).all() for value in baseline.values())
    truth=arrays['other_future'][test];zero=score(truth,truth,test,arrays,manifest);assert zero['family_macro']['ADE6_m']==0.
    effects=intervention_effects({'unconditioned':np.zeros_like(truth)},truth,test,pairs);assert len(effects)==3
    record={'status':'passed','torch':str(torch.__version__),'numpy':np.__version__,'device':'cpu','CUDA_device_count':torch.cuda.device_count(),
            'parameters':29698,'one_gradient_update':True,'weights_only_roundtrip_exact':True,'baseline_wrappers':list(baseline),'zero_error_metrics':True,
            'heldout_intervention_pairs':len(effects),'source_sha256':{name:hashlib.sha256((BATCH/name).read_bytes()).hexdigest() for name in ['features.py','learning.py','evaluation.py','train.py']}}
    (args.out/'preflight.json').write_text(json.dumps(record,indent=2)+'\n');print(json.dumps(record))


if __name__=='__main__':main()
