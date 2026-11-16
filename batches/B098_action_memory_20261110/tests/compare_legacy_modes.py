"""Compare legacy policy requests and recorded JSON against the pre-M05 source."""
from hashlib import sha256
import io
import json
from pathlib import Path,PurePosixPath
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
BASELINE='7280cd8'
PATHS=('src/trajectory_game','batches/B095_pedestrian_decision_20261110/tests/test_pure_visual_runtime.py',
       'batches/B091_layer_audit_20261105/configs/scenes/crossing_action_contract.json')
ROLE_FILES=('behavior.py','role_memory.py','role_vision.py','role_vision_adapter.py')

PROGRAM=r'''from dataclasses import replace
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
root=Path(__file__).resolve().parent
sys.path[:0]=[str(root/'src'),str(root/'batches/B095_pedestrian_decision_20261110/tests')]
from test_pure_visual_runtime import make_spec
from trajectory_game.configuration import assemble
from trajectory_game.contracts import ActorState,DecisionContext,ExecutionFeedback,TaskView
from trajectory_game.recording import _payload
from trajectory_game.role_vision import PureVisualDecisionResult
from trajectory_game.role_vision_adapter import PureVisualModelAdapter,_build_prompt
result={}
for mode in ('none','recent','executed'):
    spec=make_spec();parts=assemble(spec)
    actor=next(x for x in spec.scene.actors if x.kind=='pedestrian');item=parts.participants[actor.actor_id]
    behavior=dict(actor.behavior);cfg=dict(behavior['pure_visual_model']);cfg['memory_mode']=mode
    behavior['pure_visual_model']=cfg;actor=replace(actor,behavior=behavior)
    item.policy.reset(actor,SimpleNamespace(episode_seed=1),None)
    requests=[];prompts=[];records=[];decisions=[];schedulers=[]
    with TemporaryDirectory() as directory:
        adapter=PureVisualModelAdapter.__new__(PureVisualModelAdapter);adapter.cfg=cfg;adapter.root=Path(directory)
        (adapter.root/'decisions').mkdir()
        def inference(request):
            prompt,_=_build_prompt(request,((-20,80,None),(0,100,None)),mode)
            raw='{"action":"STOP"}';adapter._record(request,prompt,raw,{'test':True},[])
            requests.append(_payload(request));prompts.append(prompt)
            records.append((adapter.root/'decisions'/f'{request.frame:06d}.json').read_text(encoding='utf-8'))
            return PureVisualDecisionResult('STOP',raw,{'test':True})
        item.policy.inference_port=inference
        initial=actor.initial_state
        state=ActorState(actor.actor_id,initial.position_sl_m,initial.velocity_sl_m,initial.body_heading_rad,None,())
        previous=None
        for frame in range(46):
            active=item.scheduler.advance(frame);feedback=ExecutionFeedback(actor.actor_id,frame,state)
            plan=item.motion.generate(active,feedback,None,frame)
            context=DecisionContext(actor.actor_id,frame,None,None,None,
                TaskView(actor.actor_id,actor.task.final_goal,actor.task.temporary_goals),actor.preferences,
                feedback,active,plan,item.scheduler.snapshot(),previous)
            item.policy.observe_frame(context)
            if frame%5==0:
                decision=item.policy.decide(context);decisions.append(_payload(decision))
                item.scheduler.submit(decision.proposed_intent,frame)
            schedulers.append(_payload(item.scheduler.snapshot()));previous=active.intent.intent_id
    result[mode]={'requests':requests,'prompts':prompts,'recorded_json':records,
                  'decisions':decisions,'schedulers':schedulers}
print(json.dumps(result,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False))
'''


def unpack(archive,root):
    with tarfile.open(fileobj=io.BytesIO(archive),mode='r:') as source:
        for item in source:
            if not item.isfile():continue
            path=PurePosixPath(item.name)
            if path.is_absolute() or '..' in path.parts:raise ValueError('unsafe archived source')
            target=root.joinpath(*path.parts);target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(source.extractfile(item).read())


def main():
    archive=subprocess.check_output(['git','archive',BASELINE,*PATHS],cwd=ROOT)
    with TemporaryDirectory(prefix='m05-legacy-',dir=BATCH/'work') as directory:
        temp=Path(directory);outputs=[]
        for label in ('baseline','current'):
            root=temp/label;root.mkdir();unpack(archive,root)
            if label=='current':
                for name in ROLE_FILES:
                    (root/'src/trajectory_game'/name).write_bytes((ROOT/'src/trajectory_game'/name).read_bytes())
            program=root/'probe.py';program.write_text(PROGRAM,encoding='utf-8')
            output=subprocess.check_output([sys.executable,str(program)],cwd=root)
            outputs.append(output)
        if outputs[0]!=outputs[1]:raise ValueError('legacy modes differ from the pre-M05 source')
        result=json.loads(outputs[0]);assert all(len(result[mode]['requests'])==3 for mode in result)
        print('legacy modes none/recent/executed: 9 queries, prompts, request JSON, decisions and schedulers identical')
        print('comparison_sha256='+sha256(outputs[0]).hexdigest())


if __name__=='__main__':main()
