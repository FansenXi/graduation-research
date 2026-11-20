import React,{useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {WorkspaceEditor,blankSnapshot} from '../../packages/command-engine/src/index';
import {SchemaRegistry} from '../../packages/schema-engine/src/index';
import {inspectAuthoredDisplay,ViewEditor} from '../../packages/view-engine/src/index';
import {assertCanvasNodeBaseline,captureCanvasNodeBaseline,planCanvasNodeCreation,type CanvasNodeBaseline,type CanvasNodeIdKind,type CanvasNodeTarget} from '../../packages/workspace-commands/src/canvas-node-create';
import {stageCoordinatedLayerHistory,stageLayerAuthoring,type CoordinatedLayerHistoryEntry} from '../../packages/workspace-commands/src/layer-authoring';
import {CanvasNodeNameEditor} from '../../apps/web-react/src/CanvasNodeNameEditor';
import {screenToLayer2D} from '../../apps/web-react/src/canvas-node-coordinates';

function Fixture(){
  const pair=useRef({editor:new WorkspaceEditor(blankSnapshot(),new SchemaRegistry()),viewEditor:new ViewEditor({id:'view:empty',positions:{}})});
  const history=useRef<CoordinatedLayerHistoryEntry[]>([]);
  const counts=useRef<Record<string,number>>({});
  const fail=useRef(false);
  const gate=useRef<{promise:Promise<void>;release:()=>void}>();
  const changes=useRef(0);
  const [revision,setRevision]=useState(0);
  const [draft,setDraft]=useState<{position:{x:number;y:number};anchor:{x:number;y:number};baseline:CanvasNodeBaseline}>();
  const currentTarget=():CanvasNodeTarget=>{
    const inspected=inspectAuthoredDisplay(pair.current.viewEditor.view);
    return inspected.status==='authored'?{kind:'existing',layerId:inspected.config.layers[0]!.id,visible:inspected.config.layers[0]!.visible}:{kind:'initial'};
  };
  const nextId=(kind:CanvasNodeIdKind)=>{
    const n=counts.current[kind]=(counts.current[kind]??0)+1;
    return kind==='type'?`record.default.${n}`:`${kind}:${n}`;
  };
  Object.assign(window,{canvasNodeTest:{
    failNext:()=>{fail.current=true;},
    holdNext:()=>{let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});gate.current={promise,release};},
    release:()=>gate.current?.release(),
    alterView:()=>{pair.current.viewEditor.transact([{type:'view.setting',key:'description',value:`并行修改${++changes.current}`}]);setRevision(value=>value+1);},
    read:()=>({records:[...pair.current.editor.snapshot.records.values()],relations:[...pair.current.editor.snapshot.relations.values()],
      schema:pair.current.editor.schema.toJSON(),view:pair.current.viewEditor.view,graphPast:pair.current.editor.exportSession().past.length,
      viewPast:pair.current.viewEditor.exportSession().past.length,history:history.current.length}),
  }});
  const inspection=inspectAuthoredDisplay(pair.current.viewEditor.view);
  const config=inspection.status==='authored'?inspection.config:undefined;
  const nodes=config?.nodeDisplays??[];
  async function create(name:string){
    if(!draft)throw Error('缺少画布位置');
    const target=currentTarget();
    assertCanvasNodeBaseline(pair.current.editor,pair.current.viewEditor,draft.baseline,target);
    const plan=planCanvasNodeCreation(pair.current.editor,pair.current.viewEditor,{target,position:draft.position,name},nextId);
    const staged=stageLayerAuthoring(pair.current.editor,pair.current.viewEditor,plan.input);
    if(fail.current){fail.current=false;throw Error('模拟保存失败');}
    const pending=gate.current;
    if(pending){await pending.promise;if(gate.current===pending)gate.current=undefined;}
    assertCanvasNodeBaseline(pair.current.editor,pair.current.viewEditor,draft.baseline,currentTarget());
    pair.current={editor:staged.editor,viewEditor:staged.viewEditor};
    history.current.push(staged.historyEntry);
    setRevision(value=>value+1);
  }
  function undo(){
    const entry=history.current.at(-1);if(!entry)return;
    pair.current=stageCoordinatedLayerHistory(pair.current.editor,pair.current.viewEditor,entry,'undo');
    history.current.pop();setRevision(value=>value+1);
  }
  return <div data-revision={revision}>
    <div style={{display:'flex',alignItems:'center',gap:18,marginBottom:14}}><strong>空画布建点 · 局部组件场景</strong><button type="button" onClick={undo}>撤销</button></div>
    <div style={{position:'relative',width:700,height:400,border:'1px solid #40505b',background:'#17232b'}}>
      <canvas aria-label="测试画布" width={700} height={400} style={{display:'block',width:'100%',height:'100%'}} onClick={event=>{
        const rect=event.currentTarget.getBoundingClientRect();
        const position=screenToLayer2D({client:{x:event.clientX,y:event.clientY},rect,camera:{x:0,y:0,scale:1},layer:{depth:0,offset:{x:0,y:0}}});
        if(position)setDraft({position,anchor:{x:event.clientX-rect.left,y:event.clientY-rect.top},
          baseline:captureCanvasNodeBaseline(pair.current.editor,pair.current.viewEditor,currentTarget())});
      }}/>
      {nodes.map(node=>{const record=pair.current.editor.snapshot.records.get(node.entityId);return <div key={node.id} role="status"
        aria-label={`画布节点：${record?.fields.name}`} style={{position:'absolute',left:node.position?.x,top:node.position?.y,
          transform:'translate(-50%,-50%)',padding:'7px 10px',border:'1px solid #d7bd8b',borderRadius:5,background:'#2b3a41',pointerEvents:'none'}}>{String(record?.fields.name)}</div>;})}
      {draft&&<CanvasNodeNameEditor anchor={draft.anchor} onCommit={create} onCancel={()=>setDraft(undefined)} onCommitted={()=>setDraft(undefined)}/>}
    </div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
