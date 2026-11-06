"""Behavioral and temporal checks using independent fixtures and actual execution."""
from pathlib import Path
from dataclasses import replace
import importlib.util,json,math,random,sys,tempfile,unittest
ROOT=Path(__file__).resolve().parents[3];sys.path.insert(0,str(ROOT/'src'))
from trajectory_game.contracts import *
from trajectory_game.configuration import load_run_spec,assemble
from trajectory_game.scenario import rectangle_vertices,clearance_m,overlap_area_m2,inside_goal
from trajectory_game.randomness import KeyedRandom
from trajectory_game.observation import ObservationBuilder,FeatureEncoder
from trajectory_game.belief import BeliefTracker
from trajectory_game.scheduler import IntentScheduler
from trajectory_game.motion import MotionGenerator,preview_candidate,speed_plan
from trajectory_game.execution import MotionExecutor
from trajectory_game.response import ResponseModel
from trajectory_game.behavior import BeliefPolicy
from trajectory_game.evaluation import TaskEvaluator
from trajectory_game.point_simulator import PointSimulator
from trajectory_game.runtime import EpisodeRunner

SPEC=load_run_spec(ROOT/'batches/B045_modular_mvp_20261102/configs/point_rule_pilot.json')
EGO,PED=SPEC.scene.actors;CLOCK=SPEC.clock

def state(actor,position=None,velocity=None):
    position=position or actor.initial_state.position_sl_m;velocity=velocity if velocity is not None else actor.initial_state.velocity_sl_m
    speed=math.hypot(*velocity);heading=math.atan2(velocity[1],velocity[0]) if speed>=actor.motion.motion_heading_min_speed_mps else None
    return ActorState(actor.actor_id,position,velocity,actor.initial_state.body_heading_rad,heading,rectangle_vertices(position,actor.point_half_extent_m,actor.initial_state.body_heading_rad))

def observation(own,other=None,frame=0,history=()):
    others=() if other is None else (ObservedActor(other.actor_id,other.position_sl_m,other.velocity_sl_m,other.body_heading_rad,other.motion_heading_rad,other.box_vertices_sl_m,frame,frame,True,{}),)
    return Observation(own.actor_id,f'{own.actor_id}.obs.{frame}',frame,frame,own,others,SPEC.scene.public_geometry,history)

def context(actor=PED,position=None,velocity=None,other=None,frame=0,belief=None,active=None,plan=None,preferences=None):
    own=state(actor,position,velocity);obs=observation(own,other,frame)
    belief=belief or BeliefState(actor.actor_id,{'CRUISE':1.,'YIELD':0.,'RESUME':0.},frame,frame,obs.observation_id,'fixture',{})
    return DecisionContext(actor.actor_id,frame,obs,None,belief,TaskView(actor.actor_id,actor.task.final_goal,actor.task.temporary_goals),preferences or actor.preferences,ExecutionFeedback(actor.actor_id,frame,own),active,plan)

def policy(actor=PED):
    model=ResponseModel(CLOCK,actor.response,actor.reaction_delay);p=BeliefPolicy(CLOCK);p.reset(actor,KeyedRandom(1841),model);return p

