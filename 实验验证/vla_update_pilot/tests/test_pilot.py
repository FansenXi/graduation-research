"""Synthetic unit checks only. These tests do not execute or validate a VLA."""
import ast,json,sys,tempfile,unittest,subprocess
from pathlib import Path
import numpy as np
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from pilot_core import rollout,summarize_pairs,normalize_q99,load_manifest,file_hash
from build_training_entry import build
from compare_predictions import align

class Env:
    def __init__(self,done_at=100,error_at=None):self.done_at=done_at;self.error_at=error_at;self.n=0
    def reset(self):self.n=0
    def set_init_state(self,state):return {'raw':state}
    def step(self,action):
        self.n+=1
        if self.n==self.error_at:raise RuntimeError('render error')
        return {},0,self.n>=self.done_at,{}

class Tests(unittest.TestCase):
    def run_episode(self,env,**kwargs):
        obs={'state':np.ones(8),'full_image':np.zeros((2,2,3),dtype=np.uint8),'wrist_image':np.zeros((2,2,3),dtype=np.uint8)}
        def infer(x):x['state'][:]=9;return np.ones((8,7))
        return rollout(env,np.zeros(3),lambda _:obs,infer,lambda x:x,[0]*7,
                       max_steps=17,wait_steps=0,**kwargs),obs
    def test_action_queue_and_timeout(self):
        (r,t),_=self.run_episode(Env())
        self.assertEqual((r['status'],r['steps'],r['queries']),('failure',17,3))
    def test_success_and_input_isolation(self):
        (r,t),obs=self.run_episode(Env(done_at=3),capture=True)
        self.assertTrue(r['success']);self.assertEqual(r['queries'],1)
        np.testing.assert_equal(obs['state'],np.ones(8));np.testing.assert_equal(t['state'][0],np.ones(8))
    def test_error_not_failure(self):
        (r,_),_=self.run_episode(Env(error_at=2))
        self.assertEqual(r['status'],'error');self.assertIsNone(r['success']);self.assertIn('render error',r['error'])
    def test_invalid_prediction_is_error(self):
        r,_=rollout(Env(),[],lambda _: {},lambda _:np.full((8,7),np.nan),lambda x:x,[],wait_steps=0)
        self.assertEqual(r['status'],'error');self.assertIsNone(r['success'])
    def test_parent_failure_repairs_retained(self):
        p,c=self.rows([True,True,False,False],[True,False,True,False])
        g=summarize_pairs(p,c)['task'];self.assertEqual(g['q_loss'],.25);self.assertEqual(g['q_repair'],.25)
        self.assertEqual(g['delta_success'],0);self.assertTrue(g['complete'])
    def test_technical_errors_mark_incomplete(self):
        p,c=self.rows([True,True],[False,None]);g=summarize_pairs(p,c)['task']
        self.assertEqual(g['technical_error_pairs'],1);self.assertEqual(g['valid_pairs'],1);self.assertFalse(g['complete'])
    def test_pair_contract_rejected(self):
        p,c=self.rows([True],[False]);c[0]['initial_state_sha256']='changed'
        with self.assertRaises(ValueError):summarize_pairs(p,c)
    def test_duplicate_and_missing_rejected(self):
        p,c=self.rows([True],[False])
        with self.assertRaises(ValueError):summarize_pairs(p+p,c)
        with self.assertRaises(ValueError):summarize_pairs(p,[])
    def test_normalization_mask_and_constant_dimension(self):
        stats={'q01':[0,0,0],'q99':[2,2,2],'min':[0,0,0],'max':[2,2,0],'mask':[True,False,True]}
        y=normalize_q99([[3,.3,9]],stats)
        np.testing.assert_allclose(y,[[1,.3,0]])
    def test_manifest_rejects_duplicate_content_across_splits(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'m.json';p.write_text(json.dumps({'episodes':[
                {'id':'a','sha256':'same','split':'train','path':'a'},
                {'id':'b','sha256':'same','split':'validation','path':'b'}]}))
            with self.assertRaises(ValueError):load_manifest(p,False)
    def test_manifest_rejects_tampering(self):
        with tempfile.TemporaryDirectory() as d:
            f=Path(d)/'e.npz';f.write_bytes(b'changed');p=Path(d)/'m.json'
            p.write_text(json.dumps({'episodes':[{'id':'a','sha256':'old','split':'train','path':'e.npz'}]}))
            with self.assertRaises(ValueError):load_manifest(p)
    def test_prediction_identity_and_protocol(self):
        a={'ids':np.array(['x']),'tasks':np.array(['t']),'expert':np.array([]),'predictions':np.ones((1,8,7))}
        m={k:1 for k in ['source_sha256','input_kind','max_per_trace','execution_config','predictor_source_sha256','runtime_sha256']}
        n=dict(m);n['source_sha256']=2
        with self.assertRaises(ValueError):align((a,m),(a,n))
    def test_generated_training_step_count(self):
        # Execute the generated control-flow statements with a fake optimizer; catches off-by-one saves/steps.
        tree=ast.parse(build());fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='finetune')
        loop=next(n for n in ast.walk(fn) if isinstance(n,ast.For) and isinstance(n.target,ast.Tuple))
        boundary=next(n for n in loop.body if isinstance(n,ast.If) and any(isinstance(k,ast.Continue) for k in n.body))
        assignment=next(n for n in loop.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='gradient_step_idx' for t in n.targets))
        step=next(n for n in loop.body if isinstance(n,ast.If) and 'optimizer.step()' in ast.unparse(n))
        stop=next(n for n in loop.body if isinstance(n,ast.If) and 'Max step' in ast.unparse(n))
        from types import SimpleNamespace
        for accum in [1,3,8]:
            counts=[]
            testloop=ast.For(target=loop.target,iter=ast.parse('enumerate(range(100))',mode='eval').body,body=[boundary,assignment,
                  ast.parse('log_step = gradient_step_idx').body[0],step,stop],orelse=[])
            code=compile(ast.fix_missing_locations(ast.Module(body=[testloop],type_ignores=[])),'<training_control>','exec')
            noop=lambda:None
            env={'cfg':SimpleNamespace(grad_accumulation_steps=accum,max_steps=5),'optimizer':SimpleNamespace(step=lambda:counts.append(1),zero_grad=noop),
                 'scheduler':SimpleNamespace(step=noop),'progress':SimpleNamespace(update=noop)}
            exec(code,env);self.assertEqual(len(counts),5);self.assertEqual(env['log_step'],5)
    def test_batch_one_collator_shape(self):
        tree=ast.parse((ROOT/'pilot_data.py').read_text())
        fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='pilot_collator')
        env={};exec(compile(ast.Module(body=[fn],type_ignores=[]),'<collator>','exec'),env)
        class Base:
            def __call__(self,items):return {'proprio':np.ones((len(items),8)).squeeze()}
        collator=env['pilot_collator'](Base)()
        self.assertEqual(collator([{}])['proprio'].shape,(1,8))
        self.assertEqual(collator([{},{}])['proprio'].shape,(2,8))
    def test_zero_gate_cli_pass_and_fail(self):
        pilot=json.loads((ROOT/'pilot.json').read_text())
        tasks=np.repeat([pilot['target_task']]+pilot['old_tasks'],2)
        with tempfile.TemporaryDirectory() as d:
            d=Path(d)
            def write(name,offset,policy,receipt=None):
                p=d/(name+'.npz')
                np.savez(p,ids=np.array([str(i) for i in range(8)]),tasks=tasks,expert=np.array([]),
                   predictions=np.zeros((8,8,7))+offset,commands=np.zeros((8,8,7))+offset)
                meta={k:'synthetic' for k in ['source_sha256','execution_config','predictor_source_sha256','runtime_sha256']}
                meta.update(input_kind='history',max_per_trace=2,checkpoint_sha256=policy,
                    source_policy_sha256='parent',prediction_sha256=file_hash(p))
                if receipt:meta['training_receipt']=receipt
                p.with_suffix('.json').write_text(json.dumps(meta));return p
            parent=write('parent',0,'parent');repeat=write('repeat',0,'parent')
            receipt={'optimizer_updates':0,'parent_sha256':'parent','manifest_sha256':'manifest',
              'training_source_sha256':'source','training_helpers_sha256':'helpers','initialization':{}}
            for offset,expected in [(0,0),(.1,2)]:
                child=write('child'+str(offset),offset,'zero',receipt)
                cmd=[sys.executable,str(ROOT/'compare_predictions.py'),'--parent',str(parent),'--parent-repeat',str(repeat),
                     '--child',str(child),'--zero-gate','--atol','0.0001','--output',str(d/(str(offset)+'.json'))]
                r=subprocess.run(cmd,capture_output=True,text=True)
                self.assertEqual(r.returncode,expected,r.stderr)
    def test_summary_cli_keeps_errors(self):
        with tempfile.TemporaryDirectory() as d:
            d=Path(d);p,c=self.rows([True,False,True],[False,True,None])
            for name,rows in [('p',p),('c',c)]:
                (d/name).write_text('\n'.join(json.dumps(r) for r in rows))
            r=subprocess.run([sys.executable,str(ROOT/'summarize.py'),'--parent',str(d/'p'),'--child',str(d/'c'),
                              '--output',str(d/'summary.json')],capture_output=True,text=True)
            self.assertEqual(r.returncode,0,r.stderr)
            result=json.loads((d/'summary.json').read_text())['tasks']['task']
            self.assertEqual(result['delta_success'],0);self.assertFalse(result['complete'])
    @staticmethod
    def rows(p,c):
        def make(values):return [{'task':'task','initial_state_id':i,'seed':3,'initial_state_sha256':str(i),'execution_config_sha256':'cfg',
             'success':x,'status':'error' if x is None else ('success' if x else 'failure')} for i,x in enumerate(values)]
        return make(p),make(c)

if __name__=='__main__':unittest.main()
