"""Randomness indexed by participant, frame and purpose."""
import hashlib
import math
__all__=['KeyedRandom']

class KeyedRandom:
    def __init__(self,episode_seed:int):
        if type(episode_seed)is not int:raise ValueError('seed must be an integer')
        self.episode_seed=episode_seed
    def uniform(self,actor_id,frame,purpose,draw_index=0)->float:
        key=f'{self.episode_seed}|{actor_id}|{frame}|{purpose}|{draw_index}'.encode()
        return (int.from_bytes(hashlib.sha256(key).digest()[:8],'big')+.5)/2**64
    def normal(self,actor_id,frame,purpose,draw_index=0)->float:
        u=self.uniform(actor_id,frame,purpose+'.u',draw_index);v=self.uniform(actor_id,frame,purpose+'.v',draw_index)
        return math.sqrt(-2*math.log(max(1e-15,u)))*math.cos(2*math.pi*v)
