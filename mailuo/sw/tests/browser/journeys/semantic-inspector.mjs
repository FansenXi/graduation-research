import assert from 'node:assert/strict';

export function semanticInspector(page,button) {
  const badge=count=>page.getByRole('button',{name:new RegExp('查看 '+count+' 条判断')});
  const panel=page.getByRole('region',{name:'关系详情'});
  const meaning=name=>panel.locator('details').filter({has:page.locator('summary',{hasText:name})});
  const teaching=meaning('师生');
  const dialog=name=>page.getByRole('dialog',{name,exact:true});
  async function expand(item) {
    if(!await button('编辑判断',item).isVisible())await item.locator('summary').click();
    await button('编辑判断',item).waitFor();
  }
  async function checkTeaching(alias,teacher,student) {
    await expand(teaching);
    const text=await teaching.innerText();
    for(const label of [alias,'来往书信汇编'])assert.ok(text.includes(label),label+' 没有显示');
    assert.match(text,new RegExp('老师\\s*'+teacher));
    assert.match(text,new RegExp('学生\\s*'+student));
  }
  return {badge,panel,meaning,teaching,dialog,expand,checkTeaching};
}

// Captions can move off the line to avoid covering a participant.
// Point at the actual visible record title, regardless of its link labels.
export async function clickParticipant(page,name){
  const label=page.locator('.spatial-label[data-visible="true"] .spatial-label-text:visible').filter({hasText:name}).first();
  const rect=await label.boundingBox();
  assert.ok(rect,'画布上找不到 '+name);
  await page.mouse.click(rect.x+rect.width/2,rect.y+rect.height/2);
}
