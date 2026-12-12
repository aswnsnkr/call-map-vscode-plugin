// Renders the README screenshots with headless Microsoft Edge, over the DevTools protocol.
// Usage: node test/shots.js [--scale 2]
// Serves the repo with a local static server, opens test/harness.html with the
// screenshot hook, waits for document.title === 'READY', and writes PNGs to images/.
// Uses only Node built-ins (http, child_process, WebSocket from Node 22+).
'use strict';
const http = require('http');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'images');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };

const argScale = process.argv.indexOf('--scale');
const SCALE = argScale > 0 ? Number(process.argv[argScale + 1]) : 1.5;

// The legend is bottom-left and covers part of the graph at small heights, so the hero is taller than the 760 px first planned.
const SHOTS = [
  {
    file: 'hero.png', w: 1280, h: 900,
    query: 'root=main.c%23Hub_process&expand=Uart_send,Spi_transfer,Sched_run&legend=1&shot=1',
  },
  {
    file: 'callers.png', w: 1280, h: 720,
    query: 'root=drivers/spi/driver.c%23Spi_transfer&mode=callers&callers=Hub_process&expand=Spi_transfer&dir=TB&shot=1',
  },
  {
    file: 'conditions.png', w: 640, h: 700,
    query: 'root=main.c%23Hub_process&hover=Hub_process->Sched_run&at=0.3&dir=LR&legend=0&shot=1',
  },
];

/** Static server limited to the repository. Every path is resolved and must stay inside ROOT. */
function serve() {
  const server = http.createServer((req, res) => {
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
    const file = path.resolve(ROOT, '.' + rel);
    if (file !== ROOT && !file.startsWith(ROOT + path.sep)) { res.writeHead(403).end(); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** A free TCP port, for Edge's remote debugging endpoint. */
function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url) {
  const res = await fetch(url);
  return res.json();
}

/** Minimal DevTools client: request/response by id over one WebSocket. */
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({ send, close: () => ws.close() });
    ws.onerror = () => reject(new Error('DevTools socket failed'));
  });
}

/** Opens the harness page in a fresh Edge, waits for READY, and returns the PNG bytes. */
async function render(shot, port) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'callmap-shot-'));
  const debugPort = await freePort();
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`,
    `--window-size=${shot.w},${shot.h}`, 'about:blank',
  ], { stdio: 'ignore' });
  let client = null;
  try {
    let targets = null;
    for (let i = 0; i < 100 && !targets; i++) {
      await sleep(200);
      try { targets = (await getJson(`http://127.0.0.1:${debugPort}/json/list`)).filter((t) => t.type === 'page'); } catch { /* not up yet */ }
    }
    if (!targets || !targets.length) throw new Error('Edge did not open a DevTools page');
    client = await connect(targets[0].webSocketDebuggerUrl);
    await client.send('Emulation.setDeviceMetricsOverride', { width: shot.w, height: shot.h, deviceScaleFactor: SCALE, mobile: false });
    await client.send('Page.navigate', { url: `http://127.0.0.1:${port}/test/harness.html?${shot.query}` });

    let title = '';
    for (let i = 0; i < 300; i++) {
      await sleep(200);
      const r = await client.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }).catch(() => null);
      title = r && r.result ? r.result.value : '';
      if (title === 'READY' || title.startsWith('ERROR')) break;
    }
    if (title !== 'READY') throw new Error(`${shot.file}: harness did not finish (title "${title}")`);
    await sleep(300); // let the last transition end before capturing

    const { data } = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return Buffer.from(data, 'base64');
  } finally {
    if (client) {
      await client.send('Browser.close').catch(() => {});
      client.close();
    }
    await sleep(300);
    if (edge.exitCode === null) edge.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Edge may still hold a lock; the temp folder is harmless */ }
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await serve();
  const port = server.address().port;
  try {
    const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
    for (const shot of SHOTS.filter((x) => !only.length || only.includes(x.file))) {
      const out = path.join(OUT, shot.file);
      fs.writeFileSync(out, await render(shot, port));
      console.log(`${path.relative(ROOT, out)}  ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
    }
  } finally {
    server.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
