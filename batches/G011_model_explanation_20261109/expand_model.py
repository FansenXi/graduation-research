from copy import deepcopy
from pathlib import Path
import re
import sys
from zipfile import ZipFile

from docx import Document
from docx.shared import Pt
from lxml import etree

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / "G009_defense_20261109"))
import equations as eq


def extend_equations():
    i, n, o, row = eq.i, eq.n, eq.o, eq.row
    qa, pa, Qa = (eq.sub(i(name), i("a")) for name in ("q", "p", "Q"))
    mu = i("μ")
    T = i("T")
    logratio = row(i("log"), eq.fence(eq.frac(qa, pa)))
    sum_a = eq.under(o("∑"), i("a"))
    eq.FORMULAS["lagrange"] = row(
        i("ℒ"), eq.fence(i("q"), o(","), mu), o("="),
        sum_a, qa, Qa, o("+"), T, sum_a, qa, logratio, o("+"),
        mu, eq.fence(sum_a, qa, o("−"), n(1)),
    )
    eq.FORMULAS["stationary"] = row(
        eq.frac(row(o("∂"), i("ℒ")), row(o("∂"), qa)), o("="),
        Qa, o("+"), T, eq.fence(logratio, o("+"), n(1)), o("+"), mu, o("="), n(0),
    )
    eq.FORMULAS["tail"] = row(
        i("P"), eq.fence(i("L"), o(">"), i("η")), o("≤"), n(1), o("−"), i("α"),
        o("≤"), i("P"), eq.fence(i("L"), o("≥"), i("η")),
    )
    eq.FORMULAS["rollout"] = eq.FORMULAS["rollout"].replace("<mi>h</mi>", "<mi>k</mi>")
    objective_prefix = row(
        eq.sup(eq.ut, o("*")), o("="),
        eq.under(i("arg min"), row(eq.U, o("∈"), eq.sub(i("𝒰"), eq.t))),
        o("["),
    )
    eq.FORMULAS["objective"] = row(
        objective_prefix, eq.expect, o("["), eq.delay, o("]"), o("+"),
        eq.sub(i("λ"), i("r")), eq.sub(i("CVaR"), i("α")), eq.fence(i("L")), o("]"),
    )


def insert_report():
    extend_equations()
    doc = Document(ROOT / "work/选题报告_修订前.docx")
    paras = doc.paragraphs
    first = next(i for i, p in enumerate(paras) if p.text == "（5）面向行人的学习型博弈模型")
    last = next(i for i, p in enumerate(paras) if p.text == "（7）预研原型的评分与执行")
    anchor = paras[last]
    normal = deepcopy(paras[first + 1]._p.pPr)
    heading = deepcopy(paras[first]._p.pPr)
    formula = deepcopy(next(p._p.pPr for p in paras[first:last] if p._p.xpath(".//m:oMath")))

    for p in paras[first:last]:
        p._p.getparent().remove(p._p)
    for block in SOURCE.split("\n\n"):
        block = block.strip()
        if not block:
            continue
        p = anchor.insert_paragraph_before()
        math = re.fullmatch(r"\[\[EQ:([a-z]+)\]\]", block)
        if math:
            p._p.append(deepcopy(formula))
            p.paragraph_format.first_line_indent = Pt(0)
            p._p.append(eq.math_element(math.group(1)))
        elif block.startswith("##"):
            p._p.append(deepcopy(heading))
            title = p.add_run(block.lstrip("# "))
            if block.startswith("### "):
                title.bold = True
                p.paragraph_format.space_before = Pt(5)
        else:
            p._p.append(deepcopy(normal))
            p.add_run(block)
            if re.search(r"式（[1-9](?:[a-z])?）[。．]?$", block) or block.startswith("式（"):
                p.paragraph_format.keep_with_next = True

    last_ref = next(p for p in reversed(doc.paragraphs) if p.text.startswith("[29] TESLA"))
    ref = deepcopy(last_ref._p)
    last_ref._p.addnext(ref)
    ref_texts = ref.xpath(".//w:t")
    ref_texts[0].text = ("[30] ROCKAFELLAR R T, URYASEV S. Conditional value-at-risk for general loss "
                         "distributions[J]. Journal of Banking & Finance, 2002, 26(7): 1443–1471. "
                         "https://doi.org/10.1016/S0378-4266(02)00271-6")
    for node in ref_texts[1:]:
        node.text = ""
    assert sum(bool(p._p.xpath(".//m:oMath")) for p in doc.paragraphs) == 12
    doc.save(ROOT / "output/选题报告.docx")


