/**
 * Works out which control-flow branches (if / else / switch-case / loops and
 * preprocessor arms) enclose a call site, for C-like languages (C, C++, Java,
 * C#, JS/TS).
 *
 * It is a lightweight scanner, not a full parser: it skips comments, strings
 * and preprocessor lines, and tracks braces and statement ends. Preprocessor
 * arms that cannot be active together are blanked first, so only one arm is
 * scanned. That is enough to label call-map edges like "if (x > 0)",
 * "switch (s)  ›  case 1" or "#ifdef USE_DMA".
 */

export type StepKind = 'if' | 'else' | 'switch' | 'case' | 'loop' | 'condition' | 'pp';

export interface BranchStep {
  kind: StepKind;
  label: string;
}

interface Frame {
  kind: 'if' | 'else' | 'switch' | 'loop';
  label: string;
  braced: boolean;
  /** Braced: brace depth inside the block. Braceless: depth the statement lives at. */
  depth: number;
  /** switch: the case label shown in paths, e.g. "case 2 (falls through from case 1)". */
  caseLabel?: string;
  /** switch: the case label without any "(falls through ...)" suffix. */
  caseBase?: string;
  /** switch: true right after a case/default label, before any statement in that case. */
  caseOpen?: boolean;
  /** switch: the last direct statement began with break, return, goto or continue. */
  lastJump?: boolean;
  isDo?: boolean;
  /** if-frames: conditions already known false (else-if chains). */
  prior?: string[];
  /** if-frames: this frame's own condition. */
  cond?: string;
}

interface Pending {
  kind: Frame['kind'];
  label: string;
  isDo?: boolean;
  cond?: string;
  /** else: conditions known false. */
  negated?: string[];
  /** if (as part of else-if): conditions already known false. */
  prior?: string[];
}

const MAX_LABEL = 48;
/** Conditions and labels are stored whole; this only guards against absurd lengths. */
const MAX_COND = 10000;
/** Cap for the joined path shown in tooltips. */
const MAX_FULL = 400;
const JUMPS = new Set(['break', 'return', 'goto', 'continue']);

export function clean(s: string, max = MAX_LABEL): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

const isIdentStart = (c: string) => /[A-Za-z_$]/.test(c);
const isIdent = (c: string) => /[A-Za-z0-9_$]/.test(c);

/** Skip whitespace, comments and preprocessor lines starting at i. */
function skipTrivia(text: string, i: number): number {
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }
    if (c === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === '#' && atLineStart(text, i)) {
      // preprocessor directive, honour backslash continuations
      while (i < n && text[i] !== '\n') {
        if (text[i] === '\\' && text[i + 1] === '\n') i++;
        else if (text[i] === '\\' && text[i + 1] === '\r' && text[i + 2] === '\n') i += 2;
        i++;
      }
      continue;
    }
    break;
  }
  return i;
}

function atLineStart(text: string, i: number): boolean {
  for (let j = i - 1; j >= 0; j--) {
    const c = text[j];
    if (c === '\n') return true;
    if (c !== ' ' && c !== '\t') return false;
  }
  return true;
}

/** If text[i] opens a string/char/template literal, return the index after it. */
function skipString(text: string, i: number): number {
  const q = text[i];
  if (q !== '"' && q !== "'" && q !== '`') return i;
  i++;
  while (i < text.length && text[i] !== q) {
    if (text[i] === '\\') i++;
    else if (q !== '`' && text[i] === '\n') break; // unterminated
    i++;
  }
  return i + 1;
}

/** text[i] === '('. Returns [index after matching ')', inner text]. */
function matchParen(text: string, i: number): [number, string] {
  let depth = 0;
  const start = i;
  while (i < text.length) {
    i = skipTrivia(text, i);
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(text, i); continue; }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return [i + 1, text.slice(start + 1, i)];
    }
    i++;
  }
  return [text.length, text.slice(start + 1)];
}

/** Is there the keyword `word` at text[i] (after whitespace, comments and preprocessor lines)? */
function nextWordIs(text: string, i: number, word: string): boolean {
  const j = skipTrivia(text, i);
  return text.startsWith(word, j) && !isIdent(text[j + word.length] ?? '');
}

