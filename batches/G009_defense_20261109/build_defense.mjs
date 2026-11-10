import fs from 'node:fs/promises';
import { FileBlob, PresentationFile } from 'file:///C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/@oai/artifact-tool/dist/artifact_tool.mjs';

const root = new URL('./', import.meta.url);
const at = name => new URL(name, root);
const input = decodeURIComponent(at('backup/开题答辩_图解优化版.pptx').pathname.slice(1));
const deck = await PresentationFile.importPptx(await FileBlob.load(input));
const original = [...deck.slides.items];
const purple = '#660066', ink = '#28242A', muted = '#55505A', divider = '#C9B8CD';
const background = await fs.readFile(at('sources/template_background.png'));
const stalledFrame = await fs.readFile(at('../B091_layer_audit_20261105/runs/official_reference_v2/raw/cases/crossing_action_contract/crossing_action_contract/model_inputs/ped_01/000355.png'));
const pages = [];
const ordered = [];
const sections = ['相关工作', '理论模型', '实验进展', '未来计划'];

function box(slide, value, left, top, width, height, size, options = {}) {
  const shape = slide.shapes.add({ geometry: 'textbox', name: value.slice(0, 30),
    position: { left, top, width, height }, fill: 'none', line: { fill: 'none', width: 0 } });
  shape.text = value;
  shape.text.style = { fontSize: size, typeface: '微软雅黑', color: options.color ?? ink,
    bold: options.bold ?? false, alignment: options.align ?? 'left' };
  shape.text.insets = 0;
}
function picture(slide, bytes, alt, left, top, width, height) {
  slide.images.add({ blob: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    contentType: 'image/png', alt, fit: 'contain', position: { left, top, width, height } });
}
function line(slide, y, x = 76, width = 1128) {
  slide.shapes.add({ geometry: 'rect', position: { left: x, top: y, width, height: 1 },
    fill: divider, line: { fill: 'none', width: 0 } });
}
function slide(section, title, seconds, notes, refs = [], detail = '') {
  const s = deck.slides.insert({ after: deck.slides.items.at(-1), layout: 'Blank' }).slide;
  const index = pages.length + 1;
  picture(s, background, '清华大学答辩模板', 0, 0, 1280, 720);
  box(s, section, 76, 27, 420, 53, 38, { color: purple, bold: true });
  box(s, title, 76, 82, 1128, 55, 34, { bold: true });
  box(s, String(index).padStart(2, '0'), 1150, 676, 60, 22, 17, { color: muted, align: 'right' });
  register(s, section, title, seconds, notes, refs, detail);
  return s;
}
function register(s, section, title, seconds, notes, refs = [], detail = '') {
  const mode = seconds >= 30 ? '重点讲' : '简讲';
  s.speakerNotes.text = `${mode} · ${seconds} 秒\n\n${notes}${detail ? '\n\n图文说明\n'+detail : ''}${refs.length ? '\n\n来源\n'+refs.join('\n') : ''}`;
  pages.push({ section, title, seconds, notes, refs, detail, mode });
  ordered.push(s);
}
function replace(s, x, y, value) {
  const shape = s.shapes.items.find(item =>
    Math.abs(item.position.left-x) < 1 && Math.abs(item.position.top-y) < 1 && item.text.toString());
  if (!shape) throw new Error(`Original textbox not found at ${x},${y}`);
  shape.text.replace(shape.text.toString(), value);
}
function reuse(number, section, title, seconds, notes, detail, edits = []) {
  const s = original[number - 1];
  for (const [x, y, value] of edits) replace(s, x, y, value);
  replace(s, 76, 27, section || title);
  replace(s, 1150, 676, String(pages.length + 1).padStart(2, '0'));
  if (section) box(s, title, 76, 82, 1128, 55, 34, { bold: true });
  register(s, section, title, seconds, notes, [], detail);
  return s;
}
function heading(s, value, x, y, w) { box(s, value, x, y, w, 45, 29, { color: purple, bold: true }); }
function body(s, value, x, y, w, h = 96, size = 26) { box(s, value, x, y, w, h, size); }
function footer(s, value) { box(s, value, 76, 605, 1128, 54, 24, { color: purple, bold: true }); }
function table(s, values, widths, top, heights, size = 23) {
  const t = s.tables.add({ rows: values.length, columns: widths.length, left: 76, top,
    width: widths.reduce((a, b) => a + b), height: heights.reduce((a,b) => a+b),
    columnWidths: widths, values });
  t.styleOptions = { headerRow: false, bandedRows: false };
  for (let row = 0; row < values.length; row++) {
    t.rows[row].height = heights[row];
    for (let col = 0; col < widths.length; col++) {
      const c = t.getCell(row, col);
      c.fill = row === 0 ? purple : row % 2 ? '#FFFFFF' : '#EDE5EF';
      c.text.style = { typeface: '微软雅黑', fontSize: size, color: row === 0 ? '#FFFFFF' : ink, bold: row === 0 || col === 0 };
    }
  }
  t.borders.assign({ style: 'solid', fill: '#D6CBD7', width: 0.8 });
}
function node(s, title, content, x, y, width, height = 112) {
  s.shapes.add({ geometry: 'rect', position: { left:x, top:y, width, height },
    fill:'#F8F3F9', line:{fill:'#AD89B0',width:1.2} });
  box(s, title, x+12, y+13, width-24, 34, 24, {color:purple,bold:true});
  body(s, content, x+12, y+52, width-24, height-57, 21);
}
function arrow(s, x, y) { box(s, '→', x, y, 42, 45, 32, { color:purple, align:'center' }); }
function rect(s, x, y, w, h, color) {
  s.shapes.add({ geometry:'rect', position:{left:x,top:y,width:w,height:h}, fill:color, line:{fill:'none',width:0} });
}

