# 第4章  预研基础与可行性分析

## 4.1 现有原型与数据基础

系统原型已形成与界面无关的TypeScript内核，覆盖Schema解释、多角色关系约束、编辑事务与撤销、分片读取与索引校验、视图位置编辑、语义投影、增量布局、相机与手势控制、数据包导入导出与迁移。原型同时包含React工作台源码与数据维护工具，为后续界面实现提供了代码基础。

数据包经过审计，包含67个对象、94条关系、7项来源，按8个分片组织。对象覆盖12类记录类型，关系覆盖25类关系类型；其中宏观对象43个，望远镜专题的微观测案例24个，集中在1665年至1666年的通信、仪器、人物与事件。7项来源均为皇家学会馆藏目录摘要，审核状态区分候选、目录已定位与解释性关系。表4.1给出数据构成。

[[TABLE:数据]]

原型验证包括数据审计、内核自动测试与迁移测试。审计确认分片数量、索引与摘要值一致；自动测试覆盖类型约束、关系角色、事务回滚、投影与布局等模块。测试记录显示部分验证在没有图形界面的环境下完成，浏览器端到端、真机手势与大图性能尚未纳入当前验证范围；数据维护工具的回滚测试在Windows换行符处理上出现一次不一致，已列为工程问题，不影响数据审计结论。本研究将这些项目列入工程测试计划。现有数据是工程验证样本，不是完成审定的科技史知识库，这一区别在数据说明与论文中都会保留。

## 4.2 领域材料与案例基础

望远镜专题的材料基础来自公开馆藏目录。皇家学会的Science in the Making与CalmView目录提供奥祖—奥尔登堡通信、奥尔登堡—惠更斯、奥尔登堡—芬奇与奥尔登堡—波义耳信件的目录信息，包括通信双方、日期与主题[51]。目录信息不能替代原文，这一限制正好构成证据级别设计的真实检验：系统需要区分“目录里提到”与“原文能够支持”的陈述。孙烈的专著提供了三类图式的结构与图例[6]，可作为图式复现的参照。The Sphere与Zamani等人的研究提供了多层网络与知识演化的方法参照[11,12]，但不直接提供本课题所需的对象级数据；公共骨架的扩展依赖可公开获取的科技史通史、专题研究与馆藏目录。

版权与学术规范方面，研究只公开合法获取的书目信息、短段引文与结构化重建结果，不复制受版权保护的图版与长段正文；受限材料保留元数据与访问标识。图式复现注明来源与重绘关系，避免把原作者的判断表述为本研究的发现。

## 4.3 技术与工具基础

开发以TypeScript与React为主，内核与界面解耦；数据维护与审计使用Python脚本；数据包采用清单、JSONL分片、记录索引与Schema文件，便于版本管理与审计。原型已具备数据导入导出、迁移与校验工具，能够支撑领域数据的增量扩展。关联服务计划接入可替换的语言模型接口，候选以结构化格式保存，模型与提示词版本随候选记录；实验平台记录任务日志、时间与操作序列，支持被试内与组间设计。

课题所需的软硬件条件在现有环境中可以得到满足。开发与测试在个人工作站完成，性能测试覆盖桌面浏览器与至少一台触屏设备；实验通过校内招募与线上问卷组织；领域评议以小型研讨会与书面审核结合。系统不依赖大规模GPU训练，关联服务使用现有模型接口，避免把算力作为研究前提。

## 4.4 研究条件、风险与备选方案

领域合作是本研究的关键条件。计划在开题后两个月内联系科技史与数字人文方向的研究者，形成3至5人的评议小组，参与关系语义、证据规范、任务与答案的制定。如果合作进度不及预期，研究先以公开馆藏目录与开放研究文献完成数据与任务，再把专家评议安排到中期与后期，调整实验顺序，不降低证据与审核要求。

参与者招募存在不确定性。研究者实验以12至24人为目标，学习者实验以20至30人为目标。若研究者样本不足，将扩大数字人文与历史学研究生样本并分层报告，同时保留专家评议作为领域判断依据，不把学习者结果当作研究者结论。

技术风险主要有三处：多视图生成的配置复杂度、浏览器端大图性能、关联服务的稳定性。对应措施是限定首批模板与数据规模、优先实现索引与可见集计算、对模型服务设置降级与缓存；性能不达标时先定位模块，再决定是否引入Web Worker或WebGL，不把技术替换当作研究结论。范围风险通过模块优先级控制：内核与数据、研究者工作台、视图与交互、关联服务依次推进，关联服务可以在评价阶段降级为人工整理基线。

