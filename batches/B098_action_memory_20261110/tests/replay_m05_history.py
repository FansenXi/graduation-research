"""Rebuild M05 history from the four verified B096 role-local traces on CPU."""
import argparse
from collections import Counter
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
sys.path[:0]=[str(ROOT/'src'),str(BATCH)]
import extract
from trajectory_game.recording import _payload
from trajectory_game.role_memory import ActionMemory


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--source',type=Path,default=BATCH/'work/source_b096')
    args=parser.parse_args();counts=Counter();original=ActionMemory.snapshot

    def checked(memory,frame):
        result=memory.m05_history(frame);current,window=original(memory,frame)
        counts[result['initialization_status']]+=1
        expected_init=None;expected_policy=[]
        for event in memory.events:
            if event.ended_frame is None:continue
            first_policy=None
            for activation in event.intent_activations:
                if activation['origin']=='initialization':
                    expected_init={'action':event.action,'frame':activation['activated_frame'],'origin':'initialization'}
                elif first_policy is None:first_policy=activation['activated_frame']
            if first_policy is not None:
                expected_policy.append({'action':event.action,'frame':first_policy,'origin':'activation'})
        if (_payload(result['initialization'])!=expected_init or
                _payload(result['policy_events'])!=expected_policy[-5:]):
            raise ValueError('M05 history differs from the observed role event chain')
        if result['initialization_status']=='completed' and not any(
                activation['origin']=='initialization' for event in window for activation in event.intent_activations):
            counts['completed_outside_old_window']+=1
        return current,window

    ActionMemory.snapshot=checked
    try:
        with TemporaryDirectory(prefix='m05-history-replay-',dir=BATCH/'work') as output:
            for run in extract.RUNS:
                for case in extract.CASES:
                    samples,missing,audit=extract.extract_case(args.source/run/case,Path(output),run,case)
                    if missing or audit['replay_failure'] is not None or len(samples)!=17:
                        raise ValueError('incomplete verified B096 query history: '+run+'/'+case)
    finally:ActionMemory.snapshot=original
    if counts['active']+counts['completed']+counts['unknown']!=68:
        raise ValueError('B096 query coverage mismatch')
    print('historical_queries=68 initialization_status='+str(dict(counts)))


if __name__=='__main__':main()
