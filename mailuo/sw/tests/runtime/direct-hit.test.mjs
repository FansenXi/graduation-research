import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sharedDirectHit} from '../../apps/web-react/src/network-display.ts';
const hit=(renderId,relationId='r')=>({renderId,relationId,distanceSquared:0});
const endpoints={a:{displayId:'d',participantId:'x'},b:{displayId:'d',participantId:'y'},
  c:{displayId:'other',participantId:'y'},d:{displayId:'d',participantId:'x'}};
const pick=(ids,direct=true)=>sharedDirectHit(ids,key=>endpoints[key],()=>direct);
test('a direct midpoint identifies the whole link without choosing either participant',()=>{
  assert.deepEqual(pick([hit('a'),hit('b')]),{relationId:'r',displayId:'d'});
  assert.deepEqual(pick([hit('b'),hit('a')]),{relationId:'r',displayId:'d'});
});
test('keep branch-level selection and genuine ambiguities',()=>{
  for(const lines of [[],[hit('a')],[hit('a'),hit('b','second')],[hit('a'),hit('c')],[hit('a'),hit('d')],
    [hit('a'),hit('missing')],[hit('a'),hit('b'),hit('c')]])assert.equal(pick(lines),undefined);
  assert.equal(pick([hit('a'),hit('b')],false),undefined);
});
