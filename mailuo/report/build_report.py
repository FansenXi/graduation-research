# -*- coding: utf-8 -*-
"""从学校选题报告模板生成《选题报告.docx》。

模板来自 个人选题报告第二版.docx（封面、目录内容控件、章节分节、样式），
正文内容来自 sections/part1..4.md，图来自 figures/，表格在下方定义。
"""
from copy import deepcopy
from pathlib import Path
import hashlib
import re
import sys

from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.section import WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt
from docx.text.paragraph import Paragraph

ROOT = Path(r"D:/Grad/mailuo/report")
TEMPLATE = ROOT / "template.docx"
OUT = ROOT / "output/report.docx"
EXPECTED_TEMPLATE_SHA = "809c60fd778ae268a1a83df46be5ae1bfa7eaddfe4bb078e2b612da8784c4003"
if hashlib.sha256(TEMPLATE.read_bytes()).hexdigest() != EXPECTED_TEMPLATE_SHA:
    raise RuntimeError("模板文件与核验哈希不一致，请重新核对。")

TITLE_LINE1 = "面向科学技术史知识演化的可扩展知识网络"
TITLE_LINE2 = "建模与交互探索系统设计研究"

doc = Document(TEMPLATE)
body = doc.element.body
original = list(body)
section_markers = {i: deepcopy(original[i]) for i in (46, 137, 285, 315)}
if not all(e.xpath(".//w:sectPr") for e in section_markers.values()):
    raise RuntimeError("模板分节结构与核验结果不一致。")

# 保留封面、目录内容控件与章节分节，删除样例正文。
for element in list(body)[8:-1]:
    body.remove(element)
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
        run.text = ""


set_existing_cell_text(cover.rows[0].cells[0], TITLE_LINE1 + "\n" + TITLE_LINE2)
for run in cover.rows[0].cells[0].paragraphs[0].runs:
    run.font.size = Pt(17)
for row_index, text in (
    (3, "清华大学深圳国际研究生院"),
    (4, "电子信息（互联网+创新设计）"),
    (5, "席凡森"),
    (6, "刘广灵"),
    (7, "杨余久"),
):
    set_existing_cell_text(cover.rows[row_index].cells[3], text)
set_existing_cell_text(cover.rows[9].cells[2], "二〇二六年十一月")
for element in list(cover._tbl.iter(qn("w:drawing"))):
    element.getparent().remove(element)
for rid, rel in list(doc.part.rels.items()):
    if rel.reltype.endswith("/image"):
        doc.part.drop_rel(rid)
doc.core_properties.author = ""
doc.core_properties.last_modified_by = ""
doc.core_properties.title = TITLE_LINE1 + TITLE_LINE2
doc.core_properties.subject = "硕士专业学位论文选题报告"
doc.core_properties.comments = ""

toc_title = next(p for p in doc.paragraphs if p.text.strip() == "目  录")
toc_title.style = doc.styles["Normal"]
toc_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
toc_title.paragraph_format.first_line_indent = Pt(0)
toc_title.paragraph_format.space_before = Pt(12)
toc_title.paragraph_format.space_after = Pt(3)
for run in toc_title.runs:
    run.font.size = Pt(16)
    run.font.bold = True
    run._element.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), "宋体")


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
    p = doc.add_paragraph(style=style or "Normal")
    p.add_run(text)
    if style is None:
        p.paragraph_format.first_line_indent = Pt(24)
        p.paragraph_format.widow_control = True
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        if re.match(r"^（\d+）", text) and len(text) < 35:
            p.paragraph_format.keep_with_next = True
    else:
        p.paragraph_format.keep_with_next = True
        p.paragraph_format.keep_together = True
    if style == "Heading 1":
        disable_automatic_heading_numbering(p)
    return p


def add_caption(text):
    p = doc.add_paragraph(style="表序1")
    p.add_run(text)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_before = Pt(3)
    p.paragraph_format.space_after = Pt(5)
    p.paragraph_format.keep_together = True
    return p


FIG_CAPTIONS = {
    1: "图1.1  三类科技史研究图式（据孙烈，2015，第306、314、317页重绘简化）",
    2: "图3.5  系统总体架构",
    3: "图3.2  知识记录、来源与三类视图模板",
    4: "图3.3  多粒度语义投影与连续探索交互",
    5: "图3.4  关联候选生成与人工审核流程",
    6: "图3.1  研究内容、评价线与成果的对应关系",
}
FIG_WIDTHS = {1: Cm(14.6), 2: Cm(14.2), 3: Cm(14.2), 4: Cm(14.2), 5: Cm(14.2), 6: Cm(14.2)}


