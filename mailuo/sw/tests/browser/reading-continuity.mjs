// From sw, after build: node tests/browser/reading-continuity.mjs /tmp/newton-continuity [wide|narrow]
// Revisit a first reader's route. The home page is the only URL opened.
import assert from 'node:assert/strict';
import {runReader,newtonCase,comparePositions} from './reader-journey.mjs';

const {comet,sighting,halley,errata,edition,otherBook,newton}=newtonCase;
const prediction='1705 年预言彗星回归',publication='从观测到出版',printing='《原理》：写作与付印';
const participants=[['写信人',newton],['收信人',halley],['信中提及','Paget（信中提及）'],['讨论著作',edition],['书信',errata]];
const observatory='格林尼治：观测与星表',catalogue='整理并出版三卷本';
const contributors=[['观测者','约翰·弗拉姆斯蒂德'],['整理者','约瑟夫·克罗斯思韦特'],['出版者','玛格丽特·弗拉姆斯蒂德'],['三卷本','《英国天体史》1725 版']];

await runReader(async({page,button,frames,step,point,press,down})=>{
  const view=page.getByRole('combobox',{name:'当前视图'});
  const record=page.getByRole('region',{name:'记录内容'});
  const selectedTitle=record.getByRole('heading',{level:2});
  const currentView=()=>view.locator('option:checked').innerText();
  const origin=await currentView();

  // Native popups live outside the page. Use keyboard choice, as the reader did.
  async function choose(key,title,control,keys){
    await step(key,['keyboard',title,...keys,'Enter'],async()=>{
      await control.click();
      for(const k of [...keys,'Enter'])await page.keyboard.press(k);
    });
  }
  await point('comet',comet);
  assert.equal(await button('详情').getAttribute('aria-expanded'),'false','单击只选中，不自动展开侧栏');
  await press('read-comet','读正文','打开预言正文，保留详情随阅读更新');
  const target=button('向下读').getByText(sighting,{exact:true});
  frames.comet.destinationVisible=await target.isVisible()&&await target.evaluate(el=>el.scrollWidth<=el.clientWidth+1);
  await step('preview',['hover','辨认观测年份和落点'],()=>button('向下读').hover());
  await down('sighting',sighting);
  assert.equal(await button('详情').getAttribute('aria-expanded'),'true','已展开的正文应随阅读更新');
  assert.match(await record.innerText(),/1758 年 12 月 25 日/);
  await point('prediction',prediction);
  assert.match(await record.innerText(),/1531、1607、1682/);
  await press('compare','比较','对照预言和观测');
  const picker=page.getByRole('searchbox',{name:'对比对象'});
  await step('comparison',['keyboard','按年份找观测并确认','1758','Enter'],async()=>{
    await picker.click();await page.keyboard.type('1758');await page.keyboard.press('Enter');
  });
  const observation=page.getByRole('region',{name:'关联比较'});
  const evidence=observation.locator('.ob-row').filter({hasText:otherBook}).locator('.ob-evidence');
  await step('sources',['click','展开《彗星概要》的关联与来源'],()=>evidence.locator('summary').first().click());
  const content=observation.locator('.ob-content');
  await step('scroll',['wheel','向下读完两条关联及各自的出处',397],async()=>{
    await content.hover();
    await page.mouse.wheel(0,397);
  });
  frames.scroll.description=await evidence.innerText();
  frames.scroll.sources=await evidence.getByRole('link').evaluateAll(links=>links.map(a=>({href:a.href,name:a.innerText})));
  const secondSource=evidence.locator('.ob-link').filter({hasText:'载于《彗星概要》'}).getByRole('button',{name:'来源 2',exact:true});
  if(await secondSource.isVisible()){
    await step('reference',['click','点出处编号，定位到史密森尼图书馆的英译本'],()=>secondSource.click());
    assert.match(await evidence.locator('a:focus').innerText(),/史密森尼/);
  }

  await press('close-comparison','返回记录','保留预言记录，结束对比');
  await point('halley',halley);
  await step('letter',['click','从哈雷的著作与手稿进入勘误信'],()=>
    record.getByRole('button',{name:'前往 著作、书信与手稿 · '+errata}).click());
  await press('full','展开说明','读到信中关于参与角色的提示');
  assert.match(await record.innerText(),/从观测到出版/);
  assert.match(await record.innerText(),/½GK/);

  async function checkLetter(key){
    const frame=frames[key];
    assert.equal(await currentView(),publication);
    assert.ok(await button('进入编辑').isVisible(),'切换视图后离开了文件阅读模式');
    assert.ok((await selectedTitle.innerText()).includes(errata));
    assert.ok((await record.locator('.record-meta').innerText()).includes(printing),'打开的是另一层的副本');
    assert.equal(await button('聚焦').getAttribute('aria-pressed'),'true');
    assert.equal(frame.points.length,6,key+' 必须只有勘误信的直接邻域');
    assert.ok(frame.points.some(p=>p.selected&&p.title&&p.inside&&!p.clipped&&p.name.includes(errata)),key+' 看不到选中信件');
    frame.roles=await page.locator('button[data-authored-edge-label]:visible').allInnerTexts();
    for(const [role] of participants){
      assert.ok(frame.roles.includes(role),key+' 未显示'+role);
    }
  }
  const relation=page.getByRole('region',{name:'关系详情'});
  async function checkParticipants(heading='传递《原理》校改与勘误',pairs=participants){
    assert.ok(await relation.getByRole('heading',{name:heading,exact:true}).isVisible());
    assert.ok(!await page.getByRole('tab',{name:'编辑',exact:true}).isVisible(),'阅读关系时仍显示编辑选项卡');
    if(pairs===participants){
      const type=relation.locator('.relation-participants > div').filter({has:page.getByText('类型',{exact:true})});
      assert.equal(await type.locator('dd').innerText(),'关于《原理》的通信');
    }
    for(const [role,title] of pairs){
      const row=relation.locator('.relation-participants > div').filter({has:page.getByText(role,{exact:true})});
      assert.ok(await row.getByRole('button',{name:title,exact:true}).isVisible(),role+' 对应 '+title);
    }
  }

  await choose('switch',publication,view,['End']);
  await checkLetter('switch');
  await press('view-hierarchy','层级','在新视图打开目录，检查它是否影响原来的阅读布局');
  assert.equal(await button('层级').getAttribute('aria-expanded'),'true');
  await press('return','返回上一视点','回到分类阅读的同一封信');
  assert.equal(await currentView(),origin);
  assert.equal(await button('层级').getAttribute('aria-expanded'),'false','跨视图返回须恢复原视图的面板布局');
  assert.equal(frames.return.subject,frames.full.subject);
  assert.deepEqual(frames.return.trail,frames.full.trail);
  assert.equal(frames.return.mode,frames.full.mode);
  comparePositions(frames.full,frames.return);
  assert.ok((await selectedTitle.innerText()).includes(errata));
  assert.ok(await button('收起说明').isVisible(),'返回后应当保留说明展开状态');
  await step('shortcut',['click','从勘误信直接查看参与角色'],()=>
    record.getByRole('button',{name:/从观测到出版.*《原理》：写作与付印/}).click());
  await checkLetter('shortcut');
  await press('role','书信','点击画布的书信角色，核对作者、收件人、信中人物和著作');
  await checkParticipants();
  await step('recipient',['click','查看收信人哈雷在《原理》图层的记录'],()=>
    relation.getByRole('button',{name:halley,exact:true}).click());
  assert.ok(!await relation.isVisible());
  assert.ok((await selectedTitle.innerText()).includes(halley));
  assert.ok((await record.locator('.record-meta').innerText()).includes(printing));
  assert.ok(frames.recipient.points.some(p=>p.selected&&p.title&&p.inside&&p.name.includes(halley)));
  await press('back-recipient','返回上一视点','从收信人回到刚读过的勘误信');
  await checkLetter('back-recipient');
  assert.equal(frames['back-recipient'].subject,frames.shortcut.subject);

  await press('hierarchy','层级','展开阅读目录');
  await press('layer','展开「'+printing+'」的内容','查看《原理》的材料');
  const directory=layer=>page.getByRole('region',{name:'「'+layer+'」的节点和关系'});
  async function fromList(key,layer,title){
    await step(key,['click','单击'+layer+'中的'+title],()=>directory(layer).getByRole('button',{name:title,exact:true}).click());
    assert.ok((await selectedTitle.innerText()).includes(title));
    assert.ok((await record.locator('.record-meta').innerText()).includes(layer));
    assert.ok(await button('进入编辑').isVisible());
  }
  await fromList('edition',printing,edition);
  await fromList('back-letter',printing,errata);
  await checkLetter('back-letter');
  await press('intro-layer','展开「开卷导览」的内容','同一封信在另一个图层的显示');
  await fromList('intro-letter','开卷导览',errata);
  await fromList('printing-letter',printing,errata);
  assert.notEqual(frames['intro-letter'].subject,frames['printing-letter'].subject);
  assert.equal(frames['printing-letter'].subject,frames.shortcut.subject);
  await step('correspondence',['click','从目录打开与勘误有关的通信'],()=>
    directory(printing).getByRole('button',{name:/传递《原理》校改与勘误/}).click());
  await checkParticipants();
  await press('after-relation','返回上一视点','查看关系后从顶部返回');
  assert.ok(!await relation.isVisible());
  assert.ok(await button('进入编辑').isVisible());
  assert.equal(frames['after-relation'].subject,frames['intro-letter'].subject);

  // None of the four contributors is part of the correspondence on screen.
  await press('observatory','展开「'+observatory+'」的内容','浏览另一层的关系目录');
  await step('catalogue',['click','直接读三卷本的四个参与角色'],()=>
    directory(observatory).getByRole('button',{name:catalogue,exact:true}).click());
  await checkParticipants(catalogue,contributors);
  const visibleRoles=await page.locator('[data-authored-edge-label]:visible').allInnerTexts();
  assert.deepEqual(visibleRoles.sort(),contributors.map(([role])=>role).sort(),'聚焦选定关系时只应展示它的角色');
  assert.ok((await relation.getByRole('region',{name:'当前关系线'}).innerText()).includes(observatory));
  assert.ok(frames.catalogue.points.some(p=>p.selected&&p.inside&&contributors.some(([,title])=>p.name.includes(title))));
  await press('back-catalogue','返回上一视点','回到开卷导览里的同一封信');
  assert.equal(frames['back-catalogue'].subject,frames['intro-letter'].subject);
  assert.ok(!await relation.isVisible());

  // Check these after capturing the view handoff, so a visual regression earlier
  // in the route doesn't hide what happened to the letter.
  assert.ok(frames.comet.destinationVisible,'点向下读之前看不到 1758 年的目标名称');
  assert.equal(frames.sighting.selection,sighting);
  assert.ok(frames.preview.points.some(p=>p.name===sighting&&p.style?.hovered==='true'&&!p.clipped));
  assert.match(frames.scroll.description,/记载了比较和预测/);
  assert.match(frames.scroll.description,/1758 年末再次观测到彗星的记载相对照/);
  const sources=frames.scroll.sources;
  assert.equal(sources.length,3,'同一本书的记录和关联应共用三条来源');
  assert.equal(new Set(sources.map(s=>s.href)).size,3);
  for(const term of ['大学','史密森尼','NASA'])assert.ok(sources.some(s=>s.name.includes(term)),term);
  assert.ok(frames.reference,'载于《彗星概要》的第二条引注必须可点');
});
