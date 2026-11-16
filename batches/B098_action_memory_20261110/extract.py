"""Replay B096 role-local decisions at their pre-submit physical frame."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from pathlib import PurePosixPath
import os
import shutil
import subprocess
import sys
import tarfile
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'src'))
from trajectory_game.contracts import (ActorState, ActiveIntent, BehaviorIntent, ClockSpec,
    DecisionContext, ExecutionFeedback, GoalSpec, MotionPlan, PendingIntent, PreferenceSpec,
    SchedulerSnapshot, TaskView)
from trajectory_game.recording import _payload
from trajectory_game.role_memory import ActionMemory
from trajectory_game.role_vision_adapter import _build_prompt

ACTOR = 'ped_01'
RUNS = ('physical_memory_v1', 'physical_memory_v2')
CASES = ('memory_none', 'memory_recent')
ACTIONS = {'PROCEED', 'STOP', 'RETREAT', 'SIDE_LEFT', 'SIDE_RIGHT'}
REMOTE_ROOT=('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/'
             'batches/B096_pure_visual_carla_20261110/jobs')


def stage_relative(name, case):
    """Map a real B096 case's sibling source and episode paths to one staging folder."""
    parts=PurePosixPath(name).parts
    if not parts or name.startswith('/') or '..' in parts:
        raise ValueError('unsafe B096 archive path')
    if parts==('source','input_config.json'):
        return Path('input_config.json')
    if parts[0]!=case:
        raise ValueError('unexpected B096 archive member')
    return Path(*parts[1:])


def stage_source(destination):
    destination=destination.resolve()
    if not destination.is_relative_to((ROOT/'batches/B098_action_memory_20261110/work').resolve()):
        raise ValueError('source staging must be inside B098 work')
    env=os.environ.copy()
    if not env.get('SSH_ASKPASS'):
        askpass=Path(env['USERPROFILE'])/'.ssh/desay-askpass.cmd'
        if not askpass.is_file():raise ValueError('local SSH askpass entry is unavailable')
        env['SSH_ASKPASS']=str(askpass)
    env['SSH_ASKPASS_REQUIRE']='force'
    for run in RUNS:
        for case in CASES:
            dest=(destination/run/case).resolve()
            if dest.exists():raise FileExistsError(f'refusing to overwrite source staging: {dest}')
            dest.mkdir(parents=True)
            base=f'{REMOTE_ROOT}/{run}/runs/{run}/cases/{case}'
            members=['source/input_config.json',*[f'{case}/{name}' for name in
                ('steps.jsonl','episode_summary.json','resolved_run_spec.json','source_manifest.json','carla_world.json',
                 f'model_inputs/{ACTOR}/pure_visual')]]
            command=(f'cd {base} && tar -czf - '+' '.join(members))
            args=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
                  '-o','ServerAliveInterval=15','-o','ServerAliveCountMax=4','-o','PreferredAuthentications=password',
                  '-o','PubkeyAuthentication=no','desay@10.128.131.169',command]
            proc=subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=env)
            count=0
            try:
                with tarfile.open(fileobj=proc.stdout,mode='r|gz') as archive:
                    for member in archive:
                        relative=stage_relative(member.name,case)
                        target=(dest/relative).resolve()
                        if not target.is_relative_to(dest) or member.issym() or member.islnk():
                            raise ValueError('unsafe B096 source archive member')
                        if member.isdir():target.mkdir(parents=True,exist_ok=True);continue
                        if not member.isfile() or member.size>30_000_000:
                            raise ValueError('unexpected B096 source archive member')
                        target.parent.mkdir(parents=True,exist_ok=True)
                        with archive.extractfile(member) as source, target.open('xb') as output:
                            shutil.copyfileobj(source,output)
                        count+=1
                error=proc.stderr.read().decode(errors='replace')
                if proc.wait(timeout=30):raise RuntimeError(error)
                print(json.dumps({'run':run,'case':case,'staged_files':count}),flush=True)
            except Exception as error:
                proc.terminate()
                (dest/'_staging_failure.json').write_text(json.dumps({'run':run,'case':case,'frame':0,
                    'stage':'staging','reason':str(error),'scope':'entire_case'},indent=2)+'\n',encoding='utf-8')
                print(json.dumps({'run':run,'case':case,'stage':'staging','error':str(error)}),flush=True)


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def digest(path):
    return sha256(Path(path).read_bytes()).hexdigest()


