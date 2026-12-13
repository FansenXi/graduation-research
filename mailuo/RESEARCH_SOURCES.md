# 研究资料

## 2026-12-13 · 指数景深复验

继续使用下文的牛顿分类阅读原件。对照 `f1308a0` 和 `1a5555e` 的相同视点。两组都用[真实操作脚本](sw/tests/browser/depth-journey.mjs)从首页打开独立副本，保存每步的原始 PNG、相机、显示位置与帧缓冲采样。[逐帧核验](sw/tests/browser/verify-depth.mjs)按每层实际焦深检查新版记录。跟踪样本是「月球位置资料」，另用弗拉姆斯蒂德及其背后的书信观察投影重叠。未增加史料及阅读关系。测试记录见[第八轮对照](INTERACTION_ACCEPTANCE.md)。

## 2026-12-13 · 无边界俯视对照

输入为[牛顿分类阅读项目](案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj)，SHA-256 为 `e05f1b594711ddfa07345645f26628955cf8abfa87f77d86df26520f4331a347`。四层分别为 3 项发现、11 个小事件、18 个人物和 20 份著作、书信与手稿。节点配色、形状、关系和阅读路线均取自项目，未加入新的史料或历史判断。

[俯视脚本](sw/tests/browser/overhead-journey.mjs)与[逐层展开脚本](sw/tests/browser/reader-journey.mjs)按操作分别记录截图和投影。[第七轮复验](INTERACTION_ACCEPTANCE.md)中的有边界试版为开发中间构建，仅保留窄窗对照。两端还调整了下层尺度、配色和虚化，不据此单独推断某一种视觉手段的贡献。

## 2026-12-13 · 首次阅读对照

沿用下文同一份牛顿分类阅读项目及其来源。以 `ee39211` 和 `6c85c2e` 的实际页面为观察对象，按[初读脚本](sw/tests/browser/reader-journey.mjs)记录点击、鼠标位置、相机、可见标题和节点投影。日期 1671/2 沿用项目字段。对照没有增补历史主张或更改作者路线。[交互复验](INTERACTION_ACCEPTANCE.md)区分界面实测、静图判读和仍待真人检验的问题。

## 2026-12-13 · 分层阅读对照材料

使用仓库中的[牛顿分类阅读项目](案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj)，SHA-256 为 `e05f1b594711ddfa07345645f26628955cf8abfa87f77d86df26520f4331a347`。对照使用相同的三个发现、四层显示和原阅读路线。通过同一编辑器切换取景记录节点位置，用独立文件副本检查编辑。测试单位为具体显示和操作步骤，未招募读者，也未新增史料或更改史实判断。测量与解释范围见[交互复验](INTERACTION_ACCEPTANCE.md)。

## 2026-12-12 · 原位换书和引文复核

本轮查阅以下一手材料。

