"""Check bounded no-tick cleanup and preserve the physical episode AST."""
from pathlib import Path
import ast
import hashlib
import json
import sys
from types import SimpleNamespace

batch=Path(__file__).resolve().parents[1];sys.path.insert(0,str(batch))
from resource_cleanup import cleanup


class Sensor:
    def __init__(self,identity):self.id=identity;self.stopped=False
    def is_listening(self):return not self.stopped
    def stop(self):self.stopped=True


class Client:
    def __init__(self,fail=False):self.timeouts=[];self.batches=[];self.fail=fail
    def set_timeout(self,value):self.timeouts.append(value)
    def apply_batch_sync(self,commands,tick):
        assert tick is False;self.batches.append((commands,tick))
        if self.fail:raise RuntimeError('controlled RPC timeout')
        return [SimpleNamespace(actor_id=v,error='') for v in commands]


def episode_try(path):
    tree=ast.parse(path.read_text('utf-8'));episode=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='episode')
    return next(n for n in episode.body if isinstance(n,ast.Try))


def main():
    carla=SimpleNamespace(Sensor=Sensor,command=SimpleNamespace(DestroyActor=lambda v:v))
    owned=[SimpleNamespace(id=1),Sensor(2)];client=Client()
    result=cleanup(client,carla,owned);assert result['status']=='passed' and client.timeouts==[10.,120.] and owned[1].stopped
    assert client.batches==[([2,1],False)]
    failed=Client(True);receipt=cleanup(failed,carla,owned)
    assert receipt['status']=='failed' and len(receipt['errors'])==1 and failed.timeouts[-1]==120.
    frozen=batch/'records/raw/critical_handoff_pilot3_v1/source/method_loop.py'
    old,new=episode_try(frozen),episode_try(batch/'method_loop.py')
    assert ast.dump(ast.Module(body=old.body,type_ignores=[]),include_attributes=False)==ast.dump(ast.Module(body=new.body,type_ignores=[]),include_attributes=False)
    result={'status':'passed','no_world_tick_cleanup':'passed','bounded_timeout_and_restore':'passed',
        'cleanup_failure_retained':'passed','physical_episode_try_body_AST':'unchanged',
        'frozen_reference':str(frozen.relative_to(batch)),
        'source_sha256':{p.relative_to(batch).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in [Path(__file__),batch/'resource_cleanup.py',batch/'method_loop.py',frozen]}}
    (batch/'records/cleanup_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in result.items() if k!='source_sha256'}))


if __name__=='__main__':main()
