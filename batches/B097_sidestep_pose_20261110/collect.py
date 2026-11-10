"""Retrieve the independently hashed closed-loop audit."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess

BATCH=Path(__file__).resolve().parent


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run-id',required=True);args=parser.parse_args()
    if not args.run_id or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789_-' for c in args.run_id):parser.error('invalid run id')
    receipt=json.loads((BATCH/'records'/f'dispatch_{args.run_id}.json').read_bytes())
    assert receipt['status']=='passed' and receipt['run_id']==args.run_id
    remote=receipt['remote_root']+'/audit.json'
    ssh=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
         '-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','desay@10.128.131.169','cat',remote]
    result=subprocess.run(ssh,capture_output=True,check=True,timeout=60).stdout
    assert sha256(result).hexdigest()==receipt['audit_sha256']
    data=json.loads(result);assert data['status']=='passed' and not data['training_performed']
    (BATCH/'results').mkdir(exist_ok=True)
    (BATCH/'results'/f'{args.run_id}.json').write_bytes(result)
    print(json.dumps({'status':'passed','cases':list(data['cases']),'audit_sha256':receipt['audit_sha256']}))


if __name__=='__main__':main()
