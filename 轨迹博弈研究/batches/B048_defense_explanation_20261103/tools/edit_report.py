from pathlib import Path
from zipfile import ZipFile
from lxml import etree

batch = Path(__file__).resolve().parents[1]
source = batch / 'backup/选题报告.docx'
target = batch / 'output/选题报告.docx'
namespace = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}

paragraphs = {
    '研究的应用价值在于': '本课题希望改善智能体在动态环境中的安全性和通行效率。例如，当对方减速让行时，本车能够判断是否可以通过；当对方继续前进时，本车能够及早调整速度或等待。项目还将形成场景配置、模型接入、轨迹预测、控制和评价工具，供后续实验复用。',
    '第一项研究内容是博弈场景构建': '第一项研究内容是构建博弈场景并表达参与者状态。项目已建立单自车与单行人横穿场景，为双方配置终点和初始状态。后续将从真实驾驶案例中提炼道路关系、参与者运动和动作时序，扩展至会车、汇入和非机动车场景，并记录每个场景的来源、参数和版本。',
    '真实驾驶数据用于发现有研究价值的博弈结构。': '真实驾驶数据用于发现值得研究的交通场景。已有工作根据速度和方向变化提取行人起步、停步、转向与折返事件，并检查轨迹连续性。后续将结合画面与车辆轨迹，整理道路关系、参与者的相对位置和速度、共享空间与动作时序，形成可追溯的场景记录。',
    '已核对SimLingo的代码、权重、传感器配置和CARLA版本': '已核对SimLingo的代码、权重、传感器配置和CARLA版本，并在四类场景中各完成一次驾驶测试。后续将在更多场景测试其任务能力与运行成本，保留视觉、导航和车辆状态输入，以及路线、速度轨迹到控制器的执行链。博弈决策模块接收可用感知状态与模型原有计划，返回调整后的路线和速度计划，由同一控制器执行。',
    '软件由场景、观测、信念、候选响应、行动选择、调度、运动生成、控制和评价等模块组成。': '软件由场景、观测、信念、响应预测、行动选择、调度、运动生成、控制和评价等模块组成。运行器使用统一时钟：物理步长50毫秒，观测周期100毫秒，行为决策周期250毫秒，控制逐物理帧更新。CARLA行人运动计划可在每帧读取实际速度和位置后重新计算。行动经过反应延迟后生效，控制效果在下一帧反馈；运行记录关联观测、信念、候选行动、计划和实际运动。',
    '首轮计划设置4回合固定策略接入': '首轮CARLA测试已完成4回合接入检查、8回合规则与信念策略对照，以及4回合重复运行。后续将改变初始距离、速度、参与者偏好和反应延迟，扩展场景。正式测试前固定配置，并按来源案例和布局模板划分开发集与测试集。',
    '前期已完成轨迹博弈文献调研和真实驾驶候选案例的质量审查': '前期已完成轨迹博弈文献调研和部分真实驾驶案例的质量检查，并在CARLA中测试开源SimLingo。普通行驶、跟车、行人横穿和自行车横穿四类场景各设置三组初态，共12回合，其中9回合到达终点、3回合停车超时。碰撞传感器未记录接触，自行车场景出现过一帧包围盒重叠。',
    '已完成18个模块的代码骨架和单车单行人CPU闭环先导': '项目已实现单车单行人场景所需的观测、行为判断、运动生成、控制和评价模块。CARLA测试共完成16回合，其中包括8回合规则与信念策略对照，以及4回合重复运行。16回合中双方均到达目标，未记录车辆与行人接触或包围盒重叠；4例重复的轨迹、控制和决策结果逐帧一致。随后项目根据实测速度标定行人运动响应，4个留出回合均完成双方任务。',
    '2026年10月至12月：': '2026年10月至12月：完善文献综述与开题材料，审查真实案例，完成单车单行人场景与基础软件实现，并检查CARLA控制和运行记录。',
    '2026年12月至2027年2月：': '2026年12月至2027年2月：扩展单车单行人场景，比较不同距离、速度和参与者行为下的结果，标定行人的运动过程，并建立普通预测规划对照。',
}

with ZipFile(source) as archive:
    infos = archive.infolist()
    parts = {info.filename: archive.read(info.filename) for info in infos}
root = etree.fromstring(parts['word/document.xml'])
found = set()
for paragraph in root.xpath('//w:p', namespaces=namespace):
    texts = paragraph.xpath('.//w:t', namespaces=namespace)
    old = ''.join(text.text or '' for text in texts)
    for prefix, replacement in paragraphs.items():
        if old.startswith(prefix):
            if prefix in found:
                raise ValueError(f'Duplicate paragraph: {prefix}')
            texts[0].text = replacement
            for text in texts[1:]:
                text.text = ''
            found.add(prefix)
if found != set(paragraphs):
    raise ValueError(f'Missing paragraphs: {set(paragraphs) - found}')
parts['word/document.xml'] = etree.tostring(root, encoding='utf-8', xml_declaration=True, standalone=True)
with ZipFile(target, 'w') as archive:
    for info in infos:
        archive.writestr(info, parts[info.filename])
print(f'Updated {len(found)} paragraphs: {target}')
