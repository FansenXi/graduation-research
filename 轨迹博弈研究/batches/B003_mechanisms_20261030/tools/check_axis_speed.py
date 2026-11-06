"""Check temporal order, stationary updates and identical-prefix estimates."""
from pathlib import Path
import hashlib
import json
import sys

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'prototypes'))
from axis_speed import AxisSpeed

a=AxisSpeed();b=AxisSpeed();prefix=[(0.,3.),(.05,3.),(.1,0.),(.15,0.),(.2,0.),(.25,0.)]
assert [a.update(*x) for x in prefix]==[b.update(*x) for x in prefix]
assert a.speed==0.
assert a.update(.3,4.)>0 and b.update(.3,0.)==0.
try:a.update(.3,2.)
except ValueError:pass
else:raise AssertionError('A repeated timestamp was accepted')
try:AxisSpeed().update(0.,float('nan'))
except ValueError:pass
else:raise AssertionError('A non-finite speed was accepted')
batch=Path(__file__).resolve().parents[1]
result={'status':'passed','checks':['identical observed prefixes','stationary interval','restart','observation ordering','finite inputs'],
    'source_sha256':{p.relative_to(batch).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in [Path(__file__),batch/'prototypes/axis_speed.py']}}
(batch/'records/axis_speed_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
print('passed: identical prefixes, stationary interval, restart and observation ordering')
