"""Check channel decoding, invisible-state access and track clock semantics."""
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import sys
import numpy as np


BATCH=Path(__file__).resolve().parents[1];sys.path.insert(0,str(BATCH))
from visibility import visible_pixels,Measurement,VisibleTrack


def main():
    image=np.zeros((256,256,4),np.uint8);ids=np.arange(65536,dtype=np.uint32).reshape(256,256)
    image[:,:,0]=(ids>>8).astype(np.uint8);image[:,:,1]=(ids&255).astype(np.uint8);image[:,:,2]=12;image[:,:,3]=255
    checks=0
    for actor_id in [1,20,55,255,256,4096,14100,65535]:
        result=visible_pixels(image,actor_id,(12,));y,x=divmod(actor_id,256)
        assert result=={'pixel_count':1,'pixel_bounds_xyxy':[x,y,x,y],'semantic_pixel_counts':{'12':1}};checks+=1
    assert visible_pixels(image,14100,(19,))['pixel_count']==0;checks+=1
    # RGB[12,20,55] is BGRA[55,20,12,255] and encodes actor20+256*55.
    example=np.array([[[55,20,12,255]]],dtype=np.uint8)
    assert visible_pixels(example,14100,(12,))['pixel_count']==1;checks+=1
    track=VisibleTrack(2,.5);calls=[]
    def hidden_reader():raise AssertionError('Invisible state was accessed')
    first=track.update(100,0.,0,hidden_reader);assert first.sample is None and first.age_s is None and not first.valid_for_planning;checks+=1
    first=track.update(101,.05,1,hidden_reader);assert first.sample is None;checks+=1
    def measure():calls.append(102);return Measurement(102,.1,22.,4.2,0.,0.)
    visible=track.update(102,.1,2,measure);assert calls==[102] and visible.visible and visible.age_s==0.;checks+=1
    held=track.update(103,.15,0,hidden_reader);assert held.sample==visible.sample and abs(held.age_s-.05)<1e-8 and held.valid_for_planning;checks+=1
    expired=track.update(113,.65,0,hidden_reader);assert expired.sample==visible.sample and not expired.valid_for_planning and abs(expired.age_s-.55)<1e-8;checks+=1
    recovered=track.update(114,.7,3,lambda:Measurement(114,.7,22.,3.,0.,-1.3));assert recovered.sample.lateral_m==3. and recovered.age_s==0. and recovered.valid_for_planning;checks+=1
    before=track.last;rejected=0
    invalid=[lambda:visible_pixels(image,65536,(12,)),lambda:visible_pixels(image,0,(12,)),lambda:visible_pixels(image.astype(float),1,(12,)),
        lambda:visible_pixels(image[:,:,:3],1,(12,)),lambda:visible_pixels(image,1,(12,12)),lambda:visible_pixels(image,1,(256,)),
        lambda:VisibleTrack(0),lambda:VisibleTrack(2,float('nan')),lambda:Measurement(1,0.,float('inf'),0.,0.,0.),
        lambda:track.update(114,.75,0,hidden_reader),lambda:track.update(115,.6,0,hidden_reader),lambda:track.update(115,.75,-1,hidden_reader),
        lambda:track.update(115,.75,2,lambda:Measurement(116,.75,0.,0.,0.,0.))]
    for run in invalid:
        try:run()
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid input accepted')
    assert track.last==before and track.last_frame==114
    result={'status':'passed','execution':'local CPU fixtures','semantic_and_track_checks':checks,'invalid_inputs_rejected':rejected,
        'invisible_world_reader_calls':0,'cold_start':asdict(first),'expired':asdict(expired),'reacquired':asdict(recovered),
        'source_sha256':hashlib.sha256((BATCH/'visibility.py').read_bytes()).hexdigest(),'check_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (BATCH/'records').mkdir(exist_ok=True);(BATCH/'records/visibility_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in result.items() if k not in ['cold_start','expired','reacquired']}))


if __name__=='__main__':main()
