import copy
import json
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from task_screen_contract import validate_design,summarise,shortlist,freeze_selection

D=json.loads((Path(__file__).resolve().parents[1]/'experiments/task-screen-20261011/design.json').read_text())


def rows(task,phase,indices,successes):
    return [{'task':task,'initial_state_id':i,'seed':i,'initial_state_sha256':str(i),
             'policy_sha256':D['parent_sha256'],'execution_config_sha256':'execution','phase':phase,
             'status':'success' if n<successes else 'failure','success':n<successes,'steps':80 if n<successes else 300}
            for n,i in enumerate(indices)]


class TaskScreenTests(unittest.TestCase):
    def test_design_cannot_unseal_or_train(self):
        validate_design(D)
        for key,value in [('reserved_indices',[20,40]),('child_evaluation_permitted',True),('optimizer_updates',1),('maximum_rollouts',200)]:
            with self.subTest(key=key),self.assertRaises(ValueError):validate_design({**D,key:value})

    def test_coverage_child_and_duplicate_are_rejected(self):
        task=D['tasks'][0]['task'];r=rows(task,'screen',range(10),8)
        for bad in (r[:-1],r+[r[0]],[{**r[0],'policy_sha256':'child'}]+r[1:]):
            with self.assertRaises(ValueError):summarise(bad,D,[task],range(10),'screen')

    def test_technical_errors_not_task_failure(self):
        task=D['tasks'][0]['task'];r=rows(task,'screen',range(10),8)
        r[-1].update(status='error',success=None)
        result=summarise(r,D,[task],range(10),'screen')[task]
        self.assertEqual(result['technical_errors'],1);self.assertFalse(result['complete'])

    def test_parent_priority_diversity_and_control_exclusion(self):
        summaries={t['task']:{'success_rate':.8,'complete':True} for t in D['tasks']}
        selected=shortlist(D,summaries)
        self.assertEqual([t['priority'] for t in selected],[0,1])
        self.assertEqual(len({t['mechanism'] for t in selected}),2)
        self.assertTrue(all(t['role']=='candidate' for t in selected))

    def test_ceiling_does_not_force_a_candidate(self):
        summaries={t['task']:{'success_rate':1.,'complete':True} for t in D['tasks']}
        self.assertEqual(shortlist(D,summaries),[])
        self.assertEqual(freeze_selection(D,[],[])['status'],'NO_NOMINAL_FRONTIER_FOUND')

    def test_repeats_are_not_pooled_and_changed_outcome_blocks_freeze(self):
        task=next(t for t in D['tasks'] if t['priority']==0)
        rr=[rows(task['task'],f'characterise-{n}',range(10,30),16) for n in (1,2)]
        frozen=freeze_selection(D,[task],rr)
        self.assertEqual(len(frozen['selected_tasks']),1)
        self.assertEqual([r['cases'] for r in frozen['characterisation'][task['task']]['rounds']],[20,20])
        rr[1][0].update(status='failure',success=False)
        self.assertEqual(freeze_selection(D,[task],rr)['selected_tasks'],[])

    def test_repeat_seed_mismatch_blocks_freeze(self):
        task=next(t for t in D['tasks'] if t['priority']==0)
        rr=[rows(task['task'],f'characterise-{n}',range(10,30),16) for n in (1,2)]
        rr[1][0]['seed']=99
        with self.assertRaises(ValueError):freeze_selection(D,[task],rr)
