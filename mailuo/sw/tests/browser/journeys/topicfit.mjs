import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {settle,config,download} from '../authoring/files.mjs';
import {titles} from './readingdensity.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {readingMap} from './linked.mjs';

// Fresh outlines with different depths and different degrees of branching.
// None of these subjects or placements comes from a sample project.
const subjects=[
  ['河道调查',
    '  现场测量','    东岸泵站维修记录','      抄录运行小时数','    西岸旧码头','      标注水面泡沫','      拍摄岸线全景','    上游水库',
    '  居民访谈','    录音整理','      转写张师傅的口述','      校对桥北地名','    核实取水时间','      对照值班表',
    '  实验结果','    春季采样','      记录溶解氧和温度','    秋季补测',
    '  出版','    描绘沿岸变迁','      标出旧城界','        核对石碑落款','    注明数据来源'],
  ['展览分工',
    '  采借','    进馆清点','      借展单据','        签收人','        保险期限','      交接照片','    确认运输方案',
    '  展场','    走廊灯箱','      调整投影角度','    入口海报','      核对参展人姓名','    观众路线','      轮椅通道净宽',
    '  讲解','    预约外语讲解','    排演与录音','      第一展厅','        互动模型','          补充备用电池'],
  ['课程准备',
    '  场地','    确认投影机','    黑板','    桌椅','    饮水','    备用教室',
    '  教案','    周一导读','    周二测量','    周三采集','    周四研讨','    周五总结',
    '  分组','    叶片照片','    采样方格','    花粉笔记','    标记树种',
    '  课后','    收取练习册','    更新评分表','    收回器材','    归还钥匙']
];
export async function run(ctx){
  const {page,button,step,dir,width}=ctx,{count,center,heading}=readingMap(ctx);
  for(const [i,lines] of subjects.entries()){
    const root=lines[0];
    let original,first;
    const read=async name=>{
      await page.mouse.move(9,114);await settle(page);
      const labels=await titles(page);
      const layer=await inspectLayer(page,original,config(original).layers[0].name);
      const nodes=layer.nodes;
      await writeFile(join(dir,root+name+'.json'),JSON.stringify({layers:[layer],labels},null,2));
      const readable=labels.filter(l=>l.complete).length;
      const minimum=width===1024?Math.ceil(lines.length*.9):lines.length;
      assert.ok(readable>=minimum,root+name+' '+readable+'/'+lines.length);
      assert.equal(nodes.length,lines.length);
      assert.ok(nodes.every(n=>n.inside));
      const subject=labels.find(l=>l.title===root);
      assert.ok(subject?.complete);
      assert.equal(subject.lines,1);
      for(const [i,a] of labels.entries())for(const b of labels.slice(i+1)){
        assert.ok(a.x>=b.x+b.width-1||b.x>=a.x+a.width-1||a.y>=b.y+b.height-1||b.y>=a.y+a.height-1,
          a.title+' / '+b.title);
      }
      return layer;
    };
    await step('从首页新建「'+root+'」，按大纲建图',async()=>{
      if(i){
        await button('返回工作区首页').click();const leave=button('返回首页');
        await leave.or(button('新建项目')).first().waitFor();if(await leave.isVisible())await leave.click();
      }
      await button('新建项目').click();await button('从大纲建图').click();
      const dialog=page.getByRole('dialog',{name:'添加大纲'});
      await dialog.getByLabel('大纲内容').fill(lines.join('\n'));
      await button('添加',dialog).click();await dialog.waitFor({state:'hidden'});
      await settle(page);
      original=await download(ctx,root+'原稿');
    });
    await step('适配「'+root+'」，核对可见标记与完整标题',async()=>{
      await button('适配视图').click();await count(lines.length);
      first=await read('总览');
    });
    await step('单击中心主题旁的分支，检查视觉主次与位置',async()=>{
      const arm=lines[1].trim();
      await page.mouse.click(...await center(arm));await heading(arm).waitFor();
      const after=await read('选中');
      for(const n of first.nodes){
        const next=after.nodes.find(x=>x.renderId===n.renderId);
        assert.ok(Math.hypot(n.x-next.x,n.y-next.y)<2,n.name);
      }
      assert.deepEqual(await download(ctx,root+'复查'),original);
    });
  }
}
