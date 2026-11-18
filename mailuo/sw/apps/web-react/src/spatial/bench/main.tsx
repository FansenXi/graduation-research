/**
 * 脉络 Mailuo · 三维渲染合成压力基准页
 *
 * 独立于领域数据：直接生成 N 个合成节点（按 z 分层）与批量线段边，用 three 直接渲染，
 * 测量帧时间 / 长任务，供 `_work/3d/verify_perf.cjs` 采集；也可人工打开观察。
 *
 * URL 参数：
 *   nodes=100|1000|10000   合成节点数（默认 1000，范围 10–100000）
 *   quality=full|lite      渲染质量档（默认 full）
 *   dpr=1|1.5|2            devicePixelRatio 覆盖（默认按质量档上限）
 *   sampleMs=3000          单次采样时长（默认 3000ms）
 *   autostart=0            关闭加载后自动采样
 *   static=1               关闭缓慢旋转（截图/对比时稳定画面）
 *   seed=1                 合成拓扑随机种子
 *
 * 暴露 `window.__bench`：
 *   ready:boolean
 *   start({sampleMs?}):boolean   开始采样
 *   stop():BenchStats            结束采样并返回结果
 *   stats():BenchStats           返回当前（采样中也可）统计
 *   reset():void                 清空采样数据
 *   metrics():BenchMetrics       节点/边/绘制调用等渲染统计
 *   snapshot():{running,stats,metrics}
 *   errors:string[]
 * 另有 `window.__benchInfo`（GPU / WebGL 版本 / 配置）与 `window.__benchReady`。
 *
 * 该页只依赖 three，不 import 生产 `src/spatial` 代码，避免并行开发期间互相牵连；
 * 生产渲染包 `NodeField` / `EdgeField` 就绪后应在 scene/ 内复用同一实例化策略。
 */
import * as THREE from 'three';

type QualityMode = 'full' | 'lite';

interface BenchStats {
  fps: number;
  p50: number;
  p95: number;
  max: number;
  longTasks: number;
  frames: number;
  sampleMs: number;
}

interface BenchMetrics {
  nodes: number;
  edges: number;
  layers: number;
  quality: QualityMode;
  dpr: number;
  width: number;
  height: number;
  drawCalls: number;
  triangles: number;
  points: number;
}

interface BenchSnapshot {
  running: boolean;
  stats: BenchStats;
  metrics: BenchMetrics;
}

interface BenchApi {
  version: 1;
  ready: boolean;
  errors: string[];
  start(options?: {sampleMs?: number}): boolean;
  stop(): BenchStats;
  stats(): BenchStats;
  reset(): void;
  metrics(): BenchMetrics;
  snapshot(): BenchSnapshot;
}

interface BenchInfo {
  page: 'spatial-bench';
  nodes: number;
  edges: number;
  layers: number;
  quality: QualityMode;
  dpr: number;
  gpu: string;
  webglVersion: string;
  frozen: boolean;
  sampleMs: number;
  errors: string[];
}

declare global {
  interface Window {
    __bench?: BenchApi;
    __benchReady?: boolean;
    __benchInfo?: BenchInfo;
  }
}

const LAYER_COUNT = 4;
const GOLDEN_ANGLE = 2.399963229728653;
const LAYER_Z_STEP = 42;
/** 与 contracts.ts 的 quality.edgeBudget 对齐：full 30000 / lite 6000。 */
const EDGE_BUDGET: Record<QualityMode, number> = {full: 30000, lite: 6000};
const LAYER_COLORS = ['#8fb0a8', '#7f9bb4', '#c4a877', '#9d8a6a'];
const EMPTY_METRICS: BenchMetrics = {
  nodes: 0, edges: 0, layers: LAYER_COUNT, quality: 'full', dpr: 1,
  width: 0, height: 0, drawCalls: 0, triangles: 0, points: 0,
};

