import {layeredLayout} from '../../../../packages/layout-engine/src/local-layout.js';
import {loadInitial} from '../workspace';
import {resolveRecordLabel} from '../presentation';
import {
  BufferGeometry, Color, Group, Line, LineBasicMaterial, Line3, Mesh, MeshBasicMaterial,
  PerspectiveCamera, Raycaster, Scene, SphereGeometry, Vector2, Vector3, WebGLRenderer,
} from 'three';
import {BokehPass} from 'three/addons/postprocessing/BokehPass.js';
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js';

const canvas=document.querySelector('canvas')!;
const status=document.querySelector('output')!;
const fov=document.querySelector<HTMLInputElement>('#fov')!;
const speed=document.querySelector<HTMLInputElement>('#speed')!;
const pinchSensitivity=document.querySelector<HTMLInputElement>('#pinch-sensitivity')!;
const focusDistance=document.querySelector<HTMLInputElement>('#focus-distance')!;
const depthBlur=document.querySelector<HTMLInputElement>('#depth-blur')!;
const spacing=document.querySelector<HTMLInputElement>('#spacing')!;
const pitch=document.querySelector<HTMLInputElement>('#pitch')!;
const yaw=document.querySelector<HTMLInputElement>('#yaw')!;
const damping=document.querySelector<HTMLInputElement>('#damping')!;
const foregroundFade=document.querySelector<HTMLInputElement>('#foreground-fade')!;
const backgroundFade=document.querySelector<HTMLInputElement>('#background-fade')!;
const threshold=document.querySelector<HTMLInputElement>('#threshold')!;
const hysteresis=document.querySelector<HTMLInputElement>('#hysteresis')!;
const scenario=document.querySelector<HTMLSelectElement>('#scenario')!;
const activity=document.querySelector<HTMLSelectElement>('#activity')!;
const activityControl=document.querySelector<HTMLElement>('#activity-control')!;
const macroNames=['工匠制造','航海与经度'];
let macroTarget:number|undefined;
let visitedDetail=false;
let semanticStage=0;
const scene=new Scene();
scene.background=new Color('#0c1016');

const camera=new PerspectiveCamera(fov.valueAsNumber,1,.15,100);
const initialPosition=new Vector3(0,0,12);
camera.position.copy(initialPosition);
const renderer=new WebGLRenderer({canvas,antialias:true});
renderer.setPixelRatio(Math.min(devicePixelRatio,2));
let depthPipeline:{composer:EffectComposer;bokeh:BokehPass}|undefined;
function renderDepth(){
  const strength=depthBlur.valueAsNumber;
  if(strength===0){
    renderer.render(scene,camera);
    return;
  }
  if(!depthPipeline){
    const composer=new EffectComposer(renderer);
    const bokeh=new BokehPass(scene,camera,{focus:focusDistance.valueAsNumber,aperture:.014,maxblur:.012});
    composer.addPass(new RenderPass(scene,camera));
    composer.addPass(bokeh);
    composer.addPass(new OutputPass());
    depthPipeline={composer,bokeh};
  }
  const {composer,bokeh}=depthPipeline;
  bokeh.materialBokeh.uniforms.focus!.value=focusDistance.valueAsNumber;
  bokeh.materialBokeh.uniforms.maxblur!.value=.012*strength;
  composer.render();
}

const pointGeometry=new SphereGeometry(.19,16,12);
const memberGeometry=new SphereGeometry(.09,16,12);
const coordinates=[
  [[-4,1],[-1,2],[0,0],[2,-1],[4,1]],
  [[-3,-1],[-1,1],[1,0],[3,1]],
  [[-3,1],[-1,-1],[0,1],[2,-.5],[4,1]],
] as const;
const labelPoints=[coordinates[0][0],coordinates[0][4],coordinates[2][1],coordinates[2][3],...coordinates[1],coordinates[2][0],coordinates[2][2]];
const nodeLabels=document.querySelectorAll<HTMLElement>('.node-label:not(#member-label)');
const projectedLabel=new Vector3();
let selectedNode:{layer:number;point:number}|undefined;
let routeMacro=2;
let routeSection=1;
let routeDetail=1;

const sectionPanel=document.querySelector<HTMLElement>('#section-members')!;
const sectionHeading=sectionPanel.querySelector('h2')!;
const sectionList=sectionPanel.querySelector('ul')!;
let sectionMembers:{label:string;members:string[];ids:Set<string>;featured:Mesh|undefined}[]=[];
const memberLabel=document.querySelector<HTMLElement>("#member-label")!;
const featuredIds=["isochronism","utrecht-clock-contracting","fromanteel-workshop-contracting","sea-trial"];
const microGraph=new Group();
const backgroundNode=new MeshBasicMaterial({color:'#899ba5',transparent:true,opacity:.32});
const backgroundEdge=new LineBasicMaterial({color:'#8396a2',transparent:true,opacity:.23});
let displayedSection=-1;
let selectedMember:Mesh|undefined;
const MIN_MEMBER_GAP=.34;
type MemberEdge={source:string;target:string};

