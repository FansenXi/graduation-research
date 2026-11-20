import test from 'node:test';
import assert from 'node:assert/strict';
import * as view from '../../dist/view-engine/src/index.js';

const first={recordId:'person:a',renderId:'display:a:layer-0'};
const second={recordId:'person:a',renderId:'display:a:layer-1'};
const other={recordId:'person:b',renderId:'display:b:layer-0'};
function select(previous,target,mode){
  assert.equal(typeof view.updateCanvasSelection,'function','canvas selection requires a display-based contract');
  return view.updateCanvasSelection(previous,target,mode);
}
test('a plain click replaces the selection and a blank click clears it',()=>{
  assert.deepEqual(select([first,other],second,'replace'),[second]);
  assert.deepEqual(select([first,other],null,'replace'),[]);
});
test('modifier click toggles one display while keeping other layers and the original input',()=>{
  const previous=[first],before=structuredClone(previous);
  const both=select(previous,second,'toggle');
  assert.deepEqual(both,[first,second],'two displays of one record remain independently selectable');
  assert.deepEqual(previous,before);
  assert.deepEqual(select(both,other,'toggle'),[first,second,other]);
  assert.deepEqual(select(both,first,'toggle'),[second]);
  assert.deepEqual(select(both,null,'toggle'),both);
});
test('unlayered records use their record identity without merging distinct rendered displays',()=>{
  const legacy={recordId:'person:a'};
  assert.deepEqual(select([legacy],first,'toggle'),[legacy,first]);
  assert.deepEqual(select([legacy],{recordId:'person:a'},'toggle'),[]);
});
test('the selected display identity remains available when its layer is hidden later',()=>{
  const appearance={recordId:'person:a',renderId:'render:a:layer-0',nodeDisplayId:'display:a:layer-0'};
  const selection=select([],appearance,'replace');
  assert.deepEqual(select(selection,other,'toggle'),[appearance,other]);
  assert.equal(selection[0].nodeDisplayId,'display:a:layer-0');
});
