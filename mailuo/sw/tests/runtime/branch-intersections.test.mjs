import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyBranchIntersection as classify} from '../../dist/layout-engine/src/branch-intersections.js';

const segment=(from,to,fromId,toId)=>({from:{x:from[0],y:from[1]},to:{x:to[0],y:to[1]},fromId,toId});
test('real shared endpoints are exempt while ordinary projected X and different identities count',()=>{
  assert.equal(classify(segment([0,0],[4,4],'a','hub'),segment([4,4],[8,0],'hub','b')),'none');
  assert.equal(classify(segment([0,0],[4,4],'a','b'),segment([0,4],[4,0],'c','d')),'cross');
  assert.equal(classify(segment([0,0],[4,4],'a','b'),segment([4,4],[8,0],'other','d')),'cross');
});
test('only the actual common end is exempt; later crossing and separate displays of one relation count',()=>{
  const first=[segment([0,0],[3,0],'shared','bend-a'),segment([3,0],[3,4],'bend-a','a')];
  const second=[segment([0,0],[2,2],'shared','bend-b'),segment([2,2],[4,2],'bend-b','b')];
  const types=first.flatMap(a=>second.map(b=>classify(a,b)));assert.equal(types.filter(type=>type==='cross').length,1);
  const a={...segment([0,0],[4,4],'display-1-a','display-1-b'),relationId:'same-relation',displayId:'one'};
  const b={...segment([0,4],[4,0],'display-2-a','display-2-b'),relationId:'same-relation',displayId:'two'};
  assert.equal(classify(a,b),'cross','distinct displays of one relation still cross');
});
test('collinear overlap is distinguished from a single shared junction',()=>{
  assert.equal(classify(segment([0,0],[4,0],'a','hub'),segment([2,0],[6,0],'b','c')),'overlap');
  assert.equal(classify(segment([0,0],[4,0],'a','hub'),segment([4,0],[6,0],'hub','b')),'none');
});