综合来看，课题已有可测试的原型、可审计的数据与可公开的材料，研究问题与评价路径明确，主要不确定性集中在领域合作与参与者招募；这两项都有可执行的备选方案，课题具备开展条件。

# 参考文献

[1] Merton R K. Science, Technology and Society in Seventeenth Century England[J]. Osiris, 1938, 4: 360-632.
[2] Shapin S. The Invisible Technician[J]. American Scientist, 1989, 77(6): 554-563.
[3] van Helden A. The Invention of the Telescope[J]. Transactions of the American Philosophical Society, 1977, 67(4): 1-67.
[4] Galilei G. Sidereus Nuncius[M]. Venice: Thomas Baglioni, 1610.
[5] Hooke R. Micrographia[M]. London: Jo. Martyn and Ja. Allestry, 1665.
[6] 孙烈. 德国克虏伯与晚清火炮——贸易与仿制模式下的技术转移[M]. 济南: 山东教育出版社, 2015.
[7] 李约瑟. 中国科学技术史[M]. 北京: 科学出版社, 1990.
[8] 吴国盛. 科学的历程[M]. 4版. 北京: 北京大学出版社, 2018.
[9] 卢嘉锡, 席泽宗. 中国科学技术史·科学思想卷[M]. 北京: 科学出版社, 2001.
[10] Lalli R, Wintergrün D. Toward a Computational History of Science: The Dynamics of Socio-Epistemic Networks and the Renaissance of General Relativity[C]//Proceedings of the 39th Annual Conference of the Italian Society for the History of Physics and Astronomy. 2020: 253-265.
[11] Zamani M, Tejedor A, Vogl M, et al. Evolution and transformation of early modern cosmological knowledge: a network study[J]. Scientific Reports, 2020, 10: 19822.
[12] Valleriani M. The Sphere: Knowledge System Evolution and the Shared Scientific Identity of Europe[EB/OL]. https://sphaera.mpiwg-berlin.mpg.de/.
[13] Valleriani M. The Structures of Practical Knowledge[M]. Cham: Springer, 2017.
[14] Debruyne C, Munnelly G, Kilgallon L, et al. Creating a Knowledge Graph for Ireland's Lost History: Knowledge Engineering and Curation in the Beyond 2022 Project[J]. ACM Journal on Computing and Cultural Heritage, 2022, 15(2): 25.
[15] Burrows T. Reproducibility, verifiability, and computational historical research[J]. International Journal of Digital Humanities, 2023, 5: 283-298.
[16] Conroy M, Gillmann C, Harvey F, et al. Uncertainty in humanities network visualization[J]. Frontiers in Communication, 2024, 8: 1305137.
[17] W3C. PROV-O: The PROV Ontology[EB/OL]. (2013-04-30). https://www.w3.org/TR/prov-o/.
[18] CIDOC. Definition of the CIDOC Conceptual Reference Model, Version 7.1.1[EB/OL]. 2021. https://cidoc-crm.org/.
[19] Vrandečić D, Krötzsch M. Wikidata: a free collaborative knowledgebase[J]. Communications of the ACM, 2014, 57(10): 78-85.
[20] Chen X, Zhang Y, Zheng W, et al. How Historians Use Visualization: A Corpus-Driven Mixed-Methods Study[J]. Computer Graphics Forum, 2026, 45(3): e70468.
[21] Hönig R, Chen J, El-Assady M. FishLense: Multi-scale interactive analysis of large knowledge graphs[C]//IEEE VAST Challenge. 2023.
[22] van Bree P, Kessels G. nodegoat: A web-based research environment for the humanities[EB/OL]. https://nodegoat.net/.
[23] Chen C. CiteSpace II: Detecting and visualizing emerging trends and transient patterns in scientific literature[J]. Journal of the American Society for Information Science and Technology, 2006, 57(3): 359-377.
[24] van Eck N J, Waltman L. Software survey: VOSviewer, a computer program for bibliometric mapping[J]. Scientometrics, 2010, 84(2): 523-538.
[25] Bastian M, Heymann S, Jacomy M. Gephi: An Open Source Software for Exploring and Manipulating Networks[C]//Proceedings of the International AAAI Conference on Web and Social Media. 2009, 3(1): 361-362.
[26] Pan S, Luo L, Wang Y, et al. Unifying Large Language Models and Knowledge Graphs: A Roadmap[J]. IEEE Transactions on Knowledge and Data Engineering, 2024, 36(7): 3580-3599.
[27] Edge D, Trinh H, Cheng N, et al. From Local to Global: A Graph RAG Approach to Query-Focused Summarization[EB/OL]. arXiv:2404.16130, 2024.
[28] Boscariol M, Bulla L, Draetta L, et al. Evaluation of LLMs on Long-tail Entity Linking in Historical Documents[EB/OL]. arXiv:2505.03473, 2025.
[29] An B. An Evidence-Centric Knowledge Management System for Humanities Research Powered by Multimodal Large Language Models[J]. Systems, 2026, 14(5): 552.
[30] Yao S, Zhao J, Yu D, et al. ReAct: Synergizing Reasoning and Acting in Language Models[C]//International Conference on Learning Representations. 2023.
[31] Ji S, Pan S, Cambria E, et al. A Survey on Knowledge Graphs: Representation, Acquisition, and Applications[J]. IEEE Transactions on Neural Networks and Learning Systems, 2022, 33(2): 494-514.
[32] Shneiderman B. The Eyes Have It: A Task by Data Type Taxonomy for Information Visualizations[C]//Proceedings of the IEEE Symposium on Visual Languages. 1996: 336-343.
[33] Shneiderman B. Direct Manipulation: A Step Beyond Programming Languages[J]. Computer, 1983, 16(8): 57-69.
[34] Furnas G W. Generalized Fisheye Views[C]//Proceedings of the CHI Conference on Human Factors in Computing Systems. 1986: 16-23.
[35] Perlin K, Fox D. Pad: An Alternative Approach to the Computer Interface[C]//Proceedings of SIGGRAPH. 1993: 57-64.
[36] Cockburn A, Karlson A, Bederson B B. A Review of Overview+Detail, Zooming, and Focus+Context Interfaces[J]. ACM Computing Surveys, 2009, 41(1): 1-31.
[37] Hornbæk K, Bederson B B, Plaisant C. Navigation Patterns and Usability of Zoomable User Interfaces with and without an Overview[J]. ACM Transactions on Computer-Human Interaction, 2002, 9(4): 362-389.
[38] Herman I, Melançon G, Marshall M S. Graph Visualization and Navigation in Information Visualization: A Survey[J]. IEEE Transactions on Visualization and Computer Graphics, 2000, 6(1): 24-43.
[39] von Landesberger T, Kuijper A, Schreck T, et al. Visual Analysis of Large Graphs: State-of-the-Art and Future Research Challenges[J]. Computer Graphics Forum, 2011, 30(6): 1719-1749.
[40] Ghoniem M, Fekete J D, Castagliola P. A Comparison of the Readability of Graphs Using Node-Link and Matrix-Based Representations[C]//Proceedings of the IEEE Symposium on Information Visualization. 2004: 17-24.
[41] Fruchterman T M J, Reingold E M. Graph Drawing by Force-Directed Placement[J]. Software: Practice and Experience, 1991, 21(11): 1129-1164.
[42] Brehmer M, Munzner T. A Multi-Level Typology of Abstract Visualization Tasks[J]. IEEE Transactions on Visualization and Computer Graphics, 2013, 19(12): 2376-2385.
[43] Munzner T. A Nested Model for Visualization Design and Validation[J]. IEEE Transactions on Visualization and Computer Graphics, 2009, 15(6): 921-928.
[44] Sedlmair M, Meyer M, Munzner T. Design Study Methodology: Reflections from the Trenches and the Stacks[J]. IEEE Transactions on Visualization and Computer Graphics, 2012, 18(12): 2431-2440.
[45] Peffers K, Tuunanen T, Rothenberger M A, et al. A Design Science Research Methodology for Information Systems Research[J]. Journal of Management Information Systems, 2007, 24(3): 45-77.
[46] Hevner A R, March S T, Park J, et al. Design Science in Information Systems Research[J]. MIS Quarterly, 2004, 28(1): 75-105.
[47] Satyanarayan A, Moritz D, Wongsuphasawat K, et al. Vega-Lite: A Grammar of Interactive Graphics[J]. IEEE Transactions on Visualization and Computer Graphics, 2017, 23(1): 341-350.
[48] Bostock M, Ogievetsky V, Heer J. D³ Data-Driven Documents[J]. IEEE Transactions on Visualization and Computer Graphics, 2011, 17(12): 2301-2309.
[49] Hart S G, Staveland L E. Development of NASA-TLX (Task Load Index): Results of Empirical and Theoretical Research[M]//Human Mental Workload. Amsterdam: North-Holland, 1988: 139-183.
[50] Brooke J. SUS: A "Quick and Dirty" Usability Scale[M]//Usability Evaluation in Industry. London: Taylor & Francis, 1996: 189-194.
[51] The Royal Society. Science in the Making: Letters from Adrian Auzout to Henry Oldenburg, 1665-1666[EB/OL]. https://makingscience.royalsociety.org/.
