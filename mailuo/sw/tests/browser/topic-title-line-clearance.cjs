'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {withTopicMap} = require('./topic-title-fixture.cjs');
// Four branches on alternating sides, with a middle leaf aligned to each parent.
const names = [
  '周末活动安排',
  '出行前准备',
  '上午：街区散步',
  '下午：参观展览',
  '傍晚：沿河游览',
  '查看交通信息',
  '带水和充电宝',
  '预订展览门票',
  '早餐：街角面包店',
  '逛老街和书店',
  '拍摄建筑细节',
  '参观美术馆',
  '咖啡馆小憩',
  '挑选一张明信片',
  '沿河观看日落',
  '晚餐品尝本地菜',
  '乘坐地铁回家',
];
const parents = [null, 0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4];
async function measure(p) {
  const data = await p.evaluate(() => {
    const host = document.querySelector('.spatial-canvas-host'),
      origin = host.getBoundingClientRect(),
      nodes = window.__spatialDebug.diagnose().nodes,
      snapshot = window.__spatialDebug.snapshot();
    const labels = [...document.querySelectorAll('.spatial-label')]
      .filter((e) => getComputedStyle(e).display !== 'none')
      .map((e) => {
        const r = e.getBoundingClientRect(),
          t = e.querySelector('.spatial-label-text'),
          ink = t?.getBoundingClientRect();
        return {
          id: e.dataset.renderId,
          text: t?.textContent,
          x: r.x - origin.x,
          y: r.y - origin.y,
          width: r.width,
          height: r.height,
          ink: ink && {x: ink.x - origin.x, y: ink.y - origin.y, width: ink.width, height: ink.height},
          selected: e.dataset.selected,
          clipped:
            t?.scrollWidth > t?.clientWidth ||
            t?.scrollHeight > t?.clientHeight ||
            e.scrollWidth > e.clientWidth ||
            e.scrollHeight > e.clientHeight,
        };
      });
    return {
      labels,
      nodes,
      snapshot,
      origin: {x: origin.x, y: origin.y},
      width: host.clientWidth,
      height: host.clientHeight,
    };
  });
  const {PerspectiveCamera, Vector3} = await import('three'),
    {width, height, snapshot, nodes, labels} = data;
  const camera = new PerspectiveCamera(40, width / height, 0.1, 600);
  camera.position.fromArray(snapshot.camera.position);
  camera.lookAt(...snapshot.camera.target);
  if (snapshot.viewOffsetPixels)
    camera.setViewOffset(width, height, -snapshot.viewOffsetPixels.x, -snapshot.viewOffsetPixels.y, width, height);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  const project = (point) => {
    const q = new Vector3(...point).project(camera);
    return {x: (q.x * 0.5 + 0.5) * width, y: (-0.5 * q.y + 0.5) * height};
  };
  function intersects(a, b, r) {
    let lo = 0,
      hi = 1;
    for (const [start, delta, min, max] of [
      [a.x, b.x - a.x, r.x, r.x + r.width],
      [a.y, b.y - a.y, r.y, r.y + r.height],
    ]) {
      if (Math.abs(delta) < 1e-9) {
        if (start < min || start > max) return false;
        continue;
      }
      let t0 = (min - start) / delta,
        t1 = (max - start) / delta;
      if (t0 > t1) [t0, t1] = [t1, t0];
      lo = Math.max(lo, t0);
      hi = Math.min(hi, t1);
      if (lo > hi) return false;
    }
    return true;
  }
  const byId = new Map(nodes.map((n) => [n.entityId, n])),
    overlaps = [];
  for (const node of nodes) {
    const projected = project(node.frame.position);
    assert.ok(
      Math.hypot(projected.x - node.screen.x, projected.y - node.screen.y) < 0.1,
      'reconstructed camera must match the live projection',
    );
  }
  for (let i = 1; i < parents.length; i++) {
    const a = byId.get(`r${parents[i]}`)?.frame.position,
      b = byId.get(`r${i}`)?.frame.position;
    assert.ok(a && b, 'expected parent and child are displayed');
    let prev = project(a);
    for (let step = 1; step <= 16; step++) {
      const t = step / 16,
        s = t * t * (3 - 2 * t),
        q = project([a[0] + (b[0] - a[0]) * (0.75 * t + 0.25 * s), a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * t]);
      for (const label of labels) {
        const r = label.ink || label,
          ink = {x: r.x + 2, y: r.y + 2, width: Math.max(0, r.width - 4), height: Math.max(0, r.height - 4)};
        if (intersects(prev, q, ink)) overlaps.push({edge: i, title: label.text});
      }
      prev = q;
    }
  }
  const leaders = [];
  for (const label of labels) {
    const own = nodes.find((n) => n.renderId === label.id);
    if (!own) continue;
    const a = own.screen,
      b = {
        x: Math.max(label.x, Math.min(a.x, label.x + label.width)),
        y: Math.max(label.y, Math.min(a.y, label.y + label.height)),
      };
    for (const node of nodes) {
      if (node.renderId === own.renderId || !node.frame?.visible) continue;
      const r = {x: node.screen.x - 7, y: node.screen.y - 7, width: 14, height: 14};
      if (intersects(a, b, r)) leaders.push({title: label.text, node: node.entityId});
    }
  }
  return {labels, overlaps, leaders, origin: data.origin};
}
const evidence = process.env.MAILUO_BROWSER_EVIDENCE;
withTopicMap(
  {names, parents, id: 'test:topic-clearance', title: '标题避让', viewport: {width: 1024, height: 768}, evidence},
  async (p) => {
    const before = await measure(p);
    if (evidence) {
      fs.writeFileSync(path.join(evidence, 'before.json'), JSON.stringify(before, null, 2));
      await p.screenshot({path: path.join(evidence, 'before.png')});
    }
    console.log(
      'initial',
      JSON.stringify({labels: before.labels.length, overlaps: before.overlaps, leaders: before.leaders}),
    );
    assert.equal(before.labels.length, names.length, 'all titles remain visible');
    assert.deepEqual(
      before.labels.filter((x) => x.clipped).map((x) => x.text),
      [],
      'titles remain complete',
    );
    assert.equal(before.overlaps.length, 0, `titles cross hierarchy lines: ${JSON.stringify(before.overlaps)}`);
    assert.deepEqual(before.leaders, [], 'title leaders cross other markers');
    const target = before.labels.find((x) => x.text === '咖啡馆小憩');
    assert.ok(target && !target.clipped);
    await p.mouse.move(before.origin.x + target.x + target.width / 2, before.origin.y + target.y + target.height / 2);
    await p.waitForTimeout(300);
    const hover = await measure(p),
      h = hover.labels.find((x) => x.id === target.id);
    assert.ok(h);
    assert.deepEqual(
      [h.x, h.y, h.width, h.height],
      [target.x, target.y, target.width, target.height],
      'hover keeps hit box stable',
    );
    await p.mouse.click(hover.origin.x + h.x + h.width / 2, hover.origin.y + h.y + h.height / 2);
    await p.waitForTimeout(700);
    const after = await measure(p),
      a = after.labels.find((x) => x.id === target.id);
    if (evidence) {
      fs.writeFileSync(path.join(evidence, 'selected.json'), JSON.stringify(after, null, 2));
      await p.screenshot({path: path.join(evidence, 'selected.png')});
    }
    assert.ok(a && a.selected === 'true' && !a.clipped, 'actual click selects complete title');
    assert.deepEqual([a.x, a.y, a.width, a.height], [h.x, h.y, h.width, h.height], 'click keeps hit box stable');
    assert.equal(after.overlaps.length, 0, `selected titles cross hierarchy lines: ${JSON.stringify(after.overlaps)}`);
    assert.deepEqual(after.leaders, [], 'selected title leaders cross other markers');
    console.log(
      'selected',
      JSON.stringify({labels: after.labels.length, overlaps: after.overlaps, box: [a.x, a.y, a.width, a.height]}),
    );
  },
).catch((e) => {
  console.error(e.stack || e);
  process.exitCode = 1;
});