def validate_input_hash(path, expected):
    if digest(path)!=expected:
        raise ValueError('frozen input config hash mismatch')


def verified_b096_audit(run):
    batch=ROOT/'batches'/'B096_pure_visual_carla_20261110'
    receipt=read(batch/'records'/f'dispatch_{run}.json')
    path=batch/'results'/f'{run}.json'
    if receipt.get('status')!='passed' or digest(path)!=receipt['audit_sha256']:
        raise ValueError('B096 audit summary differs from dispatch receipt')
    audit=read(path)
    if audit.get('status')!='passed' or audit.get('training_performed') is not False:
        raise ValueError('B096 audit summary is not a passed frozen-inference run')
    return audit,receipt


def validate_config(original, resolved):
    """Require every source value used in causal replay to match the resolved run."""
    def subset(left,right,path):
        if isinstance(left,dict):
            if not isinstance(right,dict):raise ValueError(f'resolved config mismatch: {path}')
            for key,value in left.items():
                if key not in right:raise ValueError(f'resolved config missing: {path}.{key}')
                subset(value,right[key],f'{path}.{key}')
        elif isinstance(left,list):
            if not isinstance(right,list) or len(left)!=len(right):raise ValueError(f'resolved config mismatch: {path}')
            for i,(a,b) in enumerate(zip(left,right)):subset(a,b,f'{path}[{i}]')
        elif left!=right:
            raise ValueError(f'resolved config mismatch: {path}')
    subset(original['clock'],resolved['clock'],'clock')
    subset(original['episodes'],resolved['episodes'],'episodes')
    a=next(x for x in original['scene']['actors'] if x['actor_id']==ACTOR)
    b=next(x for x in resolved['scene']['actors'] if x['actor_id']==ACTOR)
    for key in ('actor_id','role','kind','initial_state','task','motion','observation','reaction_delay','behavior'):
        subset(a[key],b[key],f'actor.{key}')


def validate_template(template, input_config):
    """B096's launcher may inject resources and quality; all other source values stay frozen."""
    allowed={'resources','carla_quality'}
    for key in (set(template)|set(input_config))-allowed:
        if key not in template or key not in input_config or template[key]!=input_config[key]:
            raise ValueError(f'input config differs from frozen B096 template: {key}')


def goal(data):
    return GoalSpec(data['goal_ref'], data['owner_actor_id'], data['region'], data['kind'])


def behavior_intent(data):
    data = dict(data)
    if data.get('goal_snapshot') is not None:
        data['goal_snapshot'] = goal(data['goal_snapshot'])
    return BehaviorIntent(**data)


def active_intent(data):
    return ActiveIntent(behavior_intent(data['intent']), data['activated_frame'], data['age_frames'])


def pending_intent(data):
    return PendingIntent(behavior_intent(data['intent']), data['eligible_frame'], data['delay_frames'])


def check_advance(frame, previous_active, previous_post, current):
    """Recover post-advance/pre-submit queue, checking the actual scheduler choice."""
    if previous_active is None:
        if frame != 0 or current['intent']['sequence'] != 0 or current['activated_frame'] != 0:
            raise ValueError('initial scheduler state is not the recorded WAIT reset')
        if current['intent']['action'] != 'WAIT' or previous_post:
            raise ValueError('invalid initial intent or pending queue')
    else:
        due = [p for p in previous_post if p['eligible_frame'] <= frame
               and p['intent']['sequence'] > previous_active['intent']['sequence']]
        if due:
            chosen = max(due, key=lambda p: p['intent']['sequence'])
            if current['intent'] != chosen['intent'] or current['activated_frame'] != frame:
                raise ValueError(f'scheduler activation mismatch at frame {frame}')
        elif (current['intent'] != previous_active['intent']
              or current['activated_frame'] != previous_active['activated_frame']):
            raise ValueError(f'unexplained active intent at frame {frame}')
    if current['age_frames'] != frame - current['activated_frame']:
        raise ValueError(f'active age mismatch at frame {frame}')
    pre = [p for p in previous_post if p['intent']['sequence'] > current['intent']['sequence']]
    if any(p['eligible_frame'] <= frame for p in pre):
        raise ValueError(f'overdue pre-submit pending intent at frame {frame}')
    return pre


