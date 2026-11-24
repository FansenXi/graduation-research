import {test} from 'node:test';
import assert from 'node:assert/strict';
import {NavigationModel} from '../../dist/spatial-engine/src/index.js';

test('navigation keeps the real view and only an explicitly entered object',()=>{
  const positions=new Map([['telescope',[1,2,0]],['other',[8,9,0]]]);
  const nav=new NavigationModel('view:current');
  assert.equal(nav.context({cameraPosition:[0,0,1],cameraTarget:[0,0,0],scale:1,focusIds:[]}).activeViewId,'view:current');
  nav.enterDetail(undefined);
  assert.equal(nav.entry,undefined);assert.deepEqual(nav.breadcrumbs(),[]);assert.equal(nav.explicitReturn(positions),null);
  nav.enterDetail('other');
  assert.deepEqual(nav.explicitReturn(positions),{targetViewId:'view:current',projectedFocus:[8,9,0],emphasizedRecordIds:['other'],transitions:[],reason:'explicit-return'});
  nav.enterDetail('telescope');assert.deepEqual(nav.explicitReturn(positions).emphasizedRecordIds,['telescope']);
  nav.enterDetail(undefined);assert.equal(nav.explicitReturn(positions),null);
});
