// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs viewcycle /tmp/views 1440
import assert from 'node:assert/strict';
import {constants,copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {inspectLayer} from '../authoring/geometry.mjs';

export async function run({page,step,button,openProject,dir}){
  const originals=[];
  async function openCopy(path,title){
    const source=new URL('../../../../'+path,import.meta.url),copy=join(dir,title+'.mlproj');
    await copyFile(source,copy,constants.COPYFILE_EXCL);
    const bytes=await readFile(copy);
    originals.push({source,copy,bytes});
    await openProject(copy);
    return (await decodeProject(bytes)).workspace;
  }
  async function download(title){
    const file=join(dir,title+'.mlproj');
    const [result]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
    await result.saveAs(file);
    await button('关闭项目文件').click();
    return (await decodeProject(await readFile(file))).workspace;
  }
  async function home(edited){
    await step('返回首页，保留下载副本',async()=>{
      await button('返回工作区首页').click();
      const warning=page.getByRole('dialog',{name:'未保存的修改'});
      const next=button('新建项目');
      await warning.or(next).first().waitFor();
      assert.equal(await warning.isVisible(),edited,'仅内容与打开时不同才应提示未保存的修改');
      if(edited)await button('返回首页',warning).click();
      await button('新建项目').waitFor();
    });
  }
  async function history(action){
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor({timeout:30000});
  }

  const newton=await openCopy('案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj','三项科学发现');
  const view=page.getByRole('combobox',{name:'当前视图',exact:true});
  const switchTo=async(label,firstLayer)=>{
    await view.selectOption({label});
    await button('选择「'+firstLayer+'」').waitFor({timeout:30000});
    assert.equal(await view.inputValue(),newton.views.find(v=>v.label===label).id);
  };
  const changed=structuredClone(newton);
  changed.views[0].authoredDisplay.layers.find(l=>l.name==='小事件').visible=true;
  await step('在分类阅读视图显示小事件',async()=>{
    assert.equal(await view.inputValue(),newton.views[0].id);
    await button('显示「小事件」').click();
    await button('隐藏「小事件」').waitFor({timeout:30000});
  });
  await step('切到《原理》从手稿到初版，检查另一视图的目录',async()=>{
    await switchTo('《原理》从手稿到初版','开卷 · 牛顿时代的三个问题');
    assert.equal(await button('选择「小事件」').count(),0);
    assert.deepEqual(await download('切换后'),changed);
  });
  await step('在第二视图撤销第一视图的修改，当前视图保持不变',async()=>{
    await history('撤销');
    assert.equal(await view.inputValue(),newton.views[1].id);
    assert.deepEqual(await download('跨视图撤销'),newton);
  });
  await step('切换到从观测到出版，重做第一视图的修改',async()=>{
    await switchTo('从观测到出版','开卷导览');
    await history('重做');
    assert.equal(await view.inputValue(),newton.views[2].id);
    assert.deepEqual(await download('跨视图重做'),changed);
  });
  await step('回到分类阅读，确认小事件仍显示',async()=>{
    await switchTo('三项发现 · 分类阅读','科学发现');
    await button('隐藏「小事件」').waitFor();
  });
  await home(true);

  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const people=page.getByRole('region',{name:'「人物」的节点和关系'});
  const editPeople=async()=>{
    await button('「人物」的更多操作').click();
    await page.getByRole('menuitem',{name:'编辑名称和定义',exact:true}).click();
    assert.equal(await editor.getByRole('textbox',{name:'图层名称',exact:true}).inputValue(),'人物');
  };
  const add=button('添加关系显示',editor);
  const selectRelation=async(label,sender,recipient)=>{
    await editor.getByRole('combobox',{name:'引用已有关系'}).selectOption({label});
    for(const [role,name] of [sender,recipient]){
      const field=editor.getByRole('combobox',{name:new RegExp('^'+role+' · '+name)});
      await field.waitFor();
      assert.deepEqual(await field.locator('option:enabled').allTextContents(),['暂不显示','人物 · '+name],
        role+'只能绑定人物图层内的'+name);
      assert.equal(await field.locator('option:checked').innerText(),'人物 · '+name,
        role+'应自动绑定本层唯一显示');
    }
    assert.ok(await add.isEnabled());
  };
  const input=await openCopy('docs/acceptance/evidence/relation-reference-20261123/reference/valid-citation-input.mlproj','双层通信与引文');
  const display=w=>w.views[0].authoredDisplay;
  const peopleId=w=>display(w).layers.find(l=>l.name==='人物').id;
  const relation=w=>display(w).relationDisplays.find(d=>d.layerId===peopleId(w));
  let added,partial,role;
  await step('展开人物图层，确认甲乙丙均在，尚无关系显示',async()=>{
    await button('展开「人物」的内容').click();
    await people.getByText('节点 · 3').waitFor();
    await people.getByText('关系 · 0').waitFor();
    await editPeople();
  });
  await step('引用“通信别名”，将发件人甲与收件人乙绑定到人物层的节点',async()=>{
    await selectRelation('通信别名 · 甲 · 乙',['发件人','甲'],['收件人','乙']);
  });
  await step('添加关系显示，检查原通信层、来源与引文未变',async()=>{
    await add.click();
    await editor.getByText(/通信别名 · 2 条分支/).waitFor();
    await people.getByText('关系 · 1').waitFor();
    await button('关闭编辑面板').click();
    added=await download('引用通信');
    const expected=structuredClone(input),item=relation(added);
    assert.ok(item?.id);
    const branches=[['sender','甲'],['recipient','乙']].map(([role,name])=>{
      const participantId=input.records.find(r=>r.fields.name===name).id;
      const nodeDisplayId=display(input).nodeDisplays.find(d=>d.layerId===peopleId(input)&&d.entityId===participantId).id;
      const id=item.branches.find(b=>b.role===role)?.id;
      assert.ok(id);
      return {id,role,participantId,nodeDisplayId};
    });
    display(expected).relationDisplays.push({id:item.id,relationId:input.relations[0].id,layerId:peopleId(input),branches});
    assert.deepEqual(added,expected);
  });
  await step('在人物层适配视图，将甲乙和关系线完整放入画布',async()=>{
    await button('选择「人物」').click();
    await button('适配视图').click();
    await page.mouse.move(5,5);
  });
  await step('点击人物层的关系线，查看分支移除影响',async()=>{
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    const frame=await inspectLayer(page,added,'人物');
    const line=frame.relations[0];
    assert.equal(line.hits,2);
    const [a,b]=['甲','乙'].map(name=>frame.nodes.find(n=>n.name===name&&n.inside));
    assert.ok(a&&b);
    // In a top-down view the same letter may overlap its other display.
    const point=line.click??{x:(a.x*3+b.x)/4,y:(a.y*3+b.y)/4};
    await page.mouse.click(point.x,point.y);
    const scope=page.getByRole('region',{name:'当前关系线'});
    const choices=page.getByRole('region',{name:'选择关系线'});
    await scope.or(choices).waitFor();
    if(await choices.isVisible())await choices.getByRole('button',{name:/通信别名 · 人物 · 发件人/}).click();
    await scope.getByText('人物',{exact:true}).waitFor();
    role=await scope.getByText('发件人',{exact:true}).isVisible()?'sender':'recipient';
    await button('移除此分支').click();
    await page.getByText(/共享关系和出处保留/).waitFor();
  });
  const impact=page.getByRole('region',{name:'移除分支影响'});
  await step('先取消移除分支，下载核对两端的绑定未变',async()=>{
    await button('取消',impact).click();
    await impact.waitFor({state:'hidden'});
    assert.deepEqual(await download('取消移除分支'),added);
  });
  await step('确认只移除选中的分支，保留另一端和通信层原图',async()=>{
    await button('移除此分支').click();
    await button('确认移除分支',impact).click();
    await page.getByText('已移除此关系分支，可在图层编辑中撤销。',{exact:true}).waitFor();
    partial=structuredClone(added);
    relation(partial).branches=relation(added).branches.filter(b=>b.role!==role);
    assert.deepEqual(await download('移除一条分支'),partial);
  });
  for(const [action,expected] of [['撤销',added],['重做',partial]]){
    await step(action+'分支移除，核对完整项目',async()=>{
      await history(action);
      assert.deepEqual(await download(action+'分支移除'),expected);
    });
  }
  await step('从图层编辑器移除剩余关系显示，核对完整项目恢复为原始内容',async()=>{
    await editPeople();
    await editor.getByText(/通信别名 · 1 条分支/).waitFor();
    await button('移除显示',editor).click();
    await people.getByText('关系 · 0').waitFor();
    await button('关闭编辑面板').click();
    assert.deepEqual(await download('移除整处显示'),input);
  });
  for(const [action,expected] of [['撤销',partial],['重做',input]]){
    await step(action+'整处显示移除，核对完整项目',async()=>{
      await history(action);
      assert.deepEqual(await download(action+'整处显示移除'),expected);
    });
  }
  // Redo just restored the exact imported contents, as checked above.
  // The file tracker compares contents, independently of history depth.
  await home(false);
  const original=await openCopy('evidence/semantic-editor/semantic-demo.mlproj','三语义通信');
  await step('移除人物层的三语义显示，保留原关系',async()=>{
    await button('展开「人物」的内容').click();
    await editPeople();
    await editor.getByText(/通信、师生、共同研究 · 6 条分支/).waitFor();
    await button('移除显示',editor).click();
    await people.getByText('关系 · 0').waitFor();
    const expected=structuredClone(original);
    display(expected).relationDisplays=display(expected).relationDisplays.filter(d=>d.layerId!==peopleId(original));
    assert.deepEqual(await download('保留共享三语义'),expected);
  });
  await step('再次引用通信、师生、共同研究，绑定人物层的叶宁和陈冬',async()=>{
    await selectRelation('通信、师生、共同研究 · 叶宁 · 陈冬',['发信人','叶宁'],['收信人','陈冬']);
  });
  await step('添加三语义显示，确认各语义的角色和绑定完整恢复',async()=>{
    await add.click();
    await editor.getByRole('listitem').filter({hasText:'通信、师生、共同研究'}).or(editor.getByRole('alert')).first().waitFor();
    assert.deepEqual(await editor.getByRole('alert').allInnerTexts(),[]);
    const restored=await download('重新引用三语义');
    assert.deepEqual(restored.relations,original.relations);
    const bindings=w=>relation(w).branches.map(({id,...binding})=>binding);
    assert.deepEqual(bindings(restored),bindings(original));
  });
  for(const {source,copy,bytes} of originals){
    assert.deepEqual(await readFile(source),bytes);
    assert.deepEqual(await readFile(copy),bytes);
  }
}
