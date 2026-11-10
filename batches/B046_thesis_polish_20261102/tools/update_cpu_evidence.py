from pathlib import Path
from zipfile import ZipFile
from lxml import etree as E
import json

root=Path(__file__).resolve().parents[3]
batch=root/'batches/B046_thesis_polish_20261102'
source=batch/'backup/pre_cpu_update/选题报告.docx'
out=batch/'work/cpu_update/input';out.mkdir(parents=True,exist_ok=True)
target=out/'选题报告.docx'
ns={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
old='当前已完成单自车与单行人的核心架构设计，模块、接口、行为案例和时间契约通过33项设计检查。目前正在实现观测、信念、候选响应、延迟与运动闭环，随后完成CPU案例和CARLA物理对照；开源模型增强和学习方法在基础闭环验证后接入。'
new='已完成18个模块的代码骨架和单车单行人CPU闭环先导，52项框架检查与17项组件测试通过。8回合配对对照全部完成、4例原样重复逐帧一致，退让案例完成驻留并恢复通行；下一步接入CARLA开展物理验收。'
with ZipFile(source) as z:
    infos=z.infolist(); parts={i.filename:z.read(i.filename) for i in infos}
doc=E.fromstring(parts['word/document.xml']);found=0
for p in doc.xpath('//w:p',namespaces=ns):
    texts=p.xpath('.//w:t',namespaces=ns)
    if ''.join(x.text or '' for x in texts)==old:
        texts[0].text=new
        for x in texts[1:]:x.text=''
        found+=1
assert found==1,found
parts['word/document.xml']=E.tostring(doc,encoding='utf-8',xml_declaration=True,standalone=True)
with ZipFile(target,'w') as z:
    for info in infos:z.writestr(info,parts[info.filename])
(batch/'records/cpu_update_docx_edit.json').write_text(json.dumps({'before':old,'after':new,'matches':found},ensure_ascii=False,indent=2),encoding='utf-8')
print(target)
