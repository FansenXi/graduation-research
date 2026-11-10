import fs from 'node:fs/promises';
import {FileBlob, PresentationFile} from 'file:///C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/@oai/artifact-tool/dist/artifact_tool.mjs';

const root='D:/Grad/轨迹博弈研究/batches/G007_mathematical_model_20261105';
const p=await PresentationFile.importPptx(await FileBlob.load(`${root}/backup/开题答辩_图解优化版.pptx`));
const inspection=await p.inspect({kind:'slide,textbox,notes',maxChars:1000000});
const records=inspection.ndjson.split('\n').filter(Boolean).map(s=>JSON.parse(s));

// Insert two slides after the existing method comparison; update the old page labels.
for (const record of records) {
  const expected=record.slideIndex+1;
  if (record.kind==='textbox' && record.slideIndex>=10 && record.position?.left>=1100 &&
      record.position?.top>=670 && record.text===String(expected).padStart(2,'0')) {
    p.resolve(record.id).text=String(expected+2).padStart(2,'0');
  }
}
p.resolve('sh/wjy9sry9').text='10—15';
p.resolve('sh/cnupgny5').text='16—20';
p.resolve('sh/76twva5c').text='21—23';

const first=p.slides.insert({after:p.slides.getItem(9),layout:'Blank'}).slide;
const second=p.slides.insert({after:first,layout:'Blank'}).slide;
const bg=await fs.readFile(`${root}/sources/template_background.png`);
const asArray=bg.buffer.slice(bg.byteOffset,bg.byteOffset+bg.byteLength);

function box(slide,text,left,top,width,height,size,color='#29252D',bold=false,align='left') {
  const shape=slide.shapes.add({geometry:'textbox',name:text.slice(0,35),position:{left,top,width,height},fill:'none',line:{style:'solid',fill:'none',width:0}});
  shape.text=text;
  shape.text.style={fontSize:size,typeface:'微软雅黑',color,bold,alignment:align};
  shape.text.insets=0;
  return shape;
}
function rule(slide,y) {
  slide.shapes.add({geometry:'rect',position:{left:76,top:y,width:1120,height:1.5},fill:'#C8B4CC',line:{style:'solid',fill:'none',width:0}});
}
function base(slide,title,page) {
  slide.images.add({blob:asArray,contentType:'image/png',alt:'清华大学答辩模板背景',fit:'contain',position:{left:0,top:0,width:1280,height:720}});
  box(slide,title,76,27,900,60,39,'#660066',true);
  box(slide,page,1150,676,60,22,16,'#77717D',false,'right');
}

base(first,'行人行为判断与响应预测','11');
box(first,'观察车辆与行人运动，更新行人响应类型的概率',76,137,1120,42,27,'#660066',true);
box(first,'bₜ₊₁(θ) ∝ bₜ(θ) pφ(oₜ₊₁ | Hₜ, uₜᵉ, θ)',122,197,1030,50,30);
box(first,'Hₜ：已有观测与车辆已执行动作     θ：行人的潜在响应类型',76,254,1120,35,22,'#504A53');
rule(first,312);
box(first,'根据可见车况，预测行人各类动作的概率',76,340,1120,42,27,'#660066',true);
box(first,'qφ*(a | h, θ) = p₀(a | h) exp[−Qφ(h, a, θ) / T] / Z',122,399,1050,50,28);
box(first,'p₀：行为先验     Qφ：学习得到的相对代价     T：概率分散程度',76,458,1120,35,22,'#504A53');
box(first,'Z 为归一化系数；候选行为包括等待、起步、继续、停步和转向。',76,504,1120,34,22,'#504A53');
rule(first,561);
box(first,'行人根据当时可见的车辆运动作出反应，车辆随后更新判断。',76,590,1120,50,24,'#660066',true);
first.speakerNotes.text='本页解释行人响应模型。Hₜ包含过去可用的观测和车辆已经执行的动作。θ是模型中用于区分行人反应方式的潜在类型，例如车辆减速时更可能等待或起步；bₜ(θ)是车辆当前对该类型的概率判断。新观测到来后，车辆按贝叶斯规则更新类型概率。第二个公式中a是行人候选动作，p₀是先验，Qφ是网络估计的相对代价，T是固定的正温度，Z是所有候选对应分子之和，用来使概率相加为1。较低代价获得较高概率。模拟时行人只读取已经发生且可见的车辆动作。该模型已完成数学定义及核心计算的程序检查，响应拟合和完整闭环测试仍需开展。';

base(second,'车辆动作的选择与执行','12');
box(second,'比较可执行候选的双方延误、舒适度与尾部风险',76,135,1120,43,27,'#660066',true);
box(second,'Uₜ* = arg min  E[ΔTₑ + ΣᵢΔTᵢ + λc C舒适] + λr CVaRα(L)',76,203,1120,48,27);
box(second,'U 属于当前可执行候选；ΔTₑ、ΔTᵢ 是车辆与行人的额外通行时间。',76,258,1120,35,22,'#504A53');
box(second,'CVaRα(L) 表示少数高损失结果的风险，λc、λr 控制各项权重。',76,300,1120,35,22,'#504A53');
rule(second,354);
box(second,'碰撞风险与车辆运动共同受约束',76,382,1120,42,27,'#660066',true);
box(second,'Pφ(预测时域内碰撞 | bₜ, U) ≤ εₜ',122,437,1030,45,29);
box(second,'同时检查道路边界、通行规则、车辆动力学及备份制动轨迹。',76,492,1120,35,22,'#504A53');
rule(second,554);
box(second,'执行一小段后重新观测、更新概率并求解；再比较策略学习的效果与耗时。',76,583,1120,58,24,'#660066',true);
second.speakerNotes.text='本页解释车辆怎样使用响应预测。候选U可以是保持速度、缓减速、停车或恢复通行。ΔTₑ和ΔTᵢ表示车辆与行人的额外通行时间；C舒适表示运动舒适度代价；CVaRα(L)关注少数高损失结果。λc和λr是权重。车辆在候选中比较期望代价与尾部风险，并检查整个预测时域内的模型碰撞概率是否低于阈值εₜ，同时检查道路、通行规则、动力学和备份轨迹。预测概率需要校准，安全效果以实际执行和评价结果检验。车辆执行短段后再观察、更新信念和规划。后续先校准行人响应，用求解器生成样本，再训练自车策略，比较在线决策效果和耗时。';

await (await PresentationFile.exportPptx(p)).save(`${root}/work/draft.pptx`);
for (const [idx,name] of [[10,'slide-11'],[11,'slide-12']]) {
  const preview=await p.slides.getItem(idx).export({format:'png',scale:1});
  await fs.writeFile(`${root}/qa/${name}.png`,Buffer.from(await preview.arrayBuffer()));
}
console.log('draft saved; slide count',p.slides.items.length);
