import json
import posixpath
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from lxml import etree

P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
NS = {"p": P, "a": A}


def read_xml(package, path):
    return etree.fromstring(package.read(path))


def xml(node):
    return etree.tostring(node, encoding="UTF-8", xml_declaration=True)


def part(parent, target):
    return target.lstrip("/") if target.startswith("/") else posixpath.normpath(
        posixpath.join(posixpath.dirname(parent), target)
    )


def rels_of(path):
    folder, filename = posixpath.split(path)
    return f"{folder}/_rels/{filename}.rels"


def slide_parts(package):
    path = "ppt/presentation.xml"
    presentation = read_xml(package, path)
    rels = read_xml(package, rels_of(path))
    targets = {r.get("Id"): r.get("Target") for r in rels}
    nodes = presentation.find(f"{{{P}}}sldIdLst")
    return presentation, rels, nodes, [part(path, targets[n.get(f"{{{R}}}id")]) for n in nodes]


def set_shape_text(shape, value):
    runs = shape.xpath(".//a:t", namespaces=NS)
    assert runs
    runs[0].text = value
    for run in runs[1:]:
        run.text = ""


def update_original_slide(package, path, order):
    s = read_xml(package, path)
    shapes = s.xpath("p:cSld/p:spTree/p:sp", namespaces=NS)
    number = []
    agenda = {"03—04": "04—05", "05—15": "06—16", "16—18": "17—18", "19—21": "19—21"}
    seen = set()
    for shape in shapes:
        text = "".join(shape.xpath(".//a:t/text()", namespaces=NS))
        if order == 2 and text in agenda:
            set_shape_text(shape, agenda[text])
            seen.add(text)
        pos = shape.find("p:spPr/a:xfrm/a:off", NS)
        if (pos is not None and int(pos.get("x")) >= 1000 * 9525
                and int(pos.get("y")) >= 645 * 9525 and re.fullmatch(r"\d\d", text)):
            number.append(shape)
    assert len(number) == 1, (path, order)
    assert order != 2 or seen == set(agenda)
    set_shape_text(number[0], f"{order + 1:02d}")
    return xml(s)


