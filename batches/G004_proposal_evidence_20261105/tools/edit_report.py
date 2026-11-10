from copy import deepcopy
from pathlib import Path
import re
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt
from docx.text.paragraph import Paragraph

root = Path(r'D:/Grad/轨迹博弈研究')
batch = root / 'batches/G004_proposal_evidence_20261105'
doc = Document(batch / 'backup/选题报告.docx')


def paragraph_start(prefix):
    matches = [p for p in doc.paragraphs if p.text.startswith(prefix)]
    if len(matches) != 1:
        raise ValueError((prefix, len(matches)))
    return matches[0]


def replace(prefix, text):
    p = paragraph_start(prefix)
    if not p.runs:
        raise ValueError(prefix)
    p.runs[0].text = text
    for run in p.runs[1:]:
        run.text = ''
    return p


def after(anchor, text, source=None):
    source = source or anchor
    node = OxmlElement('w:p')
    if source._p.pPr is not None:
        node.append(deepcopy(source._p.pPr))
    anchor._p.addnext(node)
    p = Paragraph(node, anchor._parent)
    run = p.add_run(text)
    if source.runs and source.runs[0]._r.rPr is not None:
        run._r.insert(0, deepcopy(source.runs[0]._r.rPr))
    return p


def figure_after(anchor, image, caption, alt):
    node = OxmlElement('w:p')
    anchor._p.addnext(node)
    p = Paragraph(node, anchor._parent)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Cm(0)
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.keep_with_next = True
    pic = p.add_run().add_picture(str(image), width=Cm(12.8))
    pic._inline.docPr.set('descr', alt)
    label = after(p, caption)
    label.alignment = WD_ALIGN_PARAGRAPH.CENTER
    label.paragraph_format.first_line_indent = Cm(0)
    label.paragraph_format.space_before = Pt(0)
    label.paragraph_format.space_after = Pt(6)
    label.paragraph_format.keep_together = True
    label.runs[0].font.name = '宋体'
    label.runs[0].font.size = Pt(10.5)
    label.runs[0]._element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), '宋体')
    return label


replace('课题拟以CARLA为主要实验平台',
    '课题拟以CARLA为主要实验平台，参考真实道路轨迹中的道路关系与行为变化设计闭环场景，使用开源自动驾驶模型开展测试与适配。车辆、行人和骑行者在仿真中根据环境变化行动，研究者可以改变自车动作并观察对方反应。开源多机械臂场景用于复现既有研究，并进一步检查博弈决策在另一类运动约束下的适用情况。')
replace('视觉语言动作模型将视觉、导航指令和车辆状态映射为动作',
    '视觉语言动作模型（Vision-Language-Action，VLA）将视觉、导航指令和车辆状态映射为动作，为端到端自动驾驶提供了新的实现路径。开源模型已经能够在仿真环境中行驶，并根据新观测持续调整动作，这样的运行过程称为闭环。在某一交通局面中，模型如何判断对方、怎样调整动作，以及调整是否有效，仍需要通过可控制的实验分析。对于持续变化的交通环境，轨迹预测误差可能影响本车的完成时间，也可能增加其他车辆的延误，需要同时考察这些影响。[10-12]')
replace('第三项研究内容是开源驾驶模型的测试与适配',
    '第三项研究内容是开源驾驶模型的测试与适配。本课题已将SimLingo官方权重接入CARLA，并在过街和汇入场景中测试原模型与速度决策辅助。后续将比较不同响应预测方法，并研究如何利用仿真中采集的交互数据微调模型。')

p = replace('真实驾驶数据用于发现值得研究的交通场景',
    '真实道路轨迹可用于了解参与者如何接近和通过路口。课题拟优先申请非商业研究用途的inD数据集：该数据集包含德国四处路口的车辆、行人和自行车轨迹，并提供记录道路与车道关系的OpenDRIVE和Lanelet2格式地图。备选的TUMDOT-ING包含德国三处路口的多类道路参与者轨迹，以CC BY-NC 4.0许可提供研究下载。这两套数据均待获取和核验。[20-21]')
