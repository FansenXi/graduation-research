import {lastEditedSession} from './recent-session';
import {memo,useEffect,useRef,useState,type ReactNode} from 'react';
import type {RemoteProjectListing} from './project-client';
import {checkpointLabel} from './checkpoint-label';
import {identitySuffix,instant,relativeWhen,sameSecond,when} from './project-time';

type Group={items:RemoteProjectListing[];name:string;timePeers:readonly RemoteProjectListing[]};
const sourceName=(item:RemoteProjectListing,linked:boolean)=>item.source?.kind==='new'?'新建项目':item.source?.kind==='file'?'来自文件':
  item.source?.kind==='checkpoint'?(linked?'从命名快照恢复':'来源快照不可用'):'来源未知';

function SessionTree({items,name,timePeers}:Group){
  const byId=new Map(items.map(item=>[item.sessionId,item]));
  function parentOf(item:RemoteProjectListing){
    const source=item.source;if(source?.kind!=='checkpoint')return;
    const parent=byId.get(source.parentSessionId);
    if(!parent||parent.sessionId===item.sessionId||!parent.checkpoints?.some(cp=>cp.id===source.checkpointId&&cp.revision===source.sourceRevision))return;
    return {parent,checkpointId:source.checkpointId};
  }
  function linked(item:RemoteProjectListing){
    const first=parentOf(item);if(!first)return false;
    const seen=new Set([item.sessionId]);let node:RemoteProjectListing|undefined=first.parent;
    while(node){if(seen.has(node.sessionId))return false;seen.add(node.sessionId);node=parentOf(node)?.parent;}
    return true;
  }
  const children=new Map<string,RemoteProjectListing[]>(),roots:RemoteProjectListing[]=[];
  const branches=new Set<RemoteProjectListing>();
  for(const item of items){
    const parent=linked(item)?parentOf(item):undefined;
    if(!parent){roots.push(item);continue;}
    branches.add(item);
    const key=JSON.stringify([parent.parent.sessionId,parent.checkpointId]);
    const branch=children.get(key);
    if(branch)branch.push(item);else children.set(key,[item]);
  }
  function renderSession(item:RemoteProjectListing):ReactNode{
    const sameTime=items.filter(other=>instant(other.createdAt)===instant(item.createdAt));
    const tag=sameTime.length>1?identitySuffix(item.sessionId,sameTime.filter(other=>other!==item).map(other=>other.sessionId)):undefined;
    const precise=timePeers.some(other=>other!==item&&sameSecond(other.createdAt,item.createdAt));
    const created=when(item.createdAt,precise);
    const title=`会话${tag?` · 尾号 ${tag}`:''}${item.name&&item.name!==name?` · ${item.name}`:''}`;
    return <li key={item.sessionId} className="session-node">
      <div className="session-node-content"><span className="session-dot" aria-hidden="true"/>
        <div><strong>{title}</strong> <a aria-label={`打开${name}的${title}，${created}`} href={`?project-session=${encodeURIComponent(item.sessionId)}`}>打开</a>
          <span className="session-meta">{created} · {sourceName(item,branches.has(item))}{item.revision!==undefined?` · 修订 ${item.revision}`:''}</span>
          {item.error&&<p role="status">{item.error}</p>}
          <details className="session-technical"><summary>技术信息</summary><span>会话 ID：{item.sessionId}</span>{item.projectId&&<span>项目 ID：{item.projectId}</span>}</details>
        </div>
      </div>
      {!!item.checkpoints?.length&&<ul className="checkpoint-list">{item.checkpoints.map(cp=>{
        const label=checkpointLabel(cp,item.checkpoints??[]);
        const branch=children.get(JSON.stringify([item.sessionId,cp.id]));
        return <li key={cp.id} className="checkpoint-node">
          <div className="checkpoint-content"><span className="checkpoint-dot" aria-hidden="true"/><div><strong>{cp.name}</strong>
            <a aria-label={`预览快照 ${label}`} href={`?project-session=${encodeURIComponent(item.sessionId)}&checkpoint=${encodeURIComponent(cp.id)}`}>预览快照</a>
            <span className="session-meta">命名快照 · {label.slice(cp.name.length+3)}</span></div></div>
          {!!branch?.length&&<ul className="session-branches">{branch.map(renderSession)}</ul>}
        </li>;
      })}</ul>}
    </li>;
  }
  return <ul className="session-roots">{roots.map(renderSession)}</ul>;
}

