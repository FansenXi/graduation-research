"""Check authoritative already-absent responses with stale client actor proxies."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
from check_resource_cleanup import Sensor,Client


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--helper',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    spec=importlib.util.spec_from_file_location('cleanup_absent_candidate',args.helper);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
    class ReplyClient(Client):
        def __init__(self,error,empty=False):super().__init__();self.error=error;self.empty=empty
        def apply_batch_sync(self,commands,tick):
            assert tick is False;self.batches.append(commands)
            return [] if self.empty else [SimpleNamespace(actor_id=0 if i==0 else identity,error=self.error if i==0 else '') for i,identity in enumerate(commands)]
    actors=[SimpleNamespace(id=1,is_alive=True),Sensor(2),SimpleNamespace(id=3,is_alive=False)]
    api=SimpleNamespace(Sensor=Sensor,command=SimpleNamespace(DestroyActor=lambda identity:identity))
    client=ReplyClient('unable to destroy actor: not found');receipt=m.cleanup(client,api,actors)
    assert receipt['status']=='passed' and receipt['already_absent_actor_ids']==[3,2]
    assert receipt['responses'][0]['requested_actor_id']==2 and receipt['responses'][0]['actor_id']==0 and receipt['responses'][0]['already_absent_acknowledged']
    assert client.batches==[[2,1]] and client.timeouts==[10.,120.]
    other=ReplyClient('unable to destroy actor: permission denied');failed=m.cleanup(other,api,actors)
    assert failed['status']=='failed' and failed['errors'][0]['requested_actor_id']==2 and failed['already_absent_actor_ids']==[3]
    incomplete=m.cleanup(ReplyClient('',True),api,actors);assert incomplete['status']=='failed' and incomplete['errors'][0]['stage']=='destroy_response_count'
    result={'status':'passed','server_confirmed_missing_with_stale_proxy':'passed','requested_ID_preserved_when_response_ID_zero':'passed','unrelated_errors_retained':'passed','missing_response_count_rejected':'passed','bounded_no_tick_cleanup':'passed',
        'benign_missing_receipt':receipt,'helper_sha256':hashlib.sha256(args.helper.read_bytes()).hexdigest(),'check_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in result.items() if k!='benign_missing_receipt'}))


if __name__=='__main__':main()
