from copy import deepcopy
from pathlib import Path
import hashlib
import re

from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.section import WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt
from docx.text.paragraph import Paragraph
from equations import math_element

ROOT = Path(r'D:/Grad/轨迹博弈研究/batches/G007_mathematical_model_20261105')
TEMPLATE = Path(r'D:/UID06604/Downloads/个人选题报告第二版.docx')
OUT = ROOT / 'output/选题报告.docx'
EXPECTED_TEMPLATE_SHA = '809c60fd778ae268a1a83df46be5ae1bfa7eaddfe4bb078e2b612da8784c4003'
if hashlib.sha256(TEMPLATE.read_bytes()).hexdigest() != EXPECTED_TEMPLATE_SHA:
    raise RuntimeError('参考模板发生变化，请重新核对。')

doc = Document(TEMPLATE)
body = doc.element.body
original = list(body)
section_markers = {i: deepcopy(original[i]) for i in (46, 137, 285, 315)}
if not all(e.xpath('.//w:sectPr') for e in section_markers.values()):
    raise RuntimeError('参考模板的分节结构与核验结果不一致。')

# Retain the cover, the actual TOC content control, and the chapter sections.
# Remove the sample's extra continuous section and topic-specific content.
for element in list(body)[8:-1]:
    body.remove(element)

# Remove the source template's empty section between cover and contents.
# Its odd-page break otherwise inserts a completely blank physical page.
for element in list(body)[2:4]:
    body.remove(element)

cover = doc.tables[0]


def set_existing_cell_text(cell, text):
    paragraphs = cell.paragraphs
    runs = [run for p in paragraphs for run in p.runs]
    if not runs:
        runs = [paragraphs[0].add_run()]
    runs[0].text = text
    for run in runs[1:]:
        run.text = ''


set_existing_cell_text(cover.rows[0].cells[0], '面向多智能体的轨迹预测\n与博弈决策方法研究')
for row_index in range(3, 8):
    set_existing_cell_text(cover.rows[row_index].cells[3], '')
set_existing_cell_text(cover.rows[9].cells[2], '二〇二六年十一月')
for element in list(cover._tbl.iter(qn('w:drawing'))):
    element.getparent().remove(element)

for rid, rel in list(doc.part.rels.items()):
    if rel.reltype.endswith('/image'):
        doc.part.drop_rel(rid)
doc.core_properties.author = ''
doc.core_properties.last_modified_by = ''
doc.core_properties.title = '面向多智能体的轨迹预测与博弈决策方法研究'
doc.core_properties.subject = '硕士专业学位论文选题报告'
doc.core_properties.comments = ''

# The template uses a heading style for its TOC title.  Use its Title style
# so that refreshing the TOC does not list the word 目录 as an entry.
toc_title = next(p for p in doc.paragraphs if p.text.strip() == '目  录')
toc_title.style = doc.styles['Normal']
toc_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
toc_title.paragraph_format.first_line_indent = Pt(0)
toc_title.paragraph_format.space_before = Pt(12)
toc_title.paragraph_format.space_after = Pt(3)
for run in toc_title.runs:
    run.font.size = Pt(16)
    run.font.bold = True
    run._element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), '宋体')


def add_section_marker(index):
    marker = deepcopy(section_markers[index])
    body.insert(len(body) - 1, marker)
    p = Paragraph(marker, doc._body)
    p.paragraph_format.line_spacing = Pt(1)
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.space_after = Pt(0)


def disable_automatic_heading_numbering(paragraph):
    ppr = paragraph._p.get_or_add_pPr()
    num = ppr.get_or_add_numPr()
    num.get_or_add_ilvl().val = 0
    num.get_or_add_numId().val = 0


def add_text(text, style=None):
    p = doc.add_paragraph(style=style or 'Normal')
    p.add_run(text)
    if style is None:
        p.paragraph_format.first_line_indent = Pt(24)
        p.paragraph_format.widow_control = True
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        if re.match(r'^（\d+）', text) and len(text) < 35:
            p.paragraph_format.keep_with_next = True
    else:
        p.paragraph_format.keep_with_next = True
        p.paragraph_format.keep_together = True
    if style == 'Heading 1':
        disable_automatic_heading_numbering(p)
    return p


def add_caption(text):
    p = doc.add_paragraph(style='表序1')
    p.add_run(text)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_before = Pt(3)
    p.paragraph_format.space_after = Pt(5)
    p.paragraph_format.keep_together = True
    return p


