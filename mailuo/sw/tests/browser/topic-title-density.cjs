'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {withTopicMap} = require('./topic-title-fixture.cjs');
// Four branches of twenty leaves each. Use the visible hit boxes for clicks.
const names = Array.from({length: 85}, (_, i) => (i ? '主题 ' + i + ' 事项' : '项目总览'));
const parents = names.map((_, i) => (i === 0 ? null : i <= 4 ? 0 : 1 + Math.floor((i - 5) / 20)));

function intervals() {
  const samples = [];
  return new Promise((resolve) => {
    let prev;
    function tick(t) {
      if (prev !== undefined) samples.push(t - prev);
      prev = t;
      if (samples.length < 90) requestAnimationFrame(tick);
      else {
        samples.sort((a, b) => a - b);
        resolve({p50: samples[45], p95: samples[85]});
      }
    }
    requestAnimationFrame(tick);
  });
}

function visibleTitles() {
  return [...document.querySelectorAll('.spatial-label[data-visible=true]')]
    .filter((e) => e.getBoundingClientRect().width > 0)
    .map((e) => {
      const t = e.querySelector('.spatial-label-text');
      const {x, y, width, height} = e.getBoundingClientRect();
      return {
        id: e.dataset.renderId,
        text: t?.textContent,
        selected: e.dataset.selected === 'true',
        x,
        y,
        width,
        height,
        clipped:
          !t ||
          e.scrollWidth > e.clientWidth ||
          e.scrollHeight > e.clientHeight ||
          t.scrollWidth > t.clientWidth ||
          t.scrollHeight > t.clientHeight,
      };
    });
}
function stable(a, b) {
  return !!a && !!b && ['x', 'y', 'width', 'height'].every((k) => Math.abs(a[k] - b[k]) < 1);
}

async function checkHit(p, text) {
  await p.mouse.move(1, 1);
  await p.waitForTimeout(150);
  const title = (await p.evaluate(visibleTitles)).find((l) => !l.clipped && l.text === text);
  assert.ok(title, 'expected a complete click target ' + text);
  const x = title.x + title.width / 2,
    y = title.y + title.height / 2;
  await p.mouse.move(x, y);
  await p.waitForTimeout(250);
  const hover = await p.evaluate(visibleTitles);
  assert.ok(
    stable(
      title,
      hover.find((l) => l.id === title.id),
    ),
    text + ' shifted on hover',
  );
  await p.mouse.click(x, y);
  await p.waitForFunction(
    (id) => [...document.querySelectorAll('.spatial-label[data-selected=true]')].some((e) => e.dataset.renderId === id),
    title.id,
  );
  await p.waitForTimeout(350);
  const after = new Map((await p.evaluate(visibleTitles)).map((l) => [l.id, l]));
  assert.ok(after.get(title.id)?.selected && stable(title, after.get(title.id)), text + ' shifted on selection');
  const moved = hover.filter((l) => !stable(l, after.get(l.id))).map((l) => l.text);
  assert.deepEqual(moved, [], text + ' hid or moved a neighbour');
}

// A fitted map may omit a title. Its marker must still be reachable without
// typing a search term or knowing which topic is underneath the pointer.
async function checkMarkers(p, initial) {
  const visible = initial.map((l) => l.id);
  const hidden = await p.evaluate((ids) => {
    const box = document.querySelector('.spatial-canvas-host').getBoundingClientRect();
    return window.__spatialDebug
      .diagnose()
      .nodes.filter((n) => !ids.includes(n.renderId))
      .map((n) => ({id: n.renderId, x: n.screen.x + box.x, y: n.screen.y + box.y}));
  }, visible);
  for (const marker of hidden) {
    await p.mouse.move(marker.x, marker.y);
    await p.waitForFunction(
      (id) =>
        [...document.querySelectorAll('.spatial-label[data-visible=true]')].some((e) => e.dataset.renderId === id),
      marker.id,
      {timeout: 4500},
    );
    await p.mouse.click(marker.x, marker.y);
    await p.waitForFunction(
      (id) =>
        [...document.querySelectorAll('.spatial-label[data-selected=true]')].some((e) => e.dataset.renderId === id),
      marker.id,
      {timeout: 4500},
    );
    const selected = (await p.evaluate(visibleTitles)).find((l) => l.id === marker.id);
    assert.ok(selected?.selected && !selected.clipped, 'expected the complete title on selection ' + marker.id);
    await p.mouse.move(1, 1);
  }
  return hidden.length;
}

async function check(viewport) {
  const evidence = process.env.MAILUO_BROWSER_EVIDENCE;
  const {width} = viewport;
  await withTopicMap({names, parents, id: 'test:topic-density', title: '密集主题图', viewport, evidence}, async (p) => {
    const idle = await p.evaluate(intervals);
    const labels = await p.evaluate(visibleTitles);
    if (evidence) await p.screenshot({path: path.join(evidence, width === 1440 ? 'dense.png' : 'narrow.png')});
    const nodes = await p.evaluate(() => window.__spatialDebug.diagnose().nodes.length);
    assert.equal(nodes, names.length);
    assert.equal(labels.length, new Set(labels.map((l) => l.id)).size);
    assert.deepEqual(
      labels.filter((l) => l.clipped).map((l) => l.text),
      [],
    );
    assert.ok(labels.length >= 75, 'too few visible titles: ' + labels.length);
    const clicks = [25, 26, 47, 50, 80];
    for (const id of clicks) await checkHit(p, names[id]);
    const hidden = await checkMarkers(p, labels);
    assert.equal(hidden + labels.length, nodes);
    const canvas = await p.locator('.spatial-canvas-host canvas').first().boundingBox();
    await p.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    const motion = p.evaluate(intervals);
    for (let i = 0; i < 14; i++) {
      await p.mouse.wheel(0, i % 2 ? 25 : -25);
      await p.waitForTimeout(70);
    }
    const metrics = {
      width,
      nodes,
      visible: labels.length,
      complete: labels.length,
      hidden,
      clicks,
      markersChecked: hidden,
      idle,
      motion: await motion,
    };
    console.log(JSON.stringify(metrics));
    assert.deepEqual(await p.evaluate(() => window.__spatialDebug.errors), []);
  });
}

(async () => {
  await check({width: 1440, height: 900});
  await check({width: 1024, height: 768});
})().catch((e) => {
  console.error(e.stack || e);
  process.exitCode = 1;
});
