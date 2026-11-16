"""M05 group configuration is explicit and legacy modes keep their schema."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'batches/B095_pedestrian_decision_20261110/tests'))
from test_pure_visual_runtime import make_spec
from trajectory_game.configuration import _validate_pure_visual_role


class M05ConfigurationTests(unittest.TestCase):
    def setUp(self):
        self.spec=make_spec();self.base_actor=next(x for x in self.spec.scene.actors if x.kind=='pedestrian')
    def actor(self,mode,arm=None,*,include_arm=False):
        behavior=dict(self.base_actor.behavior);model=dict(behavior['pure_visual_model']);model['memory_mode']=mode
        if include_arm:model['m05_arm']=arm
        behavior['pure_visual_model']=model
        return replace(self.base_actor,behavior=behavior)
    def test_all_six_m05_arms_are_explicit(self):
        for arm in 'ABCDEF':
            with self.subTest(arm=arm):_validate_pure_visual_role(self.actor('m05',arm,include_arm=True),self.spec)
        for arm in (None,'G','a',1):
            with self.subTest(arm=arm),self.assertRaises(ValueError):
                _validate_pure_visual_role(self.actor('m05',arm,include_arm=True),self.spec)
        with self.assertRaises(ValueError):_validate_pure_visual_role(self.actor('m05'),self.spec)
    def test_legacy_modes_reject_m05_arm_and_keep_original_fields(self):
        for mode in ('none','recent','executed'):
            with self.subTest(mode=mode):
                _validate_pure_visual_role(self.actor(mode),self.spec)
                with self.assertRaises(ValueError):_validate_pure_visual_role(self.actor(mode,'A',include_arm=True),self.spec)


if __name__=='__main__':unittest.main()