def add_figure(number, caption):
    picture = ROOT / f'sources/existing-figure-{number}.png'
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(0)
    p.paragraph_format.line_spacing = 1.0
    p.paragraph_format.keep_with_next = True
    inline = p.add_run().add_picture(str(picture), width=Cm(13.6))
    inline._inline.docPr.set('descr', caption)
    add_caption(caption)


def border(parent, name, value, size='6'):
    e = parent.find(qn('w:' + name))
    if e is None:
        e = OxmlElement('w:' + name)
        parent.append(e)
    e.set(qn('w:val'), value)
    if value != 'nil':
        e.set(qn('w:sz'), size)
        e.set(qn('w:color'), '000000')


def add_table(title, headers, rows, widths):
    cap = add_caption(title)
    cap.paragraph_format.keep_with_next = True
    table = doc.add_table(rows=1, cols=len(headers))
    table.autofit = False
    table.alignment = 1
    props = table._tbl.tblPr
    borders = props.find(qn('w:tblBorders'))
    if borders is None:
        borders = OxmlElement('w:tblBorders')
        props.append(borders)
    for name in ('top', 'bottom'):
        border(borders, name, 'single', '10')
    for name in ('left', 'right', 'insideH', 'insideV'):
        border(borders, name, 'nil')
    margin = props.find(qn('w:tblCellMar'))
    if margin is None:
        margin = OxmlElement('w:tblCellMar')
        props.append(margin)
    for side in ('top', 'bottom', 'left', 'right'):
        e = OxmlElement('w:' + side)
        e.set(qn('w:w'), '65' if side in ('top', 'bottom') else '90')
        e.set(qn('w:type'), 'dxa')
        margin.append(e)
    for c, width in zip(table.columns, widths):
        c.width = Cm(width)
    all_rows = [list(headers)] + [list(row) for row in rows]
    for row_index, contents in enumerate(all_rows):
        row = table.rows[0] if row_index == 0 else table.add_row()
        trpr = row._tr.get_or_add_trPr()
        cant = OxmlElement('w:cantSplit')
        trpr.append(cant)
        if row_index == 0:
            repeat = OxmlElement('w:tblHeader')
            repeat.set(qn('w:val'), 'true')
            trpr.append(repeat)
        for col_index, (cell, content, width) in enumerate(zip(row.cells, contents, widths)):
            cell.width = Cm(width)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            p = cell.paragraphs[0]
            p.paragraph_format.first_line_indent = Pt(0)
            p._p.get_or_add_pPr().get_or_add_ind().set(qn('w:firstLineChars'), '0')
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.line_spacing = Pt(15)
            p.paragraph_format.keep_with_next = row_index == 0
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER if row_index == 0 else WD_ALIGN_PARAGRAPH.LEFT
            run = p.add_run(content)
            run.font.name = 'Times New Roman'
            run.font.size = Pt(10.5)
            run.bold = row_index == 0
            run._element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), '宋体')
            if row_index == 0:
                tcpr = cell._tc.get_or_add_tcPr()
                tc_borders = tcpr.find(qn('w:tcBorders'))
                if tc_borders is None:
                    tc_borders = OxmlElement('w:tcBorders')
                    tcpr.append(tc_borders)
                border(tc_borders, 'bottom', 'single', '5')


comparisons = [
    ('固定规则与普通预测', '场景、观测和执行条件', '比较是否引入未来轨迹；观察安全、完成和等待。'),
    ('普通预测与动作条件预测', '场景、候选、评分和控制器', '改变对方预测；观察响应方向、选中动作和通行结果。'),
    ('动作条件预测与显式推演', '观测、候选和响应假设', '改变推演步骤；观察通行顺序、双方等待和决策耗时。'),
    ('驾驶模型与辅助决策', '场景与初始条件', '分别运行原生控制和不同预测辅助；记录控制接口和任务结果。'),
    ('模型训练方案', '数据来源、规模、预算与留出场景', '比较常规微调、响应信息与强化学习；观察训练收益及普通驾驶表现。'),
]
schedule = [
    ('2026.10—2026.12', '完善文献综述与开题材料，核验道路数据，完成场景和基础软件。'),
    ('2026.12—2027.02', '依据道路轨迹扩展行人过街、骑行者过街和车辆汇入场景，完善参与者策略和基础对照。'),
    ('2027.03—2027.05', '研究响应预测与轨迹决策，采集交互数据，比较候选方法并开展模型适配。'),
    ('2027.06—2027.08', '完成驾驶场景的正式对照、消融和留出测试，分析安全、效率与时延。'),
    ('2027.09—2027.10', '复现开源多机械臂任务，开展共享空间的扩展实验，整理主要结果。'),
    ('2027.11—2028.02', '完成论文写作、修改和实验材料整理。'),
    ('2028年春季学期', '按照学校安排，根据评阅意见修改论文并准备答辩。'),
]

