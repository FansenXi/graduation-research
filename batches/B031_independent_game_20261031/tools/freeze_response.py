"""Freeze the physical response protocol using audited NPC controller acceptance."""
import argparse
import hashlib
import json
from pathlib import Path

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def write(path,value):
    assert not path.exists(),str(path)
    path.write_text(json.dumps(value,indent=2,allow_nan=False)+'\n','utf-8')


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--acceptance',type=Path,required=True);parser.add_argument('--audit',type=Path,required=True);args=parser.parse_args()
    decision=read(args.acceptance);audit=read(args.audit)
    assert decision['status']=='passed' and decision['gate_status']=='qualified'
    assert audit['status']=='passed' and audit['run_id']=='independent_NPC_tracking8_v1'
    gate=ROOT/'batches/B030_independent_npc_20261031/records/calibration_acceptance_v1.json'
    assert decision['audit_sha256']==sha(args.audit) and decision['gate_sha256']==sha(gate)
    selected=decision['selected_controller'];chosen=next(x for x in decision['controllers'] if x['controller']==selected)
    assert chosen['qualified'] and all(x['passed'] for x in chosen['checks'])
    for name in ['speed_control.py','control_delivery.py','measurements.py']:
        assert sha(BATCH/name)==audit['source_files'][name]
    for name in (BATCH/'npc_policies').glob('*.py'):
        assert sha(name)==audit['source_files']['npc_policies/'+name.name]
    selection={**decision,'calibration_run_id':audit['run_id'],'verified_calibration_frames':audit['verified_frames'],
               'calibration_audit_sha256':sha(args.audit),'acceptance_record_sha256':sha(args.acceptance)}
    write(BATCH/'controller_selection.json',selection)
    protocol=read(BATCH/'configs/response6.draft.json');protocol.update(status='frozen_for_preflight',
        protocol_id='independent_NPC_response6_v1',npc_controller=selected,npc_controller_acceptance=sha(BATCH/'controller_selection.json'))
    write(BATCH/'configs/response6.json',protocol)
    cfg=read(BATCH/'configs/server169.draft.json');cfg['source_files']+=['controller_selection.json']
    cfg.update(capture_inference_gpu=False,model_usage='Fixed ego action schedules; RGB evidence with no model inference')
    write(BATCH/'configs/server169.json',cfg)
    print(json.dumps({'status':'frozen','protocol':protocol['protocol_id'],'NPC_controller':selected,
                      'selection_sha256':sha(BATCH/'controller_selection.json')}))


if __name__=='__main__':main()
