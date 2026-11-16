"""Synthetic checks for actual-query evidence and capture file ownership."""
from dataclasses import replace
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image

from test_capture_timing_fixture import run_delayed_fixture
from test_causal_capture import MemorySink
from trajectory_game.carla_adapter import CarlaAdapter
from trajectory_game.contracts import RoleModelImageCapture,RoleModelConsumptionCapture,SensorAvailabilityCapture
from trajectory_game.recording import EvidenceCaptureRecorder
from trajectory_game.runtime import _SafeCapture

BATCH=Path(__file__).resolve().parents[1]


def digest(data):return sha256(data).hexdigest()


def sample(base,*,actor='p',frame=0):
    images=[];frames=[];arrivals={}
    for index,capture in enumerate((frame-1,frame)):
        pixels=np.full((2,2,3),30+index,dtype=np.uint8)
        raw=pixels.tobytes();buffer=BytesIO();Image.fromarray(pixels,'RGB').save(buffer,format='PNG')
        png=buffer.getvalue();native=500+capture
        images.append(RoleModelImageCapture('role_'+actor,capture,native,capture,2,2,raw,digest(raw),png,digest(png)))
        frames.append((capture,native,pixels));arrivals[capture]=capture
    raw_tensor=b'\x00\x3f'*(2*3*448*448)
    tensor={'sha256':digest(raw_tensor),'shape':(2,3,448,448),'dtype':'bfloat16',
            'byte_order':sys.byteorder,'nbytes':len(raw_tensor),'raw_bytes':raw_tensor}
    base=str(base.resolve());model_path=os.path.join(base,'model.py');tokenizer_path=os.path.join(base,'tokenizer.py')
    resources={'model_id':'synthetic','revision':'frozen','weight_sha256':'a'*64,
               'weight_sha256_pre':'a'*64,'weight_sha256_post':'a'*64,'weight_evidence_status':'pre_post_file_match',
               'tokenizer_files_sha256':{'tokenizer.json':'b'*64},'model_code_base':base,
               'tokenizer_code_base':base,'model_code_sha256':{'model.py':'c'*64},
               'tokenizer_code_sha256':{'tokenizer.py':'d'*64},
               'loaded_code_paths':{'model':{'model.py':model_path},'tokenizer':{'tokenizer.py':tokenizer_path}},
               'unresolved_code_modules':{'model':(),'tokenizer':()},'code_evidence_status':'post_load_file_only',
               'versions':{key:'synthetic' for key in ('python','torch','transformers','Pillow','numpy','torch_cuda')}}
    generation={'candidate_actions':('PROCEED','STOP'),'memory_mode':'executed','max_new_tokens':32,
                'do_sample':False,'grammar':'finite_json_actions.v1',
                'preprocessing':{'color_mode':'RGB','resize':(448,448),'resampling':'bicubic','layout':'CHW',
                                 'dtype':'bfloat16','divisor':255.,'mean':(.485,.456,.406),'std':(.229,.224,.225)},
                'capture_timing_ms':{'image_encoding':1.,'tensor_copy':2.,'token_observation':.1}}
    prompt='synthetic actual prompt';tokens={'input_ids':((1,2,3),),'attention_mask':((1,1,1),),
                                             'generated_token_ids':((4,5),)}
    snapshot=RoleModelConsumptionCapture('role_model_consumption_capture.v1','fixture',actor,frame,'completed',
              prompt,digest(prompt.encode()),frame,tuple(images),tensor,resources,generation,'captured',tokens,
              '{"action":"PROCEED"}','PROCEED',None)
    return snapshot,frames,arrivals


def add_arrivals(port,snapshot):
    for image in snapshot.images:
        port.record_sensor_available(SensorAvailabilityCapture('sensor_availability_capture.v1',snapshot.episode_id,
            snapshot.actor_id,image.sensor_id,image.capture_frame,image.native_frame,image.available_frame,
            'available','rgb8',image.rgb_sha256,None,None))


