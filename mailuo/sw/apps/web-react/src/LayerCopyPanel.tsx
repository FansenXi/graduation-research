import {useMemo,useState} from 'react';
import type {GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/index.js';
import type {CitationPreservingCopyRequest,SelectedLayerCopyInput} from '../../../packages/workspace-commands/src/index.js';
import type {ProjectCopyPreview} from './project-service';
import {authoredNodeDisplayName} from './AuthoredLayerEditor';

type Props={view:ViewDefinition;snapshot:GraphSnapshot;selectedDisplayIds:readonly string[];
  recordName:(id:string)=>string;recordMatchName:(id:string)=>string;relationName:(id:string)=>string;
  onPreview:(request:CitationPreservingCopyRequest)=>Promise<ProjectCopyPreview>;
  onApply:(plan:ProjectCopyPreview)=>Promise<void>;onClose:()=>void;};
type Destination={kind:'new';id:string;name:string}|{kind:'existing';layerId:string};

/** One destination per selected source layer; all generated identities stay internal. */
export function LayerCopyPanel({view,snapshot,selectedDisplayIds,recordName,recordMatchName,relationName,onPreview,onApply,onClose}:Props){
  const inspected=inspectAuthoredDisplay(view);
  if(inspected.status!=='authored')return <aside className="inspector"><p role="alert">当前视图没有可复制的图层。</p><button onClick={onClose}>关闭</button></aside>;
  return <CopyDraft {...{view,snapshot,selectedDisplayIds,recordName,recordMatchName,relationName,onPreview,onApply,onClose}} config={inspected.config}/>;
}

function CopyDraft({view,snapshot,selectedDisplayIds,recordName,recordMatchName,relationName,onPreview,onApply,onClose,config}:Props&{config:Extract<ReturnType<typeof inspectAuthoredDisplay>,{status:'authored'}>['config']}){
  const sourceLayers=useMemo(()=>config.layers.filter(layer=>config.nodeDisplays.some(node=>node.layerId===layer.id&&selectedDisplayIds.includes(node.id))),[config,selectedDisplayIds]);
  const [destinations,setDestinations]=useState<Record<string,Destination>>(()=>Object.fromEntries(sourceLayers.map(layer=>[layer.id,
    {kind:'new' as const,id:`layer:${crypto.randomUUID()}`,name:`${layer.name} 副本`}])));
  const [resolutions,setResolutions]=useState<NonNullable<SelectedLayerCopyInput['resolutions']>>({});
  const [relationTargetLayers,setRelationTargetLayers]=useState<Record<string,string>>({});
  const [preview,setPreview]=useState<ProjectCopyPreview>();
  const [needsPreview,setNeedsPreview]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const displayName=(id:string)=>{
    const item=config.nodeDisplays.find(node=>node.id===id);
    return item?authoredNodeDisplayName(item,config.nodeDisplays,recordName):'本次复制中的显示';
  };
  const targetName=(id:string)=>{const destination=Object.values(destinations).find(item=>item.kind==='new'&&item.id===id);
    return config.layers.find(layer=>layer.id===id)?.name??(destination?.kind==='new'?destination.name:'新图层');};
  const relationDisplayName=(id:string)=>{const display=config.relationDisplays.find(item=>item.id===id);if(!display)return '未找到的关系显示';
    const name=relationName(display.relationId),layer=config.layers.find(item=>item.id===display.layerId)?.name??'未找到的图层';
    const same=config.relationDisplays.filter(item=>relationName(item.relationId)===name&&item.layerId===display.layerId);
    return `${name} · ${layer}${same.length>1?`（第 ${same.findIndex(item=>item.id===id)+1} 处）`:''}`;};
  function chooseTarget(sourceId:string,value:string){
    setDestinations(previous=>({...previous,[sourceId]:value==='new'
      ?{kind:'new',id:`layer:${crypto.randomUUID()}`,name:`${config.layers.find(layer=>layer.id===sourceId)?.name??'图层'} 副本`}
      :{kind:'existing',layerId:value}}));
    setResolutions({});setRelationTargetLayers({});setPreview(undefined);setNeedsPreview(false);setError('');
  }
  async function makePreview(){
    setBusy(true);
    try{
      const targets=sourceLayers.map(layer=>{
        const destination=destinations[layer.id];
        if(!destination)throw Error('请选择每个来源图层的目标。');
        return destination.kind==='new'?{sourceLayerId:layer.id,newLayer:{id:destination.id,name:destination.name.trim(),visible:true}}
          :{sourceLayerId:layer.id,existingLayerId:destination.layerId};
      });
      const recordLabels=Object.fromEntries([...snapshot.records.keys()].map(id=>[id,recordMatchName(id)]));
      const request={viewId:view.id,selectedNodeDisplayIds:[...selectedDisplayIds],targets,recordLabels,resolutions,relationTargetLayers};
      setPreview(await onPreview(request));
      setNeedsPreview(false);
      setError('');
    }catch(failure){setPreview(undefined);setError(failure instanceof Error?failure.message:String(failure));}finally{setBusy(false);}
  }
  async function apply(){
    if(!preview?.canCommit||needsPreview)return;
    setBusy(true);setError('');
    try{await onApply(preview);onClose();}
    catch(failure){setError(failure instanceof Error?failure.message:String(failure));}
    finally{setBusy(false);}
  }
  const choices=new Map<string,string[]>();
  for(const conflict of preview?.conflicts??[])if(conflict.kind==='duplicate-target'||conflict.kind==='name-collision')
    choices.set(conflict.sourceDisplayId,[...new Set([...(choices.get(conflict.sourceDisplayId)??[]),...conflict.existingDisplayIds])]);
  return <aside className="inspector copy-panel" aria-label="复制节点到图层">
    <div className="inspector-title"><span>复制节点</span><button type="button" aria-label="关闭复制面板" disabled={busy} onClick={onClose}>×</button></div>
    <div className="form"><p>已选择 {selectedDisplayIds.length} 个节点显示。复制后两处显示共享同一对象记录，修改记录会影响两处。</p>
      {sourceLayers.map(layer=>{
        const destination=destinations[layer.id];
        return <fieldset key={layer.id} disabled={busy}><legend>{layer.name}</legend>
          <label className="field">复制到<select value={destination?.kind==='existing'?destination.layerId:'new'} onChange={event=>chooseTarget(layer.id,event.target.value)}>
            <option value="new">新建图层</option>{config.layers.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          {destination?.kind==='new'&&<label className="field">新图层名称<input value={destination.name} onChange={event=>{
            setDestinations(previous=>({...previous,[layer.id]:{...destination,name:event.target.value}}));setPreview(undefined);
          }}/></label>}
        </fieldset>;
      })}
      {preview&&<section aria-label="复制预览">
        <p>将处理 {preview.nodes.length} 个节点显示和 {preview.relations.length} 条关系；原内容保留。</p>
        {preview.relations.some(item=>item.shared)&&<p>其中 {preview.relations.filter(item=>item.shared).length} 条将引用已有关系。各图层共享关系内容和引文，修改语义会同步到所有图层。显示样式可分别调整。</p>}
        {!!preview.relations.length&&<details><summary>查看将复制的关系</summary><ul aria-label="将复制的关系">{preview.relations.map(item=><li key={item.sourceDisplayId}>{relationDisplayName(item.sourceDisplayId)}（{item.shared?'引用已有关系':'独立副本'}）</li>)}</ul></details>}
        {!!preview.excludedRelationDisplayIds.length&&<><p>有 {preview.excludedRelationDisplayIds.length} 处关系显示尚不完整或端点未全部选中，不会复制。</p><details><summary>查看不会复制的关系</summary><ul aria-label="不会复制的关系">{preview.excludedRelationDisplayIds.map(id=><li key={id}>{relationDisplayName(id)}</li>)}</ul></details></>}
        {(preview.relations.length>0||preview.styleEffects.targets.some(target=>target.inheritance==='target-layer-and-rules'))&&<p>
          新显示使用所在目标图层的样式和规则；新建图层继承对应来源图层的样式和规则。原显示及分支的单独样式会复制，复用已有显示时保留其样式。
        </p>}
        {[...choices].map(([sourceId,ids])=><label className="field" key={sourceId}>{displayName(sourceId)} 已有相同对象或同名对象
          <select disabled={busy} value={resolutions[sourceId]?JSON.stringify(resolutions[sourceId]):''} onChange={event=>{
            const value=event.target.value;
          setResolutions(previous=>{const next={...previous};if(value)next[sourceId]=JSON.parse(value) as NonNullable<SelectedLayerCopyInput['resolutions']>[string];else delete next[sourceId];return next;});setRelationTargetLayers({});
            setNeedsPreview(true);
          }}><option value="">请选择</option><option value={JSON.stringify({kind:'keep-both'})}>保留两次显示或两条对象</option>
            {ids.map(id=><option key={id} value={JSON.stringify({kind:'reuse-display',displayId:id})}>使用已有：{displayName(id)}</option>)}
          </select></label>)}
        {preview.conflicts.map(conflict=>conflict.kind!=='relation-target-ambiguous'?null:<label className="field" key={conflict.displayId}>「{relationName(conflict.relationId)}」的关系显示放在哪一层
          <select disabled={busy} value={relationTargetLayers[conflict.displayId]??''} onChange={event=>{const value=event.target.value;setRelationTargetLayers(previous=>{const next={...previous};if(value)next[conflict.displayId]=value;else delete next[conflict.displayId];return next;});setNeedsPreview(true);}}>
            <option value="">请选择</option>{conflict.targetLayerIds.map(id=>{const name=targetName(id),same=conflict.targetLayerIds.filter(item=>targetName(item)===name),label=same.length>1?`${name}（第 ${same.indexOf(id)+1} 个目标）`:name;return <option key={id} value={id}>{label}</option>;})}
          </select></label>)}
        {preview.conflicts.map((conflict,index)=>conflict.kind==='duplicate-target'||conflict.kind==='name-collision'||conflict.kind==='relation-target-ambiguous'?null:
          <p role="alert" key={index}>{conflict.kind==='citation-copy-not-supported'?`「${relationName(conflict.relationId)}」有关联引文，暂不能安全复制。`:
            conflict.kind==='citation-resource-not-supported'?`无法安全读取引文资源：${conflict.detail}`:
            conflict.kind==='source-reference-invalid'?`「${relationName(conflict.relationId)}」的来源不可用：${conflict.detail}`:
            conflict.kind==='relation-already-displayed'?`「${targetName(conflict.layerId)}」已显示「${relationName(conflict.relationId)}」或同一对节点间的关系。请选择其他图层或新建图层。`:
            conflict.kind==='named-snapshot-write-not-supported'?'请先恢复工作区快照，再复制。':
            conflict.kind==='new-layer-depth-required'||conflict.kind==='new-layer-depth-invalid'?'新图层的深度不可用，请重新预览。':
            conflict.kind==='incomplete-relation-copy-not-supported'?`「${relationName(conflict.relationId)}」尚待补全，暂不能复制。`:
            conflict.kind==='style-copy-not-supported'?'部分样式暂不能安全复制。':
            conflict.kind==='identity-merge-not-supported'?'暂不支持把不同对象合并为同一对象，请保留两条。':
            conflict.kind==='position-metadata-not-supported'?'原位置包含额外信息，暂不能自动安排副本位置。':
            '某个层间对应的两端会进入同一层，暂不能复制。'}
            {conflict.kind==='identity-merge-not-supported'&&<button type="button" disabled={busy} onClick={()=>{
              setResolutions(previous=>({...previous,[conflict.sourceDisplayId]:{kind:'keep-both'}}));setNeedsPreview(true);
            }}>保留两条</button>}
          </p>)}
      </section>}
      {error&&<p role="alert">{error}</p>}
    </div>
    <div className="copy-panel-actions">
      <p role="status">{busy?'正在处理…':!preview?'选择目标后预览复制。':needsPreview?'选择已改变，请重新预览。':!preview.canCommit?'请处理预览中的冲突后重新预览。':'预览已就绪，可以确认复制。'}</p>
      <div><button type="button" className="zoom-chip" disabled={busy||!sourceLayers.length} onClick={()=>void makePreview()}>预览复制</button>
        <button type="button" className="primary" disabled={busy||!preview?.canCommit||needsPreview} onClick={()=>void apply()}>确认复制</button></div>
    </div>
  </aside>;
}
