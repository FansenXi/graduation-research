// Operate the visible menu in the same order a keyboard or pointer user would.
// The file panel may already be open after downloading a copy.
export async function chooseCommand(button,menu,command){
  const anchor=button(menu);
  if(await anchor.getAttribute('aria-expanded')!=='true')await anchor.click();
  await button(command).click();
}
