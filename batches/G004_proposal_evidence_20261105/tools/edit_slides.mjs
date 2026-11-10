import fs from 'node:fs/promises';
import { FileBlob, PresentationFile } from 'file:///C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/@oai/artifact-tool/dist/artifact_tool.mjs';

const root='D:/Grad/轨迹博弈研究';
const batch=`${root}/batches/G004_proposal_evidence_20261105`;
const p=await PresentationFile.importPptx(await FileBlob.load(`${batch}/backup/开题答辩_图解优化版.pptx`));
const set=(id,text)=>{p.resolve(id).text=text;};
set('sh/nu58f2hs','方法候选、闭环架构与实施步骤');
set('sh/8rqxw3q5','搭建场景与软件');
set('sh/a14rmhgb','在相同场景和参与者目标下，比较两种方法的表现');

set('sh/pc76hkr2','自车根据观测估计对方行为，预测不同候选动作引起的响应。');
set('sh/v2tcn650','向开源驾驶模型接入辅助决策，并比较常规微调与响应辅助训练。');
set('sh/yhkbe1o7','研究切入点：自车动作如何影响对方响应与通行结果');
const literature=p.resolve('tb/m94nadsn');
literature.cells.set(1,2,'按参与者类型组织状态，预测不同动作下的响应');
literature.cells.set(2,2,'比较不同响应模型对轨迹选择的影响');
literature.cells.set(3,2,'比较推演轮次对效果和耗时的影响');
literature.cells.set(4,2,'执行不同动作，检验预测与实际响应');
literature.cells.set(5,2,'测试原模型，并按场景分析驾驶表现');
const methods=p.resolve('tb/mxgvador');
methods.cells.set(1,1,'根据共享区占用和到达时间决定通行');
methods.cells.set(1,2,'作为基线，检查简单规则的表现');
methods.cells.set(2,1,'假设对方通过或让行，按观测更新概率');
methods.cells.set(2,2,'检查行为估计如何影响自车选择');
methods.cells.set(3,1,'根据双方目标，有限步推演行动与响应');
methods.cells.set(3,2,'分析等待成本如何影响通行顺序');
methods.cells.set(4,1,'根据历史与自车候选，预测对方多种轨迹');
methods.cells.set(4,2,'刻画不同场景下多样化的对方响应');
const comparisons=p.resolve('tb/qdszm98j');
comparisons.cells.set(3,1,'规则或学习预测均以自车动作为条件');
comparisons.cells.set(3,2,'动作条件是否改变选择和结果');
comparisons.cells.set(4,1,'对双方候选动作进行有限步推演');
comparisons.cells.set(4,2,'推演深度对通行顺序和耗时的影响');
comparisons.cells.set(5,1,'比较常规微调与加入响应预测的微调');
comparisons.cells.set(5,2,'响应预测训练目标带来的变化');

// 将数据来源、轨迹统计与场景中的动作对照写在同一张流程页。
set('sh/6h0fypgb','道路轨迹');
set('sh/tkby9kzm','Argoverse 2：初筛案例\n拟申请inD\nTUMDOT-ING备选');
set('sh/98rehwve','筛选案例');
set('sh/m5gvmhwn','对齐时间并检查轨迹\n筛选过街、停步与汇入');
set('sh/zipwbmdc','CARLA场景');
set('sh/kfixwbe1','重建相近道路和初态\n用运动统计标定行为');
set('sh/6twve1oz','动作对照');
set('sh/5sne5wne','固定初态，保持或减速\n观察对方响应与通行顺序');
set('sh/kredcr6t','道路轨迹与动作素材');
set('sh/jq5w365o','道路轨迹用于场景设计与行为标定\nCMU动作库与HOLD：已接入折返和侧步\n行为层选择动作，执行层跟踪位移，动画层映射骨骼');
set('sh/i5wva1o3','按路口或录制批次划分开发与留出场景');
p.resolve('nt/fu1gfa1s').text='课题拟申请inD非商业研究数据；备选TUMDOT-ING可按CC BY-NC 4.0许可下载使用。两套数据均待获取与核验。先按轨迹编号与时间对齐，结合地图筛选行人等待、起步、停步、自行车横穿和车辆汇入，记录速度、距离、冲突区进出时刻及通行顺序。再用道路关系、初态和运动统计生成CARLA场景。按路口或录制批次划分开发与留出场景。同一初态下分别执行保持速度和减速，观察对方反应。道路轨迹用于场景与行为标定；CMU和HOLD动捕提供姿态与短程位移。\n\n来源\nhttps://levelxdata.com/ind-dataset/\nhttps://www.mos.ed.tum.de/en/vt/forschung/datensaetze/tumdot-ing/\nhttps://mocap.cs.cmu.edu/\nhttps://github.com/rai-opensource/hold';

