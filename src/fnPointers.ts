/**
 * Text helpers for calls through function-pointer struct fields, such as
 * `cfg->fxns->readFxn(cfg, ...)` or `gFlash.readFxn(...)`.
 *
 * Pure TypeScript with no `vscode` import, so the unit tests and the mock
 * generator can use them. These helpers only read text. Which struct a field
 * belongs to is decided by the extension from the language server (the
 * definition location of the field), never by the field name alone.
 */

export interface MemberCall {
  /** The field name. */
  field: string;
  /** Offset of the field name (the identifier after -> or .). */
  fieldOffset: number;
  /** Offset where the receiver chain starts, e.g. the `cfg` in `cfg->fxns->readFxn(`. */
  callOffset: number;
}

export interface Assignment {
  field: string;
  func: string;
  kind: 'designated' | 'assign';
  /** Column of the field name on the line. */
  fieldCol: number;
  /** Column of the function identifier on the line. */
  funcCol: number;
}

export interface PositionalTable {
  /** Name of the table variable. */
  table: string;
  /** One entry per top-level initializer; '' for an empty (commented-out) slot. */
  entries: string[];
  /** Absolute offset of each entry's identifier (after & and casts), in the original text. */
  offsets: number[];
}

export interface TableDecl {
  name: string;
  type: string;
}

const KEYWORDS = new Set(['if', 'while', 'for', 'switch', 'return', 'sizeof', 'case', 'do', 'else', 'goto', 'typeof', 'alignof', '_Alignof']);
const NOT_FUNCTIONS = new Set(['NULL', 'nullptr', 'true', 'false', 'sizeof']);
const IDENT = /^[A-Za-z_]\w*$/;
/** A receiver in parentheses that is only a pointer type, e.g. the `(Flash_Fxns *)` in `(Flash_Fxns *).readFxn(`. */
const POINTER_CAST = /^\s*(?:(?:const|volatile|struct|union|enum|unsigned|signed)\s+)*[A-Za-z_]\w*\s*\*[\s*\w]*$/;
/** Text that can be the type of a cast in a positional entry, e.g. (Flash_read_t) or (void (*)(int)). */
const CAST_INNER = /^[\w\s*()\[\],]+$/;
const MEMBER_SRC = '(->|\\.)\\s*([A-Za-z_]\\w*)\\s*\\)?\\s*\\(';
const ASSIGN_SRC =
  '(\\.|->)\\s*([A-Za-z_]\\w*)\\s*=(?!=)\\s*(?:\\([^()]*(?:\\([^()]*\\)[^()]*)*\\)\\s*)?&?\\s*([A-Za-z_]\\w*)';

const isIdentChar = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_]/.test(c);
const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Copy of the text in which comments, string and char literals and preprocessor
 * lines are blanked to spaces. Newlines are kept, so offsets and line numbers do not move.
 */
export function maskCode(text: string): string {
  const n = text.length;
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  let i = 0;
  let lineStart = true;
  while (i < n) {
    const c = text[i];
    if (c === '\n') { lineStart = true; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '#' && lineStart) {
      let j = i;
      while (j < n && text[j] !== '\n') {
        if (text[j] === '\\' && text[j + 1] === '\n') j += 2;
        else if (text[j] === '\\' && text[j + 1] === '\r' && text[j + 2] === '\n') j += 3;
        else j++;
      }
      j = Math.min(j, n);
      blank(i, j);
      i = j;
      continue;
    }
    lineStart = false;
    if (c === '/' && text[i + 1] === '/') {
      let j = i;
      while (j < n && text[j] !== '\n') j++;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2);
      const j = e < 0 ? n : e + 2;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') j = Math.min(n, j + (text[j] === '\\' ? 2 : 1));
      const end = j < n && text[j] === c ? j + 1 : j;
      blank(i, end);
      i = end;
      continue;
    }
    i++;
  }
  return out.join('');
}

function prevNonSpace(m: string, i: number): number {
  while (i >= 0 && isSpace(m[i])) i--;
  return i;
}

function firstNonSpace(m: string, s: number, e: number): number {
  let k = s;
  while (k < e && isSpace(m[k])) k++;
  return k;
}

/** Index of the bracket that matches the closing one at `close`, searching backwards; -1 if none. */
function matchBack(m: string, close: number, open: string, shut: string): number {
  let d = 0;
  for (let k = close; k >= 0; k--) {
    if (m[k] === shut) d++;
    else if (m[k] === open && --d === 0) return k;
  }
  return -1;
}

/** Index of the bracket that matches the opening one at `open`, searching forwards; -1 if none. */
function matchPair(m: string, open: number, o: string, c: string): number {
  let d = 0;
  for (let k = open; k < m.length; k++) {
    if (m[k] === o) d++;
    else if (m[k] === c && --d === 0) return k;
  }
  return -1;
}

