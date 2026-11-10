from pathlib import Path
import json
import re
from zipfile import ZipFile

from PIL import Image, ImageOps
from pypdf import PdfReader
from lxml import etree

root = Path(__file__).resolve().parent
qa = root / 'qa'
pages = json.loads((root / 'work/talk.json').read_text(encoding='utf-8'))
assert sum(p['seconds'] for p in pages) == 390
doc = root / 'output/选题报告.docx'
with ZipFile(doc) as archive:
    tree = etree.fromstring(archive.read('word/document.xml'))
math = tree.xpath('//*[local-name()="oMath"]')
assert len(math) == 9, len(math)
assert len(re.findall(r'^\\\[$', (root / 'sources/CORE_MODEL.md').read_text(encoding='utf-8'), re.M)) == 9
word = PdfReader(qa / 'proposal-final.pdf')
assert all(page.extract_text().strip() for page in word.pages)
for i, page in enumerate(word.pages, 1):
    content = page.extract_text()
    if any(k in content for k in ['联合状态', '严格凸', '备份轨迹', '前方横穿', '乾崑', '概率单纯形', '响应序列']):
        print(i, content[:45].replace('\n', ' '))

def grid(paths, width, height, columns, name):
    sheet = Image.new('RGB', (columns * width, ((len(paths)+columns-1)//columns)*height), '#dddddd')
    for i, path in enumerate(paths):
        with Image.open(path) as img:
            panel = ImageOps.contain(img.convert('RGB'), (width-4,height-4))
            sheet.paste(panel, (i%columns*width+2, i//columns*height+2))
    sheet.save(qa/name)

grid(sorted(qa.glob('slide-*.png')), 550, 310, 3, 'deck-contact.png')
grid(sorted(qa.glob('word-final-*.png')), 200, 285, 7, 'word-contact.png')
print(f'{len(word.pages)} Word pages, {len(math)} editable equations, {len(pages)} slides')

guide = ['# 开题答辩逐页讲解', '',
         f'全套 {len(pages)} 页。按 6 分 30 秒讲，留 30 秒用于翻页、停顿和看图。'
         '重点讲第 3、4、11、12、16、18、19 页。其余页按备注简讲，图文说明留作备答。', '']
elapsed = 0
for i, p in enumerate(pages, 1):
    elapsed += p['seconds']
    title = f"{p['section']} · {p['title']}" if p['section'] else p['title']
    guide.extend([f"## 第 {i} 页  {title}", '',
                  f"{p['mode']}，{p['seconds']} 秒，累计 {elapsed//60}:{elapsed%60:02d}。", '',
                  p['notes'], ''])
    if p['detail']:
        guide.extend(['**图文说明**', '', p['detail'], ''])
    for ref in p['refs']:
        guide.append(f'- {ref}')
    if p['refs']:
        guide.append('')
guide.extend([
    '## 备答：案例筛选与评分', '',
    '### 案例怎样筛出', '',
    '先把行人、车辆和骑行者的时间、位置、速度与朝向对齐，再用地图和轨迹找到双方可能先后占用的区域。'
    '过街案例记录行人何时起步和进入车道、车辆距过街位置多远、是否减速以及双方通过的顺序。'
    '车辆汇入和骑行者横穿使用相同的思路，记录进入冲突区前的速度与间距。'
    '人工复核目标跟踪和道路关系后，用这些几何和运动参数搭建仿真场景。开发与留出按路口或录制批次分组。', '',
    '行人的起步、停步、转向和折返由多帧运动识别。早期案例筛选比较事件前后各 1 秒，'
    '以 0.2 m/s 和 0.5 m/s 分别识别低速和移动，配合方向和位移检查，避免把低速时的轨迹抖动当成转向。'
    '诊断模型时另选两类片段，一类首选轨迹比恒速预测偏差大，另一类备选轨迹接近真实轨迹、但排序靠后。'
    '这些片段分别用于定位候选生成和概率排序的问题。', '',
    '### 现在怎么评分', '',
    '| 评价对象 | 算法或统计口径 | 看什么 |',
    '| --- | --- | --- |',
    '| 原型行人的候选动作 | 对剩余路程、等待、接近风险、运动努力和意图切换加权。较早的信念策略配置权重依次为 1.0、0.4、20.0、0.1、0.2，选可行候选中代价最低的一个。 | 加大等待代价可能使行人改选退让。 |',
    '| 预测轨迹 | 平均位移误差（ADE）取预测时域内的位置误差均值，终点位移误差（FDE）取末端误差。分别看概率最高的一条和多条候选中误差最小的一条。 | 区分候选集合缺少正确行为，还是生成后没有排到前面。起步、停步还单独比较时刻。 |',
    '| 闭环回合 | 单独报告实际接触、最小间距、通行约束、双方是否完成、相对无干扰通行的延误与决策耗时。 | 看预测变化最终是否使车辆和行人都能安全、及时地通过。 |', '',
    '拟研究的规划器先按碰撞概率、通行权和动力学筛选，再比较双方延误、舒适度和尾部风险。'
    '第 12 页给出这个候选排序方法，第 20 页给出最终回合怎么评价。', '',
    '## 现场展开的问题', '',
    '### 第 3、4、19 页  为什么不直接用简单规则', '',
    '规则能安全通过且等待时间相近的场景，优先使用规则。研究针对的是同一初态下，自车动作会改变对方响应，'
    '进而改变候选优先顺序的场景。先用各候选共用的预测，再用按候选到达时间判断通行的规则，最后比较学习式响应。'
    '如果按候选计算的规则已经带来相同的安全和通行结果，增加学习模型的理由就不成立。'
    '留出场景中的完成率、双方延误和决策耗时决定最终保留哪种方案。', '',
    '### 第 10、11、15 页  如何知道替代动作下行人会怎么走', '',
    '主讲停在“共同观测前缀”的定义和两个数据来源。被问到时，可先说明单条真实轨迹用于拟合事实响应，再说明同初态动作分支检验仿真环境内的反应差异。两条计划在可见历史相同时应得到相同响应分布。进一步可展开报告 3.2.2 的逐步响应公式，以及未见行人策略上的验证。', '',
    '### 第 12、16、18 页  怎样避免风险筛选导致车辆一直等待', '',
    '主讲解释碰撞概率阈值和备份轨迹。被问到时，可举冻结预测在零风险阈值下因低概率碰撞分支失去候选的例子。计划分别校准行为概率、改变准入条件并核验备份动作，在同一批次报告实际接触、双方完成与超时。终端安全状态依赖明确的动力学、观测误差和行人可达范围假设。', '',
    '### 第 4、19 页  结果对华为或特斯拉有何意义', '',
    '主讲只保留一句可迁移的设计与评测价值。被问到时，说明验证基于开源 SimLingo 和 CARLA，主要贡献是逐步响应的输入约束、同历史动作分支以及可比较的安全与效率指标。闭源产品若采用同类方法，仍需结合其观测和控制接口另行测试。', ''
])
(root / 'output/开题答辩逐页讲解.md').write_text('\n'.join(guide), encoding='utf-8')