class RoleConsumptionTests(unittest.TestCase):
    def setUp(self):
        (BATCH/'work').mkdir(exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(prefix='role_capture_',dir=BATCH/'work');self.root=Path(self.temp.name)
    def tearDown(self):self.temp.cleanup()

    def test_policy_capture_switch_is_optional_bound_and_unbound_on_fault(self):
        baseline,policy0,rows0=run_delayed_fixture()
        captured,policy1,rows1=run_delayed_fixture(capture=MemorySink())
        self.assertIsNone(baseline.fault);self.assertIsNone(captured.fault)
        self.assertEqual(policy0.switch_calls,[]);self.assertEqual(policy1.switch_calls,[True,False])
        self.assertEqual(policy0.calls,policy1.calls);self.assertEqual(rows0.rows,rows1.rows)
        failed,policy2,_=run_delayed_fixture(capture=MemorySink(),fail_capture_switch=True)
        self.assertIsNone(failed.fault);self.assertEqual(policy2.calls,[0]);self.assertEqual(policy2.switch_calls,[True,False])
        self.assertEqual(failed.artifact_manifest['evidence_capture']['manifest'].status,'incomplete')
        crashed,policy3,_=run_delayed_fixture(capture=MemorySink(),fail_apply=True)
        self.assertEqual(crashed.fault['message'],'apply_batch original failure')
        self.assertEqual(policy3.switch_calls,[True,False])

    def test_actual_request_files_and_runner_evidence(self):
        snapshot,frames,arrivals=sample(self.root);port=EvidenceCaptureRecorder(self.root/'capture');add_arrivals(port,snapshot)
        base,base_policy,base_recorder=run_delayed_fixture()
        observed=[]
        def model_query(sim,context,decision):
            safe=sim.capture;request=SimpleNamespace(actor_id='p',frame=context.frame,attention_lag_frames=0)
            safe.begin_role_call('p','fixture',request,frames,arrivals)
            try:ref=safe.for_role('p','fixture').record_role_model_consumption(snapshot)
            finally:safe.end_role_call('p',context.frame)
            observed.append(ref)
            return replace(decision,policy_evidence={'model_query_status':'queried','consumed_evidence_ref':ref})
        captured,policy,recorder=run_delayed_fixture(capture=port,model_query=model_query)
        self.assertIsNone(base.fault);self.assertIsNone(captured.fault);self.assertEqual(base_policy.calls,policy.calls)
        for left,right in zip(base_recorder.rows,recorder.rows):
            self.assertEqual(left.world_frame,right.world_frame);self.assertEqual(left.issued_commands,right.issued_commands)
        ref=observed[0];self.assertIsNotNone(ref)
        role='roles/'+digest(b'p');path=self.root/'capture'/ref['relative_path'];content=path.read_bytes()
        self.assertEqual(ref['sha256'],digest(content));record=json.loads(content)
        self.assertNotIn('raw_bytes',record['image_tensor'])
        self.assertTrue(all('rgb8' not in item and 'png_bytes' not in item for item in record['images']))
        self.assertTrue(all(item['relative_path'].startswith(role+'/') for item in record['images']))
        after=json.loads((self.root/'capture'/role/'after.jsonl').read_text(encoding='utf-8').splitlines()[0])
        self.assertEqual(after['model_query_status'],'queried');self.assertEqual(after['consumed_evidence_ref'],ref)
        manifest=captured.artifact_manifest['evidence_capture']['manifest']
        paths={x['relative_path']:x for x in manifest.partitions}
        for item in record['images']+[record['image_tensor']]:
            data=(self.root/'capture'/item['relative_path']).read_bytes();entry=paths[item['relative_path']]
            self.assertEqual((entry['sha256'],entry['nbytes']),(digest(data),len(data)))
        self.assertIn(ref['relative_path'],paths)
        self.assertFalse(any(x['stage']=='sensor' for x in manifest.errors))

    def test_missing_arrival_blocks_query_reference_and_unknown_tokens_are_diagnostic(self):
        snapshot,_,_=sample(self.root)
        for name,change,register in (('arrival',snapshot,False),
            ('tokens',replace(snapshot,token_status='unknown',token_capture=None),True)):
            with self.subTest(name=name):
                port=EvidenceCaptureRecorder(self.root/name)
                if register:add_arrivals(port,change)
                ref=port.record_role_model_consumption(change)
                if name=='arrival':self.assertIsNone(ref)
                else:self.assertIsNotNone(ref)
                manifest=port.close()
                self.assertEqual(manifest.status,'incomplete')
                consumption=[x for x in manifest.partitions if x.get('kind')=='model_consumption_json']
                self.assertEqual(len(consumption),1)
                diagnostic=json.loads((self.root/name/consumption[0]['relative_path']).read_text(encoding='utf-8'))
                self.assertTrue(diagnostic['capture_gaps'])

    def test_empty_capture_and_sensor_only_cannot_claim_complete_episode(self):
        empty=EvidenceCaptureRecorder(self.root/'empty').close()
        self.assertEqual(empty.status,'incomplete')
        self.assertTrue(any(x['stage']=='episode_end' for x in empty.errors))
        snapshot,_,_=sample(self.root);port=EvidenceCaptureRecorder(self.root/'sensor-only');add_arrivals(port,snapshot)
        manifest=port.close();self.assertEqual(manifest.status,'incomplete')
        self.assertTrue(any(x['stage']=='episode_end' for x in manifest.errors))

    def test_failed_model_call_keeps_partial_diagnostic(self):
        snapshot,frames,arrivals=sample(self.root);port=EvidenceCaptureRecorder(self.root/'failed')
        safe=_SafeCapture(port);safe.begin_role_call('p','fixture',
            SimpleNamespace(actor_id='p',frame=0,attention_lag_frames=0),frames,arrivals)
        failure=replace(snapshot,status='failed',prompt=None,prompt_sha256=None,images=(),image_tensor=None,
                        resources={},generation={},token_status='unknown',token_capture=None,
                        raw_response=None,action=None,error='RuntimeError: original model failure')
        self.assertIsNone(safe.for_role('p','fixture').record_role_model_consumption(failure))
        safe.end_role_call('p',0);manifest=safe.close();self.assertEqual(manifest.status,'incomplete')
        item=next(x for x in manifest.partitions if x.get('kind')=='model_consumption_json')
        diagnostic=json.loads((self.root/'failed'/item['relative_path']).read_text(encoding='utf-8'))
        self.assertEqual((diagnostic['status'],diagnostic['error']),('failed','RuntimeError: original model failure'))

    def test_arrival_may_follow_attention_cutoff_but_not_query(self):
        snapshot,frames,_=sample(self.root)
        raw=b'\x00\x3f'*(3*448*448)
        tensor={'sha256':digest(raw),'shape':(1,3,448,448),'dtype':'bfloat16','byte_order':sys.byteorder,
                'nbytes':len(raw),'raw_bytes':raw}
        for name,available in (('late-but-causal',0),('future',1)):
            with self.subTest(name=name):
                image=replace(snapshot.images[0],available_frame=available)
                one=replace(snapshot,attention_cutoff_frame=-1,images=(image,),image_tensor=tensor)
                port=EvidenceCaptureRecorder(self.root/name);add_arrivals(port,one)
                safe=_SafeCapture(port);safe.begin_role_call('p','fixture',
                    SimpleNamespace(actor_id='p',frame=0,attention_lag_frames=1),frames[:1],{-1:available})
                ref=safe.for_role('p','fixture').record_role_model_consumption(one)
                if available==0:self.assertIsNotNone(ref)
                else:self.assertIsNone(ref)
                safe.end_role_call('p',0);safe.close()

    def test_bad_images_tensor_prompt_or_metadata_are_rejected(self):
        snapshot,_,_=sample(self.root);image=snapshot.images[0]
        altered=b'\xff'*len(image.rgb8)
        bad_image=replace(image,rgb8=altered,rgb_sha256=digest(altered))
        tensor=dict(snapshot.image_tensor);tensor['nbytes']-=1
        generation=dict(snapshot.generation);generation['do_sample']=True
        resources=dict(snapshot.resources);resources['weight_sha256_post']='e'*64
        cases=(replace(snapshot,images=(bad_image,)+snapshot.images[1:]),replace(snapshot,image_tensor=tensor),
               replace(snapshot,prompt_sha256='f'*64),replace(snapshot,generation=generation),
               replace(snapshot,resources=resources))
        for index,bad in enumerate(cases):
            with self.subTest(index=index):
                port=EvidenceCaptureRecorder(self.root/('bad'+str(index)));add_arrivals(port,snapshot)
                with self.assertRaises(ValueError):port.record_role_model_consumption(bad)
                self.assertEqual(port.close().status,'incomplete')

    def test_scoped_writer_binds_actual_request_actor_cutoff_and_images(self):
        snapshot,frames,arrivals=sample(self.root);port=EvidenceCaptureRecorder(self.root/'scope');add_arrivals(port,snapshot)
        safe=_SafeCapture(port);writer=safe.for_role('p','fixture')
        request=SimpleNamespace(actor_id='p',frame=0,attention_lag_frames=0)
        safe.begin_role_call('p','fixture',request,frames,arrivals)
        self.assertIsNone(writer.record_role_model_consumption(replace(snapshot,actor_id='other')))
        self.assertIsNotNone(writer.record_role_model_consumption(snapshot))
        self.assertIsNone(writer.record_role_model_consumption(snapshot))
        safe.end_role_call('p',0);self.assertEqual(safe.close().status,'incomplete')
        other=EvidenceCaptureRecorder(self.root/'cutoff');add_arrivals(other,snapshot);safe=_SafeCapture(other)
        safe.begin_role_call('p','fixture',replace_namespace(request,attention_lag_frames=1),frames,arrivals)
        self.assertIsNone(safe.for_role('p','fixture').record_role_model_consumption(snapshot))
        safe.end_role_call('p',0);self.assertEqual(safe.close().status,'incomplete')

    def test_queried_without_registration_and_cached_reference_are_unknown(self):
        for label,status,ref in (('forged','queried',{'relative_path':'roles/p/x','sha256':'f'*64}),
                                  ('cached','not_queried',{'relative_path':'roles/p/old','sha256':'f'*64}),
                                  ('none','not_queried',None)):
            with self.subTest(label=label):
                sink=MemorySink()
                def model_query(sim,context,decision):
                    return replace(decision,policy_evidence={'model_query_status':status,'consumed_evidence_ref':ref})
                summary,policy,_=run_delayed_fixture(capture=sink,model_query=model_query)
                after=next(x for x in sink.after if x.actor_id=='p' and x.frame==0)
                self.assertEqual(after.model_query_status,'not_queried' if label=='none' else 'unknown')
                self.assertIsNone(after.consumed_evidence_ref);self.assertIsNone(summary.fault);self.assertEqual(policy.calls,[0])

    def test_sensor_and_consumption_artifacts_are_rechecked_on_close(self):
        snapshot,_,_=sample(self.root);port=EvidenceCaptureRecorder(self.root/'tamper');add_arrivals(port,snapshot)
        role='roles/'+digest(b'p');raw_path=self.root/'tamper'/role/'raw.bin';raw_path.write_bytes(b'raw')
        port.record_sensor_available(SensorAvailabilityCapture('sensor_availability_capture.v1','fixture','p','extra',
            0,500,0,'available','rgb8',digest(b'raw'),role+'/raw.bin',None))
        ref=port.record_role_model_consumption(snapshot);self.assertIsNotNone(ref)
        record=json.loads((self.root/'tamper'/ref['relative_path']).read_text(encoding='utf-8'))
        (self.root/'tamper'/record['images'][0]['relative_path']).write_bytes(b'changed')
        raw_path.unlink();manifest=port.close()
        self.assertEqual(manifest.status,'incomplete')
        self.assertIn(role+'/raw.bin',{x['relative_path'] for x in manifest.partitions})
        self.assertGreaterEqual(sum(x['stage']=='integrity' for x in manifest.errors),2)

    def test_atomic_no_overwrite_and_io_failure_do_not_change_model_result(self):
        snapshot,frames,arrivals=sample(self.root);port=EvidenceCaptureRecorder(self.root/'io');add_arrivals(port,snapshot)
        calls=[]
        def model_query(sim,context,decision):
            safe=sim.capture;safe.begin_role_call('p','fixture',SimpleNamespace(actor_id='p',frame=0,attention_lag_frames=0),frames,arrivals)
            try:
                with patch('trajectory_game.recording.os.link',side_effect=OSError('synthetic write failure')):
                    ref=safe.for_role('p','fixture').record_role_model_consumption(snapshot)
            finally:safe.end_role_call('p',0)
            calls.append(ref)
            return replace(decision,policy_evidence={'model_query_status':'not_queried','consumed_evidence_ref':None})
        summary,policy,_=run_delayed_fixture(capture=port,model_query=model_query)
        self.assertIsNone(summary.fault);self.assertEqual(policy.calls,[0]);self.assertEqual(calls,[None])
        self.assertEqual(summary.artifact_manifest['evidence_capture']['manifest'].status,'incomplete')
        role='roles/'+digest(b'p')
        after=json.loads((self.root/'io'/role/'after.jsonl').read_text(encoding='utf-8').splitlines()[0])
        self.assertEqual(after['model_query_status'],'unknown')
        port=EvidenceCaptureRecorder(self.root/'exclusive');path='roles/'+digest(b'p')+'/a.bin'
        port._artifact(path,b'first','p','test');port._artifact(path,b'first','p','test')
        with self.assertRaises(ValueError):port._artifact(path,b'other','p','test')
        self.assertEqual((self.root/'exclusive'/path).read_bytes(),b'first');port.close()

    def test_sensor_event_uses_cached_rgb_and_actual_availability(self):
        sink=MemorySink();safe=_SafeCapture(sink);adapter=object.__new__(CarlaAdapter)
        adapter._evidence_capture=safe;adapter._evidence_episode_id='fixture';adapter._evidence_capture_errors=[]
        adapter.role_images={'p':{}};adapter.frame=3;adapter.native=503;adapter.first_native=500
        pixels=np.array([[[1,2,3],[4,5,6]]],dtype=np.uint8)
        adapter._capture_sensor('role_p',SimpleNamespace(frame=502,raw_data=b'not-rgb'),pixels=pixels)
        event=sink.sensors[0]
        self.assertEqual((event.capture_frame,event.native_frame,event.available_frame,event.encoding),(2,502,3,'rgb8'))
        self.assertEqual(event.content_sha256,digest(pixels.tobytes()))

    def test_carla_capture_keeps_model_call_and_original_exception(self):
        snapshot,frames,arrivals=sample(self.root);sink=MemorySink();safe=_SafeCapture(sink)
        class Model:
            def __init__(self,fail=False):self.calls=[];self.fail=fail
            def decide(self,request,frames,*,availability_frames=None):
                self.calls.append((tuple(frame for frame,_,_ in frames),{'availability_frames':availability_frames}))
                if self.fail:raise RuntimeError('original model failure')
                return 'unchanged action'
        adapter=object.__new__(CarlaAdapter);adapter.frame=0;adapter.first_native=500
        adapter.specs={'p':SimpleNamespace(behavior={'kind':'pure_visual_role'})}
        adapter.role_images={'p':{frame:(native,pixels) for frame,native,pixels in frames}}
        adapter.role_image_arrivals={'p':arrivals};adapter._evidence_episode_id='fixture'
        request=SimpleNamespace(actor_id='p',frame=0,attention_lag_frames=0,history_frames=5,stride_frames=1)
        baseline=Model();adapter.role_models={'p':baseline};adapter._role_capture_bound=set();adapter._evidence_capture=None
        adapter._role_availability_supported={'p'}
        self.assertEqual(adapter.pure_visual_decision(request),'unchanged action')
        enabled=Model();adapter.role_models={'p':enabled};adapter._role_capture_bound={'p'};adapter._evidence_capture=safe
        self.assertEqual(adapter.pure_visual_decision(request),'unchanged action')
        self.assertEqual(baseline.calls[0][0],enabled.calls[0][0])
        self.assertEqual(baseline.calls[0][1]['availability_frames'],arrivals)
        self.assertEqual(enabled.calls[0][1]['availability_frames'],arrivals)
        self.assertEqual(safe.role_expected,{})
        failing=Model(fail=True);adapter.role_models={'p':failing}
        with self.assertRaisesRegex(RuntimeError,'original model failure'):adapter.pure_visual_decision(request)
        self.assertEqual(len(failing.calls),1);self.assertEqual(safe.role_expected,{})

    def test_junction_and_cross_role_hardlink_are_rejected_before_write(self):
        port=EvidenceCaptureRecorder(self.root/'paths');outside=self.root/'outside';outside.mkdir()
        junction=self.root/'paths'/'evaluation'
        if os.name=='nt':
            subprocess.run(['cmd.exe','/d','/c','mklink','/J',str(junction),str(outside)],capture_output=True,check=True)
        else:os.symlink(outside,junction,target_is_directory=True)
        try:
            with self.assertRaises((OSError,ValueError)):port._write('test','evaluation/escape.jsonl','evaluation',{'x':1})
            self.assertFalse((outside/'escape.jsonl').exists())
        finally:
            if os.name=='nt':os.rmdir(junction)
            else:junction.unlink()
        p=self.root/'paths'/'roles'/digest(b'p');q=self.root/'paths'/'roles'/digest(b'q')
        p.mkdir(parents=True);q.mkdir(parents=True);(q/'private.bin').write_bytes(b'private')
        os.link(q/'private.bin',p/'alias.bin')
        with self.assertRaisesRegex(ValueError,'single-link'):port._read_owned('roles/'+digest(b'p')+'/alias.bin','roles/'+digest(b'p'))
        self.assertEqual(port.close().status,'incomplete')

    @unittest.skipUnless(os.name=='nt','Windows long path semantics')
    def test_extended_length_capture_paths(self):
        root=Path('\\\\?\\'+str(self.root))/'long';port=EvidenceCaptureRecorder(root)
        rel='roles/'+digest(b'p')+'/'+('a'*100)+'/'+('b'*100)+'/image.bin'
        port._artifact(rel,b'long','p','test')
        self.assertGreater(len(str(root/rel)),260)
        self.assertEqual(port._read_owned(rel,'roles/'+digest(b'p')),b'long')
        self.assertFalse(any(x['stage']=='integrity' for x in port.close().errors))
        target=root/rel;target.unlink();target.parent.rmdir();target.parent.parent.rmdir()


def replace_namespace(value,**changes):
    return SimpleNamespace(**dict(vars(value),**changes))


if __name__=='__main__':unittest.main()
