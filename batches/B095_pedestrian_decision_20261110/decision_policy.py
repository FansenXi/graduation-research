"""Actor-local memory and an interpretable visual decision reference."""
from hashlib import sha256
import math

ACTIONS = ('PROCEED', 'STOP', 'RETREAT', 'SIDE_LEFT', 'SIDE_RIGHT')


class DecisionMemory:
    def __init__(self):
        self.history = []

    def snapshot(self, now):
        return [{'action': item['action'], 'seconds_ago': round(now-item['time_s'], 3)}
                for item in self.history[-5:]]

    def advance(self, now, action):
        assert action in ACTIONS and (not self.history or now > self.history[-1]['time_s'])
        self.history.append({'time_s': now, 'action': action})


def visual_tracks(clip, cutoff_index):
    """Recompute features from the prefix; never read an aggregate from the future."""
    assert 0 <= cutoff_index < len(clip['frames'])
    width, height = clip['camera']['width'], clip['camera']['height']
    now = clip['frames'][cutoff_index]['offset_seconds']
    result = []
    for track in clip['tracks']:
        samples = [s for s in track['samples'] if s['frame_index'] <= cutoff_index]
        if not samples:
            continue
        samples.sort(key=lambda s: s['frame_index'])
        last = samples[-1]
        if now-last['offset_seconds'] > 0.4:
            continue
        def scale(s):
            x1,y1,x2,y2 = s['box']
            return math.sqrt(max((x2-x1)*(y2-y1), 1.0)/(width*height))
        x1,y1,x2,y2 = last['box']
        times = [s['offset_seconds'] for s in samples]
        logs = [math.log(scale(s)) for s in samples]
        mean_t, mean_log = sum(times)/len(times), sum(logs)/len(logs)
        denom = sum((t-mean_t)**2 for t in times)
        trend = sum((t-mean_t)*(y-mean_log) for t,y in zip(times,logs))/denom if denom > 1e-8 else None
        result.append({'track_id': track['track_id'], 'label': last['label'],
                       'center_x_fraction': round((x1+x2)/(2*width), 4),
                       'image_size_fraction': round(scale(last), 5),
                       'log_size_rate_per_s': None if trend is None else round(trend, 5),
                       'last_observed_offset_s': last['offset_seconds'],
                       'observations': len(samples), 'detector_confidence': round(last['score'], 4)})
    return result


class VisualHypothesisPolicy:
    """Transparent research reference; scores are initial, uncalibrated hypotheses."""
    def decide(self, tracks, profile, memory, key):
        risks = []
        for item in tracks:
            growth = item['log_size_rate_per_s']
            approach = 0.5 if growth is None else 1/(1+math.exp(-max(-8,min(8,4*growth))))
            risk = min(1.0, 1.8*item['image_size_fraction'] + 0.7*max(growth or 0,0))
            risks.append({'track_id': item['track_id'], 'approach_belief': round(approach,4), 'risk': round(risk,4)})
        risk = max((r['risk'] for r in risks), default=0.15)
        progress = 1.25 if profile == 'hurried' else 1.0
        last = memory[-1]['action'] if memory else None
        scores = {'PROCEED': progress-1.8*risk, 'STOP': -0.15+0.4*risk,
                  'RETREAT': -0.5+0.75*risk, 'SIDE_LEFT': -0.48+0.5*risk,
                  'SIDE_RIGHT': -0.48+0.5*risk}
        if last in scores:
            scores[last] += 0.15
        noise = {}
        for action in ACTIONS:
            bits = int.from_bytes(sha256(f'{key}|{action}'.encode()).digest()[:8], 'big')
            u = (bits+0.5)/(2**64)
            noise[action] = -0.18*math.log(-math.log(u))
        chosen = max(ACTIONS, key=lambda action: scores[action]+noise[action])
        return {'action': chosen, 'risk': round(risk,4), 'track_beliefs': risks,
                'scores': {k: round(v,4) for k,v in scores.items()},
                'noise': {k: round(v,4) for k,v in noise.items()}}