function separateMembers(nodes:Map<string,Mesh>){
  const placed:Vector3[]=[];
  const ordered=[...nodes].sort(([a],[b])=>Number(featuredIds.includes(b))-Number(featuredIds.includes(a)));
  for(const [id,node] of ordered){
    const origin=node.position.clone();
    if(!featuredIds.includes(id)){
      for(let ring=1;placed.some(point=>point.distanceTo(node.position)<MIN_MEMBER_GAP);ring++){
        const candidates=ring*8;
        for(let i=0;i<candidates;i++){
          const angle=2*Math.PI*i/candidates;
          node.position.set(origin.x+Math.cos(angle)*ring*MIN_MEMBER_GAP,origin.y+Math.sin(angle)*ring*MIN_MEMBER_GAP,0);
          if(placed.every(point=>point.distanceTo(node.position)>=MIN_MEMBER_GAP))break;
        }
      }
    }
    placed.push(node.position);
  }
}

function countCrossings(nodes:Map<string,Mesh>,edges:MemberEdge[]){
  const side=(a:Vector3,b:Vector3,c:Vector3)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  let count=0;
  for(const [index,edge] of edges.entries()){
    const a=nodes.get(edge.source)!.position,b=nodes.get(edge.target)!.position;
    for(const other of edges.slice(index+1)){
      const c=nodes.get(other.source)!.position,d=nodes.get(other.target)!.position;
      if(side(a,b,c)*side(a,b,d)<-1e-8&&side(c,d,a)*side(c,d,b)<-1e-8)count++;
    }
  }
  return count;
}

function countNodeEdgeConflicts(nodes:Map<string,Mesh>,edges:MemberEdge[]){
  const line=new Line3();
  const closest=new Vector3();
  let count=0;
  for(const {source,target} of edges){
    line.set(nodes.get(source)!.position,nodes.get(target)!.position);
    for(const [id,node] of nodes){
      if(id===source||id===target)continue;
      line.closestPointToPoint(node.position,true,closest);
      if(closest.distanceToSquared(node.position)<.18**2)count++;
    }
  }
  return count;
}

