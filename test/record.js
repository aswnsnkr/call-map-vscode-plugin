// Records the scripted usage demo of the harness as PNG frames, for images/demo.gif.
// Usage: npm run compile && node test/genMock.js --dir demo demo/main.c Hub_process main Sched_run Hub_persist Storage_read Nor_read
//        node test/record.js
// Then: python -I test/encode_gif.py <printed frames folder> images/demo.gif
// Headless Edge is driven over the DevTools protocol. Headless Edge draws no pointer, so a fake
// cursor and click ripples are injected into the page by this script only (not into product files).
// Frames go to a folder in the OS temp directory, with a timeline.json of capture times in ms.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sleep, serve, launchEdge, waitForReady } = require('./edge.js');

const W = 1000, H = 680;

/**
 * Runs inside the page. Installs the fake cursor, the fade overlay and the helpers on window.__demo.
 * Kept self-contained because it is serialised with Function.prototype.toString().
 */
function pageSetup(startOpaque) {
  if (window.__demo) { window.__demo.fadeTo(startOpaque ? 1 : 0, 0); return true; }
  const css = document.createElement('style');
  css.textContent = '#demo-cursor{position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none}' +
    '#demo-fade{position:fixed;inset:0;background:#0a0e16;z-index:2147483646;pointer-events:none;opacity:0}';
  document.head.appendChild(css);
  const cur = document.createElement('div');
  cur.id = 'demo-cursor';
  cur.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M2 1 L2 17 L6.2 13.2 L9 19.6 L11.8 18.4 L9 12.2 L15 12.2 Z" fill="#ffffff" stroke="#0b0f17" stroke-width="1.3" stroke-linejoin="round"/></svg>';
  document.body.appendChild(cur);
  const fade = document.createElement('div');
  fade.id = 'demo-fade';
  fade.style.opacity = startOpaque ? '1' : '0';
  document.body.appendChild(fade);

  const pos = { x: 430, y: 560 };
  const place = () => { cur.style.transform = 'translate(' + (pos.x - 2) + 'px,' + (pos.y - 1) + 'px)'; };
  place();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  /** Eases the cursor to (x, y). */
  function moveTo(x, y, ms) {
    ms = ms === undefined ? 600 : ms;
    return new Promise((res) => {
      const sx = pos.x, sy = pos.y, t0 = performance.now();
      let done = false;
      const finish = () => { if (!done) { done = true; pos.x = x; pos.y = y; place(); res(); } };
      // timer ticks rather than requestAnimationFrame: frame callbacks are not reliable while frames are captured
      const step = () => {
        if (done) return;
        const t = Math.min(1, (performance.now() - t0) / ms);
        const e = ease(t);
        pos.x = sx + (x - sx) * e; pos.y = sy + (y - sy) * e;
        place();
        if (t < 1) setTimeout(step, 16); else finish();
      };
      step();
    });
  }

  /** A teal ring that grows and fades where the click lands. */
  function ripple(x, y) {
    const r = document.createElement('div');
    r.style.cssText = 'position:fixed;left:' + (x - 22) + 'px;top:' + (y - 22) + 'px;width:44px;height:44px;box-sizing:border-box;' +
      'border:2px solid #2ee6c5;border-radius:50%;box-shadow:0 0 12px rgba(46,230,197,.6);pointer-events:none;z-index:2147483645';
    document.body.appendChild(r);
    const a = r.animate([{ transform: 'scale(.35)', opacity: 1 }, { transform: 'scale(1.3)', opacity: 0 }], { duration: 300, easing: 'ease-out' });
    a.onfinish = () => r.remove();
  }

  /** Pointer events as main.js expects them: on the element under the point, button 0, pointer 1. */
  function press(p) {
    const el = document.elementFromPoint(p.x, p.y);
    if (!el) throw new Error('nothing under the cursor at ' + Math.round(p.x) + ',' + Math.round(p.y));
    ripple(p.x, p.y);
    const init = { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: p.x, clientY: p.y };
    el.dispatchEvent(new PointerEvent('pointerdown', init));
    el.dispatchEvent(new PointerEvent('pointerup', init));
    // HTML controls act on click (buttons, checkboxes); the graph itself reacts to the pointer events above
    if (!(el instanceof SVGElement) && typeof el.click === 'function') el.click();
    return el;
  }

  let hovered = null;
  /** mouseover + mousemove on the element under the point, as the browser sends them. */
  function hoverPoint(p) {
    const el = document.elementFromPoint(p.x, p.y);
    if (hovered && hovered !== el) hovered.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: el, clientX: p.x, clientY: p.y }));
    hovered = el;
    const init = { bubbles: true, clientX: p.x, clientY: p.y };
    el.dispatchEvent(new MouseEvent('mouseover', init));
    el.dispatchEvent(new MouseEvent('mousemove', init));
  }
  function leave() {
    if (hovered) hovered.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null }));
    hovered = null;
    return moveTo(120, 640, 500);
  }

  const centre = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const must = (el, what) => { if (!el) throw new Error('not found: ' + what); return el; };
  function card(name) {
    return must([...document.querySelectorAll('.node')].find((g) => {
      const t = g.querySelector('.name');
      if (!t) return false;
      const s = t.textContent.trim();
      return s === name || s === name + '()';
    }), 'card ' + name + ' (on the map: ' + [...document.querySelectorAll('.node .name')].map((t) => t.textContent).join(', ') + ')');
  }

  /** Clicks a card: its body (what = 'body'), its callee badge ('down') or its caller badge ('up'). */
  async function clickCard(name, what, ms) {
    const find = () => {
      const g = card(name);
      return centre(must(what === 'up' ? g.querySelector('.badge-up') : what === 'down' ? g.querySelector('g.badge:not(.badge-up)') : g.querySelector('.name'), name + ' ' + (what || 'body')));
    };
    let p = find();
    await moveTo(p.x, p.y, ms);
    // the layout may still be moving the card: aim again at its settled position before pressing
    await wait(150);
    const q = find();
    if (Math.hypot(q.x - p.x, q.y - p.y) > 2) { p = q; await moveTo(p.x, p.y, 200); }
    press(p);
  }
  /** Clicks the first element matching a selector (toolbar buttons, checkboxes). */
  function clickSel(sel, ms) {
    const p = centre(must(document.querySelector(sel), sel));
    return moveTo(p.x, p.y, ms).then(() => press(p));
  }
  /** Clicks a file row's checkbox in the open file menu, by the row's label text. The menu is rebuilt on every layout, so the row is looked up again before pressing. */
  async function clickFileRow(label, ms) {
    const find = () => centre(must(must([...document.querySelectorAll('#file-list .fm-row')].find((r) => r.querySelector('span').textContent === label), 'file row ' + label).querySelector('input'), 'checkbox ' + label));
    const p = find();
    await moveTo(p.x, p.y, ms);
    await wait(150);
    const q = find();
    if (Math.hypot(q.x - p.x, q.y - p.y) > 2) await moveTo(q.x, q.y, 200);
    press(q);
  }
  /** A point on the middle of a line (its visible path, not the 14 px hit area). */
  function edgePoint(id, frac) {
    const g = must([...document.querySelectorAll('.edge')].find((e) => e.dataset.id === id), 'edge ' + id);
    const path = must([...g.querySelectorAll('path')].find((p) => p.getAttribute('class') !== 'hit'), 'path of ' + id);
    const pt = path.getPointAtLength(path.getTotalLength() * frac).matrixTransform(path.getScreenCTM());
    return { x: pt.x, y: pt.y };
  }
  function hoverEdge(id, frac, ms) {
    const p = edgePoint(id, frac);
    return moveTo(p.x, p.y, ms).then(() => hoverPoint(p));
  }
  /** Fades the dark overlay to opacity op. Resolves on a timer, so it never waits on frame callbacks. */
  function fadeTo(op, ms) {
    const f = document.getElementById('demo-fade');
    f.style.transition = 'opacity ' + ms + 'ms ease-in-out';
    f.style.opacity = String(op);
    return wait(ms);
  }
  /** Types into the search box one character at a time, with input events, as a user would. */
  function typeInto(sel, text, ms) {
    const el = must(document.querySelector(sel), sel);
    const p = centre(el);
    return moveTo(p.x, p.y, 500).then(() => {
      press(p);
      el.value = '';
      let i = 0;
      const step = () => {
        if (i >= text.length) return;
        el.value += text[i++];
        el.dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(step, ms || 120);
      };
      step();
    });
  }
  window.__demo = { moveTo, press, hoverPoint, leave, clickCard, clickSel, clickFileRow, hoverEdge, fadeTo, typeInto, wait,
    escape: () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) };
  return true;
}

