"""CPU checks that optional capture preserves generate arguments and grammar masks."""
from hashlib import sha256
from pathlib import Path
import sys
import unittest

try:
    import torch
except ImportError:
    torch=None

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
sys.path[:0]=[str(BATCH),str(ROOT/'src')]
from supplement_capture import CaptureLogits, capture_generate, pixel_tensor_digest
from trajectory_game.role_model_adapter import _choice_logits_processor
from trajectory_game.role_vision_adapter import _finite_allowed


@unittest.skipIf(torch is None,'CPU torch not installed in local analysis environment')
class CaptureTests(unittest.TestCase):
    def test_bfloat16_digest_uses_exact_bits(self):
        pixels=torch.tensor([[-1.,0.,1.]],dtype=torch.bfloat16)
        raw=pixels.view(torch.int16).numpy().tobytes()
        proof=pixel_tensor_digest(pixels)
        self.assertEqual(proof['sha256'],sha256(raw).hexdigest())
        self.assertEqual(proof['shape'],[1,3])
        self.assertEqual(proof['bytes'],6)
        self.assertFalse(torch.cuda.is_initialized())

    def test_generate_wrapper_forwards_objects_and_restores_method(self):
        output=torch.tensor([[7,8,0]],dtype=torch.int64)
        class Model:
            def __init__(self):self.calls=[]
            def generate(self,*args,**kwargs):self.calls.append((args,kwargs));return output
        model=Model();records=[]
        pixels=torch.tensor([1.,2.],dtype=torch.bfloat16)
        ids=torch.tensor([[3,4]],dtype=torch.int64);mask=torch.tensor([[1,1]],dtype=torch.int64)
        plain=model.generate(pixel_values=pixels,input_ids=ids,attention_mask=mask,max_new_tokens=64,do_sample=False)
        with capture_generate(model,records):
            result=model.generate(pixel_values=pixels,input_ids=ids,attention_mask=mask,max_new_tokens=64,do_sample=False)
        self.assertIs(plain,result)
        self.assertIs(result,output)
        self.assertEqual(len(model.calls),2)
        self.assertEqual(model.calls[0][0],model.calls[1][0])
        self.assertEqual(set(model.calls[0][1]),set(model.calls[1][1]))
        for key in model.calls[0][1]:self.assertIs(model.calls[0][1][key],model.calls[1][1][key])
        self.assertIs(model.calls[1][1]['pixel_values'],pixels)
        self.assertIs(model.calls[1][1]['input_ids'],ids)
        self.assertIs(model.calls[1][1]['attention_mask'],mask)
        self.assertEqual(records[0]['input_ids'],[[3,4]])
        self.assertEqual(records[0]['attention_mask'],[[1,1]])
        self.assertEqual(records[0]['generated_token_ids'],[[7,8,0]])
        self.assertNotIn('generate',model.__dict__)
        self.assertFalse(torch.cuda.is_initialized())

    def test_generate_wrapper_restores_after_failure(self):
        class Model:
            def generate(self,**kwargs):raise RuntimeError('synthetic failure')
        model=Model();records=[]
        with self.assertRaises(RuntimeError):
            with capture_generate(model,records):
                model.generate(pixel_values=torch.tensor([1.],dtype=torch.bfloat16),
                               input_ids=torch.tensor([[1]]),attention_mask=torch.tensor([[1]]))
        self.assertNotIn('generate',model.__dict__)
        self.assertEqual(records,[])
        self.assertFalse(torch.cuda.is_initialized())

    def test_generate_wrapper_works_with_torch_module_attribute_rules(self):
        output=torch.tensor([[2,0]])
        class Module(torch.nn.Module):
            def generate(self,**kwargs):self.seen=kwargs;return output
        model=Module();records=[]
        pixels=torch.tensor([1.],dtype=torch.bfloat16);ids=torch.tensor([[1]]);mask=torch.tensor([[1]])
        with capture_generate(model,records):
            self.assertIs(model.generate(pixel_values=pixels,input_ids=ids,attention_mask=mask),output)
        self.assertNotIn('generate',model.__dict__)
        self.assertIs(model.seen['pixel_values'],pixels)
        self.assertEqual(records[0]['generated_token_ids'],[[2,0]])
        self.assertFalse(torch.cuda.is_initialized())

    def test_recording_keeps_finite_grammar_masks_identical(self):
        class Tokenizer:
            def encode(self,text,add_special_tokens=False):return {'A':[1,2],'B':[1,3]}[text]
        generation={'eos_token_id':0};tokenizer=Tokenizer();texts=['A','B']
        baseline_allowed=_finite_allowed(tokenizer,texts,generation)
        traced_allowed=_finite_allowed(tokenizer,texts,generation)
        baseline=_choice_logits_processor(baseline_allowed)
        records=[];traced=CaptureLogits(_choice_logits_processor(traced_allowed),traced_allowed,records)
        for prefix in ([99],[99,1],[99,1,2]):
            ids=torch.tensor([prefix],dtype=torch.int64)
            scores=torch.tensor([[.1,.2,.3,.4,.5,.6]])
            before=scores.clone()
            expected=baseline(ids,scores);actual=traced(ids,scores)
            self.assertTrue(torch.equal(expected,actual))
            self.assertTrue(torch.equal(scores,before))
        self.assertEqual([row['allowed_token_ids'] for row in records],[[1],[2,3],[0]])
        self.assertEqual(records[1]['input_ids'],[99,1])
        self.assertFalse(torch.cuda.is_initialized())


if __name__=='__main__':unittest.main()