function refineComposition(nodes:Map<string,Mesh>,edges:MemberEdge[]){
  const movable=[...nodes].filter(([id])=>!featuredIds.includes(id)).map(([,node])=>node);
  const length=()=>edges.reduce((sum,{source,target})=>sum+nodes.get(source)!.position.distanceTo(nodes.get(target)!.position),0);
  const maxLength=length()*1.15;
  let conflicts=countNodeEdgeConflicts(nodes,edges),crossings=countCrossings(nodes,edges);
  for(let pass=0;pass<3;pass++){
    for(const node of movable){
      const origin=node.position.clone();
      const best=origin.clone();
      for(const radius of [MIN_MEMBER_GAP,2*MIN_MEMBER_GAP])for(let direction=0;direction<12;direction++){
        const angle=direction*Math.PI/6;
        node.position.set(origin.x+Math.cos(angle)*radius,origin.y+Math.sin(angle)*radius,0);
        if([...nodes.values()].some(other=>other!==node&&other.position.distanceTo(node.position)<MIN_MEMBER_GAP))continue;
        if(length()>maxLength)continue;
        const nextConflicts=countNodeEdgeConflicts(nodes,edges);
        const nextCrossings=countCrossings(nodes,edges);
        if(nextConflicts<=conflicts&&nextCrossings<=crossings&&(nextConflicts<conflicts||nextCrossings<crossings)){
          conflicts=nextConflicts;
          crossings=nextCrossings;
          best.copy(node.position);
        }
      }
      node.position.copy(best);
    }
  }
  for(const [index,a] of movable.entries())for(const b of movable.slice(index+1)){
    const original=a.position.clone();
    a.position.copy(b.position);
    b.position.copy(original);
    const next=countCrossings(nodes,edges);
    if(next<crossings&&countNodeEdgeConflicts(nodes,edges)===conflicts&&length()<=maxLength){
      crossings=next;
    }else{
      b.position.copy(a.position);
      a.position.copy(original);
    }
  }
  return {conflicts,crossings};
}
void loadInitial('history-seed').then(async workspace=>{
  const context=workspace.contexts?.find(document=>document.context.id==='context:timekeeping');
  if(!context)return;
  const records=workspace.editor.snapshot.records;
  const relations=workspace.editor.snapshot.relations;
  const sections=[...context.sections].sort((a,b)=>a.order-b.order);
  const positions=new Map<string,{sum:Vector3;count:number}>();
  const nodes=new Map<string,Mesh>();
  const membershipSets=sections.map((section,index)=>{
    const ids=new Set(context.memberships.filter(member=>member.sectionId===section.id&&
      member.status!=='rejected'&&member.subject.kind!=='claim'&&records.has(member.subject.id))
      .map(member=>member.subject.id));
    const [x,y]=coordinates[2][index]!;
    [...ids].forEach((id,memberIndex)=>{
      const angle=memberIndex*2*Math.PI/ids.size;
      const position=new Vector3(x+Math.cos(angle)*1.1,y+Math.sin(angle)*.8,0);
      const entry=positions.get(id)??{sum:new Vector3(),count:0};
      entry.sum.add(position);
      entry.count++;
      positions.set(id,entry);
    });
    return ids;
  });
  const edges=[...relations.values()].flatMap(relation=>{
    if(relation.fields.status==='rejected'||relation.fields.status==='inference')return [];
    const ids=[...new Set(Object.values(relation.roles).flat())].filter(id=>positions.has(id));
    return ids.slice(1).map(target=>({source:ids[0]!,target}));
  });
  const {positions:relatedPositions}=await layeredLayout.layout({nodes:[...positions.keys()],edges,constraints:[]});
  const extent=Math.max(1,...Object.values(relatedPositions).map(point=>Math.abs(point.x)));
  for(const [id,entry] of positions){
    const node=new Mesh(memberGeometry,layers[2]!.nodeMaterial);
    const featuredIndex=featuredIds.indexOf(id);
    if(featuredIndex>=0){
      const [x,y]=coordinates[2][featuredIndex]!;
      node.position.set(x,y,0);
    }
    else {
      node.position.copy(entry.sum).divideScalar(entry.count);
      const related=relatedPositions[id];
      if(related)node.position.lerp(new Vector3(related.x*4/extent,-related.y*4/extent,0),.65);
    }
    const record=records.get(id)!;
    node.userData={recordId:id,label:resolveRecordLabel(record,workspace.presentation)||id};
    nodes.set(id,node);
    microGraph.add(node);
  }
  separateMembers(nodes);
  const renderedEdges=[...relations.values()].flatMap(relation=>{
    const ids=[...new Set(Object.values(relation.roles).flat())];
    return ids.length===2&&ids.every(id=>nodes.has(id))?[{source:ids[0]!,target:ids[1]!}]:[];
  });
  sectionPanel.dataset.crossingsBefore=String(countCrossings(nodes,renderedEdges));
  sectionPanel.dataset.nodeEdgeConflictsBefore=String(countNodeEdgeConflicts(nodes,renderedEdges));
  const refined=refineComposition(nodes,renderedEdges);
  sectionPanel.dataset.crossingsAfter=String(refined.crossings);
  sectionPanel.dataset.nodeEdgeConflictsAfter=String(refined.conflicts);
  const points=[...nodes.values()].map(node=>node.position);
  sectionPanel.dataset.minimumGap=String(Math.min(...points.flatMap((a,index)=>points.slice(index+1).map(b=>a.distanceTo(b)))));
  for(const relation of relations.values()){
    const ids=[...new Set(Object.values(relation.roles).flat())];
    if(ids.length<2||!ids.every(id=>nodes.has(id)))continue;
    const points=ids.map(id=>nodes.get(id)!.position);
    const center=points.reduce((sum,point)=>sum.add(point),new Vector3()).divideScalar(points.length);
    for(const point of points){
      const line=new Line(new BufferGeometry().setFromPoints([point,center]),layers[2]!.lineMaterial);
      line.userData.recordIds=ids;
      microGraph.add(line);
    }
  }
  layers[2]!.group.add(microGraph);
  sectionMembers=sections.map((section,index)=>{
    const ids=membershipSets[index]!;
    return {label:section.label,ids,members:[...ids].map(id=>nodes.get(id)!.userData.label),
      featured:nodes.get(featuredIds[index]!)};
  });
  render();
}).catch(()=>{sectionHeading.textContent='研究单元暂不可用';});

function renderSectionMembers(){
  const section=sectionMembers[routeSection];
  sectionPanel.hidden=semanticStage!==2||!section;
  microGraph.visible=!sectionPanel.hidden;
  for(const object of layers[2]!.group.children){
    if(object!==microGraph)object.visible=sectionPanel.hidden;
  }
  if(selectedMember)selectedNodeMaterial.opacity=layers[2]!.nodeMaterial.opacity;
  for(const object of microGraph.children){
    if(object instanceof Mesh){
      object.material=object===selectedMember?selectedNodeMaterial:
        section?.ids.has(object.userData.recordId)?layers[2]!.nodeMaterial:backgroundNode;
    }else if(object instanceof Line){
      object.material=(object.userData.recordIds as string[]).every(id=>section?.ids.has(id))
        ?layers[2]!.lineMaterial:backgroundEdge;
    }
  }
  sectionPanel.dataset.graphMembers=String(microGraph.visible?section?.ids.size??0:0);
  sectionPanel.dataset.networkMembers=String(microGraph.children.filter(child=>child instanceof Mesh).length);
  if(!section||displayedSection===routeSection)return;
  displayedSection=routeSection;
  sectionHeading.textContent=section.label;
  sectionList.replaceChildren(...section.members.map(name=>{
    const item=document.createElement('li');
    item.textContent=name;
    return item;
  }));
}
function selectNode(layer:number,point:number){
  selectedNode={layer,point};
  if(layer===0){
    routeMacro=point;
    routeSection=[1,0,1,2,3][point]??1;
  }else if(layer===1){
    routeSection=point;
  }else{
    routeDetail=point;
    if(point===1||point===3)activity.value=point===3?"voyage":"manufacture";
    return;
  }
  routeDetail=routeSection;
  activity.value=routeDetail===3?"voyage":"manufacture";
}

