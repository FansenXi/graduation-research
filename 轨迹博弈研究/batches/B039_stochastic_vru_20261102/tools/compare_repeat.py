"""Compare the four physical calibration repeats inside the larger matrix."""
import argparse,hashlib,json,math
from pathlib import Path


def read(p):return json.loads(p.read_text())
def lines(p):return [json.loads(x) for x in p.read_text().splitlines()]
def main():
    ap=argparse.ArgumentParser();ap.add_argument('--pilot',type=Path,required=True);ap.add_argument('--matrix',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);a=ap.parse_args();assert not a.out.exists()
    assert read(a.pilot/'source_sha256.json')==read(a.matrix/'source_sha256.json')
    left=read(a.pilot/'pilot_summary.json');right=read(a.matrix/'pilot_summary.json');index={c['episode_id']:c for c in right['episodes']};cases=[]
    for x in left['episodes']:
        y=index[x['episode_id']];lp=a.pilot/x['episode_id']/'steps.jsonl';rp=a.matrix/x['episode_id']/'steps.jsonl';L=lines(lp);R=lines(rp);pairs=list(zip(L,R))
        assert all(u['step']==v['step'] for u,v in pairs)
        maxpos=max(math.dist(u['actors'][r]['position_m'],v['actors'][r]['position_m']) for u,v in pairs for r in ['ego','other'])
        maxvel=max(math.dist(u['actors'][r]['velocity_mps'],v['actors'][r]['velocity_mps']) for u,v in pairs for r in ['ego','other'])
        equal_draws=all(u['NPC_decision']['uniform']==v['NPC_decision']['uniform'] for u,v in pairs if u['NPC_decision'] is not None)
        identical_controls=all(u['issued_controls']==v['issued_controls'] for u,v in pairs)
        cases.append({'episode_id':x['episode_id'],'status_pair':[x['status'],y['status']], 'frame_counts':[len(L),len(R)],
          'maximum_position_difference_m':maxpos,'maximum_velocity_difference_mps':maxvel,'same_random_draws':equal_draws,
          'identical_full_controls':identical_controls and len(L)==len(R),'NPC_goal_times_s':[x['other_goal_time_s'],y['other_goal_time_s']],
          'pilot_steps_sha256':hashlib.sha256(lp.read_bytes()).hexdigest(),'matrix_steps_sha256':hashlib.sha256(rp.read_bytes()).hexdigest()})
    result={'status':'passed','runtime_source_files':len(read(a.pilot/'source_sha256.json')),'cases':cases,
            'analysis_source_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    a.out.mkdir(parents=True);(a.out/'physical_repeats.json').write_text(json.dumps(result,indent=2)+'\n');(a.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({'status':'passed','cases':len(cases),'largest_position_difference_m':max(c['maximum_position_difference_m'] for c in cases)}))


if __name__=='__main__':main()