const configErrors: string[] = [];
const searchParams = new URLSearchParams(window.location.search);

function readInteger(name: string, fallback: number, min: number, max: number): number {
  const raw = searchParams.get(name);
  if (raw === null || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    configErrors.push(`URL 参数 ${name}=${raw} 不是数字，已回退默认值 ${fallback}`);
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readFloat(name: string, fallback: number, min: number, max: number): number {
  const raw = searchParams.get(name);
  if (raw === null || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    configErrors.push(`URL 参数 ${name}=${raw} 不是数字，已回退默认值 ${fallback}`);
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

const nodeCount = readInteger('nodes', 1000, 10, 100000);
const qualityMode: QualityMode = searchParams.get('quality') === 'lite' ? 'lite' : 'full';
const requestedDpr = readFloat('dpr', Number.NaN, 0.5, 4);
const sampleMsDefault = readInteger('sampleMs', 3000, 250, 30000);
const autoStart = searchParams.get('autostart') !== '0';
const frozen = searchParams.get('static') === '1' || searchParams.get('motion') === '0';
const seed = readInteger('seed', 20261118, 1, 2147483647);
const edgeCount = Math.max(0, Math.min(Math.round(nodeCount * 1.5), EDGE_BUDGET[qualityMode]));

/* ------------------------------------------------------------------ */
/* 合成数据：确定性 PRNG，保证同一 URL 每次生成的拓扑一致               */
/* ------------------------------------------------------------------ */

function mulberry32(initialSeed: number): () => number {
  let a = initialSeed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SyntheticGraph {
  nodePositions: Float32Array;
  nodeColors: Float32Array;
  edgePositions: Float32Array;
  edgeColors: Float32Array;
  center: [number, number, number];
  radius: number;
  /** 平面（XY）半径：相机取景按屏幕投影范围而不是含 Z 深度的包围球。 */
  planarRadius: number;
}

function buildSyntheticGraph(count: number, edges: number, random: () => number): SyntheticGraph {
  const nodePositions = new Float32Array(count * 3);
  const nodeColors = new Float32Array(count * 3);
  const palette = LAYER_COLORS.map(hex => new THREE.Color(hex));
  const color = new THREE.Color();
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let i = 0; i < count; i++) {
    const layer = i % LAYER_COUNT;
    const index = Math.floor(i / LAYER_COUNT);
    const spread = 6.2 * Math.sqrt(index + 1);
    const angle = index * GOLDEN_ANGLE + (layer * Math.PI * 2) / LAYER_COUNT;
    const jitter = (random() - 0.5) * 4;
    const x = Math.cos(angle) * (spread + jitter);
    const y = Math.sin(angle) * (spread + jitter) * 0.82;
    const z = -layer * LAYER_Z_STEP + (random() - 0.5) * 8;
    nodePositions[i * 3] = x;
    nodePositions[i * 3 + 1] = y;
    nodePositions[i * 3 + 2] = z;

    color.copy(palette[layer]!).multiplyScalar(0.82 + random() * 0.34);
    nodeColors[i * 3] = color.r;
    nodeColors[i * 3 + 1] = color.g;
    nodeColors[i * 3 + 2] = color.b;

    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  const edgePositions = new Float32Array(edges * 2 * 3);
  const edgeColors = new Float32Array(edges * 2 * 3);
  const spanCandidate = Math.max(1, Math.min(96, count - 1));
  for (let e = 0; e < edges; e++) {
    const a = Math.min(count - 1, Math.floor(random() * count));
    let b: number;
    if (random() < 0.14) b = Math.min(count - 1, Math.floor(random() * count));
    else b = (a + 1 + Math.floor(random() * spanCandidate)) % count;
    if (b === a) b = (a + 1) % count;
    const a3 = a * 3, b3 = b * 3;
    const offset = e * 6;
    edgePositions[offset] = nodePositions[a3]!;
    edgePositions[offset + 1] = nodePositions[a3 + 1]!;
    edgePositions[offset + 2] = nodePositions[a3 + 2]!;
    edgePositions[offset + 3] = nodePositions[b3]!;
    edgePositions[offset + 4] = nodePositions[b3 + 1]!;
    edgePositions[offset + 5] = nodePositions[b3 + 2]!;
    const aLayer = a % LAYER_COUNT, bLayer = b % LAYER_COUNT;
    color.copy(palette[aLayer]!).lerp(palette[bLayer]!, 0.5).multiplyScalar(0.55 + random() * 0.25);
    edgeColors[offset] = color.r; edgeColors[offset + 1] = color.g; edgeColors[offset + 2] = color.b;
    edgeColors[offset + 3] = color.r * 0.55; edgeColors[offset + 4] = color.g * 0.55; edgeColors[offset + 5] = color.b * 0.55;
  }

  const center: [number, number, number] = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const radius = Math.max(1, Math.hypot(maxX - center[0], maxY - center[1], maxZ - center[2]));
  let planarRadius = 0;
  for (let i = 0; i < count; i++) {
    planarRadius = Math.max(planarRadius, Math.hypot(nodePositions[i * 3]! - center[0], nodePositions[i * 3 + 1]! - center[1]));
  }
  return {nodePositions, nodeColors, edgePositions, edgeColors, center, radius, planarRadius: Math.max(1, planarRadius)};
}

/* ------------------------------------------------------------------ */
/* 采样状态（模块级，供 window.__bench 与渲染循环共享）                 */
/* ------------------------------------------------------------------ */

interface SamplingState {
  ready: boolean;
  running: boolean;
  errors: string[];
  durations: number[];
  sampleStart: number;
  lastSampleStamp: number;
  warmupLeft: number;
  sampleTarget: number;
  longTaskTotal: number;
  longTaskBaseline: number;
  metrics: BenchMetrics;
}

const state: SamplingState = {
  ready: false,
  running: false,
  errors: [...configErrors],
  durations: [],
  sampleStart: 0,
  lastSampleStamp: 0,
  warmupLeft: 0,
  sampleTarget: sampleMsDefault,
  longTaskTotal: 0,
  longTaskBaseline: 0,
  metrics: {...EMPTY_METRICS, nodes: nodeCount, edges: edgeCount, quality: qualityMode},
};

const round = (value: number, digits: number): number => {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * ratio)));
  return sorted[index]!;
}

function computeStats(): BenchStats {
  const durations = [...state.durations].sort((a, b) => a - b);
  const sampleMs = state.sampleStart > 0 && state.lastSampleStamp > 0
    ? Math.max(0, state.lastSampleStamp - state.sampleStart)
    : 0;
  const frames = durations.length;
  return {
    fps: sampleMs > 0 ? round(frames / (sampleMs / 1000), 1) : 0,
    p50: round(percentile(durations, 0.5), 2),
    p95: round(percentile(durations, 0.95), 2),
    max: round(frames > 0 ? durations[frames - 1]! : 0, 2),
    longTasks: Math.max(0, state.longTaskTotal - state.longTaskBaseline),
    frames,
    sampleMs: round(sampleMs, 0),
  };
}

/* ------------------------------------------------------------------ */
/* HUD                                                                */
/* ------------------------------------------------------------------ */

const hudNodes = document.getElementById('hud-nodes');
const hudEdges = document.getElementById('hud-edges');
const hudDpr = document.getElementById('hud-dpr');
const hudCalls = document.getElementById('hud-calls');
const hudTris = document.getElementById('hud-tris');
const hudQuality = document.getElementById('hud-quality');
const hudStats = document.getElementById('hud-stats');
const hudHint = document.getElementById('hud-hint');
const hudRoot = document.getElementById('bench-hud');
const errorBox = document.getElementById('bench-error');

function fillHud(key: string, value: string): void {
  if (key === 'nodes' && hudNodes) hudNodes.textContent = value;
}

function updateHud(): void {
  const stats = computeStats();
  const metrics = state.metrics;
  if (hudQuality) hudQuality.textContent = metrics.quality;
  fillHud('nodes', String(metrics.nodes));
  if (hudEdges) hudEdges.textContent = String(metrics.edges);
  if (hudDpr) hudDpr.textContent = metrics.dpr.toFixed(2);
  if (hudCalls) hudCalls.textContent = String(metrics.drawCalls);
  if (hudTris) hudTris.textContent = String(metrics.triangles);
  if (!hudStats) return;
  if (state.running) {
    if (hudRoot) hudRoot.dataset.state = 'running';
    hudStats.textContent = `采样中 ${stats.frames} 帧 / ${stats.sampleMs}ms\nfps ${stats.fps} · p50 ${stats.p50}ms · p95 ${stats.p95}ms · 长任务 ${stats.longTasks}`;
  } else {
    if (hudRoot) hudRoot.dataset.state = metrics.drawCalls > 0 ? 'done' : 'loading';
    if (stats.frames > 0) {
      hudStats.textContent = `fps ${stats.fps} · p50 ${stats.p50}ms · p95 ${stats.p95}ms · max ${stats.max}ms\n${stats.frames} 帧 / ${stats.sampleMs}ms · 长任务 ${stats.longTasks}`;
    } else if (state.ready) {
      hudStats.textContent = `就绪：${metrics.nodes} 节点 / ${metrics.edges} 边\n调用 window.__bench.start() 开始采样`;
    }
  }
  if (hudHint && state.ready) {
    hudHint.textContent = `nodes=${nodeCount} quality=${qualityMode}${frozen ? ' static' : ''} · __bench.start() / stop() / stats() / reset()`;
  }
}

function fail(error: unknown, hint: string): void {
  const message = error instanceof Error ? error.message : String(error);
  state.errors.push(`[bench] ${message}`);
  state.ready = false;
  if (errorBox) {
    errorBox.hidden = false;
    errorBox.textContent = `三维压力基准初始化失败：${message}\n\n${hint}\n\n诊断：检查 Edge/Chromium 是否启用 WebGL2，或改用 ?quality=lite 重试。`;
  }
  if (hudStats) hudStats.textContent = `初始化失败：${message}`;
  window.__benchReady = false;
}

/* ------------------------------------------------------------------ */
/* 启动                                                               */
/* ------------------------------------------------------------------ */

let lastHudUpdate = 0;

function boot(): void {
  const root = document.getElementById('bench-root');
  if (!root) throw Error('缺少 #bench-root 容器');
  const deviceDpr = window.devicePixelRatio || 1;
  const pixelRatio = Number.isFinite(requestedDpr)
    ? requestedDpr
    : Math.min(deviceDpr, qualityMode === 'full' ? 2 : 1.5);
  const width = Math.max(1, root.clientWidth || window.innerWidth);
  const height = Math.max(1, root.clientHeight || window.innerHeight);

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: qualityMode === 'full',
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
  } catch (error) {
    fail(error, '无法创建 WebGL 上下文。');
    return;
  }
  const gl = renderer.getContext();
  const gpuInfo: {gpu: string; webglVersion: string} = {gpu: 'unknown', webglVersion: 'unknown'};
  try {
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    gpuInfo.gpu = debugInfo ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    gpuInfo.webglVersion = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl1';
  } catch {
    gpuInfo.gpu = 'unknown';
  }

  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  if (qualityMode === 'full') {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
  }
  root.appendChild(renderer.domElement);
  renderer.domElement.setAttribute('data-bench-canvas', '1');
  renderer.domElement.setAttribute('aria-label', `${nodeCount} 节点三维压力场景`);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0d131a');
  const sceneRoot = new THREE.Group();
  scene.add(sceneRoot);

  const random = mulberry32(seed);
  const synthetic = buildSyntheticGraph(nodeCount, edgeCount, random);
  const nodeScale = THREE.MathUtils.clamp(synthetic.planarRadius * 0.012, 1, 8);

  const nodeGeometry = new THREE.IcosahedronGeometry(1, qualityMode === 'full' ? 1 : 0);
  const nodeMaterial = qualityMode === 'full'
    ? new THREE.MeshLambertMaterial({color: 0xffffff})
    : new THREE.MeshBasicMaterial({color: 0xffffff});
  const nodeMesh = new THREE.InstancedMesh(nodeGeometry, nodeMaterial, nodeCount);
  nodeMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  nodeMesh.frustumCulled = false;
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const nodeColor = new THREE.Color();
  for (let i = 0; i < nodeCount; i++) {
    position.set(
      synthetic.nodePositions[i * 3]!,
      synthetic.nodePositions[i * 3 + 1]!,
      synthetic.nodePositions[i * 3 + 2]!,
    );
    matrix.compose(position, quaternion, scale.setScalar(nodeScale));
    nodeMesh.setMatrixAt(i, matrix);
    nodeColor.setRGB(
      synthetic.nodeColors[i * 3]!,
      synthetic.nodeColors[i * 3 + 1]!,
      synthetic.nodeColors[i * 3 + 2]!,
    );
    nodeMesh.setColorAt(i, nodeColor);
  }
  nodeMesh.count = nodeCount;
  nodeMesh.instanceMatrix.needsUpdate = true;
  if (nodeMesh.instanceColor) nodeMesh.instanceColor.needsUpdate = true;
  nodeMesh.computeBoundingSphere();
  sceneRoot.add(nodeMesh);

  if (qualityMode === 'full') {
    scene.add(new THREE.AmbientLight(0xffffff, 1.55));
    const keyLight = new THREE.DirectionalLight(0xfff1d8, 2.1);
    keyLight.position.set(0.35, 0.7, 1);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x8fb7c9, 0.8);
    rimLight.position.set(-0.8, -0.4, -0.6);
    scene.add(rimLight);
    scene.fog = new THREE.Fog(0x0d131a, synthetic.radius * 1.4, synthetic.radius * 4.2);
  }

  const edgeGeometry = new THREE.BufferGeometry();
  edgeGeometry.setAttribute('position', new THREE.BufferAttribute(synthetic.edgePositions, 3));
  edgeGeometry.setAttribute('color', new THREE.BufferAttribute(synthetic.edgeColors, 3));
  edgeGeometry.computeBoundingSphere();
  const edgeMaterial = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: qualityMode === 'full' ? 0.36 : 0.3,
    depthWrite: false,
    blending: qualityMode === 'full' ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  const edgeLines = new THREE.LineSegments(edgeGeometry, edgeMaterial);
  edgeLines.frustumCulled = false;
  sceneRoot.add(edgeLines);

  const camera = new THREE.PerspectiveCamera(50, width / height, 0.5, 500000);
  const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
  const fitDistance = Math.max(
    (synthetic.planarRadius * 1.14) / tanHalfFov,
    (synthetic.planarRadius * 1.14) / (tanHalfFov * Math.max(0.6, width / height)),
  );
  camera.position.set(
    synthetic.center[0],
    synthetic.center[1] - fitDistance * 0.16,
    synthetic.center[2] + fitDistance,
  );
  camera.lookAt(synthetic.center[0], synthetic.center[1], synthetic.center[2]);
  camera.near = Math.max(0.5, fitDistance * 0.004);
  camera.far = fitDistance * 8 + synthetic.radius * 8;
  camera.updateProjectionMatrix();

  const resize = (): void => {
    const nextWidth = Math.max(1, root.clientWidth || window.innerWidth);
    const nextHeight = Math.max(1, root.clientHeight || window.innerHeight);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(nextWidth, nextHeight);
    camera.aspect = nextWidth / nextHeight;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);

  state.metrics = {
    ...state.metrics,
    nodes: nodeCount,
    edges: edgeCount,
    layers: LAYER_COUNT,
    quality: qualityMode,
    dpr: pixelRatio,
    width,
    height,
  };

  try {
    const longTaskObserver = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.duration >= 50) state.longTaskTotal++;
      }
    });
    longTaskObserver.observe({entryTypes: ['longtask']});
  } catch {
    state.errors.push('[bench] 当前浏览器不支持 PerformanceObserver longtask，longTasks 恒为 0');
  }

  let lastFrame = performance.now();
  const render = (now: number): void => {
    const delta = Math.min(250, Math.max(0, now - lastFrame));
    lastFrame = now;
    if (!frozen) sceneRoot.rotation.z += delta * 0.00003;
    renderer.render(scene, camera);
    const info = renderer.info.render;
    state.metrics.drawCalls = info.calls;
    state.metrics.triangles = info.triangles;
    state.metrics.points = info.points;

    if (state.running) {
      if (state.warmupLeft > 0) {
        state.warmupLeft--;
        state.lastSampleStamp = now;
      } else if (state.lastSampleStamp > 0) {
        state.durations.push(now - state.lastSampleStamp);
        state.lastSampleStamp = now;
      } else {
        state.lastSampleStamp = now;
      }
      if (now - state.sampleStart >= state.sampleTarget && state.durations.length >= 2) {
        state.running = false;
        updateHud();
      }
    }
    if (now - lastHudUpdate > 250) {
      lastHudUpdate = now;
      updateHud();
    }
    requestAnimationFrame(render);
  };
  requestAnimationFrame(render);

  state.ready = true;
  window.__benchReady = true;
  const benchInfo: BenchInfo = {
    page: 'spatial-bench',
    nodes: nodeCount,
    edges: edgeCount,
    layers: LAYER_COUNT,
    quality: qualityMode,
    dpr: pixelRatio,
    gpu: gpuInfo.gpu,
    webglVersion: gpuInfo.webglVersion,
    frozen,
    sampleMs: sampleMsDefault,
    errors: state.errors,
  };
  window.__benchInfo = benchInfo;
  updateHud();
  if (autoStart) {
    window.setTimeout(() => {
      if (state.ready && !state.running) api.start();
    }, 320);
  }
  // 挂到 window 便于人为调试：`__benchInfo` 只读配置，`__bench` 为采集接口。
  (window as unknown as {__benchScene?: unknown}).__benchScene = {scene, camera, renderer, synthetic, nodeCount, edgeCount};
}