nodeLabels.forEach((label,index)=>{
  if(index<4||index>=8)return;
  label.addEventListener("click",()=>{
    selectNode(1,index-4);
    render();
  });
});
function renderNodeLabels(depth:number){
  camera.updateMatrixWorld();
  const width=canvas.clientWidth,height=canvas.clientHeight;
  nodeLabels.forEach((label,index)=>{
    const macro=index<2;
    const section=index>=4&&index<8;
    const [x,y]=labelPoints[index]!;
    projectedLabel.set(x,y+.28,macro?0:section?-depth:-2*depth).add(scene.position).project(camera);
    const left=(projectedLabel.x+1)*width/2;
    const top=(1-projectedLabel.y)*height/2;
    label.hidden=(!macro&&!section&&!!sectionMembers[routeSection])||(!section&&scenario.value==='entry')||semanticStage!==(macro?0:section?1:2)
      ||projectedLabel.z< -1||projectedLabel.z>1||left<65||left>width-65||top<30||top>height;
    if(label.hidden)return;
    label.style.left=left+'px';
    label.style.top=top+'px';
    label.dataset.active=String(macro?macroTarget===index:section?selectedNode?.layer===1&&selectedNode.point===index-4:activity.value===(index===3?'voyage':'manufacture'));
    if(!section&&selectedNode?.layer===(macro?0:2)&&selectedNode.point===[0,4,1,3,0,0,0,0,0,2][index])label.dataset.active='true';
    if(section)label.setAttribute('aria-pressed',label.dataset.active);
  });
}
const layerNames=['宏观骨架','专题结构','研究活动'];
const layers=coordinates.map((points,index)=>{
  const group=new Group();
  const color=['#aab9cd','#d4c29d','#ddedea'][index]!;
  const nodeMaterial=new MeshBasicMaterial({color,transparent:true});
  const lineMaterial=new LineBasicMaterial({color,transparent:true});
  points.forEach(([x,y],pointIndex)=>{
    const node=new Mesh(pointGeometry,nodeMaterial);
    node.userData.pointIndex=pointIndex;
    node.position.set(x,y,0);
    group.add(node);
    const next=points[pointIndex+1];
    if(next){
      const geometry=new BufferGeometry().setFromPoints([node.position,new Vector3(...next,0)]);
      group.add(new Line(geometry,lineMaterial));
    }
  });
  scene.add(group);
  return {group,nodeMaterial,lineMaterial};
});

const selectedNodeMaterial=new MeshBasicMaterial({color:'#ffe1a5',transparent:true});
const anchorMaterial=new LineBasicMaterial({color:'#a08860',transparent:true,opacity:.38});
const routeLine=new Line(new BufferGeometry().setFromPoints([new Vector3(),new Vector3(),new Vector3()]),anchorMaterial);
routeLine.frustumCulled=false;
scene.add(routeLine);
const anchorLines=[[-4,1],[4,1]].map(([x,y])=>{
  const line=new Line(new BufferGeometry().setFromPoints([new Vector3(x,y,0),new Vector3()]),anchorMaterial);
  line.frustumCulled=false;
  scene.add(line);
  return line;
});
type MotionTrace={
  formatVersion:1;
  settings:{fov:number;speed:number;spacing:number;pinchSensitivity?:number;focusDistance?:number;depthBlur?:number;pitch?:number;yaw?:number;damping?:number;foregroundFade?:number;backgroundFade?:number;threshold?:number;hysteresis?:number;scenario?:string;activity?:string};
  frames:{at:number;position:[number,number,number];macroTarget?:number;visitedDetail?:boolean;stage?:number;activity?:string}[];
  inputs:{at:number;x:number;y:number;pixels:number}[];
};
const recordButton=document.querySelector<HTMLButtonElement>('#record')!;
const replayButton=document.querySelector<HTMLButtonElement>('#replay')!;
const exportButton=document.querySelector<HTMLButtonElement>('#export')!;
const resetButton=document.querySelector<HTMLButtonElement>('#reset')!;
const importButton=document.querySelector<HTMLButtonElement>('#import')!;
const traceFile=document.querySelector<HTMLInputElement>('#trace-file')!;
const traceMessage=document.querySelector<HTMLElement>('#trace-message')!;
let importing=false;
let trace:MotionTrace|undefined;
let recordingStart:number|undefined;
let replaying=false;
function updateControls(){
  const recording=recordingStart!==undefined;
  recordButton.textContent=recording?'结束记录':'记录轨迹';
  recordButton.disabled=replaying||importing;
  replayButton.disabled=recording||replaying||importing||!trace;
  importButton.disabled=recording||replaying||importing;
  exportButton.disabled=replayButton.disabled;
  for(const control of [fov,speed,spacing,pinchSensitivity,focusDistance,depthBlur,pitch,yaw,damping,foregroundFade,backgroundFade,threshold,hysteresis,resetButton,scenario])control.disabled=recording||replaying;
  activity.disabled=replaying;
}
function updateSemanticStage(progress:number){
  const edge=threshold.valueAsNumber;
  const margin=hysteresis.valueAsNumber/2;
  while(semanticStage<2&&progress>=semanticStage+edge+margin)semanticStage++;
  while(semanticStage>0&&progress<semanticStage-1+edge-margin)semanticStage--;
}

