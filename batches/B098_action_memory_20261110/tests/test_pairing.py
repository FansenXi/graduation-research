"""Verify causal replay and paired prompt changes without model inference."""
import json
from copy import deepcopy
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT/'src')]
from extract import check_advance, check_submit, replay_failure, validate_config, validate_template, validate_input_hash, verified_b096_audit, stage_relative
from probe import RULE, STATE_LABEL, matrix_for_sample, model_input, with_state
from trajectory_game.role_vision_adapter import _build_prompt


def sample():
    choices=['PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT']
    history=[{'frame':35,'action':'STOP'},{'frame':55,'action':'STOP'},{'frame':75,'action':'STOP'}]
    images=[{'frame':55,'native_frame':555,'sha256':'a','path':'a'},
            {'frame':75,'native_frame':575,'sha256':'b','path':'b'},
            {'frame':95,'native_frame':595,'sha256':'c','path':'c'}]
    req=SimpleNamespace(frame=95,candidates=[SimpleNamespace(action=a) for a in choices],
                        action_contract={'physics_step_s':.05},recent_choices=history)
    prompt,_=_build_prompt(req,[(i['frame'],i['native_frame'],None) for i in images],'recent')
    from hashlib import sha256
    return {'sample_id':'episode/recent/000095','run':'episode','case':'recent','frame':95,
            'choices':choices,'visible_history':history,'images':images,'physics_step_s':.05,
            'attention_lag_frames':0,'history_frames':40,'stride_frames':20,
            'own_action_state':{'actor_id':'ped_01','frame':95,'action':'STOP','origin':'policy_submission',
                                'goal_owner_actor_id':'ped_01','proposed_frame':35,'activated_frame':38,'pending_intents':[]},
            'executed_history':[{'actor_id':'ped_01','action':'WAIT','origin':'initialization',
                                 'goal_owner_actor_id':'ped_01','proposed_frame':0,'activated_frame':0,'ended_frame':38}],
            'original_prompt':prompt,'original_prompt_sha256':sha256(prompt.encode()).hexdigest(),
            'original_response':'UNIQUE_FUTURE_RESPONSE_SENTINEL','model':'InternVL2-1B',
            'revision':'revision','weight_sha256':'weight','max_new_tokens':64}


