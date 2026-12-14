import assert from 'node:assert/strict';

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
      const visual=await control.evaluate(el=>{
        const r=el.getBoundingClientRect(),style=getComputedStyle(el);
        return {visible:el.checkVisibility({opacityProperty:true,visibilityProperty:true}),
          centered:el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)),
          gradient:style.backgroundImage,underline:style.boxShadow};
      });
      assert.ok(visual.visible&&visual.centered&&visual.underline!=='none'&&visual.gradient!=='none',JSON.stringify(visual));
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
