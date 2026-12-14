// Compare the complete enabled projection and the independently observable
// marker centres inside the canvas. Searching can move the camera, so the
// current viewport can be a strict subset of the displayed layers.
export async function checkCanvasCount(page,total){
  await page.waitForFunction(expected=>{
    const text=document.querySelector('main .canvas-status-count')?.textContent?.trim()??'';
    const match=text.match(/^(\d+) 个可见节点(?: \/ 共 (\d+) 个)?$/);
    if(!match||+match[1]===0||+(match[2]??match[1])!==expected)return false;
    const frame=window.__spatialDebug?.diagnose();
    const surface=document.querySelector('main .spatial-canvas-host canvas');
    if(!surface||frame?.currentFrameSerial==null)return false;
    const nodes=frame.nodes.filter(node=>node.kind==='record'&&node.frame?.visible);
    if(nodes.length!==expected)return false;
    const {clientWidth:w,clientHeight:h}=surface;
    return nodes.filter(({screen:p})=>p?.inFront&&p.x>=0&&p.x<w&&p.y>=0&&p.y<h).length===+match[1];
  },total,{timeout:25000});
  return page.locator('main .canvas-status-count');
}
