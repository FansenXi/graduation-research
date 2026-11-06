"""Prepare the official CARLA reference in an isolated server directory."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import urllib.parse
import urllib.request

BATCH = Path(__file__).resolve().parent
ROOT = '/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/resources/carla_0.9.15'
SSH = ['ssh', '-o', 'ConnectTimeout=22', '-o', 'StrictHostKeyChecking=yes',
       '-o', 'NumberOfPasswordPrompts=1', '-o', 'PreferredAuthentications=password',
       '-o', 'PubkeyAuthentication=no']
HOST = 'desay@10.128.131.169'
PORT = 29247

WORKER = r'''
import concurrent.futures,fcntl,hashlib,json,os,subprocess,tarfile,time,traceback,urllib.request,zipfile
from pathlib import Path
ROOT=Path('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/resources/carla_0.9.15')
SOURCES=[
 {'name':'CARLA_0.9.15.tar.gz','url':'https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz','bytes':8386636048},
 {'name':'carla-0.9.15-cp310-cp310-manylinux_2_27_x86_64.whl','url':'https://files.pythonhosted.org/packages/86/5a/74cf6657e5bb4b8ffe790ef92a01d7f44592a992d758c7053cd6bc75bd96/carla-0.9.15-cp310-cp310-manylinux_2_27_x86_64.whl','bytes':31895950,'sha256':'61449e33260f6a0cfd2f88d56f2463a5797a0b51bc46618beec07365422d4ad6'}]
def status(stage,**kw):
 value=dict(stage=stage,pid=os.getpid(),updated_unix=time.time(),root=str(ROOT),**kw)
 p=ROOT/'status.tmp';p.write_text(json.dumps(value,indent=2)+'\n');p.replace(ROOT/'status.json')
 print(json.dumps(value),flush=True)
def ranged_download(item,target):
 parts=ROOT/'download_parts';parts.mkdir(exist_ok=True)
 chunk=32*1024*1024
 jobs=[(start,min(start+chunk,item['bytes'])) for start in range(0,item['bytes'],chunk)]
 opener=urllib.request.build_opener(urllib.request.ProxyHandler({'https':'http://127.0.0.1:29247'}))
 def fetch(bounds):
  start,end=bounds;part=parts/f'{start:012d}.part';length=end-start
  for attempt in range(12):
   have=part.stat().st_size if part.exists() else 0
   assert have<=length
   if have==length:return
   try:
    request=urllib.request.Request(item['url'],headers={'Range':f'bytes={start+have}-{end-1}'})
    with opener.open(request,timeout=90) as response:
     assert response.status==206 and response.headers['Content-Range']==f'bytes {start+have}-{end-1}/{item["bytes"]}'
     with part.open('ab') as file:
      while True:
       block=response.read(min(64*1024,length-(file.tell())))
       if not block:break
       file.write(block)
    if part.stat().st_size==length:return
   except Exception:
    if attempt==11:raise
    time.sleep(2)
  raise RuntimeError(f'Incomplete download range: {start}:{end}')
 for wave in range(3):
  failures=[]
  with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
   futures=[pool.submit(fetch,j) for j in jobs]
   last=0
   while futures:
    done,pending=concurrent.futures.wait(futures,timeout=3,return_when=concurrent.futures.FIRST_COMPLETED)
    for future in done:
     try:future.result()
     except Exception as error:
      failures.append(repr(error))
      with (ROOT/'range_errors.jsonl').open('a') as log:log.write(json.dumps(dict(time=time.time(),wave=wave,error=repr(error)))+'\n')
    futures=list(pending)
    if time.monotonic()-last>10:
     status('downloading',source=item,parallel_connections=16,downloaded_bytes=sum(p.stat().st_size for p in parts.glob('*.part')),remaining_ranges=len(futures),retry_wave=wave,failed_ranges=len(failures))
     last=time.monotonic()
  if not failures:break
 else:raise RuntimeError('Download ranges failed after retry waves: '+repr(failures[:3]))
 if target.exists():target.rename(target.with_suffix(target.suffix+'.sequential_partial'))
 with target.open('xb') as output:
  for start,end in jobs:
   with (parts/f'{start:012d}.part').open('rb') as source:
    for block in iter(lambda:source.read(8*1024*1024),b''):output.write(block)
with (ROOT/'acquisition.lock').open('a') as lock:
 fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 try:
  downloads=ROOT/'downloads';downloads.mkdir(exist_ok=True)
  records=[]
  for item in SOURCES:
   target=downloads/item['name']
   status('downloading',source=item,existing_bytes=target.stat().st_size if target.exists() else 0)
   if not target.exists() or target.stat().st_size!=item['bytes']:
    if item['bytes']>1024*1024*1024:ranged_download(item,target)
    else:
     command=['curl','-4','--fail','--location','--proxy','http://127.0.0.1:29247',
              '--connect-timeout','15','--max-time','1800','--retry','2','--retry-delay','3',
              '--continue-at','-','--output',str(target),item['url']]
     with (ROOT/'download.log').open('ab') as log:subprocess.run(command,stdout=log,stderr=log,check=True)
   assert target.stat().st_size==item['bytes'],target.stat().st_size
   digest=hashlib.sha256()
   with target.open('rb') as f:
    for block in iter(lambda:f.read(16*1024*1024),b''):digest.update(block)
   record=dict(item,observed_sha256=digest.hexdigest())
   if 'sha256' in item:assert digest.hexdigest()==item['sha256'],record
   records.append(record)
   (ROOT/'sources.json').write_text(json.dumps(records,indent=2)+'\n')
  runtime=ROOT/'runtime'
  if not runtime.exists():
   staging=ROOT/'runtime.partial';staging.mkdir(exist_ok=True)
   status('extracting_engine',sources=records)
   manifest=[]
   with tarfile.open(downloads/SOURCES[0]['name'],mode='r:gz') as archive:
    for item in archive:
     dst=(staging/item.name).resolve()
     assert dst.is_relative_to(staging.resolve()),item.name
     assert item.isfile() or item.isdir() or item.issym() or item.islnk(),item.name
     if item.issym() or item.islnk():
      link=((dst.parent if item.issym() else staging)/item.linkname).resolve()
      assert link.is_relative_to(staging.resolve()),(item.name,item.linkname)
     archive.extract(item,staging)
     manifest.append({'path':item.name,'bytes':item.size,'type':item.type.decode()})
   assert (staging/'CarlaUE4.sh').is_file()
   (ROOT/'engine_manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
   staging.rename(runtime)
  client=ROOT/'python_client';client.mkdir(exist_ok=True)
  status('extracting_client',sources=records)
  with zipfile.ZipFile(downloads/SOURCES[1]['name']) as wheel:
   for item in wheel.infolist():
    assert (client/item.filename).resolve().is_relative_to(client.resolve()),item.filename
   wheel.extractall(client)
  status('ready',sources=records,carla_root=str(runtime),carla_python=str(client),training_performed=False)
 except BaseException:
  status('failed',error=traceback.format_exc());raise
'''


def remote(code):
    result = subprocess.run(SSH+[HOST, 'python3', '-'], input=code.encode(), capture_output=True, timeout=45)
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors='replace'))
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['launch', 'status'])
    args = parser.parse_args()
    if args.action == 'launch':
        proxy = urllib.parse.urlparse(urllib.request.getproxies()['https'])
        assert proxy.scheme == 'http' and proxy.hostname == '127.0.0.1' and proxy.port
        assert proxy.username is None and proxy.password is None
        remote(f"import socket,json\ns=socket.socket();s.bind(('127.0.0.1',{PORT}));s.close();print(json.dumps(dict(port_available=True)))")
        (BATCH/'work').mkdir(exist_ok=True)
        command = SSH+['-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=20', '-o', 'ServerAliveCountMax=3',
                       '-N', '-R', f'127.0.0.1:{PORT}:127.0.0.1:{proxy.port}', HOST]
        with (BATCH/'work/reference_tunnel.log').open('ab') as log:
            tunnel = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                      creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
        receipt = remote('ROOT='+repr(ROOT)+'\nWORKER='+repr(WORKER)+'\n'+r'''
from pathlib import Path
import hashlib,json,subprocess,time
root=Path(ROOT);root.mkdir(parents=True,exist_ok=True)
script=root/'acquire.py';script.write_text(WORKER)
with (root/'acquisition.log').open('ab') as log:
 child=subprocess.Popen(['python3',str(script)],stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
print(json.dumps(dict(pid=child.pid,script=str(script),source_sha256=hashlib.sha256(WORKER.encode()).hexdigest())))
''')
        receipt.update(tunnel_pid=tunnel.pid, remote_proxy_port=PORT)
        (BATCH/'records/reference_acquisition_dispatch.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8',newline='\n')
        print(json.dumps(receipt))
    else:
        result = remote('ROOT='+repr(ROOT)+'\n'+r'''
from pathlib import Path
import json,subprocess
root=Path(ROOT);s=json.loads((root/'status.json').read_bytes())
files={p.name:p.stat().st_size for p in (root/'downloads').glob('*')}
print(json.dumps(dict(status=s,download_bytes=files,log_tail=(root/'acquisition.log').read_text()[-1600:])))
''')
        (BATCH/'records/reference_acquisition_status.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8',newline='\n')
        print(json.dumps(result))


if __name__ == '__main__':
    main()
