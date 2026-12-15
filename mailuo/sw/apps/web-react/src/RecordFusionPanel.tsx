import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type {AuthoredViewNodeDisplay,FieldDefinition,GraphSnapshot,RecordEntity,RelationTypeDefinition,TypeDefinition,ViewDefinition} from '../../../packages/core-model/src/index.js';
import type {RecordFusionOperation} from '../../../packages/workspace-commands/src/index.js';
import type {ProjectFusionPreview} from './project-service';
import {readFieldSources} from '../../../packages/core-model/src/field-sources.js';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';
import {FusionRelations} from './FusionRelations';
import {fusionPosition,shapeName,type RelationChange} from './fusion-comparison';
import './fusion-panel.css';
import {inspectAuthoredDisplay,inspectAuthoredStyles} from '../../../packages/view-engine/src/index.js';

type Appearance={shape?:string;fill?:string;stroke?:string};
type Preview=ProjectFusionPreview;
type Props={stale:boolean;separated:boolean;revision:number;view:ViewDefinition;nodes:[AuthoredViewNodeDisplay,AuthoredViewNodeDisplay];records:[RecordEntity,RecordEntity];types:TypeDefinition[];relationTypes:RelationTypeDefinition[];labelField:string;snapshot:GraphSnapshot;appearances:Map<string,Appearance>;
 recordName:(id:string)=>string;sourceName:(id:string)=>string;relationName:(id:string)=>string;roleName:(id:string,role:string)=>string;viewName:(id:string)=>string;
 renderField:(field:FieldDefinition,value:string,onChange:(value:string)=>void)=>ReactNode;parse:(field:FieldDefinition,value:string)=>unknown;
 onPreview:(operation:RecordFusionOperation)=>Promise<Preview>;onCommit:(operation:RecordFusionOperation,preview:Preview)=>Promise<void>;onSeparate:(separate:boolean)=>Promise<void>;onDraftChange:()=>void;onClose:()=>void};
