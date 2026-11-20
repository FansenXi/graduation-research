"""Verify no-tick idempotent cleanup and result persistence after a physical episode."""
from pathlib import Path
import argparse
import ast
import hashlib
import importlib.util
import json
import sys
from types import SimpleNamespace


class Sensor:
    def __init__(self,identity):self.id=identity;self.is_alive=True;self.stopped=False
    def is_listening(self):return not self.stopped
    def stop(self):self.stopped=True


class Client:
    def __init__(self,fail=False):self.timeouts=[];self.batches=[];self.fail=fail
    def set_timeout(self,t):self.timeouts.append(t)
    def apply_batch_sync(self,commands,tick):
        assert tick is False;self.batches.append(commands)
        if self.fail:raise RuntimeError('controlled cleanup RPC failure')
        return [SimpleNamespace(actor_id=i,error='') for i in commands]


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--batch',type=Path,required=True);parser.add_argument('--helper',type=Path);parser.add_argument('--loop',action='append');args=parser.parse_args();batch=args.batch.resolve()
    source=args.helper.resolve() if args.helper else batch/'resource_cleanup.py';spec=importlib.util.spec_from_file_location('checked_resource_cleanup',source)
    m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
    actors=[SimpleNamespace(id=1,is_alive=True),Sensor(2),SimpleNamespace(id=3,is_alive=False)]
    api=SimpleNamespace(Sensor=Sensor,command=SimpleNamespace(DestroyActor=lambda i:i));client=Client()
    result=m.cleanup(client,api,actors);assert result['status']=='passed' and result['already_absent_actor_ids']==[3]
    assert client.batches==[[2,1]] and client.timeouts==[10.,120.] and actors[1].stopped
    failure=Client(True);receipt=m.cleanup(failure,api,actors)
    assert receipt['status']=='failed' and len(receipt['errors'])==1 and failure.timeouts==[10.,120.]
    class Adapter:
        def close(self,client):raise RuntimeError('controlled adapter close failure')
    failed_adapter=m.cleanup(Client(),api,actors,Adapter());assert failed_adapter['status']=='failed' and failed_adapter['responses']
    names=args.loop or (['method_loop.py'] if (batch/'method_loop.py').is_file() else ['mixed_loop.py','geometry_probe.py'])
    persisted=[]
    for name in names:
        tree=ast.parse((batch/name).read_text('utf-8'))
        function=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in ['episode','fixture'])
        body=next(n for n in function.body if isinstance(n,ast.Try)).finalbody
        first_record=next(i for i,n in enumerate(body) if isinstance(n,ast.Expr) and "atomic_json(out / 'summary.json', result)"==ast.unparse(n.value))
        clean=next(i for i,n in enumerate(body) if isinstance(n,ast.Assign) and isinstance(n.value,ast.Call) and isinstance(n.value.func,ast.Name) and n.value.func.id=='cleanup_resources')
        assert first_record<clean;persisted.append(name)
    record={'status':'passed','no_tick_and_bounded_timeout':'passed','already_removed_actor_handling':'passed',
        'RPC_and_adapter_failure_records':'passed','result_saved_before_cleanup':persisted,
        'helper_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'check_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (batch/'records/resource_cleanup_checks.json').write_text(json.dumps(record,indent=2)+'\n','utf-8');print(json.dumps(record))


if __name__=='__main__':main()
