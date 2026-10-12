from pathlib import Path
import sys
import tempfile
import unittest
import numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parents[3]/'scripts'))
from run_task_screen import trace_equivalence


class ScreenNumericsTests(unittest.TestCase):
    def test_same_index_in_different_tasks_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as folder:
            a=Path(folder)/'a.npz';b=Path(folder)/'b.npz'
            fields={k:np.zeros((2,2)) for k in ('query_step','state','action_chunks','executed_actions')}
            np.savez(a,**fields);np.savez(b,**fields)
            base={'initial_state_id':0,'status':'success','success':True,'steps':2,'queries':2,'seed':1,'initial_state_sha256':'state','policy_sha256':'parent'}
            left=[{**base,'task':t,'trace':str(a)} for t in ('drawer','plate')]
            right=[{**base,'task':t,'trace':str(b)} for t in ('drawer','plate')]
            self.assertTrue(trace_equivalence(left,right,1e-6)['equivalent'])
            fields['state'][0,0]=np.nan;np.savez(b,**fields)
            self.assertFalse(trace_equivalence(left,right,1e-6)['equivalent'])
            with self.assertRaises(ValueError):trace_equivalence(left+left,right,1e-6)
