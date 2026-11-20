import {useState} from 'react';

const issueTypes={
  history:'历史数据或对象关系',
  organization:'研究专题组织',
  layout:'布局或跨层位置',
  motion:'缩放、聚焦或动效',
};
type IssueType=keyof typeof issueTypes;

export interface InspectSelection{
  name:string;recordId?:string;relationId?:string;nodeDisplayId?:string;displayId?:string;branchId?:string;
  workspaceId:string;viewId:string;viewLabel:string;graphRevision:number;viewRevision:number;
  projection:{level:string;contractVersion?:number;visibleNodes:number;visibleRelations:number;renderId?:string};
  layout:{source:string;layer?:string;position?:{x:number;y:number};fixed?:boolean;warnings?:unknown[]};
  context?:{id:string;name:string;version:number;units:string[];anchors:{id:string;name:string}[]};
  relatedContexts?:string[];
  relations:{id:string;title:string;status?:string;statusLabel?:string;sourceIds:string[]}[];
  renderer:'2d'|'3d';zoom:number;
}

const png=(canvas:HTMLCanvasElement)=>new Promise<Blob>((resolve,reject)=>canvas.toBlob(
  image=>image?resolve(image):reject(Error('浏览器未返回画布图像。')),'image/png'));

async function captureCanvas(canvas:HTMLCanvasElement):Promise<Blob>{
  if(canvas.dataset.atlasCanvas)return png(canvas);
  const stream=canvas.captureStream(12);
  const video=document.createElement('video');
  video.muted=true;video.playsInline=true;video.srcObject=stream;
  let timeout:number|undefined;
  try{
    await Promise.race([
      video.play().then(()=>new Promise<void>(resolve=>{
        if(video.requestVideoFrameCallback)video.requestVideoFrameCallback(()=>resolve());
        else window.requestAnimationFrame(()=>resolve());
      })),
      new Promise<never>((_,reject)=>{timeout=window.setTimeout(()=>reject(Error('浏览器没有返回三维画布帧。')),4000);}),
    ]);
    const frame=document.createElement('canvas');
    frame.width=video.videoWidth;frame.height=video.videoHeight;
    const context=frame.getContext('2d');
    if(!context||!frame.width||!frame.height)throw Error('无法读取当前画布尺寸。');
    context.drawImage(video,0,0);
    return await png(frame);
  }finally{
    window.clearTimeout(timeout);
    video.pause();
    stream.getTracks().forEach(track=>track.stop());
    video.srcObject=null;
  }
}

function download(file:Blob,filename:string){
  const url=URL.createObjectURL(file);
  const link=document.createElement('a');link.href=url;link.download=filename;link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),2000);
}

