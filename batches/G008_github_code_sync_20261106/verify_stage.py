from pathlib import Path
import ast, hashlib, json, subprocess, sys

root=Path('D:/Grad/轨迹博弈研究/batches/G008_github_code_sync_20261106')
stage=root/'work/staging'
manifest=json.loads((root/'work/staging_manifest.json').read_text(encoding='utf-8'))
errors=[]
python_count=json_count=0
for rel, info in manifest['files'].items():
    data=(stage/rel).read_bytes()
    if hashlib.sha256(data).hexdigest()!=info['sha256']: errors.append([rel,'hash'])
    try:
        if rel.endswith('.py'):
            python_count+=1;ast.parse(data.decode('utf-8-sig'),filename=rel)
        elif rel.endswith('.json'):
            json_count+=1;json.loads(data)
    except (SyntaxError,ValueError,UnicodeError) as exc:
        errors.append([rel,type(exc).__name__,str(exc)[:200]])

ped=stage/'PedestrianInteraction'
reg=ped/'wayformer/research/pedestrian_interaction/configs/four_family_source_registry_v1.json'
registry=json.loads(reg.read_bytes())
for name,ref in registry['sources'].items():
    p=ped/ref['path']
    if not p.is_file() or hashlib.sha256(p.read_bytes()).hexdigest()!=ref['sha256']:
        errors.append([name,'pedestrian frozen support missing or changed'])

trajectory=stage/'轨迹博弈研究'
help_run=subprocess.run([sys.executable,'-B',str(trajectory/'tools/run_core.py'),'--help'],cwd=trajectory,text=True,capture_output=True)
if help_run.returncode!=0: errors.append(['run_core --help','failed',help_run.stderr[-1000:]])
result={'files':len(manifest['files']),'python_syntax_checked':python_count,'json_checked':json_count,
        'registry_sources_checked':len(registry['sources']),'runner_help_exit':help_run.returncode,'errors':errors}
(root/'records/verification.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps(result,ensure_ascii=False,indent=2))
if errors:raise SystemExit(1)
