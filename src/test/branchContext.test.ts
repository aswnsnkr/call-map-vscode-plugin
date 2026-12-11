import * as assert from 'assert';
import { getBranchPath, fullLabel } from '../branchContext';

const src = `
/* sample */
static void handler(int x, int s)
{
    init();                      // always
    if (x > 0) {
        start("if (fake)");      // in if
        if (check(x))            // check() is in a condition
            fast();              // nested braceless if
        slow();
    } else if (x == 0) {
        idle();
    } else {
        stop();
    }
#if DEBUG
    trace();
#endif
    switch (s) {
        case STATE_A:
            onA();
            break;
        case 2: {
            if (s > 1) onTwo();
            break;
        }
        default:
            onDefault();
    }
    for (int i = 0; i < n; i++)
        tick(i);
    do {
        poll();
    } while (busy());
    while (more()) { drain(); }
    after();
}
`;

function at(name: string): string {
  const off = src.indexOf(name + '(');
  assert.ok(off >= 0, `${name} not found`);
  return fullLabel(getBranchPath(src, src.indexOf('static'), off));
}

const cases: [string, string][] = [
  ['init', '(always)'],
  ['start', 'if (x > 0)'],
  ['check', 'if (x > 0)  ›  if (check(x))'],
  ['fast', 'if (x > 0)  ›  if (check(x))'],
  ['slow', 'if (x > 0)'],
  ['idle', 'else [not (x > 0)]  ›  if (x == 0)'],
  ['stop', 'else [not (x > 0), not (x == 0)]'],
  // changed: the call sits inside the "#if DEBUG" arm, which is now reported
  ['trace', '#if DEBUG'],
  ['onA', 'switch (s)  ›  case STATE_A'],
  ['onTwo', 'switch (s)  ›  case 2  ›  if (s > 1)'],
  ['onDefault', 'switch (s)  ›  default'],
  ['tick', 'for (int i = 0; i < n; i++)'],
  ['poll', 'do … while'],
  ['busy', 'do … while (busy())'],
  ['more', 'while (more())'],
  ['drain', 'while (more())'],
  ['after', '(always)'],
];

/** Independent snippets: [body, callee, expected fullLabel]. Each body is wrapped in a function. */
const snippets: [string, string, string][] = [
  // 1. dangling else keeps the outer if
  ['if (a) if (b) k1(); else k2();', 'k2', 'if (a)  ›  else [not (b)]'],
  ['if (a) if (b) k1(); else k2();', 'k1', 'if (a)  ›  if (b)'],
  // 2-3. braceless loop bodies keep the loop around an else
  ['for (i = 0; i < n; i++) if (a) k1(); else k2();', 'k2', 'for (i = 0; i < n; i++)  ›  else [not (a)]'],
  ['while (x) if (a) k1(); else k2();', 'k2', 'while (x)  ›  else [not (a)]'],
  // 4. braced if/else inside a loop; the call after the if is unconditional
  ['for (i = 0; i < n; i++) if (a) { k1(); } else { k2(); } k3();', 'k2', 'for (i = 0; i < n; i++)  ›  else [not (a)]'],
  ['for (i = 0; i < n; i++) if (a) { k1(); } else { k2(); } k3();', 'k3', '(always)'],
  // 5. braced inner if, braceless else
  ['if (a) if (b) { k1(); } else k2();', 'k2', 'if (a)  ›  else [not (b)]'],
  // 6. empty if body
  ['if (a); else k1();', 'k1', 'else [not (a)]'],
  // 7. stacked case labels
  ['switch (x) { case 1: case 2: k1(); break; default: k2(); }', 'k1', 'switch (x)  ›  case 1 / case 2'],
  ['switch (x) { case 1: case 2: k1(); break; default: k2(); }', 'k2', 'switch (x)  ›  default'],
  // 8. fall-through case label
  ['switch (s) { case 1: k1(); case 2: k2(); break; case 3: k3(); }', 'k2', 'switch (s)  ›  case 2 (falls through from case 1)'],
  ['switch (s) { case 1: k1(); case 2: k2(); break; case 3: k3(); }', 'k3', 'switch (s)  ›  case 3'],
  // 9. long conditions are not truncated
  [
    'if (aaaaaaaaaaaaaaaaaaaa == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb) { k0(); } else if (c == 1) { k1(); } else if (d == 2) { k2(); } else { k3(); }',
    'k3',
    'else [not (aaaaaaaaaaaaaaaaaaaa == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb), not (c == 1), not (d == 2)]',
  ],
  // 10. both arms open a brace; the call is after the group, so only the first arm counts
  ['\n#if X\n  if (a) {\n#else\n  if (b) {\n#endif\n  }\n  k1();\n', 'k1', '(always)'],
  // 11. preprocessor arms: the arm of the call, then the else of the first arm
  ['\n#if A\n  k1();\n#elif B\n  k2();\n#else\n  k3();\n#endif\n  k4();\n', 'k1', '#if A'],
  ['\n#if A\n  k1();\n#elif B\n  k2();\n#else\n  k3();\n#endif\n  k4();\n', 'k2', '#elif B'],
  ['\n#if A\n  k1();\n#elif B\n  k2();\n#else\n  k3();\n#endif\n  k4();\n', 'k3', '#else [not A, not B]'],
  ['\n#if A\n  k1();\n#elif B\n  k2();\n#else\n  k3();\n#endif\n  k4();\n', 'k4', '(always)'],
  // 12. #ifdef with a branch inside
  ['\n#ifdef USE_DMA\n  if (dma) { k1(); }\n#endif\n', 'k1', '#ifdef USE_DMA  ›  if (dma)'],
  // 13. do/while
  ['do { k1(); } while (k2());', 'k1', 'do … while'],
  ['do { k1(); } while (k2());', 'k2', 'do … while (k2())'],
  // 14. two-arm group: the else negates the single #if condition
  ['\n#if A\n  k1();\n#else\n  k2();\n#endif\n', 'k2', '#else [not A]'],
  // 15. #ifndef first arm, then #elif: the else negates "defined X" and "not Y"
  ['\n#ifndef X\n  k1();\n#elif Y\n  k2();\n#else\n  k3();\n#endif\n', 'k3', '#else [defined X, not Y]'],
];

function atSnippet(body: string, name: string): string {
  const code = `void f(void) { ${body} }`;
  const off = code.indexOf(name + '(');
  assert.ok(off >= 0, `${name} not found in snippet`);
  return fullLabel(getBranchPath(code, 0, off));
}

const results: [string, string, string][] = [
  ...cases.map(([fn, expected]): [string, string, string] => [fn, at(fn), expected]),
  ...snippets.map(([body, fn, expected], n): [string, string, string] => [`S${n + 1} ${fn}`, atSnippet(body, fn), expected]),
];

let failed = 0;
for (const [name, got, expected] of results) {
  const ok = got === expected;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(12)} ${got}${ok ? '' : `   (expected: ${expected})`}`);
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
