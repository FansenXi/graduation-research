from pathlib import Path
import hashlib,json

root=Path('D:/Grad/轨迹博弈研究/batches/G008_github_code_sync_20261106')
stage=root/'work/staging'
directory=root/'work/tree_chunks'
directory.mkdir(parents=True,exist_ok=True)
manifest=json.loads((root/'work/staging_manifest.json').read_text(encoding='utf-8'))
chunk=[]; size=2; paths=[]; blobs={}; chunks=[]

def flush():
    global chunk,size
    if not chunk:return
    encoded=json.dumps(chunk,ensure_ascii=True,separators=(',',':'))
    name=f'{len(chunks):04d}.json'
    (directory/name).write_text(encoded,encoding='ascii',newline='')
    chunks.append({'name':name,'entries':len(chunk),'characters':len(encoded)})
    chunk=[];size=2

for rel,info in sorted(manifest['files'].items()):
    raw=(stage/rel).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==info['sha256']
    blobs[rel]=hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\0'+raw).hexdigest()
    entry={'path':rel,'mode':'100644','type':'blob','content':raw.decode('utf-8')}
    encoded=json.dumps(entry,ensure_ascii=True,separators=(',',':'))
    if chunk and size+len(encoded)+1>60000:flush()
    chunk.append(entry);size+=len(encoded)+1
flush()
(root/'work/expected_blob_sha1.json').write_text(json.dumps(blobs,ensure_ascii=True,separators=(',',':')),encoding='ascii')
(root/'work/tree_chunks.json').write_text(json.dumps(chunks,indent=2)+'\n',encoding='ascii')
print(json.dumps({'chunks':len(chunks),'files':len(blobs),'max_chars':max(x['characters'] for x in chunks),'total_chars':sum(x['characters'] for x in chunks)}))
