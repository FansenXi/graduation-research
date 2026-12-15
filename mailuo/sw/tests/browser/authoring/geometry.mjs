// Inspect a settled frame without navigating. The downloaded view defines the
// expected displays, so even an entirely missing layer stays in the report.
export async function inspectLayer(page,workspace,layerName){
  const view=workspace.views[0],config=view.authoredDisplay;
  const matches=config.layers.filter(layer=>layer.name===layerName);
  const layerId=matches.length===1?matches[0].id:null;
  const field=view.presentation?.fieldRoles?.label??workspace.schema?.presentation?.fieldRoles?.label??'name';
  const names=new Map(workspace.records.map(r=>[r.id,String(r.fields[field]??r.id)]));
  const expected=config.nodeDisplays.filter(d=>d.layerId===layerId)
    .map(({id,entityId})=>({id,entityId,name:names.get(entityId)??entityId}));
  const displays=config.relationDisplays.filter(d=>d.layerId===layerId);
  return page.evaluate(({viewId,layerId,layerName,expected,displays})=>{
    const api=window.__spatialDebug,scene=api?.diagnose?.(),snapshot=api?.snapshot?.();
    const surface=[...document.querySelectorAll('.spatial-canvas-host canvas')].find(el=>el.clientWidth&&el.clientHeight);
    const bounds=surface?.getBoundingClientRect();
    const canvas=bounds?{left:bounds.left,top:bounds.top,width:bounds.width,height:bounds.height}:null;
    const errors=new Set(snapshot?.errors??[]);
    if(!layerId)errors.add('Missing or ambiguous layer: '+layerName);
    if(!scene||!canvas||!api?.hitAt)errors.add('Spatial geometry unavailable');
    const live=new Map((scene?.nodes??[]).map(n=>[n.renderId,n]));
    const labels=new Map([...document.querySelectorAll('.spatial-label')].map(el=>[el.dataset.renderId,el]));
    const shown=el=>!!el?.getClientRects().length&&getComputedStyle(el).visibility==='visible'&&Number(getComputedStyle(el).opacity)>.01;
    const nodeKey=id=>JSON.stringify(['node-display',viewId,id]);
    const inside=(x,y)=>!!canvas&&x>=0&&x<canvas.width&&y>=0&&y<canvas.height;
    const missing=[];
    const nodes=expected.map(({id,entityId,name})=>{
      const renderId=nodeKey(id),n=live.get(renderId),p=n?.screen;
      if(!n)missing.push(renderId);
      const label=labels.get(renderId),text=label?.querySelector('.spatial-label-text');
      const visible=!!n?.frame?.visible&&!!p?.inFront;
      return {name,entityId,renderId,x:canvas&&Number.isFinite(p?.x)?canvas.left+p.x:null,
        y:canvas&&Number.isFinite(p?.y)?canvas.top+p.y:null,visible,inside:visible&&inside(p.x,p.y),
        title:shown(label)&&shown(text),text:text?.textContent??''};
    });

    // A junction alone is not a drawn line. Probe each spoke against the live
    // picking buffer. A hit can belong to several branches or sit under a title,
    // so offer a click only when the pointer has a single unobstructed choice.
    const branchKeys=new Set();
    const relations=displays.map(({id:displayId,relationId,branches})=>{
      const hub=live.get(JSON.stringify(['relation-display',viewId,displayId]))?.screen;
      const missed=[],overlap=[];
      let click,bestClearance=0;
      for(const b of branches){
        const key=JSON.stringify(['relation-branch',viewId,displayId,b.id]);
        branchKeys.add(key);
        const end=live.get(nodeKey(b.nodeDisplayId))?.screen;
        let found=false,exclusive=false;
        if(canvas&&api?.hitAt&&hub?.inFront&&end?.inFront){
          const dx=end.x-hub.x,dy=end.y-hub.y,length=Math.hypot(dx,dy);
          for(const t of [.5,.4,.6,.3,.7,.2,.8,.1,.9]){
            const x=Math.round(canvas.left+hub.x+t*dx),y=Math.round(canvas.top+hub.y+t*dy);
            const u=x-canvas.left,v=y-canvas.top;
            if(!inside(u,v))continue;
            let hit;
            try{hit=api.hitAt(u,v);}catch(error){errors.add(String(error));break;}
            if(!hit?.lines.includes(key))continue;
            found=true;
            if(hit.lines.length!==1)continue;
            exclusive=true;
            const clearance=length*Math.min(t,1-t);
            if(clearance<=bestClearance||hit.blocked||hit.renderId||hit.focusedLines[0]!==key||
                document.elementFromPoint(x,y)!==surface)continue;
            click={x,y};bestClearance=clearance;
            break;
          }
        }
        if(!found)missed.push(b.id);
        else if(!exclusive)overlap.push(b.id);
      }
      return {relationId,displayId,branches:branches.length,hits:branches.length-missed.length,
        ...(click&&{click}),...(missed.length&&{missed}),...(overlap.length&&{overlap})};
    });
    const roles=[...document.querySelectorAll('[data-authored-edge-label]')]
      .filter(el=>shown(el)&&branchKeys.has(el.dataset.authoredEdgeLabel))
      .map(el=>({renderId:el.dataset.authoredEdgeLabel,text:el.textContent}));
    return {layerId,layerName,canvas,camera:snapshot?.camera??null,currentLayerId:scene?.readingLayerId??null,
      nodes,relations,missing,roles,errors:[...errors]};
  },{viewId:view.id,layerId,layerName,expected,displays});
}