const cover = deck.slides.getItem(0);
const intro = '各位老师好。我的课题研究自动驾驶车辆如何预测其他道路参与者的响应，并据此选择轨迹。';
register(cover, '', '面向多智能体的轨迹预测与博弈决策方法研究', 8, intro, [],
  '封面用“多智能体”概括自车与其他车辆、行人和非机动车。预测负责估计对方可能怎么走，博弈决策负责比较自车不同开法的后果。');
reuse(2, '', '目录', 7,
  '我先介绍这个问题和现有方法，再讲理论模型、实验进展和后续计划。',
  '右侧页码对应四部分。相关工作从方法对照开始，理论模型先给出研究问题和道路场景。',
  [[172,143,'相关工作'],[172,189,'现有方法的局限与引入博弈的必要性'],[1080,143,'03—04'],
   [172,242,'理论模型'],[172,288,'道路场景、响应预测、轨迹决策与软件架构'],[1080,242,'05—15'],
   [172,341,'实验进展'],[172,387,'二维对照与 CARLA 测试'],[1080,341,'16—18'],
   [172,440,'未来计划'],[172,486,'对照实验、评价指标与工作安排'],[1080,440,'19—21'],
   [78,539,''],[172,539,''],[172,585,''],[1080,539,'']]);
let s = slide(sections[0], '现有预测何时不足以支持决策', 38,
  '如果对方基本按原方向和速度走，常规预测加安全约束就够用。难点在于，有时自车一换动作，对方的通行时机也会变。历史预测让所有候选共用一份结果，计划条件预测又可能把未来动作的影响算得太早。现有干预预测检查响应的时序，车车博弈已经验证过驾驶偏好模型。车与行人相遇时，还需要知道这种响应差异会不会改变哪个动作更安全、更有效率。', [
  'Nayakanti et al., Wayformer  https://arxiv.org/abs/2207.05844',
  'Salzmann et al., Trajectron++  https://arxiv.org/abs/2001.03093',
  'Tang et al., Interventional Behavior Prediction  https://arxiv.org/abs/2204.08665',
  'Schwarting et al., Social behavior for autonomous vehicles  https://pmc.ncbi.nlm.nih.gov/articles/PMC6911195/'
], '第一行的局限针对同一轮规划中所有自车候选共用冻结预测的用法。重新观测后可以更新预测，但当轮仍然缺少各候选的响应差异。第二行指出从日志学习计划条件分布时的风险，第三行的 Tang 等已提出干预预测和离线时序检验，课题要追问的是这种修正是否改善闭环决策。第四行的 Schwarting 等已经在线估计驾驶偏好，验证主要集中在车车汇入和无保护左转。行人可能等待、起步或在车道内停步，车车场景的结论仍需在这些动作上检验。');
table(s, [
  ['方法', '核心做法', '局限性'],
  ['Wayformer\n多模态轨迹预测', '根据运动历史和场景信息\n生成多条可能轨迹', '各候选共用预测时，无法比较\n不同开法引起的响应差异。'],
  ['Trajectron++\n计划条件预测', '可输入自车计划，预测其他\n参与者的轨迹', '日志中计划与响应的相关性可能\n高估自车动作对他人的影响。'],
  ['Tang 等\n干预行为预测', '将计划视作干预，用离线\n指标检查响应的时序', '时序检查通过，仍需验证预测\n会否改变动作和实际通行结果。'],
  ['Schwarting 等\n动态博弈', '估计驾驶偏好，验证车车\n汇入和无保护左转', '车车场景的结果无法直接回答\n车辆动作如何影响行人起步或停步。']
], [244,408,476], 164, [48,82,82,82,82], 23);
footer(s, '当自车动作会改变对方的通行时机，各候选面对的风险和等待时间也会变。');

