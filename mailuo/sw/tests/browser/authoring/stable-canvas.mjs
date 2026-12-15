import assert from 'node:assert/strict';

// Comparing the two screenshots alone misses a resize that is undone as the
// user closes a panel. Observe the visible viewport and its backing store.
export async function watchCanvas(page){
  const selector=page.locator('.spatial-canvas-host canvas:visible').first();
  const watch=await selector.evaluateHandle(target=>{
    const read=()=>{
      const {x,y,width,height}=target.getBoundingClientRect();
      return [x,y,width,height,target.width,target.height];
    };
    const initial=read(),changes=[];
    const attributes=new MutationObserver(list=>{
      for(const {attributeName,oldValue} of list){
        const value=target.getAttribute(attributeName);
        if(value!==oldValue)changes.push([attributeName,oldValue,value]);
      }
    });
    attributes.observe(target,{attributeFilter:['width','height'],attributeOldValue:true});
    const sizes=new ResizeObserver(()=>{
      const next=read();
      if(next.some((v,i)=>v!==initial[i]))changes.push(next);
    });
    sizes.observe(target);
    return {target,read,initial,changes,stop(){attributes.disconnect();sizes.disconnect();}};
  });
  async function verify(panel){
    const state=await selector.evaluate((element,w)=>({
      same:element===w.target,initial:w.initial,current:w.read(),changes:w.changes,
    }),watch);
    assert.equal(state.same,true,'侧栏操作不应更换画布');
    assert.deepEqual(state.current,state.initial,'画布的位置、可视范围和绘图缓冲区应保持不变');
    assert.deepEqual(state.changes,[],'操作中间不应改变画布尺寸');
    if(!panel)return;
    const box=await panel.evaluate(el=>{
      const {left,right}=el.getBoundingClientRect();
      return {left,right,screen:innerWidth,overflow:el.scrollWidth-el.clientWidth};
    });
    const [x,,width]=state.initial;
    assert.ok(box.left>=x+width-1&&box.right<=box.screen+1,'编辑工具应在画布右侧');
    assert.ok(box.overflow<=1,'操作栏不应横向溢出 '+box.overflow+' px');
  }
  return {verify,async finish(){
    try{await verify();}finally{
      await watch.evaluate(w=>w.stop());
      await watch.dispose();
    }
  }};
}
