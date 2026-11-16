"""Optional synthetic evidence must not reject multiple native providers."""
from dataclasses import replace
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from test_capture_timing_fixture import run_delayed_fixture
from test_causal_capture import MemorySink
from trajectory_game.ego import SimLingoEgoProvider
from trajectory_game.runtime import EpisodeRunner


def run_with_providers(*,expose_recovery_port,provider_count=2,fault=None):
    original=EpisodeRunner.run;calls=[];hooks=[]
    def configure(runner,spec,components):
        def model(actor_id,frame):
            calls.append((actor_id,frame))
            return ({'throttle':.2,'brake':0.,'steer':.1,'hand_brake':False,
                     'reverse':False,'manual_gear_shift':False,'gear':0},{})
        for key,item in list(components.participants.items())[:provider_count]:
            task=SimpleNamespace(**dict(vars(item.spec.task),runout_s_m=100.))
            actor=SimpleNamespace(**dict(vars(item.spec),task=task,
                                   behavior={'kind':'simlingo_native','native_start_frame':0}))
            provider=SimLingoEgoProvider(spec.clock,model);provider.actor=actor
            item.spec=actor;item.ego=provider
        simulator=components.simulator;initial=simulator.world()
        def world():
            feedback={key:replace(value,frame=simulator.frame,
                applied_command_id=simulator.commands[key].command_id if key in simulator.commands else None,
                control_readback=simulator.commands[key].control_values if key in simulator.commands else {})
                for key,value in initial.feedback.items()}
            return replace(initial,frame=simulator.frame,native_frame=500+simulator.frame,
                           time_ns=simulator.frame*spec.clock.physics_step_ns,feedback=feedback)
        simulator.world=world
        if expose_recovery_port:
            def bind(*args):hooks.append(('bind',args))
            def bindings():
                hooks.append(('bindings',))
                if fault=='bindings':raise RuntimeError('synthetic bindings failure')
                if fault=='invalid_bindings':return ()
                return tuple((key,index+1) for index,key in enumerate(components.participants))
            def batch(*args):
                hooks.append(('batch',args))
                if fault=='prepare':raise RuntimeError('synthetic batch preparation failure')
            simulator._bind_recovery_control=bind;simulator.recovery_actor_bindings=bindings
            simulator.prepare_recovery_batch=batch
            if fault in ('_bind_recovery_control','recovery_actor_bindings','prepare_recovery_batch'):
                class FaultyPortDiscovery:
                    def __getattr__(self,name):
                        if name==fault:raise RuntimeError('synthetic discovery failure: '+name)
                        return getattr(simulator,name)
                components.simulator=FaultyPortDiscovery()
        return original(runner,spec,components)
    sink=MemorySink()
    with patch.object(EpisodeRunner,'run',configure):
        summary,policy,recorder=run_delayed_fixture(capture=sink)
    return summary,policy,recorder,calls,hooks


class NativeMultipleProvidersTests(unittest.TestCase):
    def test_optional_single_actor_evidence_does_not_change_native_execution(self):
        baseline,policy0,recorder0,calls0,_=run_with_providers(expose_recovery_port=False)
        actual,policy1,recorder1,calls1,hooks=run_with_providers(expose_recovery_port=True)
        self.assertIsNone(baseline.fault);self.assertIsNone(actual.fault)
        self.assertEqual(policy0.calls,policy1.calls)
        self.assertEqual(calls0,calls1);self.assertEqual(recorder0.rows,recorder1.rows)
        self.assertEqual(hooks,[])
        errors=actual.artifact_manifest['evidence_capture']['errors']
        self.assertTrue(any(item['stage']=='bind_recovery_control' and 'multiple providers' in item['message']
                            for item in errors))
        self.assertEqual(actual.artifact_manifest['evidence_capture']['manifest'].status,'incomplete')

    def test_optional_port_discovery_failures_do_not_change_native_execution(self):
        baseline,policy0,recorder0,calls0,_=run_with_providers(expose_recovery_port=False,provider_count=1)
        self.assertIsNone(baseline.fault)
        for name in ('_bind_recovery_control','recovery_actor_bindings','prepare_recovery_batch'):
            with self.subTest(name=name):
                actual,policy1,recorder1,calls1,_=run_with_providers(expose_recovery_port=True,provider_count=1,fault=name)
                self.assertIsNone(actual.fault);self.assertEqual(policy0.calls,policy1.calls)
                self.assertEqual(calls0,calls1);self.assertEqual(recorder0.rows,recorder1.rows)
                errors=actual.artifact_manifest['evidence_capture']['errors']
                self.assertTrue(any(item['stage']=='recovery_port_discovery' and 'RuntimeError' in item['message']
                                    and name in item['message'] for item in errors))

    def test_optional_binding_and_batch_failures_are_reported_without_control_changes(self):
        baseline,policy0,recorder0,calls0,_=run_with_providers(expose_recovery_port=False,provider_count=1)
        for fault,stage in (('bindings','recovery_actor_bindings'),('invalid_bindings','recovery_actor_bindings'),
                            ('prepare','prepare_recovery_batch')):
            with self.subTest(fault=fault):
                actual,policy1,recorder1,calls1,_=run_with_providers(expose_recovery_port=True,provider_count=1,fault=fault)
                self.assertIsNone(actual.fault);self.assertEqual(policy0.calls,policy1.calls)
                self.assertEqual(calls0,calls1);self.assertEqual(recorder0.rows,recorder1.rows)
                errors=actual.artifact_manifest['evidence_capture']['errors']
                self.assertTrue(any(item['stage']==stage for item in errors))


if __name__=='__main__':unittest.main()