function render(){
  const depth=spacing.valueAsNumber;
  const progress=Math.max(0,Math.min(2,(7-camera.position.z)/depth));
  const focusProgress=Math.max(0,Math.min(2,(focusDistance.valueAsNumber-camera.position.z)/depth));
  for(const [index,layer] of layers.entries()){
    layer.group.position.z=-index*depth;
    const fade=focusProgress>index?foregroundFade.valueAsNumber:backgroundFade.valueAsNumber;
    const weight=Math.max(.16,1-Math.abs(focusProgress-index)*fade);
    layer.nodeMaterial.opacity=weight;
    layer.lineMaterial.opacity=weight*.6;
  }
  if(!replaying){
    if(camera.position.z<0)visitedDetail=true;
    updateSemanticStage(progress);
    if(camera.position.z<=0&&lastDirection<0)macroTarget=undefined;
  }
  if(trace&&recordingStart!==undefined)trace.frames.push({
    at:performance.now()-recordingStart,position:camera.position.toArray(),
    macroTarget,visitedDetail,stage:semanticStage,activity:activity.value,
  });
  activityControl.hidden=scenario.value!=='remap'||!visitedDetail;
  // Rebase the visible scene while withdrawing. Coordinates in each layer stay fixed.
  if(macroTarget===undefined){
    scene.position.set(0,0,0);
  }else{
    const [x,y]=coordinates[0][macroTarget===1?4:0]!;
    const t=Math.max(0,Math.min(1,camera.position.z/initialPosition.z));
    const weight=t*t*(3-2*t);
    scene.position.set((camera.position.x-x)*weight,(camera.position.y-y)*weight,0);
  }
  status.dataset.sceneX=scene.position.x.toFixed(3);
  const layerLabel=layerNames[semanticStage]??'研究活动';
  const exitLabel=macroTarget===undefined?'':' · 返回 '+macroNames[macroTarget];
  const routePoints=routeLine.geometry.getAttribute('position');
  for(const [layer,point] of [routeMacro,routeSection,routeDetail].entries()){
    const [x,y]=coordinates[layer]![point]!;
    routePoints.setXYZ(layer,x,y,-layer*depth);
  }
  routePoints.needsUpdate=true;
  for(const line of anchorLines){
    line.visible=scenario.value!=='entry';
    const points=line.geometry.getAttribute('position');
    points.setXYZ(1,1,0,-depth);
    points.needsUpdate=true;
  }
  status.textContent=(scenario.value==='multi'&&semanticStage===1)
    ?layerLabel+' · 工匠制造 / 航海与经度':layerLabel+exitLabel;
  status.dataset.macroTarget=macroTarget===undefined?'':macroNames[macroTarget]!;
  status.dataset.cameraZ=camera.position.z.toFixed(3);
  status.dataset.cameraX=camera.position.x.toFixed(3);
  status.dataset.cameraY=camera.position.y.toFixed(3);
  for(const [layerIndex,layer] of layers.entries()){
    for(const object of layer.group.children){
      if(!(object instanceof Mesh))continue;
      const selected=selectedNode?.layer===layerIndex&&object.userData.pointIndex===selectedNode.point;
      if(selected)selectedNodeMaterial.opacity=layer.nodeMaterial.opacity;
      object.material=selected?selectedNodeMaterial:layer.nodeMaterial;
      object.scale.setScalar(selected?1.55:1);
    }
  }
  renderSectionMembers();
  renderNodeLabels(depth);
  const member=sectionMembers[routeSection];
  const focus=selectedMember??member?.featured;
  memberLabel.hidden=semanticStage!==2||!focus;
  if(!memberLabel.hidden&&focus){
    projectedLabel.copy(focus.position).add(scene.position);
    projectedLabel.z-=2*depth;
    projectedLabel.project(camera);
    const left=(projectedLabel.x+1)*canvas.clientWidth/2;
    const top=(1-projectedLabel.y)*canvas.clientHeight/2;
    memberLabel.hidden=Math.abs(projectedLabel.x)>.85||Math.abs(projectedLabel.y)>.9||Math.abs(projectedLabel.z)>1;
    memberLabel.textContent=focus.userData.label;
    memberLabel.style.left=left+'px';
    memberLabel.style.top=(top-8)+'px';
  }
  renderDepth();
}

