# 《抛物线求积》首段审查说明

先读第 233–234 页序言，区分多西修斯这一文本受话人和原拟告知的科农。两条关系只描述序言所能支持的内容。作者的力学发现经历保留为自述。

第 16–17 命题与第 22–24 命题分属两条论证。两条路径引用同一面积结论。第 24 命题的任意小余量与第 20 命题推论是结构比照，明确标作推断。阅读段落次序独立保存。Cambridge 章节与 Harvard 扫描属于同一 Heath 编译传统，登记为同一文本来源。现代研究取 Winters 2025 的章节划分与过渡命题解释，其证据角色为学术解释。

## 映射与限制

可将人物、作品和序言映射到现有 person/work/document 类型，将命题与面积结论暂映射为带稳定 ID 的 knowledge_topic。Research Context 用 sections 和 memberships 保存可编辑组织，宏观锚点以 researcher_defined 语义映射 archmath 和 conic。HistoricalClaim 可保留 assertedBy、statement 和带定位的 evidence.note，草稿审核状态进入待审记录。

当前 HistoricalClaim.reviewStatus 将主张性质与部分审核状态混在同一枚举中，无法无损持久化本草稿的两个维度。现有关联角色可保存 source 和 target，但 proof_uses、derives、intended_to_inform 等语义尚未验收，通用映射必须保留类型含义和推断状态。首次导入宜优先验证序言和命题 16–17，随后补第二种论证。草稿保留原始字段，等待正式映射评审。

## 复核范围

已核读 Heath 英译本的序言、命题 16、17、22、23、24 及其相邻援引，已查阅 Winters §1 与注 37、40。Harvard PDF 的印刷页与命题编号用于定位。未校勘希腊文、信件实际收讫与传播。已运行 JSON 解析、ID 唯一、证据来源和角色端点、段落顺序、共用结论与宏锚点引用检查。

## 默认入口试验

在 `sw` 生成可独立导入的临时工作空间。样本包含公共宏观骨架和《抛物线求积》专题。转换器加入试验自定义类型、关系角色与语境；原领域包保持原值。草稿的主张性质、复核进度和提出者保存在结构化草稿中，导入版映射至现有证据状态和解释说明。此轮尚未生成正式分片领域包。

```powershell
npm run build:core
node research-cases/greek-mathematical-sciences/build-quadrature-workspace.mjs .quadrature-workspace.json
$env:MAILUO_QUADRATURE_WORKSPACE='.quadrature-workspace.json'
$env:MAILUO_BASE_URL='http://127.0.0.1:5173/'
node tests/browser/quadrature-pilot.cjs
```

测试需要启动 Web 应用和本机 Edge，并能解析 `playwright-core`。可设置 `MAILUO_PLAYWRIGHT_MODULE` 和 `MAILUO_BROWSER_EVIDENCE` 指定依赖和证据目录。Edge 已通过默认三维入口导入、从阿基米德求积打开专题、调整力学阅读步骤、打开命题 17 的原文定位、撤销和在新工作空间恢复 ZIP。提交前发现默认三维把未提供布局坐标的导入微观节点叠到原点。试读版用既有 ELK 接口生成视图坐标，通用导入布局另行复验。双论证共享结论由输入引用测试覆盖；两条路径在图中的完整实操待验。
