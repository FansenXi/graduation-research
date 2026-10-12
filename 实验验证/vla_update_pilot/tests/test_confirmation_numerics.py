import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
import unittest
import numpy as np

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'scripts'))
from confirm_regression import Session


class ConfirmationNumericsTests(unittest.TestCase):
    def test_nonfinite_traces_fail_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            a=Path(directory)/'a.npz';b=Path(directory)/'b.npz'
            fields={k:np.zeros((2,2)) for k in ('query_step','state','action_chunks','executed_actions')}
            np.savez(a,**fields)
            base={'initial_state_id':14,'status':'success','success':True,'steps':2,'queries':2,
                  'seed':1,'initial_state_sha256':'state','policy_sha256':'policy'}
            left={p:[{**base,'trace':str(a)}] for p in ('parent','child')}
            right={p:[{**base,'trace':str(b)}] for p in ('parent','child')}
            session=SimpleNamespace(design={'numeric_action_atol':1e-6})
            for value in (np.nan,np.inf,-np.inf):
                fields['action_chunks'][0,0]=value
                np.savez(b,**fields)
                with self.subTest(value=value):
                    result=Session.trace_equivalence(session,left,right)
                    self.assertFalse(result['equivalent'])
                    self.assertTrue(any('nonfinite' in item[-1] for item in result['mismatches']))
            fields['action_chunks'][0,0]=0
            np.savez(b,**fields)
            self.assertTrue(Session.trace_equivalence(session,left,right)['equivalent'])