class Checks(unittest.TestCase):
    def test_feature_window_and_future_invariance(self):
        samples=[]
        for frame in range(0,21,2):
            own=state(PED,(2*frame*.05,4.6),(2.,0.));samples.append(ObservationSample(str(frame),frame,frame,own,()))
        obs=observation(samples[-1].own_state,frame=20,history=tuple(samples));encoder=FeatureEncoder(CLOCK)
        features=encoder.encode(obs,PED.feature_spec)
        self.assertAlmostEqual(features.values['speed_fit_past_1s'],2.)
        future=ObservationSample('future',22,22,state(PED,(1e9,1e9),(9.,9.)),())
        self.assertEqual(features,encoder.encode(replace(obs,history=obs.history+(future,)),PED.feature_spec))
        incomplete=encoder.encode(replace(obs,history=obs.history[1:]),PED.feature_spec)
        self.assertFalse(incomplete.valid_mask['speed_fit_past_1s']);self.assertIsNone(incomplete.values['speed_fit_past_1s'])

    def test_clock_change_preserves_physical_feature_units(self):
        clock=replace(CLOCK,physics_step_ns=25000000,observation_period_frames=4);feature=replace(PED.feature_spec,fit_window_frames=40)
        samples=tuple(ObservationSample(str(f),f,f,state(PED,(2*f*.025,0.),(2.,0.)),()) for f in range(0,41,4))
        result=FeatureEncoder(clock).encode(observation(samples[-1].own_state,frame=40,history=samples),feature)
        self.assertAlmostEqual(result.values['speed_fit_past_1s'],2.)

    def test_delayed_observation_has_no_undelivered_history(self):
        actor=replace(PED,observation=replace(PED.observation,delay_frames=4));builder=ObservationBuilder(CLOCK,SPEC.scene.public_geometry);builder.reset(actor,KeyedRandom(1))
        outputs=[]
        for f in range(5):
            states={'ego':state(EGO,(f,0.),(1.,0.)),'ped_01':state(PED)}
            outputs.append(builder.update(WorldFrame('test',f,f,f*CLOCK.physics_step_ns,states,{k:ExecutionFeedback(k,f,s) for k,s in states.items()})))
        self.assertTrue(all(x is None for x in outputs[:4]));self.assertEqual(outputs[4].observed_frame,0)
        self.assertTrue(all(s.available_frame<=4 and s.observed_frame<=0 for s in outputs[4].history))
        self.assertEqual(outputs[4].observed_actors[0].position_sl_m,(0.,0.))

    def test_rng_independent_of_query_order(self):
        rng=KeyedRandom(1841);before=rng.normal('ped_01',40,'perception',0)
        for i in range(10):rng.uniform('new_actor',i,'response')
        self.assertEqual(before,rng.normal('ped_01',40,'perception',0))
        self.assertNotEqual(before,rng.normal('ped_01',40,'action',0))

    def test_belief_new_duplicate_missing_and_history(self):
        tracker=BeliefTracker(CLOCK);tracker.reset(PED.actor_id,PED.belief)
        for f,speed in [(0,3.),(2,2.7),(4,2.4)]:braking=tracker.update(observation(state(PED),state(EGO,(6.,0.),(speed,0.)),f),f)
        self.assertGreater(braking.hypothesis_probabilities['YIELD'],braking.hypothesis_probabilities['CRUISE'])
        duplicate=tracker.update(observation(state(PED),state(EGO,(6.,0.),(2.4,0.)),4),4)
        self.assertEqual(braking.hypothesis_probabilities,duplicate.hypothesis_probabilities)
        missing=tracker.update(None,6);self.assertEqual(missing.data_frame,4);self.assertEqual(missing.filter_frame,6)
        resuming=tracker.update(observation(state(PED),state(EGO,(6.,0.),(2.9,0.)),8),8)
        self.assertGreater(resuming.hypothesis_probabilities['RESUME'],braking.hypothesis_probabilities['RESUME'])
        self.assertAlmostEqual(sum(resuming.hypothesis_probabilities.values()),1.)

    def test_scheduler_delay_and_stale_version(self):
        initial=BehaviorIntent(PED.actor_id,'i0',0,'WAIT',PED.task.final_goal.goal_ref,0.,0)
        scheduler=IntentScheduler(CLOCK);scheduler.reset(initial,DelaySpec(frames=5),KeyedRandom(0))
        scheduler.submit(BehaviorIntent(PED.actor_id,'i1',1,'PROCEED',PED.task.final_goal.goal_ref,1.3,40),40)
        self.assertEqual(scheduler.advance(44).intent.intent_id,'i0');self.assertEqual(scheduler.advance(45).intent.intent_id,'i1')
        class DelayRng:
            def uniform(self,actor,frame,purpose,index):return .9 if index==1 else .1
        scheduler.reset(initial,DelaySpec(kind='discrete',values=(2,8),probabilities=(.5,.5)),DelayRng())
        scheduler.submit(BehaviorIntent(PED.actor_id,'i1',1,'PROCEED',PED.task.final_goal.goal_ref,1.3,10),10)
        scheduler.submit(BehaviorIntent(PED.actor_id,'i2',2,'STOP',PED.task.final_goal.goal_ref,0.,11),11)
        self.assertEqual(scheduler.advance(13).intent.intent_id,'i2');self.assertEqual(scheduler.advance(18).intent.intent_id,'i2')

    def test_belief_prediction_independent_of_poll_frequency(self):
        sparse=BeliefTracker(CLOCK);dense=BeliefTracker(CLOCK)
        for tracker in [sparse,dense]:tracker.reset(PED.actor_id,PED.belief)
        for frame in [0,2,4]:a=sparse.update(None,frame)
        for frame in range(5):b=dense.update(None,frame)
        self.assertEqual(a.hypothesis_probabilities,b.hypothesis_probabilities)

    def test_resume_case_depends_on_position(self):
        actor=replace(PED,preferences=replace(PED.preferences,effort_weight=.8));outputs=[]
        for lateral,speed in [(2.4,.6),(.2,1.3)]:
            p=policy(actor);prime=p.decide(context(actor))
            ctx=context(actor,position=(17.5,lateral),velocity=(0.,-speed),other=state(EGO,(11.,0.),(2.,0.)),frame=20)
            active=ActiveIntent(prime.proposed_intent,5,15);generator=MotionGenerator(CLOCK);generator.reset(actor)
            plan=generator.generate(active,ctx.own_feedback,ctx.observation,20)
            ctx=replace(ctx,active_intent=active,active_plan=plan,belief=replace(ctx.belief,hypothesis_probabilities={'CRUISE':0.,'YIELD':0.,'RESUME':1.}))
            decision=p.decide(ctx);outputs.append(decision.proposed_intent.action)
            selected=next(s for s in decision.scores if s.candidate_id==decision.selected_candidate_id)
            self.assertEqual(selected.total_cost,min(s.total_cost for s in decision.scores if s.feasible))
        self.assertEqual(outputs,['STOP','PROCEED'])

    def test_candidate_response_is_conditioned_and_pure(self):
        ctx=context(other=state(EGO,(0.,0.),(3.,0.)))
        ctx=replace(ctx,belief=replace(ctx.belief,hypothesis_probabilities={'CRUISE':0.,'YIELD':1.,'RESUME':0.}))
        wait=ActionCandidate('wait','WAIT',PED.task.final_goal,0.);go=ActionCandidate('go','PROCEED',PED.task.final_goal,1.3)
        model=ResponseModel(CLOCK,PED.response,PED.reaction_delay);before=dict(model.__dict__)
        first=model.predict(ctx,(wait,go),PED.motion);second=model.predict(ctx,(wait,go),PED.motion)
        self.assertEqual(first,second);self.assertEqual(before,model.__dict__)
        y={b.candidate_id:b for b in first.branches if b.hypothesis=='YIELD'}
        self.assertLess(y['go'].trajectory.samples[-1].speed_mps,y['wait'].trajectory.samples[-1].speed_mps)
        for candidate in [wait,go]:self.assertAlmostEqual(sum(b.probability for b in first.branches if b.candidate_id==candidate.candidate_id),1.)

    def test_speed_change_creates_version_then_continues(self):
        p=policy();ctx=context(preferences=replace(PED.preferences,progress_weight=10.,effort_weight=0.,waiting_weight=10.))
        fast=p.decide(ctx)
        slow_ctx=replace(context(frame=5),preferences=replace(PED.preferences,progress_weight=0.,effort_weight=10.,waiting_weight=100.))
        slow=p.decide(slow_ctx)
        with self.assertRaises(ValueError):p.decide(replace(slow_ctx,frame=6,observation=replace(slow_ctx.observation,observed_frame=6,available_frame=6)))
        again=p.decide(replace(slow_ctx,frame=6,observation=replace(slow_ctx.observation,observed_frame=6,available_frame=6),own_feedback=replace(slow_ctx.own_feedback,frame=6)))
        self.assertEqual(fast.proposed_intent.action,'PROCEED');self.assertEqual(slow.proposed_intent.action,'PROCEED')
        self.assertNotEqual(fast.proposed_intent.desired_speed_mps,slow.proposed_intent.desired_speed_mps)
        self.assertGreater(slow.proposed_intent.sequence,fast.proposed_intent.sequence);self.assertEqual(again.proposed_intent.intent_id,slow.proposed_intent.intent_id)

    def test_response_does_not_clip_measured_overspeed(self):
        ctx=context(other=state(EGO,(0.,0.),(6.,0.)));candidate=ActionCandidate('wait','WAIT',PED.task.final_goal,0.)
        bundle=ResponseModel(CLOCK,PED.response,PED.reaction_delay).predict(ctx,(candidate,),PED.motion)
        cruise=next(b for b in bundle.branches if b.hypothesis=='CRUISE')
        self.assertTrue(all(s.speed_mps==6. for s in cruise.trajectory.samples))
        for branch in bundle.branches:
            for before,after in zip(branch.trajectory.samples,branch.trajectory.samples[1:]):
                dv=after.speed_mps-before.speed_mps
                self.assertGreaterEqual(dv,-PED.response.yield_deceleration_mps2*.05-1e-9)
                self.assertLessEqual(dv,PED.response.resume_acceleration_mps2*.05+1e-9)

    def test_continuing_retreat_does_not_restart_braking(self):
        actor=replace(PED,initial_state=InitialStateSpec((17.5,2.5),(0.,1.),math.pi/2))
        own=state(actor);feedback=ExecutionFeedback(actor.actor_id,0,own)
        intent=BehaviorIntent(actor.actor_id,'retreat',1,'RETREAT',actor.task.temporary_goals[0].goal_ref,1.3,0);active=ActiveIntent(intent,0,0)
        generator=MotionGenerator(CLOCK);generator.reset(actor);plan=generator.generate(active,feedback,None,0)
        ctx=replace(context(actor,position=own.position_sl_m,velocity=own.velocity_sl_m),active_intent=active,active_plan=plan)
        candidate=ActionCandidate('retreat','RETREAT',actor.task.temporary_goals[0],1.3)
        preview=preview_candidate(candidate,ctx,actor.motion,PreviewTiming(0,5,1,20,1,CLOCK.physics_step_ns))
        self.assertTrue(all(s.speed_mps>=.99 for s in preview.samples[:10]))

    def test_inactive_temporary_goal_not_counted(self):
        evaluator=TaskEvaluator(CLOCK,dict(SPEC.evaluation,architecture_id=SPEC.architecture_id));evaluator.reset(SPEC.scene)
        actors={'ego':state(EGO),'ped_01':state(PED)}
        def world(frame):return WorldFrame('test',frame,frame,frame*CLOCK.physics_step_ns,actors,{k:ExecutionFeedback(k,frame,s) for k,s in actors.items()})
        evaluator.update(world(0),{});self.assertFalse(evaluator.update(world(1),{}).goal_events)
        intent=BehaviorIntent(PED.actor_id,'retreat',1,'RETREAT',PED.task.temporary_goals[0].goal_ref,1.3,0);active=ActiveIntent(intent,0,0)
        evaluator.update(world(2),{PED.actor_id:active});event=evaluator.update(world(3),{PED.actor_id:active})
        self.assertEqual(len(event.goal_events),1);self.assertEqual(event.goal_events[0]['kind'],'temporary')
        self.assertFalse(evaluator.update(world(4),{PED.actor_id:active}).goal_events)

    def test_vehicle_pi_matches_frozen_controller(self):
        path=ROOT/'batches/B041_feature_calibrated_npc_20261102/speed_control.py';spec=importlib.util.spec_from_file_location('_frozen_speed',path);module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
        legacy=module.SpeedController('pi_hold');executor=MotionExecutor(CLOCK);executor.reset(EGO);rng=random.Random(9)
        for f in range(100):
            speed=rng.random()*6.;target=rng.random()*4.5
            feedback=ExecutionFeedback(EGO.actor_id,f,state(EGO,velocity=(speed,0.)))
            plan=MotionPlan('ego',str(f),'fixed','road_s_l_right_v1',f,f+1,f+1,'MOVE',(ReferenceSample(f+1,(0.,0.),target,0.),))
            current=executor.command(plan,feedback,f);old,_=legacy.advance(speed,target,.05)
            self.assertAlmostEqual(current.control_values['throttle'],old['throttle']);self.assertAlmostEqual(current.control_values['brake'],old['brake'])

    def test_overspeed_reference_and_expired_plan(self):
        executor=MotionExecutor(CLOCK);executor.reset(EGO);feedback=ExecutionFeedback('ego',0,state(EGO,velocity=(6.,0.)))
        plan=speed_plan('ego',feedback,4.5,EGO.task.final_goal,0,EGO.motion,CLOCK)
        self.assertLessEqual(plan.samples[0].speed_mps,4.5);command=executor.command(plan,feedback,0);self.assertGreater(command.control_values['brake'],0.)
        with self.assertRaises(RuntimeError):executor.command(replace(plan,valid_until_frame=0),feedback,0)

    def test_geometry_against_independent_oracle(self):
        from shapely.geometry import Polygon
        rng=random.Random(7)
        for _ in range(40):
            a=rectangle_vertices((rng.uniform(-2,2),rng.uniform(-2,2)),(.8,.3),rng.uniform(-math.pi,math.pi))
            b=rectangle_vertices((rng.uniform(-2,2),rng.uniform(-2,2)),(.6,.4),rng.uniform(-math.pi,math.pi))
            pa,pb=Polygon(a),Polygon(b)
            self.assertAlmostEqual(overlap_area_m2(a,b),pa.intersection(pb).area,places=8)
            self.assertAlmostEqual(clearance_m(a,b),pa.distance(pb),places=8)

    def test_fault_is_separate_and_cleanup_does_not_tick(self):
        with tempfile.TemporaryDirectory(prefix='trajectory_fault_') as temp:
            spec=replace(SPEC,resources=dict(SPEC.resources,output=str(Path(temp)/'fault')))
            parts=assemble(spec);original=parts.participants[PED.actor_id].policy
            class Failing:
                def reset(self,*args):pass
                def decide(self,ctx):
                    if ctx.frame>=10:raise RuntimeError('injected policy failure')
                    return original.decide(ctx)
            parts.participants[PED.actor_id].policy=Failing();summary=EpisodeRunner().run(spec,parts)
            self.assertEqual(summary.fault['stage'],'behavior.ped_01');self.assertTrue(parts.simulator.closed)
            self.assertEqual(summary.artifact_manifest['cleanup'].world_ticks_requested,0)
            self.assertFalse(summary.fault['stop_attempt']['read_back']);self.assertEqual(summary.frame_count,10)

if __name__=='__main__':
    suite=unittest.defaultTestLoader.loadTestsFromTestCase(Checks);result=unittest.TextTestRunner(verbosity=2).run(suite)
    receipt={'status':'passed' if result.wasSuccessful() else 'failed','tests':result.testsRun,'failures':[{'test':str(t),'traceback':msg} for t,msg in result.failures+result.errors],'scope':'N05_CPU_components_and_fault_execution','GPU_experiments':0}
    out=ROOT/'batches/B045_modular_mvp_20261102/results/cpu_component_checks.json';out.parent.mkdir(parents=True,exist_ok=True);out.write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n','utf-8')
    raise SystemExit(not result.wasSuccessful())