// 阶段名称直接描述工作，删除内部代号。
set('sh/q50nydsj','研究实施步骤');
set('sh/o3i5w3ad','过街场景与行为检查');
set('sh/1076lobm','扩展CARLA场景');
set('sh/t8fy5k3i','方法比较与适配');
set('sh/p4r6p8by','检查行人如何观测车辆、\n选择行动并控制运动');
set('sh/gzy5s3a1','逐帧记录观测、行动与反馈\n检查行动生效时机');
set('sh/hcfy9k3u','根据道路轨迹扩展参与者\n检查运动跟踪与碰撞记录');
set('sh/u9ofyp43','统计接触、通行顺序与完成情况\n对关键场景重复测试');
set('sh/876xwfmx','比较规则、博弈与学习方法\n测试模型适配和泛化');
set('sh/lkvy103m','对照行动选择与闭环结果\n比较决策开销和关键消融');
p.resolve('nt/hgzapcr6').text='先在自车与过街行人场景中检查观测、行为判断和运动控制。再结合道路轨迹扩展车辆汇入、行人和非机动车场景，检查动作执行与碰撞记录。最后比较不同预测和博弈方法，开展训练与泛化评价。行人过街原型和部分模型对照已经运行，真实道路数据尚待获取。';

p.resolve('nt/jetc3ut0').text='图示参与者根据自身观测更新目标与行为判断，比较候选行动及可能响应，经延迟与运动模块生成计划并执行，随后重新观测。已完成的过街原型中，自车按预设动作行驶，行人使用规则或信念策略。各环节按统一时钟运行，并记录实际执行结果。';
set('sh/gj25cry9','开源驾驶数据与仿真示范\n补充偏离状态、恢复与重新决策');
set('sh/uh0na1g3','已接入SimLingo；继续比较辅助方法与运行成本');
p.resolve('nt/8f2psfyx').text='SimLingo官方权重已接入CARLA。原模型接收视觉、导航及车辆状态并直接输出控制；当前辅助组使用模型建议速度与统一纵向执行器，并读取带延迟的仿真状态。后续比较原生控制、辅助方案和模型微调，单独说明输入及控制接口。训练部分匹配数据和预算，并保留普通驾驶任务评价。\n\n来源\nhttps://arxiv.org/abs/2503.09594\nhttps://github.com/RenzKa/simlingo';
p.resolve('nt/vaxsvy10').text='固定规则与普通预测提供基础对照；普通预测和动作条件响应预测使用相同候选、代价、观测、控制器和时间预算，比较响应模型对动作与结果的影响。学习式预测替换规则响应模型；显式推演在相同响应假设下改变推演深度。SimLingo原生控制与辅助组的控制接口分别列出，辅助组之间匹配条件。训练实验匹配数据来源、样本规模和预算，比较常规微调与响应辅助训练。';

