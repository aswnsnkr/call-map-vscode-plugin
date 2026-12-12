// Renders the README screenshots with headless Microsoft Edge, over the DevTools protocol.
// Usage: node test/shots.js [--scale 2]
// Serves the repo with a local static server, opens test/harness.html with the
// screenshot hook, waits for document.title === 'READY', and writes PNGs to images/.
// Uses only Node built-ins (http, child_process, WebSocket from Node 22+).
'use strict';
const fs = require('fs');
const path = require('path');
const { ROOT, sleep, serve, launchEdge, waitForReady } = require('./edge.js');

const OUT = path.join(ROOT, 'images');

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

/** Opens the harness page in a fresh Edge, waits for READY, and returns the PNG bytes. */
async function render(shot, port) {
  const browser = await launchEdge(shot.w, shot.h, SCALE);
  try {
    const { client } = browser;
    await client.send('Page.navigate', { url: `http://127.0.0.1:${port}/test/harness.html?${shot.query}` });
    const title = await waitForReady(client);
    if (title !== 'READY') throw new Error(`${shot.file}: harness did not finish (title "${title}")`);
    await sleep(300); // let the last transition end before capturing
    const { data } = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return Buffer.from(data, 'base64');
  } finally {
    await browser.stop();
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
