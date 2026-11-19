"""Copy validated pack to Vite public assets without relying on symlink behavior."""
import pathlib,shutil,json,hashlib
root=pathlib.Path(__file__).resolve().parents[1]
src=root/'domain-packs/history-of-science';dst=root/'apps/web-react/public/packs/history-of-science'
manifest=json.loads((src/'manifest.json').read_text(encoding='utf-8'))
for desc in manifest['files']:
    p=src/desc['path']
    assert hashlib.sha256(p.read_bytes()).hexdigest()==desc['sha256']
if dst.is_symlink():dst.unlink()
if dst.exists():shutil.rmtree(dst)
shutil.copytree(src,dst)
print('Pack copied to',dst)
