"""CPU-torch checks for exact logits bits and original image preprocessing."""
from hashlib import sha256
import io
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

try:
    import torch
    import numpy as np
    from PIL import Image
except ImportError:
    torch=None

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path[:0]=[str(BATCH),str(ROOT/'src')]
from supplement_capture import capture_generate, pixel_tensor_digest
from supplement_trace import FullLogitsCapture
from supplement_trace import make_repeat_schedule
import supplement_worker
from supplement_worker import preprocess_rgb
from supplement import REPEATS
from trajectory_game.role_model_adapter import _choice_logits_processor
from trajectory_game.role_vision_adapter import _finite_allowed


@unittest.skipIf(torch is None,'CPU torch, numpy and Pillow are required')
class TraceTests(unittest.TestCase):
    def test_first_logits_keep_original_bits_and_grammar_mask(self):
        class Tokenizer:
            def encode(self,text,add_special_tokens=False):return {'A':[1,2],'B':[1,3]}[text]
        for dtype in (torch.float32,torch.float16,torch.bfloat16):
            with self.subTest(dtype=dtype):
                generation={'eos_token_id':0};tok=Tokenizer();texts=['A','B']
                baseline=_choice_logits_processor(_finite_allowed(tok,texts,generation))
                allowed=_finite_allowed(tok,texts,generation);blob=io.BytesIO();steps=[]
                traced=FullLogitsCapture(_choice_logits_processor(allowed),allowed,steps,blob)
                original=None
                for prefix in ([99],[99,1],[99,1,2]):
                    ids=torch.tensor([prefix],dtype=torch.int64)
                    scores=torch.tensor([[.1,.2,.3,.4,.5,.6]],dtype=dtype);before=scores.clone()
                    if original is None:original=scores.view(torch.uint8).numpy().tobytes()
                    self.assertTrue(torch.equal(baseline(ids,scores),traced(ids,scores)))
                    self.assertTrue(torch.equal(scores,before))
                self.assertEqual(blob.getvalue(),original)
                self.assertEqual(traced.first_logits['sha256'],sha256(original).hexdigest())
                self.assertEqual(traced.first_logits['dtype'],str(dtype))
                self.assertEqual(traced.first_logits['shape'],[1,6])
                self.assertEqual(traced.first_logits['nonfinite_counts'],{'nan':0,'positive_infinity':0,'negative_infinity':0})
                self.assertEqual([row['allowed_token_ids'] for row in steps],[[1],[2,3],[0]])
        self.assertFalse(torch.cuda.is_initialized())

    def test_nan_or_positive_infinity_fails_and_prior_negative_mask_is_counted(self):
        class Tokenizer:
            def encode(self,text,add_special_tokens=False):return {'A':[1],'B':[2]}[text]
        for bad in (float('nan'),float('inf')):
            generation={'eos_token_id':0};allowed=_finite_allowed(Tokenizer(),['A','B'],generation)
            traced=FullLogitsCapture(_choice_logits_processor(allowed),allowed,[],io.BytesIO())
            with self.assertRaises(ValueError):traced(torch.tensor([[0]]),torch.tensor([[bad,.2,.3]]))
        generation={'eos_token_id':0};allowed=_finite_allowed(Tokenizer(),['A','B'],generation)
        traced=FullLogitsCapture(_choice_logits_processor(allowed),allowed,[],io.BytesIO())
        traced(torch.tensor([[0]]),torch.tensor([[float('-inf'),.2,.3]]))
        self.assertEqual(traced.first_logits['nonfinite_counts'],{'nan':0,'positive_infinity':0,'negative_infinity':1})
        self.assertFalse(torch.cuda.is_initialized())

    def test_preprocessing_matches_original_rgb_bicubic_bfloat16_order(self):
        array=np.array([[[0,30,255],[255,50,3],[80,150,20]],[[200,0,90],[10,245,64],[12,70,180]]],dtype=np.uint8)
        with TemporaryDirectory() as directory:
            path=Path(directory)/'rgb.png';Image.fromarray(array,mode='RGB').save(path)
            mean=torch.tensor((.485,.456,.406),device='cpu',dtype=torch.bfloat16)[:,None,None]
            std=torch.tensor((.229,.224,.225),device='cpu',dtype=torch.bfloat16)[:,None,None]
            expected_array=np.asarray(Image.open(path).convert('RGB').resize((448,448),Image.Resampling.BICUBIC)).copy()
            expected=torch.from_numpy(expected_array).permute(2,0,1).to('cpu').to(torch.bfloat16)/255.
            expected=(expected-mean)/std
            actual=preprocess_rgb(path,torch,np,Image,mean,std,device='cpu')
            self.assertTrue(torch.equal(expected.view(torch.int16),actual.view(torch.int16)))
            proof=pixel_tensor_digest(actual.unsqueeze(0))
            self.assertEqual(proof['shape'],[1,3,448,448]);self.assertEqual(proof['dtype'],'bfloat16')
        self.assertFalse(torch.cuda.is_initialized())

    def test_generate_and_logits_wrappers_preserve_result_and_inputs(self):
        class Model:
            def generate(self,**kwargs):
                self.seen=kwargs
                ids=kwargs['input_ids'];scores=torch.tensor([[.1,.2,.3]])
                self.masked=kwargs['logits_processor'][0](ids,scores)
                return torch.tensor([[7,8]])
        class Tokenizer:
            def encode(self,text,add_special_tokens=False):return {'A':[1],'B':[2]}[text]
        model=Model();records=[];steps=[];blob=io.BytesIO()
        generation={'eos_token_id':0};allowed=_finite_allowed(Tokenizer(),['A','B'],generation)
        processor=FullLogitsCapture(_choice_logits_processor(allowed),allowed,steps,blob)
        pixels=torch.tensor([1.],dtype=torch.bfloat16);ids=torch.tensor([[0]]);mask=torch.tensor([[1]])
        with capture_generate(model,records):
            output=model.generate(pixel_values=pixels,input_ids=ids,attention_mask=mask,logits_processor=[processor])
        self.assertIs(model.seen['pixel_values'],pixels);self.assertIs(model.seen['input_ids'],ids)
        self.assertEqual(output.tolist(),[[7,8]]);self.assertEqual(records[0]['generated_token_ids'],[[7,8]])
        self.assertEqual(records[0]['pixel_tensor'],pixel_tensor_digest(pixels));self.assertEqual(len(blob.getvalue()),12)
        self.assertFalse(torch.cuda.is_initialized())

    def test_worker_runs_fake_cpu_backend_through_repeat_gate_and_matrix(self):
        class Tokenizer:
            def encode(self,text,add_special_tokens=False):return [1]
        class Model:
            def __init__(self):self.calls=0
            def eval(self):return self
            def cuda(self):return self
            def chat(self,tokenizer,pixels,prompt,generation,**kwargs):
                self.calls+=1
                generation['eos_token_id']=0
                ids=torch.tensor([[11,12]]);mask=torch.tensor([[1,1]])
                self.generate(pixel_values=pixels,input_ids=ids,attention_mask=mask,**generation)
                return '{ "action": "STOP" }' if variation and self.calls%2 else '{"action":"STOP"}'
            def generate(self,**kwargs):
                processor=kwargs['logits_processor'][0]
                processor(torch.empty((1,0),dtype=torch.int64),torch.tensor([[0.,4.,1.]]))
                processor(torch.tensor([[1]]),torch.tensor([[4.,0.,1.]]))
                return torch.tensor([[1,0]])
        fake_transformers=SimpleNamespace(AutoModel=SimpleNamespace(from_pretrained=lambda *a,**k:Model()),
                                           AutoTokenizer=SimpleNamespace(from_pretrained=lambda *a,**k:Tokenizer()))
        original=[]
        for process in ('A','B'):
            for round_no in range(5):
                order=list(REPEATS[round_no:]+REPEATS[:round_no])
                if process=='B':order.reverse()
                for position,key in enumerate(order):
                    original.append({'process':process,'round':round_no,'position':position,'sample_id':key,
                        'choices':['STOP'],'prompt':'synthetic','max_new_tokens':8,'hook_mode':'no_hook',
                        'actual_tokens':'not_captured','logits':'not_captured'})
        schedule=make_repeat_schedule(original,REPEATS)
        for variation in (False,True):
            with self.subTest(variation=variation),TemporaryDirectory() as directory:
                root=Path(directory);role=root/'role_input';(role/'input').mkdir(parents=True)
                (role/'preflight').mkdir();(role/'preflight/summary.json').write_text('{}')
                (root/'device').mkdir()
                image_path=role/'input/frame.png';Image.fromarray(np.zeros((2,2,3),dtype=np.uint8),mode='RGB').save(image_path)
                checkpoint=root/'revision';checkpoint.mkdir();weights=checkpoint/'model.safetensors';weights.write_bytes(b'fake weights')
                weight=sha256(weights.read_bytes()).hexdigest()
                samples={key:{'sample_id':key,'revision':'revision','weight_sha256':weight,
                              'images':[{'path':'frame.png','sha256':sha256(image_path.read_bytes()).hexdigest()}]} for key in REPEATS}
                matrix=[{'sample_id':REPEATS[0],'choices':['STOP'],'prompt':'synthetic','max_new_tokens':8} for _ in range(2)]
                real_write=supplement_worker.write_new;real_tensor=torch.tensor
                uuid='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
                def identity(process,slot):
                    return {'process':process,'container_pid':1001 if process=='A' else 1002,
                            'start_ticks':2001 if process=='A' else 2002,'started_utc':'fixture',
                            'slot_id':slot,'pid_namespace':'fixture'}
                def write_and_gate(path,value):
                    real_write(path,value)
                    if path.name=='ready.json':
                        process=value['process']
                        attribution={'status':'verified','process':process,'host_pid':3001 if process=='A' else 3002,
                                     'container_pid':value['container_pid'],'start_ticks':value['start_ticks'],'gpu_uuid':uuid}
                        real_write(root/'device'/('worker_'+process+'_attribution.json'),attribution)
                        real_write(path.parent/'gpu_verified.json',attribution)
                def cpu_tensor(*args,**kwargs):
                    if kwargs.get('device')=='cuda':kwargs['device']='cpu'
                    return real_tensor(*args,**kwargs)
                keys=('revision','weight_sha256','checkpoint_files_sha256','tokenizer_files_sha256','loaded_code_sha256',
                      'versions','python_version','torch_cuda_version','visible_device_name','preprocessing')
                environment={key:'fixture' for key in keys};small=torch.ones((3,2,2),dtype=torch.bfloat16)
                with patch.dict(sys.modules,{'transformers':fake_transformers}), \
                     patch.dict('os.environ',{'B098_GPU_LOCK_HELD':uuid}), \
                     patch.object(supplement_worker,'process_identity',side_effect=identity), \
                     patch.object(supplement_worker,'load_inputs',return_value=(role,samples,matrix,schedule)), \
                     patch.object(supplement_worker,'load_environment',side_effect=lambda *args:dict(environment)), \
                     patch.object(supplement_worker,'preprocess_rgb',return_value=small), \
                     patch.object(supplement_worker,'write_new',side_effect=write_and_gate), \
                     patch.object(torch.cuda,'device_count',return_value=1),patch.object(torch.cuda,'synchronize'), \
                     patch.object(torch,'tensor',side_effect=cpu_tensor):
                    supplement_worker.run_worker(root,'A',checkpoint,'cpu-fixture')
                    supplement_worker.run_worker(root,'B',checkpoint,'cpu-fixture')
                output=root/'process_B';rows=[json.loads(line) for line in (output/'results.jsonl').read_text().splitlines()]
                receipt=json.loads((output/'receipt.json').read_text());mode=json.loads((output/'matrix_mode.json').read_text())
                expected='no_hook' if variation else 'full_hook'
                self.assertEqual(len(rows),77);self.assertEqual(receipt['repeat_queries'],75)
                self.assertEqual(receipt['matrix_queries'],2);self.assertEqual(receipt['status'],'passed')
                self.assertEqual(mode['decision']['hook_mode'],expected)
                self.assertTrue(all(row['hook_mode']==expected for row in rows[75:]))
                self.assertTrue(all(row['matrix_repeat_evidence_sha256']['repeat_A']==mode['evidence_sha256']['repeat_A'] for row in rows[75:]))
                self.assertEqual(sum(row['hook_mode']=='full_hook' for row in rows),25+(0 if variation else 2))
                self.assertFalse(torch.cuda.is_initialized())


if __name__=='__main__':unittest.main()
