import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  const title='1758 年末再次观测到彗星',note='回归观测与预言需要分开核对。重新打开后从本节继续。';
  const otherTitle='1705 年预言彗星回归',otherNote='需要核实预言最初采用的计算方法。';
  const reader=page.getByRole('region',{name:'记录内容'});
  const writing=page.getByRole('dialog',{name:'主题写作'});
  const body=writing.getByLabel('主题笔记');
  const primary=page.getByRole('link',{name:/^打开项目/}).first();
  const current=()=>new URL(page.url()).searchParams.get('project-session');
  const save=async text=>{
    await body.fill(text);await button('保存笔记',writing).click();
    await writing.getByText('已存本机',{exact:true}).waitFor();
    await button('关闭',writing).click();
  };
  const start=async (name,text)=>{
    await button('层级').click();await page.getByLabel('搜索知识对象').fill(name);
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:new RegExp('^'+name)}).first().click();
    await button('转到编辑',reader).click();await button('写笔记').click();
    await save(text);
  };
  const home=async()=>{
    await button('返回工作区首页').click();
    const leave=button('返回首页');
    await leave.or(button('新建项目')).first().waitFor();
    if(await leave.isVisible())await leave.click();
    await primary.waitFor();
  };
  const check=async (id,name,text)=>{
    await button('继续写作',reader).waitFor({timeout:30000});
    assert.equal(current(),id);
    assert.ok((await reader.innerText()).includes(name));
    await button('继续写作',reader).click();assert.equal(await body.inputValue(),text);
  };
  await openProject('newton',{read:true});
  const first=current();assert.ok(first);
  await step('查找观测记录，转到编辑并保存笔记',()=>start(title,note));
  await step('回到首页，从最近项目重开同一会话',async()=>{
    await home();await primary.click();
    await page.locator('canvas:visible').first().waitFor({timeout:30000});
    await button('继续写作',reader).waitFor({timeout:30000});
  });
  await step('直接继续写作，核对原笔记',async()=>{
    await check(first,title,note);await button('关闭',writing).click();await home();
  });
  await openProject('newton',{read:true});
  const second=current();assert.ok(second&&first!==second);
  await step('同文件另开，编辑另一章后回到首页',async()=>{
    await start(otherTitle,otherNote);await home();
    assert.ok((await primary.getAttribute('href')).includes(second));
  });
  const session=id=>page.locator('.project-row__open[href*="'+id+'"]');
  const stamp=page.locator('.project-priority-session .project-session-meta').first();
  let confirmed;
  const addition=note+'补上观测记录的来源。';
  await step('回到先创建的会话继续编辑，原稿与续稿都可直达',async()=>{
    await session(first).click();await check(first,title,note);
    await save(addition);await home();
    assert.ok((await primary.getAttribute('href')).includes(first));
    await page.getByText(/本机上次编辑/).first().waitFor();
    await session(second).waitFor();
    confirmed=await stamp.innerText();
    assert.match(confirmed,/\d{4}\D+\d{1,2}\D+\d{1,2}.*\d{2}:\d{2}:\d{2}.*修订/);
    assert.doesNotMatch(confirmed,/创建于/);
  });
  await step('再打开另一会话核对，不改写上次编辑的稿件',async()=>{
    await session(second).click();await check(second,otherTitle,otherNote);
    await button('关闭',writing).click();await home();
    assert.ok((await primary.getAttribute('href')).includes(first));
    assert.equal(await stamp.innerText(),confirmed,'只读重开不刷新上次编辑时间');
    await primary.click();await check(first,title,addition);
  });
}
