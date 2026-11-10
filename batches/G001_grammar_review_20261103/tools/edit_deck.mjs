import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const batch = 'D:/Grad/轨迹博弈研究/batches/G001_grammar_review_20261103';
const skill = 'C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1026.10807/skills/presentations';
const modules = 'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules';
const require = createRequire(pathToFileURL(path.join(modules, '_resolver.cjs')));
const { FileBlob, PresentationFile } = await import(pathToFileURL(require.resolve('@oai/artifact-tool')).href);
const deck = await PresentationFile.importPptx(await FileBlob.load(`${batch}/backup/开题答辩_图解优化版.pptx`));

const changes = [
  [4, '动作条件、行为估计与多目标关系，怎样改变轨迹选择？', '动作条件预测与行为估计如何影响轨迹选择？'],
  [4, '在共同输入和计算预算下，是否改善安全、通行效率与行为连贯性？', '在相同输入和计算预算下，能否提高安全性、通行效率和行为连贯性？'],
  [6, '先验证单车与单行人，再扩展场景与参与者。', '先验证单车单行人场景，再扩展参与者类型。'],
  [6, '研究安全、效率、泛化及开销，在开源多机械臂任务中复现与延伸。', '评价安全性、效率、泛化能力与开销，复现开源多机械臂方法并开展扩展实验。'],
  [10, '方法选择依据安全与完成、等待、泛化和计算开销', '依据安全性、完成率、等待时间、泛化能力和计算开销选择方法'],
  [16, '比较车车、车人、车骑和混合交通，增加相关目标数量与群体关系。', '比较车车、车人、车骑和混合交通，增加参与者数量并考虑群体关系。'],
  [16, '逐项加入遮挡、感知噪声、目标丢失、观测时延与推理时延。', '逐项设置遮挡、感知噪声、目标丢失及观测与推理时延。'],
  [18, '失败记录关联预测假设、选中计划和实际动作，支持逐步定位', '记录失败时的预测、计划和动作，逐步定位原因'],
  [21, '闭环实现与场景', '实现闭环、构建场景'],
];

const snapshot = await deck.inspect({ kind: 'textbox', maxChars: 2000000 });
for (const [slide, before, after] of changes) {
  const matches = snapshot.records.filter(item => item.slideIndex === slide - 1 && item.text === before);
  if (matches.length !== 1) throw new Error(`Expected one text box on slide ${slide}: ${before}`);
  deck.resolve(matches[0].id).text.replace(before, after);
}
for (const [slide, row, column, before, after] of [
  [5, 1, 1, '融合异质参与者、运动约束', '融合参与者信息并考虑运动约束'],
  [5, 2, 2, '共同候选下比较响应模型', '使用相同候选比较响应模型'],
  [10, 4, 1, '历史、场景及自车候选预测多种响应', '根据历史、场景与自车候选预测对方响应'],
  [15, 2, 2, '普通预测能够解决多少场景', '普通预测能应对多少场景'],
  [15, 5, 2, '训练数据与辅助目标的增量', '训练数据与辅助目标的增量作用'],
  [18, 2, 1, '类型化状态与运动模型，比较独立预测和联合响应', '按类型建立状态与运动模型，比较独立预测与联合响应'],
  [18, 3, 1, '扫描候选数、活跃目标与推演轮数，匹配时间预算', '调整候选数、目标数与推演轮数，控制计算时间'],
]) {
  const table = deck.slides.items[slide - 1].tables.items[0];
  const cell = table.getCell(row, column);
  if (!String(cell.value).includes(before)) throw new Error(`Missing table text on slide ${slide}: ${before}`);
  cell.text.replace(before, after);
}
await (await PresentationFile.exportPptx(deck)).save(`${batch}/work/draft.pptx`);
const { finalizePresentation } = await import(pathToFileURL(path.join(skill, 'container_tools/artifact_tool_utils.mjs')).href);
const result = await finalizePresentation({
  workspaceDir: batch,
  candidatePath: `${batch}/work/draft.pptx`,
  finalPath: `${batch}/output/开题答辩_图解优化版_v2.pptx`,
  pythonExecutable: 'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe',
  integrityValidatorPath: path.join(skill, 'container_tools/inspect_presentation_package_integrity.py'),
  layoutValidatorPath: path.join(skill, 'container_tools/inspect_presentation_layout_geometry.py'),
  explicitTotalSlideCount: 25,
  verifyArtifactToolImport: true,
  receiptPath: `${batch}/work/presentation_validation_v2.json`,
});
console.log(JSON.stringify({ sha256: result.finalSha256, slides: result.packageIntegrity.slide_count }));
