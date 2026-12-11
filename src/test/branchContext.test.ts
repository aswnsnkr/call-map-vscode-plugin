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
  ['trace', '(always)'],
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

let failed = 0;
for (const [fn, expected] of cases) {
  const got = at(fn);
  const ok = got === expected;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${fn.padEnd(10)} ${got}${ok ? '' : `   (expected: ${expected})`}`);
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
