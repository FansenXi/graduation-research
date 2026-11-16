"""Compare M05 role inputs and prompt bytes against verified B096 traces on CPU."""
import argparse
from collections import Counter
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
sys.path[:0]=[str(ROOT/'src'),str(BATCH)]
import extract
import supplement
from trajectory_game.behavior import _m05_query_history
from trajectory_game.recording import _payload
from trajectory_game.role_memory import ActionMemory
from trajectory_game.role_vision_adapter import _build_prompt


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--source',type=Path,default=BATCH/'work/source_b096')
    parser.add_argument('--inputs',type=Path,default=BATCH/'work/inputs_final_v3/inputs.json')
    args=parser.parse_args();_,dataset,_,_=supplement.verified_source(args.inputs)
    samples={row['sample_id']:row for row in dataset['samples']};counts=Counter();original=ActionMemory.snapshot
    run=case=None;prior=[]

    def checked(memory,frame):
        key=f'{run}/{case}/{frame:06d}';sample=samples[key];state,window=original(memory,frame)
        m05=memory.m05_history(frame)
        if _payload(state)!=sample['own_action_state']:raise ValueError('own state differs from frozen extraction')
        record_path=args.source/run/case/'model_inputs'/extract.ACTOR/'pure_visual'/'decisions'/f'{frame:06d}.json'
        if extract.digest(record_path)!=sample['audit']['source_record_sha256']:
            raise ValueError('original role request hash differs from extraction')
        record=json.loads(record_path.read_text(encoding='utf-8'))
        raw_choices=record['request']['recent_choices']
        if raw_choices!=prior[-5:]:raise ValueError('actual prior queries do not match previous responses')
        query=list(_m05_query_history(raw_choices));dedup=list(_m05_query_history(raw_choices,deduplicate=True))
        expected_query=[{'action':item['action'],'frame':item['frame'],'origin':'query'} for item in prior[-5:]]
        reduced=[]
        for item in expected_query:
            if reduced and reduced[-1]['action']==item['action']:reduced[-1]=item
            else:reduced.append(item)
        if query!=expected_query or dedup!=reduced:raise ValueError('M05 query history mismatch')
        frozen=supplement.histories(sample);events=_payload(m05['policy_events'])
        with_init=([_payload(m05['initialization'])] if m05['initialization_status']=='completed' else [])+events
        if events!=frozen['event_no_init']:raise ValueError('M05 E differs from verified event history')
        counts['E_matches_frozen']+=1
        if with_init==frozen['event_with_init']:counts['F_matches_frozen']+=1
        else:
            if m05['initialization_status']!='completed' or with_init[1:]!=frozen['event_with_init']:
                raise ValueError('M05 F differs for a reason other than restored initialization')
            counts['F_restored_initialization']+=1
        if query!=frozen['query']:counts['actual_query_differs_from_old_visible']+=1
        histories={'A':[],'B':[],'C':query,'D':dedup,'E':events,'F':with_init}
        for order in range(5):
            choices=sample['choices'][order:]+sample['choices'][:order]
            frames=tuple((item['frame'],item['native_frame'],None) for item in sample['images'])
            for arm in 'ABCDEF':
                present=arm!='A';status=m05['initialization_status'] if arm in ('E','F') else None
                request=SimpleNamespace(frame=frame,candidates=[SimpleNamespace(action=x) for x in choices],
                    action_contract={'physics_step_s':sample['physics_step_s']},m05_arm=arm,
                    m05_history=histories[arm],m05_initialization_status=status,
                    own_action_state=state if present else None)
                actual,_=_build_prompt(request,frames,'m05')
                expected=supplement.prompt_for(sample,choices,histories[arm],present)
                if actual!=expected:raise ValueError('M05 prompt differs from frozen common template')
                counts['prompts_match']+=1
        if record['raw_response']!=sample['original_response']:raise ValueError('source answer mismatch')
        response=json.loads(record['raw_response']);action=response.get('action')
        if set(response)!={'action'} or action not in sample['choices']:
            raise ValueError('source query did not yield a valid role action')
        prior.append({'frame':frame,'action':action});counts['queries']+=1
        return state,window

    ActionMemory.snapshot=checked
    try:
        with TemporaryDirectory(prefix='m05-prompt-replay-',dir=BATCH/'work') as output:
            for run in extract.RUNS:
                for case in extract.CASES:
                    prior=[]
                    rows,missing,audit=extract.extract_case(args.source/run/case,Path(output),run,case)
                    if missing or audit['replay_failure'] is not None or len(rows)!=17:
                        raise ValueError('incomplete verified B096 role replay: '+run+'/'+case)
    finally:ActionMemory.snapshot=original
    expected={'queries':68,'prompts_match':2040,'E_matches_frozen':68,'F_matches_frozen':62,
              'F_restored_initialization':6,'actual_query_differs_from_old_visible':32}
    if dict(counts)!=expected:raise ValueError('unexpected M05 replay counts: '+str(dict(counts)))
    print('M05 replay '+str(dict(counts)))


if __name__=='__main__':main()