p = after(p, 'Argoverse 2包含车辆、行人和骑行者轨迹及地图，可按CC BY-NC-SA 4.0许可匿名下载。课题已从中初步筛选车人和车骑案例，用于设计仿真场景。正式研究将比较数据覆盖与许可，确定取材范围。[22]')
p = after(p, '获得数据后，课题将按轨迹编号与时间对齐道路参与者的位置、速度和朝向，结合地图确定可能共同占用的冲突区域，筛选行人等待、起步、停步、自行车横穿和车辆汇入等片段。每个案例记录接近速度、距冲突区的距离、双方进出冲突区的时刻和通行先后，并检查缺帧、轨迹连续性与低速位置抖动。研究者将抽样查看地图及轨迹，确认场景关系和事件时序。')
p = after(p, '课题将从筛选片段中提取道路几何、参与者初始状态及速度、等待时间等统计，在CARLA中搭建道路关系相近的场景，设置具有独立目标的闭环参与者，并用这些统计标定其行为。研究者将在相同初态下分别让自车保持速度和减速，观察对方动作、进出冲突区时刻与通行顺序是否改变。场景按路口或录制批次划分开发与留出部分，同一来源的衍生场景保留在同一组。')
p = after(p, '为了让行人的姿态与短程移动更接近真实动作，课题还使用人体动作捕捉素材。道路轨迹提供场景关系和行为统计，动捕素材提供身体姿态与短程位移。课题已将卡内基梅隆大学（CMU）动作库的弧线折返和HOLD数据集的侧步接入CARLA；后者由RAI Institute与Boston Dynamics发布，采用CC BY 4.0许可。[23-24]')
after(p, '在实现中，行为层根据观测选择“等待”“通过”或“退回”等动作，运动执行层跟踪素材中的骨盆短程轨迹，动画层将素材骨骼姿态映射到CARLA行人。仿真按帧记录车辆物理状态、行人位置和碰撞回执，以便分别检查动作选择、位置执行和画面表现。')

replace('CARLA场景使用现有地图和交通参与者模型',
    '目前，课题已使用CARLA现有地图和交通参与者模型搭建自车与过街行人相遇的原型场景：自车沿道路行驶，行人横穿道路。研究者可以改变自车动作，观察行人是否改变起步、等待和通行时机。后续将结合道路轨迹扩展会车、汇入、非机动车及多方场景，并设置低冲突、需要等待和存在多种通行选择的条件。')
replace('场景中的其他参与者由独立策略控制',
    '场景中的其他参与者由独立策略控制，持有自己的目标和风险偏好，并根据可见范围内的观测与运动历史判断对方。正式实验将使用不同的布局、参数和策略组合，测试方法在新道路位置和新行为组合下的表现。')
replace('课题已核对SimLingo的代码、权重、传感器配置和CARLA版本',
    '课题已将SimLingo官方代码和权重接入CARLA。模型接收摄像头图像、定位信息、惯性测量单元（IMU）数据、车速和导航信息，输出油门、制动和转向；辅助方案保留模型的转向和建议速度，在纵向比较候选速度并交由统一控制器执行。惯性测量单元提供加速度、角速度等运动信息。辅助模块目前使用带延迟的仿真位置、速度和目标轮廓。原模型和辅助组的纵向执行方式不同，因此结果按各自控制方式分别报告。')
replace('除了外接决策，课题还将测试模型能否通过交互数据微调',
    '除了外接决策，课题还将测试模型能否通过交互数据微调改善驾驶表现。训练数据拟由符合许可要求的开源驾驶数据和仿真交互数据组成；道路轨迹用于设计和标定仿真场景。课题将使用经过任务完成能力检查的开源专家策略或规划方法执行目标场景，记录摄像头画面、导航信息、实际动作、对方响应和任务结果。课题还将收集原模型闭环运行中偏离常见轨迹的状态，补充恢复和重新决策示范，使训练覆盖模型实际可能遇到的局面。')
replace('模型接入与训练比较：',
    '模型接入与训练比较：课题分别测试SimLingo原模型、使用模型建议速度与统一执行器的对照组，以及加入不同预测方式的辅助组。辅助组共用候选动作、安全条件、代价和控制器，只改变对对方运动的预测；原模型保留原生控制，并单列控制接口。各组使用相同场景与初始条件，记录各自可获得的信息。训练实验使用相同来源和规模的数据，比较常规微调与增加响应预测辅助目标的微调，观察目标场景和普通驾驶任务的表现。')
replace('实验分为两个相互衔接的阶段。',
    '预研阶段先检查场景和参与者能否稳定运行，确认行人是否会随自车动作改变行为，并初步比较自车的两种预测辅助。接下来，课题将在更多初态与参与者策略下比较自车规划方法，分析响应预测、博弈推演和模型适配对安全与通行效率的影响。')
