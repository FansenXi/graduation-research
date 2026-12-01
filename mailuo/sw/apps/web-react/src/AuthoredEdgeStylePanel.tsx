import {projectEditFailureMessage} from './project-service';
import type {LiveStyleAnchor} from '../../../packages/workspace-commands/src/live-style-intent.js';
import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type {AuthoredDirection,AuthoredEdgeStyle,GraphSnapshot,RelationEntity,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {colorAtLightness,type AuthoredStyleSource,type EdgeStyleProperty} from '../../../packages/presentation-engine/src/index.js';
import {applyAuthoredStyleEdit} from '../../../packages/view-engine/src/index.js';
import type {ViewStyleClearOperation,ViewStyleSetOperation} from '../../../packages/workspace-commands/src/index.js';
import {buildEdgePanelModel,EDGE_PANEL_PROPERTIES,type EdgePanelScope,type EdgePanelTarget,type EdgeRule,type ResolvedEdge} from './authored-edge-style-panel-model.js';
import {visualTokens} from './spatial/visual-tokens.js';

export type EdgeStylePanelOperation=ViewStyleSetOperation|ViewStyleClearOperation;
export interface EdgeStyleSaveContext {
  /** Compare these with the latest workspace immediately before committing the batch. */
  expectedView:ViewDefinition;
  expectedGraphRevision:number;
  expectedSelection:EdgePanelTarget;
  expectedWorkspaceToken?:object;
}
export interface AuthoredEdgeStylePanelProps {
  view:ViewDefinition;
  snapshot:GraphSnapshot;
  selection:EdgePanelTarget;
  /** Stable editor instance; changing it invalidates an outstanding draft. */
  workspaceToken?:object;
  sessionKey?:string;
  inputDrafts?:Map<string,string>;
  recordName:(id:string)=>string;
  relationName:(id:string)=>string;
  roleName?:(role:string,relation:RelationEntity)=>string;
  relationTypeName?:(typeId:string)=>string;
  relationFieldName?:(typeId:string,fieldId:string)=>string;
  /** Persist the complete ordered batch atomically; reject to keep the draft open. */
  onSave:(operations:readonly EdgeStylePanelOperation[],expected:EdgeStyleSaveContext)=>Promise<void>;
  onLive?:(operation:EdgeStylePanelOperation,groupId:string,cancel:boolean,baseline:ViewDefinition,anchor:LiveStyleAnchor)=>Promise<void>;
  onRaw?:(operation:ViewStyleSetOperation,groupId:string,baseline:ViewDefinition,anchor:LiveStyleAnchor,raw:string,composing:boolean)=>void;
  requestedScope?:{scope:EdgePanelScope;ruleId?:string;nonce:string};
  outcomePending?:boolean;
  canUndo?:boolean;
  canRedo?:boolean;
  onHistory?:(direction:'undo'|'redo')=>Promise<void>;
  onDraftChange?:(dirty:boolean)=>void;
  onClose:()=>void;
}

const TITLES:Record<EdgeStyleProperty,string>={widthPx:'线宽',line:'线型',color:'颜色',lightness:'明度',
  opacity:'不透明度',name:'名称',direction:'方向',roleLabels:'角色标签'};
const FALLBACKS:Record<EdgeStyleProperty,unknown>={widthPx:1,line:'solid',color:visualTokens.color.edge.context,
  lightness:undefined,opacity:.85,name:undefined,direction:'none',roleLabels:false};
const OPTION_LINE:Record<string,string>={solid:'实线',dashed:'虚线',dotted:'点线'};

function formatValue(property:EdgeStyleProperty,value:unknown,roleLabel:(role:string)=>string,fieldLabel:(id:string)=>string):string{
  if(value===undefined)return property==='lightness'?'不调整':property==='name'?'无名称':'未设置';
  if(property==='widthPx'){
    if(value&&typeof value==='object')return `按${fieldLabel((value as {fieldId:string}).fieldId)}映射`;
    return `${value} 像素`;
  }
  if(property==='line')return OPTION_LINE[String(value)]??'未知线型';
  if(property==='lightness'||property==='opacity')return `${Number((Number(value)*100).toFixed(2))}%`;
  if(property==='roleLabels')return value?'显示':'隐藏';
  if(property==='direction'){
    if(value==='none')return '无箭头';
    if(value&&typeof value==='object'){
      const direction=value as Exclude<AuthoredDirection,'none'>;
      return `${roleLabel(direction.fromRole)} → ${roleLabel(direction.toRole)}`;
    }
    return '无箭头';
  }
  return String(value)||'空名称';
}

type EditorProps={property:EdgeStyleProperty;override:unknown;inherited:unknown;roles:string[];
  roleLabel:(role:string)=>string;dirty:boolean;live:boolean;inputDrafts?:Map<string,string>;draftKey:string;onDirty:(dirty:boolean)=>void;onSet:(value:unknown,group?:string,cancel?:boolean,raw?:string)=>boolean;onRaw?:(raw:string,group:string,composing:boolean)=>void};
function PropertyEditor({property,override,inherited,roles,roleLabel,dirty,onDirty,onSet,onRaw,live,inputDrafts,draftKey}:EditorProps){
  const seed=override??inherited??FALLBACKS[property],numeric=property==='widthPx'||property==='lightness'||property==='opacity';
  const initial=typeof seed==='number'?(property==='widthPx'?seed:seed*100):property==='widthPx'?1:property==='lightness'?50:property==='opacity'?85:0;
  const initialText=numeric?String(initial):typeof seed==='string'&&property!=='direction'?seed:'';
  const initialChoice=property==='line'?String(seed):property==='roleLabels'?String(seed===true):'';
  const [text,setText]=useState(()=>inputDrafts?.get(draftKey)??initialText);
  const [choice,setChoice]=useState(initialChoice);
  const initialDirection=seed&&typeof seed==='object'?seed as Exclude<AuthoredDirection,'none'>:undefined;
  const [direction,setDirection]=useState(initialDirection?'arrow':'none');
  const [from,setFrom]=useState(initialDirection?.fromRole??roles[0]??''),[to,setTo]=useState(initialDirection?.toRole??roles[1]??'');
  const [error,setError]=useState(()=>inputDrafts?.has(draftKey)?'输入尚未生效，请检查后继续编辑。':'');
  const focus=useRef<{id:string;initial:string;composing:boolean}|null>(null);
  const seedSignature=JSON.stringify([override,inherited,roles]);
  useEffect(()=>{if(live&&!focus.current){const saved=inputDrafts?.get(draftKey);setText(saved??initialText);setChoice(initialChoice);setDirection(initialDirection?'arrow':'none');setFrom(initialDirection?.fromRole??roles[0]??'');setTo(initialDirection?.toRole??roles[1]??'');setError(saved===undefined?'':'输入尚未生效，请检查后继续编辑。');}},[seedSignature,live,draftKey]);
  const set=(nextText=text,nextChoice=choice,nextDirection=direction,nextFrom=from,nextTo=to,group?:string,cancel=false)=>{
    let value:unknown;
    if(numeric){
      const number=Number(nextText);
      if(!nextText.trim()||!Number.isFinite(number)||(property==='widthPx'?number<=0:number<0||number>100)){
        setError(property==='widthPx'?'请输入大于零的线宽':'请输入 0 到 100 之间的百分数');return;
      }
      value=property==='widthPx'?number:number/100;
    }else if(property==='direction'){
      if(nextDirection==='arrow'&&(!roles.includes(nextFrom)||!roles.includes(nextTo)||nextFrom===nextTo)){
        setError('请选择两个不同且有参与者的角色');return;
      }
      value=nextDirection==='none'?'none':{fromRole:nextFrom,toRole:nextTo};
    }else if(property==='roleLabels')value=nextChoice==='true';
    else if(property==='line')value=nextChoice;
    else value=nextText;
    const unchanged=typeof value!=='object'&&value===seed;
    const raw=numeric||property==='name'||property==='color'?nextText:undefined;
    setError('');if(onSet(value,group,cancel||unchanged,raw))onDirty(false);
  };
  const reset=()=>{
    setText(initialText);setChoice(initialChoice);setDirection(initialDirection?'arrow':'none');
    setFrom(initialDirection?.fromRole??roles[0]??'');setTo(initialDirection?.toRole??roles[1]??'');
    setError('');onDirty(false);
  };
  let control:ReactNode;
  if(property==='line')control=<select aria-label="线型值" value={choice} onChange={event=>{const next=event.target.value;setChoice(next);if(live)set(text,next);else onDirty(true);}}>
    <option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option>
  </select>;
  else if(property==='roleLabels')control=<select aria-label="角色标签值" value={choice} onChange={event=>{const next=event.target.value;setChoice(next);if(live)set(text,next);else onDirty(true);}}>
    <option value="true">显示</option><option value="false">隐藏</option>
  </select>;
  else if(property==='direction')control=<>
    <select aria-label="方向值" value={direction} onChange={event=>{const next=event.target.value;setDirection(next);if(live)set(text,choice,next);else onDirty(true);}}>
      <option value="none">无箭头</option><option value="arrow">指定起点和终点</option>
    </select>
    {direction==='arrow'&&<>
      <label className="field">起点角色<select aria-label="起点角色" value={from} onChange={event=>{const next=event.target.value;setFrom(next);if(live)set(text,choice,direction,next,to);else onDirty(true);}}>
        <option value="">选择起点</option>{roles.map(role=><option key={role} value={role}>{roleLabel(role)}</option>)}
      </select></label>
      <label className="field">终点角色<select aria-label="终点角色" value={to} onChange={event=>{const next=event.target.value;setTo(next);if(live)set(text,choice,direction,from,next);else onDirty(true);}}>
        <option value="">选择终点</option>{roles.map(role=><option key={role} value={role}>{roleLabel(role)}</option>)}
      </select></label>
    </>}
  </>;
  else control=<input aria-label={`${TITLES[property]}值`} type={property==='color'?'color':numeric?'number':'text'}
    {...(numeric?{step:'any',min:property==='widthPx'?0:0,...(property==='widthPx'?{}:{max:100})}:{})}
    value={text} onFocus={event=>{focus.current={id:crypto.randomUUID(),initial:event.target.value,composing:false};}} onBlur={()=>{focus.current=null;}}
    onCompositionStart={()=>{if(focus.current)focus.current.composing=true;}} onCompositionEnd={event=>{if(focus.current)focus.current.composing=false;const next=event.currentTarget.value;setText(next);if(live){const group=focus.current?.id??crypto.randomUUID();onRaw?.(next,group,false);set(next,choice,direction,from,to,group,next===focus.current?.initial);}}}
    onChange={event=>{const next=event.target.value;setText(next);if(live){const group=focus.current?.id??crypto.randomUUID();onRaw?.(next,group,!!focus.current?.composing);if(!focus.current?.composing)set(next,choice,direction,from,to,group,next===focus.current?.initial);}else onDirty(true);}}/>;
  return <>
    <div className="field"><span>{property==='lightness'||property==='opacity'?'百分比':property==='widthPx'?'像素':'设为'}</span>{control}</div>
    {property==='opacity'&&<p className="help">0% 为全透明，100% 为不透明。</p>}
    {property==='direction'&&<p className="help">没有所选角色的关系不会显示箭头。</p>}
    {property==='widthPx'&&override!==null&&typeof override==='object'&&<p className="help">此范围使用字段映射；设置固定线宽会替换该映射。</p>}
    {!live&&<button type="button" className="zoom-chip" onClick={()=>set()} aria-label={`设置${TITLES[property]}`}>设置</button>}
    {!live&&dirty&&<> <button type="button" className="zoom-chip" onClick={reset} aria-label={`恢复${TITLES[property]}输入`}>恢复输入</button></>}
    {error&&<p role="alert">{error}</p>}
  </>;
}

export function AuthoredEdgeStylePanel({view,snapshot,selection,workspaceToken,sessionKey,inputDrafts,recordName,relationName,roleName,relationTypeName,relationFieldName,onSave,onLive,onRaw,requestedScope,outcomePending,onClose,canUndo,canRedo,onHistory,onDraftChange}:AuthoredEdgeStylePanelProps){
  const signature=JSON.stringify([view,snapshot.revision,selection.displayId,selection.branchId??null]);
  const [origin,setOrigin]=useState(signature),[anchor,setAnchor]=useState(()=>structuredClone(selection));
  const [originToken,setOriginToken]=useState(workspaceToken);
  const [anchorScope,setAnchorScope]=useState(()=>JSON.stringify([sessionKey,view.id]));
  const [draft,setDraft]=useState(()=>structuredClone(view)),[pending,setPending]=useState<EdgeStylePanelOperation[]>([]);
  const [draftSnapshot,setDraftSnapshot]=useState(()=>structuredClone(snapshot));
  const [dirtyInputs,setDirtyInputs]=useState<Partial<Record<EdgeStyleProperty,boolean>>>({});
  const [scope,setScope]=useState<EdgePanelScope>(()=>selection.branchId?'branch':'display'),[ruleId,setRuleId]=useState('');
  useEffect(()=>{if(requestedScope){setScope(requestedScope.scope);setRuleId(requestedScope.ruleId??'');}},[requestedScope?.nonce]);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{if(!outcomePending)setError(previous=>/^操作(?:结果尚未确认|已提交)/.test(previous)?'':previous);},[outcomePending]);
  const dirty=Object.values(dirtyInputs).some(Boolean),hasDraft=pending.length>0||dirty;
  useEffect(()=>{onDraftChange?.(hasDraft);return ()=>onDraftChange?.(false);},[hasDraft,onDraftChange]);
  const stale=onLive?(anchor.displayId!==selection.displayId||anchor.branchId!==selection.branchId||anchorScope!==JSON.stringify([sessionKey,view.id])):(signature!==origin||workspaceToken!==originToken);
  useEffect(()=>{
    if(stale&&!hasDraft&&!busy){
      setOrigin(signature);setOriginToken(workspaceToken);setAnchorScope(JSON.stringify([sessionKey,view.id]));setAnchor(structuredClone(selection));setDraft(structuredClone(view));setDraftSnapshot(structuredClone(snapshot));
      setScope(selection.branchId?'branch':'display');setRuleId('');setError('');
    }
  },[stale,hasDraft,busy,signature,selection,view,workspaceToken,snapshot]);
  useEffect(()=>{if(onLive&&!stale){setOrigin(signature);setDraft(structuredClone(view));setDraftSnapshot(structuredClone(snapshot));}},[signature,workspaceToken]);
  const first=useMemo(()=>buildEdgePanelModel(draft,draftSnapshot,anchor,scope,ruleId),[draft,draftSnapshot,anchor,scope,ruleId]);
  const chosenRule=first.status==='ready'?(first.rules.find(rule=>rule.id===ruleId)?.id??first.rules[0]?.id):undefined;
  const model=useMemo(()=>scope==='rule'&&chosenRule!==ruleId?
    buildEdgePanelModel(draft,draftSnapshot,anchor,scope,chosenRule):first,[scope,chosenRule,ruleId,draft,draftSnapshot,anchor,first]);

  const reload=()=>{
    setOrigin(signature);setOriginToken(workspaceToken);setAnchorScope(JSON.stringify([sessionKey,view.id]));setAnchor(structuredClone(selection));setDraft(structuredClone(view));
    setDraftSnapshot(structuredClone(snapshot));setPending([]);setDirtyInputs({});
    setScope(selection.branchId?'branch':'display');setRuleId('');setError('');
  };
  const stage=(property:EdgeStyleProperty,value?:unknown,clear=false,group:string=crypto.randomUUID(),cancel=false,raw?:string)=>{
    if(model.status!=='ready'||!model.target||stale||busy)return false;
    try{
      const config=applyAuthoredStyleEdit(draft,{kind:'edge',target:model.target,property,...(clear?{clear:true}:{value})});
      const operation:EdgeStylePanelOperation=clear
        ?{type:'view.style.clear',viewId:draft.id,kind:'edge',target:model.target,property}
        :{type:'view.style.set',viewId:draft.id,kind:'edge',target:model.target,property,value};
      const key=JSON.stringify([sessionKey,view.id,model.target,property]);if(raw!==undefined)inputDrafts?.delete(key);
      setDraft(onLive&&cancel?structuredClone(view):{...draft,authoredStyles:config});if(onLive)void onLive(operation,group,cancel,draft,{kind:'edge',...anchor}).catch(cause=>{if(raw!==undefined&&!inputDrafts?.has(key))inputDrafts?.set(key,raw);setError(projectEditFailureMessage(cause,`样式尚未生效：${String(cause)}`));});else setPending(previous=>[...previous,operation]);setError('');
      return true;
    }catch(cause){setError(`无法暂存样式：${String(cause)}`);return false;}
  };
  const markDirty=(property:EdgeStyleProperty,value:boolean)=>setDirtyInputs(previous=>({...previous,[property]:value}));
  const save=async()=>{
    if(!pending.length||dirty||stale||busy)return;
    setBusy(true);setError('');
    try{await onSave(pending,{expectedView:structuredClone(view),expectedGraphRevision:snapshot.revision,
      expectedSelection:structuredClone(anchor),expectedWorkspaceToken:workspaceToken});onClose();}
    catch(cause){setError(projectEditFailureMessage(cause,`保存失败：${String(cause)}`));}
    finally{setBusy(false);}
  };
  const history=async(direction:'undo'|'redo')=>{
    if(!onHistory||busy||stale||hasDraft)return;
    setBusy(true);setError('');
    try{await onHistory(direction);}
    catch(cause){setError(`操作未恢复：${String(cause)}`);}
    finally{setBusy(false);}
  };

  let content:ReactNode;
  if(model.status!=='ready'){
    const message=model.reason==='occupied'?'当前视图的作者样式字段由其他扩展占用，无法编辑。':
      '当前关系显示或样式无法读取，请检查数据后重新选择。';
    content=<p role="alert">{message}</p>;
  }else{
    const relation=model.relation,selectedBranch=model.display.branches.find(branch=>branch.id===anchor.branchId);
    const roleLabel=(role:string)=>roleName?.(role,relation)||role;
    const fieldLabel=(fieldId:string)=>relationFieldName?.(relation.typeId,fieldId)||'关系字段';
    const roleWithPeople=(role:string)=>{
      const people=(relation.roles[role]??[]).map(id=>recordName(id)).filter(Boolean);
      return people.length?`${roleLabel(role)} · ${people.join('、')}`:roleLabel(role);
    };
    const roles=Object.keys(relation.roles).filter(role=>{
      const ids=relation.roles[role]??[];
      return ids.length>0&&new Set(ids).size===ids.length&&ids.every(id=>draftSnapshot.records.has(id));
    });
    const ruleLabel=(rule:EdgeRule)=>{
      const named=(rule as EdgeRule&{name?:unknown}).name;
      if(typeof named==='string'&&named.trim())return named;
      const index=model.rules.findIndex(item=>item.id===rule.id),match=rule.match,parts:string[]=[];
      if(match.layerId)parts.push(model.layerName);
      if(match.typeId)parts.push(relationTypeName?.(match.typeId)||'当前关系类型');
      if(match.field)parts.push(`${fieldLabel(match.field.fieldId)} = ${match.field.equals===null?'空值':String(match.field.equals)}`);
      return `规则 ${index+1} · ${parts.join(' · ')||'全部关系'} · 优先级 ${rule.priority}`;
    };
    const sourceLabel=(source:AuthoredStyleSource|undefined)=>{
      if(!source)return '画布默认';
      const base=source.level==='view'?'当前视图':source.level==='layer'?`图层「${model.layerName}」`:
        source.level==='display'?'这次关系显示':source.level==='branch'?'选中分支':
        (model.rules.find(rule=>rule.id===source.id)?ruleLabel(model.rules.find(rule=>rule.id===source.id)!):'规则');
      return source.fieldId?`${base} · ${fieldLabel(source.fieldId)}${source.fallbackUsed?'（使用缺省值）':''}`:base;
    };
    const show=(property:EdgeStyleProperty,resolution:ResolvedEdge|undefined)=>{
      const value=resolution?.style[property],source=resolution?.sources[property];
      const rendered=formatValue(property,value===undefined?FALLBACKS[property]:value,roleLabel,fieldLabel);
      const unresolved=property==='direction'&&resolution?.direction.status==='unresolved'?'（方向尚未生效：角色绑定或参与者无效）':'';
      return `${rendered}${unresolved} · ${sourceLabel(source)}`;
    };
    content=<>
      <p className="help">{relationName(relation.id)} · {model.layerName}{selectedBranch?
        ` · ${roleLabel(selectedBranch.role)}：${recordName(selectedBranch.participantId)}`:''}</p>
      <fieldset disabled={busy||stale} style={{border:0,padding:0,margin:0,minWidth:0}}>
        <label className="field">作用范围<select aria-label="作用范围" value={scope} onChange={event=>{
          if(dirty){setError('请先设置或恢复正在编辑的属性');return;}
          setError('');setScope(event.target.value as EdgePanelScope);
        }}>
          <option value="view">整个视图</option>
          <option value="layer">当前图层 · {model.layerName}</option>
          <option value="rule" disabled={!model.rules.length}>匹配的已有规则</option>
          <option value="display">这次关系显示</option>
          <option value="branch" disabled={!selectedBranch}>选中分支</option>
        </select></label>
        {scope==='rule'&&<label className="field">规则<select aria-label="规则" value={chosenRule??''} onChange={event=>{
          if(dirty){setError('请先设置或恢复正在编辑的属性');return;}
          setError('');setRuleId(event.target.value);
        }}>
          {model.rules.map(rule=><option key={rule.id} value={rule.id}>{ruleLabel(rule)}</option>)}
        </select></label>}
        {!model.target&&<p className="help">当前范围没有可编辑的目标。</p>}
        {model.target&&EDGE_PANEL_PROPERTIES.map(property=>{
          const override=model.override[property],hasOverride=Object.hasOwn(model.override,property);
          const key=onLive?JSON.stringify([model.target,property]):JSON.stringify([model.target,property,override??null,model.inherited?.style[property]??null]);
          return <fieldset className="layer-editor-group" key={key} aria-label={`${TITLES[property]}属性`}>
            <legend>{TITLES[property]}</legend>
            <p className="help">本范围：{hasOverride?formatValue(property,override,roleLabel,fieldLabel):'未设置'}</p>
            <p className="help">继承：{show(property,model.inherited)}</p>
            <p className="help">{selectedBranch?'当前分支':'当前显示'}：{show(property,model.effective)}</p>
            {property==='color'&&model.effective.style.lightness!==undefined&&<p className="help">明度调整后：
              {model.effective.effectiveColor??colorAtLightness(visualTokens.color.edge.context,model.effective.style.lightness)}</p>}
            <PropertyEditor property={property} override={override} inherited={model.inherited?.style[property]}
              roles={roles} roleLabel={roleWithPeople} dirty={!!dirtyInputs[property]} live={!!onLive} inputDrafts={inputDrafts} draftKey={JSON.stringify([sessionKey,view.id,model.target,property])}
              onDirty={value=>markDirty(property,value)} onRaw={(raw,group,composing)=>onRaw?.({type:'view.style.set',viewId:draft.id,kind:'edge',target:model.target!,property,value:undefined},group,draft,{kind:'edge',...anchor},raw,composing)} onSet={(value,group,cancel,raw)=>stage(property,value,false,group,cancel,raw)}/>{' '}
            <button type="button" className="zoom-chip" aria-label={`清除${TITLES[property]}`}
              disabled={!hasOverride} onClick={()=>{if(stage(property,undefined,true))markDirty(property,false);}}>清除</button>
          </fieldset>;
        })}
      </fieldset>
      <div style={{position:'sticky',bottom:0,background:'#1a2630',borderTop:'1px solid #394752',padding:'0 0 8px'}}>
        {(!onLive||pending.length>0)&&<button type="button" className="primary" disabled={busy||stale||dirty||!pending.length} onClick={()=>void save()}>保存样式</button>}{' '}
        <button type="button" className="zoom-chip" disabled={busy} onClick={onClose}>取消</button>
        {pending.length>0&&<span className="help"> {pending.length} 项待保存</span>}
        {dirty&&<p className="help">请先设置或恢复正在编辑的属性。</p>}
        {onHistory&&<div>
          <button type="button" className="zoom-chip" disabled={busy||stale||hasDraft||!canUndo} onClick={()=>void history('undo')}>撤销上一步</button>{' '}
          <button type="button" className="zoom-chip" disabled={busy||stale||hasDraft||!canRedo} onClick={()=>void history('redo')}>重做上一步</button>
        </div>}
        {error&&<p role="alert">{error}</p>}
      </div>
    </>;
  }
  return <aside className="inspector" aria-label="关系线样式">
    <div className="inspector-title"><span>关系线样式</span><button type="button" aria-label="关闭关系线样式" disabled={busy} onClick={onClose}>×</button></div>
    <div className="form">
      {stale&&hasDraft&&<div role="alert">
        <p>视图、数据或选中关系已变化，请重新加载后编辑。</p>
        <button type="button" className="zoom-chip" disabled={busy} onClick={reload}>放弃草稿并重新加载</button>
      </div>}
      {content}
    </div>
  </aside>;
}
