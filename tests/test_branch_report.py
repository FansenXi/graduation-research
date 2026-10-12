import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('branch_report', Path(__file__).resolve().parents[1]/'scripts/report_update_branch.py')
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)


class BranchBindingTests(unittest.TestCase):
    def test_other_branch_evaluation_and_changed_rows_are_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            receipt = {'identity': {'sha256': 'child-A'}, 'checkpoint':'/branch-A/checkpoint'}
            (folder/'run.json').write_text(json.dumps(receipt))
            (folder/'episodes.jsonl').write_text('original rows')
            stages = [
                {'name':'checkpoint_100_final_validation','status':'passed','result':{
                    'identity':{'sha256':'child-A'},'checkpoint':'/branch-A/checkpoint'}},
                {'name':'child100_exploratory_80','status':'passed','result':{
                    'run_receipt_sha256':report.digest(folder/'run.json'),
                    'episodes_sha256':report.digest(folder/'episodes.jsonl')}}]
            progress = {'stages':stages}
            report.check_evaluation_binding(progress,folder,receipt,'child100','parent')
            wrong = {**receipt,'identity':{'sha256':'child-B'}}
            with self.assertRaisesRegex(ValueError, 'policy identity'):
                report.check_evaluation_binding(progress,folder,wrong,'child100','parent')
            (folder/'episodes.jsonl').write_text('another branch rows')
            with self.assertRaisesRegex(ValueError, 'files differ'):
                report.check_evaluation_binding(progress,folder,receipt,'child100','parent')

    def test_other_policy_expert_comparison_is_rejected(self):
        document = {'parent_sha256':'parent','child_sha256':'child-A','tasks':{}}
        progress = {'stages':[
            {'name':'checkpoint_100_final_validation','status':'passed','result':{'identity':{'sha256':'child-A'}}},
            {'name':'child100_expert_error_change','status':'passed','result':document}]}
        report.check_expert_binding(progress,document,100,'parent')
        with self.assertRaisesRegex(ValueError, 'different policies'):
            report.check_expert_binding(progress,{**document,'child_sha256':'child-B'},100,'parent')
        with self.assertRaisesRegex(ValueError, 'differs'):
            report.check_expert_binding(progress,{**document,'tasks':{'changed':{}}},100,'parent')

    def test_duplicate_stage_not_silently_selected(self):
        stage={'name':'test','status':'passed','result':{}}
        with self.assertRaises(ValueError):
            report.stage_result({'stages':[stage,stage]},'test')
