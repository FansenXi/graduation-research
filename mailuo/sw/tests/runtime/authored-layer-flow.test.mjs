import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const relation=fixture.relations[0];
relation.mailuoSemantics={format:'mailuo-relation-semantics',version:1,sourceRelationIds:[relation.id],fusionSeed:1,
  items:['one','two','three'].map(id=>({id,relationTypeId:relation.typeId,schemaVersion:1,roles:relation.roles,fields:{alias:id}}))};
const bundle=await build({bundle:true,platform:'browser',write:false,format:'iife',define:{'process.env.NODE_ENV':'"production"','import.meta.url':'"https://example.invalid/"'},
  loader:{'.css':'empty'},stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import {AuthoredLayerEditor} from './apps/web-react/src/AuthoredLayerEditor.tsx';
  function App(){
    const [data,setData]=React.useState(window.fixture);const [creating,setCreating]=React.useState(true);
    const view=data.views[0],config=view.authoredDisplay;
    const snapshot={records:new Map(data.records.map(r=>[r.id,r])),relations:new Map(data.relations.map(r=>[r.id,r])),sources:new Map()};
    window.actions=[];
    const action=async operation=>{
      window.actions.push(operation);let next=structuredClone(config);
      if(operation.type==='add-layer')next.layers.push({id:operation.id,name:operation.name,visible:true});
      if(operation.type==='add-node')next.nodeDisplays.push(operation.display);
      if(operation.type==='add-relation')next.relationDisplays.push(operation.display);
      window.lastAction=operation;setData({...data,views:[{...view,authoredDisplay:next}]});return next;
    };
    return <AuthoredLayerEditor view={view} snapshot={snapshot} projection={{}} initialLayerId={config.layers[0].id} focusNewLayerName={creating}
      recordName={id=>snapshot.records.get(id)?.fields.name??id} relationName={id=>id}
      recordOptions={data.records.map(r=>({id:r.id,label:r.fields.name}))} relationOptions={data.relations.map(r=>({id:r.id,label:r.id}))}
      relationTypes={data.schema.relationTypes} roleName={(_id,role)=>role} relationEvidence={()=>undefined}
      onAction={action} onPreviewRemoval={async()=>({blockers:[],removal:{}})} revisionToken="1" onMove={async()=>{}} onPreviewMove={async()=>({})}
      onHistory={async()=>{}} canUndo={false} canRedo={false} onClose={()=>setCreating(false)}/>;
  }
  createRoot(document.getElementById('app')).render(<App/>);
`}});

test('new layer is isolated; relation reference records a fixed selection only when chosen',async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE||'/usr/bin/chromium',args:['--no-sandbox']});
  try{
    const page=await browser.newPage();page.on('pageerror',error=>console.error(error));page.setDefaultTimeout(5000);await page.setContent('<div id="app"></div>');
    await page.evaluate(data=>{window.fixture=data;let serial=0;Object.defineProperty(crypto,'randomUUID',{value:()=>String(++serial)});},fixture);await page.addScriptTag({content:bundle.outputFiles[0].text});
    const panel=page.getByRole('complementary',{name:'图层编辑器'});
    await panel.getByLabel('新图层名称').fill('新章');
    assert.equal(await panel.getByLabel('图层名称',{exact:true}).count(),0);
    assert.equal(await panel.getByLabel('引用已有关系').count(),0);
    await panel.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await panel.getByLabel('图层名称',{exact:true}).inputValue(),fixture.views[0].authoredDisplay.layers[0].name);
    await panel.getByRole('button',{name:'新建图层',exact:true}).click();
    await panel.getByLabel('新图层名称').fill('新章');await panel.getByRole('button',{name:'添加图层',exact:true}).click();
    await panel.getByRole('status').filter({hasText:'新章'}).waitFor();
    const created=await page.evaluate(()=>window.lastAction);assert.equal(created.type,'add-layer');
    for(const id of ['person:a','person:b']){
      await panel.getByLabel('引用已有记录').selectOption(id);await panel.getByRole('button',{name:'添加节点',exact:true}).click();
    }
    await panel.getByLabel('引用已有关系').selectOption(relation.id);
    await panel.getByText('全部判断',{exact:true}).waitFor();
    await panel.getByRole('button',{name:'选择本处显示的判断'}).click();
    const dialog=page.getByRole('dialog',{name:'选择本处显示的判断'});const checks=dialog.getByRole('checkbox');
    await checks.nth(1).uncheck();await checks.nth(2).uncheck();await dialog.getByRole('button',{name:'应用',exact:true}).click();
    await panel.getByText('仅所选 1 / 3').waitFor();await panel.getByRole('button',{name:'添加连线',exact:true}).click();
    const added=await page.evaluate(()=>window.lastAction);assert.equal(added.type,'add-relation');assert.equal(added.display.layerId,created.id);
    assert.deepEqual(added.display.mailuoVisibleSemanticIds,['one']);
    await panel.getByLabel('引用已有关系').selectOption(relation.id);
    await panel.getByRole('button',{name:'添加连线',exact:true}).click();
    const all=await page.evaluate(()=>window.lastAction);assert.equal(all.type,'add-relation');
    assert.equal(all.display.mailuoVisibleSemanticIds,undefined);

  }finally{await browser.close();}
});