s = slide(sections[0], '博弈模块何时值得增加', 30,
  '现有闭环成绩会随仿真参与者的策略变化，整车得分也很难归因到某个模块。我们要检验的是，博弈预测能否在简单让行规则容易失效的场景里，改变实际动作，在满足同样安全要求的前提下，让双方更容易完成通行或少等。简单规则若能达到同样效果，就保留简单规则。', [
  'Caesar et al., nuPlan  https://arxiv.org/abs/2106.11810',
  'Peng et al., nuPlan-R  https://arxiv.org/abs/2511.10403',
  'Jia et al., Bench2Drive  https://arxiv.org/abs/2406.03877',
  'Renz et al., SimLingo  https://arxiv.org/abs/2503.09594',
  '华为乾崑 ADS  https://auto.huawei.com/cn/news/2026/2026-04-23-jishu',
  'Tesla FSD (Supervised)  https://www.tesla.com/fsd-evidence-dashboard'
], '前两行指出评测结果依赖其他参与者怎样响应。使用学习式参与者可以增加变化，但不能代替在留出策略上检验收益。后两行指出分场景的整车成绩仍混合了感知、规划和控制的贡献。页底是保留模块的条件。先在同初态确认对方确实因自车动作改变响应，再核对这种差异是否改变了选择和结果。简单规则应包括固定让行规则和按车辆候选计算到达时间的规则。即使预测误差变小，只要选中的动作、通行结果或运行开销无法支持改进，就优先采用简单方案。量产智驾背景可在提问时展开。');
table(s, [
  ['评测对象', '评测方式', '局限性'],
  ['nuPlan', '用日志初始化，支持规则车辆响应', '单一规则可能低估参与者的行为差异。'],
  ['nuPlan-R', '用学习式参与者增加响应多样性', '结论仍受仿真参与者的响应方式影响。'],
  ['Bench2Drive', '在 CARLA 短场景中分项评价整车', '分项成绩也难以分离预测和控制的作用。'],
  ['SimLingo', '开源视觉驾驶模型，可测闭环通行', '整车表现无法单独证明显式博弈的收益。']
], [244,415,469], 156, [45,62,62,62,62], 22);
heading(s, '保留模块的条件', 76, 477, 1128);
body(s, '相对简单规则，博弈预测须改变实际动作，并在满足同等安全要求时提高完成率或减少双方延误。\n若简单规则在留出场景中达到同样效果，或收益抵不过计算开销，就采用简单方案。', 76, 529, 1128, 90, 23);

