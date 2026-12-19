import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step}=ctx,{center,heading,count}=readingMap(ctx);
  const phases=['码头停用','仓库移交','步道开放'];
  const dialog=page.getByRole('dialog',{name:'命名连线'});
  const pair=dialog.getByRole('group',{name:'连线方向'});
  const swap=button('交换起点和终点',pair);
  async function save(label){
    const w=await download(ctx,label);await button('关闭项目文件').click();return w;
  }
  function verify(w,n){
    const id=label=>w.records.find(r=>r.fields.name===label).id;
    const view=config(w);
    assert.equal(w.relations.length,n);assert.equal(view.relationDisplays.length,n);
    const types=w.schema.relationTypes.filter(t=>t.label==='先于');
    assert.equal(types.length,1);
    for(let i=0;i<n;i++){
      const source=id(phases[i]),target=id(phases[i+1]);
      const edge=w.relations.find(r=>r.roles.source?.[0]===source);
      assert.ok(edge,'起点应是'+phases[i]);
      assert.deepEqual(edge.roles,{source:[source],target:[target]});
      assert.equal(edge.typeId,types[0].id);
      assert.equal(edge.mailuoSemantics.items.length,1);
      assert.deepEqual(edge.mailuoSemantics.items[0].roles,edge.roles);
      const line=view.relationDisplays.find(d=>d.relationId===edge.id);
      assert.equal(line?.branches.length,2);
      for(const [role,record] of [['source',source],['target',target]]){
        const branch=line.branches.find(b=>b.role===role);
        assert.equal(branch.participantId,record);
        assert.equal(view.nodeDisplays.find(d=>d.id===branch.nodeDisplayId).entityId,record);
      }
    }
  }
  await step('从空白项目录入河岸改造中的三个事件',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const d=page.getByRole('dialog',{name:'添加大纲'});
    await d.getByLabel('大纲内容').fill(['河岸改造',...phases.map(t=>'  '+t)].join('\n'));
    await button('添加',d).click();await heading('河岸改造').waitFor();
    await button('适配视图').click();await count(4);
  });
  // A final screenshot cannot detect a transient type dialog. Count every
  // mount while the user connects endpoints and names the resulting link.
  await page.evaluate(()=>{
    window.typePrompts=0;
    new MutationObserver(changes=>{
      for(const change of changes)for(const node of change.addedNodes){
        if(node instanceof Element&&node.matches('dialog[aria-label="选择连线关系类型"]'))window.typePrompts++;
      }
    }).observe(document.body,{childList:true,subtree:true});
  });
  let saved;
  for(const i of [0,1]){
    const a=phases[i+1],b=phases[i];
    await step('已选「'+a+'」时点连线，再点「'+b+'」',async()=>{
      await settle(page);await page.mouse.click(...await center(a));
      await heading(a).waitFor();await button('连线').click();
      await page.getByText('起点：'+a,{exact:true}).waitFor();
      await page.mouse.click(...await center(b));
      await dialog.waitFor();assert.equal(await page.evaluate(()=>window.typePrompts),0);assert.deepEqual(await pair.locator('b').allTextContents(),[a,b]);
    });
    await step('交换起点与终点，'+(i?'复用':'新建')+'“先于”',async()=>{
      if(i)await dialog.getByLabel('连线名称').fill('先于');
      await swap.click();
      if(!i)await dialog.getByLabel('连线名称').fill('先于');
      if(i)await dialog.getByText(/将复用已有名称/).waitFor();
      assert.deepEqual(await pair.locator('b').allTextContents(),[b,a]);
    });
    await step('保存后核对两端的角色、语义、显示和节点身份',async()=>{
      await button('保存名称',dialog).click();await dialog.waitFor({state:'hidden'});
      await button('退出连线').click();await settle(page);
      saved=await save('阶段'+i);verify(saved,i+1);
    });
  }
  await step('撤销再重做，检查方向和显示身份',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const prior=await save('撤销');
    assert.equal(prior.relations.length,2);
    const last=prior.relations.find(r=>r.typeId.startsWith('relation.default.'));
    assert.equal(last.roles.source[0],prior.records.find(r=>r.fields.name===phases[2]).id);
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    const redo=await save('重做');verify(redo,2);
    assert.deepEqual(redo.relations,saved.relations);
    assert.deepEqual(config(redo).relationDisplays,config(saved).relationDisplays);
  });
  const rows=page.getByRole('list',{name:'可见关系与分支'}).getByRole('button');
  const search=page.getByRole('textbox',{name:'搜索知识对象'});
  const info=page.getByRole('region',{name:'关系详情'});
  await step('统一搜索找同名关系，两次连线只呈现两条结果',async()=>{
    await page.getByRole('tab',{name:'搜索',exact:true}).click();
    await search.fill('先于');
    await rows.first().waitFor();
    const names=await rows.allTextContents();
    assert.equal(names.length,2,JSON.stringify(names));
    for(let i=0;i<2;i++)assert.ok(names.some(n=>n.includes(phases[i]+' → '+phases[i+1])));
    assert.equal(await page.getByText('没有匹配的对象',{exact:true}).isVisible(),false);
    assert.equal(await page.getByRole('searchbox',{name:'按名称查找可见关系'}).count(),0);
  });
  await step('按参与者检索，记录与可见关系分别列出',async()=>{
    await search.fill(phases[0]);
    await page.getByRole('region',{name:'搜索结果'}).waitFor();
    assert.equal(await rows.count(),1);
    await button('查找可见关系').click();
    const filter=page.getByRole('searchbox',{name:'按名称查找可见关系'});
    assert.equal(await filter.inputValue(),phases[0]);
    await filter.press('Enter');await info.waitFor();
    assert.equal(await info.getByRole('region',{name:'当前关系线'}).count(),0,'a pair is selected as a whole');
    assert.equal(await button('移除此分支',info).count(),0);
    assert.equal(await info.locator('h2').first().innerText(),phases[0]+' → '+phases[1]);
    assert.deepEqual(await info.locator('.relation-participants dd button').allTextContents(),phases.slice(0,2));
  });
  await step('退出关系详情后返回搜索框，复用关键词并核对数据',async()=>{
    await info.press('Escape');
    await info.waitFor({state:'hidden'});
    assert.ok(await page.getByRole('searchbox',{name:'按名称查找可见关系'}).evaluate(el=>el===document.activeElement));
    await button('关闭可见关系查找').click();assert.equal(await search.inputValue(),phases[0]);
    assert.deepEqual((await save('统一查找后')).relations,saved.relations);
  });
}
