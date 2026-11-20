import React,{useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import fixture from '../../fixtures/authored-view-two-layers.json';
import {importPack,type PortablePack} from '../../../packages/package-io/src/index.js';
import type {AuthoredStylesConfig} from '../../../packages/core-model/src/index.js';
import {prepareWorkspaceBatch} from '../../../packages/workspace-commands/src/index.js';
import {AuthoredEdgeStylePanel,type EdgeStylePanelOperation,type EdgeStyleSaveContext} from '../../../apps/web-react/src/AuthoredEdgeStylePanel.js';
import type {EdgePanelTarget} from '../../../apps/web-react/src/authored-edge-style-panel-model.js';
import '../../../apps/web-react/src/style.css';

const storage='authored-edge-style-panel-test';
function initial():PortablePack{
  const data=structuredClone(fixture) as unknown as PortablePack;
  data.views[0]!.authoredStyles={format:'mailuo-authored-styles',version:1,edge:{
    defaults:{widthPx:1,line:'solid',color:'#112233',opacity:.8,roleLabels:false},
    layers:[{layerId:'layer:letters',style:{widthPx:2}}],
    rules:[
      {id:'private-rule-one',priority:10,match:{typeId:'fixture.correspondence'},style:{widthPx:3}},
      {id:'private-rule-two',priority:20,match:{typeId:'fixture.correspondence'},style:{widthPx:4}},
      {id:'private-rule-other',priority:30,match:{typeId:'unmatched.type'},style:{widthPx:20}},
    ],
    displays:[{displayId:'display:letter:letters',style:{widthPx:5},
      branches:[{branchId:'sender',style:{widthPx:6}}]}],
  }};
  const query=new URLSearchParams(location.search);
  const branchStyle=(data.views[0]!.authoredStyles as AuthoredStylesConfig).edge!.displays![0]!.branches![0]!.style;
  if(query.has('occupied'))data.views[0]!.authoredStyles={format:'other-extension',version:1,data:['keep']};
  if(query.has('mapping'))branchStyle.widthPx={fieldId:'weight',domain:[0,10],rangePx:[1,5],fallback:2};
  if(query.has('unresolved'))branchStyle.direction={fromRole:'sender',toRole:'unbound-role'};
  return data;
}
function Harness(){
  const [pack,setPack]=useState<PortablePack>(()=>JSON.parse(localStorage.getItem(storage)??'null')??initial());
  const [opened,setOpened]=useState(true),[fail,setFail]=useState(false);
  const [selection,setSelection]=useState<EdgePanelTarget>(()=>({displayId:'display:letter:letters',
    ...(new URLSearchParams(location.search).has('display')?{}:{branchId:'sender'})}));
  const imported=useMemo(()=>importPack(pack),[pack]);
  // Production import rejects malformed styles; pass one directly to the panel to exercise its guard.
  const panelView=useMemo(()=>{
    const copy=structuredClone(pack.views[0]!);
    if(new URLSearchParams(location.search).has('malformed'))
      (copy.authoredStyles as AuthoredStylesConfig).edge!.displays![0]!.branches![0]!.style.widthPx=-1;
    return copy;
  },[pack]);
  Object.assign(window,{__edgePanelHarness:{pack,selection,fail}});
  const save=async(operations:readonly EdgeStylePanelOperation[],expected:EdgeStyleSaveContext)=>{
    if(fail)throw Error('模拟写入失败');
    if(expected.expectedWorkspaceToken!==imported.editor||JSON.stringify(pack.views[0])!==JSON.stringify(expected.expectedView)||
      imported.editor.snapshot.revision!==expected.expectedGraphRevision)
      throw Error('视图或关系数据已变化');
    const prepared=prepareWorkspaceBatch(pack,operations),next=prepared.workspace as unknown as PortablePack;
    localStorage.setItem(storage,JSON.stringify(next));setPack(next);
    Object.assign(window,{__edgePanelLastBatch:structuredClone(operations),__edgePanelSaveContext:{
      expectedView:structuredClone(expected.expectedView),expectedGraphRevision:expected.expectedGraphRevision,
      expectedSelection:structuredClone(expected.expectedSelection)}});
  };
  return <div className="workspace">
    <div style={{padding:24}}>
      <h1>关系线样式测试</h1>
      <button type="button" onClick={()=>setOpened(true)}>重新打开面板</button>{' '}
      <button type="button" onClick={()=>setSelection({...selection,branchId:selection.branchId==='sender'?'recipient':'sender'})}>切换选中分支</button>{' '}
      <button type="button" onClick={()=>setFail(!fail)}>{fail?'允许保存':'模拟保存失败'}</button>{' '}
      <button type="button" onClick={()=>setPack(previous=>{
        const next=structuredClone(previous);next.views[0]!.label='其他操作修改的视图';return next;
      })}>模拟视图变化</button>{' '}
      <button type="button" onClick={()=>setPack(previous=>{
        const next=structuredClone(previous);next.relations[0]!.fields.alias='其他操作修改的关系';return next;
      })}>模拟关系变化</button>
    </div>
    {opened&&<AuthoredEdgeStylePanel view={panelView} snapshot={imported.editor.snapshot} selection={selection}
      workspaceToken={imported.editor}
      recordName={id=>id==='person:a'?'甲':id==='person:b'?'乙':'未知对象'}
      relationName={()=>'甲乙通信'} roleName={role=>({sender:'发件人',recipient:'收件人',author:'作者'}[role]??'其他角色')}
      relationTypeName={()=>'通信'} relationFieldName={(_type,id)=>id==='weight'?'权重':'别名'} onSave={save} onClose={()=>setOpened(false)}/>}
  </div>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
