"""Fetch pinned public depth checkpoints and transfer them to the project server."""
import argparse
import base64
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import tarfile
import urllib.request

BATCH=Path(__file__).resolve().parent
MODELS={
    'relative':{'repo':'Depth-Anything-V2-Small-hf','revision':'5426e4f0f36572d16453bbda7a8389317b1bef99',
                'sha256':'3152477ce0d8d6978d76b995120de97cb5b928701fd0f817769f59e249a16b70'},
    'metric':{'repo':'Depth-Anything-V2-Metric-Outdoor-Small-hf','revision':'fd2c22027eaf20374204f14099b8341e1925ad39',
              'sha256':'ad065c77a7421ca55159a1f0db9433397a607690f2d76bb8a6fc54b1be7a3124'}}
FILES=['config.json','preprocessor_config.json','model.safetensors']


def digest(path):
    h=sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda:f.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--kind',choices=MODELS,required=True);args=parser.parse_args()
    model=MODELS[args.kind];folder=BATCH/'work/model_downloads'/args.kind;folder.mkdir(parents=True,exist_ok=True)
    hashes={}
    for name in FILES:
        path=folder/name;url=f"https://huggingface.co/depth-anything/{model['repo']}/resolve/{model['revision']}/{name}?download=true"
        if not path.exists():
            temp=folder/(name+'.download')
            with urllib.request.urlopen(url,timeout=90) as r,temp.open('wb') as f:
                for block in iter(lambda:r.read(1<<20),b''):f.write(block)
            if name=='model.safetensors':assert temp.stat().st_size==99173660 and digest(temp)==model['sha256']
            temp.replace(path)
        hashes[name]=digest(path)
    assert hashes['model.safetensors']==model['sha256']
    remote_root='/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/resources/vision_models/depth_anything_v2'
    code=f'ROOT={remote_root!r}\nKIND={args.kind!r}\nMODEL={model!r}\nHASHES={hashes!r}\n'+r'''
import hashlib,json,os,sys,tarfile
from pathlib import Path
folder=Path(ROOT)/KIND/MODEL['revision'];folder.mkdir(parents=True,exist_ok=True)
assert set(HASHES)=={'config.json','preprocessor_config.json','model.safetensors'}
with tarfile.open(fileobj=sys.stdin.buffer,mode='r|') as tar:
 for item in tar:
  assert item.isfile() and item.name in HASHES
  dst=folder/item.name;tmp=folder/(item.name+'.partial.'+str(os.getpid()))
  h=hashlib.sha256()
  with tmp.open('xb') as out:
   stream=tar.extractfile(item)
   while True:
    b=stream.read(1048576)
    if not b:break
    out.write(b);h.update(b)
  assert h.hexdigest()==HASHES[item.name]
  if dst.exists():
   assert hashlib.sha256(dst.read_bytes()).hexdigest()==HASHES[item.name];tmp.unlink()
  else:tmp.replace(dst)
assert all((folder/n).is_file() for n in HASHES)
print(json.dumps({'status':'ready','path':str(folder),'hashes':HASHES,'kind':KIND,'revision':MODEL['revision'],'training_performed':False}))
'''
    encoded=base64.b64encode(code.encode()).decode()
    command=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
             '-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','desay@10.128.131.169',
             'python3 -c "exec(__import__(\'base64\').b64decode(\''+encoded+'\'))"']
    process=subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    try:
        with tarfile.open(fileobj=process.stdin,mode='w|') as tar:
            for name in FILES:tar.add(folder/name,arcname=name,recursive=False)
        process.stdin.close();out=process.stdout.read();err=process.stderr.read();code=process.wait(timeout=180)
    except Exception:
        process.kill();process.wait();raise
    if code:raise RuntimeError(err.decode(errors='replace'))
    receipt=json.loads(out);assert receipt['hashes']==hashes
    receipt['source_repository']='https://huggingface.co/depth-anything/'+model['repo']
    (BATCH/'records'/f'depth_{args.kind}_source.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({'status':receipt['status'],'kind':args.kind,'revision':model['revision'],'model_sha256':hashes['model.safetensors']}))


if __name__=='__main__':main()
