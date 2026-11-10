from pathlib import Path
from zipfile import ZipFile

from lxml import etree


batch = Path(__file__).resolve().parents[1]
source = batch / 'backup/论文工作计划表.docx'
target = batch / 'output/论文工作计划表.docx'
ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}

changes = [
    (
        '已具备文献检索、软件开发和数据分析条件，完成真实案例初步审查、开源模型闭环先导及单车单行人架构设计。',
        '本课题已具备文献检索、软件开发和数据分析条件，完成真实案例初步审查及开源驾驶模型仿真测试。课题在预研阶段搭建了最小可行原型（MVP）场景：自车沿道路行驶，行人横穿道路。',
    ),
    (
        '主要实验采用CARLA和开源驾驶模型；首版按双方独立目标、有限观测、统一时钟和行动延迟组织闭环，后续扩展交通场景与开源多机械臂任务。',
        '课题主要使用CARLA和开源驾驶模型开展实验。在这一场景中，课题为自车和行人分别设置目标，并按照统一时钟模拟观测、决策、行动延迟和运动过程。后续课题将扩展交通场景，并在开源多机械臂任务中验证有关方法。',
    ),
    (
        '已具备GPU计算环境及CARLA运行基础。后续依据实测运行成本安排场景采集、模型推理和训练，保存配置、控制与评价记录。',
        '本课题已具备GPU计算环境及CARLA运行基础。课题将依据实测运行成本安排场景采集、模型推理和训练，并保存配置、控制与评价记录。',
    ),
    (
        '2026.10—2026.12  完成文献综述、真实案例审查和开题材料；实现单车单行人的观测、信念、行动与运动闭环，完成CPU案例和CARLA接入检查。',
        '2026.10—2026.12  课题将完成文献综述、真实案例审查和开题材料；搭建自车与过街行人相遇的场景，检查观测、行为决策和运动控制，并完成CPU案例检查与CARLA接入。',
    ),
    (
        '2026.12—2027.02  完成规则与信念策略配对实验，核对行动延迟、控制跟踪和双方任务结果；扩展基础场景，建立普通预测规划对照。',
        '2026.12—2027.02  课题将扩展行人规则与信念策略的配对实验，改变场景参数并检查行动延迟、控制跟踪和双方任务结果；同时为自车建立普通预测规划对照。',
    ),
    (
        '2027.03—2027.05  研究对方响应预测与轨迹选择，完成开发场景数据采集、小规模微调和方法比较；固定主要方法、训练配置与评价版本。',
        '2027.03—2027.05  课题将研究对方响应预测与轨迹选择，完成开发场景数据采集、小规模微调和方法比较，选择主要方法并确定训练配置与评价方式。',
    ),
    (
        '2027.06—2027.08  完成正式驾驶实验、关键消融、行为泛化及噪声和时延测试，统计安全、完成、等待及运行开销，形成主要结果。',
        '2027.06—2027.08  课题将开展正式驾驶实验、关键消融和泛化测试，检查观测噪声与时延的影响，并统计双方安全、任务完成、等待时间及运行开销。',
    ),
    (
        '2027.09—2027.10  复现开源多机械臂规划任务，开展共享空间交互延伸实验；补齐核心证据、代码和复现资料，完成论文实际研究工作。',
        '2027.09—2027.10  课题将复现开源多机械臂规划任务，在共享空间中研究机械臂的避让与通行顺序，并整理核心证据、代码和复现资料，完成论文研究工作。',
    ),
    (
        '2027.11—2028.02  整理研究检查材料，完成论文初稿、导师反馈修改、图表和软件文档；预计2028年2月完成论文稿。',
        '2027.11—2028.02  课题将完成论文初稿，根据导师意见修改，并整理研究材料、图表和软件文档；预计2028年2月完成论文稿。',
    ),
    (
        '2028年春季学期  按学校安排完成评阅修改、成果整理与答辩准备。',
        '2028年春季学期  课题将根据评阅意见修改论文，整理成果并准备答辩。',
    ),
]

with ZipFile(source) as archive:
    infos = archive.infolist()
    parts = {info.filename: archive.read(info.filename) for info in infos}

root = etree.fromstring(parts['word/document.xml'])
paragraphs = root.xpath('//w:p', namespaces=ns)
for old, new in changes:
    matches = []
    for paragraph in paragraphs:
        nodes = paragraph.xpath('.//w:t', namespaces=ns)
        text = ''.join(node.text or '' for node in nodes)
        if old in text:
            matches.append((nodes, text))
    if len(matches) != 1:
        raise ValueError(f'Expected exactly one occurrence: {old} ({len(matches)})')
    nodes, text = matches[0]
    start = text.index(old)
    end = start + len(old)
    offset = 0
    inserted = False
    for node in nodes:
        value = node.text or ''
        left, right = offset, offset + len(value)
        if left < end and right > start:
            node.text = value[:max(0, start-left)] + (new if not inserted else '') + value[max(0, end-left):]
            inserted = True
        offset = right
    if not inserted:
        raise ValueError(f'Failed to replace: {old}')

parts['word/document.xml'] = etree.tostring(root, encoding='utf-8', xml_declaration=True, standalone=True)
with ZipFile(target, 'w') as archive:
    for info in infos:
        archive.writestr(info, parts[info.filename])

print(f'Revised {len(changes)} passages: {target}')