function SessionGroup({items,timePeers,name,groupTime,groupPrecision,groupTag}:Group&{
  groupTime:string|null;groupPrecision:boolean;groupTag?:string;
}){
  const [expanded,setExpanded]=useState(false),[historyVisible,setHistoryVisible]=useState(false);
  const latest=items[0]!;
  const earliest=when(groupTime,groupPrecision);
  const hasUnknown=items.some(item=>instant(item.createdAt)===null);
  const checkpoints=items.reduce((sum,item)=>sum+(item.checkpoints?.length??0),0);
  // Keep every session accessible, with sessions containing operation history
  // before untouched openings. Revision is not a comparison with the file.
  const previous=items.length>1&&latest.projectId?lastEditedSession(latest.projectId):null;
  const rank=(item:RemoteProjectListing)=>(item.revision??0)>0?(item.sessionId===previous?2:1):0;
  const entries=[...items].sort((a,b)=>rank(b)-rank(a));
  const instants=new Map<number|null,string[]>(),seconds=new Map<number,number>();
  for(const item of items){const key=instant(item.createdAt),ids=instants.get(key);if(ids)ids.push(item.sessionId);else instants.set(key,[item.sessionId]);}
  for(const peer of timePeers){const time=instant(peer.createdAt);if(time!==null){const second=Math.floor(time/1000);seconds.set(second,(seconds.get(second)??0)+1);}}
  const tags=new Map<string,string>();
  for(const ids of instants.values())if(ids.length>1){
    const suffixCounts=new Map<string,number>();
    for(const id of ids){const suffix=id.slice(-8);suffixCounts.set(suffix,(suffixCounts.get(suffix)??0)+1);}
    for(const id of ids)tags.set(id,suffixCounts.get(id.slice(-8))===1?id.slice(-8):identitySuffix(id,ids.filter(other=>other!==id)));
  }
  function description(item:RemoteProjectListing){
    const tag=tags.get(item.sessionId),time=instant(item.createdAt);
    const created=when(item.createdAt,time!==null&&(seconds.get(Math.floor(time/1000))??0)>1);
    const origin=item.source?.kind==='file'&&item.revision===0?'文件打开时的内容':item.source?.kind==='checkpoint'?'从快照创建':sourceName(item,false);
    const label=(item.revision??0)>0
      ?`${item.sessionId===previous?'本机上次编辑':origin} · 修订 ${item.revision}`
      :origin;
    return `${label} · ${time===null?'创建时间未知':`创建于 ${created}`}${tag?` · 会话尾号 ${tag}`:''}${item.name&&item.name!==name?` · ${item.name}`:''}`;
  }
  const first=entries[0]!,firstDescription=description(first),firstDescriptionId=`session-description-${first.sessionId}`;
  return <div className="project-row" title={`${name} · 最早会话 ${earliest}`}>
    <div className="project-row__summary" role="button" tabIndex={0} aria-expanded={historyVisible}
      onClick={()=>setHistoryVisible(value=>!value)} onKeyDown={event=>{if(event.target===event.currentTarget&&(event.key==='Enter'||event.key===' ')){event.preventDefault();setHistoryVisible(value=>!value);}}}>
      <span className="project-row__name">{name}{groupTag?` · 项目尾号 ${groupTag}`:''}</span>
      <span className="project-row__meta">最近创建 {relativeWhen(latest.createdAt)} · {items.length} 个会话{checkpoints?` · ${checkpoints} 个快照`:''}
        <span className="project-row__exact">{groupTime?`最早会话 ${earliest}`:'会话时间未知'}{hasUnknown?' · 含未知时间':''}</span>
        <span id={firstDescriptionId}>{firstDescription}</span>{first.error&&<span role="status">{first.error}</span>}
      </span>
      <a className="project-row__open" href={`?project-session=${encodeURIComponent(first.sessionId)}`} aria-label={`打开项目${name}`} aria-describedby={firstDescriptionId} onClick={event=>event.stopPropagation()}>打开</a>
    </div>
    {entries.length>1&&<ul className="project-current-sessions" aria-label={`${name}的其他项目会话`} tabIndex={items.length>5?0:undefined}>
      {entries.slice(1).map(item=>{
        const text=description(item);
        return <li key={item.sessionId} className="project-current-session">
          <span>{text}{item.error&&<span role="status">{item.error}</span>}</span>
          <a className="project-row__open" href={`?project-session=${encodeURIComponent(item.sessionId)}`} aria-label={`打开${name}的${text}`}>打开</a>
        </li>;
      })}
    </ul>}
    {items.length>5&&<p className="project-session-scroll-hint">滚动查看全部会话</p>}
    <div className="project-row__history" hidden={!historyVisible}>
      {/* Install the branch in the activating click, before the next paint. */}
      <details className="history-branches" onToggle={event=>setExpanded(event.currentTarget.open)}>
        <summary onClick={()=>setExpanded(true)}>历史分支 · {items.length} 个会话{checkpoints?` · ${checkpoints} 个命名快照`:''}</summary>
        {expanded&&<SessionTree items={items} name={name} timePeers={timePeers}/>}
      </details>
    </div>
  </div>;
}