reuse(4, sections[1], '三个研究子问题', 10,
  '课题分三步，先构建能改变动作的场景，再研究怎样预测和决策，最后在开源驾驶模型上验证效果。',
  '第一项对应案例筛选、仿真重建和动作分支。第二项对应响应预测、风险筛选和候选选择。第三项对应软件接入、对照实验和统计评价。三项依次提供可控的测试条件、可比较的方法和可归因的结果。',
  [[160,147,'如何构建用于轨迹博弈的场景'],[160,191,'从道路轨迹筛选典型案例，再用仿真检验同一初态下的动作分支。'],
   [160,315,'如何预测对方响应并选择轨迹'],[160,359,'比较各条自车候选引起的响应，结合安全风险和双方延误选择动作。'],
   [160,483,'如何在开源驾驶模型上验证方法'],[160,527,'固定观测、车辆候选和执行条件，检验响应预测对安全与通行效率的影响。']]);
reuse(3, sections[1], '共享道路空间中的轨迹博弈', 8,
  '车流汇入、行人过街都涉及通行次序。一方改变速度，另一方也可能改变接下来的动作。',
  '左图是 CARLA Town15 的道路示意。看交叉口和车道汇合处，指出车辆、行人与骑行者的轨迹会在同一片区域交叉。右侧用汇入和过街说明双方如何依据可见运动调整通行时机。',
  [[820,164,'轨迹在道路上交叉'],[820,220,'汇入车辆要找车流间隙，\n过街行人要判断何时进入车道。'],
   [820,347,'动作改变通行次序'],[820,403,'车辆减速后，行人可能起步。\n行人进入车道后，车辆继续让行。'],
   [76,604,'车辆依据看得到的动作推断对方会怎样走，再决定是否调整轨迹。']]);
reuse(7, sections[1], '不同道路参与者的博弈场景', 8,
  '研究范围包括车、行人和非机动车。先研究车与过街行人，因为起步、停步和让行可以直接测量。',
  '六张图分别画了汇入、过街、非机动车横向穿行、混合通行、群体到达和遮挡后出现。上排用于对照参与者类型，下排用于增加参与者数量和观测难度。开题阶段的数学模型与实验以单车和行人为例。');
reuse(8, sections[1], '真实道路案例与仿真场景构建', 10,
  '我们从真实轨迹提取接近速度、起步位置和停步等特征，在仿真中固定初态，再改变车辆动作。',
  '上方四个框从左到右是数据来源、事件筛选、参数化重建和动作对照。轨迹按时间对齐后，用道路位置和速度变化定位过街、停步、汇入，人工核对后提取几何、初始间距、速度、响应时延等参数。下面的动作素材用于行人动画和动作执行。留出场景按路口或录制批次分组，用于检验泛化。',
  [[90,240,'Argoverse 2 用于初筛案例\ninD 等数据作为补充来源'],
   [381,240,'按时间对齐轨迹\n筛选过街、停步与汇入']]);
reuse(9, sections[1], '轨迹博弈的状态、候选与响应', 12,
  '左边是已观察到的运动，中间是车辆候选，右边是其他参与者的可能反应。下面用借道示例来看动作如何改变响应。',
  '左栏把位置、速度和道路关系整理成观测历史，并估计让行倾向等潜在属性。中栏横轴是预测时域，纵轴是车辆沿路线的通行进度，三条曲线示意保持、减速和等待。右栏列出对方可能采取的动作。每条自车候选都对应多种响应，底部的条件分布表示候选和历史变化后，各响应的可能性也会变化。',
  [[76,207,'历史 Hₜ、类别、几何与速度\n道路关系及潜在行为属性 θ'],[76,486,'让行倾向、起步偏好与响应时延'],
   [93,563,'对每条自车候选，预测对方响应分布，再比较安全风险、通行延误和舒适度']]);
