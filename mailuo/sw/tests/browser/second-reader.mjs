// From sw after building: node tests/browser/second-reader.mjs /tmp/newton-revisit [wide|narrow]
// Replay the second reader's choices. The file picker on the home page is the only entry.
import assert from 'node:assert/strict';
import {newtonCase,runReader} from './reader-journey.mjs';

const {comet,sighting,halley,otherBook,errata}=newtonCase;
const prediction='1705 年预言彗星回归',publication='从观测到出版',intro='开卷导览';
const printing='《原理》：写作与付印',manuscript='《原理》从手稿到初版',october='十月十八日的校改信';
const corrections='Paget 指出的四处勘误',paget='Paget（信中提及）',formula='把 GK 改为 ½GK';

await runReader(async({page,button,step,point,press,down,frames})=>{
  const record=page.getByRole('region',{name:'记录内容'});
  const comparison=page.getByRole('region',{name:'关联比较'});
  const view=page.getByRole('combobox',{name:'当前视图'}).locator('option:checked');
  const route=(layer,name)=>record.getByRole('button',{name:'前往 '+layer+' · '+name,exact:true});
  const location=(key,view,layer)=>step(key,['click','换到同一记录的另一处显示',view,layer],()=>
    record.getByRole('button',{name:'在「'+view+'」中查看 · '+layer,exact:true}).click());
  async function reading(key,name,layer){
    assert.ok(await record.isVisible(),key+' 未打开正文');
    assert.ok((await record.getByRole('heading',{level:2}).innerText()).includes(name),key+' 正文没有跟随选择');
    if(layer)assert.ok((await record.locator('.record-meta').innerText()).includes(layer),key+' 定位到错误图层');
    assert.ok(frames[key].points.some(p=>p.selected&&p.inside&&p.title&&p.name.includes(name)),key+' 画布上看不到当前材料');
  }

  await point('comet',comet);
  assert.equal(await button('详情').getAttribute('aria-expanded'),'false','首次点标题应保留收起的详情栏');
  await press('open-comet','读正文','打开所选记录的正文');
  assert.equal(await button('详情').getAttribute('aria-expanded'),'true');
  await reading('comet',comet);
  await down('sighting',sighting);
  await reading('sighting',sighting);
  assert.match(await record.innerText(),/1758 年 12 月 25 日/);
  await press('compare','比较','以 1758 年的观测为起点');
  await point('pair',prediction);
  assert.equal(frames.pair.subject,frames.sighting.subject,'选择对照对象不应替换原来的观测');
  assert.deepEqual(frames.pair.trail,frames.sighting.trail);
  assert.ok(await comparison.isVisible(),'点画布上的预言退出了比较');
  assert.ok(await comparison.locator('.ob-partner').getByText(prediction,{exact:true}).isVisible(),'画布点选的预言未成为第二个对象');
  const common=comparison.locator('details').filter({has:page.locator('summary').filter({hasText:'共同关联'})});
  assert.ok(await common.getByRole('button',{name:'定位 '+otherBook,exact:true}).isVisible(),'两条记录的共同关联缺少《彗星概要》');
  await press('resume','返回记录','退出比较后继续读 1758 年的观测');
  await reading('resume',sighting);

  await point('prediction',prediction);
  await reading('prediction',prediction);
  assert.match(await record.innerText(),/1531、1607、1682/);
  const book=route('著作、书信与手稿',otherBook);
  for(const [destination,caption] of [[route('人物',halley),'哈雷提出预言'],[book,'载于《彗星概要》']]){
    assert.ok(await destination.getByText(caption,{exact:true}).isVisible(),'没有展示跨层关系名 '+caption);
  }
  await step('book',['click','从预言找到著作出处'],()=>book.click());
  await reading('book',otherBook);
  await location('publication',publication,intro);
  await reading('publication',otherBook,intro);
  assert.equal(await view.innerText(),publication);
  const selected=page.locator('.spatial-label[data-selected="true"]:visible');
  assert.equal((await selected.innerText()).match(/1705/g)?.length,1,'选中书名后重复显示了年份');

  await point('intro-halley',halley);
  await reading('intro-halley',halley,intro);
  await step('printing-halley',['click','在写作与付印中查看哈雷'],()=>route(printing,halley).click());
  await reading('printing-halley',halley,printing);
  assert.notEqual(frames['printing-halley'].subject,frames['intro-halley'].subject);
  await point('letter',errata);
  await reading('letter',errata,printing);
  await press('full','展开说明','核对哈雷与 Paget 提到的勘误');
  assert.match(await record.innerText(),/Paget/);
  await location('october',manuscript,october);
  assert.equal(await view.innerText(),manuscript);
  await reading('october',errata,october);
  await point('corrections',corrections);
  await reading('corrections',corrections,october);
  await press('all-paget','全图','在手稿视图显示全部材料');
  await point('paget',paget);
  await reading('paget',paget,october);

  const history=page.locator('details').filter({has:page.locator('summary').filter({hasText:/^来路/})});
  await step('history',['click','核对同名人物和信件的位置'],()=>history.locator('summary').click());
  const visit=(name,view,layer)=>history.getByRole('button').filter({hasText:name}).filter({hasText:view}).filter({hasText:layer});
  for(const [name,destination,layer] of [[halley,publication,intro],[halley,publication,printing],
    [errata,publication,printing],[errata,manuscript,october]]){
    assert.equal(await visit(name,destination,layer).count(),1,'来路无法区分 '+name+' · '+destination+' · '+layer);
  }
  // Select by the visible title and location, never by the order of visits.
  await step('return-letter',['click','回到校改信图层的勘误信'],()=>visit(errata,manuscript,october).click());
  await reading('return-letter',errata,october);
  assert.equal(frames['return-letter'].subject,frames.october.subject);
  await point('formula',formula);
  await reading('formula',formula,october);
  assert.match(await record.innerText(),/哈雷指出的问题/);
});
