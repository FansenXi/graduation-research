'use strict';
const assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const fixture=require('../fixtures/authored-view-two-layers.json');

const bytes=Buffer.from([0,255,42,10,128]);
const contextVersion=version=>({
  format:'mailuo-research-context',formatVersion:'0.1',
  context:{id:'context:test',typeId:'research.context',label:'合成语境',focusRecordIds:['person:a'],
    activityRecordIds:[],claimIds:['claim:1','claim:2'],sourceIds:['source:letter'],sectionIds:[],pathIds:[],anchorIds:[],viewIds:[],
    macroAnchorIds:['person:a','person:b'],status:'draft',author:'测试',version,
    createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',revisionHistory:[]},
  sections:[],memberships:[],anchors:[],paths:[],views:[],
  claims:[{id:'claim:1',contextId:'context:test',subjectIds:['person:a'],activityIds:[],statement:'合成陈述',
    evidence:{sourceIds:['source:letter'],relationIds:['relation:letter']},reviewStatus:'catalogued',author:'测试',createdAt:'2026-01-01T00:00:00Z',provenance:[{kind:'source',id:'source:letter'}]},
    {id:'claim:2',contextId:'context:test',subjectIds:[],activityIds:[],statement:'无单独出处字段的合成陈述',
      evidence:{sourceIds:[],relationIds:[]},reviewStatus:'inference',author:'测试',createdAt:'2026-01-01T00:00:00Z'}],
  opaqueContext:{retain:true},
});
const raw={...structuredClone(fixture),formatVersion:'0.5.2',
  schema:{...fixture.schema,opaqueSchema:{retain:[null,'原样']}},
  unknownRoot:{retain:{empty:[],value:null}},
  contexts:[contextVersion(2)],contextVersions:[contextVersion(1)],
  sourceVersions:[{sourceId:'source:letter',versionId:'old',pages:[{pageId:'p1',text:'甲乙'}]}],
  citations:[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'old',pageId:'p1',excerpt:'甲'},status:'unverified'}],
  exchange:{format:'mailuo-exchange',version:1,origin:{kind:'archive',name:'original.zip',size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')}}};
const origin=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5192/';

async function main(){
  const {importPack,importPackArchive,decodePackArchiveV2}=await import('../../dist/package-io/src/index.js');
  const browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext();
  const id='snapshot-'+randomUUID();
  async function open(query='?workspace='+id){
    const page=await context.newPage();
    // A same-origin blank document avoids loading the application's autosave.
    await page.route('**/__local-snapshot-contract__.txt*',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Snapshot contract</title>'}));
    await page.goto(new URL('/__local-snapshot-contract__.txt'+query,origin).href);
    await page.evaluate(async()=>{
      window.work=await import('/src/workspace.ts');
      window.snap=await import('/src/local-snapshots.ts');
    });
    return page;
  }
  try{
    const a=await open(),b=await open();
    await a.evaluate(async input=>{
      window.ws=await work.parseWorkspace(JSON.stringify(input));
      // Both undo and redo, including an undefined value retained in an old view state.
      const record=ws.editor.snapshot.records.get('person:a');
      ws.editor.transact([{type:'record.upsert',value:{...record,fields:{...record.fields,name:'第一次'}}}]);
      ws.editor.transact([{type:'record.upsert',value:{...ws.editor.snapshot.records.get('person:a'),fields:{name:'第二次'}}}]);
      ws.editor.undo();
      ws.viewEditor.transact([{type:'view.setting',key:'temporary',value:undefined}]);
      ws.viewEditor.transact([{type:'view.setting',key:'temporary',value:'现值'}]);
      ws=work.selectWorkspaceView(ws,'view:legacy');
      ws.viewEditor.transact([{type:'position.set',id:'person:b',x:23,y:42}]);
      ws=work.selectWorkspaceView(ws,'view:layers');
      ws.contexts[0].claims[0].sessionExtra={retain:['尚未保存',null]};
      await work.saveLocal(ws,work.localWorkspaceKey,'原工作区');
      window.originalSession=work.captureLocalWorkspace(ws);
      window.named=await snap.createLocalSnapshot(ws,'校订之前');
    },raw);
    const first=await a.evaluate(async()=>({named,links:await work.listSavedWorkspaces(),snapshots:await snap.listLocalSnapshots()}));
    assert.equal(first.snapshots.length,1);
    assert.deepEqual(first.links.map(link=>link.name),['原工作区'],'snapshot keys do not appear in the saved-workspace list');

    const exported=await a.evaluate(async()=>({
      json:await snap.exportLocalSnapshot(named.id,'json'),
      zip:Array.from(await snap.exportLocalSnapshot(named.id,'archive')),
      ordinaryHasMarker:Object.hasOwn(ws.exchangeState.raw,'mailuoLocalSnapshot'),
    }));
    const parsed=JSON.parse(exported.json),base=structuredClone(parsed);
    delete base.mailuoLocalSnapshot;
    assert.deepEqual(base.records[0].fields.name,'第一次');
    assert.deepEqual(base.exchange,raw.exchange);
    assert.deepEqual(base.schema.opaqueSchema,raw.schema.opaqueSchema);
    assert.deepEqual(base.unknownRoot,raw.unknownRoot);
    assert.deepEqual(base.sourceVersions,raw.sourceVersions);
    assert.deepEqual(base.citations,raw.citations);
    const expectedContexts=structuredClone(raw.contexts);
    expectedContexts[0].claims[0].sessionExtra={retain:['尚未保存',null]};
    assert.deepEqual(base.contexts,expectedContexts);
    assert.deepEqual(base.contextVersions,raw.contextVersions);
    assert.equal(exported.ordinaryHasMarker,false);
    assert.throws(()=>importPack(parsed),/unsupported package/);
    const zip=Buffer.from(exported.zip);
    assert.deepEqual((await decodePackArchiveV2(zip)).raw,parsed);
    assert.throws(()=>importPackArchive(zip),/invalid archive|unsupported/);
    await a.evaluate(async ({json,zip})=>{
      window.jsonImport=await snap.importLocalSnapshot(json);
      window.zipImport=await snap.importLocalSnapshot(Uint8Array.from(zip));
    },{json:exported.json,zip:exported.zip});
    assert.equal((await a.evaluate(()=>snap.listLocalSnapshots())).length,3);
    const badImports=await a.evaluate(async json=>{
      const cases=[];
      const unknown=JSON.parse(json);unknown.mailuoLocalSnapshot.futureField={keep:true};cases.push(unknown);
      const corrupted=JSON.parse(json);corrupted.mailuoLocalSnapshot.name='篡改后的名称';cases.push(corrupted);
      const normal=JSON.parse(json);delete normal.mailuoLocalSnapshot;cases.push(normal);
      const future=JSON.parse(json),marker=future.mailuoLocalSnapshot;
      marker.session[1].push(['futureSessionField',['s','must preserve']]);
      const current={...future};delete current.mailuoLocalSnapshot;
      const data=JSON.stringify({name:marker.name,createdAt:marker.createdAt,workspace:current,session:marker.session});
      marker.sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data)))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
      cases.push(future);
      const before=await snap.listLocalSnapshots(),messages=[];
      for(const item of cases){try{await snap.importLocalSnapshot(JSON.stringify(item));messages.push('');}catch(e){messages.push(e.message);}}
      return {before,after:await snap.listLocalSnapshots(),messages};
    },exported.json);
    assert.match(badImports.messages[0],/unsupported workspace.mailuoLocalSnapshot field: futureField/);
    assert.match(badImports.messages[1],/checksum mismatch/);
    assert.match(badImports.messages[2],/not a supported snapshot session/);
    assert.match(badImports.messages[3],/session contains state that cannot be restored without loss/);
    assert.deepEqual(badImports.after,badImports.before);

    // In-memory edits affect graph, view, source versions and citations.
    await a.evaluate(async()=>{
      ws.editor.transact([{type:'record.upsert',value:{...ws.editor.snapshot.records.get('person:a'),fields:{name:'未保存编辑'}}}]);
      ws.viewEditor.transact([{type:'position.set',id:'person:a',x:99,y:55}]);
      ws.exchangeState.raw.sourceVersions[0].pages[0].text='更新后';
      ws.exchangeState.raw.citations[0].status='confirmed';
      ws.contexts[0].claims[0].statement='修订中的合成陈述';
      ws.contextVersions[0].context.label='保留的旧版';
      window.liveBefore=work.captureLocalWorkspace(ws);
      window.preview=await snap.previewLocalSnapshotRestore(ws,named.id);
    });
    const changes=await a.evaluate(()=>preview.changes);
    for(const resource of ['records','views','contexts','contextVersions','sourceVersions','citations','editing.session','view.sessions'])
      assert.ok(changes.some(change=>change.resource===resource),resource);

    // A second browser instance changes the same persisted slot after preview.
    await b.evaluate(async()=>{
      window.other=await work.restoreLocal();
      if(!other.editor.snapshot.records.has('person:a'))throw Error('missing person:a in restored slot '+JSON.stringify({key:work.localWorkspaceKey,ids:[...other.editor.snapshot.records.keys()]}));
      other.editor.transact([{type:'record.upsert',value:{...other.editor.snapshot.records.get('person:a'),fields:{name:'另一个页面'}}}]);
      await work.saveLocal(other,work.localWorkspaceKey);
    });
    const beforeFailed=await a.evaluate(async()=>({links:await work.listSavedWorkspaces(),snapshots:await snap.listLocalSnapshots()}));
    const staleStored=await a.evaluate(async()=>{try{await snap.restoreLocalSnapshot(preview,()=>ws);return '';}catch(e){return e.message;}});
    assert.match(staleStored,/stored workspace changed/);
    assert.deepEqual(await a.evaluate(async()=>({links:await work.listSavedWorkspaces(),snapshots:await snap.listLocalSnapshots()})),beforeFailed);

    // Unsaved edits after the preview must also block restore without any writes.
    const staleLive=await a.evaluate(async()=>{
      window.preview=await snap.previewLocalSnapshotRestore(ws,named.id);
      ws.viewEditor.transact([{type:'position.set',id:'person:a',x:100,y:56}]);
      try{await snap.restoreLocalSnapshot(preview,()=>ws);return '';}catch(e){return e.message;}
    });
    assert.match(staleLive,/current workspace changed/);
    assert.deepEqual(await a.evaluate(async()=>({links:await work.listSavedWorkspaces(),snapshots:await snap.listLocalSnapshots()})),beforeFailed);
    await a.evaluate(async()=>{window.preview=await snap.previewLocalSnapshotRestore(ws,named.id);});
    await b.evaluate(async()=>{await work.saveLocal(other,work.localWorkspaceKey,'另一页面重命名');});
    const staleMetadata=await a.evaluate(async()=>{try{await snap.restoreLocalSnapshot(preview,()=>ws);return '';}catch(e){return e.message;}});
    assert.match(staleMetadata,/stored workspace metadata changed/);

    const restored=await a.evaluate(async()=>{
      window.liveBefore=work.captureLocalWorkspace(ws);
      window.preview=await snap.previewLocalSnapshotRestore(ws,named.id);
      window.result=await snap.restoreLocalSnapshot(preview,()=>ws);
      return {slot:result.slot,href:result.href,name:result.name,recovery:result.recovery,
        matches:JSON.stringify(work.captureLocalWorkspace(result.workspace))===JSON.stringify(originalSession),
        history:result.workspace.editor.exportSession(),views:result.workspace.viewEditors.map(editor=>editor.exportSession())};
    });
    assert.equal(restored.matches,true,'full graph and view sessions restored');
    assert.equal(restored.name,'校订之前（恢复）');
    assert.equal(restored.history.future.length,1);
    assert.equal(restored.views.length,2);
    assert.ok(restored.views[0].past.some(view=>Object.hasOwn(view,'temporary')&&view.temporary===undefined));
    const links=await a.evaluate(()=>work.listSavedWorkspaces());
    assert.equal(links.length,2);
    assert.ok(links.some(link=>link.name===restored.name&&link.href===restored.href));
    const concurrent=await a.evaluate(async()=>{
      const review=await snap.previewLocalSnapshotRestore(ws,named.id);
      const before=await snap.listLocalSnapshots();
      const attempts=await Promise.allSettled([snap.restoreLocalSnapshot(review,()=>ws),snap.restoreLocalSnapshot(review,()=>ws)]);
      let reused='';try{await snap.restoreLocalSnapshot(review,()=>ws);}catch(e){reused=e.message;}
      return {statuses:attempts.map(item=>item.status),failure:attempts.find(item=>item.status==='rejected').reason.message,
        reused,before,after:await snap.listLocalSnapshots()};
    });
    assert.deepEqual(concurrent.statuses.sort(),['fulfilled','rejected']);
    assert.match(concurrent.failure,/already in progress/);
    assert.match(concurrent.reused,/already used/);
    assert.equal(concurrent.after.length,concurrent.before.length+1);
    const c=await open(restored.href);
    const reloaded=await c.evaluate(async()=>{const ws=await work.restoreLocal();
      await work.saveLocal(ws);
      const savedAgain=await work.restoreLocal();
      return {
      name:ws.editor.snapshot.records.get('person:a').fields.name,
      viewIds:ws.viewEditors.map(editor=>editor.view.id),
      marker:Object.hasOwn(ws.exchangeState.raw,'mailuoLocalSnapshot'),
      undo:ws.editor.canUndo,redo:ws.editor.canRedo,
      originalBytes:ws.exchangeState.raw.exchange.origin.base64,
      contextExtra:savedAgain.contexts[0].claims[0].sessionExtra,
      emptyProvenance:savedAgain.contexts[0].claims[1].provenance,
    };});
    assert.deepEqual(reloaded,{name:'第一次',viewIds:['view:layers','view:legacy'],marker:false,undo:true,redo:true,
      originalBytes:raw.exchange.origin.base64,contextExtra:{retain:['尚未保存',null]},emptyProvenance:[]});
    const badReopen=await c.evaluate(async()=>{
      const db=await work.openLocalWorkspaceDb(),key=work.localWorkspaceKey;
      const original=await new Promise((resolve,reject)=>{
        const tx=db.transaction('workspaces','readonly'),request=tx.objectStore('workspaces').get(key);
        request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
      });
      const put=value=>new Promise((resolve,reject)=>{
        const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').put(value,key);
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
      });
      const altered=structuredClone(original);altered.exchangeState.raw.exchange.origin.sha256='0'.repeat(64);
      await put(altered);let message='';try{await work.restoreLocal();}catch(e){message=e.message;}
      await put(original);db.close();return message;
    });
    assert.match(badReopen,/resource checksum mismatch/);
    assert.equal(await b.evaluate(async()=>(await work.restoreLocal()).editor.snapshot.records.get('person:a').fields.name),'另一个页面');
    const recovered=await a.evaluate(async()=>{
      const review=await snap.previewLocalSnapshotRestore(ws,result.recovery.id);
      const recovered=await snap.restoreLocalSnapshot(review,()=>ws);
      return JSON.stringify(work.captureLocalWorkspace(recovered.workspace))===JSON.stringify(liveBefore);
    });
    assert.equal(recovered,true,'pre-restore unsaved session remains available as a named snapshot');
    for(const key of ['jsonImport','zipImport']){
      const importedSession=await a.evaluate(async key=>{
        const review=await snap.previewLocalSnapshotRestore(ws,window[key].id);
        const recovered=await snap.restoreLocalSnapshot(review,()=>ws);
        return JSON.stringify(work.captureLocalWorkspace(recovered.workspace))===JSON.stringify(originalSession);
      },key);
      assert.equal(importedSession,true,`${key} retains the full standalone session`);
    }

    // Both late snapshot replacement and a destination-key collision abort
    // the transaction, including the automatically-created recovery record.
    const atomic=await a.evaluate(async()=>{
      const db=await work.openLocalWorkspaceDb(),key=work.LOCAL_SNAPSHOT_PREFIX+encodeURIComponent(work.localWorkspaceKey)+':'+named.id;
      const get=()=>new Promise((resolve,reject)=>{
        const tx=db.transaction('workspaces','readonly'),request=tx.objectStore('workspaces').get(key);
        request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
      });
      const put=value=>new Promise((resolve,reject)=>{
        const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').put(value,key);
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
      });
      const keys=()=>new Promise((resolve,reject)=>{
        const tx=db.transaction('workspaces','readonly'),request=tx.objectStore('workspaces').getAllKeys();
        request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
      });
      const original=await get(),review=await snap.previewLocalSnapshotRestore(ws,named.id);
      await put({...original,name:'已被替换'});
      const before=await keys();let changed='';
      try{await snap.restoreLocalSnapshot(review,()=>ws);}catch(e){changed=e.message;}
      const after=await keys();await put(original);
      const collisionReview=await snap.previewLocalSnapshotRestore(ws,named.id);
      const originalRandom=crypto.randomUUID.bind(crypto),existing=work.localWorkspaceKey.slice('workspace:'.length);
      let calls=0,collision='';
      Object.defineProperty(crypto,'randomUUID',{configurable:true,value:()=>++calls===1?originalRandom():existing});
      const preCollision=await keys();
      try{await snap.restoreLocalSnapshot(collisionReview,()=>ws);}catch(e){collision=e.name;}
      finally{delete crypto.randomUUID;}
      const postCollision=await keys();db.close();
      return {changed,before,after,collision,preCollision,postCollision};
    });
    assert.match(atomic.changed,/snapshot changed since preview/);
    assert.deepEqual(atomic.after,atomic.before);
    assert.equal(atomic.collision,'ConstraintError');
    assert.deepEqual(atomic.postCollision,atomic.preCollision,'failed destination creation rolls back the recovery snapshot');

    const unsupportedSymbol=await a.evaluate(async()=>{
      const before=await snap.listLocalSnapshots(),key=Symbol('custom'),claim=ws.contexts[0].claims[0];
      claim[key]='unrepresentable';let message='';
      try{await snap.createLocalSnapshot(ws,'符号字段');}catch(e){message=e.message;}
      finally{delete claim[key];}
      return {before,after:await snap.listLocalSnapshots(),message};
    });
    assert.match(unsupportedSymbol.message,/unsupported local session symbol/);
    assert.deepEqual(unsupportedSymbol.after,unsupportedSymbol.before);

    // Checksum failure and an occupied extension both fail without modifying originals.
    const corrupt=await a.evaluate(async()=>{
      const item=await snap.createLocalSnapshot(ws,'完整性检查');
      const db=await work.openLocalWorkspaceDb();
      await new Promise((resolve,reject)=>{
        const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces');
        const key=work.LOCAL_SNAPSHOT_PREFIX+encodeURIComponent(work.localWorkspaceKey)+':'+item.id;
        const get=store.get(key);get.onsuccess=()=>{get.result.sha256='0'.repeat(64);store.put(get.result,key);};
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
      });db.close();
      try{await snap.exportLocalSnapshot(item.id,'json');return '';}catch(e){return e.message;}
    });
    assert.match(corrupt,/checksum mismatch/);
    const occupied=await a.evaluate(async()=>{
      ws.exchangeState.raw.mailuoLocalSnapshot={owner:'third-party'};
      const item=await snap.createLocalSnapshot(ws,'已有扩展');
      try{await snap.exportLocalSnapshot(item.id,'json');return '';}catch(e){return e.message;}
    });
    assert.match(occupied,/mailuoLocalSnapshot is occupied/);

    const empty=await open('?workspace=empty-'+randomUUID());
    const emptyResult=await empty.evaluate(async()=>{
      const pack={format:'mailuo-workspace',formatVersion:'0.5.2',id:'schema-only',schema:{recordTypes:[],relationTypes:[]},
        records:[],relations:[],sources:[],views:[],exchange:{format:'mailuo-exchange',version:1}};
      const ws=await work.parseWorkspace(JSON.stringify(pack));
      const item=await snap.createLocalSnapshot(ws,'空视图');
      const preview=await snap.previewLocalSnapshotRestore(ws,item.id);
      const result=await snap.restoreLocalSnapshot(preview,()=>ws);
      return {implicit:result.workspace.implicitView,views:work.serializeWorkspace(result.workspace).views};
    });
    assert.deepEqual(emptyResult,{implicit:true,views:[]});
    const unsupported=await empty.evaluate(async()=>{
      const ws=await work.restoreLocal();
      // The original slot is intentionally untouched; use the live blank workspace.
      const fresh=ws??await work.loadInitial(null);
      fresh.viewEditor.transact([{type:'view.setting',key:'unsupported',value:undefined}]);
      const before=await snap.listLocalSnapshots();let message='';
      try{await snap.createLocalSnapshot(fresh,'不可序列化');}catch(e){message=e.message;}
      const after=await snap.listLocalSnapshots();return {before,after,message};
    });
    assert.match(unsupported.message,/cannot be represented in a portable workspace/);
    assert.deepEqual(unsupported.after,unsupported.before);

    const legacy=await open('?workspace=legacy-'+randomUUID());
    const legacyResult=await legacy.evaluate(async input=>{
      const ws=await work.parseWorkspace(JSON.stringify(input));
      const item=await snap.createLocalSnapshot(ws,'旧工作区');
      const exported=JSON.parse(await snap.exportLocalSnapshot(item.id,'json'));
      const preview=await snap.previewLocalSnapshotRestore(ws,item.id);
      const result=await snap.restoreLocalSnapshot(preview,()=>ws);
      return {formatVersion:exported.formatVersion,views:work.serializeWorkspace(result.workspace).views,
        normalVersion:work.serializeWorkspace(result.workspace).formatVersion};
    },fixture);
    assert.equal(legacyResult.formatVersion,'0.5.2');
    assert.equal(legacyResult.normalVersion,'0.5.1');
    assert.deepEqual(legacyResult.views,fixture.views);
    console.log('PASS browser named snapshots: independent tabs, atomic stale checks, full undo/redo and views, V2 JSON/ZIP, provenance, recovery and integrity');
  }finally{await context.close();await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
