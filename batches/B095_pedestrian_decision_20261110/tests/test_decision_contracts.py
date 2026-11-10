"""Check decision information boundaries and matched comparisons."""
import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from decision_policy import ACTIONS, DecisionMemory, visual_tracks
from decision_vlm import balanced_orders, build_prompt


class DecisionContractTests(unittest.TestCase):
    def setUp(self):
        self.clip={'camera':{'width':100,'height':100},
                   'frames':[{'offset_seconds':i*0.2} for i in range(11)],
                   'tracks':[{'track_id':'v0','samples':[
                       {'frame_index':i,'offset_seconds':i*0.2,'box':[10,10,20+i,20+i],
                        'label':'car','score':0.9} for i in range(11)]}]}

    def test_attention_prefix_does_not_read_future_samples(self):
        before=visual_tracks(self.clip,5)
        changed=copy.deepcopy(self.clip)
        for sample in changed['tracks'][0]['samples'][6:]:
            sample['box']=[0,0,99,99]
            sample['label']='truck'
        self.assertEqual(before,visual_tracks(changed,5))
        self.assertNotEqual(visual_tracks(self.clip,10),visual_tracks(changed,10))
        self.assertEqual(before[0]['last_observed_offset_s'],1.0)

    def test_memory_is_local_and_chronological(self):
        first,second=DecisionMemory(),DecisionMemory()
        first.advance(3.0,'STOP')
        self.assertEqual(first.snapshot(5.0),[{'action':'STOP','seconds_ago':2.0}])
        self.assertEqual(second.snapshot(5.0),[])
        with self.assertRaises(AssertionError):first.advance(3.0,'PROCEED')

    def test_balanced_orders_and_paired_prompt(self):
        orders=balanced_orders()
        for action in ACTIONS:
            for position in range(5):
                self.assertEqual(sum(order[position]==action for order in orders),2)
        tracks=visual_tracks(self.clip,5)
        raw=build_prompt(orders[0],'distracted',[] ,tracks,'raw_rgb',[2.0,1.0])
        visual=build_prompt(orders[0],'distracted',[],tracks,'rgb_tracks',[2.0,1.0])
        self.assertNotIn('Image-derived object tracks:',raw)
        self.assertIn('Image-derived object tracks:',visual)
        self.assertEqual(raw.count('<image>'),2)
        self.assertIn('1.0 seconds ago',raw)


if __name__=='__main__':unittest.main()