def insert():
    out = {}
    with ZipFile("work/用户当前版.pptx") as source, ZipFile("work/artifact-draft.pptx") as draft:
        presentation, rels, nodes, slides = slide_parts(source)
        assert len(slides) == 20
        _, _, _, authored_slides = slide_parts(draft)
        authored = authored_slides[1]
        authored_data = read_xml(draft, authored)
        assert "选题背景" in authored_data.xpath(".//a:t/text()", namespaces=NS)
        new_slide = "ppt/slides/slide21.xml"
        new_notes = "ppt/notesSlides/notesSlide21.xml"
        original_slide_rels = read_xml(source, rels_of(slides[2]))
        layout = next(r.get("Target") for r in original_slide_rels if r.get("Type").endswith("/slideLayout"))
        slide_rels = read_xml(draft, rels_of(authored))
        original_notes = next(r.get("Target") for r in original_slide_rels if r.get("Type").endswith("/notesSlide"))
        old_notes_rels = read_xml(source, rels_of(part(slides[2], original_notes)))
        notes_master = next(r.get("Target") for r in old_notes_rels if r.get("Type").endswith("/notesMaster"))
        for index, relation in enumerate(slide_rels):
            kind = relation.get("Type").split("/")[-1]
            target = relation.get("Target")
            if kind == "slideLayout":
                relation.set("Target", layout)
            elif kind == "image":
                suffix = posixpath.splitext(target)[1]
                name = f"g013-act-{index}{suffix}"
                out[f"ppt/media/{name}"] = draft.read(part(authored, target))
                relation.set("Target", f"../media/{name}")
            elif kind == "notesSlide":
                draft_notes = part(authored, target)
                notes_rels = read_xml(draft, rels_of(draft_notes))
                for note_rel in notes_rels:
                    kind = note_rel.get("Type").split("/")[-1]
                    note_rel.set("Target", {"slide": "../slides/slide21.xml", "notesMaster": notes_master}[kind])
                out[new_notes] = draft.read(draft_notes)
                out[rels_of(new_notes)] = xml(notes_rels)
                relation.set("Target", "../notesSlides/notesSlide21.xml")
            else:
                raise ValueError(kind)
        out[new_slide] = draft.read(authored)
        out[rels_of(new_slide)] = xml(slide_rels)

        rel_id = "rIdG013Background"
        assert not any(r.get("Id") == rel_id for r in rels)
        etree.SubElement(rels, f"{{{REL}}}Relationship", Id=rel_id,
                         Type=f"{R}/slide", Target="slides/slide21.xml")
        node = etree.Element(f"{{{P}}}sldId", id=str(max(int(n.get("id")) for n in nodes) + 1))
        node.set(f"{{{R}}}id", rel_id)
        nodes.insert(1, node)
        out["ppt/presentation.xml"] = xml(presentation)
        out["ppt/_rels/presentation.xml.rels"] = xml(rels)
        types = read_xml(source, "[Content_Types].xml")
        for path, kind in [(new_slide, "slide"), (new_notes, "notesSlide")]:
            etree.SubElement(types, f"{{{CT}}}Override", PartName=f"/{path}",
                             ContentType=f"application/vnd.openxmlformats-officedocument.presentationml.{kind}+xml")
        out["[Content_Types].xml"] = xml(types)
        for i, path in enumerate(slides[1:], 2):
            out[path] = update_original_slide(source, path, i)
        if "docProps/app.xml" in source.namelist():
            app = read_xml(source, "docProps/app.xml")
            slides_count = app.find("{*}Slides")
            if slides_count is not None:
                slides_count.text = "21"
                out["docProps/app.xml"] = xml(app)

        with ZipFile("work/draft.pptx", "w", compression=ZIP_DEFLATED) as output:
            for item in source.infolist():
                output.writestr(item, out.get(item.filename, source.read(item)))
            for path, data in out.items():
                if path not in source.namelist():
                    output.writestr(path, data)
    with ZipFile("work/draft.pptx") as output:
        assert output.testzip() is None
        assert slide_parts(output)[3] == [slides[0], new_slide, *slides[1:]]


def guide():
    info = json.loads(Path("work/background-notes.json").read_text(encoding="utf-8"))
    duration = info["seconds"]
    src = Path("work/原逐页讲解.md").read_text(encoding="utf-8")
    src = src.replace("面向多智能体的轨迹预测与博弈决策方法研究",
                      "面向视觉语言动作模型多智能体的轨迹预测与博弈决策方法研究", 1)
    total = 364 + duration
    src = src.replace("20 页顺序讲，逐页备注合计约 6 分 4 秒",
                      f"21 页顺序讲，逐页讲稿合计约 {total//60} 分 {total%60} 秒")
    src = re.sub(r"第 (\d+(?:、\d+)*) 页", lambda m: "第 " + "、".join(
        str(int(n) + (int(n) >= 2)) for n in m[1].split("、")
    ) + " 页", src)
    first, rest = src.split("## 第 3 页", 1)

    def shift_time(match):
        minute, seconds = int(match[1]), int(match[2])
        elapsed = minute * 60 + seconds + duration
        return f"累计 {elapsed//60}:{elapsed%60:02d}"

    rest = re.sub(r"累计 (\d+):(\d\d)", shift_time, rest)
    block = (
        f"## 第 2 页  {info['title']}\n\n简讲，{duration} 秒，累计 0:{duration + 8:02d}。\n\n"
        f"{info['talk']}\n\n**图文说明**\n\n{info['detail']}\n\n"
        f"**来源**\n\n{info['source']}\n\n"
    )
    result = first + block + "## 第 3 页" + rest
    assert re.findall(r"^## 第 (\d+) 页", result, re.M) == [str(i) for i in range(1, 22)]
    assert result.count("$$") == 24
    Path("output/开题答辩逐页讲解_含选题背景.md").write_text(result, encoding="utf-8")


insert()
guide()
