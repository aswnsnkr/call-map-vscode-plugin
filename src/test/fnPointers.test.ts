import {
  findMemberCalls, parseRegistration, parseAssignments, tableNameBefore, tableDeclBefore,
  positionalInitializers, structFieldOrder, enclosingTypeName, isFunctionName,
} from '../fnPointers';

/** Three structs that each have readFxn, and one table per struct (positional, designated, positional). */
const header = `
/* Storage function tables: config->fxns->readFxn( inside a comment must not count */
typedef struct Flash_Fxns_s {
    int  (*readFxn)(void *cfg, uint32_t addr, uint8_t *buf, size_t n);
    int  (*writeFxn)(void *cfg, uint32_t addr, const uint8_t *buf, size_t n);
    void (*closeFxn)(void *cfg);
} Flash_Fxns;

typedef struct EEPROM_Fxns {
    int (*readFxn)(void *cfg, uint32_t addr, uint8_t *buf, size_t n);
    /* int ignoredField; */
    int (*writeFxn)(void *cfg, uint32_t addr, const uint8_t *buf, size_t n);
} EEPROM_Fxns;

struct Ram_Fxns {
    int (*readFxn)(void *cfg, uint32_t addr, uint8_t *buf, size_t n);
    unsigned int count, *ptr;
};

static const Flash_Fxns gFlashFxns[] = {
    { Flash_norRead, Flash_norWrite, NULL },
    { (Flash_read_t)Flash_ospiRead, &Flash_ospiWrite, NULL }
};

const EEPROM_Fxns gEepromFxns = {
    .readFxn = Eeprom_read,
    .writeFxn = Eeprom_write,
};

Ram_Fxns gRam = { Ram_read, Ram_write };
`;

const results: [string, boolean, string][] = [];

function check(name: string, got: unknown, expected: unknown) {
  const g = JSON.stringify(got);
  const e = JSON.stringify(expected);
  const ok = g === e;
  results.push([name, ok, ok ? g : `${g}   (expected: ${e})`]);
}

const callsIn = (src: string) => findMemberCalls(src, 0, src.length).map(c => c.field);

// ---- findMemberCalls ----
check('arrow call through a chain', callsIn('cfg->fxns->readFxn(cfg, 1);'), ['readFxn']);
check('dot call', callsIn('x.readFxn(x);'), ['readFxn']);
check('ordinary call is not a member call', callsIn('readFxn(x);'), []);
check('call inside a block comment ignored', callsIn('/* a->readFxn(a) */ int z;'), []);
check('call inside a line comment ignored', callsIn('// b.writeFxn(b)\nint z;'), []);
check('call inside a string ignored', callsIn('puts("cfg->readFxn(");'), []);
check('call inside a preprocessor line ignored', callsIn('#define CALL(p) p->readFxn(p)\nint z;'), []);
check('pointer cast receiver rejected', callsIn('(Flash_Fxns *).readFxn(p);'), []);
check('parenthesised receiver kept', callsIn('((Flash_Fxns *)p)->readFxn(p);'), ['readFxn']);
check('call result receiver kept', callsIn('get_fxns()->readFxn(p);'), ['readFxn']);
check('array element receiver kept', callsIn('tbl[i]->readFxn(p);'), ['readFxn']);
check('digits inside a receiver name kept', callsIn('arr2->readFxn(p);'), ['readFxn']);
check('no member call without a parenthesis', callsIn('x->readFxn = f;'), []);
{
  const src = 'a->readFxn(1); b->readFxn(2);';
  const second = src.indexOf('b->');
  const calls = findMemberCalls(src, second, src.length);
  check('range limits the calls', calls.length, 1);
  check('range: field offset of second call', calls[0].fieldOffset, src.indexOf('readFxn(2'));
}
{
  const src = 'cfg->fxns->readFxn(cfg, 1);';
  const c = findMemberCalls(src, 0, src.length)[0];
  check('field offset points at the name', src.slice(c.fieldOffset, c.fieldOffset + 7), 'readFxn');
  check('call offset is the start of the receiver', c.callOffset, 0);
}

// ---- parseAssignments / parseRegistration ----
check('designated with plain function', parseRegistration('    .readFxn = Flash_norRead,', 'readFxn'),
  { func: 'Flash_norRead', kind: 'designated' });
check('designated with &', parseRegistration('.readFxn = &Flash_ospiRead,', 'readFxn'),
  { func: 'Flash_ospiRead', kind: 'designated' });
check('designated with cast', parseRegistration('.readFxn = (Flash_read_t)Flash_ospiRead,', 'readFxn'),
  { func: 'Flash_ospiRead', kind: 'designated' });
