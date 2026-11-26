# 视觉 Token 与相机动效参数

所有视觉与运动参数集中在两个文件，组件不得各自写死；三维空间结构定义在领域包视图的 `view.spatial`（三层 + 专题组 + 层带）中：

- `apps/web-react/src/spatial/visual-tokens.ts`：颜色、透明度、尺寸、字体、景深常量。
- `apps/web-react/src/spatial/motion-config.ts`：镜头/过渡时长、缓动、阻尼、倾角、标签节流、回映滞回，并带 localStorage 持久化与 React store（`useMotionConfig`）。
- `apps/web-react/src/spatial/quality.ts`：lite / 2d 两档质量设置与自动降级判定（full 档已于 2026-11-18 移除）。

## 〇、空间结构 Token（视图策略，不写死渲染器）

| 结构 | 值 | 说明 |
|---|---|---|
| `view.spatial.layers` | overview z=0 / meso z=-5.5 / research z=-11 | 三层显式堆叠；相机纵深移动穿过三层，权重连续交叉淡化 |
| `view.spatial.groups` | 3 个专题组（macroIds 多锚点 + memberIds） | 视图聚合，不是历史记录；位于专题与技术层 |
| `view.spatial.layerBands` | mesoStart 1.05 / mesoFull 1.35 | 专题层随语义缩放带淡入；研究层激活时专题层保持 ≈0.22 作为空间参照 |
| research 分类 | 4 条平行车道（仪器与实践 / 事件与争论 / 书信与文献 / 人物与机构） | 同深度 z=-11 的平行层，不继续向下堆叠；每类有向上锚线 |
| `stems` | 每个专题组 1–2 条、每个研究分类 1 条虚线 | 暖灰色 `#b49a6d`，随图层权重淡化，表达“共同联结到上层相关节点” |
| 层平面 | 三圈细矩形边框 | 透明度随层权重变化（宏观 0.16 / 专题 0.34 / 研究 0.16），只作空间参照 |

## 一、颜色与材质

| Token | 值 | 用途 |
|---|---|---|
| `color.background` | `#05070a` | 三维画布底色：近纯黑，让灰白连线形成“太空空间”式对比（二维仍为 `#101820`） |
| `color.ink / inkMuted / inkFaint` | `#e6e6df / #93a4ad / #61727d` | 正文、次要信息、弱化信息 |
| `color.warm / warmSoft / warmFaint` | `#d5b87e / #b49a6d / #7c6d52` | 选中、聚焦路径、锚点强调 |
| `color.cool / coolSoft` | `#7fa8ad / #5c7d83` | 通信关系、少量冷色强调 |
| `color.node.topic` | `#8fa3ad` | 知识主题（宏观骨架默认色） |
| `color.node.instrument / practice / person / document / event / institution / economic` | 见文件 | 记录类型 → 低饱和冷灰/暖灰分类色，不使用高饱和多色分类 |
| `color.edge.base / context / active / pending / drilldown` | `#d3dde2 / #a9b8c0 / #f0d9a8 / #bcc9cf / #dce5e8` | 高对比灰白连线；候选/待核查以虚线区分，激活路径暖色 |
| `color.state.selected / related / dimmed / hover` | `#e7d6ae / #c4b391 / #5b6a75 / #f0e5d0` | 节点状态 |

材质约定：自定义 ShaderMaterial 不含 three 的颜色空间 chunk，因此所有 hex 在 `NodeField`/`EdgeField` 中手写 sRGB→[0,1] 转换后直接写入 shader，避免 `THREE.Color` 的线性化导致整体偏暗。

## 二、节点与连线尺寸

| Token | 值 | 说明 |
|---|---|---|
| `size.nodeBasePx` | 5 px | 宏观记录节点基础屏幕半径（顶点着色器按深度校正） |
| `size.nodeSelectedPx` | 8.5 px | 选中节点 |
| `size.nodeHoverPx` / `nodeAggregatePx` / `nodePortalPx` | 7 / 3.6 / 6.5 px | 悬停、关系汇合、门户标记 |
| `opacity.edge` | 0.62 | 普通关系基础透明度（再乘端点图层可见度；端点图层淡出时按 1.9 次幂衰减） |
| `opacity.edgeActive` | 0.9 | 激活关系 |
| `opacity.context` | 0.3 | 研究层激活时宏观图层目标权重（`view.spatial.contextOpacity` 同源） |
| `typography.labelPx / labelSelectedPx / labelDetailPx` | 11 / 13 / 9.5 px | DOM 标签字号（不随透视缩放，保证可读） |
| `depth.fogNear / fogFar` | 40 / 150 世界单位 | 空间雾（当前仅作氛围，节点/边使用图层权重而非 fog chunk） |

## 三、相机动效参数（`DEFAULT_MOTION`）