/** End of the logical line starting at i (backslash continuations joined): index of its '\n' or text end. */
function logicalLineEnd(text: string, i: number): number {
  let j = i;
  while (j < text.length && text[j] !== '\n') {
    if (text[j] === '\\' && text[j + 1] === '\n') j += 2;
    else if (text[j] === '\\' && text[j + 1] === '\r' && text[j + 2] === '\n') j += 3;
    else j++;
  }
  return j;
}

/** One arm of a preprocessor if-group. Its code is text[bodyStart, bodyEnd). */
interface PpArm {
  kind: string; // if | ifdef | ifndef | elif | else
  cond: string;
  start: number; // offset of the directive line
  bodyStart: number;
  bodyEnd: number;
}

interface PpGroup {
  arms: PpArm[];
  /** Offset of the #endif line, or -1 if the group is not closed in the file. */
  endAt: number;
}

let ppCache: { text: string; groups: PpGroup[] } | null = null;

/** All #if / #ifdef / #ifndef groups of the file, nesting resolved by a stack. */
function ppGroups(text: string): PpGroup[] {
  if (ppCache && ppCache.text === text) return ppCache.groups;
  const groups: PpGroup[] = [];
  const open: PpGroup[] = [];
  const re = /^[ \t]*#/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const end = logicalLineEnd(text, start);
    re.lastIndex = end;
    const d = /^[ \t]*#[ \t]*([A-Za-z]+)([\s\S]*)$/.exec(text.slice(start, end).replace(/\\\r?\n/g, ' '));
    if (!d) continue;
    const word = d[1];
    const rest = d[2].replace(/\/\/.*$/, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const cond = clean(rest, MAX_COND);
    if (word === 'if' || word === 'ifdef' || word === 'ifndef') {
      const g: PpGroup = { arms: [{ kind: word, cond, start, bodyStart: end, bodyEnd: -1 }], endAt: -1 };
      open.push(g);
      groups.push(g);
    } else if (word === 'elif' || word === 'else') {
      const g = open[open.length - 1];
      if (!g) continue;
      g.arms[g.arms.length - 1].bodyEnd = start;
      g.arms.push({ kind: word, cond, start, bodyStart: end, bodyEnd: -1 });
    } else if (word === 'endif') {
      const g = open.pop();
      if (!g) continue;
      g.arms[g.arms.length - 1].bodyEnd = start;
      g.endAt = start;
    }
  }
  for (const g of open) g.arms[g.arms.length - 1].bodyEnd = text.length;
  ppCache = { text, groups };
  return groups;
}

/** The label of arm k of a group, e.g. "#if X", "#elif Y", "#else [not X]". */
function ppLabel(g: PpGroup, k: number): string {
  const a = g.arms[k];
  const first = g.arms[0];
  switch (a.kind) {
    case 'if': return clean(`#if ${a.cond}`, MAX_COND);
    case 'ifdef': return clean(`#ifdef ${a.cond}`, MAX_COND);
    case 'ifndef': return clean(`#ifndef ${a.cond}`, MAX_COND);
    case 'elif': return clean(`#elif ${a.cond}`, MAX_COND);
    default: {
      // else: every earlier arm's condition is known false
      const negated = g.arms.slice(0, k).map(arm => (arm.kind === 'ifndef' ? `defined ${arm.cond}` : `not ${arm.cond}`));
      return clean(`#else [${negated.join(', ')}]`, MAX_COND);
    }
  }
}

/**
 * Copy of text[fnStart, callOffset) in which the preprocessor arms that cannot
 * be active at the call are blanked (newlines kept, so offsets and lines do
 * not move). Directive lines are never blanked. Also returns the preprocessor
 * steps of the arms that contain the call, outermost first.
 */