check('arrow assignment', parseRegistration('cfg->readFxn = Foo;', 'readFxn'), { func: 'Foo', kind: 'assign' });
check('dot assignment', parseRegistration('gRam.readFxn = Ram_read;', 'readFxn'), { func: 'Ram_read', kind: 'assign' });
check('NULL is not a registration', parseRegistration('.readFxn = NULL,', 'readFxn'), null);
check('0 is not a registration', parseRegistration('.readFxn = 0,', 'readFxn'), null);
check('comparison is not a registration', parseRegistration('if (x.readFxn == y)', 'readFxn'), null);
check('a call is not a registration', parseRegistration('x.readFxn(x);', 'readFxn'), null);
check('other field is not matched', parseRegistration('.writeFxn = W,', 'readFxn'), null);
check('call on right-hand side rejected', parseRegistration('.readFxn = Foo(1),', 'readFxn'), null);
check('commented-out registration ignored', parseRegistration('// .readFxn = Bad,', 'readFxn'), null);
check('two registrations on one line', parseAssignments('{ .readFxn = A, .writeFxn = B }').map(a => a.func), ['A', 'B']);
check('funcCol points at the function', (() => {
  const line = '    .readFxn = (Flash_read_t)Flash_ospiRead,';
  const a = parseAssignments(line)[0];
  return line.slice(a.funcCol, a.funcCol + a.func.length);
})(), 'Flash_ospiRead');
check('isFunctionName rejects NULL', isFunctionName('NULL'), false);
check('isFunctionName accepts identifiers', isFunctionName('Flash_norRead'), true);

// ---- positionalInitializers ----
{
  const flash = positionalInitializers(header, 'Flash_Fxns');
  check('array of tables gives one result per group', flash.map(t => t.table), ['gFlashFxns', 'gFlashFxns']);
  check('first group entries', flash[0].entries, ['Flash_norRead', 'Flash_norWrite', 'NULL']);
  check('cast and & are stripped', flash[1].entries, ['Flash_ospiRead', 'Flash_ospiWrite', 'NULL']);
  const off = flash[1].offsets[0];
  check('entry offset points at the identifier', header.slice(off, off + 'Flash_ospiRead'.length), 'Flash_ospiRead');
}
check('designated table is skipped', positionalInitializers(header, 'EEPROM_Fxns'), []);
check('positional Ram table', positionalInitializers(header, 'Ram_Fxns').map(t => t.entries), [['Ram_read', 'Ram_write']]);
check('owner type is matched exactly',
  positionalInitializers('Flash_Fxns a[] = {x}; Ram_Fxns b[] = {y};', 'Ram_Fxns').map(t => [t.table, t.entries]),
  [['b', ['y']]]);
check('commented-out entry keeps its slot',
  positionalInitializers('Foo t[] = { a, /* skip */ , c };', 'Foo')[0].entries, ['a', '', 'c']);
check('initializer inside a function is not file scope',
  positionalInitializers('void f(void) { Foo t[] = { a }; }', 'Foo'), []);

// ---- structFieldOrder ----
check('typedef struct order', structFieldOrder(header, 'Flash_Fxns'), ['readFxn', 'writeFxn', 'closeFxn']);
check('comment inside struct ignored', structFieldOrder(header, 'EEPROM_Fxns'), ['readFxn', 'writeFxn']);
check('struct tag form with multiple declarators', structFieldOrder(header, 'Ram_Fxns'), ['readFxn', 'count', 'ptr']);
check('unknown struct', structFieldOrder(header, 'Nope_Fxns'), undefined);

// ---- enclosingTypeName ----
check('owner of a typedef struct field',
  enclosingTypeName(header, header.indexOf('writeFxn', header.indexOf('typedef struct Flash_Fxns_s'))), 'Flash_Fxns');
check('owner of a second typedef struct field',
  enclosingTypeName(header, header.indexOf('writeFxn', header.indexOf('typedef struct EEPROM_Fxns'))), 'EEPROM_Fxns');
check('owner of a struct tag field',
  enclosingTypeName(header, header.indexOf('count,')), 'Ram_Fxns');
check('not inside a struct', enclosingTypeName('void f(void) { int x; }', 20), undefined);

// ---- tableNameBefore / tableDeclBefore ----
check('table name inside a positional entry',
  tableNameBefore(header, header.indexOf('Flash_norRead')), 'gFlashFxns');
check('table name inside a second entry group',
  tableNameBefore(header, header.indexOf('Flash_ospiRead')), 'gFlashFxns');
check('table name inside a designated table',
  tableNameBefore(header, header.indexOf('Eeprom_read')), 'gEepromFxns');
check('table declaration gives its type',
  tableDeclBefore(header, header.indexOf('Ram_read')), { name: 'gRam', type: 'Ram_Fxns' });
check('function body is not a table',
  tableNameBefore('void f(void) { x->readFxn(x); }', 20), undefined);
check('semicolon stops the search',
  tableNameBefore('int t[] = { 1 }; void g(void) { h(); }', 40), undefined);

// ---- type isolation: the same field name in three structs ----
{
  const names = ['Flash_Fxns', 'EEPROM_Fxns', 'Ram_Fxns'].map(o => structFieldOrder(header, o)?.includes('readFxn'));
  check('readFxn exists in all three structs', names, [true, true, true]);
  const fields = ['Flash_Fxns', 'EEPROM_Fxns'].map(o => positionalInitializers(header, o).length);
  check('positional tables stay with their own type', fields, [2, 0]);
}

const failed = results.filter(r => !r[1]);
for (const [name, ok, detail] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(44)} ${detail}`);
}
console.log(failed.length ? `\n${failed.length} failed` : `\nall passed (${results.length} checks)`);
process.exit(failed.length ? 1 : 0);