| 参数 | 默认值 | 说明 |
|---|---|---|
| `hoverMs` | 130 | 悬停反馈 |
| `focusMs` | 460 | 单击聚焦推近 |
| `detailEnterMs` / `detailExitMs` | 640 / 720 | 进入/退出研究层取景（退出收拢使用其 0.22 倍时间常数） |
| `layerFadeMs` | 340 | 图层权重交叉淡入淡出 |
| `panelMs` | 270 | 编辑/史料面板出现 |
| `dampingMs` | 90 | 相机阻尼时间常数 |
| `wheelZoomSpeed / ctrlZoomSpeed / pinchZoomSpeed` | 1.0 / 2.6 / 1.0 | 滚轮、Ctrl+滚轮（语义加速）、双指缩放 |
| `panSpeed` | 1.0 | 拖动平移 |
| `pitchInitial / pitchMax / yawLimit` | 0.14 / 0.5 / 0.55 rad | 初始近二维视角、最大俯仰、偏航限制（禁止翻滚） |
| `semanticOverviewScale` | 0.52 | 语义缩放映射常量：`zoom = 0.52 × fitDistance / distance` |
| `labelThrottleMs / hudThrottleMs` | 66 / 180 ms | DOM 标签与 HUD 刷新节流（不进入 React 每帧渲染） |
| `remapSwitchMargin / midpointRatio / minIntervalMs` | 1.25 / 0.8 / 150 ms | 跨层回映切换裕度、双锚点中点评分比、最小重算间隔 |
| `dofFocusRange / dofBokehScale` | 52 / 0.9（tokens.depth；motion 同源字段） | 增强景深焦深范围与虚化强度 |

`prefers-reduced-motion` 时：TransitionCoordinator 直接吸附目标值，EdgeField 脉冲 uniform 关闭（保留暖色 active 强调），相机动画时长仍生效但可被任意输入立即打断。

## 四、质量分档

| 档位 | DPR | 实例节点 | 曲线细分 | 标签上限 | 增强景深 | 抗锯齿 | 边预算 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| lite（唯一产品档） | ≤2 | Icosahedron detail 0 | 6 | 48 | 否 | 是（MSAA） | 6000 |
| 2d | ≤2 | — | — | 60 | 否 | — | 4000 |

自动降级：每约 1 秒依据帧统计，lite 在 p95>34ms 或 fps<28 时降 2d；可用 `?quality=lite|2d` 强制覆盖；旧 `?quality=full` 自动映射 lite。WebGL 不可用或上下文丢失会提示并切到二维。

## 五、调试面板

- 打开方式：三维画布左下角「调试」按钮，或 URL `?debug=1`。
- 可实时调整：所有 MotionConfig 时长/阻尼/倾角、质量档位、动画脉冲开关（通过 reducedMotion 模拟）。
- 显示：fps、P50/P95/max、相机目标/距离/语义缩放、图层权重、选中/导航状态。
- 参数即时写入 `motionStore` 并持久化到 localStorage；重置按钮恢复 `DEFAULT_MOTION`。
- 验收脚本读取 `window.__spatialDebug.snapshot()`（只读契约，含相机/图层/边状态/导航/统计；2D 模式返回 `mode:'2d'` 的最小快照）。

## 五·补充、连线加粗与标签淡出

- WebGL 原生 `LineSegments` 线宽固定为 1px。`EdgeField` 用三遍屏幕偏移绘制（核心 + 水平/垂直各 1.1px）得到约 2px 的连续线；材料 `depthWrite:false` 避免三遍互相遮挡成断续，近相机线段在 JS 侧折叠以避免近平面裁剪成贯穿全屏的亮线。
- 候选关系仍使用虚线（shader 内 `fract(vAlong*9)`）；方向由末端 `smoothstep` 增强；激活边叠加暖色与约 3.1s 周期彗头脉冲，`prefers-reduced-motion` 时只保留暖色强调。
- `LabelLayer` 的 DOM 标签透明度 = 节点帧 opacity × 图层衰减 × 选中/悬停/强调增益；每帧清理未放置的标签并把透明度写到 0，这样进入细节时文字与节点、连线一起淡出，而不是保留上一帧亮度。

## 五·补充二、跨层引导线与语义缩放（第二轮）

- 跨层引导线（StemField）：冷青色点线（`#7fa8ad`），`dashSize .09 / gapSize .17`；端点每帧从渲染帧取真实节点位置，透明度 = 端点帧可见度较小值 × 对应层权重；不同证据状态的关系线仍为灰/暖色虚线，两者不混用。`?guides=0` 可关闭。
- 语义缩放分离：相机距离在舒适范围内变化；到达下限（约 fit×0.2）后，轮子的继续放大转为 extra zoom（1–1.8），当前层内容按 1+(extra-1)×0.65 展开，节点/标签保持屏幕尺寸与清晰度；层切换时相机目标吸附到正在阅读的平面（z=0 或研究层深度），避免 DOF 把阅读层模糊。
- 研究层节点尺寸额外放大（×1.65，随 extra 再放大），近相机衰减只对宏观/专题上下文节点生效；标签研究层字号 10.5px。
- 自动降级：需 ≥3s 预热后连续 3 个统计窗口满足 p95>34ms 或 fps<28 才从 lite→2d，避免首屏着色器编译误判。
## 六、设计取舍

- 不采用持续旋转的三维球体布局；宏观骨架保持在接近平面的 z=0 层，深度来自语义层间隔与研究层内部类型分层。
- 不使用大面积玻璃拟态、渐变发光、装饰性粒子或呼吸动画；动态效果只在选中/进入层时出现。
- 关系方向只在 Schema/视图配置声明 directed 时显示，并与图例一起说明“方向表示角色语义，不表示已证实的因果”。
- 标签始终以 DOM 屏幕空间呈现，透视变形不会影响文字可读性。