reuse(16, sections[1], '同一初态下的动作分支', 12,
  '以借道为例，左图固定初态，后两图比较自车等待和进入。对向车能观察到不同动作，随后才会作出不同响应。',
  '紫车是自车，蓝车是其他车辆。紫色区域是双方轨迹可能重叠的路段，虚线表示候选路径。中图自车等待对向车辆先通过，右图自车进入对向车道并观察对方响应。三张图说明怎样构造动作分支，第 16 页的二维过街实验采用同样的对照方式。对有随机性的策略重复运行，比较进入共享区域的时刻、速度和等待时间。',
  [[76,148,'共同初态 · 车辆借道'],[462,148,'分支 A  自车等待'],[848,148,'分支 B  自车进入共享区'],
   [462,402,'观察对向车先通过'],[848,402,'观察对向车减速或继续前进']]);
s = slide(sections[1], '动作条件响应预测', 43,
  '要比较不同开法，先预测每种开法下行人怎么走。模型用潜在类型表示响应偏好，看到新行为后，提高更能解释观测的类型权重。下方公式用行为先验和学习到的代价，为等待、起步、继续或停步分配概率。向前推演时，行人只依据当时看得到的车辆运动作出响应。两种计划在减速前表现相同，那段时间内的响应分布也应相同。', [],
  '四个框依次给出模型的输入、估计状态、逐步响应和多步输出。Hₜ 是车辆和行人的可见历史，bₜ 是车辆根据观测估计的类型概率。公式中 p₀ 是动作先验，Qφ 是给每个动作估计的代价，T 控制分布集中程度。低代价动作的概率上升。沿候选轨迹推演时，模型每一步都读入当时已形成的可见历史。');
node(s, '可见历史 Hₜ', '位置、速度、道路关系\n记录遮挡与缺测', 76, 220, 250);
arrow(s, 329, 255);
node(s, '类型信念 bₜ', '随已执行动作和新观测\n更新行人类型概率', 373, 220, 250);
arrow(s, 626, 255);
node(s, '逐候选响应', '对保持、缓减速等候选\n逐步预测行人行为', 670, 220, 250);
arrow(s, 923, 255);
node(s, '多步分布 Pφ', '沿时间展开行为\n按类型概率加权', 967, 220, 237);
line(s, 391);
box(s, 'qφ*(a | h, θ) ∝ p₀(a | h) exp[−Qφ(h, a, θ) / T]', 76, 425, 1128, 52, 31, { color: purple, bold: true });
body(s, 'p₀ 为等待、起步、继续、停步等行为的先验，Qφ 为网络学习的相对代价。', 76, 493, 1128, 64, 23);
footer(s, '两条计划的可见前缀相同，行人的预测响应也应相同');

s = slide(sections[1], '风险约束下的滚动轨迹决策', 33,
  '规划器先生成保持、缓减速、停车和恢复速度等候选，再用刚才的响应分布检查风险。候选要满足碰撞概率、通行权和动力学约束，执行一小段后还要有可用的备份轨迹。通过筛选的动作，按双方延误、舒适度和高损失结果排序。车辆执行一小段，再用新观测重新求解。', [],
  '上方流程先生成候选，再筛选、排序。下方第一行是碰撞概率上限，U 是一条自车候选，εₜ 是该轮的风险阈值。第二行是可行候选的比较依据，CVaRα 衡量损失较大的那部分结果。备份轨迹是在执行候选前段后仍能采取的保守动作。');