const text=(v:unknown)=>v===undefined||v===null?'':typeof v==='string'?v:JSON.stringify(v);
const key=(recordId:string,fieldId:string)=>JSON.stringify([recordId,fieldId]);
type Mapping={kind:'field';id:string}|{kind:'drop'};
type CustomDraft={text:string;initialText:string;initialValue:unknown;changed:boolean;touched:boolean};
type TypeDraft={mappings:Map<string,Mapping>;choices:Map<string,string>;custom:Map<string,CustomDraft>;removed:Map<string,string[]>};
const setEntry=<T,>(setter:(fn:(previous:Map<string,T>)=>Map<string,T>)=>void,id:string,value:T)=>setter(previous=>new Map(previous).set(id,value));
export function RecordFusionPanel({stale,separated,revision,view,nodes,records,types,relationTypes,labelField,snapshot,appearances,recordName,sourceName,relationName,roleName,viewName,renderField,parse,onPreview,onCommit,onSeparate,onDraftChange,onClose}:Props){
 const [a,b]=records,[na,nb]=nodes;
 const related=useMemo(()=>[...snapshot.relations.values()].filter(rel=>
   Object.values(rel.roles).some(ids=>ids.includes(a.id)||ids.includes(b.id))),[snapshot,a,b]);
 const counts=records.map(r=>related.filter(rel=>Object.values(rel.roles).some(ids=>ids.includes(r.id))).length);
 const initialKeep=counts[0]>counts[1]?a.id:counts[1]>counts[0]?b.id:'',initialDisplay=nodes.find(node=>node.entityId===initialKeep)?.id??'';
 const [keep,setKeep]=useState(initialKeep);
 const [display,setDisplay]=useState(initialDisplay),[position,setPosition]=useState(initialDisplay),[style,setStyle]=useState(initialDisplay);
 const adjustedDisplays=useRef({display:false,position:false,style:false});
 const [showDisplayOptions,setShowDisplayOptions]=useState(()=>JSON.stringify([na.position,na.fixed,appearances.get(na.id)])!==JSON.stringify([nb.position,nb.fixed,appearances.get(nb.id)]));
 const [target,setTarget]=useState(a.typeId===b.typeId?a.typeId:'');const [mappings,setMappings]=useState<Map<string,Mapping>>(new Map());
 const [choices,setChoices]=useState<Map<string,string>>(new Map()),[custom,setCustom]=useState<Map<string,CustomDraft>>(new Map());
 const typeDrafts=useRef(new Map<string,TypeDraft>());
 const [removed,setRemoved]=useState<Map<string,string[]>>(new Map()),[branches,setBranches]=useState<Record<string,string>>({}),[layouts,setLayouts]=useState<Record<string,'keep'|'remove'>>({}),[contexts,setContexts]=useState<Map<string,'record'|'activity'>>(new Map());
 const [preview,setPreview]=useState<Preview>(),[needsPreview,setNeedsPreview]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');const [timestamp]=useState(()=>new Date().toISOString());const draftVersion=useRef(0);
 const lastRevision=useRef(revision);
 useEffect(()=>{if(lastRevision.current!==revision){lastRevision.current=revision;draftVersion.current++;setPreview(undefined);setNeedsPreview(false);setError('');}},[revision]);
 const type=types.find(t=>t.id===target),cross=!!type&&(a.typeId!==b.typeId||type.id!==a.typeId);
 const styles=inspectAuthoredStyles(view);
 const displayStyle=(id:string)=>{const value=styles.status==='authored'?styles.config.node?.displays?.find(item=>item.nodeDisplayId===id)?.style:undefined;if(!value)return '继承图层和规则';return [value.shape?`形状 ${shapeName(value.shape)}`:'',value.fill?`填充 ${value.fill}`:'',value.stroke?`描边 ${value.stroke}`:''].filter(Boolean).join(' · ')||'局部样式';};
 const branchStyle=(value:any)=>!value?'继承样式':[value.color?`颜色 ${value.color}`:'',value.line?`线型 ${value.line==='solid'?'实线':value.line==='dashed'?'虚线':'点线'}`:'',value.widthPx!==undefined?`宽度 ${typeof value.widthPx==='number'?value.widthPx:'按字段变化'}`:'',value.opacity!==undefined?`不透明度 ${value.opacity}`:'',value.lightness!==undefined?`亮度 ${value.lightness}`:'',value.name?`名称 ${value.name}`:'',value.direction!==undefined?'含方向设置':'',value.roleLabels!==undefined?`角色标签${value.roleLabels?'显示':'隐藏'}`:''].filter(Boolean).join(' · ')||'局部样式';
 const layoutLabel=(value:any)=>{const pos=value?.position?.present?value.position.value:undefined,fixed=value?.fixed?.present?value.fixed.value:undefined;return [pos?`位置 ${pos.x}, ${pos.y}`:'未设置位置',fixed===undefined?'未设置固定位置':fixed===false?'未固定':typeof fixed==='object'?`固定于 ${fixed.x}, ${fixed.y}`:'已固定'].join(' · ');};
 const fieldValue=(field:FieldDefinition,value:unknown)=>{if(value===undefined)return '未填写';if(typeof value==='boolean')return value?'是':'否';if(value===null)return '空值';if(value==='')return '空字符串';if(typeof value==='string'&&!value.trim())return `空白字符串（${value.length} 个字符）`;if(field.dataType==='record-reference'&&typeof value==='string')return candidate(value);if(field.dataType==='source-reference'&&typeof value==='string')return sourceName(value);if(field.dataType==='source-reference-list'&&Array.isArray(value))return value.map(x=>typeof x==='string'?sourceName(x):'无效来源').join('、');return text(value);};
 const sourceFields=useMemo(()=>records.flatMap(r=>{const own=types.find(t=>t.id===r.typeId);const links=own?readFieldSources(r.mailuoFieldSources,own.fields):undefined;return (own?.fields??[]).filter(f=>Object.hasOwn(r.fields,f.id)||(links?.fields.find(x=>x.fieldId===f.id)?.sourceIds.length??0)>0).map(f=>({record:r,field:f,sourceIds:links?.fields.find(x=>x.fieldId===f.id)?.sourceIds??[]}));}),[records,types]);
 const mapped=(recordId:string,fieldId:string)=>{if(!cross)return fieldId;const choice=mappings.get(key(recordId,fieldId));return choice?.kind==='field'?choice.id:undefined;};
 const invalidate=()=>{draftVersion.current++;setNeedsPreview(true);setError('');onDraftChange();};
 const origins=(field:FieldDefinition)=>sourceFields.filter(x=>mapped(x.record.id,x.field.id)===field.id);
 const originValue=(field:FieldDefinition):unknown=>{const items=origins(field),choice=choices.get(field.id),present=items.filter(x=>Object.hasOwn(x.record.fields,x.field.id));if(choice&&choice!=='custom'){const selected=present.find(x=>key(x.record.id,x.field.id)===choice);return selected?structuredClone(selected.record.fields[selected.field.id]):undefined;}if(!present.length)return undefined;if(present.every(x=>sameValue(x.record.fields[x.field.id],present[0]!.record.fields[present[0]!.field.id])))return structuredClone(present[0]!.record.fields[present[0]!.field.id]);return undefined;};

 function switchTarget(next:string){
  if(next===target)return;
  typeDrafts.current.set(target,{mappings:new Map(mappings),choices:new Map(choices),custom:new Map(custom),removed:new Map(removed)});
  const draft=typeDrafts.current.get(next);
  setTarget(next);setMappings(new Map(draft?.mappings));setChoices(new Map(draft?.choices));setCustom(new Map(draft?.custom));setRemoved(new Map(draft?.removed));invalidate();
 }
 function changeMapping(recordId:string,fieldId:string,next:Mapping|undefined){
  const sourceKey=key(recordId,fieldId),updated=new Map(mappings),previous=updated.get(sourceKey);
  if(JSON.stringify(previous)===JSON.stringify(next))return;
  if(next)updated.set(sourceKey,next);else updated.delete(sourceKey);
  setMappings(updated);
  const affected=new Set([previous?.kind==='field'?previous.id:undefined,next?.kind==='field'?next.id:undefined].filter((id):id is string=>id!==undefined));
  setChoices(old=>{const result=new Map(old);for(const targetId of affected){const selected=result.get(targetId);if(selected==='custom'){if(!custom.get(targetId)?.changed)result.delete(targetId);}else if(selected){const mapped=updated.get(selected);if(mapped?.kind!=='field'||mapped.id!==targetId)result.delete(targetId);}}return result;});
  setCustom(old=>{const result=new Map(old);for(const targetId of affected)if(!result.get(targetId)?.changed)result.delete(targetId);return result;});
  setRemoved(old=>{const result=new Map(old);for(const targetId of affected){const available=new Set(sourceFields.filter(item=>{const mapping=updated.get(key(item.record.id,item.field.id));return mapping?.kind==='field'&&mapping.id===targetId;}).flatMap(item=>item.sourceIds));const valid=(result.get(targetId)??[]).filter(id=>available.has(id));if(valid.length)result.set(targetId,valid);else result.delete(targetId);}return result;});
  invalidate();
 }
 const needsChoice=(field:FieldDefinition)=>{const values=origins(field).filter(x=>Object.hasOwn(x.record.fields,x.field.id));return values.length>1&&!values.every(x=>sameValue(x.record.fields[x.field.id],values[0]!.record.fields[values[0]!.field.id]))&&!choices.has(field.id);};
 const compatible=(field:FieldDefinition,value:unknown)=>{if(value===undefined||value===null||value==='')return true;switch(field.dataType){case 'boolean':return typeof value==='boolean';case 'number':return typeof value==='number'&&Number.isFinite(value);case 'string':case 'text':case 'enum':case 'record-reference':case 'source-reference':return typeof value==='string';case 'array':case 'source-reference-list':return Array.isArray(value);case 'object':case 'quantity':case 'date-range':return typeof value==='object'&&!Array.isArray(value);default:return false;}};
 const parseEdited=(field:FieldDefinition,raw:string)=>raw.length>0&&['string','text','enum'].includes(field.dataType)?raw:parse(field,raw);
 function operation():RecordFusionOperation{if(!type||!keep)throw Error('请选择保留的对象及目标类型。');if(!display||!position||!style)throw Error('请选择保留的显示、使用的位置和局部样式。');if(cross&&sourceFields.some(x=>!mappings.has(key(x.record.id,x.field.id))))throw Error('请为每个已有字段选择对应字段或明确放弃。');if(type.fields.some(needsChoice))throw Error('请处理值不同的字段。');const fields:Record<string,unknown>={};for(const f of type.fields){const draft=custom.get(f.id),editing=choices.get(f.id)==='custom',raw=draft?.text??'';if(editing&&!draft?.changed&&draft?.initialValue===undefined&&origins(f).some(x=>Object.hasOwn(x.record.fields,x.field.id)))throw Error(`请选择或输入${f.label??'该字段'}的最终值。`);if(editing&&draft?.changed&&f.dataType==='boolean'&&raw!==''&&raw!=='true'&&raw!=='false')throw Error(`${f.label??'该字段'}需要布尔值，请选择是或否。`);const v=editing?(draft?.changed?parseEdited(f,raw):draft?.initialValue):originValue(f);if(!compatible(f,v))throw Error(f.dataType==='boolean'?`${f.label??'该字段'}需要布尔值，请选择“编辑最终值”并选择是或否。`:`${f.label??'该字段'}的原值与目标类型不一致，请选择“编辑最终值”输入有效值。`);if(v!==undefined)fields[f.id]=v;}
 return {type:'record.fuse',viewId:view.id,displayIds:[na.id,nb.id],keepRecordId:keep,keepDisplayId:display,positionFromDisplayId:position,styleFromDisplayId:style,fields,fieldSourceRemovals:Object.fromEntries(removed),branchChoices:Object.entries(branches).map(([k,keepBranchId])=>({...JSON.parse(k),keepBranchId})),contextTimestamp:timestamp,contextActivityChoices:[...contexts].map(([contextId,kind])=>({contextId,kind})),layoutChoices:Object.entries(layouts).map(([k,from])=>({...JSON.parse(k),from})),...(cross?{targetTypeId:type.id,fieldMappings:sourceFields.map(x=>({recordId:x.record.id,fieldId:x.field.id,targetFieldId:(()=>{const mapping=mappings.get(key(x.record.id,x.field.id))!;return mapping.kind==='drop'?null:mapping.id;})()}))}:{})};}
 async function makePreview(){const version=draftVersion.current;setBusy(true);try{const result=await onPreview(operation());if(version!==draftVersion.current){setNeedsPreview(true);setError('选择已变化，请重新预览。');return;}setPreview(result);setNeedsPreview(false);setError('');}catch(e){setNeedsPreview(true);setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
 async function confirm(){if(stale||needsPreview||!preview?.canCommit)return;setBusy(true);try{await onCommit(operation(),preview);}catch(e){setError(e instanceof Error?e.message:String(e));setNeedsPreview(true);}finally{setBusy(false);}}
 async function separate(){setBusy(true);try{await onSeparate(!separated);}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
 const appearanceLabel=(value?:Appearance)=>value?[value.shape?`形状 ${shapeName(value.shape)}`:'',value.fill?`填充 ${value.fill}`:'',value.stroke?`描边 ${value.stroke}`:''].filter(Boolean).join(' · ')||'默认外观':'尚未计算';
 const relationIndex=useMemo(()=>new Map(relationTypes.map(t=>[t.id,t])),[relationTypes]);
 const displayConfig=useMemo(()=>inspectAuthoredDisplay(view),[view]);
 const layerNames=(recordId:string)=>{
   if(displayConfig.status!=='authored')return [];
   const layerIds=new Set(displayConfig.config.nodeDisplays.filter(n=>n.entityId===recordId).map(n=>n.layerId));
   return displayConfig.config.layers.filter(l=>layerIds.has(l.id)).map(l=>l.name);
 };
 const mark=(id:string)=>id===a.id?'A':'B';
 const candidate=(id:string)=>id===a.id||id===b.id?`${mark(id)} · ${recordName(id)}`:recordName(id);
 const choiceLabel=(id:string)=>recordName(a.id)===recordName(b.id)?candidate(id):recordName(id);
 const nodeFor=(id:string)=>nodes.find(node=>node.id===id)!;
 const byDisplay=(id:string)=>mark(nodeFor(id).entityId);
 const layer=displayConfig.status==='authored'?displayConfig.config.layers.find(l=>l.id===na.layerId)?.name:undefined;
 const choiceOptions=[
   {label:'保留的显示',kind:'display',current:display,set:setDisplay,detail:(n:AuthoredViewNodeDisplay)=>recordName(n.entityId)},
   {label:'使用的位置',kind:'position',current:position,set:setPosition,detail:fusionPosition},
   {label:'使用的局部样式',kind:'style',current:style,set:setStyle,detail:(n:AuthoredViewNodeDisplay)=>displayStyle(n.id)}
 ] as const;
 function changeKeep(id:string){
   const own=nodes.find(node=>node.entityId===id)?.id??'';
   setKeep(id);
   for(const choice of choiceOptions)if(!adjustedDisplays.current[choice.kind])choice.set(own);
   invalidate();
 }
 function editFinal(field:FieldDefinition){
   const value=originValue(field),initialText=compatible(field,value)?text(value):'',existing=custom.get(field.id);
   setEntry(setChoices,field.id,'custom');
   if(!existing?.changed)setEntry(setCustom,field.id,{text:initialText,initialText,initialValue:value,changed:false,touched:false});
   invalidate();
 }
 function updateFinal(field:FieldDefinition,value:string){
   const original=custom.get(field.id)!,initial=original.initialValue;
   setEntry(setCustom,field.id,{...original,text:value,
     changed:value!==original.initialText||value===''&&!!original.touched||!compatible(field,initial),touched:true});
   invalidate();
 }
 function compareField(f:FieldDefinition){
   const items=origins(f),ids=[...new Set(items.flatMap(x=>x.sourceIds))];
   const present=items.filter(x=>Object.hasOwn(x.record.fields,x.field.id));
   const identical=present.length>1&&present.every(x=>sameValue(x.record.fields[x.field.id],present[0].record.fields[present[0].field.id]));
   const editing=choices.get(f.id)==='custom',unresolved=needsChoice(f);
   const alternatives=identical&&!cross?present.slice(0,1):present;
   return <fieldset key={f.id} className="fusion-field" data-unresolved={unresolved||undefined}>
     <legend>{f.label}</legend>
     {unresolved&&<p role="status">选择保留的值</p>}
     {alternatives.map(x=>{
       const id=key(x.record.id,x.field.id);
       const current=choices.get(f.id);
       const value=fieldValue(x.field,x.record.fields[x.field.id]);
       return <label key={id} className="fusion-choice">
         <input type="radio" name={`fusion-field-${f.id}`}
           aria-label={`使用 ${choiceLabel(x.record.id)} · ${x.field.label} · ${value}`}
           checked={current===id||(!current&&!unresolved&&alternatives.length===1)}
           onChange={()=>{setEntry(setChoices,f.id,id);invalidate();}}/>
         <span>{identical&&!cross?'A、B':mark(x.record.id)}{cross?' · '+x.field.label:''}</span>
         <strong>{value}</strong>
       </label>;
     })}
     <label className="fusion-choice">
       <input type="radio" name={`fusion-field-${f.id}`} checked={editing} onChange={()=>editFinal(f)}/>
       编辑最终值
     </label>
     {editing&&renderField(f,custom.get(f.id)?.text??'',value=>updateFinal(f,value))}
     {ids.map(id=><label className="fusion-choice" key={id}>
       <input type="checkbox" checked={!(removed.get(f.id)??[]).includes(id)}
         onChange={e=>{
           const next=removed.get(f.id)??[];
           setEntry(setRemoved,f.id,e.target.checked?next.filter(x=>x!==id):[...next,id]);
           invalidate();
         }}/>
       保留文献 {sourceName(id)}<span aria-hidden="true">{[...new Set(items.filter(x=>x.sourceIds.includes(id)).map(x=>mark(x.record.id)))].join('、')}</span>
     </label>)}
   </fieldset>;
 }
 const pending=stale||busy;
 const identityConflict=counts[0]!==counts[1];
 const keepName=keep?candidate(keep):'';
 const relationProps={types:relationIndex,before:candidate,sourceName};
 const finalLabel=preview?.fieldImpacts.find(item=>item.fieldId===labelField)?.finalValue;
 const title=preview?.fieldImpacts.find(item=>item.fieldId==='title')?.finalValue;
 const label=finalLabel?.present&&finalLabel.value!=null&&String(finalLabel.value).trim()?finalLabel:title;
 const finalName=label?.present&&label.value!=null&&String(label.value).trim()?String(label.value):undefined;
 const afterName=(id:string)=>id===keep?finalName??candidate(id):recordName(id);
 const hasChanges=preview&&!needsPreview&&!stale;
 const editor=!preview&&<>
   <div className="fusion-pair">
     {records.map((r,i)=><section aria-label={candidate(r.id)} key={r.id} data-keep={keep===r.id}>
       <h3><b>{mark(r.id)}</b>{recordName(r.id)}</h3>
       <p>{types.find(t=>t.id===r.typeId)?.label??'未命名类型'} · {counts[i]} 条关系</p>
       <p>{layerNames(r.id).join('、')}</p>
       <p>{fusionPosition(nodes[i])}</p>
     </section>)}
   </div>
   {separated&&<p role="status">已标记为保持分开</p>}
   <div className="fusion-target">
     <label className="field">保留的对象
       <select value={keep} title={identityConflict?'保留参与关系较多的对象':undefined} onChange={e=>changeKeep(e.target.value)}>
         <option value="" disabled>请选择</option>
         {records.map((r,i)=><option key={r.id} value={r.id} disabled={counts[i]<Math.max(...counts)}>{candidate(r.id)}{counts[i]<Math.max(...counts)?'（关系较少）':''}</option>)}
       </select>
     </label>
     <label className="field">融合后的类型
       <select value={target} onChange={e=>switchTarget(e.target.value)}>
         <option value="" disabled>请选择</option>
         {types.map(t=><option key={t.id} value={t.id}>{t.label??'未命名类型'}</option>)}
       </select>
     </label>
   </div>

   {cross&&<fieldset className="fusion-mapping"><legend>对应原有字段</legend>
     {sourceFields.map(x=>{
       const id=key(x.record.id,x.field.id);
       return <label className="field" key={id}>
         <span>{mark(x.record.id)} · {x.field.label}　{fieldValue(x.field,x.record.fields[x.field.id])}</span>
         {x.sourceIds.length>0&&<span>文献　{x.sourceIds.map(sourceName).join('、')}</span>}
         <select value={mappings.has(id)?JSON.stringify(mappings.get(id)):''}
           onChange={e=>changeMapping(x.record.id,x.field.id,e.target.value?JSON.parse(e.target.value) as Mapping:undefined)}>
           <option value="">请选择如何处理</option>
           {type?.fields.map(f=><option value={JSON.stringify({kind:'field',id:f.id})} key={f.id}>{f.label}</option>)}
           <option value={JSON.stringify({kind:'drop'})}>不保留此字段及其关联</option>
         </select>
       </label>;
     })}
   </fieldset>}
   {type?.fields.map(compareField)}
   <details className="fusion-options" open={showDisplayOptions} onToggle={e=>setShowDisplayOptions(e.currentTarget.open)}>
     <summary>显示、位置与样式</summary>
     {choiceOptions.map(choice=><label className="fusion-setting" key={choice.kind}>{choice.label}
       <select value={choice.current} onChange={e=>{adjustedDisplays.current[choice.kind]=true;choice.set(e.target.value);invalidate();}}>
         <option value="" disabled>请选择</option>
         {nodes.map(n=><option key={n.id} value={n.id}>{mark(n.entityId)} · {choice.detail(n)}</option>)}
       </select>
     </label>)}
   </details>
   <FusionRelations {...relationProps} links={related.map(relation=>({relation}))} after={candidate}/>
 </>;
 const actionPreview=<button type="button" className="primary" disabled={pending} onClick={()=>void makePreview()}>预览融合</button>;
 return <aside className="inspector fusion-panel" aria-label="比较与融合对象">
   <div className="inspector-title"><strong>{preview?'融合预览':'比较与融合'}{layer&&<span>{layer}</span>}</strong>
     <button type="button" aria-label="关闭比较" disabled={busy} onClick={onClose}>×</button>
   </div>
   {stale&&<p role="alert">项目、视图或选择已变化。当前比较内容仍保留，请关闭后重新选择对象。</p>}
   {error&&<p role="alert">{error}</p>}
   {!preview?<><div className="fusion-scroll"><fieldset disabled={pending}>{editor}</fieldset></div>
     <div className="fusion-actions">
       <button type="button" disabled={pending} onClick={()=>void separate()}>{separated?'取消保持分开':'保持分开'}</button>
       {actionPreview}
     </div></>:<section aria-label="融合预览" className="fusion-preview">
       <div className="fusion-scroll"><fieldset disabled={pending}>
         <div className="fusion-result">
           <PositionChoice nodes={nodes} position={position} fill={preview.appearance?.fill}/>
           <span>{candidate(preview.removeRecordId)} → {keepName}</span>
           <h3>{finalName??'未命名记录'}</h3>
           <p>{type?.label??'未命名类型'} · {layer} · 保留 {byDisplay(display)} 的显示</p>
           <p>位置　{byDisplay(position)} · {fusionPosition(nodeFor(position))}</p>
           <p>样式　{byDisplay(style)} · {displayStyle(style)}</p>
           {hasChanges&&preview.canCommit&&preview.appearance&&appearanceLabel(preview.appearance)!==displayStyle(style)&&
             <p>融合后的外观　{appearanceLabel(preview.appearance)}</p>}
         </div>
         {hasChanges&&preview.blockers.map((x,i)=><p role="alert" key={i}>
           {x.kind==='relation-type'&&x.resource?relationName(x.resource)+' · ':''}{x.message}
         </p>)}
           {(preview.branchConflicts as any[]).map(x=>{const k=JSON.stringify({viewId:x.viewId,displayId:x.displayId,role:x.role,nodeDisplayId:x.nodeDisplayId});return <label className="field" key={k}>重复角色分支 · {relationName(x.relationId)} · {roleName(x.relationId,x.role)} · {viewName(x.viewId)}<select value={branches[k]??''} onChange={e=>{setBranches({...branches,[k]:e.target.value});invalidate();}}><option value="">选择保留的分支</option>{x.branchIds.map((id:string,i:number)=>{const item=x.styles?.find((s:any)=>s.branchId===id);return <option key={id} value={id}>{candidate(item?.originalParticipantId)}的分支 · 第 {i+1} 条 · {branchStyle(item?.style)}</option>;})}</select></label>})}
           {(preview.layoutImpacts as any[]).filter(x=>x.conflict).map(x=>{const k=JSON.stringify({viewId:x.viewId,...(x.contextId?{contextId:x.contextId}:{})}),context=x.contextId?(preview.contextImpacts as any[]).find(item=>item.contextId===x.contextId)?.contextLabel:undefined;return <label className="field" key={k}>{viewName(x.viewId)}{x.contextId?` · 专题「${context??'未命名专题'}」`:''}布局位置<select value={layouts[k]??''} onChange={e=>{setLayouts({...layouts,[k]:e.target.value as 'keep'|'remove'});invalidate();}}><option value="">请选择</option><option value="keep">保留对象：{layoutLabel(x.keep)}</option><option value="remove">并入对象：{layoutLabel(x.remove)}</option></select></label>})}
           {(preview.contextImpacts as any[]).filter(x=>x.activity?.options).map(x=><label className="field" key={x.contextId}>专题「{x.contextLabel}」中的对象状态<select value={contexts.get(x.contextId)??''} onChange={e=>{setEntry(setContexts,x.contextId,e.target.value as 'record'|'activity');invalidate();}}><option value="">请选择</option><option value="record">普通对象</option><option value="activity">活动对象</option></select></label>)}
         {needsPreview&&<p role="status">选择已变化，请重新预览。</p>}
         {hasChanges&&<>
           {preview.fieldImpacts.map(impact=>{
             const f=type?.fields.find(field=>field.id===impact.fieldId);
             const hasSources=impact.retainedSources.length||impact.removedSources.length;
             if(!hasSources&&(!impact.finalValue.present||(impact.fieldId===labelField&&finalName&&label===finalLabel)))return null;
             return f&&<div className="fusion-impact"  key={impact.fieldId}>
               <p><span>{f.label}</span>　<strong>{impact.finalValue.present?fieldValue(f,impact.finalValue.value):'无值'}</strong></p>
               {!!impact.retainedSources.length&&<p>保留文献　{impact.retainedSources.map(item=>sourceName(item.sourceId)).join('、')}</p>}
               {!!impact.removedSources.length&&<p className="fusion-removed">不再关联　{impact.removedSources.map(item=>sourceName(item.sourceId)).join('、')}</p>}
             </div>;
           })}
           {preview.unmappedFields.map((x,i)=>{const original=records.find(record=>record.id===x.recordId),field=types.find(type=>type.id===original?.typeId)?.fields.find(item=>item.id===x.fieldId);return <p key={i}>不保留　{candidate(x.recordId)}的{field?.label??'未命名字段'}（{x.value.present?text(x.value.value):'无值'}），文献 {x.sourceIds.map(sourceName).join('、')||'无'}。</p>;})}
           <FusionRelations {...relationProps} links={(preview.relations as RelationChange[]).map(change=>({relation:change.relation,change}))} after={afterName}/>
           {!!preview.references.length&&<p>改接 {preview.references.length} 处字段引用</p>}
           {(preview.displays as {viewId:string;id:string;layerName:string;entityId:string}[])
             .filter(x=>x.viewId!==view.id||!nodes.some(node=>node.id===x.id)).map(x=>
             <p key={JSON.stringify([x.viewId,x.id])}>{viewName(x.viewId)} · {x.layerName}　{candidate(x.entityId)}
               {x.entityId===keep?' 保持原位':` → ${afterName(keep)}，位置和样式保留`}</p>)}
           {(preview.contextImpacts as any[]).map(x=><div key={x.contextId}><p>专题「{x.contextLabel}」中的关联将改接到保留对象。</p>{(x.activity?.occurrences??[]).map((item:any,i:number)=><p key={i}>{item.resource==='membership'?`单元「${item.section}」的成员${item.role?`（${item.role}）`:''}`:'专题锚点'}：{item.recordName}{item.reason?` · ${item.reason}`:''}。</p>)}</div>)}
           {(preview.citations as any[]).map((x,i)=>{const loc=x.citation?.locator??{};return <p key={i}>引文　{sourceName(loc.sourceId)}{loc.versionId?` · 版本 ${loc.versionId}`:''}{loc.pageId?` · 页 ${loc.pageId}`:''}{loc.range?` · 范围 ${loc.range.start}–${loc.range.end}`:''}{loc.excerpt?` · 摘录「${loc.excerpt}」`:''}，关联至保留对象。</p>;})}
         </>}
       </fieldset></div>
       <div className="fusion-actions">
         <button type="button" disabled={busy} onClick={()=>{setPreview(undefined);setError('');}}>返回调整</button>
         {needsPreview||!preview.canCommit?actionPreview:<button type="button" className="primary" disabled={pending} onClick={()=>void confirm()}>确认融合</button>}
       </div>
     </section>}
 </aside>;
}

/** Compare the two saved positions in their common layer, without changing the canvas. */
function PositionChoice({nodes,position,fill}:{
  nodes:Props['nodes'];position:string;fill?:string;
}){
  const [a,b]=nodes.map(node=>node.position);
  if(!a||!b||(a.x===b.x&&a.y===b.y))return null;
  const dx=b.x-a.x,dy=b.y-a.y;
  const scale=Math.min(68/Math.abs(dx),44/Math.abs(dy));
  if(!Number.isFinite(scale)||scale===0)return null;
  const first=position===nodes[0].id;
  const x=dx*scale/2,y=dy*scale/2;
  return <svg className="fusion-positions" viewBox="0 0 110 86" role="img"
    aria-label={'图层内相对位置，保留 '+(first?'A':'B')+' 的位置'}>
    <line x1={55-x} y1={43-y} x2={55+x} y2={43+y} stroke="currentColor" strokeDasharray="3 3"/>
    {nodes.map((node,i)=>{
      const active=node.id===position,sign=i===0?-1:1;
      return <g key={node.id} transform={`translate(${55+x*sign} ${43+y*sign})`}>
        <circle r={active?6:4} fill={active?(fill??'var(--ml-accent)'):'var(--ml-panel)'}
          stroke={active?'var(--ml-text)':'currentColor'} strokeWidth={active?2:1}/>
        <text y={sign*y<0?-10:17} fontSize="11" textAnchor="middle" fill={active?'var(--ml-text)':'currentColor'}>{i===0?'A':'B'}</text>
      </g>;
    })}
  </svg>;
}
