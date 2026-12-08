# 三维渲染与跨尺度导航 · 文档索引

2026-12-07 的当前计划见[分层空间阅读：实现与验收方案](../分层空间阅读_实现与验收方案.md)，状态为待实施。下方文档记录 2026-11-18 阶段的设计、实现和验证，涉及当前交互与状态时以新的功能规范、项目状态和验收记录为准。

本目录记录「脉络」2026-11-18 三维渲染升级的审计、设计、实现、验证与限制。所有结论只来自实际执行；未验证项单独标注。

| 文件 | 内容 |
|---|---|
| `01_工程审计.md` | 升级前工程结构、数据流、契约、测试基线、与三维目标的差距、必须保持的不变量 |
| `02_渲染技术方案.md` | 技术选型（Three.js + R3F）、既有 GraphProjection 适配、模块拆分、空间布局、镜头/景深/回映策略、性能预算、测试计划、风险；文末附三层空间最终修订 |
| `03_实现与验证.md` | 实际实现内容、数据流、配置驱动空间与视觉、交互清单、验证环境、单测/构建/浏览器/性能结果、复跑命令、结论边界 |
| `04_视觉Token与动效参数.md` | 颜色/透明度/尺寸/字体/景深 Token，全部运动参数、质量分档、调试面板、设计取舍 |
| `05_已知问题与后续优化建议.md` | 未验证项与 16 条已知限制、按优先级排列的后续优化建议 |
| `06_细节组织契约与AB脊柱草案.md` | 细节组织契约 V1（presentation/connectionExpansions/共享对象/三档模式）与一条真实 A—B 脊柱草案及数据缺口 |
| `07_解耦实现说明.md` | 展示语义契约的实现：schema/view.presentation、connectionExpansions 解析校验、11 处硬编码迁移、兼容回退与测试 |
| `08_事件中心最小网络原型.md` | 数据组织驱动的事件中心最小原型：`lineages.json` 声明成员/顺序/沿边位置，呈现只负责几何与视觉；入口 `?lineage=<id>` |
| `09_组织数据化与前后端解耦审计.md` | 数据组织/呈现/前端三层当前边界、本轮解耦改动、仍未解耦清单与验证 |

## 快速入口

- 主工作空间（默认三维）：<http://127.0.0.1:5173/>
- 强制二维：<http://127.0.0.1:5173/?renderer=2d>
- 独立三维验证切片：<http://127.0.0.1:5173/spatial.html>
- 合成压力基准：<http://127.0.0.1:5173/spatial-bench.html?nodes=10000&quality=full>
- 调试面板：三维画布左下「调试」或 `?debug=1`
- 验收 API：`window.__spatialDebug.snapshot()`

## 复跑

```powershell
cd sw
npm run build:core
npm run test:core          # 125 项断言（含 spatial 40）
npm run build:web
npm run dev --workspace @mailuo/web-react -- --host 127.0.0.1 --strictPort

# 另一终端（playwright-core 位于 %TEMP%/mailuo-browser）
node _work/3d/verify_macro_micro.cjs
node _work/3d/verify_relations.cjs
node _work/3d/verify_touch.cjs
node _work/3d/verify_fallback.cjs
node _work/3d/verify_perf.cjs
node _work/3d/capture.cjs
```

原始数据与媒体：`_work/3d/data/*.json`、`_work/3d/perf-results.json`、`_work/3d/media/`。

## 当前边界（详见 03/05）

- 尚未验证：真实手机/平板触屏、目标独显与低端 GPU 正式性能、真实录屏（环境缺 ffmpeg）、10k 持续真实交互。
- 已推迟：meso 层与“公共骨架 + 7 个跨骨架细节包 + 普通研究者数据层”（用户安排到后续数据阶段；本轮未改历史数据）。
- 保留：既有 GraphProjection、Schema、编辑事务与领域包协议不变；二维渲染仍是完整降级入口。