// The overflow indicator and in-flight home actions must not rebuild
// project rows. A closed history owns no session or checkpoint elements.
const ProjectRows=memo(function ProjectRows({sessions}:{sessions:RemoteProjectListing[]}){
  const groups=new Map<string,RemoteProjectListing[]>();
  for(const item of sessions){
    const key=item.projectId?`project:${item.projectId}`:`unknown:${item.sessionId}`;
    const items=groups.get(key);
    if(items)items.push(item);else groups.set(key,[item]);
  }
  const projects=[...groups.entries()].map(([key,items])=>({key,items:items.sort((a,b)=>(b.createdAt??'').localeCompare(a.createdAt??'')),
    groupTime:items.map(item=>item.createdAt).filter((value):value is string=>instant(value)!==null).sort()[0]??null,
    name:items.find(item=>item.source?.kind!=='checkpoint'&&item.name)?.name??items.find(item=>item.name)?.name??'未命名项目'}));
  projects.sort((a,b)=>(b.items[0]?.createdAt??'').localeCompare(a.items[0]?.createdAt??''));
  const byName=new Map<string,typeof projects>(),timePeers=new Map<string,RemoteProjectListing[]>();
  for(const project of projects){
    const others=byName.get(project.name);
    if(others)others.push(project);else byName.set(project.name,[project]);
    const peers=timePeers.get(project.name);
    if(peers){for(const item of project.items)peers.push(item);}
    else timePeers.set(project.name,[...project.items]);
  }
  return projects.map(group=>{
    const peers=byName.get(group.name)!.filter(other=>other!==group);
    const sameTime=peers.filter(other=>instant(other.groupTime)===instant(group.groupTime));
    return <SessionGroup key={group.key} items={group.items} timePeers={timePeers.get(group.name)!} name={group.name} groupTime={group.groupTime}
      groupPrecision={peers.some(other=>sameSecond(other.groupTime,group.groupTime))||group.items.filter(item=>sameSecond(item.createdAt,group.groupTime)).length>1}
      groupTag={sameTime.length?identitySuffix(group.key,sameTime.map(other=>other.key)):undefined}/>;
  });
});

export function ProjectSessions({sessions,busy}:{sessions:RemoteProjectListing[];busy:boolean}){
  const list=useRef<HTMLDivElement>(null),[overflow,setOverflow]=useState(false);
  useEffect(()=>{const root=list.current;if(!root)return;const update=()=>setOverflow(root.scrollHeight>root.clientHeight+1);
    const resize=new ResizeObserver(update),mutation=new MutationObserver(update);resize.observe(root);mutation.observe(root,{attributes:true,childList:true,subtree:true,attributeFilter:['open']});update();
    return ()=>{resize.disconnect();mutation.disconnect();};},[sessions]);
  return <section className="saved-workspaces" aria-label="项目" inert={busy||undefined}><h2>最近项目</h2><div className="project-groups" ref={list}>
    <ProjectRows sessions={sessions}/>
  </div>{overflow&&<p className="project-groups-hint">滚动查看更多项目</p>}</section>;
}
