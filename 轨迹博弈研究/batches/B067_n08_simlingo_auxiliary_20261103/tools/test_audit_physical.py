import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch
import uuid

import audit_physical as audit


class PhysicalAuditTests(unittest.TestCase):
    def test_close_rejects_nonfinite_and_schema_changes(self):
        self.assertTrue(audit.close({'a':[1.,2.]},{'a':(1.,2.)}))
        self.assertFalse(audit.close({'a':float('nan')},{'a':float('nan')}))
        self.assertFalse(audit.close({'a':1.},{'b':1.}))

    def test_actual_episode_loop_fake_traces_pass_audit(self):
        batch=Path(__file__).resolve().parents[1]
        root=batch/'runs'/os.environ.get('B067_TEST_FIXTURE','cpu_fake_v3')
        if not root.is_dir():
            run_id='audit_fixture_'+uuid.uuid4().hex[:12]
            root=batch/'runs'/run_id
            subprocess.run([sys.executable,str(batch/'tools/fake_episode_preflight.py'),'--run-id',run_id,
                            '--result-out',str(batch/'runs'/(run_id+'_result.json'))],check=True,capture_output=True,text=True)
        protocol=json.loads((batch/'release/configs/three_arm.json').read_text(encoding='utf-8'))
        original=audit.read
        def load(path):
            value=original(path)
            if path.name=='summary.json':value['episode_id']=path.parent.name
            return value
        with patch.object(audit,'read',side_effect=load):
            cases=[audit.audit_case(root,{'episode_id':name},protocol)
                   for name in ('native_after_prefix','proposal_pi','response_pi')]
        self.assertEqual([x['status'] for x in cases],['completed']*3)
        self.assertEqual(cases[0]['counts']['native_missing_proposals'],1)
        self.assertGreater(cases[0]['counts']['native_direct_frames'],0)
        self.assertEqual(cases[0]['counts']['readbacks'],162)
        self.assertEqual(cases[0]['counts']['other_readbacks'],162)
        result=audit.pair(cases[0],cases[1])
        self.assertTrue(result['prefix_matches'])
        self.assertEqual(result['first_control_difference_step'],120)


if __name__=='__main__':unittest.main(verbosity=2)