source = (ROOT / 'report_source.md').read_text(encoding='utf-8')
blocks = [block.strip() for block in source.split('\n\n') if block.strip()]
for block in blocks:
    if block.startswith('# 第2章'):
        add_section_marker(46)
    elif block.startswith('# 第3章'):
        add_section_marker(137)
    elif block.startswith('# 第4章'):
        add_section_marker(285)
    elif block == '# 参考文献':
        add_section_marker(315)

    if block.startswith('### '):
        add_text(block[4:], 'Heading 3')
    elif block.startswith('## '):
        add_text(block[3:], 'Heading 2')
    elif block.startswith('# '):
        add_text(block[2:], 'Heading 1')
    elif block.startswith('[[FIG:'):
        m = re.fullmatch(r'\[\[FIG:(\d+)\|(.+)\]\]', block)
        if not m:
            raise ValueError(block)
        add_figure(int(m.group(1)), m.group(2))
    elif block == '[[TABLE:实验对照]]':
        add_table('表3.1  实验对照设计', ('比较内容', '保持相同', '主要变化与观察结果'), comparisons, (3.2, 4.6, 6.9))
    elif block == '[[TABLE:进度安排]]':
        add_table('表3.2  论文工作进度安排', ('时间阶段', '主要工作内容'), schedule, (4.3, 10.4))
    elif re.match(r'^\[\d+\]', block):
        p = add_text(block)
        p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        p.paragraph_format.first_line_indent = Pt(0)
        p.paragraph_format.left_indent = Pt(0)
        p._p.get_or_add_pPr().get_or_add_ind().set(qn('w:firstLineChars'), '0')
        p.paragraph_format.line_spacing = Pt(16)
        p.paragraph_format.space_after = Pt(3)
        for run in p.runs:
            run.font.size = Pt(10.5)
    elif block.startswith('[[EQUATION:'):
        match = re.fullmatch(r'\[\[EQUATION:([a-z]+)\]\]', block)
        if not match:
            raise ValueError(block)
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.first_line_indent = Pt(0)
        p.paragraph_format.space_before = Pt(4)
        p.paragraph_format.space_after = Pt(4)
        p.paragraph_format.line_spacing = 1.0
        p.paragraph_format.keep_together = True
        p._p.append(math_element(match.group(1)))
    elif block.startswith('P(τ'):
        p = add_text(block)
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.first_line_indent = Pt(0)
    else:
        add_text(block)

if len(doc.sections) != 7:
    raise RuntimeError(f'分节数与模板不一致: {len(doc.sections)}')
# The sample has continuous breaks at these chapter boundaries.  Start new
# pages so a chapter title never appears beneath the previous chapter's header.
doc.sections[1].start_type = WD_SECTION.NEW_PAGE
doc.sections[3].start_type = WD_SECTION.NEW_PAGE
doc.sections[4].start_type = WD_SECTION.NEW_PAGE
# The reference's body footer truncates the second digit of page numbers.
# Replace its floating textbox with a normal centered Word PAGE field.
body_footer = doc.sections[2].footer._element
for child in list(body_footer):
    body_footer.remove(child)
body_footer.append(OxmlElement('w:p'))
page_paragraph = doc.sections[2].footer.paragraphs[0]
page_paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
page_paragraph.paragraph_format.first_line_indent = Pt(0)
page_paragraph.paragraph_format.line_spacing = 1.0
page_field = OxmlElement('w:fldSimple')
page_field.set(qn('w:instr'), ' PAGE ')
page_run = OxmlElement('w:r')
page_rpr = OxmlElement('w:rPr')
page_size = OxmlElement('w:sz')
page_size.set(qn('w:val'), '21')
page_rpr.append(page_size)
page_run.append(page_rpr)
page_text = OxmlElement('w:t')
page_text.text = '1'
page_run.append(page_text)
page_field.append(page_run)
page_paragraph._p.append(page_field)
OUT.parent.mkdir(parents=True, exist_ok=True)
doc.save(OUT)
print(f'生成：{OUT}')
print(f'分节：{len(doc.sections)}；图：{len(doc.inline_shapes)}；表：{len(doc.tables)}')