def add_figure(number):
    picture = ROOT / f"figures/fig{number}.png"
    caption = FIG_CAPTIONS[number]
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(0)
    p.paragraph_format.line_spacing = 1.0
    p.paragraph_format.keep_with_next = True
    inline = p.add_run().add_picture(str(picture), width=FIG_WIDTHS[number])
    inline._inline.docPr.set("descr", caption)
    add_caption(caption)


def border(parent, name, value, size="6"):
    e = parent.find(qn("w:" + name))
    if e is None:
        e = OxmlElement("w:" + name)
        parent.append(e)
    e.set(qn("w:val"), value)
    if value != "nil":
        e.set(qn("w:sz"), size)
        e.set(qn("w:color"), "000000")


def add_table(title, headers, rows, widths):
    cap = add_caption(title)
    cap.paragraph_format.keep_with_next = True
    table = doc.add_table(rows=1, cols=len(headers))
    table.autofit = False
    table.alignment = 1
    props = table._tbl.tblPr
    borders = props.find(qn("w:tblBorders"))
    if borders is None:
        borders = OxmlElement("w:tblBorders")
        props.append(borders)
    for name in ("top", "bottom"):
        border(borders, name, "single", "10")
    for name in ("left", "right", "insideH", "insideV"):
        border(borders, name, "nil")
    margin = props.find(qn("w:tblCellMar"))
    if margin is None:
        margin = OxmlElement("w:tblCellMar")
        props.append(margin)
    for side in ("top", "bottom", "left", "right"):
        e = OxmlElement("w:" + side)
        e.set(qn("w:w"), "65" if side in ("top", "bottom") else "90")
        e.set(qn("w:type"), "dxa")
        margin.append(e)
    for c, width in zip(table.columns, widths):
        c.width = width
    all_rows = [list(headers)] + [list(row) for row in rows]
    for row_index, contents in enumerate(all_rows):
        row = table.rows[0] if row_index == 0 else table.add_row()
        trpr = row._tr.get_or_add_trPr()
        trpr.append(OxmlElement("w:cantSplit"))
        if row_index == 0:
            repeat = OxmlElement("w:tblHeader")
            repeat.set(qn("w:val"), "true")
            trpr.append(repeat)
        for cell, content, width in zip(row.cells, contents, widths):
            cell.width = width
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            p = cell.paragraphs[0]
            p.paragraph_format.first_line_indent = Pt(0)
            p._p.get_or_add_pPr().get_or_add_ind().set(qn("w:firstLineChars"), "0")
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.line_spacing = Pt(15)
            p.paragraph_format.keep_with_next = row_index == 0
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER if row_index == 0 else WD_ALIGN_PARAGRAPH.LEFT
            run = p.add_run(content)
            run.font.name = "Times New Roman"
            run.font.size = Pt(10.5)
            run.bold = row_index == 0
            run._element.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), "宋体")
            if row_index == 0:
                tcpr = cell._tc.get_or_add_tcPr()
                tc_borders = tcpr.find(qn("w:tcBorders"))
                if tc_borders is None:
                    tc_borders = OxmlElement("w:tcBorders")
                    tcpr.append(tc_borders)
                border(tc_borders, "bottom", "single", "5")


