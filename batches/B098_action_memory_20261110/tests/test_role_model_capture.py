"""Model evidence observes one real call and never replaces its inputs or result."""
from collections.abc import Mapping
from dataclasses import dataclass,fields,replace
from hashlib import sha256
import io
from pathlib import Path
import sys
import tempfile
from types import ModuleType,SimpleNamespace
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'src'))
import trajectory_game.contracts as contracts
import trajectory_game.role_vision_adapter as adapter_module
from trajectory_game.role_vision_adapter import PureVisualModelAdapter,_observe_generate
from trajectory_game.role_vision import M05PureVisualDecisionRequest,_validate_m05_request
from trajectory_game.role_memory import OwnActionSnapshot

try:
    import numpy as np
    import torch
    from PIL import Image
except ImportError:
    torch=None


class TokenValues:
    def __init__(self,value):self.value=value
    def detach(self):return self
    def cpu(self):return self
    def tolist(self):return self.value


class GenerateObserverTests(unittest.TestCase):
    def test_supported_unknown_and_observer_failure_forward_once(self):
        class Model:
            def __init__(self):self.calls=[];self.output=TokenValues([[4,5]])
            def generate(self,*args,**kwargs):self.calls.append((args,kwargs));return self.output
        model=Model();ids=TokenValues([[1,2]]);mask=TokenValues([[1,1]])
        state={'calls':0,'tokens':None,'installed':False,'elapsed_ms':0.}
        with _observe_generate(model,state):
            output=model.generate(input_ids=ids,attention_mask=mask)
        self.assertIs(output,model.output);self.assertEqual(len(model.calls),1)
        self.assertIs(model.calls[0][1]['input_ids'],ids)
        self.assertEqual(state['tokens']['generated_token_ids'],((4,5),))
        self.assertNotIn('generate',model.__dict__)
        state={'calls':0,'tokens':None,'installed':False,'elapsed_ms':0.}
        with _observe_generate(model,state):self.assertIs(model.generate(ids,mask),model.output)
        self.assertIsNone(state['tokens']);self.assertEqual(len(model.calls),2)
        state={'calls':0,'tokens':None,'installed':False,'elapsed_ms':0.}
        with _observe_generate(model,state):
            self.assertIs(model.generate(input_ids=object(),attention_mask=mask),model.output)
        self.assertIsNone(state['tokens']);self.assertEqual(len(model.calls),3)

    def test_real_generate_exception_is_preserved(self):
        failure=RuntimeError('original generate failure')
        class Model:
            def generate(self,*args,**kwargs):raise failure
        model=Model();state={'calls':0,'tokens':None,'installed':False,'elapsed_ms':0.}
        with self.assertRaises(RuntimeError) as caught:
            with _observe_generate(model,state):model.generate(input_ids=object(),attention_mask=object())
        self.assertIs(caught.exception,failure);self.assertNotIn('generate',model.__dict__)

    def test_unpatchable_model_and_existing_override_are_preserved(self):
        class Locked:
            __slots__=('calls',)
            def __init__(self):self.calls=0
            def generate(self,*args,**kwargs):self.calls+=1;return 'result'
        model=Locked();state={'calls':0,'tokens':None,'installed':False,'elapsed_ms':0.}
        with _observe_generate(model,state):self.assertEqual(model.generate(1),'result')
        self.assertFalse(state['installed']);self.assertEqual(model.calls,1)
        class Override:
            pass
        model=Override();original=lambda *args,**kwargs:'original';model.generate=original
        state={'calls':0,'tokens':None,'installed':False,'elapsed_ms':0.}
        with _observe_generate(model,state):self.assertEqual(model.generate(1),'original')
        self.assertIs(model.generate,original)

    def test_partial_setter_failure_restores_original_generate(self):
        class PartialSetter:
            def __init__(self):
                object.__setattr__(self,'calls',0)
                def original(*args,**kwargs):
                    object.__setattr__(self,'calls',self.calls+1);return 'original'
                object.__setattr__(self,'generate',original)
            def __setattr__(self,name,value):
                object.__setattr__(self,name,value)
                if name=='generate':raise RuntimeError('setter failed after assignment')
        model=PartialSetter();original=model.generate
        state={'calls':0,'tokens':None,'installed':False,'elapsed_ms':0.}
        with _observe_generate(model,state):self.assertEqual(model.generate(1),'original')
        self.assertIs(model.generate,original);self.assertEqual(model.calls,1)
        self.assertFalse(state['installed']);self.assertEqual(state['calls'],0)

    def test_failed_post_chat_resource_scan_is_marked_unresolved(self):
        snapshots=[];adapter=PureVisualModelAdapter.__new__(PureVisualModelAdapter)
        adapter.actor_id='ped';adapter.cfg={'model':'fixture','revision':'rev','memory_mode':'recent','max_new_tokens':8}
        adapter.weight_sha256='b'*64;adapter.weight_sha256_post='b'*64
        adapter._evidence_capture=None;adapter._evidence_episode_id=None;adapter._capture_resources=None
        old={'code_evidence_status':'post_load_file_only','model_code_sha256':{'owner.py':'c'*64},
             'tokenizer_files_sha256':{'tokenizer.json':'d'*64},
             'unresolved_code_modules':{'model':(), 'tokenizer':()}}
        writer=SimpleNamespace(record_role_model_consumption=lambda snapshot:(snapshots.append(snapshot) or
                               {'relative_path':'roles/ped/query.json','sha256':'a'*64}))
        with patch.object(contracts,'RoleModelImageCapture',ImageCapture,create=True),\
             patch.object(contracts,'RoleModelConsumptionCapture',ConsumptionCapture,create=True),\
             patch.object(adapter_module,'_resource_snapshot',side_effect=[old,OSError('post-chat scan failed')]):
            adapter.set_evidence_capture(writer,'episode')
            adapter._capture_consumption(SimpleNamespace(frame=1,attention_lag_frames=0),[],None,'prompt',['STOP'],
                '{"action":"STOP"}','STOP',None,{'image_encoding':0.,'tensor_copy':0.,'token_observation':0.},None)
        resources=snapshots[0].resources
        self.assertEqual(resources['code_evidence_status'],'unresolved')
        self.assertIn('post_chat_enumeration_failed:OSError',resources['unresolved_code_modules']['model'])
        self.assertIsNone(resources['tokenizer_files_sha256'])
        unavailable=dict(old,code_evidence_status='unavailable');snapshots.clear()
        with patch.object(contracts,'RoleModelImageCapture',ImageCapture,create=True),\
             patch.object(contracts,'RoleModelConsumptionCapture',ConsumptionCapture,create=True),\
             patch.object(adapter_module,'_resource_snapshot',side_effect=[unavailable,OSError('post-chat scan failed')]):
            adapter.set_evidence_capture(writer,'episode')
            adapter._capture_consumption(SimpleNamespace(frame=1,attention_lag_frames=0),[],None,'prompt',['STOP'],
                '{"action":"STOP"}','STOP',None,{'image_encoding':0.,'tensor_copy':0.,'token_observation':0.},None)
        resources=snapshots[0].resources
        self.assertEqual(resources['code_evidence_status'],'unavailable')
        self.assertIn('post_chat_enumeration_failed:OSError',resources['unresolved_code_modules']['model'])


