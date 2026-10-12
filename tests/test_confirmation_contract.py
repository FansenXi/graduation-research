import copy
import importlib.util
import json
from pathlib import Path
import sys
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
from confirmation_contract import validate_design,split_indices,paired_counts,stable_against_reference,choose_mode


class ConfirmationTests(unittest.TestCase):
    def test_frozen_partitions_and_no_training(self):
        design=json.loads((ROOT/'experiments/confirmation-20261011/design.json').read_text())
        validate_design(design)
        for key,value in [('profile_indices',[30]),('repeat_indices',[30,50]),('optimizer_updates',1),('retain_local_weights',True)]:
            altered={**design,key:value}
            with self.subTest(key=key),self.assertRaises(ValueError):validate_design(altered)

    def test_shards_cover_each_case_once_in_each_round(self):
        for n in (1,2,4):
            parts=split_indices(range(10,30),n)
            self.assertEqual([i for part in parts for i in part],list(range(10,30)))
        with self.assertRaises(ValueError):split_indices([10,10],2)

    def row(self,index=10,success=True,policy='parent'):
        return {'task':'stove','initial_state_id':index,'seed':17,'initial_state_sha256':'state',
                'execution_config_sha256':'execution','policy_sha256':policy,
                'status':'success' if success else 'failure','success':success}

    def test_losses_repairs_and_errors_are_distinct(self):
        a=[self.row(10),self.row(11,False)]
        b=[self.row(10,False,'child'),self.row(11,True,'child')]
        r=paired_counts(a,b)
        self.assertEqual((r['n10'],r['n01'],r['observed_net_drop']),(1,1,0))
        b[0].update(status='error',success=None)
        r=paired_counts(a,b)
        self.assertFalse(r['complete']);self.assertEqual(r['technical_error_pairs'],1)
        b[0]['seed']=18
        with self.assertRaises(ValueError):paired_counts(a,b)

    def test_changed_outcome_cannot_unlock_confirmation(self):
        a=[self.row()];b=copy.deepcopy(a)
        self.assertTrue(stable_against_reference(a,b)['stable'])
        a[0].update(status='failure',success=False)
        self.assertFalse(stable_against_reference(a,b)['stable'])
        a[0]['initial_state_sha256']='wrong'
        with self.assertRaises(ValueError):stable_against_reference(a,b)

    def test_fast_non_equivalent_or_tiny_gain_does_not_win(self):
        profiles=[{'mode':1,'wall_seconds':100.,'equivalent':True},
                  {'mode':2,'wall_seconds':97.,'equivalent':True},
                  {'mode':4,'wall_seconds':20.,'equivalent':False}]
        self.assertEqual(choose_mode(profiles),1)
        profiles[1]['wall_seconds']=75
        self.assertEqual(choose_mode(profiles),2)

    def test_fastest_mode_is_compared_to_serial_baseline(self):
        profiles=[{'mode':m,'wall_seconds':w,'equivalent':True} for m,w in [(1,100),(2,94),(4,90)]]
        self.assertEqual(choose_mode(profiles),4)