TABLES = {
    "对比": (
        "表2.1  代表性工作与本课题的能力比较（√ 支持；△ 部分支持；— 未涉及）",
        ("代表性工作", "可扩展建模", "来源与证据", "多视图/图式", "语义尺度交互", "关联候选审核", "科技史任务实证"),
        [
            ("计算科学史多层网络研究[10-13]", "—", "△", "△", "—", "—", "△"),
            ("历史知识图谱（Beyond 2022）[14]", "△", "√", "—", "—", "—", "—"),
            ("人文数据建模工具（nodegoat）[22]", "√", "△", "△", "—", "—", "△"),
            ("图分析工具（CiteSpace 等）[23-25]", "—", "—", "△", "△", "—", "—"),
            ("跨尺度图探索（FishLense）[21]", "—", "—", "√", "√", "—", "—"),
            ("证据中心知识管理[29]", "△", "√", "—", "—", "√", "△"),
            ("本课题", "√", "√", "√", "√", "√", "√"),
        ],
        (Cm(4.4), Cm(1.7), Cm(1.7), Cm(1.7), Cm(1.7), Cm(1.7), Cm(2.0)),
    ),
    "矩阵": (
        "表3.2  研究内容、成果与评价的对应关系",
        ("研究问题", "主要内容", "主要成果", "评价依据"),
        [
            ("RQ1 建模与图式", "记录、多角色关系、来源与证据、类型迁移、可视化语法与多视图生成", "领域包、类型设计器、视图模板库、构图与迁移工具", "真实材料覆盖率、关系语义一致性、配置成本、对象身份稳定性"),
            ("RQ2 交互", "语义尺度、阈值滞回、增量布局、可中断相机、证据联动", "交互工作空间、机制对照原型、任务材料", "任务完成率与时间、关系追踪正确率、证据定位、过度归因率、负荷与可用性"),
            ("RQ3 关联", "候选生成、证据定位、对齐与去重、审核事务与版本", "关联服务接口、审核流程、评价集", "抽取与对齐指标、审核时间、最终记录质量、错误合并与修订成本"),
            ("RQ4 工程", "Schema 校验、投影与布局、数据包交换、性能与恢复", "可测试内核、数据包、测试与性能报告", "自动测试通过情况、数据审计、不同规模下的投影与交互耗时、异常恢复"),
        ],
        (Cm(2.4), Cm(4.4), Cm(3.8), Cm(4.5)),
    ),
    "实验": (
        "表3.1  实验设计总览",
        ("实验", "参与对象与设计", "条件或对照", "主要指标"),
        [
            ("研究者实验", "12—24 名科技史、数字人文研究者与研究生；被试内设计，顺序平衡", "文献加表格；普通可缩放关系图；脉络工作空间；系统内机制对照", "完成率、时间、答案与证据正确率、过度归因率、返回操作、NASA-TLX、SUS"),
            ("学习者实验", "20—30 名本科高年级学生与低年级研究生；前测—后测对照组", "脉络学习者视图；文献摘录与静态图示", "知识测验（事实、关系、因果辨析）、迁移题、认知负荷、兴趣与可用性"),
            ("整理与审核实验", "8—12 名有文献整理经验者；被试内设计，材料难度平衡", "人工整理；人工智能候选加证据提示", "整理时间、关系与类型正确率、出处完整率、错误合并、修订成本"),
            ("工程与性能测试", "100、1000、10000 条记录的合成数据与真实专题数据", "不同规模与操作类型；脚本计算与浏览器运行分开", "投影、布局、绘制与交互耗时（P50、P95）、内存、数据一致性与恢复"),
            ("专家评议", "3—5 名科技史或数字人文研究者", "关系语义、来源定位、证据表述、任务与结果", "专家意见与修订记录，不替代量化实验"),
        ],
        (Cm(2.5), Cm(4.2), Cm(4.0), Cm(4.6)),
    ),
    "进度": (
        "表3.3  论文工作进度安排",
        ("时间阶段", "主要工作内容"),
        [
            ("2026.11—2027.01", "文献综述、研究者访谈、需求分析；确定关系语义、证据规范与评价方案。"),
            ("2027.01—2027.04", "建立公共骨架与望远镜专题数据；完成三类真实图式的结构化复现与来源核查。"),
            ("2027.03—2027.07", "扩展内核；实现视图模板与视觉编码、工作台界面、语义投影与连续交互。"),
            ("2027.06—2027.09", "实现关联候选服务、审核流程与系统整合；完成数据包与版本工具。"),
            ("2027.09—2027.11", "开展工程测试、性能测量、研究者实验、学习者实验、整理实验与专家评议。"),
            ("2027.11—2028.02", "整理实验与工程记录，完成论文写作与修改。"),
            ("2028 年春季学期", "按照学校安排完成评阅、修改与答辩准备。"),
        ],
        (Cm(3.6), Cm(10.8)),
    ),
    "数据": (
        "表4.1  现有原型数据包构成",
        ("项目", "数量或构成"),
        [
            ("记录对象", "67 个（宏观 43 个、望远镜专题微观 24 个）"),
            ("记录类型", "12 类（知识主题、人物、研究活动、文献、仪器、事件、机构、经济记录等）"),
            ("关系", "94 条，覆盖 25 类关系类型；其中 24 条关联来源记录"),
            ("来源", "7 项，均为英国皇家学会馆藏目录摘要，含馆藏编号、日期与访问位置"),
            ("审核状态", "对象：候选 43、目录已定位 24；关系：候选 67、已编目 24、解释性 3"),
            ("数据组织", "8 个数据分片，配套清单、记录索引、Schema 文件与视图文件"),
        ],
        (Cm(3.0), Cm(11.4)),
    ),
}