function braceDepth(m: string, idx: number): number {
  let d = 0;
  for (let k = 0; k < idx; k++) {
    if (m[k] === '{') d++;
    else if (m[k] === '}') d--;
  }
  return d;
}

/** Start of the identifier chain that ends before the operator at `op`, e.g. `cfg` in `cfg->fxns->`. */
function chainStart(m: string, op: number): number {
  let k = op;
  for (;;) {
    let p = prevNonSpace(m, k - 1);
    if (p < 0 || !isIdentChar(m[p])) break;
    while (p > 0 && isIdentChar(m[p - 1])) p--;
    k = p;
    const q = prevNonSpace(m, k - 1);
    if (q >= 1 && m[q] === '>' && m[q - 1] === '-') { k = q - 1; continue; }
    if (q >= 0 && m[q] === '.') { k = q; continue; }
    break;
  }
  return k;
}

/**
 * Calls of the form `<expr>-><name>(` or `<expr>.<name>(` whose name starts in [start, end).
 * Comments, strings and preprocessor lines are ignored. Ordinary calls `name(` are not included.
 * Receivers that are a parenthesised pointer type, such as `(Flash_Fxns *).readFxn(`, are excluded.
 * Parenthesised expressions, call results (`get()->readFxn(`) and array elements (`tbl[i]->readFxn(`)
 * are kept.
 */
export function findMemberCalls(text: string, start: number, end: number): MemberCall[] {
  const m = maskCode(text);
  const re = new RegExp(MEMBER_SRC, 'g');
  const out: MemberCall[] = [];
  let mt: RegExpExecArray | null;
  while ((mt = re.exec(m)) !== null) {
    const op = mt.index;
    const field = mt[2];
    const nameOff = op + mt[0].indexOf(field, mt[1].length);
    if (nameOff < start) continue;
    if (nameOff >= end) break;
    if (KEYWORDS.has(field)) continue;

    const prev = prevNonSpace(m, op - 1);
    if (prev < 0) continue;
    const pc = m[prev];
    if (pc === ')') {
      const open = matchBack(m, prev, '(', ')');
      if (open < 0) continue;
      const before = prevNonSpace(m, open - 1);
      const callResult = before >= 0 && isIdentChar(m[before]);
      if (!callResult && POINTER_CAST.test(m.slice(open + 1, prev))) continue;
    } else if (isIdentChar(pc) || pc === ']') {
      // a number literal such as 1.x is not a receiver
      let w = prev;
      while (w > 0 && isIdentChar(m[w - 1])) w--;
      if (/[0-9]/.test(m[w])) continue;
    } else {
      continue;
    }
    out.push({ field, fieldOffset: nameOff, callOffset: chainStart(m, op) });
  }
  return out;
}

function isFunctionNameInternal(f: string): boolean {
  return IDENT.test(f) && !NOT_FUNCTIONS.has(f);
}

/** True for an identifier that can name a function (not NULL, true, sizeof and so on). */
export function isFunctionName(f: string): boolean {
  return isFunctionNameInternal(f);
}

/**
 * Every `.name = Func` and `->name = Func;` assignment on one line (also designated
 * initializers `.name = Func,`). Casts and `&` before Func are skipped. NULL, 0 and
 * calls on the right-hand side (`= Func(`) are rejected. Columns are on the given line.
 */
