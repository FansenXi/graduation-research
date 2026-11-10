"""Resume a pinned frozen role model download and verify its transfer to 169."""
import base64
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import tarfile
import time
import urllib.request

BATCH=Path(__file__).resolve().parent
REVISION='e4f6747bd20f139e637642c6a058c6bd00b36919'
REPOSITORY='OpenGVLab/InternVL2-2B'
WEIGHT_SHA='c57c830f03c9141b77b70f84735a0473458a0ebf99250515b0962f20cd9fa3dc'
WEIGHT_SIZE=4411571040
FILES=['README.md','added_tokens.json','config.json','configuration_intern_vit.py','configuration_internlm2.py',
       'configuration_internvl_chat.py','conversation.py','generation_config.json','modeling_intern_vit.py',
       'modeling_internlm2.py','modeling_internvl_chat.py','preprocessor_config.json','special_tokens_map.json',
       'tokenization_internlm2.py','tokenization_internlm2_fast.py','tokenizer.model','tokenizer_config.json','model.safetensors']


def digest(path):
    h=sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda:f.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def download(name,folder):
    target=folder/name;partial=folder/(name+'.partial')
    if target.exists():
        if name=='model.safetensors' and (target.stat().st_size!=WEIGHT_SIZE or digest(target)!=WEIGHT_SHA):
            raise ValueError('existing model file failed its pinned hash')
        return
    url=f'https://huggingface.co/{REPOSITORY}/resolve/{REVISION}/{name}?download=true'
    last_error=None
    for attempt in range(8):
        start=partial.stat().st_size if partial.exists() else 0
        headers={'User-Agent':'trajectory-game-research/1.0'}
        if start:headers['Range']=f'bytes={start}-'
        try:
            request=urllib.request.Request(url,headers=headers)
            with urllib.request.urlopen(request,timeout=120) as response:
                resumed=start>0 and response.status==206
                if resumed and not response.headers.get('Content-Range','').startswith(f'bytes {start}-'):
                    raise ValueError('download resume range mismatch')
                if start and not resumed:start=0
                written=start;last_update=0.
                with partial.open('ab' if resumed else 'wb') as output:
                    for block in iter(lambda:response.read(1<<20),b''):
                        output.write(block);written+=len(block)
                        if time.monotonic()-last_update>=5:
                            status={'stage':'download','file':name,'bytes':written,'expected_bytes':WEIGHT_SIZE if name=='model.safetensors' else None,
                                    'attempt':attempt+1,'updated_unix':time.time()}
                            (folder/'status.json').write_text(json.dumps(status)+'\n',encoding='utf-8')
                            last_update=time.monotonic()
            if name=='model.safetensors' and (partial.stat().st_size!=WEIGHT_SIZE or digest(partial)!=WEIGHT_SHA):
                raise ValueError('downloaded model failed its pinned size or SHA256')
            partial.replace(target)
            return
        except Exception as exc:
            last_error=exc
            (folder/'status.json').write_text(json.dumps({'stage':'retry','file':name,'attempt':attempt+1,'error':str(exc)})+'\n',encoding='utf-8')
            if attempt<7:time.sleep(min(3*(attempt+1),20))
    raise RuntimeError(f'{name}: download failed after retries: {last_error}')


def main():
    folder=BATCH/'work/model_downloads/internvl2_2b'/REVISION;folder.mkdir(parents=True,exist_ok=True)
    for name in FILES:download(name,folder)
    hashes={name:digest(folder/name) for name in FILES}
    assert hashes['model.safetensors']==WEIGHT_SHA
    remote_root='/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/resources/role_models/internvl2_2b'
    code=f'ROOT={remote_root!r}\nREVISION={REVISION!r}\nHASHES={hashes!r}\n'+r'''
import hashlib,json,os,sys,tarfile
from pathlib import Path
def digest(path):
 h=hashlib.sha256()
 with path.open('rb') as stream:
  for block in iter(lambda:stream.read(1048576),b''):h.update(block)
 return h.hexdigest()
folder=Path(ROOT)/REVISION;folder.mkdir(parents=True,exist_ok=True)
with tarfile.open(fileobj=sys.stdin.buffer,mode='r|') as tar:
 for item in tar:
  assert item.isfile() and item.name in HASHES
  dst=folder/item.name;tmp=folder/(item.name+'.partial.'+str(os.getpid()));h=hashlib.sha256()
  with tmp.open('xb') as out:
   source=tar.extractfile(item)
   for block in iter(lambda:source.read(1048576),b''):out.write(block);h.update(block)
  assert h.hexdigest()==HASHES[item.name]
  if dst.exists():assert digest(dst)==HASHES[item.name];tmp.unlink()
  else:tmp.replace(dst)
assert all((folder/name).is_file() and digest(folder/name)==value for name,value in HASHES.items())
print(json.dumps({'status':'ready','path':str(folder),'hashes':HASHES,'revision':REVISION,'training_performed':False}))
'''
    encoded=base64.b64encode(code.encode()).decode()
    ssh=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
         '-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','desay@10.128.131.169',
         'python3 -c "exec(__import__(\'base64\').b64decode(\''+encoded+'\'))"']
    (folder/'status.json').write_text(json.dumps({'stage':'transfer','bytes':WEIGHT_SIZE})+'\n',encoding='utf-8')
    process=subprocess.Popen(ssh,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    try:
        with tarfile.open(fileobj=process.stdin,mode='w|') as tar:
            for name in FILES:tar.add(folder/name,arcname=name,recursive=False)
        process.stdin.close();out=process.stdout.read();err=process.stderr.read();returncode=process.wait(timeout=600)
    except Exception:
        process.kill();process.wait();raise
    if returncode:raise RuntimeError(err.decode(errors='replace'))
    receipt=json.loads(out);assert receipt['hashes']==hashes
    receipt['source_repository']='https://huggingface.co/'+REPOSITORY
    receipt['weight_bytes']=WEIGHT_SIZE
    (BATCH/'records').mkdir(exist_ok=True)
    (BATCH/'records/model_2b_source.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8')
    (folder/'status.json').write_text(json.dumps({'stage':'ready','receipt':'records/model_2b_source.json'})+'\n',encoding='utf-8')
    print(json.dumps({'status':'ready','revision':REVISION,'weight_sha256':WEIGHT_SHA}))


if __name__=='__main__':main()