source = "\n".join(
    (ROOT / "sections" / f"part{i}.md").read_text(encoding="utf-8")
    for i in range(1, 5)
)
blocks = [block.strip() for block in source.split("\n\n") if block.strip()]
for block in blocks:
    if block.startswith("# 第2章"):
        add_section_marker(46)
    elif block.startswith("# 第3章"):
        add_section_marker(137)
    elif block.startswith("# 第4章"):
        add_section_marker(285)
    elif block == "# 参考文献":
        add_section_marker(315)

    if block.startswith("### "):
        add_text(block[4:], "Heading 3")
    elif block.startswith("## "):
        add_text(block[3:], "Heading 2")
    elif block.startswith("# "):
        add_text(block[2:], "Heading 1")
    elif block.startswith("[[FIG:"):
        m = re.fullmatch(r"\[\[FIG:(\d+)\]\]", block)
        if not m:
            raise ValueError(block)
        add_figure(int(m.group(1)))
    elif block.startswith("[[TABLE:"):
        m = re.fullmatch(r"\[\[TABLE:([^\]]+)\]\]", block)
        if not m or m.group(1) not in TABLES:
            raise ValueError(block)
        title, headers, rows, widths = TABLES[m.group(1)]
        add_table(title, headers, rows, widths)
    elif re.match(r"^\[\d+\]", block):
        p = add_text(block)
        p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        p.paragraph_format.first_line_indent = Pt(0)
        p.paragraph_format.left_indent = Pt(0)
        p._p.get_or_add_pPr().get_or_add_ind().set(qn("w:firstLineChars"), "0")
        p.paragraph_format.line_spacing = Pt(16)
        p.paragraph_format.space_after = Pt(3)
        for run in p.runs:
            run.font.size = Pt(10.5)
    else:
        add_text(block)

if len(doc.sections) != 7:
    raise RuntimeError(f"分节数与模板不一致: {len(doc.sections)}")
doc.sections[1].start_type = WD_SECTION.NEW_PAGE
doc.sections[3].start_type = WD_SECTION.NEW_PAGE
doc.sections[4].start_type = WD_SECTION.NEW_PAGE

# 页眉：按章节设置，保留模板页眉的边框与字体格式。
HEADERS = {
    2: "第1章  研究背景及意义",
    3: "第2章  国内外研究动态",
    4: "第3章  研究内容与技术方案",
    5: "第4章  预研基础与可行性分析",
    6: "参考文献",
}
for index, title in HEADERS.items():
    section = doc.sections[index]
    section.header.is_linked_to_previous = False
    header = section.header
    para = header.paragraphs[0] if header.paragraphs else header.add_paragraph()
    if para.runs:
        para.runs[0].text = title
        for run in para.runs[1:]:
            run.text = ""
    else:
        para.add_run(title)

# 页脚：正文与参考文献统一为居中页码。
for index in range(2, 7):
    section = doc.sections[index]
    section.footer.is_linked_to_previous = False
    footer_element = section.footer._element
    for child in list(footer_element):
        footer_element.remove(child)
    footer_element.append(OxmlElement("w:p"))
    page_paragraph = section.footer.paragraphs[0]
    page_paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    page_paragraph.paragraph_format.first_line_indent = Pt(0)
    page_paragraph.paragraph_format.line_spacing = 1.0
    page_field = OxmlElement("w:fldSimple")
    page_field.set(qn("w:instr"), " PAGE ")
    page_run = OxmlElement("w:r")
    page_rpr = OxmlElement("w:rPr")
    page_size = OxmlElement("w:sz")
    page_size.set(qn("w:val"), "21")
    page_rpr.append(page_size)
    page_run.append(page_rpr)
    page_text = OxmlElement("w:t")
    page_text.text = "1"
    page_run.append(page_text)
    page_field.append(page_run)
    page_paragraph._p.append(page_field)

OUT.parent.mkdir(parents=True, exist_ok=True)
doc.save(OUT)

chinese = sum(len(re.findall(r"[\u4e00-\u9fff]", block)) for block in blocks)
print(f"生成：{OUT}")
print(f"分节：{len(doc.sections)}；图：{len(doc.inline_shapes)}；表：{len(doc.tables)}；汉字：{chinese}")
