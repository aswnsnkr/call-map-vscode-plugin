// Shared helpers for the headless-Edge scripts (test/shots.js, test/record.js).
// Node built-ins only: a static server limited to the repository, a free port, a
// minimal DevTools client over WebSocket (Node 22+), and the Edge launcher.
'use strict';
const http = require('http');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function getJson(url) {
  const res = await fetch(url);
  return res.json();
}

/** Minimal DevTools client: request/response by id over one WebSocket. */
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method && listeners.has(msg.method)) listeners.get(msg.method)(msg.params);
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
    // on(method, fn): DevTools events, e.g. Page.screencastFrame
    const on = (method, fn) => listeners.set(method, fn);
    ws.onopen = () => resolve({ send, on, close: () => ws.close() });
    ws.onerror = () => reject(new Error('DevTools socket failed'));
  });
}

/**
 * Starts a fresh headless Edge at w x h and connects to its page.
 * Returns { client, stop() }. stop() closes the browser and removes the profile.
 */
async function launchEdge(w, h, scale = 1) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'callmap-edge-'));
  const debugPort = await freePort();
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`,
    `--window-size=${w},${h}`, 'about:blank',
  ], { stdio: 'ignore' });
  let client = null;
  let targets = null;
  for (let i = 0; i < 100 && !targets; i++) {
    await sleep(200);
    try { targets = (await getJson(`http://127.0.0.1:${debugPort}/json/list`)).filter((t) => t.type === 'page'); } catch { /* not up yet */ }
  }
  if (!targets || !targets.length) { edge.kill(); throw new Error('Edge did not open a DevTools page'); }
  client = await connect(targets[0].webSocketDebuggerUrl);
  await client.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: scale, mobile: false });
  return {
    client,
    async stop() {
      await client.send('Browser.close').catch(() => {});
      client.close();
      await sleep(300);
      if (edge.exitCode === null) edge.kill();
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Edge may still hold a lock; the temp folder is harmless */ }
    },
  };
}

/** Polls document.title until READY (or an ERROR title). Returns the final title. */
async function waitForReady(client, tries = 300) {
  let title = '';
  for (let i = 0; i < tries; i++) {
    await sleep(200);
    const r = await client.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }).catch(() => null);
    title = r && r.result ? r.result.value : '';
    if (title === 'READY' || title.startsWith('ERROR')) break;
  }
  return title;
}

module.exports = { ROOT, sleep, serve, freePort, connect, launchEdge, waitForReady };
