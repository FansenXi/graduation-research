"""Audit coverage, role isolation, input identities and the exported feature claims."""
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET
import numpy as np

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
SOURCE=ROOT.parent/'PedestrianInteraction'
def j(p):return json.loads(Path(p).read_text('utf-8'))
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()

manifest=j(BATCH/'results/features_v1/input_manifest.json')
for p,v in manifest['files'].items():
    assert Path(p).stat().st_size==v['bytes'] and sha(p)==v['sha256'],p
assert sha(BATCH/'tools/analyze_features.py')==manifest['code_sha256']
rows=[json.loads(x) for x in (BATCH/'records/raw/source_extract_v1/calibration_events.jsonl').read_text('utf-8').splitlines()]
assert {x['source_role'] for x in rows}=={'calibration'}
source=j(BATCH/'records/source_extract_v1/source_manifest.json')
assert len(rows)==sum(v for k,v in source['all_source_event_counts'].items() if k.startswith('calibration/'))==18133
keys={(x['source_group'],x['track_id'],x['event_type'],x['event_time_us']) for x in rows}
assert len(keys)==18106
d=j(BATCH/'results/features_v1/event_distributions.json')
assert d['multi_frame_supported_units']==11241
assert sum(g['events'] for g in d['multi_frame_supported'].values())==11241
assert sum(g['events'] for g in d['extra_clean'].values())==9602
for stratum in ['all_calibration','multi_frame_supported','extra_clean']:
    for kind,g in d[stratum].items():
        for metric,v in g['metrics'].items():
            q=v['q10_q25_q50_q75_q90'];assert v['n']==g['events'] and all(a<=b for a,b in zip(q,q[1:])),(stratum,kind,metric)
tracks=j(BATCH/'records/raw/source_extract_v1/track_sample.json')
assert Counter(t['event_type'] for t in tracks)==dict.fromkeys(['start','stop','turn','reverse'],8)
assert {t['source_role'] for t in tracks}=={'calibration'}
for k in ['start','stop','turn','reverse']:
    assert len({t['source_group'] for t in tracks if t['event_type']==k})==8
for t in tracks:
    assert np.diff(np.asarray(t['timestamp_us'],dtype=np.int64)).min()>0
    assert np.isfinite(t['xy_world_m']).all()
case_stats={x['case_id']:x for x in j(BATCH/'results/features_v1/gallery_case_features.json')}
demo=j(SOURCE/'batches/B057_evaluation_demo/runs/R0001_case_export/results/demo_data.json')
cases={x['id']:x for x in demo['real']}
assert len(case_stats)==16 and all(not c['fit_usage'] for c in case_stats.values())
assert [x['id'] for x in demo['real'] if x['quality_note']=='原始观测待复核']==['C003','C014','C016']
# Independently recover the report's two concrete trajectory lengths from source positions.
for cid,lo,hi in [('C006',2.38,2.39),('C015',2.99,3.00)]:
    assert lo<float(np.linalg.norm(np.asarray(cases[cid]['future'])[30]))<hi
assert .64<case_stats['C001']['max_progress_in_initial_direction_m']<.67
assert case_stats['C007']['direction_change_first_last_second_deg'] is None
targets=j(BATCH/'configs/calibration_targets.json')
assert targets['fit_role']=='calibration' and not targets['gallery_cases_used_for_fitting'] and not targets['B039_policy_updated']
for name in ['recorded_behavior_features','calibration_event_speeds']:
    p=BATCH/f'results/figures_v1/{name}.svg';ET.parse(p)
    assert p.stat().st_size>10000
assert sha(ROOT/'batches/B039_stochastic_vru_20261102/configs/learned_policy_v2.json')=='ca79c04f09dbe64f59ab9f86cab01dd89d5270c645104d5f3964c796d122d695'
assert sha(ROOT/'GOAL.md')=='3c5ad860ab7403b64eec5ee25e5446343ebbcfb65b3c33e840b46c9184980ffc'
out={'passed':True,'checked_at':datetime.now(timezone.utc).isoformat(),
    'source_local_files_byte_verified':len(manifest['files']),
    'source_role':'calibration','source_records':len(rows),'deduplicated_units':len(keys),
    'strong_units':11241,'quality_sensitivity_units':9602,'real_excerpts':len(tracks),
    'gallery_cases':len(case_stats),'known_source_review_cases':['C003','C014','C016'],
    'source_project_access':'read_only','gpu_used':False,
    'B039_policy_and_original_GOAL_sha256_unchanged':True,
    'summary':'Coverage, role separation, input SHA256, quantile counts, physical timestamps, source-derived case claims and SVG syntax checked'}
folder=BATCH/'results/delivery_v1';folder.mkdir(parents=True,exist_ok=True)
(folder/'check.json').write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n','utf-8')
print(json.dumps(out,ensure_ascii=False))