async function main() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'callmap-demo-'));
  const server = await serve();
  const port = server.address().port;
  const browser = await launchEdge(W, H, 1);
  const c = browser.client;
  const timeline = [];
  let gate = false, running = true, busy = false, n = 0;
  const t0 = Date.now();
  // Frames: Page.captureScreenshot as fast as Edge answers (about 13 fps at this size), each stamped with the time it was
  // requested. Holds produce identical frames, which the encoder merges. Captures are skipped while the gate is shut.
  const capture = (async () => {
    while (running) {
      if (!gate) { await sleep(15); continue; }
      busy = true;
      const started = Date.now() - t0;
      try {
        const { data } = await c.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, captureBeyondViewport: false });
        const file = 'f' + String(++n).padStart(5, '0') + '.png';
        fs.writeFileSync(path.join(outDir, file), Buffer.from(data, 'base64'));
        timeline.push({ file, t: started });
      } catch { await sleep(30); } finally { busy = false; }
    }
  })();

  const run = async (expr) => {
    const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ' -> ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };
  const D = (call) => { if (process.env.DEMO_LOG) console.error("step", call, "t=" + (Date.now() - t0), "frames=" + timeline.length, "gate=" + gate); return run(`window.__demo.${call}`); };
  const hold = (ms) => sleep(ms);
  const url = (q) => `http://127.0.0.1:${port}/test/harness.html?${q}`;

  /** Loads a harness URL with the gate closed, then fades in from the dark overlay. */
  async function open(q, leaving) {
    // fade the old page to dark first, so the frames taken while the new page loads are dark, not a frozen map
    if (leaving) { await D('fadeTo(1, 350)'); await hold(120); }
    gate = false;
    while (busy) await sleep(10);
    await c.send('Page.navigate', { url: url(q) });
    // install the overlay as soon as the body exists (it starts opaque), then wait for the harness to finish drawing
    for (let i = 0; i < 300; i++) {
      if (await run('!!document.body').catch(() => false)) break;
      await sleep(20);
    }
    await run(`(${pageSetup.toString()})(true)`);
    gate = true;
    const title = await waitForReady(c);
    if (title !== 'READY') throw new Error('harness did not finish: ' + title);
    await D('fadeTo(0, 450)');
  }

  try {
    // a. start from Hub_process, callees
    await open('root=main.c%23Hub_process&mode=callees&shot=1&legend=0');
    await hold(1200);

    // b. expand Spi_transfer
    await D("clickCard('Spi_transfer')");
    await hold(1100);

    // c. the switch/case line to Hub_checksum: condition pill and tooltip
    await D("hoverEdge('main.c#Hub_process->main.c#Hub_checksum', 0.5, 700)");
    await hold(2000);
    await D('leave()');
    await hold(200);

    // d. callers of Hub_process, from its top badge
    await D("clickCard('Hub_process', 'up')");
    await hold(1100);

    // e. file menu: group by file, hide spi/driver.c, show all again, close
    await D("clickSel('#btn-group')");
    await hold(350);
    await D("clickSel('#fm-group')");
    await hold(700);
    await D("clickFileRow('spi/driver.c')");
    await hold(1100);
    await D("clickSel('#file-all')");
    await hold(800);
    await D('escape()');
    await hold(700);

    // f. switch root to Hub_persist: storage through a function pointer
    await open('root=main.c%23Hub_persist&mode=callees&shot=1&legend=0', true);
    await hold(500);
    await D("clickCard('Storage_read')");
    await hold(1000);
    await D("clickCard('Nvm_read')");
    await hold(1000);
    await D("clickCard('Storage_Fxns.readFxn')");
    await hold(1300);
    await D("clickCard('Nvm_Fxns.readFxn')");
    await hold(1300);
    await D("hoverEdge('ptr:storage/storage.h#15:10->storage/flash_nor.c#Nor_read', 0.5, 700)");
    await hold(2300);
    await D('leave()');
    await hold(200);

    // g. fit the whole map
    await D("clickSel('#btn-fit')");
    await hold(1500);
  } finally {
    gate = false;
    running = false;
    await capture;
    fs.writeFileSync(path.join(outDir, 'timeline.json'), JSON.stringify(timeline));
    await browser.stop();
    server.close();
  }
  const last = timeline.length ? timeline[timeline.length - 1].t : 0;
  console.log(`frames: ${timeline.length}, span ${(last / 1000).toFixed(1)} s`);
  console.log(`folder: ${outDir}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
