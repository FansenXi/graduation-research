import {useEffect,useState} from 'react';
import type {AuthoredDisplayConfig,AuthoredLayerTransition,AuthoredViewNodeDisplay} from '../../../packages/core-model/src/index.js';
import {disambiguateOptions,ReferenceSelect} from './ReferenceSelect';

export function LayerTransitionEditor({config,nodeName,onChange,onDraftChange,busy}:{
  config:AuthoredDisplayConfig;nodeName:(display:AuthoredViewNodeDisplay)=>string;
  onChange:(routes:readonly AuthoredLayerTransition[])=>Promise<void>;onDraftChange:(dirty:boolean)=>void;busy:boolean;
}){
  const [selected,setSelected]=useState('');
  const [upperLayer,setUpperLayer]=useState('');
  const [lowerLayer,setLowerLayer]=useState('');
  const [upperNode,setUpperNode]=useState('');
  const [lowerNode,setLowerNode]=useState('');
  const [error,setError]=useState('');
  const routes=config.transitions??[];
  const layerOptions=disambiguateOptions(config.layers.map(layer=>({id:layer.id,label:layer.name})));
  const layerByName=new Map(layerOptions.map(layer=>[layer.id,layer.label]));
  const displays=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  const selectedRoute=routes.find(route=>route.id===selected);
  const selectedUpper=selectedRoute&&displays.get(selectedRoute.upperNodeDisplayId);
  const selectedLower=selectedRoute&&displays.get(selectedRoute.lowerNodeDisplayId);
  const dirty=selectedRoute?
    upperLayer!==(selectedUpper?.layerId??'')||lowerLayer!==(selectedLower?.layerId??'')||
      upperNode!==selectedRoute.upperNodeDisplayId||lowerNode!==selectedRoute.lowerNodeDisplayId:
    !!(upperLayer||lowerLayer||upperNode||lowerNode);
  useEffect(()=>{onDraftChange(dirty);return ()=>onDraftChange(false);},[dirty,onDraftChange]);
  if(config.layers.length<2)return null;

  function displayName(id:string){
    const node=displays.get(id);
    return node?[layerByName.get(node.layerId),nodeName(node)].filter(Boolean).join(' · '):'找不到节点显示';
  }
  function choose(id:string){
    const route=routes.find(item=>item.id===id);
    const upper=route&&displays.get(route.upperNodeDisplayId);
    const lower=route&&displays.get(route.lowerNodeDisplayId);
    setSelected(route?.id??'');
    setUpperLayer(upper?.layerId??'');setLowerLayer(lower?.layerId??'');
    setUpperNode(upper?.id??'');setLowerNode(lower?.id??'');
    setError('');
  }
  function nodeOptions(layerId:string){
    return config.nodeDisplays.filter(node=>node.layerId===layerId).map(node=>({id:node.id,label:nodeName(node)}));
  }
  const pair=(a:string,b:string)=>JSON.stringify([a,b].sort());
  // Mirrors appendAuthoredDisplay()/diagnoseAuthoredDisplay(): different real layers, both
  // endpoints still present in their selected layers, and no duplicate transition ID or
  // endpoint pair. Showing different records is explicitly allowed.
  function validationError(){
    if(!upperLayer||!lowerLayer)return '请选择上下两个图层。';
    if(!config.layers.some(layer=>layer.id===upperLayer)||!config.layers.some(layer=>layer.id===lowerLayer))return '选定图层已不存在。';
    if(upperLayer===lowerLayer)return '层间对应必须连接不同图层。';
    const upper=displays.get(upperNode),lower=displays.get(lowerNode);
    if(!upper||!lower)return '选定节点显示已不存在。';
    if(upper.layerId!==upperLayer||lower.layerId!==lowerLayer)return '节点显示已不在选定图层。';
    if(routes.some(route=>route.id!==selected&&pair(route.upperNodeDisplayId,route.lowerNodeDisplayId)===pair(upperNode,lowerNode)))
      return '已存在这组层间对应。';
    return '';
  }
  const duplicate=routes.some(route=>route.id!==selected&&route.upperNodeDisplayId===upperNode&&route.lowerNodeDisplayId===lowerNode)||
    routes.some(route=>route.id!==selected&&route.lowerNodeDisplayId===upperNode&&route.upperNodeDisplayId===lowerNode);
  const valid=!validationError();
  async function save(){
    const current=routes.find(route=>route.id===selected);
    const id=current?.id??`transition:${crypto.randomUUID()}`;
    const failure=validationError()||(routes.some(route=>route.id===id&&route!==current)?'层间对应 ID 重复。':'');
    if(failure){setError(failure);return;}
    const next={...current,id,upperNodeDisplayId:upperNode,lowerNodeDisplayId:lowerNode};
    try{
      await onChange(current?routes.map(route=>route.id===current.id?next:route):[...routes,next]);
      setError('');choose('');
    }catch{/* Parent displays the error and retains the input. */}
  }
  return <fieldset className="layer-editor-group" disabled={busy}>
    <legend>层间对应</legend>
    <ReferenceSelect label="现有层间对应" value={selected} placeholder="新建层间对应" onChange={choose}
      options={disambiguateOptions(routes.map(route=>({id:route.id,label:`${displayName(route.upperNodeDisplayId)} → ${displayName(route.lowerNodeDisplayId)}`})))} />
    <ReferenceSelect label="上层" options={layerOptions} value={upperLayer} onChange={id=>{
      setUpperLayer(id);setUpperNode('');
      if(id===lowerLayer){setLowerLayer('');setLowerNode('');}
    }}/>
    <ReferenceSelect label="上层起点" options={nodeOptions(upperLayer)} value={upperNode} onChange={setUpperNode}/>
    <ReferenceSelect label="下层" options={layerOptions.filter(layer=>layer.id!==upperLayer)} value={lowerLayer} onChange={id=>{setLowerLayer(id);setLowerNode('');}}/>
    <ReferenceSelect label="下层目标" options={nodeOptions(lowerLayer)} value={lowerNode} onChange={setLowerNode}/>
    {valid&&<p className="help">{displayName(upperNode)} → {displayName(lowerNode)}</p>}
    <p className="help">层间对应仅用于跨层导航，可以连接不同对象；历史关系请在所属图层内单独建立。</p>
    {duplicate&&<p className="help" role="status">已存在这组层间对应。</p>}
    {error&&<p className="help" role="status">{error}</p>}
    <button type="button" className="zoom-chip" onClick={save} disabled={!valid}>{selected?'更新对应':'添加对应'}</button>{' '}
    {selected&&routes.some(route=>route.id===selected)&&<button type="button" className="zoom-chip" onClick={()=>{
      void onChange(routes.filter(route=>route.id!==selected)).then(()=>choose('')).catch(()=>{});
    }}>移除此对应</button>}
  </fieldset>;
}