const desiredPosition=initialPosition.clone();
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
let frame=0,lastTime=0,lastDirection=0;
function animate(time:number){
  const elapsed=lastTime?Math.min(48,time-lastTime):16;
  lastTime=time;
  camera.position.lerp(desiredPosition,1-Math.exp(-elapsed/damping.valueAsNumber));
  if(camera.position.distanceToSquared(desiredPosition)<.00001){
    camera.position.copy(desiredPosition);
    frame=0;
    lastTime=0;
  }else frame=requestAnimationFrame(animate);
  render();
}
const raycaster=new Raycaster();
const pointer=new Vector2();
canvas.addEventListener('click',event=>{
  if(replaying)return;
  const rect=canvas.getBoundingClientRect();
  pointer.set(2*(event.clientX-rect.left)/rect.width-1,1-2*(event.clientY-rect.top)/rect.height);
  raycaster.setFromCamera(pointer,camera);
  const graph=semanticStage===2&&microGraph.visible?microGraph:undefined;
  const hit=raycaster.intersectObjects((graph??layers[semanticStage]!.group).children.filter(object=>object instanceof Mesh),false)[0];
  if(!hit)return;
  if(graph){
    if(selectedMember){
      selectedMember.material=layers[2]!.nodeMaterial;
      selectedMember.scale.setScalar(1);
    }
    selectedMember=hit.object as Mesh;
    selectedMember.material=selectedNodeMaterial;
    selectedMember.scale.setScalar(1.55);
  }else{
    selectNode(semanticStage,hit.object.userData.pointIndex);
  }
  render();
});
function advance(clientX:number,clientY:number,pixels:number){
  if(!pixels||replaying)return;
  const rect=canvas.getBoundingClientRect();
  pointer.set(2*(clientX-rect.left)/rect.width-1,1-2*(clientY-rect.top)/rect.height);
  if(trace&&recordingStart!==undefined)trace.inputs.push({at:performance.now()-recordingStart,x:pointer.x,y:pointer.y,pixels});
  if(lastDirection!==Math.sign(pixels))desiredPosition.copy(camera.position);
  lastDirection=Math.sign(pixels);
  const targetZ=Math.max(5-2*spacing.valueAsNumber,Math.min(18,desiredPosition.z+pixels*speed.valueAsNumber));
  desiredPosition.z=targetZ;
  if(pixels<0){
    const section=coordinates[1][routeSection]!;
    const [from,to,t]=targetZ>=0
      ?[coordinates[0][routeMacro]!,section,Math.max(0,1-targetZ/initialPosition.z)]
      :[section,coordinates[2][routeDetail]!,Math.min(1,-targetZ/(2*spacing.valueAsNumber-5))];
    desiredPosition.x=from[0]+(to[0]-from[0])*t;
    desiredPosition.y=from[1]+(to[1]-from[1])*t;
  }
  if(scenario.value==='remap'&&visitedDetail&&pixels>0&&macroTarget===undefined){
    macroTarget=routeDetail===3?1:0;

  }
  if(reducedMotion.matches){
    if(frame)cancelAnimationFrame(frame);
    frame=0;
    lastTime=0;
    camera.position.copy(desiredPosition);
    render();
  }else if(!frame)frame=requestAnimationFrame(animate);
}

canvas.addEventListener('wheel',event=>{
  event.preventDefault();
  const pixels=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?canvas.clientHeight:1);
  advance(event.clientX,event.clientY,pixels);
},{passive:false});

const touches=new Map<number,Vector2>();
let pinchDistance=0;
canvas.addEventListener('pointerdown',event=>{
  if(event.pointerType!=='touch')return;
  canvas.setPointerCapture(event.pointerId);
  touches.set(event.pointerId,new Vector2(event.clientX,event.clientY));
  pinchDistance=0;
  if(touches.size===2){
    const [a,b]=touches.values();
    pinchDistance=a!.distanceTo(b!);
  }
});
canvas.addEventListener('pointermove',event=>{
  const point=touches.get(event.pointerId);
  if(!point)return;
  point.set(event.clientX,event.clientY);
  if(touches.size!==2)return;
  const [a,b]=touches.values();
  const distance=a!.distanceTo(b!);
  if(pinchDistance>0&&distance>0){
    advance((a!.x+b!.x)/2,(a!.y+b!.y)/2,1000*pinchSensitivity.valueAsNumber*Math.log(pinchDistance/distance));
  }
  pinchDistance=distance;
});
function releaseTouch(event:PointerEvent){
  if(touches.delete(event.pointerId))pinchDistance=0;
}
canvas.addEventListener('pointerup',releaseTouch);
canvas.addEventListener('pointercancel',releaseTouch);
canvas.addEventListener('lostpointercapture',releaseTouch);

