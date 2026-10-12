import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from report_task_screen import inspect,digest
from task_screen_contract import summarise,freeze_selection
from prepare_pressure_catalog import build

D=json.loads((Path(__file__).resolve().parents[1]/'experiments/task-screen-20261011/design.json').read_text())


def fixture(folder):
    folder=Path(folder);(folder/'phases').mkdir()
    design=json.dumps(D,indent=2).encode();(folder/'design.json').write_bytes(design)
    artifact=folder/'trace.npz';artifact.write_bytes(b'fixture-trace')
    execution={'config':{'seed':1701}};execution['sha256']=digest(execution)
    names=[t['task'] for t in D['tasks']]
    screen=[{'task':t,'initial_state_id':i} for t in names for i in range(10)]
    row_sets={}
    for name in ('profile-serial','profile-serial-repeat','profile-2','profile-4','screen'):
        cases=screen if name=='screen' else D['profile_cases']
        rows=[{'task':c['task'],'initial_state_id':c['initial_state_id'],
               'seed':int(digest([1701,c['task'],c['initial_state_id']])[:8],16)%(2**31),
               'phase':name,'policy_sha256':D['parent_sha256'],'execution_config_sha256':execution['sha256'],
               'status':'success','success':True,'steps':100,'trace':str(artifact),'trace_sha256':hashlib.sha256(b'fixture-trace').hexdigest()} for c in cases]
        value={'jobs':[{'id':name,'cases':cases}], 'results':[{'job':name,'rows':rows}], 'wall_seconds':1.}
        (folder/'phases'/f'{name}.json').write_text(json.dumps(value));row_sets[name]=rows
    summary=summarise(row_sets['screen'],D,names,range(10),'screen')
    (folder/'screen-summary.json').write_text(json.dumps({'tasks':summary,'shortlist':[]}))
    frozen=freeze_selection(D,[],[]);frozen.update(design_sha256=hashlib.sha256(design).hexdigest(),execution_sha256=execution['sha256'],parent_sha256=D['parent_sha256'])
    (folder/'selection.json').write_text(json.dumps(frozen))
    state={'completed':True,'stage':'complete','child_evaluated':False,'training_performed':False,'confirmation_accessed':False,
           'identity':{'sha256':D['parent_sha256']},'execution':execution,'rollouts_completed':92,'selected_tasks':[],
           'selection_status':frozen['status'],'started_at_utc':'2026-10-11T00:00:00+00:00','finished_at_utc':'2026-10-11T00:01:00+00:00'}
    (folder/'session.json').write_text(json.dumps(state))


class ScreenReportTests(unittest.TestCase):
    def test_complete_parent_ceiling_evidence_is_reportable(self):
        with tempfile.TemporaryDirectory() as folder:
            fixture(folder);self.assertEqual(inspect(folder,D)['verified_rollouts'],92)

    def test_missing_phase_or_trace_cannot_claim_complete(self):
        for target in ('phases/profile-4.json','trace.npz'):
            with self.subTest(target=target),tempfile.TemporaryDirectory() as folder:
                fixture(folder);(Path(folder)/target).unlink()
                with self.assertRaises((ValueError,KeyError)):inspect(folder,D)

    def test_child_row_and_edited_summary_rejected(self):
        for kind in ('child','summary'):
            with self.subTest(kind=kind),tempfile.TemporaryDirectory() as folder:
                fixture(folder);folder=Path(folder)
                path=folder/('phases/screen.json' if kind=='child' else 'screen-summary.json');data=json.loads(path.read_text())
                if kind=='child':data['results'][0]['rows'][0]['policy_sha256']='child'
                else:data['tasks'][D['tasks'][0]['task']]['successes']=9
                path.write_text(json.dumps(data))
                with self.assertRaises(ValueError):inspect(folder,D)

    def test_classification_ids_are_one_based_and_unrated_excluded(self):
        variants=[{'id':1,'name':'task_layout_a','category':'Objects Layout','difficulty_level':2},
                  {'id':2,'name':'task_layout_b','category':'Objects Layout','difficulty_level':2},
                  {'id':3,'name':'task_robot_a','category':'Robot Initial States','difficulty_level':None}]
        mapping={'libero_goal':[r['name'] for r in variants]}
        strata=build({'libero_goal':variants},mapping,['task'],per_stratum=1)
        chosen=next(s for s in strata if s['category']=='Objects Layout' and s['published_difficulty_stratum']==2)
        self.assertEqual(chosen['development'][0]['runtime_task_index'],0)
        self.assertEqual(chosen['reserved'][0]['runtime_task_index'],1)
        mapping['libero_goal'].reverse()
        with self.assertRaises(ValueError):build({'libero_goal':variants},mapping,['task'])
