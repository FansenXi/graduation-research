import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const modules='C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules';
const require=createRequire(pathToFileURL(path.join(modules,'_resolver.cjs')));
const {FileBlob,PresentationFile}=await import(pathToFileURL(require.resolve('@oai/artifact-tool')).href);
const batch='D:/Grad/轨迹博弈研究/batches/B046_thesis_polish_20261102';
const skill='C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1026.10807/skills/presentations';
const p=await PresentationFile.importPptx(await FileBlob.load(`${batch}/backup/pre_cpu_update/开题答辩_图解优化版.pptx`));
const changes=[
 ['SimLingo四类场景闭环先导\n旧原型36回合：双方完成27、接触3、重叠6\n单车单行人架构定稿，33项设计检查通过',
  'SimLingo四类场景闭环先导\n旧原型36回合：双方完成27、接触3、重叠6\n代码骨架与CPU闭环：52项框架检查、17项组件测试通过\n8回合对照完成，4例重复一致；退让后恢复通行'],
 ['完善并验证信念、候选响应与行动闭环\n完成CARLA控制跟踪和规则／信念配对\n扩展场景，比较预测规划与模型适配',
  '接入CARLA开展物理跟踪与行为验收\n扩展场景，比较预测规划与模型适配']
];
const snapshot=await p.inspect({kind:'textbox',maxChars:2000000});
for(const [before,after] of changes){
 const matches=snapshot.records.filter(x=>x.slideIndex===18 && x.text===before);
 if(matches.length!==1)throw new Error(`Expected one matching textbox: ${before}`);
 p.resolve(matches[0].id).text.replace(before,after);
}
p.slides.items[18].speakerNotes.append('\nCPU闭环与检查依据：batches/B045_modular_mvp_20261102/report.md；results/cpu_matrix_v1/summary.json；results/framework_check.json；results/cpu_component_checks.json。');
const check=await p.inspect({kind:'textbox',maxChars:2000000});
for(const [,after] of changes)if(check.records.filter(x=>x.slideIndex===18 && x.text===after).length!==1)throw new Error(`Missing replacement: ${after}`);
await fs.writeFile(`${batch}/records/cpu_update_pptx_edit.json`,JSON.stringify(changes.map(([before,after])=>({slide:19,before,after})),null,2));
const candidate=`${batch}/work/cpu_update/deck-draft.pptx`;
await (await PresentationFile.exportPptx(p)).save(candidate);
const {finalizePresentation}=await import(pathToFileURL(path.join(skill,'container_tools/artifact_tool_utils.mjs')).href);
await fs.mkdir(`${batch}/work/cpu_update/final`,{recursive:true});
const result=await finalizePresentation({
 workspaceDir:batch,candidatePath:candidate,finalPath:`${batch}/work/cpu_update/final/开题答辩_图解优化版.pptx`,
 pythonExecutable:'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe',
 integrityValidatorPath:path.join(skill,'container_tools/inspect_presentation_package_integrity.py'),
 layoutValidatorPath:path.join(skill,'container_tools/inspect_presentation_layout_geometry.py'),
 explicitTotalSlideCount:25,verifyArtifactToolImport:true,
 receiptPath:`${batch}/records/cpu_update_presentation_validation.json`
});
console.log(JSON.stringify({sha256:result.finalSha256,slides:result.packageIntegrity.slide_count,layout:result.presentationLayout.finding_count}));
