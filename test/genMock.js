// Builds mock call-hierarchy data from real C sources, so the webview can be
// tried in a plain browser without VS Code or a language server.
//
//   node test/genMock.js [--dir <folder>]... [--out <file.js>] <file.c> <rootFunction> [more roots...]
//
// With --dir, every .c and .h file under that folder is indexed, so calls resolve to
// functions in other files (cross-file), like the C/C++ extension would do.
// Calls to functions defined nowhere become grey "external" leaf nodes;
// ALL_CAPS macros are skipped. Writes test/mock-data.js.
//
// Function pointers (mock only; an approximation of the language server):
// a call through a struct field, `cfg->fxns->readFxn(`, becomes a dispatch node
// `Owner.readFxn`. The owner is the struct that declares the field. It is found
// from the type of the receiver (parameters, locals, globals, then struct members).
// A call whose receiver type cannot be resolved is skipped. Nothing is matched by
// the field name alone. Targets are the functions stored into that field, through
// designated initializers, assignments, and positional tables of the owner type.
const fs = require('fs');
const path = require('path');
const { getBranchPath, fullLabel, edgeLabel } = require('../out/branchContext');
const {
  maskCode, findMemberCalls, parseAssignments, positionalInitializers,
  structFieldOrder, tableDeclBefore, isFunctionName,
} = require('../out/fnPointers');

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
  e.isDirectory() ? walk(path.join(d, e.name)) : /\.[ch]$/.test(e.name) ? [path.join(d, e.name)] : []);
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

// ---- small text helpers (offsets always refer to the original text) ----
const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const isIdent = (c) => c !== undefined && /[A-Za-z0-9_]/.test(c);
/** Index of the bracket that closes the one at s[i], in a string; -1 if none. */
function closeOf(s, i) {
  const o = s[i], c = o === '(' ? ')' : o === '[' ? ']' : '}';
  let d = 0;
  for (let k = i; k < s.length; k++) {
    if (s[k] === o) d++;
    else if (s[k] === c && --d === 0) return k;
  }
  return -1;
}
/** Index of the bracket that opens the one at s[i] (searching backwards); -1 if none. */
function openOf(s, i) {
  const c = s[i], o = c === ')' ? '(' : c === ']' ? '[' : '{';
  let d = 0;
  for (let k = i; k >= 0; k--) {
    if (s[k] === c) d++;
    else if (s[k] === o && --d === 0) return k;
  }
  return -1;
}
const identEndingAt = (m, idx) => {
  let s = idx;
  while (s >= 0 && isIdent(m[s])) s--;
  return m.slice(s + 1, idx + 1);
};
function skipBack(m, i) { while (i >= 0 && isSpace(m[i])) i--; return i; }

// ---- read every file once ----
const recs = new Map();
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8');
  recs.set(f, {
    file: f, base: path.basename(f), rel: relPath(f), text,
    // comments and strings blanked (same length): the regexes below do not match inside them
    code: text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
      (m) => m.replace(/[^\n]/g, ' ')),
    masked: maskCode(text), // also without preprocessor lines (see fnPointers.ts)
    defs: [], nl: null,
  });
}
for (const rec of recs.values()) rec.structRanges = [];
function newlines(rec) {
  if (!rec.nl) {
    rec.nl = [];
    for (let i = 0; i < rec.text.length; i++) if (rec.text.charCodeAt(i) === 10) rec.nl.push(i);
  }
  return rec.nl;
}
/** 0-based line of an offset. */
function lineAt(rec, off) {
  const nl = newlines(rec);
  let lo = 0, hi = nl.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (nl[mid] < off) lo = mid + 1; else hi = mid;
  }
  return lo;
}
function lineTextAt(rec, line) {
  const nl = newlines(rec);
  const s = line > 0 ? nl[line - 1] + 1 : 0;
  const e = line < nl.length ? nl[line] : rec.text.length;
  return rec.text.slice(s, e);
}
const colAt = (rec, off) => {
  const line = lineAt(rec, off);
  return off - (line > 0 ? newlines(rec)[line - 1] + 1 : 0);
};

