"""Common-schema history and repeat-order preflight without model inference."""
from copy import deepcopy
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

BATCH=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(BATCH),str(BATCH/'tests')]
import supplement
from supplement import histories, prompt_for, repeat_schedule, validate_matrix, REPEATS, HISTORY_LABEL, CONDITIONS, digest
from test_pairing import sample


def source_sample():
    source=sample()
    source['executed_history'][0]['intent_activations']=[{'intent_id':'ped_01.intent.0','origin':'initialization',
        'proposed_frame':0,'activated_frame':0,'first_control_readback_frame':1,'first_motion_feedback_frame':1}]
    return source


class SupplementTests(unittest.TestCase):
    def test_history_uses_only_common_observed_fields(self):
        source=source_sample();groups=histories(source)
        self.assertEqual(groups['empty'],[])
        self.assertEqual(groups['init_only'],[{'action':'WAIT','frame':0,'origin':'initialization'}])
        self.assertEqual(groups['event_no_init'],[])
        self.assertEqual(groups['event_with_init'],groups['init_only'])
        self.assertEqual(len(groups['query']),3)
        self.assertEqual(groups['query_dedup'],[{'action':'STOP','frame':75,'origin':'query'}])
        self.assertTrue(all(set(record)=={'action','frame','origin'} for values in groups.values() for record in values))
        before=prompt_for(source,source['choices'],groups['query'],True)
        after=prompt_for(source,source['choices'],groups['query_dedup'],True)
        self.assertIn(HISTORY_LABEL,before);self.assertIn(HISTORY_LABEL,after)
        self.assertNotIn('Your recent decisions:',before)

    def test_merged_initialization_and_policy_use_actual_activation_times(self):
        source=source_sample();event=source['executed_history'][0]
        event['intent_activations'].append({'intent_id':'ped_01.intent.1','origin':'policy_submission',
            'proposed_frame':5,'activated_frame':8,'first_control_readback_frame':9,'first_motion_feedback_frame':9})
        groups=histories(source)
        self.assertEqual(groups['event_no_init'],[{'action':'WAIT','frame':8,'origin':'activation'}])
        self.assertEqual(groups['event_with_init'],groups['init_only']+groups['event_no_init'])
        source['executed_history'][0]['intent_activations'][1]['activated_frame']=95
        with self.assertRaises(ValueError):histories(source)

    def test_merged_event_stays_out_until_its_semantic_end(self):
        source=source_sample();event=source['executed_history'][0]
        event['intent_activations'].append({'intent_id':'ped_01.intent.1','origin':'policy_submission',
            'proposed_frame':5,'activated_frame':8,'first_control_readback_frame':9,'first_motion_feedback_frame':9})
        active=deepcopy(source);active['executed_history']=[]
        self.assertEqual(histories(active)['event_no_init'],[])
        self.assertEqual(histories(active)['event_with_init'],[])
        event['ended_frame']=None
        with self.assertRaises(ValueError):histories(source)
        event['ended_frame']=source['frame']
        source['own_action_state'].update(proposed_frame=94,activated_frame=95)
        groups=histories(source)
        self.assertEqual(groups['event_no_init'],[{'action':'WAIT','frame':8,'origin':'activation'}])
        self.assertEqual(groups['event_with_init'],[
            {'action':'WAIT','frame':0,'origin':'initialization'},
            {'action':'WAIT','frame':8,'origin':'activation'}])

    def test_original_answer_and_audit_fields_do_not_change_prompt(self):
        source=source_sample();before=prompt_for(source,source['choices'],histories(source)['query'],True)
        changed=deepcopy(source);changed['original_response']='FUTURE_SENTINEL';changed['audit']={'proposal':'FUTURE_SENTINEL'}
        after=prompt_for(changed,changed['choices'],histories(changed)['query'],True)
        self.assertEqual(before,after);self.assertNotIn('FUTURE_SENTINEL',after)

    def test_repeat_schedule_balances_five_positions_and_hook_modes(self):
        samples=[]
        for key in REPEATS:
            item=source_sample();item['sample_id']=key;samples.append(item)
        rows=repeat_schedule(samples)
        self.assertEqual(len(rows),50)
        for process in ('A','B'):
            for key in REPEATS:
                selected=[row for row in rows if row['process']==process and row['sample_id']==key]
                self.assertEqual(sorted(row['position'] for row in selected),list(range(5)))
                expected=(['no_hook','io_hook','full_hook','no_hook','full_hook'] if process=='A'
                          else ['full_hook','no_hook','full_hook','io_hook','no_hook'])
                self.assertEqual([row['hook_mode'] for row in selected],expected)

    def test_pair_validation_rejects_unrelated_prompt_changes(self):
        source=source_sample();groups=histories(source);rows=[]
        for order in range(5):
            actions=source['choices'][order:]+source['choices'][:order]
            for state in (False,True):
                for condition in CONDITIONS:
                    prompt=prompt_for(source,actions,groups[condition],state)
                    identity={'sample_id':source['sample_id'],'run':source['run'],'case':source['case'],'frame':source['frame'],
                              'order':order,'choices':actions,'image_frames':[x['frame'] for x in source['images']],
                              'image_sha256':[x['sha256'] for x in source['images']],'image_paths':[x['path'] for x in source['images']],
                              'model':source['model'],'revision':source['revision'],'weight_sha256':source['weight_sha256'],
                              'max_new_tokens':source['max_new_tokens'],'decode':{'do_sample':False,'grammar':'finite_json_actions.v1'}}
                    from supplement import compact
                    rows.append(dict(identity,state_present=state,condition=condition,pair_fingerprint=digest(compact(identity)),
                                     history=groups[condition],prompt=prompt,prompt_sha256=digest(prompt),prompt_bytes=len(prompt.encode())))
        self.assertEqual(validate_matrix(rows,1),5)
        altered=deepcopy(rows);altered[0]['prompt']+=' extra instruction'
        altered[0]['prompt_sha256']=digest(altered[0]['prompt']);altered[0]['prompt_bytes']=len(altered[0]['prompt'].encode())
        with self.assertRaises(ValueError):validate_matrix(altered,1)

    def test_frozen_input_must_match_both_original_provenance_records(self):
        with TemporaryDirectory() as directory:
            root=Path(directory);(root/'records').mkdir()
            dataset={'samples':[{'sample_id':str(i)} for i in range(68)],'missing':[],
                     'training_performed':False}
            source=root/'inputs.json';source.write_text(json.dumps(dataset),encoding='utf-8')
            source_hash=digest(source.read_bytes())
            pre=root/'records/cpu_preflight.json';side=root/'records/bundle_provenance_v4.json'
            pre.write_text(json.dumps({'inputs_sha256':source_hash}),encoding='utf-8')
            side.write_text(json.dumps({'full_role_extraction_sha256':source_hash}),encoding='utf-8')
            with patch.object(supplement,'BATCH',root):
                self.assertEqual(len(supplement.verified_source(source)[1]['samples']),68)
                side.write_text(json.dumps({'full_role_extraction_sha256':'0'*64}),encoding='utf-8')
                with self.assertRaises(ValueError):supplement.verified_source(source)

    def test_capture_record_rejects_skips_and_stale_test_source(self):
        with TemporaryDirectory() as directory:
            root=Path(directory);batch=root/'batch';(batch/'tests').mkdir(parents=True)
            (root/'src/trajectory_game').mkdir(parents=True)
            files={'capture_module_sha256':batch/'supplement_capture.py',
                   'test_module_sha256':batch/'tests/test_supplement_capture.py',
                   'test_runner_sha256':batch/'tests/run_capture_cpu_check.py',
                   'finite_grammar_source_sha256':root/'src/trajectory_game/role_vision_adapter.py',
                   'choice_processor_source_sha256':root/'src/trajectory_game/role_model_adapter.py'}
            for name,path in files.items():path.write_text(name,encoding='utf-8')
            record={name:digest(path.read_bytes()) for name,path in files.items()}
            record.update(status='passed',tests_passed=5,tests_skipped=0,cuda_initialized=False,
                          real_model_loaded=False,gpu_job_performed=False,training_performed=False)
            with patch.object(supplement,'BATCH',batch),patch.object(supplement,'ROOT',root):
                supplement.validate_capture_record(record)
                for key,value in [('tests_skipped',1),('cuda_initialized',True),('test_module_sha256','0'*64)]:
                    changed=deepcopy(record);changed[key]=value
                    with self.assertRaises(ValueError):supplement.validate_capture_record(changed)
                files['finite_grammar_source_sha256'].write_text('changed',encoding='utf-8')
                with self.assertRaises(ValueError):supplement.validate_capture_record(record)

    def test_preflight_record_rejects_changed_matrix(self):
        with TemporaryDirectory() as directory:
            root=Path(directory);(root/'records').mkdir();(root/'tests').mkdir();preflight=root/'out';preflight.mkdir()
            files={'generator_sha256':root/'supplement.py','generator_tests_sha256':root/'tests/test_supplement.py',
                   'capture_cpu_record_sha256':root/'records/supplement_capture_cpu.json',
                   'summary_sha256':preflight/'summary.json','matrix_sha256':preflight/'matrix.jsonl',
                   'repeat_schedule_sha256':preflight/'repeat_schedule.json'}
            for name,path in files.items():path.write_text(name,encoding='utf-8')
            record={name:digest(path.read_bytes()) for name,path in files.items()}
            record.update(status='passed',model_inference_performed=False,gpu_job_performed=False,training_performed=False)
            with patch.object(supplement,'BATCH',root):
                supplement.validate_preflight_record(record,preflight)
                files['matrix_sha256'].write_text('changed',encoding='utf-8')
                with self.assertRaises(ValueError):supplement.validate_preflight_record(record,preflight)


if __name__=='__main__':unittest.main()
