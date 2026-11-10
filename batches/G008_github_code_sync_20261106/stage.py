from pathlib import Path, PurePosixPath
from collections import Counter
import hashlib, json, re, shutil, subprocess

BASE=Path('D:/Grad/轨迹博弈研究')
PED=Path('D:/Grad/PedestrianInteraction')
BATCH=BASE/'batches/G008_github_code_sync_20261106'
STAGE=BATCH/'work/staging'
STAGE.mkdir(parents=True,exist_ok=True)

def sha(data): return hashlib.sha256(data).hexdigest()
def copy(source, destination, origin):
    source=Path(source)
    data=source.read_bytes()
    data.decode('utf-8')  # Git tree inline content must round-trip as UTF-8.
    target=STAGE/destination
    target.parent.mkdir(parents=True,exist_ok=True)
    if target.exists() and target.read_bytes()!=data:
        raise ValueError(f'destination conflict: {destination}')
    target.write_bytes(data)
    records[destination]={'source':str(source),'origin':origin,'bytes':len(data),'sha256':sha(data)}

records={}
excluded_large=[]
excluded_recorded=[]
tracked=subprocess.check_output(['git','-C',str(BASE),'ls-files','-z']).split(b'\0')
tracked=[entry.decode('utf-8') for entry in tracked if entry]
skip_segments={'records','runs','results','backup','work','source','sources','snapshots','__pycache__','upstream','upstream_reference','vendor','data'}
code_ext={'.py','.sh','.ps1','.cjs','.mjs'}
config_ext={'.json','.yaml','.yml','.toml','.txt','.ini'}
for rel in tracked:
    parts=PurePosixPath(rel).parts
    p=BASE/rel
    if not p.is_file(): continue
    ext=p.suffix.lower()
    include=False
    if parts[0] in {'src','tools'} and ext in code_ext:
        include=True
    elif parts[0]=='batches' and len(parts)>2 and re.fullmatch(r'B\d{3}_.+',parts[1]):
        if set(parts[2:]) & skip_segments: continue
        if ext in code_ext:
            include=True
        elif ('configs' in parts or 'config' in parts) and ext in config_ext:
            if re.search(r'(weights?|checkpoint|state_dict|model_asset)',p.name,re.I): continue
            include=True
        elif parts[1].startswith(('B090_','B091_','B092_')) and len(parts)==3 and p.name in {'architecture.md','batch.json','tasks.json'}:
            include=True
    elif rel.startswith('plans/architecture/') and ext in {'.md','.json','.svg'}:
        include=True
    elif rel in {'.gitattributes','.gitignore','infrastructure/analysis-requirements.txt','plans/软件架构与收敛方案.md'}:
        include=True
    if include:
        if p.name.startswith('physical_cases') or rel=='batches/B069_merge_recovery_20261103/configs/reference.json':
            excluded_recorded.append(rel)
            continue
        if p.stat().st_size > 100_000:
            excluded_large.append(rel)
            continue
        copy(p,'轨迹博弈研究/'+rel,'trajectory_game_tracked')

remote=json.loads((BATCH/'work/remote_pedestrian_sha256.json').read_text(encoding='utf-8-sig'))
mirror=PED/'code/peanut_research'
for rel, expected in sorted(remote.items()):
    if rel.startswith('evidence/'): continue
    p=mirror/rel
    if not p.is_file() or sha(p.read_bytes())!=expected:
        raise ValueError(f'pedestrian mirror differs from remote: {rel}')
    copy(p,'PedestrianInteraction/wayformer/research/pedestrian_interaction/'+rel,'pedestrian_remote_tracked')

drafts=['configs/pedestrian_train_v1.json','training/prepare_training.py','training/train_pedestrian.py']
for rel in drafts:
    copy(mirror/rel,'PedestrianInteraction/wayformer/research/pedestrian_interaction/'+rel,'pedestrian_untracked_draft')
for rel in [
    'batches/B063_interaction_program/interaction/paired_scene_design_v1.json',
    'batches/B064_direction_portfolio/interaction/protocol_v1.json',
    'batches/B064_direction_portfolio/interaction/run_pair_probe.py',
    'batches/B065_paired_validation/rolling/run_rolling_probe.py',
    'batches/B054_interaction_probe/mechanism_protocol_v1_1.json',
    'batches/B069_recorded_geometry/decision/route_geometry.py',
    'batches/B097_pilot_closed_loop_response/protocol_v1.json',
    'batches/B110_four_family_loop/protocol_v2.json',
    'batches/B053_behavior_baselines/runs/R0003_causal_rule_calibration/results/calibration.json',
    'CORE_MODEL.md','.gitattributes',
]:
    copy(PED/rel,'PedestrianInteraction/'+rel,'pedestrian_required_support')

copy(BATCH/'trajectory_repository_readme.md','轨迹博弈研究/代码说明.md','synchronization_guide')
copy(BATCH/'pedestrian_repository_readme.md','PedestrianInteraction/README.md','synchronization_guide')

secret_patterns={
 'private_key': re.compile(r'-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----'),
 'github_token': re.compile(r'\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b'),
 'huggingface_token': re.compile(r'\bhf_[A-Za-z0-9]{24,}\b'),
 'aws_key': re.compile(r'\b(?:AKIA|ASIA)[A-Z0-9]{16}\b'),
 'slack_token': re.compile(r'\bxox[baprs]-[A-Za-z0-9-]{15,}\b'),
 'password_literal': re.compile(r'(?i)\b(?:password|passwd|client_secret|api_key|access_token)\b[\"\']?\s*[:=]\s*[\"\'][^\"\'\r\n]{10,}[\"\']'),
}
findings=[]
for rel in records:
    text=(STAGE/rel).read_bytes().decode('utf-8')
    for kind, pattern in secret_patterns.items():
        for hit in pattern.finditer(text):
            findings.append({'path':rel,'line':text.count('\n',0,hit.start())+1,'kind':kind})

manifest={'trajectory_git_head':subprocess.check_output(['git','-C',str(BASE),'rev-parse','HEAD'],text=True).strip(),
          'pedestrian_git_head':'8f897bf88c7a5a1edbdf6ed6f2e9bda01d74863b',
          'counts':dict(Counter(x['origin'] for x in records.values())),
          'files':records,'excluded_large_files':excluded_large,'excluded_recorded_cases':excluded_recorded,'secret_findings':findings}
(BATCH/'work/staging_manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'counts':manifest['counts'],'total_files':len(records),'bytes':sum(r['bytes'] for r in records.values()),'excluded_large_files':excluded_large,'secret_findings':findings},ensure_ascii=False,indent=2))
if findings: raise SystemExit('Potential credentials detected; review before upload.')