export function InspectPanel({selection,camera,canvas,onClose}:{
  selection?:InspectSelection;camera:()=>unknown;canvas:()=>HTMLCanvasElement|undefined;onClose:()=>void;
}){
  const [issueType,setIssueType]=useState<IssueType>('layout');
  const [steps,setSteps]=useState('');
  const [observation,setObservation]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const statuses=new Map<string,number>();
  for(const relation of selection?.relations??[]){
    const label=relation.statusLabel??'未标注审核状态';
    statuses.set(label,(statuses.get(label)??0)+1);
  }
  function report(){
    return {...selection,issueType,camera:camera(),reproduction:steps.trim(),observation:observation.trim(),recordedAt:new Date().toISOString()};
  }
  function body(){
    const state=report();
    return `## 观察到的问题\n\n${state.observation||'（补充现象）'}\n\n## 复现操作\n\n${state.reproduction||'（补充操作）'}\n\n## 画布上下文\n\n`+
      `编辑视图 ${selection?.viewLabel} · ${selection?.renderer==='3d'?'三维':'二维'} · ${selection?.zoom.toFixed(2)}×\n\n`+
      `对象或关系标识 ${selection?.recordId??selection?.relationId}\n\n`+
      `视图版本 ${selection?.viewRevision}，图数据版本 ${selection?.graphRevision}\n\n请附上下载的画布截图和诊断 JSON。\n`;
  }
  async function save(){
    if(!selection||busy)return;
    setBusy(true);setNotice('');
    try{
      const rendered=canvas();
      if(!rendered)throw Error('当前画布还未就绪。');
      const image=await captureCanvas(rendered);
      download(image,'mailuo-inspect.png');
      setNotice('已保存画布截图。');
    }catch(error){
      setNotice(error instanceof Error?error.message:String(error));
    }finally{setBusy(false);}
  }
  function openIssue(){
    if(!selection)return;
    const url=new URL('https://github.com/FansenXi/graduation-research/issues/new');
    url.searchParams.set('title',`[脉络诊断] ${issueTypes[issueType]} · ${selection.name}`);
    url.searchParams.set('body',body());
    window.open(url.href,'_blank','noopener,noreferrer');
  }
  return <aside className="inspect-panel" aria-label="画布诊断">
    <header><h2>画布诊断</h2><button type="button" aria-label="关闭诊断" className="zoom-chip" onClick={onClose}>×</button></header>
    {!selection?<p className="help">选择画布上的节点或关系线。</p>:<>
      <dl>
        <div><dt>当前对象</dt><dd>{selection.name}</dd></div>
        {selection.recordId&&<div><dt>Record ID</dt><dd>{selection.recordId}</dd></div>}
        {selection.relationId&&<div><dt>关系 ID</dt><dd>{selection.relationId}</dd></div>}
        <div><dt>研究专题</dt><dd>{selection.context?.name??'当前视图'}</dd></div>
        {selection.relatedContexts?.length?<div><dt>归属专题</dt><dd>{selection.relatedContexts.join('、')}</dd></div>:null}
        {selection.context?.units.length?<div><dt>研究单元</dt><dd>{selection.context.units.join('、')}</dd></div>:null}
        {selection.context?.anchors.length?<div><dt>宏观锚点</dt><dd>{selection.context.anchors.map(anchor=>anchor.name).join('、')}</dd></div>:null}
        <div><dt>投影</dt><dd>{selection.viewLabel} · {selection.projection.level} · {selection.zoom.toFixed(2)}×</dd></div>
        <div><dt>布局来源</dt><dd>{[selection.layout.source,selection.layout.layer].filter(Boolean).join(' · ')}</dd></div>
        <div><dt>关系与来源</dt><dd>{selection.relations.length} 条关系 · {selection.relations.filter(relation=>relation.sourceIds.length).length} 条有来源</dd></div>
        {!!statuses.size&&<div><dt>审核状态</dt><dd>{[...statuses].map(([label,count])=>`${label} ${count} 条`).join(' · ')}</dd></div>}
      </dl>
      <label className="field">问题类型<select value={issueType} onChange={event=>setIssueType(event.target.value as IssueType)}>
        {Object.entries(issueTypes).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select></label>
      <label className="field">观察到的现象<textarea rows={2} aria-label="观察到的现象" value={observation} onChange={event=>setObservation(event.target.value)}/></label>
      <label className="field">复现操作<textarea rows={2} aria-label="复现操作" value={steps} onChange={event=>setSteps(event.target.value)}/></label>
      <div className="inspect-actions">
        <button type="button" className="zoom-chip" disabled={busy} onClick={()=>void save()}>下载画布截图</button>
        <button type="button" className="zoom-chip" onClick={()=>{
          download(new Blob([JSON.stringify(report(),null,2)+'\n'],{type:'application/json'}),'mailuo-inspect.json');
          setNotice('已保存诊断 JSON。');
        }}>下载诊断 JSON</button>
        <button type="button" className="zoom-chip" onClick={openIssue}>打开 GitHub 草稿</button>
      </div>
    </>}
    {notice&&<p role="status">{notice}</p>}
  </aside>;
}
