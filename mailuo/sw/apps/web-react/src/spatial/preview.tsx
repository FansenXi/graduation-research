import {useEffect,useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {SemanticProjector,type SemanticConfig} from '../../../../packages/projection-engine/src/semantic.js';
import {DEFAULT_PACK,loadInitial,packName,type Workspace} from '../workspace.js';
import {SpatialWorkspace} from './SpatialWorkspace.js';
import type {GraphProjection} from '../../../../packages/core-model/src/index.js';
import '../style.css';

/**
 * Standalone three-dimensional validation slice. It loads the same domain pack and the same
 * SemanticProjector as the workspace but renders it without the editing panels, so the spatial
 * renderer can be reviewed and profiled independently.
 */
function Preview(){
  const [ws,setWs]=useState<Workspace|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [selectedId,setSelectedId]=useState<string|null>('telescope');
  const [zoom,setZoom]=useState(.52);
  const [level,setLevel]=useState<string>('overview');
  const [fallback,setFallback]=useState<string|null>(null);

  useEffect(()=>{let active=true;loadInitial(packName??DEFAULT_PACK).then(workspace=>{if(active)setWs(workspace);}).catch(reason=>{if(active)setError(String(reason));});return()=>{active=false};},[]);

  const projector=useMemo(()=>{
    if(!ws)return null;
    try{
      const raw=ws.view.semanticProjection as SemanticConfig;
      return new SemanticProjector({...raw,fieldRoles:{tier:ws.presentation.fieldRoles.tier,scope:ws.presentation.fieldRoles.scope||undefined}});
    }catch{return null;}
  },[ws?.view,ws?.presentation]);

  const graph:GraphProjection|null=useMemo(()=>{
    if(!ws||!projector)return null;
    return projector.project(ws.editor.snapshot.records,[...ws.editor.snapshot.relations.values()],{
      zoom,focusIds:selectedId?[selectedId]:[],expandedIds:new Set(),viewport:{width:window.innerWidth,height:window.innerHeight},filters:{},
    });
  },[ws,projector,zoom,selectedId]);

  const snapshot=ws?.editor.snapshot;
  if(error)return <div className="spatial-preview-error">三维验证场景装载失败：{error}</div>;
  if(fallback)return <div className="spatial-preview-error">已退回二维：<a href="/?renderer=2d">返回工作台</a>（{fallback}）</div>;
  if(!ws||!graph||!snapshot)return <div className="loading">正在构建三维知识空间…</div>;

  return <div className="spatial-preview">
    <header className="spatial-preview-header">
      <div className="spatial-preview-brand">脉络 <span>三维技术验证切片</span></div>
      <div className="spatial-preview-hint">独立入口 · 真实领域包 · GraphProjection 接入 · <a href="/">返回工作台</a></div>
    </header>
    <SpatialWorkspace
      view={ws.view}
      presentation={ws.presentation}
      graph={graph}
      records={snapshot.records}
      relations={[...snapshot.relations.values()]}
      selectedId={selectedId}
      level={graph.level??level}
      semanticZoom={zoom}
      inspectorOpen={false}
      inspectorSide="right"
      reducedMotion={false}
      onSelect={setSelectedId}
      onSemanticZoom={setZoom}
      onLevelChange={setLevel}
      onFallback={reason=>setFallback(reason)}
    />
  </div>;
}

const root=document.getElementById('root');
if(!root)throw Error('missing #root');
createRoot(root).render(<Preview/>);
