import {useMemo,useState} from 'react';
import type {AuthoredDisplayConfig,AuthoredRelationBranch,AuthoredViewNodeDisplay,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {inspectAuthoredDisplay,moveAuthoredLayer,planAuthoredLayerRemoval} from '../../../packages/view-engine/src/index.js';

type Props={
  view:ViewDefinition;
  snapshot:GraphSnapshot;
  recordName:(id:string)=>string;
  relationName:(id:string)=>string;
  onSave:(config:AuthoredDisplayConfig)=>Promise<void>;
  onHistory:(direction:'undo'|'redo')=>Promise<void>;
  canUndo:boolean;
  canRedo:boolean;
  initialNodeDisplayId?:string;
  onClose:()=>void;
};

const initialConfig=():AuthoredDisplayConfig=>({
  format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[],
});
const newId=(prefix:string)=>`${prefix}:${crypto.randomUUID()}`;

export function AuthoredLayerEditor({view,snapshot,recordName,relationName,onSave,onHistory,canUndo,canRedo,initialNodeDisplayId,onClose}:Props){
  const inspection=useMemo(()=>inspectAuthoredDisplay(view),[view]);
  const [draft,setDraft]=useState<AuthoredDisplayConfig>(()=>inspection.status==='authored'?structuredClone(inspection.config):initialConfig());
  const initialNode=draft.nodeDisplays.find(node=>node.id===initialNodeDisplayId);
  const [layerId,setLayerId]=useState(initialNode?.layerId??draft.layers[0]?.id??'');
  const [newName,setNewName]=useState('');
  const [recordId,setRecordId]=useState('');
  const [nodeId,setNodeId]=useState(initialNode?.id??'');
  const [x,setX]=useState(initialNode?.position?String(initialNode.position.x):'');
  const [y,setY]=useState(initialNode?.position?String(initialNode.position.y):'');
  const [relationId,setRelationId]=useState('');
  const [bindings,setBindings]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [confirmRemoval,setConfirmRemoval]=useState(false);
  const layerIndex=draft.layers.findIndex(item=>item.id===layerId);
  const layer=draft.layers[layerIndex];
  const removal=confirmRemoval&&layer?planAuthoredLayerRemoval(draft,layer.id):undefined;
  const affectedLayers=removal&&new Set([
    ...removal.removedRelationDisplays.map(display=>display.layerId),...removal.removedBranches.map(branch=>branch.layerId),
  ].filter(id=>id!==layerId));
  const node=draft.nodeDisplays.find(item=>item.id===nodeId&&item.layerId===layerId);
  const relation=snapshot.relations.get(relationId);
  const layerNodes=draft.nodeDisplays.filter(item=>item.layerId===layerId);
  const layerRelations=draft.relationDisplays.filter(item=>item.layerId===layerId);

  function nodeLabel(display:AuthoredViewNodeDisplay){
    const name=recordName(display.entityId);
    return draft.nodeDisplays.some(other=>other.id!==display.id&&other.layerId===display.layerId&&other.entityId===display.entityId)
      ? `${name} · ${display.id.slice(-6)}` : name;
  }

  function pickNode(display:AuthoredViewNodeDisplay|undefined){
    setNodeId(display?.id??'');
    setX(display?.position?String(display.position.x):'');
    setY(display?.position?String(display.position.y):'');
  }
  function selectLayer(id:string){
    setLayerId(id);pickNode(undefined);setRecordId('');setRelationId('');setBindings({});setConfirmRemoval(false);
  }
  function addLayer(){
    const name=newName.trim();
    if(!name)return;
    const id=newId('layer');
    setDraft({...draft,layers:[...draft.layers,{id,name,visible:true}]});
    setNewName('');selectLayer(id);
  }
  function addObject(){
    if(!layer||!snapshot.records.has(recordId))return;
    const display={id:newId('node'),entityId:recordId,layerId};
    setDraft({...draft,nodeDisplays:[...draft.nodeDisplays,display]});
    pickNode(display);setRecordId('');
  }
  function removeNode(){
    if(!node)return;
    if(draft.relationDisplays.some(display=>display.branches.some(branch=>branch.nodeDisplayId===node.id))){
      setError('请先移除引用此节点显示的关系显示');return;
    }
    setDraft({...draft,nodeDisplays:draft.nodeDisplays.filter(display=>display.id!==node.id)});
    pickNode(undefined);setError('');
  }
  function savePosition(fixed:boolean){
    if(!node)return;
    const point={x:Number(x),y:Number(y)};
    if(fixed&&(!x.trim()||!y.trim()||!Number.isFinite(point.x)||!Number.isFinite(point.y))){
      setError('请输入有限的横、纵坐标');return;
    }
    const updated={...node,fixed};
    if(fixed)updated.position=point;
    else delete updated.position;
    setDraft({...draft,nodeDisplays:draft.nodeDisplays.map(display=>display.id===node.id?updated:display)});
    pickNode(updated);setError('');
  }

  const participants=relation?Object.entries(relation.roles).flatMap(([role,ids])=>
    [...new Set(ids)].map(id=>({role,id,key:JSON.stringify([role,id])}))):[];
  function addRelation(){
    if(!layer||!relation)return;
    const branches:AuthoredRelationBranch[]=participants.flatMap(({role,id,key})=>{
      const display=draft.nodeDisplays.find(item=>item.id===bindings[key]&&item.entityId===id);
      return display?[{id:newId('branch'),role,participantId:id,nodeDisplayId:display.id}]:[];
    });
    if(!branches.length){setError('请为要显示的角色选择已有节点');return;}
    setDraft({...draft,relationDisplays:[...draft.relationDisplays,{id:newId('display'),relationId:relation.id,layerId,branches}]});
    setRelationId('');setBindings({});setError('');
  }
  async function save(){
    if(busy)return;
    setBusy(true);setError('');
    try{await onSave(draft);onClose();}
    catch(cause){setError(String(cause));}
    finally{setBusy(false);}
  }
  async function restore(direction:'undo'|'redo'){
    setBusy(true);setError('');
    try{await onHistory(direction);onClose();}
    catch(cause){setError(String(cause));}
    finally{setBusy(false);}
  }

  const hasChanges=inspection.status==='authored'?JSON.stringify(inspection.config)!==JSON.stringify(draft):!!draft.layers.length;
  return <aside className="inspector authored-layer-editor" aria-label="图层编辑器">
    <div className="inspector-title"><span>图层编辑</span><button type="button" aria-label="关闭图层编辑" disabled={busy} onClick={onClose}>×</button></div>
    <div className="form">
      {inspection.status==='occupied'?<p role="alert">当前视图的作者图层字段由其他扩展占用。</p>:<>
        <p className="help">修改保存到「{typeof view.label==='string'&&view.label?view.label:view.id}」。</p>
        <fieldset className="layer-editor-group" disabled={busy}>
          <legend>图层</legend>
          <label className="field">新图层名称<input value={newName} onChange={event=>setNewName(event.target.value)}/></label>
          <button type="button" className="zoom-chip" disabled={!newName.trim()} onClick={addLayer}>添加图层</button>
          {!!draft.layers.length&&<label className="field">正在编辑的图层<select value={layerId} onChange={event=>selectLayer(event.target.value)}>
            {draft.layers.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>}
          {layer&&<label className="field">图层名称<input value={layer.name} onChange={event=>{
            const name=event.target.value;
            setDraft({...draft,layers:draft.layers.map(item=>item.id===layerId?{...item,name}:item)});
          }}/></label>}
          {layer&&<div className="layer-order-controls" aria-label="图层顺序">
            <span>第 {layerIndex+1} 层，共 {draft.layers.length} 层</span>
            <button type="button" className="zoom-chip" disabled={layerIndex===0} onClick={()=>setDraft(moveAuthoredLayer(draft,layer.id,layerIndex-1))}>上移图层</button>
            <button type="button" className="zoom-chip" disabled={layerIndex===draft.layers.length-1} onClick={()=>setDraft(moveAuthoredLayer(draft,layer.id,layerIndex+1))}>下移图层</button>
            <button type="button" className="zoom-chip destructive-action" onClick={()=>setConfirmRemoval(true)}>删除图层</button>
          </div>}
          {removal&&layer&&<section className="layer-remove-preview" aria-label="删除图层影响">
            <p>移除「{layer.name}」后，当前视图将少 {removal.removedNodeDisplays.length} 个节点显示、{removal.removedRelationDisplays.length} 个关系显示。其余关系显示将移除 {removal.removedBranches.length} 条分支。</p>
            {!!affectedLayers?.size&&<p>受影响的其他图层：{draft.layers.filter(item=>affectedLayers.has(item.id)).map(item=>item.name).join('、')}。</p>}
            <p>共享记录、关系和来源仍保留。</p>
            <button type="button" className="zoom-chip destructive-action" onClick={()=>{
              setDraft(removal.config);
              selectLayer(removal.config.layers[Math.min(layerIndex,removal.config.layers.length-1)]?.id??'');
            }}>确认移除图层</button>{' '}
            <button type="button" className="zoom-chip" onClick={()=>setConfirmRemoval(false)}>保留图层</button>
          </section>}
        </fieldset>
        {layer&&<>
          <fieldset className="layer-editor-group" disabled={busy}>
            <legend>节点显示</legend>
            <label className="field">引用已有对象<select value={recordId} onChange={event=>setRecordId(event.target.value)}>
              <option value="">选择对象</option>
              {[...snapshot.records.keys()].map(id=><option key={id} value={id}>{recordName(id)} · {id}</option>)}
            </select></label>
            <button type="button" className="zoom-chip" disabled={!recordId} onClick={addObject}>添加节点显示</button>
            <label className="field">当前节点显示<select value={nodeId} onChange={event=>pickNode(draft.nodeDisplays.find(item=>item.id===event.target.value))}>
              <option value="">选择节点显示</option>
              {layerNodes.map(item=><option key={item.id} value={item.id}>
                {nodeLabel(item)}
              </option>)}
            </select></label>
            {node&&<>
              <div className="record-position-coordinates">
                <label className="field">横坐标<input type="number" step="any" value={x} onChange={event=>setX(event.target.value)}/></label>
                <label className="field">纵坐标<input type="number" step="any" value={y} onChange={event=>setY(event.target.value)}/></label>
              </div>
              <button type="button" className="zoom-chip" onClick={()=>savePosition(true)}>固定此显示</button>{' '}
              <button type="button" className="zoom-chip" disabled={!node.position} onClick={()=>savePosition(false)}>解除固定</button>
              <button type="button" className="zoom-chip" onClick={removeNode}>移除节点显示</button>
            </>}
          </fieldset>
          <fieldset className="layer-editor-group" disabled={busy}>
            <legend>关系显示</legend>
            <label className="field">引用已有关系<select value={relationId} onChange={event=>{setRelationId(event.target.value);setBindings({});}}>
              <option value="">选择关系</option>
              {[...snapshot.relations.keys()].map(id=><option key={id} value={id}>{relationName(id)} · {id}</option>)}
            </select></label>
            {participants.map(({role,id,key})=><label className="field" key={key}>{role} · {recordName(id)}
              <select value={bindings[key]??''} onChange={event=>{
                const value=event.target.value;
                setBindings(previous=>({...previous,[key]:value}));
              }}>
                <option value="">暂不显示</option>
                {draft.nodeDisplays.filter(item=>item.entityId===id).map(item=><option key={item.id} value={item.id}>
                  {draft.layers.find(other=>other.id===item.layerId)?.name??item.layerId} · {nodeLabel(item)}
                </option>)}
              </select>
            </label>)}
            <button type="button" className="zoom-chip" disabled={!relationId||!Object.values(bindings).some(Boolean)} onClick={addRelation}>添加关系显示</button>
            {!!layerRelations.length&&<ul className="layer-display-list">
              {layerRelations.map(display=><li key={display.id}>
                {relationName(display.relationId)} · {display.branches.length} 条分支{' '}
                <button type="button" className="zoom-chip" onClick={()=>{
                  setDraft({...draft,relationDisplays:draft.relationDisplays.filter(item=>item.id!==display.id)});setError('');
                }}>移除显示</button>
              </li>)}
            </ul>}
          </fieldset>
        </>}
      </>}
    </div>
    <footer className="layer-editor-footer">
      {error&&<p role="alert">{error}</p>}
      {inspection.status!=='occupied'&&<button type="button" className="primary" disabled={busy||!!removal||!hasChanges||draft.layers.some(item=>!item.name.trim())}
        onClick={()=>void save()}>保存图层</button>}
      <button type="button" className="zoom-chip" disabled={busy} onClick={onClose}>取消</button>
      {!confirmRemoval&&inspection.status==='authored'&&!hasChanges&&<>
        <button type="button" className="zoom-chip" disabled={busy||!canUndo} onClick={()=>void restore('undo')}>撤销视图修改</button>
        <button type="button" className="zoom-chip" disabled={busy||!canRedo} onClick={()=>void restore('redo')}>重做视图修改</button>
      </>}
    </footer>
  </aside>;
}
