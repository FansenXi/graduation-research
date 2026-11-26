from remote import host,BASE,BATCH,save
import json
script='''from pathlib import Path
import json,math
run=Path(BASE)/'runs/feature_NPC_comparison36_v2';summary=json.loads((run/'pilot_summary.json').read_text());out=[]
for c in summary['episodes']:
 rows=[json.loads(x) for x in (run/c['episode_id']/'steps.jsonl').read_text().splitlines()]
 first=rows[0]['actors']['other']['position_m'];motion=next((r for r in rows if math.dist(r['actors']['other']['position_m'][:2],first[:2])>=.15),None)
 keys=[2.,4.,6.,7.,8.,10.]
 samples=[]
 for t in keys:
  if rows[-1]['time_s']<t:continue
  r=min(rows,key=lambda r:abs(r['time_s']-t));samples.append({'t':r['time_s'],'ego_s':r['ego_projection']['s_m'],
   'NPC_s':r['NPC_projection']['s_m'],'NPC_y':r['NPC_projection']['lateral_m'],'NPC_speed':r['NPC_projection']['speed_mps']})
 out.append({'episode_id':c['episode_id'],'status':c['status'],'NPC_goal_s':c['other_goal_time_s'],'both_goal_s':c['both_goals_time_s'],
  'first_motion_s':None if motion is None else motion['time_s'],'terminal_time_s':rows[-1]['time_s'],'samples':samples})
print(json.dumps({'source':'terminal server run; full raw audit follows','cases':out}))
'''.replace('Path(BASE)','Path('+repr(BASE)+')')
d=json.loads(host(script));save(BATCH/'results/terminal_summary_v2/summary.json',d)
for c in d['cases']:
 if c['status']!='completed' or 'bicycle_cross_vsynthetic_s1841_hold_baseline'==c['episode_id']:
  print(json.dumps(c))