// 用现有主驾帧展示行人姿态；每组比较对应的变量和结果写在页面和备注中。
set('sh/vitozqt8','驾驶闭环测试');
const driving=p.resolve('sh/ahk7qls3');
driving.position={left:76,top:212,width:590,height:195};
driving.text='原模型控制自车，正常过街时双方完成；\n行人静止在车道时，自车与其发生接触。\n短间隙汇入中，恒速预测辅助组发生接触；\n逐候选响应预测辅助组中双方完成通行。';
driving.text.style={fontSize:22,typeface:'微软雅黑',color:'#29252D',alignment:'left'};
const heading=p.resolve('sh/xkbq10be');
heading.text='行人姿态测试';
heading.position={left:76,top:435,width:480,height:45};
const motion=p.resolve('sh/wj2psvat');
motion.position={left:76,top:493,width:650,height:126};
motion.text='所选支撑段，脚趾最大水平滑移：\n折返：32.7 → 4.9 cm；侧步：8.3 → 3.1 cm\n同轨迹复验中，四回合均在 1.10 s 接触';
motion.text.style={fontSize:22,typeface:'微软雅黑',color:'#29252D',alignment:'left'};
const slide=p.resolve('sl/nid43ytk');
const bytes=await fs.readFile(`${root}/batches/B081_carla_walker_mocap_20261105/work/check/pose_comparison.png`);
slide.images.add({blob:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),contentType:'image/png',alt:'相同行人位置轨迹的主驾画面，上排折返、下排侧步，左侧原生姿态、右侧动捕姿态',fit:'contain',position:{left:707,top:165,width:480,height:271}});
const caption=slide.shapes.add({geometry:'textbox',name:'主驾画面对照说明',position:{left:707,top:444,width:480,height:60},fill:'none',line:{style:'solid',fill:'none',width:0}});
caption.text='相同行人位置轨迹下的主驾画面\n上：折返；下：侧步。左：原生；右：动捕';
caption.text.style={fontSize:19,typeface:'微软雅黑',color:'#29252D',alignment:'center'};
const foot=slide.shapes.add({geometry:'textbox',name:'驾驶测试条件',position:{left:707,top:556,width:480,height:55},fill:'none',line:{style:'solid',fill:'none',width:0}});
foot.text='每个驾驶场景采用一个初始状态\n辅助方法读取带延迟的仿真状态';
foot.text.style={fontSize:19,typeface:'微软雅黑',color:'#68646C',alignment:'left'};
p.resolve('nt/nid43ytk').text='SimLingo官方权重已经接入CARLA。原生控制在正常过街场景完成，在行人静止于车道的场景发生接触，在短间隙汇入场景超时。汇入的辅助决策比较中，恒速预测辅助发生接触，逐候选响应预测辅助让汇入车先行，双方完成任务。两个辅助组使用同一模型建议速度、候选、安全条件、代价与控制器，读取两帧延迟的仿真位置、速度和轮廓。各场景目前各一个初态，后续增加初态、种子和对方策略。原模型和辅助组使用不同纵向控制接口，应分别说明。正常过街中原生控制10.80秒，逐候选辅助12.90秒。\n\n右图为固定行人位置轨迹时的主驾画面：上排弧线折返，下排侧步；左列CARLA原生姿态，右列动捕姿态。选定短时支撑段的脚趾水平滑移分别为32.7降至4.9厘米、8.3降至3.1厘米；折返初段最大跟踪偏差约21厘米。固定车辆与行人轨迹、交换姿态组运行顺序后，四回合均在1.10秒发生接触。姿态影响主驾画面，在该初态下接触时刻一致。后续再测试驾驶模型能否使用姿态线索。\n\n来源\nhttps://github.com/RenzKa/simlingo\nhttps://mocap.cs.cmu.edu/\nhttps://github.com/rai-opensource/hold';

const dataNotes=p.resolve('nt/fu1gfa1s');
dataNotes.text=dataNotes.text.replace('两套数据均待获取与核验。','两套数据均待获取与核验。Argoverse 2可按CC BY-NC-SA 4.0许可匿名下载；课题已从中初步筛选车人和车骑案例，用于设计仿真场景。')+'\nhttps://www.argoverse.org/av2.html';

await (await PresentationFile.exportPptx(p)).save(`${batch}/work/draft.pptx`);
console.log('saved draft');