new ResizeObserver(()=>{
  const width=canvas.clientWidth,height=canvas.clientHeight;
  if(!width||!height)return;
  renderer.setSize(width,height,false);
  depthPipeline?.composer.setSize(width,height);
  camera.aspect=width/height;
  camera.updateProjectionMatrix();
  render();
}).observe(canvas);

function applyOrientation(){
  camera.rotation.set(pitch.valueAsNumber*Math.PI/180,yaw.valueAsNumber*Math.PI/180,0,'YXZ');
}
for(const control of [pitch,yaw])control.addEventListener('input',()=>{applyOrientation();render();});
fov.addEventListener('input',()=>{camera.fov=fov.valueAsNumber;camera.updateProjectionMatrix();render();});
for(const control of [spacing,focusDistance,depthBlur,foregroundFade,backgroundFade,threshold,hysteresis])control.addEventListener('input',render);
resetButton.addEventListener('click',()=>{
  if(frame)cancelAnimationFrame(frame);
  frame=0;
  lastTime=0;
  lastDirection=0;
  macroTarget=undefined;
  visitedDetail=false;
  semanticStage=0;
  activity.value="manufacture";
  selectedNode=undefined;
  routeMacro=2;
  routeSection=1;
  routeDetail=1;
  desiredPosition.copy(initialPosition);
  camera.position.copy(initialPosition);
  render();
});

scenario.addEventListener('change',()=>resetButton.click());
activity.addEventListener('change',()=>{
  if(scenario.value!=='remap'||camera.position.z>=0)return;
  routeDetail=activity.value==='voyage'?3:1;
  routeSection=routeDetail;
  const [x,y]=coordinates[2][routeDetail]!;
  desiredPosition.x=x;
  desiredPosition.y=y;
  if(reducedMotion.matches){camera.position.copy(desiredPosition);render();}
  else if(!frame)frame=requestAnimationFrame(animate);
});

recordButton.addEventListener('click',()=>{
  if(recordingStart!==undefined){
    recordingStart=undefined;
  }else{
    trace={formatVersion:1,settings:{fov:fov.valueAsNumber,speed:speed.valueAsNumber,spacing:spacing.valueAsNumber,
      pinchSensitivity:pinchSensitivity.valueAsNumber,focusDistance:focusDistance.valueAsNumber,depthBlur:depthBlur.valueAsNumber,
      pitch:pitch.valueAsNumber,yaw:yaw.valueAsNumber,damping:damping.valueAsNumber,foregroundFade:foregroundFade.valueAsNumber,backgroundFade:backgroundFade.valueAsNumber,
      threshold:threshold.valueAsNumber,hysteresis:hysteresis.valueAsNumber,scenario:scenario.value,activity:activity.value},frames:[],inputs:[]};
    recordingStart=performance.now();
    render();
  }
  updateControls();
});

replayButton.addEventListener('click',()=>{
  if(!trace||!trace.frames.length)return;
  const recorded=trace;
  if(frame)cancelAnimationFrame(frame);
  frame=0;
  lastTime=0;
  lastDirection=0;
  replaying=true;
  scenario.value=recorded.settings.scenario??'entry';
  activity.value=recorded.settings.activity??'manufacture';
  macroTarget=undefined;
  selectedNode=undefined;
  routeMacro=2;
  routeSection=1;
  routeDetail=1;
  visitedDetail=false;
  semanticStage=0;
  fov.valueAsNumber=recorded.settings.fov;
  speed.valueAsNumber=recorded.settings.speed;
  spacing.valueAsNumber=recorded.settings.spacing;
  pinchSensitivity.valueAsNumber=recorded.settings.pinchSensitivity??Number(pinchSensitivity.defaultValue);
  focusDistance.valueAsNumber=recorded.settings.focusDistance??Number(focusDistance.defaultValue);
  depthBlur.valueAsNumber=recorded.settings.depthBlur??Number(depthBlur.defaultValue);
  pitch.valueAsNumber=recorded.settings.pitch??Number(pitch.defaultValue);
  yaw.valueAsNumber=recorded.settings.yaw??Number(yaw.defaultValue);
  applyOrientation();
  damping.valueAsNumber=recorded.settings.damping??Number(damping.defaultValue);
  foregroundFade.valueAsNumber=recorded.settings.foregroundFade??Number(foregroundFade.defaultValue);
  backgroundFade.valueAsNumber=recorded.settings.backgroundFade??Number(backgroundFade.defaultValue);
  threshold.valueAsNumber=recorded.settings.threshold??Number(threshold.defaultValue);
  hysteresis.valueAsNumber=recorded.settings.hysteresis??Number(hysteresis.defaultValue);
  camera.fov=recorded.settings.fov;
  camera.updateProjectionMatrix();
  updateControls();
  const began=performance.now();
  let index=0;
  function playback(now:number){
    const elapsed=now-began;
    while(index+1<recorded.frames.length&&recorded.frames[index+1]!.at<=elapsed)index++;
    const sample=recorded.frames[index]!;
    camera.position.fromArray(sample.position);
    macroTarget=sample.macroTarget;
    visitedDetail=sample.visitedDetail??camera.position.z<0;
    if(sample.stage!==undefined)semanticStage=sample.stage;
    else updateSemanticStage(Math.max(0,Math.min(2,(7-camera.position.z)/spacing.valueAsNumber)));
    activity.value=sample.activity??recorded.settings.activity??'manufacture';
    render();
    if(index+1<recorded.frames.length)requestAnimationFrame(playback);
    else{
      desiredPosition.copy(camera.position);
      replaying=false;
      updateControls();
    }
  }
  requestAnimationFrame(playback);
});

