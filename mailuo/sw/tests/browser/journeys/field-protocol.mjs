// Exercise negotiation with an older service. The real server still handles
// every request. Only the new-session response omits the optional capability.
export async function usePreviewProtocol(page){
  await page.route('**/api/sessions',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const response=await route.fetch();
    if(!response.ok())return route.fulfill({response});
    const snapshot=await response.json();
    if(snapshot.capabilities)delete snapshot.capabilities.directFieldIntent;
    await route.fulfill({response,json:snapshot});
  });
}
