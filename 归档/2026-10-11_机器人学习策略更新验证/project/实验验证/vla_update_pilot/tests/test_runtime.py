"""CPU-only checks for bounded LIBERO resets and diagnostic signal handling."""
import importlib.util
import os
from pathlib import Path
import selectors
import signal
import subprocess
import sys
import unittest
from types import SimpleNamespace

PILOT_ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(PILOT_ROOT))
from pilot_core import rollout
from runtime import BoundedResetEnv,LiberoRuntimeFacade,LIBERO_RESET_MAX_ATTEMPTS

class RandomizationError(Exception):
    pass

class UnderlyingEnv:
    def __init__(self, outcomes):
        self.outcomes=iter(outcomes)
        self.reset_calls=0

    def reset(self):
        self.reset_calls+=1
        outcome=next(self.outcomes)
        if isinstance(outcome,BaseException):raise outcome
        return outcome

class OuterEnv:
    def __init__(self, underlying):
        self.env=underlying
        self.seeds=[]

    def reset(self):
        raise AssertionError('Unbounded upstream wrapper must not be called')

    def seed(self, value):
        self.seeds.append(value)

class RuntimeTests(unittest.TestCase):
    def test_normal_reset_returns_original_observation(self):
        observation={'state':object()}
        inner=UnderlyingEnv([observation])
        env=BoundedResetEnv(OuterEnv(inner),RandomizationError)
        self.assertIs(env.reset(),observation)
        self.assertEqual(inner.reset_calls,1)

    def test_randomization_error_retries_then_succeeds(self):
        observation={'state':object()}
        inner=UnderlyingEnv([RandomizationError('placement'),RandomizationError('placement'),observation])
        env=BoundedResetEnv(OuterEnv(inner),RandomizationError)
        self.assertIs(env.reset(),observation)
        self.assertEqual(inner.reset_calls,3)

    def test_exhaustion_is_a_technical_error_with_exact_bound(self):
        last=RandomizationError('cannot place objects')
        inner=UnderlyingEnv([last]*LIBERO_RESET_MAX_ATTEMPTS)
        env=BoundedResetEnv(OuterEnv(inner),RandomizationError)
        with self.assertRaisesRegex(RuntimeError,'exhausted 32') as caught:
            env.reset()
        self.assertIs(caught.exception.__cause__,last)
        self.assertEqual(inner.reset_calls,32)
        inner=UnderlyingEnv([last]*LIBERO_RESET_MAX_ATTEMPTS)
        row,_=rollout(BoundedResetEnv(OuterEnv(inner),RandomizationError),[],
                      lambda _:self.fail('Inference must not start'),None,None,[],wait_steps=0)
        self.assertEqual(row['status'],'error')
        self.assertIsNone(row['success'])
        self.assertEqual(row['queries'],0)
        self.assertIn('cannot place objects',row['error'])

    def test_other_exception_propagates_without_retry(self):
        original=ValueError('invalid simulator state')
        inner=UnderlyingEnv([original])
        with self.assertRaises(ValueError) as caught:
            BoundedResetEnv(OuterEnv(inner),RandomizationError).reset()
        self.assertIs(caught.exception,original)
        self.assertEqual(inner.reset_calls,1)

    def test_facade_delegates_without_global_monkeypatch(self):
        outer=OuterEnv(UnderlyingEnv([{'state':1}]))
        calls=[]
        def factory(*args,**kwargs):
            calls.append((args,kwargs))
            return outer,'task language'
        upstream=SimpleNamespace(get_libero_env=factory,TASK_MAX_STEPS={'goal':300})
        first=LiberoRuntimeFacade(upstream,RandomizationError)
        second=LiberoRuntimeFacade(upstream,RandomizationError)
        env,language=first.get_libero_env('task','openvla',256)
        env.seed(0)
        self.assertEqual(outer.seeds,[0])
        self.assertIs(env.env,outer.env)
        self.assertEqual(language,'task language')
        self.assertEqual(calls,[(('task','openvla',256),{})])
        self.assertIs(upstream.get_libero_env,factory)
        self.assertIs(second._upstream.get_libero_env,factory)
        self.assertIs(first.TASK_MAX_STEPS,upstream.TASK_MAX_STEPS)

    @unittest.skipUnless(hasattr(signal,'SIGUSR1'),'Requires POSIX diagnostic signal')
    def test_parent_launcher_signal_dumps_stack_without_exiting(self):
        launcher=Path(os.environ.get('PILOT_PARENT_LAUNCHER',
            str(PILOT_ROOT.parents[1]/'work/remote_setup/run_parent_when_ready.py')))
        if not launcher.is_file():
            self.skipTest('Operational parent launcher is not distributed with the pilot package')
        code=("import importlib.util,time; "
              f"s=importlib.util.spec_from_file_location('parent_launcher',{str(launcher)!r}); "
              "m=importlib.util.module_from_spec(s); s.loader.exec_module(m); "
              "m.enable_stack_dumps(); print('READY',flush=True); time.sleep(30)")
        process=subprocess.Popen([sys.executable,'-c',code],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout,selectors.EVENT_READ)
                self.assertTrue(selector.select(timeout=5),'Diagnostic child did not become ready')
                self.assertEqual(process.stdout.readline().strip(),'READY')
            process.send_signal(signal.SIGUSR1)
            with selectors.DefaultSelector() as selector:
                selector.register(process.stderr,selectors.EVENT_READ)
                self.assertTrue(selector.select(timeout=5),'No diagnostic stack output')
            self.assertIsNone(process.poll(),'SIGUSR1 must leave the experiment running')
        finally:
            if process.poll() is None:process.terminate()
            stdout,stderr=process.communicate(timeout=5)
        self.assertIn('File "<string>"',stderr)

if __name__=='__main__':unittest.main()