// ---- index function definitions in every file ----
/** name -> [def] ; def = { id, name, file, base, text, start, bodyStart, end, line, detail, rec } */
const byName = new Map();
const byId = new Map();
for (const f of files) {
  const rec = recs.get(f);
  const { text, code } = rec;
  const lineOf = (off) => lineAt(rec, off);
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
    const def = {
      id: `${relPath(f)}#${name}`, name, file: f, base: path.basename(f), text, code, lineOf, rec,
      start: m.index, bodyStart: open, end,
      line: lineOf(m.index + m[0].indexOf(name)),
      detail: m[0].slice(0, m[0].length - 1).replace(/\s+/g, ' ').trim(),
    };
    rec.defs.push(def);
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
/** The innermost function definition that contains `off` in its file. */
function defAt(rec, off) {
  let best = null;
  for (const d of rec.defs) {
    if (d.start <= off && off <= d.end && (!best || d.end - d.start < best.end - best.start)) best = d;
  }
  return best;
}

const nodeOf = (def, name) => def
  ? { id: def.id, name: def.name, detail: def.detail, file: def.base, path: relPath(def.file), line: def.line + 1 }
  : { id: `ext#${name}`, name, detail: 'not defined in the indexed sources', file: '(external)', path: '(external)', line: 0, external: true };

// ---- struct types: fields with their declared type and the offset of their name ----
const QUAL = new Set(['const', 'volatile', 'static', 'extern', 'struct', 'union', 'enum', 'unsigned', 'signed', 'register', 'inline']);
const NOT_TYPE = new Set(['return', 'else', 'goto', 'case', 'typedef', 'sizeof', 'do', 'break', 'continue', 'if', 'while', 'for', 'switch', 'default']);

/** The last identifier of a type text that is not a qualifier: `const struct Foo *` gives Foo. */
function lastTypeIdent(s) {
  const ids = [...s.matchAll(/[A-Za-z_]\w*/g)].map((x) => x[0]).filter((x) => !QUAL.has(x));
  return ids.length ? ids[ids.length - 1] : null;
}

/** Declarations `Type [*] name` in a masked string; `base` is the offset of the string. */
function declsIn(str, base) {
  const out = [];
  const re = /\b([A-Za-z_]\w*)(\s+\*?\s*|\s*\*\s*)([A-Za-z_]\w*)(?=\s*(?:\[[^\]]*\]\s*)*(?:[=;,)]|$))/g;
  for (let mt; (mt = re.exec(str));) {
    const type = mt[1];
    if (NOT_TYPE.has(type) || QUAL.has(type)) continue;
    const name = mt[3];
    out.push({ name, type, off: base + mt.index + mt[0].lastIndexOf(name) });
  }
  return out;
}

/** Fields of a struct body [open, close] of a masked text: name -> { type ('fnptr' for a (*name) field), off }. */
function parseFields(m, open, close) {
  const fields = new Map();
  const stmts = [];
  let depth = 0, s = open + 1;
  for (let k = open + 1; k < close; k++) {
    const c = m[k];
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ';' && depth === 0) { stmts.push([s, k]); s = k + 1; }
  }
  for (const [a, b] of stmts) {
    const st = m.slice(a, b);
    if (st.includes('{')) continue; // nested struct or union
    const fp = /\(\s*\*\s*([A-Za-z_]\w*)\s*\)/.exec(st);
    if (fp) {
      fields.set(fp[1], { type: 'fnptr', off: a + fp.index + fp[0].indexOf(fp[1]) });
      continue;
    }
    if (st.includes('(')) continue; // a function declaration
    let typeOfFirst = null, first = true, segStart = 0;
    const segs = [];
    for (let i = 0; i <= st.length; i++) {
      if (i === st.length || st[i] === ',') { segs.push([segStart, i]); segStart = i + 1; }
    }
    for (const [x, y] of segs) {
      const seg = st.slice(x, y);
      const cut = seg.search(/[=:\[]/);
      const decl = cut < 0 ? seg : seg.slice(0, cut);
      const ids = [...decl.matchAll(/[A-Za-z_]\w*/g)];
      if (!ids.length) continue;
      const last = ids[ids.length - 1];
      if (first) typeOfFirst = lastTypeIdent(decl.slice(0, last.index));
      fields.set(last[0], { type: first ? typeOfFirst : typeOfFirst, off: a + x + last.index });
      first = false;
    }
  }
  return fields;
}

