from pathlib import Path
from lxml import etree as E
import json,re
root=Path(__file__).resolve().parents[3]
batch=root/'batches/B046_thesis_polish_20261102'
out=batch/'work/figures';out.mkdir(exist_ok=True)
items={
'plans/figures/软件架构_v2.svg':{
'共享运行核心 v2':'轨迹博弈运行架构',
'cli → configuration → runtime；模块标识对应实际Python文件':'入口：cli → configuration → runtime',
'数据与协议':'共享数据与接口',
'候选响应预测':'响应预测',
'候选 → 分支轨迹与概率':'候选对应的响应轨迹与概率',
'延迟生效':'行动延迟调度',
'共同SimulatorPort':'SimulatorPort 仿真接口',
'记录完整决策与执行链':'决策与执行记录',
},
'plans/figures/NPC决策架构_v2.svg':{
'NPC的信念与行动决策':'NPC信念与行动',
'私有目标与偏好、有限历史、候选条件响应共同形成唯一意图':'',
'候选与收益评估':'候选行动评分',
'唯一意图及反应延迟':'意图延迟生效',
'自己的目标 · 等待与风险偏好':'私有目标与偏好',
'自己的候选运动展开':'自身候选运动预演',
'behavior.BeliefPolicy：进度 + 等待 + 风险 + 运动努力 + 切换代价':'behavior.BeliefPolicy：进度、等待、风险、运动努力与切换代价',
'新版本承接实际运动状态；预测展开与正式NPC分别持有状态':'新意图承接实际运动；假想展开使用独立状态',
},
'plans/figures/时序与运动阶段_v2.svg':{
'时间契约与退让阶段':'行动延迟与退让阶段',
'合成时序：50毫秒一帧，正式行动反应延迟5帧':'示例：物理步长50毫秒，行动延迟5帧',
'motion.MotionGenerator：以自己的实际反馈推进阶段':'motion.MotionGenerator：根据实际反馈推进退让',
'DECELERATE':'DECELERATE 减速','TURN':'TURN 调向','RETREAT':'RETREAT 退让','DWELL':'DWELL 驻留',
'TURN：小速度调向，依据实际行进方向及容差结束；身体朝向与参考方向分别记录。':'TURN：小速度调向，按实际行进方向判断完成；分别记录身体朝向与参考方向。',
'临时目标到达后由behavior重新选择恢复通行，最终任务独立评价。':'到达临时目标后，behavior选择等待或恢复最终任务。',
},
'documents/figures/01_博弈场景与原型.svg':{
'博弈场景与原型':'会车中的动作与响应',
'窄路会车设计示意：观察实际运动，更新对方响应的判断':'',
'双方分别以通过道路为目标':'',
'共享区内发生通行竞争':'',
'P0需要表达的过程':'交互闭环',
},
'documents/figures/02_预研与研究路线.svg':{
'从研究问题到三层原型，每层形成后续投入的依据':'',
'P0  二维博弈推演':'P0  单车单行人闭环',
'实现独立参与者与固定步长':'配置私有目标与有限观测',
'连通候选、响应、执行和记录':'贯通信念、候选、延迟与运动',
'P1  CARLA与开源模型接入':'P1  CARLA闭环验证与扩展',
'会车、车人、车骑  →  混合交通与遮挡':'先验证车人横穿，再扩展参与者',
},
'documents/figures/03_闭环组件架构.svg':{
'闭环组件架构':'开源模型增强闭环 后续方案',
'候选轨迹在预测器内部使用；对方策略依据实际运动形成的观测产生动作。':'候选用于内部推演；他方依据实际运动更新行动。',
},
'documents/figures/04_单步执行时序.svg':{
'固定帧观测后计算各方动作，提交控制，再推进到下一帧':'统一物理时钟，各模块按周期更新',
'名义计划与可用状态':'可用观测与生效计划',
'候选 → 响应 → 评分':'信念与候选响应评分',
'选中计划，经控制器生成控制':'生效计划经控制器生成控制',
'各方控制就绪，推进固定步长':'批量下发控制并推进物理帧',
'帧t+1：进入下一次观察与规划':'帧t+1：回读控制效果与新状态',
},
'documents/figures/05_数据与实验架构.svg':{
'按案例来源分组，配对运行连接响应、选择与任务结果':'',
'场景与策略版本、输入权限、计划请求、实际动作、种子、终止原因与指标':'场景版本、输入权限、实际动作、随机种子与任务结果',
},
'documents/figures/06_原型部署架构.svg':{
'恢复实验后的部署设计：计算节点内完成控制闭环，本地负责配置与分析':'计算节点完成控制闭环，本地负责配置与分析',
'开源模型适配器':'开源模型适配器（后续）',
'按开源模型版本配置':'世界状态与接触事件',
},
'documents/figures/07_异质交通博弈场景.svg':{
'实验设计：从两方博弈扩展到三方混合、群体通行与遮挡':'先验证车人横穿，再扩展多方与遮挡',
},
}
receipt={}
for rel,replacements in items.items():
    src=batch/'backup'/rel
    parser=E.XMLParser(resolve_entities=False,no_network=True,remove_blank_text=False)
    tree=E.parse(str(src),parser)
    matches={k:0 for k in replacements}
    for e in tree.xpath('//*[local-name()="text"]'):
        value=e.text or ''
        if value in replacements:
            e.text=replacements[value];matches[value]+=1
        if rel.endswith('01_博弈场景与原型.svg') and value=='共享区' and e.get('y')=='600':
            e.text=''
        style=e.get('style')
        if style and 'font-family:' in style:
            e.set('style',re.sub(r"font-family:[^;]+", "font-family: 'Microsoft YaHei', 'DejaVu Sans', sans-serif",style))
    assert all(v==1 for v in matches.values()),(rel,matches)
    for tag in ['title','desc']:
        for e in tree.xpath(f'/*/*[local-name()="{tag}"]'):
            if e.text in replacements:e.text=replacements[e.text]
    target=out/Path(rel).name
    tree.write(str(target),encoding='utf-8',xml_declaration=True)
    receipt[rel]=matches
(batch/'records/figure_edit_receipt.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2),encoding='utf-8')
print('SVG drafts saved',len(items))
