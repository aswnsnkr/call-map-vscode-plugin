// Builds mock call-hierarchy data from real C sources, so the webview can be
// tried in a plain browser without VS Code or a language server.
//
//   node test/genMock.js [--dir <folder>]... [--out <file.js>] <file.c> <rootFunction> [more roots...]
//
// With --dir, every .c file under that folder is indexed, so calls resolve to
// functions in other files (cross-file), like the C/C++ extension would do.
// Calls to functions defined nowhere become grey "external" leaf nodes;
// ALL_CAPS macros are skipped. Writes test/mock-data.js.
const fs = require('fs');
const path = require('path');
const { getBranchPath, fullLabel, edgeLabel } = require('../out/branchContext');

const args = process.argv.slice(2);
const dirs = [];
let outFile = path.join(__dirname, 'mock-data.js');
while (args[0] === '--dir' || args[0] === '--out') {
  if (args[0] === '--dir') dirs.push(args[1]); else outFile = path.resolve(args[1]);
  args.splice(0, 2);
}
const [file, ...roots] = args;
if (!file || !roots.length) {
  console.error('usage: node test/genMock.js [--dir <folder>]... [--out <file.js>] <file.c> <rootFunction> [...]');
  process.exit(1);
}

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.c') ? [path.join(d, e.name)] : []);
const files = [...new Set([path.resolve(file), ...dirs.flatMap((d) => walk(d)).map((f) => path.resolve(f))])];
// file paths are shown relative to the folder all indexed files share
const dirParts = files.map((f) => path.dirname(f).split(path.sep));
let common = dirParts[0];
for (const p of dirParts) {
  let i = 0;
  while (i < common.length && i < p.length && common[i] === p[i]) i++;
  common = common.slice(0, i);
}
const commonDir = common.join(path.sep) || path.sep;
const relPath = (f) => path.relative(commonDir, f).split(path.sep).join('/');

// ---- index function definitions in every file ----
/** name -> [def] ; def = { id, name, file, base, text, start, bodyStart, end, line, detail } */
const byName = new Map();
const byId = new Map();
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8');
  // blank out comments and strings (same length) so regexes don't match inside them
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
    (m) => m.replace(/[^\n]/g, ' '));
  const lineOf = (off) => text.slice(0, off).split('\n').length - 1;
  const defRe = /^[A-Za-z_][\w \t\*]*?\b([A-Za-z_]\w*)\s*\(([^;{}]*)\)\s*\{/gm;
  for (let m; (m = defRe.exec(code));) {
    const name = m[1];
    if (['if', 'for', 'while', 'switch'].includes(name)) continue;
    const open = m.index + m[0].length - 1;
    let depth = 0, end = open;
    for (; end < code.length; end++) {
      if (code[end] === '{') depth++;
      else if (code[end] === '}' && --depth === 0) break;
    }
    const base = path.basename(f);
    const def = {
      id: `${relPath(f)}#${name}`, name, file: f, base, text, code, lineOf,
      start: m.index, bodyStart: open, end,
      line: lineOf(m.index + m[0].indexOf(name)),
      detail: m[0].slice(0, m[0].length - 1).replace(/\s+/g, ' ').trim(),
    };
    byId.set(def.id, def);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(def);
  }
}

/** Which definition a call in `fromFile` refers to: same file first, then nearest folder. */
function resolve(name, fromFile) {
  const defs = byName.get(name);
  if (!defs) return null;
  const same = defs.find((d) => d.file === fromFile);
  if (same) return same;
  const score = (d) => {
    const a = path.dirname(d.file).split(path.sep), b = path.dirname(fromFile).split(path.sep);
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return i;
  };
  return [...defs].sort((x, y) => score(y) - score(x))[0];
}

const nodeOf = (def, name) => def
  ? { id: def.id, name: def.name, detail: def.detail, file: def.base, path: relPath(def.file), line: def.line + 1 }
  : { id: `ext#${name}`, name, detail: 'not defined in the indexed sources', file: '(external)', path: '(external)', line: 0, external: true };

// ---- outgoing calls of every definition ----
const SKIP = new Set(['if', 'for', 'while', 'switch', 'return', 'sizeof', 'defined', 'do', 'else', 'case']);
const graph = {};
for (const d of byId.values()) {
  const sitesByCallee = new Map();
  const callRe = /\b([A-Za-z_]\w*)\s*\(/g;
  callRe.lastIndex = d.bodyStart;
  for (let m; (m = callRe.exec(d.code)) && m.index < d.end;) {
    const name = m[1];
    if (SKIP.has(name) || /^[A-Z0-9_]+$/.test(name)) continue;
    const target = nodeOf(resolve(name, d.file), name);
    const p = getBranchPath(d.text, d.start, m.index);
    const site = { line: d.lineOf(m.index), character: m.index - (d.text.lastIndexOf('\n', m.index) + 1), path: p, full: fullLabel(p) };
    if (!sitesByCallee.has(target.id)) sitesByCallee.set(target.id, { node: target, sites: [] });
    sitesByCallee.get(target.id).sites.push(site);
  }
  graph[d.id] = [...sitesByCallee.values()];
}

// ---- callers: the reverse of every edge, with the same sites ----
const callers = {};
for (const [callerId, edges] of Object.entries(graph)) {
  const caller = nodeOf(byId.get(callerId));
  for (const e of edges) {
    (callers[e.node.id] ||= []).push({ node: caller, sites: e.sites, label: edgeLabel(e.sites.map((s) => s.path)) });
  }
}

const rootNodes = roots.map((r) => {
  const def = resolve(r, path.resolve(file));
  if (!def) { console.error(`root ${r} not found`); process.exit(1); }
  return nodeOf(def);
});
fs.writeFileSync(outFile, 'window.MOCK = ' + JSON.stringify({ roots: rootNodes, graph, callers }) + ';\n');
console.log(`${byId.size} functions indexed from ${files.length} files; roots: ${roots.join(', ')}`);
for (const r of rootNodes) {
  console.log(`\n${r.name}:`);
  for (const c of graph[r.id]) console.log(`  -> ${c.node.name.padEnd(34)} ${c.node.file}`);
}
