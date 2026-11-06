"""Compare identical learned-policy cases from the primary matrix and physical repeats."""
import argparse,hashlib,json,math
from pathlib import Path

def read(p):return json.loads(Path(p).read_text())
ap=argparse.ArgumentParser();ap.add_argument('--primary',type=Path,required=True);ap.add_argument('--repeat',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);args=ap.parse_args()
left=read(args.primary/'source_sha256.json');right=read(args.repeat/'source_sha256.json');assert left==right
matrix={x['episode_id']:x for x in read(args.primary/'pilot_summary.json')['episodes']};repeats=read(args.repeat/'pilot_summary.json')['episodes'];cases=[]
for c in repeats:
 name=c['episode_id'];original=matrix[name]
 lp=args.primary/name/'steps.jsonl';rp=args.repeat/name/'steps.jsonl'
 L=[json.loads(x) for x in lp.read_text().splitlines()];R=[json.loads(x) for x in rp.read_text().splitlines()];pairs=list(zip(L,R))
 maxpos=max(math.dist(a['actors'][role]['position_m'],b['actors'][role]['position_m']) for a,b in pairs for role in ['ego','other'])
 maxvel=max(math.dist(a['actors'][role]['velocity_mps'],b['actors'][role]['velocity_mps']) for a,b in pairs for role in ['ego','other'])
 samecontrols=len(L)==len(R) and all(a['issued_controls']==b['issued_controls'] for a,b in pairs)
 same_rng=all(a['NPC_decision']['uniform']==b['NPC_decision']['uniform'] and a['NPC_decision'].get('motion_uniforms')==b['NPC_decision'].get('motion_uniforms') for a,b in pairs if a['NPC_decision'] is not None)
 cases.append({'episode_id':name,'status_pair':[original['status'],c['status']],'frame_counts':[len(L),len(R)],'max_position_difference_m':maxpos,
  'max_velocity_difference_mps':maxvel,'identical_issued_controls':samecontrols,'identical_keyed_draws':same_rng,
  'within_1e4_m_tolerance':maxpos<1e-4 and maxvel<1e-4 and len(L)==len(R),
  'primary_steps_sha256':hashlib.sha256(lp.read_bytes()).hexdigest(),'repeat_steps_sha256':hashlib.sha256(rp.read_bytes()).hexdigest()})
result={'comparison_complete':True,'cases':cases,'frozen_runtime_source_files':len(left),
 'all_within_tolerance':all(c['within_1e4_m_tolerance'] for c in cases),'all_controls_identical':all(c['identical_issued_controls'] for c in cases)}
args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result))