def check_submit(frame, pre, post, decision, last_submitted, delay):
    """Reproduce submit including the scheduler's repeated-sequence no-op."""
    expected = list(pre)
    if decision is not None:
        proposal = decision['proposed_intent']
        if proposal['actor_id'] != ACTOR or proposal['proposed_frame'] > frame:
            raise ValueError(f'invalid proposed intent at frame {frame}')
        if proposal['sequence'] > last_submitted:
            additions = [p for p in post if p['intent']['sequence'] == proposal['sequence']]
            if len(additions) != 1 or additions[0]['intent'] != proposal:
                raise ValueError(f'new submission missing from post queue at frame {frame}')
            item = additions[0]
            if item['eligible_frame'] != frame + item['delay_frames'] or item['delay_frames'] < 1:
                raise ValueError(f'bad submission eligibility at frame {frame}')
            if delay['kind'] == 'fixed' and item['delay_frames'] != delay['frames']:
                raise ValueError(f'fixed delay mismatch at frame {frame}')
            if delay['kind'] == 'discrete' and item['delay_frames'] not in delay['values']:
                raise ValueError(f'discrete delay mismatch at frame {frame}')
            expected.append(item)
            last_submitted = proposal['sequence']
    if expected != post:
        raise ValueError(f'post-submit queue mismatch at frame {frame}')
    return last_submitted


def build_context(frame, row, pre, task, applied):
    raw_feedback = row['world_frame']['feedback'][ACTOR]
    own = raw_feedback['own_state']
    state = ActorState(**own)
    feedback = ExecutionFeedback(ACTOR, frame, state, raw_feedback['applied_command_id'],
                                 raw_feedback['control_readback'], raw_feedback['tracking_error'])
    active = active_intent(row['active_intents'][ACTOR])
    raw_plan = row['plans'][ACTOR]
    plan = MotionPlan(raw_plan['actor_id'], raw_plan['plan_id'], raw_plan['intent_id'],
                      raw_plan['frame_id'], raw_plan['generated_frame'], raw_plan['valid_from_frame'],
                      raw_plan['valid_until_frame'], raw_plan['phase'], (), raw_plan['evidence'])
    scheduler = SchedulerSnapshot(ACTOR, frame, active, tuple(map(pending_intent, pre)))
    return DecisionContext(ACTOR, frame, None, None, None, task, PreferenceSpec(), feedback,
                           active, plan, scheduler, applied)


def replay_failure(run, case, frame, stage, reason, expected_queries):
    excluded=[q for q in expected_queries if q >= frame]
    failure={'run':run,'case':case,'frame':frame,'stage':stage,'reason':reason,
             'excluded_queries':excluded,'scope':'this_and_subsequent_queries'}
    missing=[{'run':run,'case':case,'frame':q,'failure_frame':frame,'stage':stage,
              'reason':reason,'scope':'this_and_subsequent_queries'} for q in excluded]
    return failure,missing


