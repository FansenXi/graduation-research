from dataclasses import FrozenInstanceError, replace
import hashlib
import json
import math
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT/'src'))
from trajectory_game.contracts import (ActorState, ActuatorCommand, ClockSpec, MotionPlan, RecoveryControlReadback, RecoveryRoadFrame,
                                       RecoveryInputPort, RecoveryOwnEstimate, RecoverySensorStamp, RecoveryVehicleGeometry,
                                       ReferenceSample, SimulatorPort)
from trajectory_game.ego import build_recovery_feedback
from trajectory_game.execution import MotionExecutor


def road(axis=0., source='public_navigation'):
    values={'frame_id':'road_s_l_right_v1','origin_world_xy_m':(0.,0.),'axis_yaw_world_rad':axis,
            'origin_error_bound_m':.1,'axis_yaw_error_bound_rad':.01,'source':source}
    digest=hashlib.sha256(json.dumps(values,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()).hexdigest()
    return RecoveryRoadFrame(**values,reference_sha256=digest,evidence_sha256='b'*64)


def estimate(frame=42, source='onboard_estimate', speed=.5, road_frame=None):
    road_frame = road_frame or road()
    stamps = tuple(RecoverySensorStamp(name, frame, frame, 'a'*64) for name in ('gps', 'imu', 'speed'))
    return RecoveryOwnEstimate(actor_id='ego', frame=frame, available_frame=frame, source=source, road_frame_sha256=road_frame.reference_sha256,
        position_sl_m=[10., 0.], velocity_sl_mps=[speed, 0.], velocity_world_xyz_mps=[speed,0.,0.], bounds_sl_m=[8., 12., -1., 1.],
        position_error_bound_m=.1, speed_mps=speed, speed_error_bound_mps=.02, velocity_error_bound_mps=.02, heading_rad=0.,
        world_from_body_4x4=[1.,0.,0.,10., 0.,1.,0.,0., 0.,0.,1.,0., 0.,0.,0.,1.],
        orientation_error_bound_rad=.02, sensor_stamps=stamps)


def geometry(source='vehicle_specification', **overrides):
    values={'actor_id':'ego','geometry_id':'vehicle-a',
            'body_from_box_4x4':(1.,0.,0.,0., 0.,1.,0.,0., 0.,0.,1.,0., 0.,0.,0.,1.),
            'half_extents_xyz_m':(1.7,.7,.8),'geometry_error_bound_m':.02,'source':source}
    values.update(overrides)
    digest=hashlib.sha256(json.dumps(values,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()).hexdigest()
    return RecoveryVehicleGeometry(**values,geometry_sha256=digest,validation_evidence_sha256='c'*64)


def readback(frame=42):
    return RecoveryControlReadback('ego', frame, frame, f'ego.control.{frame-1}', .2, 0., .1, False, False, False, 1,
                                   'adapter_pending_attribution')


def command(frame=42):
    return ActuatorCommand('ego',f'ego.control.{frame-1}',None,None,frame-1,frame,frame,'vehicle',
                           {'throttle':.2,'brake':0.,'steer':.1,'hand_brake':False,'reverse':False,'manual_gear_shift':False,'gear':0})


_DEFAULT = object()
def build(own, control, *, expected_source='onboard_estimate', previous_command=_DEFAULT, road_frame=None, vehicle_geometry=_DEFAULT):
    if previous_command is _DEFAULT:
        previous_command = None if own.frame == 0 else command(own.frame)
    if vehicle_geometry is _DEFAULT:
        vehicle_geometry = geometry()
    return build_recovery_feedback(own, control, expected_source=expected_source,
                                   previous_command=previous_command, road_frame=road_frame or road(), vehicle_geometry=vehicle_geometry)


class RecoveryContractTests(unittest.TestCase):
    def test_feedback_uses_only_estimate_and_control(self):
        own = estimate()
        feedback = build(own, readback())
        self.assertIsInstance(feedback.own_state, ActorState)
        self.assertEqual(feedback.own_state.position_sl_m, (10., 0.))
        self.assertEqual(feedback.own_state.velocity_sl_m, (.5, 0.))
        self.assertEqual(feedback.own_state.box_vertices_sl_m, ((8.,-1.),(12.,-1.),(12.,1.),(8.,1.)))
        self.assertEqual(feedback.applied_command_id, 'ego.control.41')
        self.assertEqual(dict(feedback.control_readback), {'throttle':.2, 'brake':0., 'steer':.1, 'hand_brake':False,
                                                          'reverse':False, 'manual_gear_shift':False, 'gear':1})
        self.assertIsInstance(own.position_sl_m, tuple)
        with self.assertRaises(FrozenInstanceError):
            own.frame = 43

    def test_source_actor_and_frame_are_enforced(self):
        own, control = estimate(), readback()
        cases = [(replace(own, source='simulator_own_diagnostic'), control, 'onboard_estimate'),
                 (replace(own, actor_id='other'), control, 'onboard_estimate'),
                 (replace(own, available_frame=43), control, 'onboard_estimate'),
                 (own, replace(control, frame=42.0), 'onboard_estimate'),
                 (own, replace(control, applied_frame=41), 'onboard_estimate'),
                 (own, replace(control, actor_id='other'), 'onboard_estimate')]
        for item, read, source in cases:
            with self.subTest(item=item, read=read), self.assertRaises(ValueError):
                build(item, read, expected_source=source)
        diagnostic = replace(own, source='simulator_own_diagnostic', sensor_stamps=())
        self.assertEqual(build(diagnostic, control, expected_source='simulator_own_diagnostic').own_state.position_sl_m, (10., 0.))

    def test_missing_sensor_invalid_geometry_and_nan_fail_closed(self):
        own, control = estimate(), readback()
        bad = [replace(own, sensor_stamps=own.sensor_stamps[:2]),
               replace(own, sensor_stamps=tuple(replace(s, capture_frame=39) if s.sensor_id=='gps' else s for s in own.sensor_stamps)),
               replace(own, position_sl_m=None), replace(own, position_error_bound_m=math.nan),
               replace(own, bounds_sl_m=[8., 8., -1., 1.]), replace(own, world_from_body_4x4=[0.]*16)]
        for item in bad:
            with self.subTest(item=item), self.assertRaises(ValueError):
                build(item, control)

    def test_initial_readback_requires_complete_absence(self):
        own = estimate(frame=0)
        empty = RecoveryControlReadback('ego',0,None,None,None,None,None,None,None,None,None,None)
        self.assertEqual(dict(build(own, empty).control_readback), {})
        with self.assertRaises(ValueError):
            build(own, replace(empty, brake=1.))
        with self.assertRaises(ValueError):
            build(estimate(frame=1), replace(empty, frame=1))

    def test_wrong_command_id_late_or_changed_readback_rejected(self):
        own, control, previous = estimate(), readback(), command()
        for bad_control, bad_previous in [(replace(control, command_id='wrong'), previous),
                                          (replace(control, applied_frame=43), previous),
                                          (replace(control, throttle=.8), previous),
                                          (control, replace(previous, issued_frame=40)), (control, None)]:
            with self.subTest(control=bad_control, previous=bad_previous), self.assertRaises(ValueError):
                build(own, bad_control, previous_command=bad_previous)

    def test_vehicle_geometry_prevents_displaced_or_unverified_shape(self):
        own, control, spec = estimate(), readback(), geometry()
        invalid = [
            (replace(own,bounds_sl_m=(100.,104.,100.,102.)), spec),
            (own, None),
            (own, replace(spec,actor_id='other')),
            (own, replace(spec,geometry_error_bound_m=None)),
            (own, replace(spec,geometry_sha256='f'*64)),
            (own, replace(spec,validation_evidence_sha256=None)),
            (own, geometry(source='simulator_own_geometry_diagnostic')),
            (own, geometry(body_from_box_4x4=(-1.,0.,0.,0.,0.,1.,0.,0.,0.,0.,1.,0.,0.,0.,0.,1.))),
            (replace(own,orientation_error_bound_rad=None), spec),
        ]
        for estimate_value, shape in invalid:
            with self.subTest(own=estimate_value, geometry=shape), self.assertRaises(ValueError):
                build(estimate_value, control, vehicle_geometry=shape)
        offset = geometry(body_from_box_4x4=(1.,0.,0.,.5,0.,1.,0.,0.,0.,0.,1.,0.,0.,0.,0.,1.))
        shifted = replace(own,bounds_sl_m=(7.,13.,-2.,2.))
        self.assertEqual(build(shifted,control,vehicle_geometry=offset).own_state.box_vertices_sl_m,
                         ((7.,-2.),(13.,-2.),(13.,2.),(7.,2.)))

    def test_three_dimensional_grade_roll_and_velocity_consistency(self):
        pitch, roll = math.radians(10), math.radians(20)
        cp, sp, cr, sr = math.cos(pitch), math.sin(pitch), math.cos(roll), math.sin(roll)
        pose = (cp,sp*sr,sp*cr,10., 0.,cr,-sr,0., -sp,cp*sr,cp*cr,0., 0.,0.,0.,1.)
        world_velocity = (1.5*cp+.6*sp*sr,.6*cr,-1.5*sp+.6*cp*sr)
        own = replace(estimate(),world_from_body_4x4=pose,velocity_world_xyz_mps=world_velocity,
                      velocity_sl_mps=world_velocity[:2],speed_mps=1.5,bounds_sl_m=(7.,13.,-2.,2.))
        self.assertEqual(build(own,readback()).own_state.velocity_sl_m, world_velocity[:2])
        for bad in (replace(own,velocity_world_xyz_mps=None), replace(own,velocity_sl_mps=(0.,0.)),
                    replace(own,velocity_world_xyz_mps=(0.,0.,0.),velocity_sl_mps=(0.,0.),speed_mps=5.),
                    replace(own,orientation_error_bound_rad=None)):
            with self.subTest(own=bad), self.assertRaises(ValueError):
                build(bad,readback())

    def test_physical_gear_and_mode_match_previous_command(self):
        own, control, previous = estimate(), readback(), command()
        self.assertEqual(previous.control_values['gear'],0)
        self.assertEqual(build(own,control,previous_command=previous).control_readback['gear'],1)
        for value in (replace(control,gear=0), replace(control,gear=-1), replace(control,gear=None),
                      replace(control,manual_gear_shift=None), replace(control,reverse=True),
                      replace(control,hand_brake=True), replace(control,command_id_origin='unknown'),
                      replace(control,command_id_origin=None)):
            with self.subTest(control=value), self.assertRaises(ValueError):
                build(own,value,previous_command=previous)
        for key, value in (('gear',-1),('reverse',True),('hand_brake',True),('manual_gear_shift',True)):
            altered = dict(previous.control_values)
            altered[key] = value
            with self.subTest(field=key), self.assertRaises(ValueError):
                build(own,control,previous_command=replace(previous,control_values=altered))
        manual_values = dict(previous.control_values,manual_gear_shift=True,gear=2)
        manual_command = replace(previous,control_values=manual_values)
        manual_readback = replace(control,manual_gear_shift=True,gear=2)
        self.assertEqual(build(own,manual_readback,previous_command=manual_command).control_readback['gear'],2)
        with self.assertRaises(ValueError):
            build(own,replace(manual_readback,gear=1),previous_command=manual_command)
        both_values = dict(previous.control_values,throttle=.2,brake=.3)
        both_control = replace(control,throttle=.2,brake=.3)
        self.assertEqual(build(own,both_control,previous_command=replace(previous,control_values=both_values)).control_readback['brake'],.3)

    def test_speed_projection_retains_sideways_motion(self):
        own = replace(estimate(speed=1.), velocity_sl_mps=(1.,1.), velocity_world_xyz_mps=(1.,1.,0.))
        self.assertEqual(build(own, readback()).own_state.velocity_sl_m, (1.,1.))
        with self.assertRaises(ValueError):
            build(replace(own, speed_mps=4.), readback())
        with self.assertRaises(ValueError):
            build(replace(own, velocity_error_bound_mps=None), readback())
        with self.assertRaises(ValueError):
            build(replace(own, speed_mps=5., velocity_sl_mps=(0.,0.)), readback())

    def test_rotated_road_and_reflected_pose(self):
        reference=road(axis=math.pi/2)
        own=estimate(speed=1.,road_frame=reference)
        own=replace(own, world_from_body_4x4=(0.,-1.,0.,0., 1.,0.,0.,10., 0.,0.,1.,0., 0.,0.,0.,1.),
                    velocity_world_xyz_mps=(0.,1.,0.))
        self.assertEqual(build(own,readback(),road_frame=reference).own_state.position_sl_m,(10.,0.))
        with self.assertRaises(ValueError):
            build(replace(own,heading_rad=math.pi/2),readback(),road_frame=reference)
        reflected=replace(estimate(),world_from_body_4x4=(-1.,0.,0.,10., 0.,1.,0.,0., 0.,0.,1.,0., 0.,0.,0.,1.))
        with self.assertRaises(ValueError):
            build(reflected,readback())
        with self.assertRaises(ValueError):
            build(estimate(),readback(),road_frame=replace(road(),axis_yaw_world_rad=.1))
        diagnostic_road=road(source='simulator_geometry_diagnostic')
        with self.assertRaises(ValueError):
            build(estimate(road_frame=diagnostic_road),readback(),road_frame=diagnostic_road)

    def test_actual_pi_uses_estimated_speed(self):
        clock = ClockSpec()
        actor = SimpleNamespace(actor_id='ego', kind='vehicle', initial_state=SimpleNamespace(body_heading_rad=0.),
            motion=SimpleNamespace(max_speed_mps=10.), executor={'kind':'vehicle_pi', 'throttle_gain':.5,
                'brake_gain':.5, 'integral_gain':0., 'integral_limit':2., 'maximum_throttle':1.,
                'maximum_brake':1., 'stop_hold_target_limit_mps':.1, 'stop_hold_brake':1.})
        sample = ReferenceSample(43, (11., 0.), 1.5, 0.)
        plan = MotionPlan('ego','plan','intent','road_s_l_right_v1',42,43,43,'MOVE',(sample,))
        outputs=[]
        for speed in (.5, 1.5):
            executor = MotionExecutor(clock)
            executor.reset(actor)
            feedback = build(estimate(speed=speed), readback())
            outputs.append(executor.command(plan, feedback, 42).control_values['throttle'])
        self.assertEqual(outputs, [.5, 0.])

    def test_pi_scalar_speed_override_keeps_legacy_default(self):
        clock=ClockSpec()
        actor=SimpleNamespace(actor_id='ego',kind='vehicle',initial_state=SimpleNamespace(body_heading_rad=0.),
            motion=SimpleNamespace(max_speed_mps=10.),executor={'kind':'vehicle_pi','throttle_gain':.5,'brake_gain':.5,
                'integral_gain':0.,'integral_limit':2.,'maximum_throttle':1.,'maximum_brake':1.,
                'stop_hold_target_limit_mps':.1,'stop_hold_brake':1.})
        plan=MotionPlan('ego','plan','intent','road_s_l_right_v1',42,43,43,'MOVE',(ReferenceSample(43,(11.,0.),1.5,0.),))
        own=replace(estimate(speed=1.),velocity_sl_mps=(1.,1.),velocity_world_xyz_mps=(1.,1.,0.))
        feedback=build(own,readback())
        old,new=MotionExecutor(clock),MotionExecutor(clock)
        old.reset(actor);new.reset(actor)
        legacy=old.command(plan,feedback,42).control_values['throttle']
        result=new.command(plan,feedback,42,measured_speed_mps=own.speed_mps)
        self.assertAlmostEqual(legacy,.5*(1.5-math.sqrt(2)))
        self.assertAlmostEqual(result.control_values['throttle'],.25)
        self.assertEqual(result.saturation['measured_speed_mps'],1.)
        with self.assertRaises(ValueError):
            new.command(plan,feedback,42,measured_speed_mps=math.nan)

    def test_legacy_simulator_port_has_no_recovery_requirement(self):
        class Legacy:
            def reset(self, scene): pass
            def apply_batch(self, commands): pass
            def tick(self): pass
            def close(self): pass
        legacy = Legacy()
        self.assertIsInstance(legacy, SimulatorPort)
        self.assertNotIsInstance(legacy, RecoveryInputPort)


if __name__ == '__main__':
    unittest.main()
