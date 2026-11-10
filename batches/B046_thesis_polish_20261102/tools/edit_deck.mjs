import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FileBlob, PresentationFile } from '@oai/artifact-tool';

const batch='D:/Grad/轨迹博弈研究/batches/B046_thesis_polish_20261102';
const source=`${batch}/backup/documents/开题答辩_图解优化版.pptx`;
const p=await PresentationFile.importPptx(await FileBlob.load(source));
const changes=[
 [0,'2026年10月','2026年11月'],
 [5,'从真实案例提炼道路关系、共享空间与动作时序，建立参数化场景。','先验证单车与单行人，再扩展场景与参与者。'],
 [5,'比较规则、显式博弈和学习式方法，持续更新对方行为估计。','根据有限观测更新信念，比较候选行动下的对方响应。'],
 [10,'类别、几何与时间','位置、速度与历史'],
 [10,'开源驾驶模型','信念与目标'],
 [10,'生成名义计划','行为判断与私有目标'],
 [10,'候选生成','候选响应'],
 [10,'保持、减速与等待','候选下的对方运动'],
 [10,'多目标响应预测','行动评估'],
 [10,'类型、历史与候选','进度、等待与风险'],
 [10,'轨迹选择','延迟与运动'],
 [10,'运动约束与风险\n任务进度','行动延迟生效\n生成持续运动'],
 [10,'计划跟踪\n超时与应急','计划跟踪\n世界反馈'],
 [10,'车、人、非机动车独立决策','先验证单车与行人'],
 [10,'内部比较候选响应，执行后再观察对方的实际变化','统一时钟组织观测、决策、控制与反馈'],
 [11,'优先核查 SimLingo 的权重、原任务能力、轨迹接口与运行成本','在更多场景测量原模型表现与运行成本'],
 [12,'P0 二维博弈推演','P0 单车单行人闭环'],
 [12,'独立参与者与固定步长\n候选、响应与执行日志','观测、信念、行动与运动\n固定步长与执行记录'],
 [12,'动作生效、时序和信息来源\n低冲突、等待与让行用例','行为案例、时间与信息权限\n行动生效与控制反馈'],
 [12,'开源模型与各类参与者\n会车、车人、车骑与混合交通','CARLA物理执行与任务评价\n扩展交通参与者'],
 [12,'原模型能力、控制跟踪\n响应差异及初始化稳定性','控制跟踪与实际响应\n接触、重叠和重复性'],
 [16,'碰撞与最小间距\n任务完成与超时\n应急干预与急减速','接触、重叠与最小间距\n双方任务完成与超时\n应急干预与急减速'],
 [18,'轨迹预测与博弈方法调研\n真实驾驶候选案例索引及质量审查记录\n需求、原型、接口与架构设计','SimLingo四类场景闭环先导\n旧原型36回合：双方完成27、接触3、重叠6\n单车单行人架构定稿，33项设计检查通过'],
 [18,'开源模型原任务与CARLA闭环复现\n各类型参与者控制、参数化场景与对照基线\n响应预测、模型适配及正式评价','完善并验证信念、候选响应与行动闭环\n完成CARLA控制跟踪和规则／信念配对\n扩展场景，比较预测规划与模型适配'],
 [20,'模型接入与场景','闭环实现与场景']
];
let snap=await p.inspect({kind:'textbox',maxChars:2000000});
const shapeSnap=await p.inspect({kind:'shape',maxChars:2000000});
const bicycle=shapeSnap.records.filter(x=>x.slideIndex===10 && x.position && x.position.left>=312 && x.position.top>=270 && x.position.left+x.position.width<=376 && x.position.top+x.position.height<=297);
if(bicycle.length!==24) throw new Error(`Unexpected bicycle component count: ${bicycle.length}`);
for(const part of bicycle) p.resolve(part.id).delete();
for(const [index,old,updated] of changes){
 const found=snap.records.filter(x=>x.slideIndex===index && x.text===old);
 if(found.length!==1) throw new Error(`Match ${found.length}: slide ${index+1} ${old}`);
 const target=p.resolve(found[0].id);
 target.text.replace(old,updated);
}
p.slides.items[10].speakerNotes.append('\n设计依据：plans/软件架构与收敛方案.md；plans/architecture/参与者任务与NPC行为.md。');
p.slides.items[18].speakerNotes.append('\n试验依据：batches/B000_baseline_20261030/report.md；batches/B041_feature_calibrated_npc_20261102/report.md。设计检查：batches/B044_npc_architecture_20261102/records/architecture_release.json。');
const after=await p.inspect({kind:'textbox',maxChars:2000000});
for(const [index,old,updated] of changes){
 const found=after.records.filter(x=>x.slideIndex===index && x.text===updated);
 if(found.length!==1) throw new Error(`Replacement missing on slide ${index+1}: ${updated}`);
}
await fs.writeFile(`${batch}/records/pptx_edit_receipt.json`,JSON.stringify(changes.map(([slide,before,after])=>({slide:slide+1,before,after})),null,2));
const draft=`${batch}/work/deck-draft-v4.pptx`;
await (await PresentationFile.exportPptx(p)).save(draft);
for(const i of [0,5,10,12,16,18,20]){
 const blob=await p.slides.items[i].export({format:'png',scale:1});
 await fs.writeFile(`${batch}/qa/artifact-draft-${i+1}.png`,new Uint8Array(await blob.arrayBuffer()));
}
const skill='C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1026.10807/skills/presentations';
const {finalizePresentation}=await import(pathToFileURL(path.join(skill,'container_tools/artifact_tool_utils.mjs')).href);
await fs.mkdir(`${batch}/work/final-v4`,{recursive:true});
const result=await finalizePresentation({
 workspaceDir:batch,candidatePath:draft,finalPath:`${batch}/work/final-v4/开题答辩_图解优化版.pptx`,
 pythonExecutable:'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe',
 integrityValidatorPath:path.join(skill,'container_tools/inspect_presentation_package_integrity.py'),
 layoutValidatorPath:path.join(skill,'container_tools/inspect_presentation_layout_geometry.py'),
 explicitTotalSlideCount:25, verifyArtifactToolImport:true,
 receiptPath:`${batch}/records/presentation_validation_v4.json`
});
console.log(JSON.stringify(result,null,2));
