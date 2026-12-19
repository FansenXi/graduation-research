import assert from 'node:assert/strict';
import {runReader,newtonCase} from './reader-journey.mjs';
const prediction='1705 年预言彗星回归';
await runReader(async({page,button,point,press,step})=>{
  await point('selected',newtonCase.comet);
  await step('read',['click','读正文'],()=>button('读正文').click());
  const body=page.getByRole('region',{name:'记录内容'});
  assert.match(await body.innerText(),/导读：哈雷/);
  await press('compare','比较','比较正文');
  await point('paired',prediction);
  const cmp=page.getByRole('region',{name:'关联比较'});
  assert.ok(await cmp.locator('.ob-partner').isVisible());
  console.log('COMPARE_TEXT',JSON.stringify(await cmp.innerText()));
  if(process.env.EXPECT_BODY==='1'){
    assert.match(await cmp.innerText(),/导读：哈雷/);
    assert.match(await cmp.innerText(),/哈雷在《彗星天文学概要》中比较/);
  }
  await press('return','返回记录','返回原记录');
  assert.match(await body.innerText(),/导读：哈雷/);
});
