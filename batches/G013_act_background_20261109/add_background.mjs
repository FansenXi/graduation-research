import fs from 'node:fs/promises';
import { FileBlob, PresentationFile } from 'file:///C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/@oai/artifact-tool/dist/artifact_tool.mjs';

const deck = await PresentationFile.importPptx(await FileBlob.load('work/用户当前版.pptx'));
const slide = deck.slides.insert({ after: deck.slides.items[0], layout: 'Blank' }).slide;
const purple = '#660066';
const ink = '#28242A';
const muted = '#55505A';

function box(value, x, y, w, h, size, { color = ink, bold = false, alignment = 'left' } = {}) {
  const shape = slide.shapes.add({
    geometry: 'textbox', name: value.slice(0, 34),
    position: { left: x, top: y, width: w, height: h },
    fill: 'none', line: { fill: 'none', width: 0 },
  });
  shape.text = value;
  shape.text.style = { fontSize: size, typeface: '微软雅黑', color, bold, alignment };
  shape.text.insets = 0;
}

function rect(x, y, w, h, fill) {
  slide.shapes.add({ geometry: 'rect', position: { left: x, top: y, width: w, height: h },
    fill, line: { fill: 'none', width: 0 } });
}

async function picture(path, alt, x, y, w, h) {
  const bytes = await fs.readFile(path);
  slide.images.add({ blob: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    contentType: 'image/png', alt, fit: 'contain',
    position: { left: x, top: y, width: w, height: h } });
}

await picture('sources/template_background.png', '清华大学答辩模板', 0, 0, 1280, 720);
box('选题背景', 76, 27, 420, 53, 38, { color: purple, bold: true });
box('从工程机械的条件模仿学习到轨迹博弈', 76, 82, 1110, 56, 34, { bold: true });
box('同一堆土，指定不同开挖区域，挖掘机能否随目标调整动作？', 76, 151, 1128, 48, 27);
box('目标条件与配对示范', 76, 224, 600, 39, 26, { color: purple, bold: true });
await picture('sources/paired-demonstrations.png', '同一或相近挖掘场景匹配两个视觉目标及其操纵序列', 76, 268, 603, 191);
box('ACT 根据图像、机械状态和目标区域预测短段指令，\n执行后重新观测变化的土堆和机械状态。', 76, 473, 603, 61, 21);
box('连续清堆仿真', 733, 224, 470, 39, 26, { color: purple, bold: true });
box('清除土量占初始土堆的比例', 733, 266, 470, 30, 20, { color: muted });

const scores = [
  ['无目标条件', 15.7, '#A695A9'],
  ['目标条件（未配对）', 27.4, '#AA72AE'],
  ['目标条件＋配对示范', 76.8, purple],
];
for (const [index, [label, value, fill]] of scores.entries()) {
  const y = 307 + index * 59;
  const bar = 190 * value / 100;
  box(label, 733, y, 208, 36, 19, { bold: index === 2 });
  rect(939, y + 5, 190, 18, '#E4DCE5');
  rect(939, y + 5, bar, 18, fill);
  box(value.toFixed(1) + '%', 1138, y - 1, 66, 36, 21, { color: purple, bold: true });
}

rect(76, 547, 1128, 1, '#C9B8CD');
box('本课题延续闭环对照的思路，研究自车换一种开法后，对方会怎样响应。', 76, 567, 1128, 46, 25, { color: purple, bold: true });
box('Zhao, Pan, Li, Tang, Xi 等 · Vision Guided Target Conditioned Control for Autonomous Excavation · ISCSIC 2026（录用）', 76, 630, 1110, 34, 16, { color: muted });
box('02', 1150, 676, 60, 22, 17, { color: muted, alignment: 'right' });

const info = {
  seconds: 23,
  title: '选题背景 · 从工程机械的条件模仿学习到轨迹博弈',
  talk: '我此前参与了一项挖掘机条件模仿学习研究。我们用同一场景、不同挖掘目标的示范，让 ACT 根据观测生成不同的短段动作，并在连续清堆仿真中检验效果。这次开题沿用闭环对照的思路，关注自车换一种开法后，行人或其他车辆会怎样反应。',
  detail: '左图来自论文图 1(b)。同一或相近的挖掘场景给出两个目标区域，各有对应的操纵序列。右图是表 III 的连续清堆仿真结果，比较无目标条件、目标条件但示范不配对、目标条件且示范配对三组。ACT 为 Action Chunking Transformer，预测未来一段操纵指令。工程机械工作讨论目标和环境变化下的闭环控制，开题把关注点延伸到会对车辆动作作出响应的道路参与者。',
  source: 'Shuai Zhao, Ji-An Pan, Junwei Li, Xun Tang, Fansen Xi, Qing Xu, Keqiang Li, Jianqiang Wang. Vision Guided Target Conditioned Control for Autonomous Excavation. ISCSIC 2026（录用）。https://arxiv.org/abs/2608.21778',
};
slide.speakerNotes.text = `建议用时 ${info.seconds} 秒\n\n${info.talk}\n\n图文说明\n${info.detail}\n\n来源\n${info.source}`;
await fs.writeFile('work/background-notes.json', JSON.stringify(info, null, 2));
await (await PresentationFile.exportPptx(deck)).save('work/artifact-draft.pptx');
