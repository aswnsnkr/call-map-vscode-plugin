/**
 * Works out which control-flow branches (if / else / switch-case / loops)
 * enclose a call site, for C-like languages (C, C++, Java, C#, JS/TS).
 *
 * It is a lightweight scanner, not a full parser: it skips comments, strings
 * and preprocessor lines, and tracks braces and statement ends. That is
 * enough to label call-map edges like "if (x > 0)" or "switch (s) › case 1".
 */

export type StepKind = 'if' | 'else' | 'switch' | 'case' | 'loop' | 'condition';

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
  caseLabel?: string;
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

/**
 * @param text       Full document text.
 * @param fnStart    Offset where the calling function starts (its signature).
 * @param callOffset Offset of the call site inside that function.
 * @returns The branches enclosing the call, outermost first. Empty = unconditional.
 */
export function getBranchPath(text: string, fnStart: number, callOffset: number): BranchStep[] {
  const frames: Frame[] = [];
  let pending: Pending | null = null;
  let braceDepth = 0;
  let lastIfConds: string[] | null = null; // conditions known false right after an if closes
  let afterDo = false;
  let i = fnStart;

  const steps = (): BranchStep[] => {
    const out: BranchStep[] = [];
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

  /** A statement begins: a pending control header without braces gets a braceless frame. */
  const startStatement = () => {
    if (!pending) { lastIfConds = null; return; }
    frames.push(toFrame(pending, false, braceDepth));
    pending = null;
  };

  const toFrame = (p: Pending, braced: boolean, depth: number): Frame => {
    return { kind: p.kind, label: p.label, braced, depth, isDo: p.isDo, cond: p.cond, prior: p.prior };
  };

  /** Pop braceless frames whose statement just ended at the current depth. */
  const popBraceless = () => {
    while (frames.length) {
      const top = frames[frames.length - 1];
      if (top.braced || top.depth !== braceDepth) break;
      frames.pop();
      onPop(top);
    }
  };

  while (i < callOffset) {
    i = skipTrivia(text, i);
    if (i >= callOffset) break;
    const c = text[i];
    const wasAfterDo = afterDo;
    afterDo = false;

    if (c === '"' || c === "'" || c === '`') { startStatement(); i = skipString(text, i); continue; }

    if (isIdentStart(c)) {
      let wEnd = i;
      while (wEnd < text.length && isIdent(text[wEnd])) wEnd++;
      const w = text.slice(i, wEnd);

      if (w === 'if' || w === 'while' || w === 'for' || w === 'switch') {
        const j = skipTrivia(text, wEnd);
        if (text[j] === '(') {
          const [after, inner] = matchParen(text, j);
          const cond = clean(inner);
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
        const negated = lastIfConds ?? [];
        lastIfConds = null;
        const label = negated.length ? `else [not ${negated.map(x => `(${x})`).join(', not ')}]` : 'else';
        pending = { kind: 'else', label: clean(label, 64), negated };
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
        while (j < text.length) {
          j = skipTrivia(text, j);
          const ch = text[j];
          if (ch === '"' || ch === "'") { j = skipString(text, j); continue; }
          if (ch === '(') depth++;
          else if (ch === ')') depth--;
          else if (ch === ':' && depth === 0 && text[j + 1] !== ':' && text[j - 1] !== ':') break;
          else if (ch === ';' || ch === '{' || ch === '}') { j = -1; break; }
          j++;
        }
        if (j > 0) {
          for (let k = frames.length - 1; k >= 0; k--) {
            const f = frames[k];
            if (f.kind === 'switch' && f.braced && f.depth === braceDepth) {
              f.caseLabel = clean(text.slice(i, j));
              frames.length = k + 1; // a new case ends any braceless frames from the previous one
              break;
            }
          }
          lastIfConds = null;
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
      }
      braceDepth++;
      i++;
      continue;
    }

    if (c === '}') {
      braceDepth--;
      while (frames.length) {
        const top = frames[frames.length - 1];
        if (!(top.braced && top.depth > braceDepth)) break;
        frames.pop();
        onPop(top);
      }
      const keepDo = afterDo;
      const keepIf: string[] | null = lastIfConds;
      popBraceless();
      afterDo = keepDo;
      if (keepIf && !lastIfConds) lastIfConds = keepIf;
      i++;
      continue;
    }

    if (c === ';') {
      if (pending) {
        // empty body, e.g. "if (x);"
        pending = null;
      }
      popBraceless();
      i++;
      continue;
    }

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
  return path.length ? path.map(s => s.label).join('  ›  ') : '(always)';
}

/** Compact edge label for all call sites of one callee; the full paths go in the tooltip. */
export function edgeLabel(paths: BranchStep[][]): string {
  const labels = [...new Set(paths.map(p => shortLabel(p) || 'always'))];
  const n = paths.length;
  const count = n > 1 ? `×${n} ` : '';
  if (labels.length === 1) return labels[0] === 'always' ? (n > 1 ? `×${n}` : '') : count + clean(labels[0], 30);
  return `${count}· ${labels.length} branches`;
}
