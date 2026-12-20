import assert from 'node:assert/strict';
import {gravity,printing,halley,letter,readingMap} from './linked.mjs';

export async function run(context){
  const {page,button,step,openProject}=context;
  const {count,selected,fullTitle,focus}=readingMap(context);
  const newton='艾萨克·牛顿',edition='《原理》1687 初版',errata='牛顿致哈雷：传递《原理》勘误';
  const comparison=page.getByRole('region',{name:'关联比较'});
  const time=page.getByRole('region',{name:'时间顺序'});
  const group=(parent,label)=>parent.locator('summary').filter({hasText:label});
  const locate=(parent,name)=>button('定位 '+name,parent);
  const checkMap=async()=>{
    await count(52);
    await fullTitle(halley,'selected');
  };
  await openProject('newton');
  await step('进入预览，点聚焦',async()=>{
    await button('预览').click();
    await button('返回编辑').waitFor();
    await button('聚焦').click();
    await count(3);
    await page.waitForTimeout(1100);
  });
  await step('从图上双击引力',()=>focus(gravity,10));
  await step('双击呈交与印刷决定',()=>focus(printing,6));
  await step('双击哈雷',()=>focus(halley,10));
  await step('展开全图，保留哈雷',async()=>{
    await button('全图').click();
    await selected(halley,52);
  });
  await step('选牛顿与哈雷比较，核对共同和各自独有的关联记录数',async()=>{
    await button('比较').click();
    await comparison.getByLabel('对比对象').fill('牛顿');
    await comparison.locator('.ob-choices button').filter({has:page.getByText(newton,{exact:true})}).click();
    for(const label of ['直接关联 5','共同关联 10','仅 埃德蒙·哈雷 关联 6','仅 艾萨克·牛顿 关联 10']){
      await group(comparison,label).waitFor();
    }
    await locate(comparison,edition).waitFor();
    await checkMap();
  });
  await step('展开直接关联，核对作者、推动付印者、印本及来源',async()=>{
    await group(comparison,'直接关联').click();
    const link=comparison.locator('.ob-link').filter({hasText:'《原理》的写作与付印'}).filter({visible:true});
    await link.waitFor();
    const text=await link.innerText();
    for(const label of ['作者 '+newton,'推动付印 '+halley,'印本 '+edition])assert.ok(text.includes(label),text);
    await link.getByRole('link',{name:/皇家学会：《原理》手稿与初版/}).waitFor();
    await checkMap();
  });
  await step('查看仅与哈雷关联的记录，核对报告信没有混入共同关联',async()=>{
    await group(comparison,'直接关联').click();
    assert.equal(await locate(comparison,letter).count(),0);
    await group(comparison,'仅 '+halley).click();
    await locate(comparison,letter).hover();
    await checkMap();
  });
  await step('收起比较，返回全图中的哈雷',async()=>{
    await button('返回记录',comparison).click();
    await selected(halley,52);
  });
  await step('查看哈雷关联记录的时间顺序，核对无日期记录仍可查阅',async()=>{
    await button('时间').click();
    await group(time,'日期未录').click();
    await locate(time,'Paget（信中提及）').hover();
    await checkMap();
  });
  await step('只看著作、书信与手稿，核对五月报告信、十月勘误和未换算的双年份',async()=>{
    await time.getByLabel('筛选图层').selectOption({label:'著作、书信与手稿'});
    const dated=time.locator('.ob-group').filter({has:group(page,'按记录时间')});
    const dates=await dated.locator('.ob-date').allTextContents();
    assert.ok(dates.includes('1686-05-22')&&dates.indexOf('1686-05-22')<dates.indexOf('1686-10-18'));
    const names=await dated.getByRole('button').allTextContents();
    assert.ok(names.findIndex(s=>s.includes(letter))>=0&&names.findIndex(s=>s.includes(letter))<names.findIndex(s=>s.includes(errata)));
    await time.getByText('1686/7-02-13',{exact:true}).waitFor();
    await checkMap();
  });
  await step('切换到整张图，核对与哈雷没有直接关联的牛顿书信也能看到',async()=>{
    await time.getByLabel('时间范围').selectOption({label:'整张图'});
    await locate(time,'牛顿与洛克的书信').hover();
    await checkMap();
  });
  await step('回到哈雷关联记录，悬停五月来信',async()=>{
    await time.getByLabel('时间范围').selectOption({label:'本条及直接关联'});
    await locate(time,letter).hover();
    await fullTitle(letter,'hovered');
    await checkMap();
  });
  await step('点击五月报告信，核对全图选中信件',async()=>{
    await locate(time,letter).click();
    await time.waitFor({state:'hidden'});
    await selected(letter,52);
  });
}
