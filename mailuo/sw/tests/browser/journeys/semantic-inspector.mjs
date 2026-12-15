import assert from 'node:assert/strict';

export function semanticInspector(page,button) {
  const badge=count=>page.getByRole('button',{name:new RegExp('查看 '+count+' 条语义')});
  const panel=page.getByRole('region',{name:'关系详情'});
  const meaning=name=>panel.locator('details').filter({has:page.locator('summary',{hasText:name})});
  const teaching=meaning('师生');
  const dialog=name=>page.getByRole('dialog',{name,exact:true});
  async function expand(item) {
    if(!await button('编辑语义',item).isVisible())await item.locator('summary').click();
    await button('编辑语义',item).waitFor();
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
