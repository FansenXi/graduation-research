// A letter whose date is a separate field must also be findable by that date.
import assert from 'node:assert/strict';
import {newtonCase,runReader} from './reader-journey.mjs';

const {comet,sighting,errata,otherBook}=newtonCase;
await runReader(async({page,point,press,step,frames,down})=>{
  const compare=page.getByRole('region',{name:'关联比较'});
  const search=compare.getByRole('searchbox',{name:'对比对象'});
  const chosen=compare.locator('.ob-partner');
  const prediction='1705 年预言彗星回归',date='1686-10-18';
  await point('comet',comet);
  await press('read-comet','读正文','先打开详情，向下阅读时保持正文可见');
  await down('anchor',sighting);
  await press('compare','比较','将其他记录与实测作比较');
  const top=compare.locator('.ob-choices button').first();
  assert.equal(await top.locator('span').first().innerText(),prediction);
  await point('prediction',prediction);
  assert.ok((await chosen.innerText()).includes(prediction));
  await step('replace',['click','更换比较对象'],()=>chosen.click());
  await step('search',['keyboard','用勘误信日期搜索',date],async()=>{
    await search.click();
    await page.keyboard.type(date);
  });
  const result=compare.locator('.ob-choices button').filter({hasText:errata});
  assert.equal(await result.count(),1,'日期没有写在标题里的信件也应能通过日期字段找到');
  assert.ok((await result.innerText()).includes(date),'应当看得出为什么检索到这封信');
  await step('letter',['click','按日期找到勘误信'],()=>result.click());
  assert.ok((await chosen.innerText()).includes(errata));
  await point('book',otherBook);
  assert.ok((await chosen.innerText()).includes(otherBook));
  for(const key of ['prediction','replace','search','letter','book']){
    assert.equal(frames[key].subject,frames.anchor.subject);
    assert.deepEqual(frames[key].trail,frames.anchor.trail);
  }
  await press('exit','返回记录','保留原观测');
  assert.equal(frames.exit.subject,frames.anchor.subject);
});
