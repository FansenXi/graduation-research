import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {basename,join} from 'node:path';

const hash=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
export async function compareInProject({page,step,button,openProject,dir},example){
  const {file,first,other,layers,records,assertions,roles,route}=example;
  const copy=join(dir,basename(file));
  const input=await hash(file);
  await writeFile(copy,await readFile(file),{flag:'wx'});
  const body=page.getByRole('region',{name:'记录内容'});
  const compare=page.getByRole('region',{name:'关联比较'});
  const down=button('向下读');
  const wait=async()=>{
    await page.waitForTimeout(600);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
  };
  async function pick(name){
    const titles=page.locator('.spatial-label-text:visible').filter({hasText:name});
    await titles.first().waitFor();
    const boxes=await titles.evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().toJSON()));
    const top=boxes.sort((a,b)=>a.y-b.y)[0];
    await page.mouse.click(top.x+top.width/2,top.y+top.height/2);
    await page.mouse.move(5,5);await wait();
  }
  async function location(layer){
    assert.ok((await body.getByRole('heading',{level:2}).innerText()).includes(first));
    assert.ok((await body.locator('.record-meta').innerText()).includes(layer));
  }
  await openProject(copy,{read:true});
  await step('进入逐层展开，切到俯视',async()=>{
    if(!route)await button('预览').click();
    await button('逐层展开').waitFor();await wait();
    await button('俯视').click();await wait();
  });
  await step('首次点选「'+first+'」，核对可用路线',async()=>{
    await pick(first);await location(layers[0]);
    assert.equal(await down.isEnabled(),route);
  });
  await step('进入比较，核对跨层重复显示的记录只列一次',async()=>{
    await button('比较').click();
    const choices=compare.locator('.ob-choices button');
    assert.equal(await choices.count(),records-1);
    assert.ok((await choices.first().innerText()).includes(other));
  });
  await step('点图选择「'+other+'」，核对各项语义与角色',async()=>{
    await pick(other);
    assert.equal(await compare.locator('.ob-controls b').innerText(),first);
    assert.ok((await compare.locator('.ob-partner').innerText()).includes(other));
    const direct=compare.locator('summary').filter({hasText:'直接关联'});
    assert.equal(await direct.innerText(),'直接关联 '+assertions.length);
    const group=direct.locator('..');
    if(!await group.evaluate(el=>el.open))await direct.click();
    const text=await group.innerText();
    for(const label of [...assertions,...roles])assert.ok(text.includes(label),label+' missing: '+text);
  });
  await step('退出比较，确认原记录与原图层',async()=>{
    await button('返回记录',compare).click();
    await location(layers[0]);
    assert.equal(await down.isEnabled(),route);
  });
  if(route){
    await step('沿唯一的路线，读同一记录在下一层的显示',async()=>{
      await down.click();await wait();await location(layers[1]);
      assert.ok(await down.isDisabled());
    });
    await step('返回上层的原位置',async()=>{
      await button('返回上一视点').click();await wait();await location(layers[0]);
    });
  }else{
    await step('返回编辑，保留多语义关系',async()=>{
      await button('返回编辑').click();await wait();
      await page.getByRole('button',{name:/查看 3 条语义/}).waitFor();
    });
  }
  assert.equal(await hash(file),input);assert.equal(await hash(copy),input);
  await writeFile(join(dir,'case.json'),JSON.stringify({...example,file:basename(file),input,unchanged:true},null,2));
}