exportButton.addEventListener('click',()=>{
  if(!trace)return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(trace,null,2)],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=url;
  link.download='mailuo-motion-trace.json';
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),2000);
});

function validTrace(value:unknown):value is MotionTrace{
  if(!value||typeof value!=='object')return false;
  const candidate=value as Partial<MotionTrace>;
  if(candidate.formatVersion!==1||!candidate.settings||!Array.isArray(candidate.frames)
    ||!candidate.frames.length||!Array.isArray(candidate.inputs))return false;
  const within=(number:number,input:HTMLInputElement)=>
    Number.isFinite(number)&&number>=Number(input.min)&&number<=Number(input.max);
  const {settings,frames,inputs}=candidate;
  if(!within(settings.fov,fov)||!within(settings.speed,speed)||!within(settings.spacing,spacing))return false;
  const ordered=(items:{at:number}[])=>items.every((item,index)=>
    item&&Number.isFinite(item.at)&&item.at>=(items[index-1]?.at??0));
  if(settings.pinchSensitivity!==undefined&&!within(settings.pinchSensitivity,pinchSensitivity))return false;
  if(settings.focusDistance!==undefined&&!within(settings.focusDistance,focusDistance))return false;
  if(settings.depthBlur!==undefined&&!within(settings.depthBlur,depthBlur))return false;
  if(settings.pitch!==undefined&&!within(settings.pitch,pitch))return false;
  if(settings.yaw!==undefined&&!within(settings.yaw,yaw))return false;
  if(settings.damping!==undefined&&!within(settings.damping,damping))return false;
  if(settings.foregroundFade!==undefined&&!within(settings.foregroundFade,foregroundFade))return false;
  if(settings.backgroundFade!==undefined&&!within(settings.backgroundFade,backgroundFade))return false;
  if(settings.threshold!==undefined&&!within(settings.threshold,threshold))return false;
  if(settings.hysteresis!==undefined&&!within(settings.hysteresis,hysteresis))return false;
  if(settings.scenario!==undefined&&!['entry','multi','remap'].includes(settings.scenario))return false;
  if(settings.activity!==undefined&&!['manufacture','voyage'].includes(settings.activity))return false;
  return ordered(frames)&&ordered(inputs)
    &&frames.every(item=>Array.isArray(item.position)&&item.position.length===3&&item.position.every(Number.isFinite)
      &&(item.macroTarget===undefined||item.macroTarget===0||item.macroTarget===1)
      &&(item.stage===undefined||Number.isInteger(item.stage)&&item.stage>=0&&item.stage<=2)
      &&(item.visitedDetail===undefined||typeof item.visitedDetail==='boolean')
      &&(item.activity===undefined||['manufacture','voyage'].includes(item.activity)))
    &&inputs.every(item=>[item.x,item.y,item.pixels].every(Number.isFinite));
}

importButton.addEventListener('click',()=>traceFile.click());
traceFile.addEventListener('change',async()=>{
  const file=traceFile.files?.[0];
  traceFile.value='';
  if(!file||importing||replaying||recordingStart!==undefined)return;
  importing=true;
  updateControls();
  try{
    const candidate:unknown=JSON.parse(await file.text());
    if(!validTrace(candidate))throw Error('轨迹结构或参数无效');
    trace=candidate;
    traceMessage.textContent='已导入轨迹，可重播';
  }catch{
    traceMessage.textContent='无法读取轨迹，请选择有效的轨迹 JSON';
  }finally{
    importing=false;
    updateControls();
  }
});