def deck_pages():
    ns = {"a": "http://schemas.openxmlformats.org/drawingml/2006/main",
          "p": "http://schemas.openxmlformats.org/presentationml/2006/main"}
    with ZipFile(ROOT.parents[1] / "documents/开题答辩.pptx") as deck:
        for i in range(1, 21):
            slide = etree.fromstring(deck.read(f"ppt/slides/slide{i}.xml"))
            labels = []
            for shape in slide.xpath("p:cSld/p:spTree/p:sp", namespaces=ns):
                label = "".join(shape.xpath(".//a:t/text()", namespaces=ns))
                offset = shape.find("p:spPr/a:xfrm/a:off", ns)
                if label and offset is not None and int(offset.get("y")) < 1_260_000:
                    labels.append(label)
            title = " · ".join(labels) or "面向多智能体的轨迹预测与博弈决策方法研究"
            notes = etree.fromstring(deck.read(f"ppt/notesSlides/notesSlide{i}.xml"))
            paras = notes.xpath(
                '//p:sp[p:nvSpPr/p:nvPr/p:ph[@type="body"]]/p:txBody/a:p', namespaces=ns
            )
            body = ["".join(p.xpath(".//a:t/text()", namespaces=ns)) for p in paras]
            body = [p for p in body if p.strip()]
            seconds = int(re.search(r"(\d+)\s*秒", body[0]).group(1))
            yield i, title, seconds, body[1:]


def math_backup():
    main = re.findall(r"\\\[(.*?)\\\]", (ROOT / "work/CORE_MODEL.md").read_text(encoding="utf-8"), re.S)
    names = ("state", "belief", "inner", "response", "rollout", "objective", "constraint", "cvar", "policy")
    assert len(main) == len(names)
    equations = dict(zip(names, [s.strip() for s in main]))
    equations["rollout"] = re.sub(r"(?<![a-zA-Z])h(?![a-zA-Z])", "k", equations["rollout"])
    equations["objective"] = equations["objective"].replace("\n\\mathbb", "\n\\Bigl[\\mathbb") + "\\Bigr]"
    equations.update({
        "lagrange": r"\mathcal L(q,\mu)=\sum_a q_aQ_a+T\sum_a q_a\log(q_a/p_a)+\mu(\sum_a q_a-1).",
        "stationary": r"\frac{\partial\mathcal L}{\partial q_a}=Q_a+T[\log(q_a/p_a)+1]+\mu=0.",
        "tail": r"P(L>\eta)\leq 1-\alpha\leq P(L\geq\eta).",
    })
    section = re.sub(r"^## ", "### ", SOURCE, flags=re.M)
    section = re.sub(r"^### (?!（)", "#### ", section, flags=re.M)
    return re.sub(r"\[\[EQ:([a-z]+)\]\]", lambda m: "$$\n" + equations[m[1]] + "\n$$", section)


def build_guide():
    pages = list(deck_pages())
    seconds = sum(page[2] for page in pages)
    guide = ["# 开题答辩逐页讲解", "",
             f"按确认版的 {len(pages)} 页顺序讲，逐页备注合计约 {seconds//60} 分 {seconds%60} 秒。"
             "剩余时间留给停顿和指图。公式的完整推导放在文末备答，现场需要时再展开。", ""]
    elapsed = 0
    for index, title, duration, notes in pages:
        elapsed += duration
        if index == 10:
            notes[0] = notes[0].replace("下面用借道示例来看动作如何改变响应。",
                                          "前一页的借道分支就是候选改变对方响应的例子。")
        guide.extend([f"## 第 {index} 页  {title}", "",
                      f"{'重点讲' if duration >= 30 else '简讲'}，{duration} 秒，累计 {elapsed//60}:{elapsed%60:02d}。", ""])
        for line in notes:
            guide.extend([f"**{line}**" if line in {"图文说明", "来源"} else line, ""])
    previous = (ROOT / "work/旧讲解.md").read_text(encoding="utf-8")
    begin = previous.index("## 备答：案例筛选与评分")
    end = previous.index("## 现场展开的问题")
    scoring = previous[begin:end].replace("第 12 页给出这个候选排序方法，第 20 页给出最终回合怎么评价。",
                                         "第 12 页说明候选排序，第 20 页说明整车比较的判断标准。")
    questions = previous[end:].replace("第 10、11、15 页", "第 9、11、15 页")
    questions = questions.replace("第 12、16、18 页", "第 12、16 页").replace("第 4、19 页  结果", "第 3、19 页  结果")
    guide.extend([scoring.rstrip(), "", questions.rstrip(), "", "## 备答 逐式讲解核心模型", "",
                  (ROOT / "oral_backup.md").read_text(encoding="utf-8").strip(),
                  "", "### 公式与完整推导", "", math_backup().rstrip(), ""])
    (ROOT / "output/开题答辩逐页讲解.md").write_text("\n".join(guide), encoding="utf-8")


SOURCE = (ROOT / "model_explanation.md").read_text(encoding="utf-8")
if __name__ == "__main__":
    insert_report()
    build_guide()
