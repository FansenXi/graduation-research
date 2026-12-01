import {projectEditFailureMessage} from './project-service';
import type {LiveStyleAnchor} from '../../../packages/workspace-commands/src/live-style-intent.js';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {AuthoredLabelField,AuthoredLabelSpec,AuthoredLabelStage,AuthoredStyleMatch,DomainSchema,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import type {NodeStyleProperty} from '../../../packages/presentation-engine/src/index.js';
import {applyAuthoredNodeRuleEdit,applyAuthoredStyleEdit,inspectAuthoredStyles} from '../../../packages/view-engine/src/index.js';
import type {ViewNodeRuleRemoveOperation,ViewNodeRuleSetOperation,ViewStyleClearOperation,ViewStyleSetOperation} from '../../../packages/workspace-commands/src/index.js';
import {nodeOverride} from '../../../packages/presentation-engine/src/node-style-inheritance.js';
import {buildNodePanelModel,NODE_PANEL_PROPERTIES,type NodePanelScope,type NodeRule,type ResolvedNode} from './authored-node-style-panel-model.js';
import {readableNodeResolution} from './authored-node-styles.js';

export type NodeStyleOperation=ViewStyleSetOperation|ViewStyleClearOperation|ViewNodeRuleSetOperation|ViewNodeRuleRemoveOperation;
export interface NodeStyleSaveContext {
  expectedView:ViewDefinition;expectedGraphRevision:number;expectedNodeDisplayId:string;expectedWorkspaceToken:object;
}
export interface AuthoredNodeStylePanelProps {
  view:ViewDefinition;snapshot:GraphSnapshot;schema:DomainSchema;nodeDisplayId:string;workspaceToken:object;sessionKey?:string;
  recordName:(id:string)=>string;sourceName:(id:string)=>string;onSave:(operations:readonly NodeStyleOperation[],expected:NodeStyleSaveContext)=>Promise<void>;
  onLive?:(operation:NodeStyleOperation,groupId:string,cancel:boolean,baseline:ViewDefinition,anchor:LiveStyleAnchor,effectiveBefore?:unknown)=>Promise<void>;
  onRaw?:(operation:ViewStyleSetOperation,groupId:string,baseline:ViewDefinition,anchor:LiveStyleAnchor,raw:string,composing:boolean,effectiveBefore?:unknown)=>void;
  requestedScope?:{scope:NodePanelScope;ruleId?:string;nonce:string};
  outcomePending?:boolean;
  canUndo:boolean;canRedo:boolean;onHistory:(direction:'undo'|'redo')=>Promise<void>;onDraftChange?:(dirty:boolean)=>void;onClose:()=>void;
}
const titles:Record<NodeStyleProperty,string>={shape:'形状',fill:'填充',stroke:'描边',
  'labels.overview':'概览标签','labels.detail':'细节标签','labels.selected':'选中标签'};
const shapes:Record<string,string>={circle:'圆形',square:'方形',diamond:'菱形',triangle:'三角形'};

type SimpleProperty='shape'|'fill'|'stroke';
function SimpleEditor({property,value,dirty,onDirty,onSet,live}:{property:SimpleProperty;value:unknown;dirty:boolean;live:boolean;
  onDirty:(value:boolean)=>void;onSet:(value:unknown)=>boolean}){
  const initial=typeof value==='string'?value:property==='shape'?'circle':property==='fill'?'#77929e':'#e3cda2';
  const [text,setText]=useState(initial);
  const focused=useRef(false);useEffect(()=>{if(live&&!focused.current)setText(initial);},[initial,live]);
  return <div className="field">
    {property==='shape'?<select aria-label="形状值" value={text} onFocus={()=>{focused.current=true;}} onBlur={()=>{focused.current=false;}} onChange={event=>{const next=event.target.value;setText(next);if(live)onSet(next);else onDirty(true);}}>
      {Object.entries(shapes).map(([id,label])=><option key={id} value={id}>{label}</option>)}
    </select>:<input aria-label={`${titles[property]}值`} type="color" value={text} style={{height:36,padding:3}} onFocus={()=>{focused.current=true;}} onBlur={()=>{focused.current=false;}}
      onChange={event=>{const next=event.target.value;setText(next);if(live)onSet(next);else onDirty(true);}}/>}
    {!live&&<button type="button" className="zoom-chip" aria-label={`设置${titles[property]}`} onClick={()=>{if(onSet(text))onDirty(false);}}>设置</button>}{' '}
    {!live&&dirty&&<button type="button" className="zoom-chip" onClick={()=>{setText(initial);onDirty(false);}}>恢复输入</button>}
  </div>;
}

function LabelEditor({stage,value,fields,dirty,onDirty,onSet,onRaw,live}:{stage:AuthoredLabelStage;value:unknown;
  fields:readonly {id:string;label:string}[];dirty:boolean;live:boolean;onDirty:(value:boolean)=>void;onSet:(value:AuthoredLabelSpec,group?:string,cancel?:boolean,effectiveBefore?:AuthoredLabelSpec)=>boolean;onRaw?:(value:AuthoredLabelSpec,raw:string,group:string,effectiveBefore:AuthoredLabelSpec)=>void}){
  const initial=(value&&typeof value==='object'?structuredClone(value):{fields:[]}) as AuthoredLabelSpec;
  const [items,setItems]=useState<AuthoredLabelField[]>(()=>[...initial.fields]);
  const [separator,setSeparator]=useState(initial.separator??' · '),[fallback,setFallback]=useState(initial.fallback??'');
  const [choice,setChoice]=useState('');
  const focus=useRef<{id:string;initial:string;composing:boolean}|null>(null);
  const valueSignature=JSON.stringify(value);
  useEffect(()=>{if(live&&!focus.current){setItems([...initial.fields]);setSeparator(initial.separator??' · ');setFallback(initial.fallback??'');}},[valueSignature,live]);
  const publish=(nextItems:AuthoredLabelField[],nextSeparator:string,nextFallback:string,group?:string,cancel=false)=>{
    const next:AuthoredLabelSpec={...initial,fields:nextItems,separator:nextSeparator,...(nextFallback?{fallback:nextFallback}:{})};
    if(!nextFallback)delete next.fallback;
    if(live)onSet(next,group,cancel,{...initial,separator:initial.separator??' · '});else onDirty(true);
  };
  const begin=(value:string)=>{focus.current={id:crypto.randomUUID(),initial:value,composing:false};};
  const changed=(value:string,apply:(group?:string,cancel?:boolean)=>void)=>{
    if(focus.current?.composing)return;
    apply(focus.current?.id,!!focus.current&&value===focus.current.initial);
  };
  const rawComposition=(nextItems:AuthoredLabelField[],nextSeparator:string,nextFallback:string,raw:string)=>{
    if(!live||!focus.current?.composing)return;
    const next:AuthoredLabelSpec={...initial,fields:nextItems,separator:nextSeparator,...(nextFallback?{fallback:nextFallback}:{})};if(!nextFallback)delete next.fallback;
    onRaw?.(next,raw,focus.current.id,{...initial,separator:initial.separator??' · '});
  };
  const name=(id:string)=>fields.find(field=>field.id===id)?.label??'已移除字段';
  const title=titles[`labels.${stage}`];
  const reset=()=>{setItems([...initial.fields]);setSeparator(initial.separator??' · ');setFallback(initial.fallback??'');setChoice('');onDirty(false);};
  const save=()=>{
    const next:AuthoredLabelSpec={...initial,fields:items,separator,...(fallback?{fallback}:{})};
    if(!fallback)delete next.fallback;
    if(onSet(next))onDirty(false);
  };
  return <div>
    <label className="field">选择字段<select aria-label={`${title}字段`} value={choice}
      onChange={event=>{const next=event.target.value;if(live&&next){const updated=[...items,{fieldId:next}];setItems(updated);setChoice('');publish(updated,separator,fallback);}else{setChoice(next);onDirty(true);}}}>
      <option value="">选择字段</option>{fields.filter(field=>!items.some(item=>item.fieldId===field.id)).map(field=><option key={field.id} value={field.id}>{field.label}</option>)}
    </select></label>
    {!live&&<button type="button" className="zoom-chip" aria-label={`添加${title}字段`} disabled={!choice}
      onClick={()=>{const next=[...items,{fieldId:choice}];setItems(next);setChoice('');publish(next,separator,fallback);}}>添加字段</button>}
    {items.length>0&&<ol className="layer-display-list">{items.map((item,index)=><li key={`${item.fieldId}:${index}`}>
      {name(item.fieldId)}
      <label className="field">字段为空时显示<input value={item.fallback??''} onFocus={event=>begin(event.target.value)} onBlur={()=>{focus.current=null;}}
        onCompositionStart={()=>{if(focus.current)focus.current.composing=true;}} onCompositionEnd={event=>{if(focus.current)focus.current.composing=false;const value=event.currentTarget.value;const next=[...items];next[index]={...item,fallback:value};setItems(next);changed(value,(group,cancel)=>publish(next,separator,fallback,group,cancel));}}
        onChange={event=>{const value=event.target.value;const next=[...items];next[index]={...item,fallback:value};setItems(next);rawComposition(next,separator,fallback,value);changed(value,(group,cancel)=>publish(next,separator,fallback,group,cancel));}}/></label>
      <button type="button" className="zoom-chip" disabled={index===0} aria-label={`上移${name(item.fieldId)}`} onClick={()=>{
        const next=[...items];[next[index-1],next[index]]=[next[index]!,next[index-1]!];setItems(next);publish(next,separator,fallback);
      }}>上移</button>{' '}
      <button type="button" className="zoom-chip" aria-label={`移除${name(item.fieldId)}`} onClick={()=>{
        const next=items.filter((_,at)=>at!==index);setItems(next);publish(next,separator,fallback);
      }}>移除</button>
    </li>)}</ol>}
    <label className="field">字段间隔<input aria-label={`${title}分隔符`} value={separator} onFocus={event=>begin(event.target.value)} onBlur={()=>{focus.current=null;}}
      onCompositionStart={()=>{if(focus.current)focus.current.composing=true;}} onCompositionEnd={event=>{if(focus.current)focus.current.composing=false;const value=event.currentTarget.value;setSeparator(value);changed(value,(group,cancel)=>publish(items,value,fallback,group,cancel));}}
      onChange={event=>{const value=event.target.value;setSeparator(value);rawComposition(items,value,fallback,value);changed(value,(group,cancel)=>publish(items,value,fallback,group,cancel));}}/></label>
    <label className="field">全部为空时显示<input aria-label={`${title}后备文本`} value={fallback} onFocus={event=>begin(event.target.value)} onBlur={()=>{focus.current=null;}}
      onCompositionStart={()=>{if(focus.current)focus.current.composing=true;}} onCompositionEnd={event=>{if(focus.current)focus.current.composing=false;const value=event.currentTarget.value;setFallback(value);changed(value,(group,cancel)=>publish(items,separator,value,group,cancel));}}
      onChange={event=>{const value=event.target.value;setFallback(value);rawComposition(items,separator,value,value);changed(value,(group,cancel)=>publish(items,separator,value,group,cancel));}}/></label>
    {!live&&<button type="button" className="zoom-chip" aria-label={`设置${title}`} onClick={save}>设置</button>}{' '}
    {!live&&dirty&&<button type="button" className="zoom-chip" aria-label={`恢复${title}输入`} onClick={reset}>恢复输入</button>}
  </div>;
}

export function AuthoredNodeStylePanel({view,snapshot,schema,nodeDisplayId,workspaceToken,sessionKey,recordName,sourceName,onSave,onLive,onRaw,requestedScope,outcomePending,canUndo,canRedo,onHistory,onDraftChange,onClose}:AuthoredNodeStylePanelProps){
  const signature=JSON.stringify([view,snapshot.revision,nodeDisplayId]);
  const [origin,setOrigin]=useState(signature),[originToken,setOriginToken]=useState(workspaceToken),[anchor,setAnchor]=useState(nodeDisplayId);
  const [anchorScope,setAnchorScope]=useState(()=>JSON.stringify([sessionKey,view.id]));
  const [draft,setDraft]=useState(()=>structuredClone(view)),[graph,setGraph]=useState(()=>structuredClone(snapshot));
  const [draftSchema,setDraftSchema]=useState(()=>structuredClone(schema)),[pending,setPending]=useState<NodeStyleOperation[]>([]);
  const [scope,setScope]=useState<NodePanelScope>('node-display'),[ruleId,setRuleId]=useState('');
  useEffect(()=>{if(requestedScope){setScope(requestedScope.scope);setRuleId(requestedScope.ruleId??'');}},[requestedScope?.nonce]);
  const [dirtyInputs,setDirtyInputs]=useState<Record<string,boolean>>({}),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{if(!outcomePending)setError(previous=>/^操作(?:结果尚未确认|已提交)/.test(previous)?'':previous);},[outcomePending]);
  const [ruleMode,setRuleMode]=useState('type'),[ruleField,setRuleField]=useState('');
  const dirty=Object.values(dirtyInputs).some(Boolean),hasDraft=dirty||pending.length>0,stale=onLive?anchor!==nodeDisplayId||anchorScope!==JSON.stringify([sessionKey,view.id]):origin!==signature||originToken!==workspaceToken;
  useEffect(()=>{onDraftChange?.(hasDraft);return ()=>onDraftChange?.(false);},[hasDraft,onDraftChange]);
  const reset=()=>{
    setOrigin(signature);setOriginToken(workspaceToken);setAnchorScope(JSON.stringify([sessionKey,view.id]));setAnchor(nodeDisplayId);setDraft(structuredClone(view));
    setGraph(structuredClone(snapshot));setDraftSchema(structuredClone(schema));setPending([]);setDirtyInputs({});
    setScope('node-display');setRuleId('');setRuleMode('type');setRuleField('');setError('');
  };
  useEffect(()=>{if(stale&&!hasDraft&&!busy)reset();},[stale,hasDraft,busy,signature,workspaceToken]);
  useEffect(()=>{if(onLive&&!stale){setOrigin(signature);setOriginToken(workspaceToken);setDraft(structuredClone(view));setGraph(structuredClone(snapshot));setDraftSchema(structuredClone(schema));}},[signature,workspaceToken,nodeDisplayId,sessionKey]);
  const first=useMemo(()=>buildNodePanelModel(draft,graph,draftSchema,anchor,scope,ruleId),[draft,graph,draftSchema,anchor,scope,ruleId]);
  const selectedRule=first.status==='ready'?(first.rules.find(rule=>rule.id===ruleId)?.id??first.rules[0]?.id):undefined;
  const model=useMemo(()=>scope==='rule'&&selectedRule!==ruleId?buildNodePanelModel(draft,graph,draftSchema,anchor,scope,selectedRule):first,
    [scope,selectedRule,ruleId,draft,graph,draftSchema,anchor,first]);
  const mark=(key:string,value:boolean)=>setDirtyInputs(previous=>({...previous,[key]:value}));
  const stage=(property:NodeStyleProperty,value?:unknown,clear=false,group:string=crypto.randomUUID(),cancel=false,effectiveBefore?:unknown)=>{
    if(model.status!=='ready'||!model.target||busy||stale)return false;
    try{
      const config=applyAuthoredStyleEdit(draft,{kind:'node',target:model.target,property,...(clear?{clear:true}:{value})});
      const op:NodeStyleOperation=clear?{type:'view.style.clear',viewId:draft.id,kind:'node',target:model.target,property}:
        {type:'view.style.set',viewId:draft.id,kind:'node',target:model.target,property,value};
      setDraft(onLive&&cancel?structuredClone(view):{...draft,authoredStyles:config});
      if(onLive)void onLive(op,group,cancel,draft,{kind:'node',nodeDisplayId:anchor},effectiveBefore).catch(cause=>setError(projectEditFailureMessage(cause,`样式尚未生效：${String(cause)}`)));
      else setPending(previous=>[...previous,op]);setError('');return true;
    }catch(cause){setError(`无法暂存样式：${String(cause)}`);return false;}
  };
  const save=async()=>{
    if(!pending.length||dirty||busy||stale)return;
    setBusy(true);setError('');
    try{await onSave(pending,{expectedView:structuredClone(view),expectedGraphRevision:snapshot.revision,
      expectedNodeDisplayId:anchor,expectedWorkspaceToken:workspaceToken});onClose();}
    catch(cause){setError(projectEditFailureMessage(cause,`保存失败：${String(cause)}`));}finally{setBusy(false);}
  };
  const history=async(direction:'undo'|'redo')=>{
    if(hasDraft||busy||stale)return;setBusy(true);setError('');
    try{await onHistory(direction);}catch(cause){setError(`操作未恢复：${String(cause)}`);}finally{setBusy(false);}
  };
  let content;
  if(model.status!=='ready')content=<p role="alert">{model.reason==='occupied'?'当前视图的作者样式字段由其他扩展占用。':'当前节点显示或样式无法读取，请重新选择。'}</p>;
  else{
    const type=draftSchema.recordTypes.find(item=>item.id===model.record.typeId);
    const fields=(type?.fields??[]).map(field=>({id:field.id,label:field.label??'未命名字段',dataType:field.dataType}));
    const fieldName=(id:string)=>fields.find(field=>field.id===id)?.label??'已移除字段';
    const fieldValue=(id:string,value:unknown)=>{
      const dataType=fields.find(field=>field.id===id)?.dataType;
      return Array.isArray(value)&&dataType==='source-reference-list'?value.map(id=>typeof id==='string'?sourceName(id):String(id)).join('、'):
        typeof value==='string'&&dataType==='record-reference'?recordName(value):
        typeof value==='string'&&dataType==='source-reference'?sourceName(value):value===null?'空值':String(value);
    };
    const ruleName=(rule:NodeRule)=>{
      const index=model.rules.findIndex(item=>item.id===rule.id),match=rule.match,parts:string[]=[];
      if(match.layerId)parts.push(model.layerName);
      if(match.typeId)parts.push(type?.label??'当前记录类型');
      if(match.field)parts.push(`${fieldName(match.field.fieldId)} = ${fieldValue(match.field.fieldId,match.field.equals)}`);
      return `规则 ${index+1} · ${parts.join(' · ')||'全部记录'} · 优先级 ${rule.priority}`;
    };
    const source=(resolution:ResolvedNode|undefined,property:NodeStyleProperty)=>{
      if(!resolution)return '画布默认';
      const stage=property.startsWith('labels.')?resolution.label?.sourceStage:undefined;
      const key:NodeStyleProperty=stage?`labels.${stage}`:property;
      const ref=resolution.sources[key];
      if(!ref)return '画布默认';
      if(ref.level==='view')return '当前视图';
      if(ref.level==='layer')return `图层「${model.layerName}」`;
      if(ref.level==='display')return '此节点显示';
      const rule=model.rules.find(item=>item.id===ref.id);return rule?ruleName(rule):'规则';
    };
    const shown=(resolution:ResolvedNode|undefined,property:NodeStyleProperty)=>{
      if(!resolution)return '画布默认';
      if(property.startsWith('labels.'))return `${readableNodeResolution(resolution,graph,draftSchema,{recordName,sourceName}).label?.text||'使用记录名称'} · ${source(resolution,property)}`;
      const value=resolution.style[property as SimpleProperty];
      return `${property==='shape'?shapes[String(value)]??'圆形':value??'默认颜色'} · ${source(resolution,property)}`;
    };
    const scalarFields=fields.filter(field=>{
      const value=model.record.fields[field.id];
      return value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value);
    });
    const createRule=()=>{
      if(busy||stale)return;
      if(Object.entries(dirtyInputs).some(([key,value])=>key!=='rule'&&value)){
        setError('请先设置或恢复正在编辑的内容');return;
      }
      const value=model.record.fields[ruleField];
      if(ruleMode.includes('field')&&(!ruleField||!(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value)))){
        setError('请选择当前记录中有标量值的字段');return;
      }
      const match:AuthoredStyleMatch={typeId:model.record.typeId,...(ruleMode.startsWith('layer')?{layerId:model.layerId}:{}),
        ...(ruleMode.includes('field')?{field:{fieldId:ruleField,equals:value as string|number|boolean|null}}:{})};
      const inspection=inspectAuthoredStyles(draft),rules=inspection.status==='authored'?inspection.config.node?.rules??[]:[];
      const max=rules.reduce((highest,rule)=>Math.max(highest,rule.priority),-1);
      if(max>=Number.MAX_SAFE_INTEGER){setError('规则优先级已满');return;}
      const randomId=typeof crypto.randomUUID==='function'?crypto.randomUUID():
        [...crypto.getRandomValues(new Uint8Array(16))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
      const id=`node-rule:${randomId}`,priority=max+1;
      try{
        const config=applyAuthoredNodeRuleEdit(draft,{action:'set',ruleId:id,priority,match});
        const op:ViewNodeRuleSetOperation={type:'view.style.rule.set',viewId:draft.id,kind:'node',ruleId:id,priority,match};
        setDraft({...draft,authoredStyles:config});if(onLive)void onLive(op,crypto.randomUUID(),false,draft,{kind:'node',nodeDisplayId:anchor}).catch(cause=>setError(projectEditFailureMessage(cause,`规则尚未生效：${String(cause)}`)));else setPending(previous=>[...previous,op]);setRuleId(id);mark('rule',false);setError('');
      }catch(cause){setError(`无法创建规则：${String(cause)}`);}
    };
    content=<>
      <p className="help">{recordName(model.record.id)} · {model.layerName}</p>
      <fieldset disabled={busy||stale} style={{border:0,padding:0,margin:0,minWidth:0}}>
        <label className="field">作用范围<select aria-label="节点样式作用范围" value={scope} onChange={event=>{
          if(dirty){setError('请先设置或恢复正在编辑的内容');return;}setError('');setScope(event.target.value as NodePanelScope);
        }}>
          <option value="view">整个视图</option><option value="layer">当前图层 · {model.layerName}</option>
          <option value="rule">类型或字段规则</option><option value="node-display">此节点显示</option>
        </select></label>
        {scope==='rule'&&<>
          {!!model.rules.length&&<label className="field">已有匹配规则<select aria-label="节点样式规则" value={selectedRule??''} onChange={event=>{
            if(dirty){setError('请先设置或恢复正在编辑的内容');return;}setRuleId(event.target.value);
          }}>{model.rules.map(rule=><option key={rule.id} value={rule.id}>{ruleName(rule)}</option>)}</select></label>}
          {selectedRule&&<button type="button" className="zoom-chip" onClick={()=>{
            if(dirty){setError('请先设置或恢复正在编辑的内容');return;}
            try{const op:ViewNodeRuleRemoveOperation={type:'view.style.rule.remove',viewId:draft.id,kind:'node',ruleId:selectedRule};
              const config=applyAuthoredNodeRuleEdit(draft,{action:'remove',ruleId:selectedRule});setDraft({...draft,authoredStyles:config});setRuleId('');
              if(onLive)void onLive(op,crypto.randomUUID(),false,draft,{kind:'node',nodeDisplayId:anchor}).catch(cause=>setError(projectEditFailureMessage(cause,`规则尚未生效：${String(cause)}`)));else setPending(previous=>[...previous,op]);
            }catch(cause){setError(`无法删除规则：${String(cause)}`);}
          }}>删除规则</button>}
          <details><summary>创建规则</summary>
            <label className="field">规则范围<select aria-label="新节点规则范围" value={ruleMode} onChange={event=>{setRuleMode(event.target.value);mark('rule',true);}}>
              <option value="type">当前记录类型</option><option value="layer-type">当前图层和记录类型</option>
              <option value="field">当前类型与字段值</option><option value="layer-field">当前图层、类型与字段值</option>
            </select></label>
            {ruleMode.includes('field')&&<label className="field">匹配当前记录的字段<select aria-label="新节点规则字段" value={ruleField}
              onChange={event=>{setRuleField(event.target.value);mark('rule',true);}}>
              <option value="">选择字段</option>{scalarFields.map(field=><option key={field.id} value={field.id}>{field.label} · {fieldValue(field.id,model.record.fields[field.id])}</option>)}
            </select></label>}
            <button type="button" className="zoom-chip" onClick={createRule}>添加规则</button>{' '}
            {dirtyInputs.rule&&<button type="button" className="zoom-chip" onClick={()=>{setRuleMode('type');setRuleField('');mark('rule',false);}}>恢复规则输入</button>}
          </details>
        </>}
        {model.target&&NODE_PANEL_PROPERTIES.map(property=>{
          const current=nodeOverride(model.override,property),has=current!==undefined;
          const stageName=property.startsWith('labels.')?property.slice(7) as AuthoredLabelStage:'overview';
          const inherited=model.inherited[property],effective=model.effective[stageName];
          const inheritedProperty=property.startsWith('labels.')&&inherited?.label?.sourceStage
            ?`labels.${inherited.label.sourceStage}` as NodeStyleProperty:property;
          const inheritedValue=nodeOverride(inherited?.style??{},inheritedProperty);
          const key=onLive?JSON.stringify([model.target,property]):JSON.stringify([model.target,property,current??null,inheritedValue??null]);
          return <fieldset className="layer-editor-group" aria-label={`${titles[property]}属性`} key={key}>
            <legend>{titles[property]}</legend>
            <p className="help">本范围：{has?(property.startsWith('labels.')?'已设置':property==='shape'?shapes[String(current)]:String(current)):'未设置'}</p>
            <p className="help">继承：{shown(inherited,property)}</p>
            <p className="help">当前显示：{shown(effective,property)}</p>
            {property.startsWith('labels.')?<LabelEditor stage={stageName} value={current??inheritedValue}
              fields={fields} live={!!onLive} dirty={!!dirtyInputs[property]} onDirty={value=>mark(property,value)} onRaw={(value,raw,group,effectiveBefore)=>onRaw?.({type:'view.style.set',viewId:draft.id,kind:'node',target:model.target!,property,value},group,draft,{kind:'node',nodeDisplayId:anchor},raw,true,effectiveBefore)} onSet={(value,group,cancel,effectiveBefore)=>stage(property,value,false,group,cancel,effectiveBefore)}/>:
              <SimpleEditor property={property as SimpleProperty} value={current??nodeOverride(inherited?.style??{},property)}
                live={!!onLive} dirty={!!dirtyInputs[property]} onDirty={value=>mark(property,value)} onSet={value=>stage(property,value)}/>}
            {' '}<button type="button" className="zoom-chip" disabled={!has} aria-label={`清除${titles[property]}`}
              onClick={()=>{if(stage(property,undefined,true))mark(property,false);}}>清除</button>
          </fieldset>;
        })}
      </fieldset>
      <div style={{position:'sticky',bottom:0,background:'#1a2630',borderTop:'1px solid #394752',padding:'0 0 8px'}}>
        {(!onLive||pending.length>0)&&<button type="button" className="primary" disabled={busy||stale||dirty||!pending.length} onClick={()=>void save()}>保存节点样式</button>}{' '}
        <button type="button" className="zoom-chip" disabled={busy} onClick={onClose}>取消</button>
        {pending.length>0&&<span className="help"> {pending.length} 项待保存</span>}
        {dirty&&<p className="help">请先设置或恢复正在编辑的内容。</p>}
        <div><button type="button" className="zoom-chip" disabled={busy||stale||hasDraft||!canUndo} onClick={()=>void history('undo')}>撤销上一步</button>{' '}
          <button type="button" className="zoom-chip" disabled={busy||stale||hasDraft||!canRedo} onClick={()=>void history('redo')}>重做上一步</button></div>
        {error&&<p role="alert">{error}</p>}
      </div>
    </>;
  }
  return <aside className="inspector" aria-label="节点样式">
    <div className="inspector-title"><span>节点样式</span><button type="button" aria-label="关闭节点样式" disabled={busy} onClick={onClose}>×</button></div>
    <div className="form">{stale&&hasDraft&&<div role="alert"><p>视图、数据或选中节点已变化，请重新加载后编辑。</p>
      <button type="button" className="zoom-chip" disabled={busy} onClick={reset}>放弃草稿并重新加载</button></div>}{content}</div>
  </aside>;
}