@dataclass(frozen=True)
class ImageCapture:
    sensor_id:str;capture_frame:int;native_frame:int;available_frame:int|None;width:int;height:int
    rgb8:bytes;rgb_sha256:str;png_bytes:bytes;png_sha256:str


@dataclass(frozen=True)
class ConsumptionCapture:
    schema_version:str;episode_id:str;actor_id:str;frame:int;status:str;prompt:str|None;prompt_sha256:str|None
    attention_cutoff_frame:int;images:tuple;image_tensor:object;resources:object;generation:object
    token_status:str;token_capture:object;raw_response:str|None;action:str|None;error:str|None


@unittest.skipIf(torch is None,'CPU torch, numpy and Pillow are required')
class AdapterCaptureTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.cuda=patch.object(torch.Tensor,'cuda',lambda tensor,*args,**kwargs:tensor);self.cuda.start();self.addCleanup(self.cuda.stop)
        self.sync=patch.object(torch.cuda,'synchronize',lambda:None);self.sync.start();self.addCleanup(self.sync.stop)
        for name,stub in (('RoleModelImageCapture',ImageCapture),('RoleModelConsumptionCapture',ConsumptionCapture)):
            if not hasattr(contracts,name):
                replace_class=patch.object(contracts,name,stub,create=True);replace_class.start();self.addCleanup(replace_class.stop)
        self.images=(np.arange(6*8*3,dtype=np.uint8).reshape(6,8,3),np.full((6,8,3),77,dtype=np.uint8))
        self.frames=((-5,95,self.images[0]),(0,100,self.images[1]))
        self.request=SimpleNamespace(actor_id='ped',frame=2,attention_lag_frames=1,
            candidates=(SimpleNamespace(action='PROCEED'),SimpleNamespace(action='STOP')),
            action_contract={'physics_step_s':.05},recent_choices=(),own_action_state=None,executed_action_history=())
        self.ref={'relative_path':'roles/ped/consumption/2.json','sha256':'a'*64}

    def adapter(self,name,mode='supported',fail=None):
        class Tokenizer:
            def encode(self,text,add_special_tokens=False):return [1] if 'PROCEED' in text else [2]
        class Model:
            def __init__(self):self.calls=[];self.generated=0
            def generate(self,*args,**kwargs):self.generated+=1;return torch.tensor([[3,4]],dtype=torch.int64)
            def chat(self,tokenizer,pixels,prompt,generation,**kwargs):
                self.calls.append((pixels.detach().clone(),prompt,generation,kwargs))
                ids=torch.tensor([[7,8]],dtype=torch.int64);mask=torch.tensor([[1,1]],dtype=torch.int64)
                if mode=='supported':self.generate(input_ids=ids,attention_mask=mask)
                else:self.generate(ids,mask)
                if fail is not None:raise fail
                return '{"action":"STOP"}'
        adapter=PureVisualModelAdapter.__new__(PureVisualModelAdapter)
        adapter.torch=torch;adapter.actor_id='ped';adapter.cfg={'model':'fixture','revision':'rev','memory_mode':'recent',
            'min_images':2,'max_new_tokens':8};adapter.model=Model();adapter.tokenizer=Tokenizer()
        adapter.mean=torch.tensor((.485,.456,.406),dtype=torch.bfloat16)[:,None,None]
        adapter.std=torch.tensor((.229,.224,.225),dtype=torch.bfloat16)[:,None,None]
        adapter.root=self.root/name;(adapter.root/'frames').mkdir(parents=True);(adapter.root/'decisions').mkdir()
        adapter.checkpoint_path=self.root;adapter.weight_sha256='b'*64;adapter.weight_sha256_post='b'*64
        adapter._evidence_capture=None;adapter._evidence_episode_id=None;adapter._capture_resources=None
        adapter._record=lambda *args:None
        return adapter

    def test_actual_pixels_tensor_tokens_and_outputs_match_without_capture(self):
        plain=self.adapter('plain');captured=self.adapter('captured');snapshots=[]
        writer=SimpleNamespace(record_role_model_consumption=lambda snapshot:(snapshots.append(snapshot) or self.ref))
        captured.set_evidence_capture(writer,'episode')
        first=plain.decide(self.request,self.frames)
        second=captured.decide(self.request,self.frames,availability_frames={-5:1,0:1})
        self.assertEqual((first.action,first.raw_response),(second.action,second.raw_response))
        self.assertEqual(first.evidence['prompt_sha256'],second.evidence['prompt_sha256'])
        self.assertTrue(torch.equal(plain.model.calls[0][0],captured.model.calls[0][0]))
        self.assertEqual((len(plain.model.calls),len(captured.model.calls),captured.model.generated),(1,1,1))
        snap=snapshots[0];self.assertEqual(snap.status,'completed');self.assertEqual(snap.token_status,'captured')
        self.assertEqual(snap.token_capture['input_ids'],((7,8),));self.assertEqual(snap.token_capture['generated_token_ids'],((3,4),))
        self.assertEqual(snap.images[0].available_frame,1)
        for i,image in enumerate(snap.images):
            with Image.open(io.BytesIO(image.png_bytes)) as decoded:self.assertEqual(decoded.tobytes(),self.images[i].tobytes())
            self.assertEqual(image.rgb_sha256,sha256(image.rgb8).hexdigest())
        bits=captured.model.calls[0][0].contiguous().view(torch.int16).numpy().tobytes()
        self.assertEqual(snap.image_tensor['raw_bytes'],bits)
        self.assertEqual(snap.image_tensor['sha256'],sha256(bits).hexdigest())
        self.assertEqual(second.evidence['model_query_status'],'queried')
        self.assertEqual(dict(second.evidence['consumed_evidence_ref']),self.ref)
        self.assertEqual(snap.resources['weight_evidence_status'],'pre_post_file_match')

    def test_insufficient_frames_and_write_failure_do_not_change_calls(self):
        adapter=self.adapter('failure');seen=[]
        def fail_write(snapshot):seen.append(snapshot);raise OSError('capture unavailable')
        adapter.set_evidence_capture(SimpleNamespace(record_role_model_consumption=fail_write),'episode')
        short=adapter.decide(self.request,self.frames[:1],availability_frames={-5:1})
        self.assertEqual(short.evidence['model_query_status'],'not_queried');self.assertEqual(adapter.model.calls,[])
        result=adapter.decide(self.request,self.frames)
        self.assertEqual(result.action,'STOP');self.assertEqual(result.evidence['model_query_status'],'unknown')
        self.assertIsNone(result.evidence['consumed_evidence_ref']);self.assertEqual(len(adapter.model.calls),1)
        self.assertIsNone(seen[0].images[0].available_frame)
        class BrokenReference(Mapping):
            def __getitem__(self,key):raise RuntimeError('invalid reference')
            def __iter__(self):raise RuntimeError('invalid reference')
            def __len__(self):raise RuntimeError('invalid reference')
        malformed=self.adapter('malformed')
        malformed.set_evidence_capture(SimpleNamespace(record_role_model_consumption=lambda x:BrokenReference()),'episode')
        result=malformed.decide(self.request,self.frames)
        self.assertEqual(result.action,'STOP');self.assertEqual(result.evidence['model_query_status'],'unknown')
        self.assertIsNone(result.evidence['consumed_evidence_ref']);self.assertEqual(len(malformed.model.calls),1)

    def test_unknown_generate_signature_and_original_chat_exception(self):
        unknown=self.adapter('unknown',mode='positional');snapshots=[]
        writer=SimpleNamespace(record_role_model_consumption=lambda snapshot:(snapshots.append(snapshot) or self.ref))
        unknown.set_evidence_capture(writer,'episode');result=unknown.decide(self.request,self.frames)
        self.assertEqual(result.action,'STOP');self.assertEqual(snapshots[0].token_status,'unknown')
        self.assertIsNone(snapshots[0].token_capture);self.assertEqual(unknown.model.generated,1)
        failure=RuntimeError('original chat error');bad=self.adapter('bad',fail=failure);records=[]
        bad.set_evidence_capture(SimpleNamespace(record_role_model_consumption=lambda x:records.append(x)),'episode')
        with self.assertRaises(RuntimeError) as caught:bad.decide(self.request,self.frames)
        self.assertIs(caught.exception,failure);self.assertEqual(records[0].status,'failed')
        self.assertEqual(records[0].error,'RuntimeError: original chat error');self.assertEqual(len(bad.model.calls),1)
        class UnprintableError(RuntimeError):
            def __str__(self):raise ValueError('cannot print')
        failure=UnprintableError();bad=self.adapter('unprintable',fail=failure);records=[]
        bad.set_evidence_capture(SimpleNamespace(record_role_model_consumption=lambda x:records.append(x)),'episode')
        with self.assertRaises(UnprintableError) as caught:bad.decide(self.request,self.frames)
        self.assertIs(caught.exception,failure);self.assertEqual(records[0].error,'UnprintableError')

    def test_existing_frame_file_does_not_replace_actual_image(self):
        adapter=self.adapter('stale');snapshots=[]
        Image.fromarray(np.zeros_like(self.images[1]),mode='RGB').save(adapter.root/'frames'/'000000.png')
        adapter.set_evidence_capture(SimpleNamespace(record_role_model_consumption=lambda x:(snapshots.append(x) or self.ref)),'episode')
        adapter.decide(self.request,self.frames)
        self.assertEqual(snapshots[0].images[1].rgb8,self.images[1].tobytes())
        with Image.open(adapter.root/'frames'/'000000.png') as old:self.assertNotEqual(old.tobytes(),snapshots[0].images[1].rgb8)

    def test_resource_record_includes_module_loaded_during_chat(self):
        adapter=self.adapter('lazy');snapshots=[]
        owner=self.root/'owner.py';owner.write_text('# owner\n',encoding='utf-8')
        late=self.root/'lazy.py';late.write_text('# loaded by chat\n',encoding='utf-8')
        owner_module=ModuleType('role_fixture.owner');owner_module.__file__=str(owner)
        sys.modules[owner_module.__name__]=owner_module;self.addCleanup(sys.modules.pop,owner_module.__name__,None)
        model_type=type('Model',(type(adapter.model),),{'__module__':owner_module.__name__})
        owner_module.Model=model_type;adapter.model.__class__=model_type
        real_chat=adapter.model.chat
        def chat(*args,**kwargs):
            module=ModuleType('role_fixture.lazy');module.__file__=str(late);sys.modules[module.__name__]=module
            return real_chat(*args,**kwargs)
        self.addCleanup(sys.modules.pop,'role_fixture.lazy',None);adapter.model.chat=chat
        adapter.set_evidence_capture(SimpleNamespace(record_role_model_consumption=lambda x:(snapshots.append(x) or self.ref)),'episode')
        self.assertNotIn('lazy.py',adapter._capture_resources['model_code_sha256'])
        adapter.decide(self.request,self.frames)
        self.assertEqual(snapshots[0].resources['model_code_sha256']['lazy.py'],sha256(late.read_bytes()).hexdigest())

    def m05_request(self,arm='A'):
        own=contracts.ActorState('ped',(0.,0.),(0.,0.),0.,None,())
        goal=contracts.GoalSpec('ped.goal','ped',{'center_sl_m':(1.,0.),'radius_m':.2},'final')
        candidates=(contracts.ActionCandidate('go','PROCEED',goal,1.),contracts.ActionCandidate('stop','STOP',goal,0.))
        contract={'physics_step_s':.05,'next_periodic_query_frame':22,'reaction_delay_frames_range':(3,3),
                  'control_application_lag_frames':1,'maximum_speed_mps':2.,'acceleration_limit_mps2':1.,
                  'deceleration_limit_mps2':1.,'turn_rate_limit_radps':1.}
        action_state=None if arm=='A' else OwnActionSnapshot('ped',2,.1,'WAIT','ped.0',0,0,.1,'stopped',
            'MOVE',0.,'ped.goal',1.,.2,False,None,'initialization','ped',None,None,())
        return M05PureVisualDecisionRequest('ped',2,own,goal,candidates,(),40,20,1,
                                            contract,action_state,(),arm,(),None)

    def test_m05_query_records_v2_arm_and_rejects_config_mismatch(self):
        adapter=self.adapter('m05');adapter.cfg.update(memory_mode='m05',m05_arm='A',
                                                       enabled_actions=('PROCEED','STOP'));snapshots=[]
        request=self.m05_request()
        writer=SimpleNamespace(record_role_model_consumption=lambda x:(snapshots.append(x) or self.ref))
        adapter.set_evidence_capture(writer,'episode')
        result=adapter.decide(request,self.frames,availability_frames={-5:2,0:2})
        self.assertEqual(result.action,'STOP');self.assertEqual(len(adapter.model.calls),1)
        self.assertEqual(snapshots[0].schema_version,'role_model_consumption_capture.v2')
        self.assertEqual(snapshots[0].generation['memory_mode'],'m05')
        self.assertEqual(snapshots[0].generation['m05_arm'],'A')
        self.assertEqual(snapshots[0].generation['candidate_actions'],('PROCEED','STOP'))
        self.assertIn('Your previous action records: []',snapshots[0].prompt)
        self.assertNotIn('Your current action and execution state:',snapshots[0].prompt)
        with self.assertRaises(ValueError):adapter.decide(replace(request,m05_arm='B'),self.frames)
        self.assertEqual(len(adapter.model.calls),1)

    def test_m05_invalid_request_never_reaches_chat_with_either_capture_state(self):
        request=self.m05_request('C')
        @dataclass(frozen=True)
        class ForeignRequest(M05PureVisualDecisionRequest):
            other_actor_position:tuple=(1.,2.)
        extra=ForeignRequest(**{field.name:getattr(request,field.name) for field in fields(request)})
        bad_goal=replace(request.final_goal,owner_actor_id='other')
        foreign_state=replace(request.own_action_state,actor_id='other')
        bad_contract=dict(request.action_contract,other_actor_position=(1.,2.))
        pending={'actor_id':'ped','intent_id':'ped.1','action':'STOP','proposed_frame':1,
                 'eligible_frame':3,'remaining_s':.05}
        _validate_m05_request(replace(request,own_action_state=replace(request.own_action_state,pending_intents=(pending,))))
        bad_action=replace(request.own_action_state,action='other actor position: 1,2')
        bad_pending=replace(request.own_action_state,pending_intents=(dict(pending,action='other actor position: 1,2'),))
        side_goal=contracts.GoalSpec('ped.side','ped',{'center_sl_m':(0.,1.),'radius_m':.2},'temporary')
        disabled=contracts.ActionCandidate('disabled','SIDE_LEFT',side_goal,1.)
        invalid=(replace(request,final_goal=bad_goal),replace(request,own_action_state=foreign_state),
            replace(request,own_action_state=bad_action),replace(request,own_action_state=bad_pending),
            replace(request,m05_history=({'action':'STOP','frame':2,'origin':'query'},)),
            replace(request,m05_history=({'action':'STOP','frame':1,'origin':'query','other_position':(1.,2.)},)),
            replace(request,action_contract=bad_contract),replace(request,candidates=(*request.candidates,disabled)),extra)
        for enabled in (False,True):
            adapter=self.adapter('permissions_'+str(enabled));adapter.cfg.update(
                memory_mode='m05',m05_arm='C',enabled_actions=('PROCEED','STOP'))
            snapshots=[]
            if enabled:
                adapter.set_evidence_capture(SimpleNamespace(record_role_model_consumption=lambda x:snapshots.append(x)),'episode')
            for candidate in invalid:
                with self.subTest(capture=enabled,request=candidate):
                    with self.assertRaises(ValueError):adapter.decide(candidate,self.frames)
            self.assertEqual(adapter.model.calls,[]);self.assertEqual(snapshots,[])

    def test_known_frame_arrival_is_checked_with_capture_on_and_off(self):
        for mode in ('recent','m05'):
            for enabled in (False,True):
                adapter=self.adapter('arrival_'+mode+'_'+str(enabled));snapshots=[]
                if mode=='m05':
                    adapter.cfg.update(memory_mode='m05',m05_arm='A',enabled_actions=('PROCEED','STOP'))
                    request=self.m05_request()
                else:request=self.request
                if enabled:
                    adapter.set_evidence_capture(SimpleNamespace(record_role_model_consumption=lambda x:(snapshots.append(x) or self.ref)),
                                                 'episode')
                with self.subTest(mode=mode,capture=enabled):
                    with self.assertRaises(ValueError):
                        adapter.decide(request,self.frames,availability_frames={-5:3,0:2})
                    with self.assertRaises(ValueError):
                        adapter.decide(request,self.frames,availability_frames={-5:-6,0:2})
                    self.assertEqual(adapter.model.calls,[]);self.assertEqual(snapshots,[])
                    result=adapter.decide(request,self.frames,availability_frames={-5:2,0:2})
                    self.assertEqual(result.action,'STOP');self.assertEqual(len(adapter.model.calls),1)
                    self.assertGreater(2,request.frame-request.attention_lag_frames)
                    if enabled:self.assertEqual([image.available_frame for image in snapshots[0].images],[2,2])

    def test_missing_arrival_is_unknown_and_legacy_two_argument_call_works(self):
        adapter=self.adapter('arrival_unknown');snapshots=[]
        adapter.set_evidence_capture(SimpleNamespace(record_role_model_consumption=lambda x:(snapshots.append(x) or self.ref)),
                                     'episode')
        result=adapter.decide(self.request,self.frames)
        self.assertEqual(result.action,'STOP');self.assertEqual(len(adapter.model.calls),1)
        self.assertEqual([image.available_frame for image in snapshots[0].images],[None,None])


if __name__=='__main__':unittest.main()