function maskPreprocessor(text: string, fnStart: number, callOffset: number): { masked: string; pp: BranchStep[] } {
  const pp: { start: number; step: BranchStep }[] = [];
  const blanks: [number, number][] = [];
  for (const g of ppGroups(text)) {
    const first = g.arms[0];
    if (first.start >= callOffset) continue;

    let inArm = -1;
    g.arms.forEach((a, k) => { if (a.start <= callOffset && callOffset < a.bodyEnd) inArm = k; });

    let keep: number;
    if (inArm >= 0) {
      // the call is inside this arm: keep it, blank the other arms before the call
      keep = inArm;
      pp.push({ start: first.start, step: { kind: 'pp', label: ppLabel(g, inArm) } });
    } else if (g.endAt >= 0 && g.endAt <= callOffset) {
      // the group ends before the call: keep only its first arm (the one from fnStart on)
      keep = 0;
      g.arms.forEach((a, k) => { if (a.start <= fnStart) keep = k; });
    } else {
      continue;
    }

    g.arms.forEach((a, k) => {
      if (k === keep) return;
      const from = Math.max(a.bodyStart, fnStart);
      const to = Math.min(a.bodyEnd, callOffset);
      if (from < to) blanks.push([from, to]);
    });
  }

  pp.sort((x, y) => x.start - y.start);
  const steps = pp.map(p => p.step);
  if (!blanks.length) return { masked: text, pp: steps };

  const seg = text.slice(fnStart, callOffset).split('');
  for (const [from, to] of blanks) {
    for (let k = from - fnStart; k < to - fnStart; k++) {
      if (seg[k] !== '\n' && seg[k] !== '\r') seg[k] = ' ';
    }
  }
  return { masked: text.slice(0, fnStart) + seg.join('') + text.slice(callOffset), pp: steps };
}

/**
 * @param text       Full document text.
 * @param fnStart    Offset where the calling function starts (its signature).
 * @param callOffset Offset of the call site inside that function.
 * @returns The branches enclosing the call, outermost first. Empty = unconditional.
 */