node(s, '生成车辆候选', '保持速度、缓减速、\n停车让行、恢复速度', 76, 218, 306, 129);
arrow(s, 406, 261);
node(s, '筛选可行动作', '检查碰撞概率、通行权、\n动力学和备份轨迹', 457, 218, 350, 129);
arrow(s, 827, 261);
node(s, '枚举并排序', '比较双方延误、舒适度\n和高损失结果的尾部风险', 878, 218, 326, 129);
line(s, 391);
heading(s, '候选准入', 76, 420, 300);
body(s, 'Pφ(预测时域内碰撞 | bₜ, U) ≤ εₜ', 356, 420, 847, 44, 27);
heading(s, '候选代价', 76, 493, 300);
body(s, 'E[车辆延误 + 行人延误 + λc 舒适度代价] + λr CVaRα(L)', 356, 493, 847, 56, 25);
footer(s, '执行一小段，读入新观测，再求解');

reuse(13, sections[1], '闭环仿真与决策软件架构', 10,
  '右侧上排读取观测、更新信念并预测响应，下排评估和执行车辆动作，再把世界变化送回观测端。',
  '左侧是场景和具有独立策略的参与者。右侧沿箭头读，从观测、信念更新、响应预测，到候选评估、延迟与运动、控制执行。行人的内部目标由仿真维护，车辆根据观测历史估计。相同接口可替换预测器、求解器和控制器。',
  [[76,421,'先验证自车与过街行人相遇场景'],[739,233,'更新对方行为类型的概率'],[1019,233,'为每个候选预测对方反应']]);
reuse(14, sections[1], '博弈决策与开源驾驶模型的接口', 10,
  '先保留 SimLingo 的原始计划，在控制前比较候选轨迹。后续还可用闭环记录对比常规微调和响应辅助训练。',
  '上排三个框依次是原驾驶模型输出计划、响应预测与候选选择、统一控制器执行。这个入口支持冻结模型的对照。下排两个框给出后续训练方案，从闭环记录恢复和偏离场景，并匹配训练数据、参数范围和预算。',
  [[76,617,'已接入 SimLingo。下一步比较外接决策对安全、通行效率和运行耗时的影响。']]);
s = slide(sections[1], '响应学习的数据与监督信号', 15,
  '每条训练样本用约两秒运动历史预测行人下一步。独立校准数据按来源车日分开。我们用仿真动作分支检验换一种开法后的响应。', [],
  '第一行的事实轨迹用于学习下一步位置和行为概率，独立校准数据用于检查概率与实际频率是否匹配。第二行只改变车辆已执行动作，用于验证响应随动作如何变化。第三行由求解器生成训练自车策略所需的标签。计数按唯一目标时刻的转移计算，相邻转移可能来自同一段轨迹。');
table(s, [
  ['数据来源', '数据内容', '用途'],
  ['事实轨迹', '历史运动、可见性与已发生的动作', '在真实观测上拟合响应并校准概率'],
  ['动作分支', '相同历史，不同已执行的车辆动作', '检验起步、停步时刻与变化方向'],
  ['求解器记录', '可行候选、风险和求解器选择', '生成自车策略的教师标签']
], [235,444,449], 207, [49,70,70,70], 23);
body(s, '每条转移包含约 2 秒运动历史和行人下一步位置。\n已准备约 561 万条训练转移和 26 万条独立校准转移，按来源车日划分。', 76, 489, 1128, 80, 24);
footer(s, '先校准行人响应，再由求解器生成自车动作标签');

