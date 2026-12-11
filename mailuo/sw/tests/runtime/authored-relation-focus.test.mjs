import test from 'node:test';import assert from 'node:assert/strict';
import {authoredRelationFocusForNode,mergeAuthoredRelationFocus} from '../../apps/web-react/src/authored-relation-focus.ts';
const edges=[
{renderId:'a1',relationId:'r',displayId:'d1',endpointRenderIds:['n1','h1']},
{renderId:'a2',relationId:'r',displayId:'d1',endpointRenderIds:['n2','h1']},
{renderId:'a3',relationId:'r',displayId:'d1',endpointRenderIds:['n3','h1']},
{renderId:'b1',relationId:'r',displayId:'d2',endpointRenderIds:['n1','h2']},
{renderId:'b2',relationId:'r',displayId:'d2',endpointRenderIds:['n4','h2']},
{renderId:'c1',relationId:'other',displayId:'d3',endpointRenderIds:['n5','h3']}];
test('hover participant emphasizes all branches in its display',()=>assert.deepEqual([...authoredRelationFocusForNode('n2',edges)].sort(),['a1','a2','a3']));
test('same relation in distinct displays remains scoped to displays incident to hovered participant',()=>assert.deepEqual([...authoredRelationFocusForNode('n1',edges)].sort(),['a1','a2','a3','b1','b2']));
test('hover relation hub emphasizes its complete display',()=>assert.deepEqual([...authoredRelationFocusForNode('h2',edges)].sort(),['b1','b2']));
test('no hover or unrelated node returns neutral focus',()=>{assert.equal(authoredRelationFocusForNode(null,edges).size,0);assert.equal(authoredRelationFocusForNode('missing',edges).size,0);});
test('selection and hover focus are unioned without mutating selection',()=>{const selected=new Set(['c1']);const result=mergeAuthoredRelationFocus(selected,authoredRelationFocusForNode('n2',edges));assert.deepEqual([...result].sort(),['a1','a2','a3','c1']);assert.deepEqual([...selected],['c1']);});
