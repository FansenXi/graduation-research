import json
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from run_screen_comparison import validate_comparison

D=json.loads((Path(__file__).resolve().parents[1]/'experiments/task-comparison-20261011/design.json').read_text())

class ComparisonDesignTests(unittest.TestCase):
    def test_frozen_task_candidate_and_pool_cannot_be_changed(self):
        validate_comparison(D)
        for key,value in [('task','put_the_bowl_on_the_stove'),('child_step',100),('profile_indices',[30,31,32]),('repeat_indices',[0,20]),('optimizer_updates',1),('planned_formal_rollouts',200)]:
            with self.subTest(key=key),self.assertRaises(ValueError):validate_comparison({**D,key:value})