s = slide(sections[2], '动作干预与二维闭环基线', 37,
  '这次对照的是路边行人起步。提前制动时，行人约一点二秒起步；保持车速时约三点八秒起步。晚制动使车辆停得太近，二十秒内行人仍未起步。另一次独立对照用八个开发场景测试三种基线。二十四次无接触，二十三次双方物理完成。这个结果显示闭环平台能区分车辆动作带来的响应变化。接下来看看开源驾驶模型在 CARLA 里卡在哪里。', ['二维平台四类闭环首轮结果，2026-11-06。动作干预单独运行。'],
  '图的横轴是自回合开始的时间，圆点标行人起步。晚制动分支在观察窗内未起步，单独列在图下。下表来自另一次对照。双方物理完成指车和人都到达各自的目标，通行权另计。平均双方总延误是每回合双方相对各自无干扰通行的额外用时之和，再在回合间求平均。Wayformer 有一回合超时，3.25 秒是下界。');
body(s, '同一路边起步场景，行人策略固定', 76, 184, 1100, 38, 22);
const axisX = 263, scale = 155;
for (let tick = 0; tick <= 4; tick++) {
  const x = axisX + tick * scale;
  rect(s, x, 222, 1, 110, '#D9D0DA');
  box(s, String(tick), x-12, 336, 26, 27, 18, { color:muted, align:'center' });
}
box(s, '时间（秒）', 909, 335, 155, 28, 18, { color:muted });
for (const [label, time, y] of [['提前制动', 1.2, 243], ['保持车速', 3.8, 286]]) {
  body(s, label, 76, y-6, 166, 35, 22);
  rect(s, axisX, y+8, time*scale, 8, '#A16CA6');
  s.shapes.add({geometry:'ellipse',position:{left:axisX+time*scale-6,top:y+5,width:14,height:14},fill:purple,line:{fill:'none',width:0}});
  box(s, time.toFixed(1)+' s 起步', axisX+time*scale+15, y-4, 155, 35, 22, { bold:true });
}
body(s, '晚制动后停车过近，20 秒观察窗内未起步。', 76, 374, 1128, 36, 22);
table(s, [
  ['基线方法', '接触次数 / 回合数', '双方物理完成', '平均总延误'],
  ['恒速 / 标定规则（各 8 次）', '各 0 / 8', '各 8 / 8', '各 0.87 秒'],
  ['冻结车辆 Wayformer（8 次）', '0 / 8', '7 / 8', '至少 3.25 秒']
], [425,211,230,262], 426, [41,48,48], 21);
box(s, '图中圆点是起步时刻。下表为另行运行的 24 次闭环，通行权判据仍在完善。', 76, 593, 1128, 55, 20, { color: muted });

reuse(21, sections[2], 'CARLA 驾驶与行人动作原型', 10,
  'CARLA 已经跑通车辆控制和行人动作执行。右图给出相同位置轨迹下两种行人动画的驾驶视角。',
  '左上两条是单一初态下的驾驶闭环记录，用于确认场景和预测接口可运行。左下比较折返和侧步动作在脚部支撑阶段的滑移。右图上排折返、下排侧步，左列原生动画、右列动捕动画。两组位置轨迹相同，因此动画更自然与闭环避碰要分别评估。');
s = slide(sections[2], '开源驾驶闭环的失效分析', 31,
  'CARLA 中出现了车和人都停下的情况。SimLingo 持续给出低于制动阈值的速度，控制器因此保持制动。左图这一帧，我们固定画面和其他输入，只换五种行人动作的顺序。一百二十种排列都选第二项。定时恢复也曾发生接触。下一步先稳定行人策略，并统一车辆恢复和执行条件。', ['CARLA 冻结模型停车与互等归因记录，2026-11-06。'],
  '左图是固定输入的真实画面，从行人侧看向自车。右上两组速度分别来自路边与横穿场景，阈值属于原有控制器。右下的 120 是五个候选的全排列数量，该检查只针对这一固定输入。底部说明恢复通行要持续检查车辆路径上是否有人占用。');