export function parseAssignments(lineText: string): Assignment[] {
  const m = maskCode(lineText);
  const re = new RegExp(ASSIGN_SRC, 'g');
  const out: Assignment[] = [];
  let mt: RegExpExecArray | null;
  while ((mt = re.exec(m)) !== null) {
    const func = mt[3];
    const endOfMatch = mt.index + mt[0].length;
    if (/^\s*(?:[(.[]|->)/.test(m.slice(endOfMatch, endOfMatch + 40))) continue;
    if (!isFunctionNameInternal(func)) continue;
    const fieldCol = mt.index + mt[0].indexOf(mt[2], mt[1].length);
    const funcCol = mt.index + mt[0].lastIndexOf(func);
    const before = m.slice(0, mt.index).trimEnd();
    const kind: Assignment['kind'] = mt[1] === '.' && /(^|[{,])$/.test(before) ? 'designated' : 'assign';
    out.push({ field: mt[2], func, kind, fieldCol, funcCol });
  }
  return out;
}

/** Registration of `field` on one line: the function stored into it, or null. */
export function parseRegistration(lineText: string, field: string): { func: string; kind: 'designated' | 'assign' } | null {
  const a = parseAssignments(lineText).find(x => x.field === field);
  return a ? { func: a.func, kind: a.kind } : null;
}

/**
 * The table variable whose braces enclose `offset`, with its declared type:
 * `static const Flash_Fxns gFlash[] = { ... }` gives { name: 'gFlash', type: 'Flash_Fxns' }.
 * Searches back at most 4000 characters and stops at a `;` at brace depth 0 or at a function body.
 */
export function tableDeclBefore(text: string, offset: number): TableDecl | undefined {
  const from = Math.max(0, offset - 4000);
  const m = maskCode(text.slice(from, offset));
  let depth = 0;
  for (let k = m.length - 1; k >= 0; k--) {
    const c = m[k];
    if (c === '}') depth++;
    else if (c === ';' && depth === 0) return undefined;
    else if (c === '{') {
      if (depth > 0) { depth--; continue; }
      const head = m.slice(0, k);
      const decl = /([A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)*=\s*$/.exec(head);
      if (decl) {
        const type = /([A-Za-z_]\w*)\s*\*?\s*$/.exec(head.slice(0, decl.index));
        return type ? { name: decl[1], type: type[1] } : undefined;
      }
      if (/\)\s*$/.test(head)) return undefined; // a function body or a control block
    }
  }
  return undefined;
}

/** Name of the table variable enclosing `offset` (see tableDeclBefore). */
export function tableNameBefore(text: string, offset: number): string | undefined {
  return tableDeclBefore(text, offset)?.name;
}

function skipWs(m: string, i: number, e: number): number {
  while (i < e && isSpace(m[i])) i++;
  return i;
}

/** One initializer slot [s, e): its text without a leading cast or &, and the offset of that text. */
function entryOf(m: string, s: number, e: number): { text: string; offset: number } {
  let a = skipWs(m, s, e);
  if (m[a] === '(') {
    const c = matchPair(m, a, '(', ')');
    if (c > 0 && c < e && CAST_INNER.test(m.slice(a + 1, c))) a = skipWs(m, c + 1, e);
  }
  while (m[a] === '&') a = skipWs(m, a + 1, e);
  return { text: m.slice(a, e).trim(), offset: a };
}

/** Top-level comma-separated parts of [a, b), as raw ranges. */
function splitTop(m: string, a: number, b: number): { s: number; e: number }[] {
  const parts: { s: number; e: number }[] = [];
  let d = 0;
  let s = a;
  for (let k = a; k < b; k++) {
    const c = m[k];
    if (c === '(' || c === '{' || c === '[') d++;
    else if (c === ')' || c === '}' || c === ']') d--;
    else if (c === ',' && d === 0) { parts.push({ s, e: k }); s = k + 1; }
  }
  parts.push({ s, e: b });
  return parts;
}

/** Entries of a brace list [a, b) (trailing empty slots dropped). Undefined when it uses designators. */
function entriesOf(m: string, a: number, b: number): { entries: string[]; offsets: number[] } | undefined {
  const parts = splitTop(m, a, b);
  while (parts.length && m.slice(parts[parts.length - 1].s, parts[parts.length - 1].e).trim() === '') parts.pop();
  const entries: string[] = [];
  const offsets: number[] = [];
  for (const p of parts) {
    const raw = m.slice(p.s, p.e).trim();
    if (raw.startsWith('.') || raw.startsWith('[')) return undefined;
    const e = entryOf(m, p.s, p.e);
    entries.push(e.text);
    offsets.push(e.offset);
  }
  return { entries, offsets };
}

/**
 * File-scope tables of type `ownerType` with positional (non-designated) initializers:
 * `[static] [const] Owner name[] = { a, b, &c, (Cast)d, NULL };`. An array of tables
 * (`Owner arr[] = { {..}, {..} }`) gives one result per inner group. Tables that use
 * designators (`.x = ...`) are skipped.
 */
export function positionalInitializers(text: string, ownerType: string): PositionalTable[] {
  const m = maskCode(text);
  const re = new RegExp(
    `\\b(?:static\\s+)?(?:const\\s+)?${escapeRe(ownerType)}\\s+\\*?\\s*([A-Za-z_]\\w*)\\s*(?:\\[[^\\]]*\\]\\s*)*=\\s*\\{`,
    'g');
  const out: PositionalTable[] = [];
  let mt: RegExpExecArray | null;
  while ((mt = re.exec(m)) !== null) {
    if (braceDepth(m, mt.index) !== 0) continue;
    const open = mt.index + mt[0].length - 1;
    const close = matchPair(m, open, '{', '}');
    if (close < 0) continue;
    const table = mt[1];

    const parts = splitTop(m, open + 1, close);
    while (parts.length && m.slice(parts[parts.length - 1].s, parts[parts.length - 1].e).trim() === '') parts.pop();
    if (!parts.length) continue;

    const arrayOfTables = parts.every(p => m[firstNonSpace(m, p.s, p.e)] === '{');
    if (arrayOfTables) {
      for (const p of parts) {
        const o = firstNonSpace(m, p.s, p.e);
        const c = matchPair(m, o, '{', '}');
        if (c < 0) continue;
        const e = entriesOf(m, o + 1, c);
        if (e) out.push({ table, ...e });
      }
    } else {
      const e = entriesOf(m, open + 1, close);
      if (e) out.push({ table, ...e });
    }
  }
  return out;
}

/** Field names of a struct body, in declaration order. Function-pointer fields give their name. */
function fieldsOf(body: string): string[] {
  const stmts: string[] = [];
  let depth = 0;
  let s = 0;
  for (let k = 0; k < body.length; k++) {
    const c = body[k];
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ';' && depth === 0) { stmts.push(body.slice(s, k)); s = k + 1; }
  }
  const names: string[] = [];
  for (const raw of stmts) {
    const stmt = raw.trim();
    if (!stmt) continue;
    // a nested struct or union body is skipped; what follows its closing brace is the declarator
    const tail = stmt.includes('}') ? stmt.slice(stmt.lastIndexOf('}') + 1) : stmt;
    const fp = /\(\s*\*\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\)/.exec(tail);
    if (fp) { names.push(fp[1]); continue; }
    if (tail.includes('(')) continue; // a function declaration, not a field
    for (const seg of splitCommas(tail)) {
      const cleaned = seg.replace(/=[\s\S]*$/, '').replace(/:[^:]*$/, '').replace(/\[[^\]]*\]/g, '');
      const id = /([A-Za-z_]\w*)\s*$/.exec(cleaned);
      if (id) names.push(id[1]);
    }
  }
  return names;
}

function splitCommas(s: string): string[] {
  const parts: string[] = [];
  let d = 0;
  let cur = '';
  for (const c of s) {
    if (c === '(' || c === '[' || c === '{') d++;
    else if (c === ')' || c === ']' || c === '}') d--;
    if (c === ',' && d === 0) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  return parts;
}

/**
 * Field names of `ownerType` in declaration order. Handles `typedef struct [tag] { ... } Owner;`,
 * `typedef struct Tag Owner;` with `struct Tag { ... }`, and `struct Owner { ... }`.
 * Returns undefined when no such struct is in the text.
 */
export function structFieldOrder(text: string, ownerType: string): string[] | undefined {
  const m = maskCode(text);
  let mt: RegExpExecArray | null;

  const td = /\btypedef\s+struct\s*([A-Za-z_]\w*)?\s*\{/g;
  while ((mt = td.exec(m)) !== null) {
    const open = mt.index + mt[0].length - 1;
    const close = matchPair(m, open, '{', '}');
    if (close < 0) continue;
    const name = /^\s*\*?\s*([A-Za-z_]\w*)\s*;/.exec(m.slice(close + 1));
    if (name && name[1] === ownerType) return fieldsOf(m.slice(open + 1, close));
  }

  const alias = new RegExp(`\\btypedef\\s+struct\\s+([A-Za-z_]\\w*)\\s+${escapeRe(ownerType)}\\s*;`).exec(m);
  const tag = alias ? alias[1] : ownerType;
  const sd = new RegExp(`\\bstruct\\s+${escapeRe(tag)}\\s*\\{`, 'g');
  while ((mt = sd.exec(m)) !== null) {
    const open = mt.index + mt[0].length - 1;
    const close = matchPair(m, open, '{', '}');
    if (close < 0) continue;
    return fieldsOf(m.slice(open + 1, close));
  }
  return undefined;
}

/**
 * The struct type that owns the field declared at `fieldOffset`: the typedef name after the
 * closing brace if there is one (`} Owner;`), otherwise the `struct` tag. Undefined when the
 * enclosing brace is not a struct.
 */
export function enclosingTypeName(text: string, fieldOffset: number): string | undefined {
  const m = maskCode(text);
  let depth = 0;
  let open = -1;
  for (let k = Math.min(fieldOffset, m.length) - 1; k >= 0; k--) {
    if (m[k] === '}') depth++;
    else if (m[k] === '{') {
      if (depth === 0) { open = k; break; }
      depth--;
    }
  }
  if (open < 0) return undefined;
  const st = /\bstruct\s*([A-Za-z_]\w*)?\s*$/.exec(m.slice(Math.max(0, open - 200), open));
  if (!st) return undefined;
  const close = matchPair(m, open, '{', '}');
  const after = close >= 0 ? /^\s*\*?\s*([A-Za-z_]\w*)\s*;/.exec(m.slice(close + 1, close + 200)) : null;
  return after ? after[1] : st[1];
}
