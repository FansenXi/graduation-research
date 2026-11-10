from pathlib import Path
import json
import re
from docx import Document

ROOT = Path(r'D:/Grad/轨迹博弈研究/batches/G006_report_rewrite_20261105')
outline = (ROOT / 'outline.md').read_text(encoding='utf-8-sig')
previous = Document(ROOT / 'backup/选题报告.docx')


def previous_paragraph(match):
    n = int(match.group(1))
    value = previous.paragraphs[n].text.strip()
    if not value:
        raise ValueError(f'原报告段落 {n} 为空')
    if n == 2:
        value = value.replace('图1以', '图1.1以')
    if n == 91:
        value = value.replace('图3对比了', '图4.2对比了')
    if n == 40:
        value = value.replace('车人和车骑案例', '车辆与行人、车辆与骑行者相遇的案例')
    if n == 89:
        value = value.replace('车人、车辆汇入和车骑等场景', '行人过街、车辆汇入和骑行者过街等场景')
    return value


draft = re.sub(r'\[\[OLD:(\d+)\]\]', previous_paragraph, outline)
references = [previous.paragraphs[i].text.strip() for i in range(103, 127)]
references.extend([
    '[25] WEI Y, WANG J, DU Y, et al. ChatDyn: Language-Driven Multi-Actor Dynamics Generation in Street Scenes[EB/OL]. 2024. https://arxiv.org/abs/2412.08685',
    '[26] FU H, ZHANG D, ZHAO Z, et al. MindDrive: A Vision-Language-Action Model for Autonomous Driving via Online Reinforcement Learning[C]//European Conference on Computer Vision. 2026. https://arxiv.org/abs/2512.13636',
    '[27] ABI NADER J, LEE D, DENNLER N, et al. QuickLAP: Quick Language-Action Preference Learning for Semi-Autonomous Agents[EB/OL]. 2025. https://arxiv.org/abs/2511.17855',
])
assert all(text.startswith(f'[{i}]') for i, text in enumerate(references, 1))
draft = draft.replace('[[REFERENCES]]', '\n\n'.join(references))
(ROOT / 'report_source.md').write_text(draft, encoding='utf-8', newline='\n')
body = draft.split('# 参考文献')[0]
metrics = {
    'body_hanzi': sum('\u4e00' <= c <= '\u9fff' for c in body),
    'body_nonspace_characters': sum(not c.isspace() for c in body),
    'references': len(references),
    'figures': len(re.findall(r'^\[\[FIG:', body, flags=re.M)),
    'tables': len(re.findall(r'^\[\[TABLE:', body, flags=re.M)),
    'research_questions': len(re.findall(r'^### 3\.2\.[123]  研究子问题', body, flags=re.M)),
}
(ROOT / 'qa/content_counts.json').write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(metrics, ensure_ascii=False, indent=2))
