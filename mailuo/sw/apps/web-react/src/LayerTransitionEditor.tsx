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
  }
  function nodeOptions(layerId:string){
    return config.nodeDisplays.filter(node=>node.layerId===layerId).map(node=>({id:node.id,label:nodeName(node)}));
  }
  const duplicate=routes.some(route=>route.id!==selected&&route.upperNodeDisplayId===upperNode&&route.lowerNodeDisplayId===lowerNode);
  const valid=!!upperLayer&&!!lowerLayer&&upperLayer!==lowerLayer&&
    displays.get(upperNode)?.layerId===upperLayer&&displays.get(lowerNode)?.layerId===lowerLayer&&!duplicate;
  async function save(){
    if(!valid)return;
    const current=routes.find(route=>route.id===selected);
    const next={...current,id:current?.id??`transition:${crypto.randomUUID()}`,upperNodeDisplayId:upperNode,lowerNodeDisplayId:lowerNode};
    try{await onChange(current?routes.map(route=>route.id===current.id?next:route):[...routes,next]);choose('');}catch{/* Parent displays the error and retains the input. */}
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
    {duplicate&&<p className="help" role="status">已存在这组层间对应。</p>}
    <button type="button" className="zoom-chip" onClick={save} disabled={!valid}>{selected?'更新对应':'添加对应'}</button>{' '}
    {selected&&routes.some(route=>route.id===selected)&&<button type="button" className="zoom-chip" onClick={()=>{
      void onChange(routes.filter(route=>route.id!==selected)).then(()=>choose('')).catch(()=>{});
    }}>移除此对应</button>}
  </fieldset>;
}
