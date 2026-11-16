"""Check paired denominators, state strata and repeat summaries on synthetic data."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import unittest

BATCH=Path(__file__).resolve().parents[1];sys.path.insert(0,str(BATCH))
from analyse_supplement import CONDITIONS,summarize_matrix,summarize_repeats


def matrix_fixture():
    rows=[]
    for sample in ('s0','s1'):
        init=[{'action':'WAIT','frame':0,'origin':'initialization'}] if sample=='s0' else []
        event=[{'action':'STOP','frame':3,'origin':'activation'}] if sample=='s0' else []
        query=[{'action':'STOP','frame':1,'origin':'query'},{'action':'STOP','frame':2,'origin':'query'}] if sample=='s0' else []
        histories={'empty':[],'init_only':init,'event_no_init':event,'event_with_init':init+event,
                   'query':query,'query_dedup':query[-1:]}
        for order in range(5):
            for state in (False,True):
                for condition in CONDITIONS:
                    history=histories[condition]
                    prompt=json.dumps({'sample':sample,'order':order,'state':state,'history':history},sort_keys=True)
                    action='SIDE_LEFT' if sample=='s0' and order==0 and not state and condition=='init_only' else 'STOP'
                    rows.append({'kind':'matrix','sample_id':sample,'run':'run','case':sample,'frame':10,
                        'order':order,'state_present':state,'condition':condition,'history':history,
                        'prompt_sha256':sha256(prompt.encode()).hexdigest(),'prompt_bytes':len(prompt.encode()),
                        'token_capture':{'input_ids':[[1]*(5+len(history))]},'pixel_tensor':{'sha256':sample},
                        'action':action,'raw_response':json.dumps({'action':action})})
    return rows


class SupplementAnalysisTests(unittest.TestCase):
    def test_effective_pairs_noops_and_state_strata_are_separate(self):
        summary,history,state=summarize_matrix(matrix_fixture())
        pair=summary['history_comparisons']['empty->init_only']
        self.assertEqual(pair['overall']['pairs'],20)
        self.assertEqual(pair['overall']['input_changed_pairs'],10)
        self.assertEqual(pair['overall']['empty_intervention_pairs'],10)
        self.assertEqual(pair['overall']['action_changes_when_input_changed'],1)
        self.assertEqual(pair['overall']['action_changes_when_input_unchanged'],0)
        self.assertEqual(pair['by_state']['False']['action_changes'],1)
        self.assertEqual(pair['by_state']['True']['action_changes'],0)
        self.assertEqual(summary['state_comparisons']['init_only']['overall']['action_changes'],1)
        self.assertEqual(summary['candidate_order_sensitivity']['overall'],{'groups':24,'groups_with_action_change':1})
        self.assertEqual(len(history),120);self.assertEqual(len(state),60)

    def test_matrix_requires_complete_unique_keys(self):
        rows=matrix_fixture()
        with self.assertRaises(ValueError):summarize_matrix(rows[:-1])
        with self.assertRaises(ValueError):summarize_matrix(rows+[rows[0]])

    def test_old_answer_and_replay_matches_are_counted_independently(self):
        old={f's{i}':{'old_response':'old','replay_response':'new'} for i in range(5)};rows=[]
        for sample in old:
            for process in ('A','B'):
                for mode in ('no_hook','io_hook','full_hook'):
                    for _ in range(5):
                        rows.append({'kind':'repeat','sample_id':sample,'process':process,'hook_mode':mode,
                            'raw_response':'new','pixel_tensor':{'sha256':'same'},
                            'token_capture':None if mode=='no_hook' else {'input_ids':[[1]]},
                            'first_logits':{'sha256':'same'} if mode=='full_hook' else None})
        summary=summarize_repeats(rows,old)
        self.assertEqual(summary['s0']['queries'],30);self.assertEqual(summary['s0']['matches_old'],0)
        self.assertEqual(summary['s0']['matches_previous_replay'],30)
        self.assertEqual(summary['s0']['by_hook']['no_hook']['token_capture_count'],0)


if __name__=='__main__':unittest.main()
