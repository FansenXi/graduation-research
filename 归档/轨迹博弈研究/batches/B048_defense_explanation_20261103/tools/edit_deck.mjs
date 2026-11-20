import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const modules = 'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules';
const require = createRequire(pathToFileURL(path.join(modules, '_resolver.cjs')));
const { FileBlob, PresentationFile } = await import(pathToFileURL(require.resolve('@oai/artifact-tool')).href);
const batch = 'D:/Grad/轨迹博弈研究/batches/B048_defense_explanation_20261103';
const skill = 'C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1026.10807/skills/presentations';
const deck = await PresentationFile.importPptx(await FileBlob.load(`${batch}/backup/开题答辩_图解优化版.pptx`));

const changes = [
  [7, '可见性与意图恢复', '遮挡后的观察与判断'],
  [11, '候选响应', '预测对方响应'],
  [11, '候选下的对方运动', '不同动作的影响'],
  [13, 'P0 单车单行人闭环', 'P0 单车单行人验证'],
  [13, 'P1 CARLA闭环接入', 'P1 CARLA场景验证'],
  [19, 'SimLingo四类场景闭环先导\n旧原型36回合：双方完成27、接触3、重叠6\n代码骨架与CPU闭环：52项框架检查、17项组件测试通过\n8回合对照完成，4例重复一致；退让后恢复通行',
       'SimLingo测试12回合，9次完成、3次超时\nCARLA车人横穿场景完成16回合\n双方均到达目标，未记录接触或重叠\n4例重复的轨迹、控制与决策一致'],
  [19, '接入CARLA开展物理跟踪与行为验收\n扩展场景，比较预测规划与模型适配',
       '扩展车人场景，标定行人行为\n比较响应预测方法，适配开源驾驶模型'],
];

const snapshot = await deck.inspect({ kind: 'textbox', maxChars: 2000000 });
for (const [slide, before, after] of changes) {
  const matches = snapshot.records.filter(item => item.slideIndex === slide - 1 && item.text === before);
  if (matches.length !== 1) throw new Error(`Expected one text box on slide ${slide}: ${before}`);
  deck.resolve(matches[0].id).text.replace(before, after);
}
for (const [index, before, after] of [
  [12, 'P1建立真实响应式闭环，测量模型和各类参与者控制是否可用。', 'P1在CARLA中验证参与者控制，单车单行人测试已经完成。'],
  [15, '先导成本', '初步测试的运行成本'],
  [18, '后续按资源排期进行模型复现、仿真数据采集与训练。', '后续扩展场景，比较预测方法并进行模型适配。'],
]) {
  const notes = deck.slides.items[index].speakerNotes;
  if (!notes.text.includes(before)) throw new Error(`Missing slide ${index + 1} note`);
  notes.text = notes.text.replace(before, after);
}
deck.slides.items[18].speakerNotes.append('\nSimLingo测试依据：batches/B000_baseline_20261030/扩展基线报告.md。CARLA车人横穿测试与重复运行依据：batches/B047_carla_mvp_20261103/report.md、results/acceptance.json。');
const candidate = `${batch}/work/修改草稿.pptx`;
await (await PresentationFile.exportPptx(deck)).save(candidate);
const { finalizePresentation } = await import(pathToFileURL(path.join(skill, 'container_tools/artifact_tool_utils.mjs')).href);
const result = await finalizePresentation({
  workspaceDir: batch,
  candidatePath: candidate,
  finalPath: `${batch}/output/开题答辩_图解优化版_v5.pptx`,
  pythonExecutable: 'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe',
  integrityValidatorPath: path.join(skill, 'container_tools/inspect_presentation_package_integrity.py'),
  layoutValidatorPath: path.join(skill, 'container_tools/inspect_presentation_layout_geometry.py'),
  explicitTotalSlideCount: 25,
  verifyArtifactToolImport: true,
  receiptPath: `${batch}/work/presentation_validation_v5.json`,
});
console.log(JSON.stringify({ sha256: result.finalSha256, slides: result.packageIntegrity.slide_count }));