class PairingTests(unittest.TestCase):
    def test_all_pairs_change_only_expected_fields_and_orders_are_balanced(self):
        source=sample(); rows=matrix_for_sample(source)
        self.assertEqual(len(rows),45)
        for order in range(5):
            group={r['condition_family']:r for r in rows if r['order']==order}
            self.assertEqual(len(group),9)
            self.assertEqual(len({r['pair_fingerprint'] for r in group.values()}),1)
            self.assertTrue(all(RULE in r['prompt'] for k,r in group.items() if k!='legacy'))
            self.assertNotIn(RULE,group['legacy']['prompt'])
            for left,right in (('legacy_shared','state_legacy'),('dedup','state_dedup'),
                               ('no_state_no_history','state_only'),('no_state_events','state_events')):
                self.assertEqual(group[right]['prompt'],with_state(group[left]['prompt'],model_input(source)['own_action_state']))
            self.assertEqual(group['dedup']['history'],[{'frame':75,'action':'STOP'}])
            self.assertTrue(group['state_events']['history'][0]['ended_frame']<source['frame'])
            self.assertTrue(all('UNIQUE_FUTURE_RESPONSE_SENTINEL' not in r['prompt'] for r in group.values()))
            clean=model_input(source)
            request=SimpleNamespace(frame=source['frame'],candidates=[SimpleNamespace(action=a) for a in group['state_events']['choices']],
                action_contract={'physics_step_s':source['physics_step_s']},own_action_state=clean['own_action_state'],
                executed_action_history=clean['executed_history'])
            frames=[(image['frame'],image['native_frame'],None) for image in source['images']]
            runtime_prompt,_=_build_prompt(request,frames,'executed')
            self.assertEqual(group['state_events']['prompt'],runtime_prompt)
        self.assertEqual(next(r for r in rows if r['order']==0 and r['condition_family']=='legacy')['prompt'],source['original_prompt'])
        self.assertEqual(next(r for r in rows if r['order']==1 and r['condition_family']=='legacy')['condition'],'legacy_order_counterfactual')
        for action in source['choices']:
            self.assertEqual(sorted(next(r for r in rows if r['order']==n and r['condition_family']=='legacy')['choices'].index(action)
                                    for n in range(5)),list(range(5)))

    def test_absent_history_and_future_data(self):
        source=sample(); source['visible_history']=[]
        req=SimpleNamespace(frame=source['frame'],candidates=[SimpleNamespace(action=a) for a in source['choices']],
                            action_contract={'physics_step_s':.05},recent_choices=[])
        prompt,_=_build_prompt(req,[(i['frame'],i['native_frame'],None) for i in source['images']],'none')
        from hashlib import sha256
        source['original_prompt']=prompt;source['original_prompt_sha256']=sha256(prompt.encode()).hexdigest()
        rows=matrix_for_sample(source)
        self.assertTrue(all(not r['dedup_changed'] for r in rows))
        source['visible_history']=[{'frame':95,'action':'STOP'}]
        with self.assertRaises(ValueError):matrix_for_sample(source)
        source=sample();source['executed_history'][0]['ended_frame']=None
        with self.assertRaises(ValueError):matrix_for_sample(source)
        source=sample();source['images'][0]['frame']=96
        with self.assertRaises(ValueError):matrix_for_sample(source)

    def test_current_answer_proposal_and_post_queue_do_not_change_model_input(self):
        source=sample()
        source['audit']={'proposal':{'action':'DO_NOT_LEAK'},'post_pending':[{'action':'DO_NOT_LEAK'}]}
        first=matrix_for_sample(source)
        changed=deepcopy(source)
        changed['original_response']='ANOTHER_FUTURE_ANSWER'
        changed['audit']['proposal']={'action':'ANOTHER_FUTURE_PROPOSAL'}
        changed['audit']['post_pending']=[{'action':'ANOTHER_FUTURE_QUEUE'}]
        second=matrix_for_sample(changed)
        for left,right in zip(first,second):
            for key in ('prompt','prompt_sha256','pair_fingerprint','image_sha256','choices','history'):
                self.assertEqual(left[key],right[key])
            self.assertNotIn('DO_NOT_LEAK',left['prompt'])
            self.assertNotIn('ANOTHER_FUTURE',right['prompt'])

    def test_fixed_delay_replay_and_repeated_submit_are_causal(self):
        i0={'actor_id':'ped_01','intent_id':'ped.0','sequence':0,'action':'WAIT','proposed_frame':0}
        i1={'actor_id':'ped_01','intent_id':'ped.1','sequence':1,'action':'STOP','proposed_frame':35}
        a0={'intent':i0,'activated_frame':0,'age_frames':35}
        pre=check_advance(35,dict(a0,age_frames=34),[],a0)
        self.assertEqual(pre,[])
        p={'intent':i1,'eligible_frame':38,'delay_frames':3}
        self.assertEqual(check_submit(35,pre,[p],{'proposed_intent':i1},0,{'kind':'fixed','frames':3}),1)
        a1={'intent':i1,'activated_frame':38,'age_frames':0}
        self.assertEqual(check_advance(38,dict(a0,age_frames=37),[p],a1),[])
        self.assertEqual(check_submit(55,[],[],{'proposed_intent':i1},1,{'kind':'fixed','frames':3}),1)
        with self.assertRaises(ValueError):
            check_submit(55,[],[p],{'proposed_intent':i1},1,{'kind':'fixed','frames':3})

    def test_foreign_role_and_impossible_event_times_are_rejected(self):
        source=sample();source['executed_history'][0]['actor_id']='ego'
        with self.assertRaises(ValueError):matrix_for_sample(source)
        source=sample();source['own_action_state']['pending_intents']=[{
            'actor_id':'ped_01','intent_id':'ped.new','action':'STOP','proposed_frame':95,
            'eligible_frame':98,'remaining_s':.15}]
        with self.assertRaises(ValueError):matrix_for_sample(source)
        source=sample();source['executed_history'][0]['goal_owner_actor_id']='ego'
        with self.assertRaises(ValueError):matrix_for_sample(source)
        source=sample();source['executed_history'][0]['activated_frame']=39
        with self.assertRaises(ValueError):matrix_for_sample(source)
        source=sample();source['executed_history'][0]['intent_activations']=[{
            'intent_id':'ped.1','origin':'policy_submission','proposed_frame':10,'activated_frame':20,
            'first_control_readback_frame':19,'first_motion_feedback_frame':19}]
        with self.assertRaises(ValueError):matrix_for_sample(source)
        source=sample();source['own_action_state']['proposed_frame']=95;source['own_action_state']['activated_frame']=95
        with self.assertRaises(ValueError):matrix_for_sample(source)
        source=sample();event=source['executed_history'][0]
        event.update(origin='policy_submission',proposed_frame=38,activated_frame=38)
        with self.assertRaises(ValueError):matrix_for_sample(source)
        source=sample();source['executed_history'][0]['intent_activations']=[{
            'intent_id':'ped.1','origin':'policy_submission','proposed_frame':20,'activated_frame':20,
            'first_control_readback_frame':21,'first_motion_feedback_frame':21}]
        with self.assertRaises(ValueError):matrix_for_sample(source)

    def test_resolved_config_tamper_is_rejected(self):
        actor={'actor_id':'ped_01','role':'npc','kind':'pedestrian','initial_state':{},'task':{},
               'motion':{'stop_speed_epsilon':.1},'observation':{},'reaction_delay':{'frames':3},
               'behavior':{'pure_visual_model':{'revision':'pinned'}}}
        original={'clock':{'behavior_period_frames':5},'episodes':[{'episode_id':'test'}],
                  'scene':{'actors':[actor]}}
        resolved=deepcopy(original);resolved['scene']['actors'][0]['motion']['kind']='pedestrian'
        validate_config(original,resolved)
        resolved['scene']['actors'][0]['motion']['stop_speed_epsilon']=.9
        with self.assertRaises(ValueError):validate_config(original,resolved)
        changed=deepcopy(original);changed['resources']={'backend':'carla'};changed['carla_quality']='Epic'
        validate_template(original,changed)
        changed['scene']['actors'][0]['motion']['stop_speed_epsilon']=.9
        with self.assertRaises(ValueError):validate_template(original,changed)

    def test_input_config_byte_tamper_is_rejected(self):
        from hashlib import sha256
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'input_config.json';data=b'{"frozen":true}'
            path.write_bytes(data);validate_input_hash(path,sha256(data).hexdigest())
            path.write_bytes(b'{"frozen":false}')
            with self.assertRaises(ValueError):validate_input_hash(path,sha256(data).hexdigest())

    def test_b096_audit_summary_tamper_is_rejected(self):
        from hashlib import sha256
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);base=root/'batches/B096_pure_visual_carla_20261110'
            (base/'records').mkdir(parents=True);(base/'results').mkdir()
            path=base/'results/physical_memory_v1.json'
            data=b'{"status":"passed","training_performed":false}'
            path.write_bytes(data)
            (base/'records/dispatch_physical_memory_v1.json').write_text(json.dumps({
                'status':'passed','audit_sha256':sha256(data).hexdigest()}),encoding='utf-8')
            with patch('extract.ROOT',root):
                self.assertEqual(verified_b096_audit('physical_memory_v1')[0]['status'],'passed')
                path.write_bytes(data+b' ')
                with self.assertRaises(ValueError):verified_b096_audit('physical_memory_v1')

    def test_replay_failure_records_scope_and_later_exclusions(self):
        failure,missing=replay_failure('run','case',60,'control_readback','unmatched',[35,55,75,95])
        self.assertEqual(failure['excluded_queries'],[75,95])
        self.assertEqual(failure['frame'],60)
        self.assertEqual(failure['stage'],'control_readback')
        self.assertEqual([item['frame'] for item in missing],[75,95])
        self.assertTrue(all(item['failure_frame']==60 for item in missing))

    def test_b096_source_and_episode_siblings_map_to_same_case(self):
        self.assertEqual(stage_relative('source/input_config.json','memory_recent').as_posix(),'input_config.json')
        self.assertEqual(stage_relative('memory_recent/steps.jsonl','memory_recent').as_posix(),'steps.jsonl')
        self.assertEqual(stage_relative('memory_recent/model_inputs/ped_01/pure_visual/frames/-00005.png',
                                        'memory_recent').as_posix(),'model_inputs/ped_01/pure_visual/frames/-00005.png')
        with self.assertRaises(ValueError):stage_relative('../other/secret','memory_recent')
        with self.assertRaises(ValueError):stage_relative('memory_none/steps.jsonl','memory_recent')


if __name__=='__main__':unittest.main()
