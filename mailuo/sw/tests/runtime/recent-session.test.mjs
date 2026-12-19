import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmedEditTime,lastEditedSession,rememberEdit} from '../../apps/web-react/src/recent-session.ts';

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

test('confirmed edit times coalesce, survive pagehide and follow only the matching session and revision',t=>{
  const values=new Map(),writes=[];
  const mock=(key,value)=>{
    const original=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(original)Object.defineProperty(globalThis,key,original);else delete globalThis[key];});
  };
  const page=new EventTarget();
  mock('window',page);
  mock('localStorage',{getItem:key=>values.get(key)??null,setItem:(key,value)=>{writes.push([key,value]);values.set(key,value);}});
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-11-23T08:00:00Z')});
  for(let n=1;n<=300;n++){t.mock.timers.tick(3);rememberEdit('main','a',n);}
  assert.equal(writes.length,1);
  assert.equal(confirmedEditTime('main','a',300),null);
  t.mock.timers.tick(40);
  page.dispatchEvent(new Event('pagehide'));
  assert.equal(writes.length,2);
  assert.equal(confirmedEditTime('main','a',300),'2026-11-23T08:00:00.900Z');
  assert.equal(confirmedEditTime('main','a',301),null);
  assert.equal(confirmedEditTime('main','b',300),null);
  t.mock.timers.tick(2000);
  assert.equal(writes.length,2);
  rememberEdit('main','a',301);t.mock.timers.tick(1500);
  assert.equal(writes.length,3);
  assert.equal(confirmedEditTime('main','a',301),'2026-11-23T08:00:02.940Z');
  rememberEdit('main','a',302);
  values.set(writes[0][0],'other');
  page.dispatchEvent(new Event('pagehide'));
  assert.equal(writes.length,3);
  assert.equal(lastEditedSession('main'),'other');
  values.set(writes[1][0],'{');
  assert.equal(confirmedEditTime('main','a',301),null);
  rememberEdit('main','other',0);
  t.mock.timers.tick(1500);
  assert.equal(confirmedEditTime('main','other',0),'2026-11-23T08:00:04.440Z');
});