- 早期路线见 `75e010f` 的 [R1](docs/roadmap/R1.md)。项目设计在 `03bbc3d` 收录的 [产品与研究设计说明](docs/01_产品与研究设计说明.md) 和 [交互设计与语义缩放规范](docs/04_交互设计与语义缩放规范.md) 提出了跨尺度探索、版本证据与可逆视口。现行交互规范还明确了统一关系的语义和导航资格。
- [分层空间阅读方案](docs/分层空间阅读_实现与验收方案.md)和[案例里的两本书](案例项目/牛顿时代的科学协作/README.md#从付印决定读到两部书)给出位置、角色和返回行为的验收依据。
- 浏览器试验读取仓库内的牛顿分类阅读项目，SHA-256 为 `e05f1b594711ddfa07345645f26628955cf8abfa87f77d86df26520f4331a347`。报告中的书信、日期和角色来自项目已有记录。读到链接与页码仅说明界面可定位到该资料。
- 版本引文的补充试验使用两层通信测试数据。原稿与校订稿仅用于检查摘录和审核状态。该示例不计入牛顿项目的记录和史料。详见[操作证据](INTERACTION_ACCEPTANCE.md)。

**2026-12-12 第三轮交互复验。** [分类阅读案例](案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj)作为实测输入，原件哈希及路径见[全图点选记录](INTERACTION_ACCEPTANCE.md)。验收在临时副本中新建的节点、长文和剪切标记仅供操作测试。标题明暗、位置、来路和线条均属界面呈现，不表达史料可信度或因果判断。

**2026-12-12 第二轮实操。** 为验证默认方向而在示例副本中出现的反向授课记录只属于[操作证据](INTERACTION_ACCEPTANCE.md)。原始牛顿案例和示例没有改动。

**2026-12-12 交互复验。** [分类阅读项目](案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj)只用于检验搜索、画布和阅读交互。空白项目中新连的牛顿与莱布尼茨，以及虚构项目中的书稿校订等内容均为操作样本，不作为史实或研究来源。见[复验记录](INTERACTION_ACCEPTANCE.md)。

**2026-12-12 测试材料。** [多语义示例](evidence/semantic-editor/semantic-demo.mlproj)中的人物、关系和《来往书信汇编》为虚构测试数据。牛顿项目的重复关系只在集成测试的内存副本中生成。两者均不可作为史料引用。

**2026-12-07 分层空间与镜头参考。** Three.js 的 [Object3D 局部／世界坐标转换](https://threejs.org/docs/pages/Object3D.html)、[Raycaster](https://threejs.org/docs/pages/Raycaster.html) 和[射线与平面求交](https://threejs.org/docs/pages/Ray.html)可用于稳定图层映射及鼠标定位。van Wijk 与 Nuij 的 [Smooth and Efficient Zooming and Panning](https://vanwijk.win.tue.nl/zoompan.pdf)及其 [D3 二维实现](https://d3js.org/d3-interpolate/zoom)提供连续平移与缩放的参考；它们本身不能替代三维跨层关系和真实界面验收。[实施方案](docs/分层空间阅读_实现与验收方案.md)

牛顿案例总览画出两种关联。牛顿在 1672 年的光学论文中报告不同色光的折射程度；1687 年《原理》卷一第十四节、命题 96 后的附注，把折射光线与受力物体的轨迹作数学类比，并说明讨论仅限轨迹。项目据此连起两项研究，保留白光成分由实验论证这一层区别。[1672 年光学论文，第 3081 页](https://www.newtonproject.ox.ac.uk/view/texts/diplomatic/NATP00006) · [1687 年《原理》初版，卷一第十四节附注](https://www.e-rara.ch/download/pdf/208092.pdf#page=7)

引力与彗星之间还可以追到算法的实际使用。哈雷在 1687 年 4 月 5 日致牛顿的信里建议，用他的轨道算法检验历次彗星是否曾经回归。1705 年《彗星概要》比较 1531、1607 和 1682 年的记录，第 22 页预言回归，第 23 页将计算方法指向《原理》卷三末。本次核对的材料没有给出白光分色在这项回归计算中起直接作用的证据。[1687 年书信刊本，附录 B.16](https://pages.jh.edu/rrynasi1/dnl/Ball1893AnEssayOnNewtonsPrincipia.pdf#page=185) · [1705 年《彗星概要》英译本，第 22–23 页](https://archive.org/details/synopsisofastron00hall/page/22/mode/2up)

《原理》的两项勘误可以在同一页原信上交叉核对。1686 年 10 月 18 日，牛顿在致哈雷信的首段给出 GK 的改法，感谢收信人提醒，又说明随信寄去修订的附注开头和第 63 图。同页后段另列 Paget 留意到的四处勘误，逐项指向印张第 6、8、14、18 页。两件事的横向联系是牛顿在同一封付印通信中分别处理了它们。原件藏于伦敦皇家学会，档号 EL/N1/58，位置 f. 58r。[原信转录](https://www.newtonproject.ox.ac.uk/view/texts/normalized/NATP00328)

光学争论可核对牛顿 1672 年 4 月 13 日致出版者的答复。文首复述帕尔迪斯对太阳光入射角的异议，再说明实验如何布置棱镜。星表工作可核对弗拉姆斯蒂德未刊序言 f. 90，他在这里说明请赖利、克罗斯思韦特分别计算新观测恒星的位置。两份材料均依据有署名的当事人叙述。[牛顿的光学答复](https://www.newtonproject.ox.ac.uk/view/texts/diplomatic/NATP00013) · [弗拉姆斯蒂德的序言](https://www.newtonproject.ox.ac.uk/view/texts/normalized/OTHE00033)

牛顿案例把哈雷在《彗星概要》中提出的回归预言与后来看到彗星的事件分开登记。1705 年著作的馆藏说明用于核对哈雷比较的历次出现及其预言；NASA 年表用于核对帕利奇在 1758 年 12 月 25 日的观测。两份资料对预计回归年份的表述有差异，项目分别说明了各自支持的内容。[俄克拉何马大学《彗星概要》展品说明](https://galileo.ou.edu/exhibits/synopsis-cometary-astronomy-philosophical-transactions-royal-society-london.html) · [NASA 天文年表](https://heasarc.gsfc.nasa.gov/docs/heasarc/headates/1700.html)

牛顿案例的材料路线可以交叉核对书信和当事人的回忆。哈雷在 1686 年 5 月 22 日的信中向牛顿交代第一卷的呈交流程。弗拉姆斯蒂德在未刊序言 ff. 74–75 回忆自己提供的彗星视路径和初版《原理》中的轨道图。f. 87r 处的 1710 年巡视令由转录版编者据 Baily 1835 年刊本补入。[哈雷信件刊本](https://rcin.org.pl/Content/235304/6087.pdf#page=168) · [弗拉姆斯蒂德未刊序言及编者说明](https://www.newtonproject.ox.ac.uk/view/texts/normalized/OTHE00033)

牛顿时代的科学协作案例采用皇家学会档案、牛顿项目的书信和手稿转录，以及图书馆与博物馆的馆藏说明。每项材料在项目内按具体人物、关系或作品登记，包括《原理》付印手稿 MS/69、弗拉姆斯蒂德的未刊序言和亨特编制的矿物清单 RB/2/31/1。[案例与原始资料入口](案例项目/牛顿时代的科学协作/README.md)

**2026-12-02 界面走查依据。** 本轮界面候选依据书页案例的首次视觉走查和用户对纯视觉及操作便利性的要求。走查使用隔离副本和软件渲染，记录了操作路径与未覆盖范围；它是视觉代理观察，不是人类用户研究。本机原始报告位于 `D:/Grad/mailuo/acceptance/editor-service-20261201/visual-walkthrough-20261202/run-visual-01/REPORT.md`。

**2026-12-01 界面设计参考。** 工作台参考 Unity 官方手册中层级、场景、属性检查器和项目资源窗口的分工，应用于脉络的图层、对象与关系编辑。[Unity Editor 窗口说明](https://docs.unity3d.com/cn/2022.3/Manual/UsingTheEditor.html)

- 真实案例流程验收材料：孙烈《德国克虏伯与晚清火炮——贸易与仿制模式下的技术转移》，山东教育出版社；[书名页](research/evidence/book/front003.jpg)和[版权页](research/evidence/book/front004.jpg)记载作者、出版社和 ISBN。版权页的 CIP 年份与下方版次年份不一致，暂不据此确定出版年份。[第 304 页](research/evidence/book/page318.jpg)涉及克虏伯、满德商行及火炮仿制，[第 306 页](research/evidence/book/page320.jpg)涉及人物交往和技术转移。验收项目引用的是该书的研究叙述，不冒称已核实原始档案；原始本机副本仍保留在 `_work/book/img/`。

- `_work/thread` 保存用户指定会话的两份本地归档，待核读研究设计与技术路线。
- `_work/book` 保存案例摘录和原页图像，待核实完整书目信息、页码与可支持的历史主张。
- `report/template.docx`、`report/output` 和 `report/qa/proposal.pdf` 是本地格式与历史稿件线索，正式模板与学校要求待核实。
- Royal Society 档案 EL/A/14 已验证可在应用显示馆藏定位。其对应历史内容与证据层级待正式报告核查。

摆钟候选材料。《惠更斯全集》第 XVII 卷第 77 页收录 1658 年乌得勒支塔钟改装合同抄录，用于核查科斯特签约和改装义务。实际履约仍需独立依据。https://www.dbnl.org/tekst/huyg003oeuv17_01/huyg003oeuv17_01_0010.php
