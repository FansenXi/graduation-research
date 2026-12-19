import test from 'node:test';
import assert from 'node:assert/strict';
import {lastEditedSession,rememberEdit} from '../../apps/web-react/src/recent-session.ts';

test('a project remembers the last edited session across switches, writing only when that session changes',t=>{
  const values=new Map();let writes=0;
  const original=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  t.after(()=>{if(original)Object.defineProperty(globalThis,'localStorage',original);else delete globalThis.localStorage;});
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>values.get(key)??null,
    setItem:(key,value)=>{writes++;values.set(key,value);},
  }});
  rememberEdit('main','a');rememberEdit('main','a');
  assert.equal(writes,1);
  rememberEdit('main','b');rememberEdit('other','x');rememberEdit('main','a');
  assert.equal(lastEditedSession('main'),'a');
  assert.equal(lastEditedSession('other'),'x');
  assert.equal(lastEditedSession('new'),null);
  assert.equal(writes,4);
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw Error('storage disabled');}});
  assert.doesNotThrow(()=>rememberEdit('main','b'));
  assert.equal(lastEditedSession('main'),null);
});
