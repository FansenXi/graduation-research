import assert from 'node:assert/strict';

// A busy marker must actually paint inside the control. Sample the lower
// edge away from the border and the caption. A cursor or ARIA state alone
// is insufficient for the keyboard route.
export async function expectBusyAction(control){
  const png=await control.screenshot({animations:'disabled',scale:'css'});
  const visual=await control.evaluate(async(el,data)=>{
    const rect=el.getBoundingClientRect();
    const bitmap=await createImageBitmap(new Blob([Uint8Array.from(data)],{type:'image/png'}));
    const {width,height}=bitmap;
    const canvas=document.createElement('canvas');
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(bitmap,0,0);bitmap.close();
    const pixels=ctx.getImageData(0,0,width,height).data;
    const light=(x,y)=>{
      const i=4*(width*y+x);
      return .2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2];
    };
    let stripe=0;
    for(let y=height-5;y<height-1;y++){
      let run=0;
      for(let x=3;x<width-3;x++){
        run=Math.abs(light(x,y)-light(x,y-2))>40?run+1:0;
        stripe=Math.max(stripe,run);
      }
    }
    return {stripe,width,height,busy:el.matches('button[data-edit-pending][aria-busy="true"]'),
      visible:el.checkVisibility({opacityProperty:true,visibilityProperty:true}),
      centered:el.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2))};
  },Array.from(png));
  assert.ok(visual.visible&&visual.centered&&visual.busy&&visual.stripe>=visual.width/2,JSON.stringify(visual));
}

// Observe the visible control while the browser still owns the request.
// Repeated input must never issue a second write. Verify
// success with the normal service response and the subsequent project download.
export async function holdEdit(ctx,{stepName,endpoint,control,action,repeat,fail}){
  const {page,step}=ctx;
  const pattern='**/'+endpoint,release=Promise.withResolvers();
  const calls=[];
  const capture=req=>{if(req.url().endsWith('/'+endpoint))calls.push(req);};
  page.on('request',capture);
  let handled;
  const handler=route=>handled=release.promise.then(()=>fail?
    route.fulfill({status:400,json:{error:fail}}):route.continue());
  await page.route(pattern,handler,{times:1});
  try{
    await step(stepName,async()=>{
      await Promise.all([page.waitForRequest(pattern),action()]);
      const marked=page.locator('button[data-edit-pending][aria-busy="true"]');
      await marked.waitFor({timeout:5000});
      assert.equal(await marked.count(),1);
      assert.equal(await control.getAttribute('aria-busy'),'true');
      await expectBusyAction(control);
      await repeat();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      assert.equal(calls.length,1);
      assert.equal(await control.getAttribute('aria-busy'),'true');
    });
    const result=page.waitForResponse(r=>r.request()===calls[0]);
    release.resolve();
    assert.equal((await result).status(),fail?400:200);
    await page.locator('button[data-edit-pending]').waitFor({state:'hidden'});
    assert.equal(calls.length,1);
    return calls[0].postDataJSON();
  }finally{
    release.resolve();
    await handled;page.off('request',capture);await page.unroute(pattern,handler);
  }
}
