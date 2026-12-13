// From sw, after build: node tests/browser/manuscript-reader.mjs /tmp/newton-manuscript [original|wide|narrow]
import assert from 'node:assert/strict';
import {newtonCase,runReader} from './reader-journey.mjs';

const {errata}=newtonCase;
const formula='把 GK 改为 ½GK',manuscript='《原理》从手稿到初版',october='十月十八日的校改信';
const corrections='Paget 指出的四处勘误',paget='Paget（信中提及）';

await runReader(async({page,button,frames,step,point,press})=>{
  const record=page.getByRole('region',{name:'记录内容'});
  const lead=record.locator('.record-lead p');
  const view=page.getByRole('combobox',{name:'当前视图'}).locator('option:checked');
  const origin=await view.innerText();

  async function reading(key,name,layer=october){
    assert.equal(await view.innerText(),layer===october?manuscript:origin);
    assert.ok((await record.locator('.record-meta').innerText()).includes(layer),key+' 图层不符');
    assert.ok(await record.getByRole('heading',{name,level:2,exact:true}).isVisible(),key+' 详情没有跟随选择');
    assert.ok(frames[key].points.some(p=>p.selected&&p.inside&&p.title&&!p.clipped&&p.name===name),
      key+' 画布上看不到选中的材料');
  }

  // At smaller widths the diamond is visible before its title appears.
  const diamond=frames.overview.points.find(p=>p.inside&&p.opacity>0&&p.name===formula);
  assert.ok(diamond,'全景中看不到 GK 校改标记');
  await step('formula',['click','点小事件层的校改菱形',diamond.x,diamond.y],
    ()=>page.mouse.click(diamond.x,diamond.y));
  assert.equal(await button('详情').getAttribute('aria-expanded'),'true','第一次点菱形就应显示说明');
  await reading('formula',formula,'小事件');
  assert.match(await lead.innerText(),/哈雷指出的问题/);

  await step('manuscript',['click','从公式进入手稿视图中的校改信'],()=>
    record.getByRole('button',{name:'在「'+manuscript+'」中查看 · '+october,exact:true}).click());
  await reading('manuscript',formula);
  const letter=frames.manuscript.points.find(p=>p.inside&&p.title&&p.name===errata);
  assert.ok(letter,'看不到与公式相连的勘误信');
  await step('letter',['click','点勘误信的方块',letter.x,letter.y],()=>page.mouse.click(letter.x,letter.y));
  await reading('letter',errata);
  await press('expanded','展开说明','读到信中提到的 Paget');
  assert.equal(await button('收起说明').getAttribute('aria-expanded'),'true');
  assert.match(await lead.innerText(),/把 GK 改为 ½GK/);
  assert.match(await lead.innerText(),/Paget 停留期间指出数处勘误/);

  await point('corrections',corrections);
  await reading('corrections',corrections);
  assert.match(await lead.innerText(),/第 6、8、14、18 页/);
  assert.match(await lead.innerText(),/第三处源于抄本/);
  await point('paget',paget);
  await reading('paget',paget);
  assert.match(await lead.innerText(),/未说明其全名或身份/);

  for(const [prior,name,layer] of [['corrections',corrections],['expanded',errata],['manuscript',formula],['formula',formula,'小事件']]){
    const key='back-'+prior;
    await press(key,'返回上一视点','回到'+name);
    await reading(key,name,layer);
    assert.equal(frames[key].subject,frames[prior].subject,key+' 没有回到刚才的位置');
    if(prior==='expanded')assert.ok(await button('收起说明').isVisible(),'返回勘误信后应保留展开状态');
  }
});