const structs = new Map(); // typedef name, tag name or pointer alias -> struct record
const structList = [];
for (const rec of recs.values()) {
  const m = rec.masked;
  const re = /\bstruct\s*([A-Za-z_]\w*)?\s*\{/g;
  for (let mt; (mt = re.exec(m));) {
    if (defAt(rec, mt.index)) continue; // not a struct declared inside a function body
    const open = mt.index + mt[0].length - 1;
    const close = closeOf(m, open);
    if (close < 0) continue;
    rec.structRanges.push([open, close]);
    const tag = mt[1] || null;
    const isTypedef = /\btypedef\s*$/.test(m.slice(Math.max(0, mt.index - 16), mt.index));
    const after = /^\s*\*?\s*([A-Za-z_]\w*)\s*[;,[]/.exec(m.slice(close + 1, close + 200));
    const owner = (isTypedef && after ? after[1] : null) || tag;
    if (!owner) continue;
    const S = { owner, tag, rec, fields: parseFields(m, open, close) };
    S.order = structFieldOrder(rec.text, owner) || [...S.fields.keys()];
    structList.push(S);
    if (!structs.has(owner)) structs.set(owner, S);
    if (tag && !structs.has(tag)) structs.set(tag, S);
  }
}
// typedef aliases: `typedef struct Tag Name;`, `typedef Name *Handle;`, `typedef struct Tag *Handle;`
for (let pass = 0; pass < 2; pass++) {
  for (const rec of recs.values()) {
    for (const a of rec.masked.matchAll(/\btypedef\s+(?:struct\s+)?([A-Za-z_]\w*)\s*\*?\s*([A-Za-z_]\w*)\s*;/g)) {
      const S = structs.get(a[1]);
      if (S && !structs.has(a[2])) structs.set(a[2], S);
    }
  }
}
const structOf = (T) => (T ? structs.get(T) : undefined);

// ---- variable types: parameters, locals, globals ----
for (const rec of recs.values()) {
  rec.globals = new Map();
  for (const d of declsIn(rec.masked, 0)) {
    // file scope only: not inside a function body or a struct body
    const inStruct = rec.structRanges.some(([a, b]) => a < d.off && d.off < b);
    if (!defAt(rec, d.off) && !inStruct && !rec.globals.has(d.name)) rec.globals.set(d.name, d.type);
  }
}
const globalAny = new Map();
for (const rec of recs.values()) {
  for (const [n, t] of rec.globals) if (!globalAny.has(n)) globalAny.set(n, t);
}
/** Parameter name -> type, from the head of a function definition. */
function paramsOf(def) {
  const m = def.rec.masked;
  const head = m.slice(def.start, def.bodyStart);
  const nm = new RegExp(`\\b${def.name}\\s*\\(`).exec(head);
  const out = new Map();
  if (!nm) return out;
  const open = def.start + nm.index + nm[0].length - 1;
  const close = closeOf(m, open);
  if (close < 0) return out;
  let d = 0, s = open + 1;
  const parts = [];
  for (let k = open + 1; k <= close; k++) {
    const c = m[k];
    if (c === '(' || c === '[' || c === '{') d++;
    else if (c === ')' || c === ']' || c === '}') d--;
    if ((c === ',' && d === 0) || k === close) { parts.push(m.slice(s, k)); s = k + 1; }
  }
  for (const p of parts) {
    const mm = /([A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)*$/.exec(p);
    if (!mm) continue;
    const type = lastTypeIdent(p.slice(0, mm.index));
    if (type && type !== 'void') out.set(mm[1], type);
  }
  return out;
}
/** Type of a local or parameter of `def` visible at `off`, or of a global; null when unknown. */
function typeOfName(name, def, off) {
  if (!def.scope) {
    def.scope = true;
    def.locals = declsIn(def.rec.masked.slice(def.bodyStart, def.end), def.bodyStart);
    def.params = paramsOf(def);
  }
  let best = null;
  for (const d of def.locals) if (d.name === name && d.off < off && (!best || d.off > best.off)) best = d;
  if (best) return best.type;
  if (def.params.has(name)) return def.params.get(name);
  return def.rec.globals.get(name) || globalAny.get(name) || null;
}

// ---- receivers: `cfg->fxns`, `(Storage_Config *)handle`, `tbl[i]->` ----
/** Type after following `->name`, `.name` and `[i]` from type T; null when a step cannot be followed. */
function walkOps(T, s) {
  const re = /\s*(?:(->|\.)\s*([A-Za-z_]\w*)|\[[^\]]*\])/y;
  let pos = 0;
  while (pos < s.length) {
    re.lastIndex = pos;
    const mt = re.exec(s);
    if (!mt) return s.slice(pos).trim() === '' ? T : null;
    pos = re.lastIndex;
    if (!mt[2]) continue; // an index keeps the element type
    const S = structOf(T);
    const f = S && S.fields.get(mt[2]);
    if (!f || f.type === 'fnptr') return null;
    T = f.type;
  }
  return T;
}
/** Type of a receiver expression (masked text), or null. */
function recvType(s, ctx) {
  s = s.trim();
  const cast = /^\(\s*(?:(?:const|volatile|struct)\s+)*([A-Za-z_]\w*)\s*\*+\s*\)/.exec(s);
  if (cast) return cast[1]; // (T *)expr has type T *, whatever follows
  if (s[0] === '(') {
    const c = closeOf(s, 0);
    if (c < 0) return null;
    if (c === s.length - 1) return recvType(s.slice(1, -1), ctx);
    return walkOps(recvType(s.slice(1, c), ctx), s.slice(c + 1));
  }
  const mt = /^([A-Za-z_]\w*)((?:\s*(?:->|\.)\s*[A-Za-z_]\w*|\s*\[[^\]]*\])*)\s*$/.exec(s);
  if (!mt) return null;
  return walkOps(ctx(mt[1]), mt[2]);
}
/** Index of the -> or . that sits just before a member name at `fieldOff`; -1 if none. */
function opBefore(m, fieldOff) {
  const p = skipBack(m, fieldOff - 1);
  if (p < 0) return -1;
  if (m[p] === '.') return p;
  if (m[p] === '>' && m[p - 1] === '-') return p - 1;
  return -1;
}
/**
 * Start of the receiver that ends before the operator at `op`. `bad` is true when the
 * receiver is a call result or a parenthesised expression, which are not resolved.
 */
function chainRange(m, op) {
  let k = op;
  for (;;) {
    let p = skipBack(m, k - 1);
    if (p >= 0 && m[p] === ']') {
      const o = openOf(m, p);
      if (o < 0) break;
      p = skipBack(m, o - 1);
    }
    if (p < 0 || !isIdent(m[p])) break;
    while (p > 0 && isIdent(m[p - 1])) p--;
    k = p;
    const q = skipBack(m, k - 1);
    if (q >= 1 && m[q] === '>' && m[q - 1] === '-') { k = q - 1; continue; }
    if (q >= 0 && m[q] === '.') { k = q; continue; }
    break;
  }
  const q = skipBack(m, k - 1);
  let bad = false;
  if (q >= 0 && m[q] === ')') {
    const o = openOf(m, q);
    const word = o > 0 ? identEndingAt(m, skipBack(m, o - 1)) : '';
    bad = !['if', 'while', 'for', 'switch'].includes(word);
  } else if (q >= 0 && m[q] === ']') {
    bad = true;
  }
  return { start: k, bad };
}
/** The type of the receiver of the operator at `op` inside def. */
function typeAtRecv(m, def, start, op) {
  return recvType(m.slice(start, op), (n) => typeOfName(n, def, start));
}

// ---- dispatch nodes: one per struct field that is called through ----
const dispatches = new Map(); // `Owner.field` -> dispatch record
function dispatchOf(S, field) {
  const key = `${S.owner}.${field}`;
  let D = dispatches.get(key);
  if (D) return D;
  const f = S.fields.get(field);
  const line0 = lineAt(S.rec, f.off);
  const char0 = colAt(S.rec, f.off);
  const node = {
    id: `ptr:${S.rec.rel}#${line0}:${char0}`, name: key, detail: `function pointer field ${key}`,
    file: S.rec.base, path: S.rec.rel, line: line0 + 1, external: false,
    dispatch: { field, owner: S.owner },
  };
  D = { key, owner: S.owner, field, S, id: node.id, node, targets: new Map() };
  dispatches.set(key, D);
  return D;
}

// ---- outgoing calls of every definition ----
const SKIP = new Set(['if', 'for', 'while', 'switch', 'return', 'sizeof', 'defined', 'do', 'else', 'case']);
/** True when the identifier at `i` is preceded by `.` or `->`, so it is a member and not a plain call. */
function isMemberAt(code, i) {
  const p = skipBack(code, i - 1);
  return code[p] === '.' || (code[p] === '>' && code[p - 1] === '-');
}
const graph = {};
for (const d of byId.values()) {
  const sitesByCallee = new Map();
  const add = (node, site) => {
    if (!sitesByCallee.has(node.id)) sitesByCallee.set(node.id, { node, sites: [] });
    sitesByCallee.get(node.id).sites.push(site);
  };
  const siteAt = (off, p) => ({
    line: d.lineOf(off), character: off - (d.text.lastIndexOf('\n', off - 1) + 1), path: p, full: fullLabel(p),
  });
  const callRe = /\b([A-Za-z_]\w*)\s*\(/g;
  callRe.lastIndex = d.bodyStart;
  for (let mt; (mt = callRe.exec(d.code)) && mt.index < d.end;) {
    const name = mt[1];
    if (SKIP.has(name) || /^[A-Z0-9_]+$/.test(name) || isMemberAt(d.code, mt.index)) continue;
    const target = nodeOf(resolve(name, d.file), name);
    add(target, siteAt(mt.index, getBranchPath(d.text, d.start, mt.index)));
  }
  // calls through a struct field: only when the receiver type is known
  const mk = d.rec.masked;
  for (const c of findMemberCalls(d.text, d.start, d.end)) {
    const op = opBefore(mk, c.fieldOffset);
    if (op < 0) continue;
    const { start, bad } = chainRange(mk, op);
    if (bad) continue;
    const S = structOf(typeAtRecv(mk, d, start, op));
    if (!S || !S.fields.has(c.field)) continue;
    const D = dispatchOf(S, c.field);
    add(D.node, siteAt(start, getBranchPath(d.text, d.start, start)));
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

// ---- registrations: the functions stored into each dispatch field ----
/** Records that `def` is stored into dispatch D, with one registration. */
function addTarget(D, def, reg) {
  if (!D.targets.has(def.id)) D.targets.set(def.id, { def, regs: [] });
  const t = D.targets.get(def.id);
  if (!t.regs.some((r) => r.path === reg.path && r.line === reg.line)) t.regs.push(reg);
}
for (const rec of recs.values()) {
  // designated initializers and assignments, line by line
  let lineStart = 0;
  const lines = rec.text.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const ln = lines[li];
    const base = lineStart;
    lineStart += ln.length + 1;
    for (const a of parseAssignments(ln)) {
      const def = resolve(a.func, rec.file);
      if (!def) continue;
      const fieldOff = base + a.fieldCol;
      let S, table;
      if (a.kind === 'designated') {
        const tbl = tableDeclBefore(rec.text, fieldOff);
        if (!tbl) continue;
        S = structOf(tbl.type);
        table = tbl.name;
      } else {
        const fd = defAt(rec, fieldOff);
        const op = opBefore(rec.masked, fieldOff);
        if (!fd || op < 0) continue;
        const { start, bad } = chainRange(rec.masked, op);
        if (bad) continue;
        S = structOf(typeAtRecv(rec.masked, fd, start, op));
      }
      if (!S || !S.fields.has(a.field)) continue;
      const D = dispatches.get(`${S.owner}.${a.field}`);
      if (!D) continue;
      addTarget(D, def, { file: rec.base, path: rec.rel, line: li + 1, table, text: ln.trim() });
    }
  }
  // positional tables of the owner type
  for (const D of dispatches.values()) {
    if (!rec.text.includes(D.owner)) continue;
    const order = D.S.order;
    const idx = order.indexOf(D.field);
    if (idx < 0) continue;
    for (const t of positionalInitializers(rec.text, D.owner)) {
      const name = t.entries[idx];
      if (!name || !isFunctionName(name)) continue;
      const def = resolve(name, rec.file);
      if (!def) continue;
      const line = lineAt(rec, t.offsets[idx]);
      addTarget(D, def, { file: rec.base, path: rec.rel, line: line + 1, table: t.table, text: lineTextAt(rec, line).trim() });
    }
  }
}

const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
for (const D of [...dispatches.values()].sort(byKey)) {
  const targets = [...D.targets.values()].sort((a, b) => (a.def.name < b.def.name ? -1 : a.def.name > b.def.name ? 1 : 0));
  graph[D.id] = targets.map((t) => ({ node: nodeOf(t.def), sites: [], label: '', via: 'ptr', registrations: t.regs }));
  for (const t of targets) {
    (callers[t.def.id] ||= []).push({ node: D.node, sites: [], label: '', via: 'ptr', registrations: t.regs });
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
if (dispatches.size) {
  console.log('\nfunction pointer dispatch (owner.field -> targets):');
  for (const D of [...dispatches.values()].sort(byKey)) {
    const targets = graph[D.id].map((t) => t.node.name);
    const from = (callers[D.id] || []).map((c) => c.node.name);
    console.log(`  ${D.key} -> ${targets.join(', ') || '(no target found)'}`);
    console.log(`      called from: ${[...new Set(from)].join(', ') || '(none)'}`);
  }
}