replace('第一，真实案例与仿真条件之间需要建立可检查的联系',
    '第一，真实案例与仿真条件之间需要建立可检查的联系。课题将记录数据来源、道路关系、参与者状态、动作时序和质量检查结果，并结合地图及轨迹检查场景结构。对存在时间错位、轨迹中断及低速位置抖动的片段，课题将分别处理，并通过分层抽检评估案例质量。')

p = replace('本课题已完成轨迹博弈文献调研和部分真实驾驶案例的质量检查',
    '预研已在CARLA中搭建车人、车辆汇入和车骑等场景，并通过改变相同初始条件下的自车动作，检查其他参与者的响应。行人、汇入车辆和骑行者能够根据各自的观测作出决策并执行动作。课题还建立了逐帧记录观测、候选行动、控制命令和实际运动的评价流程，用于分析实验结果和定位失败原因。')
p = replace('项目曾使用早期原型在行人和自行车场景中开展36回合主对照',
    '开源SimLingo官方权重已进入CARLA闭环。在三个固定初态的原模型测试中，车辆在正常过街场景完成通行，在行人静止于车道的场景发生接触，在短间隙汇入场景超时。在汇入场景的辅助决策比较中，恒速预测组发生接触，逐候选响应预测组让汇入车先行，双方均完成任务；两个辅助组共用模型给出的建议速度、候选、安全条件、代价和执行器。正常过街场景中，原生控制用时10.80秒，逐候选辅助用时12.90秒。以上每个场景目前各测试一个初态，后续将扩大初态、种子和对方策略。')
p = replace('项目已实现自车与过街行人相遇场景所需的观测、行为判断',
    '课题已将行人的折返和侧步动作接入CARLA，并改进行走过程中的动作衔接与落脚稳定性。图3对比了相同行人位置轨迹下的原生姿态与动捕姿态。在选定的短时支撑段，折返动作的脚趾水平滑移由32.7厘米降至4.9厘米，侧步由8.3厘米降至3.1厘米。固定车、人轨迹并交换姿态组的运行顺序后，四个回合均在1.10秒发生接触，主驾画面随姿态改变。课题将进一步测试驾驶模型能否利用行人姿态。')
caption = figure_after(p, root / 'batches/B081_carla_walker_mocap_20261105/work/check/pose_comparison.png',
    '图3  相同行人轨迹下的主驾画面对照\n上：弧线折返；下：侧步。左：CARLA原生姿态；右：动捕姿态。',
    '主驾画面中比较同一行人位置轨迹的原生与动捕姿态。上排为折返、下排为侧步，左列原生姿态，右列动捕姿态。')

replace('2026年10月至12月：',
    '2026年10月至12月：课题将完善文献综述与开题材料，申请并核验道路轨迹数据，完成过街和汇入场景及基础软件的实现，检查CARLA控制、行人动作和运行记录。')
replace('2026年12月至2027年2月：',
    '2026年12月至2027年2月：课题将依据道路轨迹统计扩展场景，比较不同距离、速度和参与者行为下的结果，继续标定行人运动，并完善普通预测与响应预测的自车对照。')

refs = [
    '[20] LEVELXDATA. inD Dataset[EB/OL]. [2026-11-05]. https://levelxdata.com/ind-dataset/',
    '[21] TECHNICAL UNIVERSITY OF MUNICH. TUMDOT-ING Dataset[EB/OL]. [2026-11-05]. https://www.mos.ed.tum.de/en/vt/forschung/datensaetze/tumdot-ing/',
    '[22] WILSON B, QI W, AGARWAL T, et al. Argoverse 2: Next Generation Datasets for Self-Driving Perception and Forecasting[C]//NeurIPS Datasets and Benchmarks. 2021. https://www.argoverse.org/av2.html',
    '[23] CARNEGIE MELLON UNIVERSITY GRAPHICS LAB. CMU Graphics Lab Motion Capture Database[DB/OL]. [2026-11-05]. https://mocap.cs.cmu.edu/',
    '[24] RAI INSTITUTE, BOSTON DYNAMICS. HOLD: Humanoid Omniskill Loco-manipulation Dataset[DB/OL]. 2026. https://github.com/rai-opensource/hold',
]
last = paragraph_start('[19] HA H, XU J, SONG S. Decentralized')
for reference in refs:
    last = after(last, reference)

for paragraph in doc.paragraphs:
    if re.match(r'^\[\d+\]', paragraph.text):
        paragraph.paragraph_format.space_after = Pt(1)

out = batch / 'output/选题报告.docx'
doc.save(out)
print(out)
