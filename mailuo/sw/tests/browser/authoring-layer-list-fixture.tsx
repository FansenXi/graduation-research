import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AuthoringLayerList,type AuthoringLayer} from '../../apps/web-react/src/AuthoringLayerList';

const first:AuthoringLayer={id:'internal:layer:a',name:'图层0',visible:true};
const second:AuthoringLayer={id:'internal:layer:b',name:'人物',visible:true};
const events:unknown[]=[];
const query=new URLSearchParams(location.search);
const readonly=query.has('readonly');

function Fixture(){
  const [layers,setLayers]=useState<AuthoringLayer[]>(query.has('two')?[first,second]:[first]);
  const [currentLayerId,setCurrentLayerId]=useState(first.id);
  const [selectionCounts,setSelectionCounts]=useState<ReadonlyMap<string,number>>(new Map());
  Object.assign(window,{layerListTest:{setLayers,setSelectionCounts:(entries:[string,number][])=>setSelectionCounts(new Map(entries)),
    read:()=>({layers,currentLayerId,events:[...events]})}});
  return <AuthoringLayerList layers={layers} currentLayerId={currentLayerId}
    selectionCounts={selectionCounts} onSelect={(id,options)=>{events.push({action:'select',id,additive:options.additive});if(!readonly)setCurrentLayerId(id);}}
    onToggleVisibility={(id,visible)=>{events.push({action:'visibility',id,visible});
      if(!readonly)setLayers(previous=>previous.map(layer=>layer.id===id?{...layer,visible}:layer));}}
    onEditLayer={id=>events.push({action:'edit',id})}
    onReorderLayer={(id,index)=>{events.push({action:'reorder',id,index});
      if(!readonly)setLayers(previous=>{const result=[...previous];const from=result.findIndex(layer=>layer.id===id);
        const [layer]=result.splice(from,1);result.splice(index,0,layer);return result;});}}/>;
}

createRoot(document.getElementById('root')!).render(<Fixture/>);