export function getBranchPath(text: string, fnStart: number, callOffset: number): BranchStep[] {
  const { masked: s, pp } = maskPreprocessor(text, fnStart, callOffset);
  const frames: Frame[] = [];
  /** Bare { } blocks that sit directly in a switch body (their statements count for that switch). */
  const blocks: { depth: number; sw: Frame }[] = [];
  let pending: Pending | null = null;
  let braceDepth = 0;
  let lastIfConds: string[] | null = null; // conditions known false right after an if closes
  let afterDo = false;
  let stmtStart = true; // the next token begins a statement
  let i = fnStart;

  const steps = (): BranchStep[] => {
    const out: BranchStep[] = [...pp];
    for (const f of frames) {
      out.push({ kind: f.kind, label: f.label });
      if (f.kind === 'switch' && f.caseLabel) out.push({ kind: 'case', label: f.caseLabel });
    }
    if (pending) out.push({ kind: pending.kind, label: pending.label });
    return out;
  };

  const onPop = (f: Frame) => {
    if (f.kind === 'if') lastIfConds = [...(f.prior ?? []), f.cond ?? ''];
    if (f.kind === 'loop' && f.isDo) afterDo = true;
  };

  const toFrame = (p: Pending, braced: boolean, depth: number): Frame => {
    return { kind: p.kind, label: p.label, braced, depth, isDo: p.isDo, cond: p.cond, prior: p.prior };
  };

  /** A statement begins: a pending control header without braces gets a braceless frame. */
  const startStatement = () => {
    if (!pending) { lastIfConds = null; return; }
    frames.push(toFrame(pending, false, braceDepth));
    pending = null;
  };

  /** The switch whose direct statements sit at this depth, if any. */
  const ownerAt = (depth: number): Frame | undefined => {
    const b = blocks[blocks.length - 1];
    if (b && b.depth === depth) return b.sw;
    for (let k = frames.length - 1; k >= 0; k--) {
      const f = frames[k];
      if (f.kind === 'switch' && f.braced && f.depth === depth) return f;
    }
    return undefined;
  };

  /** A statement starts; word is its first word ('' if none). Updates the enclosing switch. */
  const onStatement = (word: string) => {
    const sw = ownerAt(braceDepth);
    if (!sw) return;
    sw.caseOpen = false;
    sw.lastJump = JUMPS.has(word);
  };

  /** Pop braceless frames whose statement just ended at the current depth. */
  const popBraceless = (after: number) => {
    while (frames.length) {
      const top = frames[frames.length - 1];
      if (top.braced || top.depth !== braceDepth) break;
      frames.pop();
      onPop(top);
      // "if (a) if (b) x(); else y();": the else belongs to the if that just ended,
      // so the braceless frames around that if (a for, an outer if) stay open
      if (top.kind === 'if' && nextWordIs(s, after, 'else')) break;
    }
  };

  while (i < callOffset) {
    i = skipTrivia(s, i);
    if (i >= callOffset) break;
    const c = s[i];
    const wasAfterDo = afterDo;
    afterDo = false;
    const beginsStmt = stmtStart;
    stmtStart = false;

    if (c === '"' || c === "'" || c === '`') {
      if (beginsStmt) onStatement('');
      startStatement();
      i = skipString(s, i);
      continue;
    }

    if (isIdentStart(c)) {
      let wEnd = i;
      while (wEnd < s.length && isIdent(s[wEnd])) wEnd++;
      const w = s.slice(i, wEnd);
      if (beginsStmt && w !== 'case' && w !== 'default' && w !== 'else') onStatement(w);

      if (w === 'if' || w === 'while' || w === 'for' || w === 'switch') {
        const j = skipTrivia(s, wEnd);
        if (s[j] === '(') {
          const [after, inner] = matchParen(s, j);
          const cond = clean(inner, MAX_COND);
          const header = w === 'for' ? `for (${cond})` : `${w} (${cond})`;
          if (w === 'while' && wasAfterDo) {
            if (callOffset < after) return [...steps(), { kind: 'condition', label: `do … while (${cond})` }];
            i = after;
            continue;
          }
          // the header itself is the body statement of an enclosing pending header
          let prior: string[] | undefined;
          if (pending) {
            const wasElse: boolean = pending.kind === 'else';
            const negated: string[] | undefined = pending.negated;
            frames.push(toFrame(pending, false, braceDepth));
            pending = null;
            if (wasElse && w === 'if') prior = negated;
          }
          lastIfConds = null;
          if (callOffset < after) return [...steps(), { kind: 'condition', label: header }];
          const kind: Pending['kind'] = w === 'if' ? 'if' : w === 'switch' ? 'switch' : 'loop';
          pending = { kind, label: header, cond, prior };
          i = after;
          continue;
        }
        startStatement();
        i = wEnd;
        continue;
      }

      if (w === 'else') {
        // the else pairs with the if that just ended; an else-wrapper left below it is that chain
        while (frames.length) {
          const top = frames[frames.length - 1];
          if (top.braced || top.kind !== 'else' || top.depth !== braceDepth) break;
          frames.pop();
        }
        const negated: string[] = lastIfConds ?? [];
        lastIfConds = null;
        const label: string = negated.length ? `else [not ${negated.map((x: string) => `(${x})`).join(', not ')}]` : 'else';
        pending = { kind: 'else', label: clean(label, MAX_COND), negated };
        i = wEnd;
        continue;
      }

      if (w === 'do') {
        startStatement();
        pending = { kind: 'loop', label: 'do … while', isDo: true };
        i = wEnd;
        continue;
      }

      if (w === 'case' || w === 'default') {
        // read up to the label's ':' (not '::')
        let j = wEnd;
        let depth = 0;
        while (j < s.length) {
          j = skipTrivia(s, j);
          const ch = s[j];
          if (ch === '"' || ch === "'") { j = skipString(s, j); continue; }
          if (ch === '(') depth++;
          else if (ch === ')') depth--;
          else if (ch === ':' && depth === 0 && s[j + 1] !== ':' && s[j - 1] !== ':') break;
          else if (ch === ';' || ch === '{' || ch === '}') { j = -1; break; }
          j++;
        }
        if (j > 0) {
          const label = clean(s.slice(i, j), MAX_COND);
          for (let k = frames.length - 1; k >= 0; k--) {
            const f = frames[k];
            if (f.kind === 'switch' && f.braced && f.depth === braceDepth) {
              if (f.caseLabel === undefined) {
                f.caseLabel = label;
                f.caseBase = label;
              } else if (f.caseOpen) {
                // "case 1: case 2:" with no statement in between: stacked labels
                f.caseLabel = `${f.caseLabel} / ${label}`;
                f.caseBase = `${f.caseBase ?? ''} / ${label}`;
              } else if (!f.lastJump) {
                // the previous case's statements run on into this one
                f.caseLabel = `${label} (falls through from ${f.caseBase ?? ''})`;
                f.caseBase = label;
              } else {
                f.caseLabel = label;
                f.caseBase = label;
              }
              f.caseOpen = true;
              f.lastJump = false;
              frames.length = k + 1; // a new case ends any braceless frames from the previous one
              break;
            }
          }
          lastIfConds = null;
          stmtStart = true;
          i = j + 1;
          continue;
        }
        i = wEnd;
        continue;
      }

      startStatement();
      i = wEnd;
      continue;
    }

    if (c === '{') {
      if (pending) {
        frames.push(toFrame(pending, true, braceDepth + 1));
        pending = null;
      } else {
        lastIfConds = null;
        if (beginsStmt) {
          // a bare block directly in a switch body: its statements count for that switch
          onStatement('');
          const sw = ownerAt(braceDepth);
          if (sw) blocks.push({ depth: braceDepth + 1, sw });
        }
      }
      braceDepth++;
      stmtStart = true;
      i++;
      continue;
    }

    if (c === '}') {
      if (blocks.length && blocks[blocks.length - 1].depth === braceDepth) blocks.pop();
      braceDepth--;
      let closed: Frame | undefined; // the braced frame this brace ends
      while (frames.length) {
        const top = frames[frames.length - 1];
        if (!(top.braced && top.depth > braceDepth)) break;
        frames.pop();
        onPop(top);
        if (!closed) closed = top;
      }
      const keepDo = afterDo;
      const keepIf: string[] | null = lastIfConds;
      // "if (a) { } else": the else belongs to the if just closed, so the braceless frames around it stay open
      if (!(closed !== undefined && closed.kind === 'if' && nextWordIs(s, i + 1, 'else'))) popBraceless(i + 1);
      afterDo = keepDo;
      if (keepIf && !lastIfConds) lastIfConds = keepIf;
      stmtStart = true;
      i++;
      continue;
    }

    if (c === ';') {
      if (pending) {
        // empty body, e.g. "if (x);": the header is an empty statement, so a following else gets its condition
        if (pending.kind === 'if') lastIfConds = [...(pending.prior ?? []), pending.cond ?? ''];
        frames.push(toFrame(pending, false, braceDepth));
        pending = null;
      }
      popBraceless(i + 1);
      stmtStart = true;
      i++;
      continue;
    }

    if (beginsStmt) onStatement('');
    startStatement();
    i++;
  }

  return steps();
}

/** Short label for one call site: its innermost branch, or "" if unconditional. */
export function shortLabel(path: BranchStep[]): string {
  if (!path.length) return '';
  const last = path[path.length - 1];
  if (last.kind === 'case') {
    const sw = path[path.length - 2];
    return clean(`${sw ? sw.label.replace(/^switch /, '') + ': ' : ''}${last.label}`, 40);
  }
  return clean(last.label, 40);
}

export function fullLabel(path: BranchStep[]): string {
  if (!path.length) return '(always)';
  const s = path.map(p => p.label).join('  ›  ');
  return s.length > MAX_FULL ? s.slice(0, MAX_FULL - 1) + '…' : s;
}

/** Compact edge label for all call sites of one callee; the full paths go in the tooltip. */
export function edgeLabel(paths: BranchStep[][]): string {
  const labels = [...new Set(paths.map(p => shortLabel(p) || 'always'))];
  const n = paths.length;
  const count = n > 1 ? `×${n} ` : '';
  if (labels.length === 1) return labels[0] === 'always' ? (n > 1 ? `×${n}` : '') : count + clean(labels[0], 30);
  return `${count}· ${labels.length} branches`;
}