const api: BenchApi = {
  version: 1,
  get ready() { return state.ready; },
  get errors() { return [...state.errors]; },
  start(options?: {sampleMs?: number}): boolean {
    if (!state.ready) return false;
    state.durations = [];
    state.sampleStart = performance.now();
    state.lastSampleStamp = 0;
    state.warmupLeft = 4;
    state.sampleTarget = options?.sampleMs ?? sampleMsDefault;
    state.longTaskBaseline = state.longTaskTotal;
    state.running = true;
    if (hudRoot) hudRoot.dataset.state = 'running';
    updateHud();
    return true;
  },
  stop(): BenchStats {
    state.running = false;
    updateHud();
    return computeStats();
  },
  stats(): BenchStats {
    return computeStats();
  },
  reset(): void {
    state.running = false;
    state.durations = [];
    state.sampleStart = 0;
    state.lastSampleStamp = 0;
    state.longTaskBaseline = state.longTaskTotal;
    updateHud();
  },
  metrics(): BenchMetrics {
    return {...state.metrics};
  },
  snapshot(): BenchSnapshot {
    return {running: state.running, stats: computeStats(), metrics: {...state.metrics}};
  },
};

window.__bench = api;

try {
  boot();
} catch (error) {
  fail(error, '渲染循环初始化异常。');
}