def select_sample(source, out, run, case, frame, row, snapshot, events, cfg, first_native, pre, step_s, audit_query):
    file = source / 'model_inputs' / ACTOR / 'pure_visual' / 'decisions' / f'{frame:06d}.json'
    if not file.is_file():
        raise FileNotFoundError('missing actual decision record')
    record = read(file)
    req = record['request']
    policy_evidence = row['decisions'][ACTOR]['policy_evidence']
    if (policy_evidence.get('raw_response') != record['raw_response']
            or policy_evidence.get('query_frame') != frame or not policy_evidence.get('queried')
            or any(policy_evidence.get(key) != value for key,value in record['evidence'].items())):
        raise ValueError('decision file disagrees with hashed frame policy evidence')
    if (req['actor_id'] != ACTOR or req['frame'] != frame or req['own_state'] != row['world_frame']['feedback'][ACTOR]['own_state']
            or req['final_goal']['owner_actor_id'] != ACTOR
            or any(c['goal']['owner_actor_id'] != ACTOR for c in req['candidates'])):
        raise ValueError('request actor, own feedback or candidate ownership mismatch')
    choices = [c['action'] for c in req['candidates']]
    if len(choices) != 5 or set(choices) != ACTIONS:
        raise ValueError('actual candidate set is not five distinct required actions')
    mode = cfg['memory_mode']
    if (record['evidence']['memory_mode'] != mode or record['evidence']['model'] != cfg['model']
            or record['evidence']['revision'] != cfg['revision']
            or any(req[key] != cfg[key] for key in ('history_frames','stride_frames','attention_lag_frames'))
            or req['action_contract']['physics_step_s'] != step_s):
        raise ValueError('stored prompt mode mismatch')
    visible = req['recent_choices'] if mode == 'recent' else []
    if any(item['frame'] >= frame for item in visible):
        raise ValueError('future or current query appears in history')
    images = []
    image_records = record['images']
    if (audit_query['frame'] != frame or audit_query['raw_response'] != record['raw_response']
            or audit_query['action'] != row['decisions'][ACTOR]['proposed_intent']['action']
            or audit_query['image_frames'] != [item['frame'] for item in image_records]
            or audit_query['image_hashes'] != [item['sha256'] for item in image_records]):
        raise ValueError('decision evidence differs from dispatch-verified B096 audit')
    if len(image_records) < cfg['min_images']:
        raise ValueError('insufficient actual input images')
    for image in image_records:
        n = image['frame']
        if (n > frame - req['attention_lag_frames'] or image['native_frame'] != first_native + n
                or n < frame - req['attention_lag_frames'] - req['history_frames']
                or (frame - req['attention_lag_frames'] - n) % req['stride_frames']):
            raise ValueError('noncausal or misaligned image frame')
        local = source / 'model_inputs' / ACTOR / 'pure_visual' / 'frames' / Path(image['path']).name
        if not local.is_file() or digest(local) != image['sha256']:
            raise ValueError(f'missing or corrupt own RGB frame {n}')
        relative = Path('frames') / run / case / local.name
        destination = out / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        if not destination.exists():
            shutil.copyfile(local, destination)
        if digest(destination) != image['sha256']:
            raise ValueError('copied image hash mismatch')
        images.append({'frame': n, 'native_frame': image['native_frame'],
                       'sha256': image['sha256'], 'path': relative.as_posix()})
    if ([x['frame'] for x in images] != sorted({x['frame'] for x in images})
            or [x['frame'] for x in images] != record['evidence']['frame_numbers']
            or [x['sha256'] for x in images] != record['evidence']['image_sha256']):
        raise ValueError('image evidence mismatch')
    lightweight = SimpleNamespace(frame=frame, candidates=[SimpleNamespace(action=x) for x in choices],
                                  action_contract=req['action_contract'], recent_choices=visible)
    rebuilt, _ = _build_prompt(lightweight, [(x['frame'], x['native_frame'], None) for x in images], mode)
    if rebuilt != record['prompt'] or sha256(rebuilt.encode()).hexdigest() != record['evidence']['prompt_sha256']:
        raise ValueError('original prompt cannot be reproduced from recorded visible input')
    if any(event.ended_frame is None or event.ended_frame > frame for event in events):
        raise ValueError('history includes an unfinished or future event')
    return {'sample_id': f'{run}/{case}/{frame:06d}', 'run': run, 'case': case, 'frame': frame,
            'images': images, 'choices': choices, 'physics_step_s': req['action_contract']['physics_step_s'],
            'attention_lag_frames':req['attention_lag_frames'], 'history_frames':req['history_frames'],
            'stride_frames':req['stride_frames'],
            'visible_history': visible, 'history_visibility': 'original_prompt',
            'own_action_state': _payload(snapshot), 'executed_history': _payload(events),
            'original_prompt': record['prompt'], 'original_response': record['raw_response'],
            'original_prompt_sha256': record['evidence']['prompt_sha256'],
            'model': record['evidence']['model'], 'revision': record['evidence']['revision'],
            'weight_sha256': record['evidence']['weight_sha256'], 'max_new_tokens': cfg['max_new_tokens'],
            'audit': {'pre_pending': pre, 'post_pending': row['pending_intents'][ACTOR]['pending_intents'],
                      'proposal': row['decisions'][ACTOR]['proposed_intent'],
                      'source_record_sha256': digest(file), 'original_mode': mode}}