picture(s, stalledFrame, 'CARLA 横穿停滞帧，独立行人模型实际输入视角', 76, 206, 468, 310);
box(s, '横穿停滞帧 · 行人模型输入', 76, 531, 468, 37, 20, { color: muted, align:'center' });
heading(s, '自车提案触发制动', 577, 206, 626);
body(s, '路边 0.045 m/s，横穿 0.076 m/s\n均低于官方 0.4 m/s 制动阈值', 577, 257, 626, 78, 25);
line(s, 347, 577, 627);
heading(s, '行人选择受顺序影响', 577, 375, 626);
body(s, '固定左图及其他输入，排列五个候选\n120 种排列全部选列表第 2 项', 577, 426, 626, 83, 25);
footer(s, '定时恢复起步曾发生接触，恢复前需持续检查行人是否占道');

s = slide(sections[3], '同条件对照与模块消融', 32,
  '对照时固定场景、观测、候选和执行器。先用各候选共用的预测做基线，再用按到达时间作判断的规则，最后比较学习式响应。这样可以分清收益来自按候选更新预测，还是来自更复杂的模型。用留出的初态和行人策略复验，比较碰撞、完成率、延误和耗时。', [],
  '第一行给出共用预测的基线。第二行使用每条车辆候选的预计到达时间，按规则更新行人的等待或通行判断。它可以使用和学习式响应相同的候选，检验简单规则是否已经够用。第三行换成学习式预测，比较额外的收益。第四行单独检查信念更新和风险处理的贡献。整车的原生控制成绩另行报告。');
table(s, [
  ['对照组', '对照变量', '评价重点'],
  ['共用预测', '各候选共用恒速、标定规则或冻结预测', '基线完成率、等待和耗时'],
  ['按候选计算的规则', '按各候选到达时间判断对方是否通行', '简单规则能否改善车辆选择'],
  ['学习式响应', '用学习模型替换规则响应', '能否进一步改善完成率与延误'],
  ['模型消融', '分别固定类型权重或更换风险处理', '候选排序、碰撞与候选全部被拒情况']
], [252,435,441], 177, [50,72,72,72,72], 22);
body(s, '固定场景、观测、候选、控制器与安全约束，风险消融单独改变风险处理。', 76, 542, 1128, 49, 23);
footer(s, '先检查碰撞与通行约束，再比较双方完成率、延误和耗时');

reuse(19, sections[3], '闭环评价指标与统计方法', 10,
  '结果按回合统计。先检查碰撞、通行约束和完成率，再比较响应预测质量、双方延误和决策耗时。',
  '三个栏分别回答能否安全完成、有没有预测到行为变化、节约的时间是否值得额外计算。相同初态配对，按参与者和场景类别分层汇报。统计区间按案例来源分组，区分环境重复与训练种子。',
  [[76,251,'接触、重叠与最小间距\n通行约束、双方完成与超时\n应急干预与急减速']]);
reuse(23, sections[3], '研究计划与阶段成果', 16,
  '近期补齐共同基线、通行约束和备份动作，再完成响应校准和规划对照。之后用留出的场景和行人策略验证整车收益，完成论文。谢谢各位老师。',
  '横轴是从 2026 年末到 2028 年春的时间，纵轴是研究与写作任务，横条表示预计开展时间。近期验收是同初态分支可复现，中期验收是校准后的响应能接入规划器，后期验收是开源驾驶模型在留出场景上的安全和效率对照。');

const originalOrder = deck.slides.items;
deck.slides.keep(ordered.map(slide => originalOrder.indexOf(slide)));
deck.slides.reorder(ordered.map(slide => `sl/${slide.id}`));
const output = decodeURIComponent(at('work/draft.pptx').pathname.slice(1));
await (await PresentationFile.exportPptx(deck)).save(output);
for (let i = 0; i < pages.length; i++) {
  const png = await deck.slides.getItem(i).export({ format: 'png', scale: 1 });
  await fs.writeFile(at(`qa/slide-${String(i + 1).padStart(2, '0')}.png`), Buffer.from(await png.arrayBuffer()));
}
await fs.writeFile(at('work/talk.json'), JSON.stringify(pages, null, 2), 'utf8');