def extract_case(source, out, run, case):
    summary = read(source / 'episode_summary.json')
    raw = (source / 'steps.jsonl').read_bytes()
    digest_steps = sha256(raw).hexdigest()
    audit,receipt = verified_b096_audit(run)
    if digest_steps != summary['artifact_manifest']['steps_sha256'] or digest_steps != audit['cases'][case]['steps_sha256']:
        raise ValueError('steps hash does not match both episode and B096 audit')
    rows = [json.loads(line) for line in raw.splitlines()]
    if len(rows) != summary['frame_count'] or summary['fault'] is not None:
        raise ValueError('incomplete or faulty source episode')
    spec = read(source / 'resolved_run_spec.json')
    source_manifest=read(source/'source_manifest.json')
    validate_input_hash(source/'input_config.json',source_manifest['config_sha256'])
    input_config=read(source/'input_config.json')
    validate_config(input_config,spec)
    template=ROOT/'batches'/'B096_pure_visual_carla_20261110'/'configs'/'scenes'/f'{case}.json'
    if digest(template)!=receipt['source_sha256'][f'configs/scenes/{case}.json']:
        raise ValueError('B096 template differs from dispatch source hash')
    validate_template(read(template),input_config)
    validate_config(read(template),input_config)
    for name in ('scheduler.py','runtime.py','behavior.py','role_vision.py','role_vision_adapter.py'):
        if source_manifest['runtime_source_sha256'][name]!=receipt['source_sha256']['trajectory_game/'+name]:
            raise ValueError(f'source manifest hash differs from B096 receipt: {name}')
    role = next(a for a in spec['scene']['actors'] if a['actor_id'] == ACTOR)
    cfg = role['behavior']['pure_visual_model']
    if role['observation']['supported_visibility'] != 'camera_only' or cfg['memory_mode'] != case.removeprefix('memory_'):
        raise ValueError('source role permissions or mode mismatch')
    task_data = role['task']
    own_goal = goal(task_data['final_goal'])
    own_temporary = tuple(goal(g) for g in task_data['temporary_goals'])
    if any(g.owner_actor_id != ACTOR for g in (own_goal, *own_temporary)):
        raise ValueError('nonlocal task goal')
    clock = ClockSpec(**spec['clock'])
    memory = ActionMemory(ACTOR, clock, role['motion']['stop_speed_epsilon'])
    first_native = read(source / 'carla_world.json')['first_native_frame']
    previous_active = previous_command = None
    previous_post = []
    last_submitted = 0
    samples, missing = [], []
    query_frames = []
    audit_queries = {q['frame']:q for q in audit['cases'][case]['queries']}
    expected_queries = [q['frame'] for q in audit['cases'][case]['queries']]
    if len(audit_queries)!=len(expected_queries):
        raise ValueError('duplicate query frame in B096 audit')
    checked = 0
    failure = None
    for frame, row in enumerate(rows):
        stage='frame_and_permissions'
        try:
            if row['world_frame']['frame'] != frame or row['world_frame']['native_frame'] != first_native + frame:
                raise ValueError('source physical or native frame gap')
            if any(row[k][ACTOR] is not None for k in ('per_actor_observations', 'features', 'beliefs')):
                raise ValueError('source role had nonvisual observation inputs')
            stage='scheduler_advance'
            active = row['active_intents'][ACTOR]
            raw_sched = row['pending_intents'][ACTOR]
            if raw_sched['actor_id'] != ACTOR or raw_sched['frame'] != frame or raw_sched['active_intent'] != active:
                raise ValueError('recorded scheduler snapshot mismatch')
            pre = check_advance(frame, previous_active, previous_post, active)
            stage='control_readback'
            feedback = row['world_frame']['feedback'][ACTOR]
            if previous_command is None:
                if feedback['applied_command_id'] is not None:
                    raise ValueError('unexpected initial control readback')
                applied = None
            else:
                if feedback['applied_command_id'] != previous_command['command_id']:
                    raise ValueError(f'own control readback mismatch at frame {frame}')
                applied = previous_command['intent_id']
            stage='memory_observation'
            task = TaskView(ACTOR, own_goal, own_temporary, row['task_result']['per_actor_status'][ACTOR])
            context = build_context(frame, row, pre, task, applied)
            memory.observe(context, episode_end=frame == len(rows)-1)
            decision = row['decisions'].get(ACTOR)
            if decision and decision['policy_evidence'].get('queried'):
                query_frames.append(frame)
                try:
                    state, events = memory.snapshot(frame)
                    samples.append(select_sample(source, out, run, case, frame, row, state, events, cfg, first_native, pre,
                                                 clock.physics_step_ns/1e9,audit_queries[frame]))
                except (ValueError, FileNotFoundError, KeyError) as error:
                    missing.append({'run':run,'case':case,'frame':frame,'stage':'query_validation',
                                    'reason':str(error),'scope':'sample_only'})
            stage='scheduler_submit'
            post = raw_sched['pending_intents']
            last_submitted = check_submit(frame, pre, post, decision, last_submitted, role['reaction_delay'])
            previous_active, previous_post = active, post
            stage='issued_command'
            own_commands = [c for c in row['issued_commands'] if c['actor_id'] == ACTOR]
            if frame < len(rows)-1 and len(own_commands) != 1:
                raise ValueError('missing own issued command')
            previous_command = own_commands[0] if own_commands else None
            checked += 1
        except (ValueError, KeyError, TypeError, IndexError) as error:
            failure,excluded = replay_failure(run,case,frame,stage,str(error),expected_queries)
            samples=[sample for sample in samples if sample['frame'] < frame]
            missing=[item for item in missing if item['frame'] < frame]+excluded
            break
    if failure is None and query_frames != expected_queries:
        difference=sorted(set(query_frames)^set(expected_queries))
        failed_frame=difference[0] if difference else 0
        failure,excluded=replay_failure(run,case,failed_frame,'query_coverage',
                                        'replayed query frames differ from B096 audit',expected_queries)
        samples=[sample for sample in samples if sample['frame'] < failed_frame]
        missing=[item for item in missing if item['frame'] < failed_frame]+excluded
    return samples, missing, {'run': run, 'case': case, 'steps_sha256': digest_steps,
            'frames_checked': checked, 'queries': len(expected_queries), 'query_frames': query_frames,
            'replay_failure':failure,
            'input_config_sha256':source_manifest['config_sha256'],
            'source_adapter_sha256':source_manifest['runtime_source_sha256']['role_vision_adapter.py'],
            'tokenizer_original_hash': None, 'tokenizer_note': 'B096 did not record tokenizer file hashes'}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--out', type=Path)
    parser.add_argument('--stage-ssh', action='store_true')
    args = parser.parse_args()
    if args.stage_ssh:
        stage_source(args.source)
    if args.out is None:
        if args.stage_ssh:return
        parser.error('--out is required unless only staging')
    if not args.out.resolve().is_relative_to((ROOT/'batches/B098_action_memory_20261110/work').resolve()):
        raise ValueError('role-local extracted inputs must stay inside B098 work')
    args.out.mkdir(parents=True, exist_ok=True)
    all_samples, missing, cases = [], [], []
    for run in RUNS:
        for case in CASES:
            try:
                samples, skipped, case_audit = extract_case(args.source/run/case, args.out, run, case)
            except (ValueError, KeyError, OSError, TypeError, StopIteration) as error:
                try:
                    audit,_=verified_b096_audit(run)
                    expected=[q['frame'] for q in audit['cases'][case]['queries']]
                except (ValueError,KeyError,OSError) as audit_error:
                    expected=[]
                    error=ValueError(f'{error}; audit verification: {audit_error}')
                failure,skipped=replay_failure(run,case,0,'source_validation',str(error),expected)
                if not skipped:
                    failure['scope']='entire_case_unknown_coverage'
                    skipped=[{'run':run,'case':case,'frame':0,'stage':'source_validation',
                              'reason':str(error),'scope':'entire_case_unknown_coverage'}]
                samples=[]
                case_audit={'run':run,'case':case,'frames_checked':0,'queries':len(expected),
                            'query_frames':[],'replay_failure':failure}
            all_samples.extend(samples); missing.extend(skipped); cases.append(case_audit)
    result = {'schema': 'b098.role_inputs.v1', 'source': 'CARLA synthetic own camera and own feedback',
              'samples': all_samples, 'missing': missing, 'cases': cases,
              'candidate_queries': sum(x['queries'] for x in cases), 'training_performed': False}
    (args.out/'inputs.json').write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False)+'\n', encoding='utf-8')
    print(json.dumps({'samples':len(all_samples),'missing':len(missing),'frames_checked':sum(x['frames_checked'] for x in cases)}))


if __name__ == '__main__':
    main()
