# AGENTS.md

Guide for AI coding agents and maintainers changing this repository. Read it before editing. It records the design so you do not have to re-derive it. Where this file and the code disagree, the code is right: fix this file in the same change.

Paths are relative to the repository root.

## 1. What this is

Call Map – Branch-Aware Call Graph is a VS Code extension (Marketplace id `aswnsnkr.branch-call-map`, package name `branch-call-map`, version in [package.json](package.json)). It opens a webview panel with an interactive call graph around one function. By default it shows what the function calls (callees). A second command shows who calls it (callers). Call relationships come from the language's call hierarchy provider, through the VS Code commands `vscode.prepareCallHierarchy`, `vscode.provideOutgoingCalls` and `vscode.provideIncomingCalls`. A small scanner, [src/branchContext.ts](src/branchContext.ts), labels each call site with the if / else / switch / loop / `#if` branches that enclose it.

Features:

- **Show Call Map** (`callMap.show`, `Ctrl+Alt+M`; `Cmd+Alt+M` on macOS) draws the callees of the function at the cursor. **Show Callers Map** (`callMap.showCallers`, `Ctrl+Alt+Shift+M`) starts from the callers. Both appear in the editor context menu when `editorTextFocus` is true.
- Click a card to expand or collapse what it calls. Click the ↑ badge on its top edge to show or hide who calls it.
- Hover a line to see the branch condition on it. The tooltip lists every call site with its full branch path. Click a line to jump to the call.
- Cross-file resolution through the language server.
- Group by file (a box per source file), a file menu that shows or hides whole files, layout direction Auto / top-down / left-right, search, Fit, Expand level, Reset, PNG export.
- Ctrl/Cmd+click or right-click a card to open its definition. Hover a card to highlight every path from the start function down to it.
- Liquid-glass UI. Always dark, independent of the VS Code theme.

## 2. Golden rules

Check this list before every change. Do not break any item.

- [ ] **Fully local.** No network code anywhere: no `fetch`, `http`/`https`, WebSocket, CDN script or font, telemetry. The webview CSP is `default-src 'none'`, with scripts allowed by nonce only (`script-src 'nonce-…'`) and styles from `cspSource` plus `'unsafe-inline'`. Do not loosen it.
- [ ] **One runtime dependency: `dagre`.** The webview loads `node_modules/dagre/dist/dagre.min.js` through `localResourceRoots`. Do not add runtime dependencies. [.vscodeignore](.vscodeignore) excludes `node_modules/**` and re-includes only `dagre.min.js`, `dagre/package.json` and `dagre/LICENSE`.
- [ ] **Keep the package small.** Check with `npx vsce ls --tree`. At 0.2.0 it lists 11 entries, about 401 KB uncompressed, of which `dagre.min.js` is 277 KB. Do not ship `src/`, `test/`, `out/test/`, source maps, or anything under `.github/`, `.vscode/` or `.claude/`.
- [ ] **Never commit proprietary source or anything generated from it.** `test/mock-data.js` is git-ignored for this reason: it can contain excerpts of third-party code. Do not put vendor, SDK or product names into code, tests, docs, comments, commit messages or the changelog.
- [ ] **The toolbar exists twice.** The `TOOLBAR` string in [src/extension.ts](src/extension.ts) and the toolbar markup in [test/harness.html](test/harness.html) must stay identical in structure and element ids (section 4.1).
- [ ] **Messages stay in sync.** A message type, field or meaning changed in [media/main.js](media/main.js) needs the matching change in [src/extension.ts](src/extension.ts), in the fake API of [test/harness.html](test/harness.html), and in section 5.
- [ ] **Styles that must appear in PNG export live in `svgStyles()`** in [media/main.js](media/main.js). That function's output is embedded as a `<style>` inside the SVG. [media/style.css](media/style.css) styles only the HTML chrome. Rules placed there do not appear in exported PNGs.
- [ ] **Scanner changes need regression tests**, and `npm test` must pass (section 6.4).
- [ ] **Every release bumps `version` and [CHANGELOG.md](CHANGELOG.md).** Never reuse a version number, and never move or re-create a tag that was already pushed.
- [ ] **No token-based publishing.** Publishing uses Trusted Publishing (OIDC). Do not add a personal access token or a `VSCE_PAT` secret to any workflow (section 7).
- [ ] **Do not edit generated or local files:** `out/`, `node_modules/`, `*.vsix`, `test/mock-data.js`.

## 3. Repository map

| Path | Role |
|---|---|
| [package.json](package.json) | Manifest: `version`, `engines.vscode` (`^1.85.0`), commands, editor menus, keybindings, scripts, the `dagre` dependency. |
| [package-lock.json](package-lock.json) | Locked dependency tree (used by `npm ci` in CI). Its top-level `version` mirrors `package.json`. |
| [tsconfig.json](tsconfig.json) | Compiles `src/` to `out/` (CommonJS, ES2022, `strict`, `rootDir: src`). |
| [src/extension.ts](src/extension.ts) | Extension host: activation, commands, root resolution, `CallMapPanel`, `TOOLBAR`, HTML and CSP. |
| [src/branchContext.ts](src/branchContext.ts) | Branch scanner. Pure TypeScript with no `vscode` import, so the tests and the mock generator can use it. |
| [src/test/branchContext.test.ts](src/test/branchContext.test.ts) | Scanner regression tests. Plain `assert`, prints PASS/FAIL lines, exits with code 1 on failure. |
| [src/fnPointers.ts](src/fnPointers.ts) | Pure text helpers for calls through function-pointer struct fields: member calls, registrations, positional tables, struct field order, owner names. No `vscode` import. |
| [src/test/fnPointers.test.ts](src/test/fnPointers.test.ts) | Unit tests for `fnPointers.ts`. Same PASS/FAIL style as the scanner tests. |
| [media/main.js](media/main.js) | The whole webview: model, layout (dagre), SVG rendering, interaction, legend, search, PNG export. |
| [media/style.css](media/style.css) | Styles for the HTML chrome: aurora background, toolbar, legend, tooltip, help bar. |
| [media/icon.png](media/icon.png) | Marketplace icon (`icon` in `package.json`). |
| [LICENSE](LICENSE) | MIT licence. |
| [README.md](README.md) | User documentation, developer notes and release notes. Also the Marketplace page. |
| [CHANGELOG.md](CHANGELOG.md) | One section per released version, newest first. |
| [test/genMock.js](test/genMock.js) | Browser-preview data generator. Regex-based, so its call detection is not the product's. Resolves function-pointer fields with `out/fnPointers.js` and its own receiver-type tracing (parameters, locals, globals, struct members). Writes `test/mock-data.js`. |
| [test/harness.html](test/harness.html) | Browser page that runs `media/main.js` with a fake `acquireVsCodeApi` over the mock data. |
| `test/mock-data.js` | Generated and git-ignored. Never commit it. |
| [.vscode/launch.json](.vscode/launch.json) | "Run Extension" (F5): starts an Extension Development Host after the `npm: compile` task. |
| [.vscode/tasks.json](.vscode/tasks.json) | The `compile` npm task with the `$tsc` problem matcher. |
| [.github/workflows/ci.yml](.github/workflows/ci.yml) | On every push and pull request: `npm ci`, `npm test`, `vsce package`, uploads the `.vsix` as an artifact. Does not publish. |
| [.github/workflows/publish.yml](.github/workflows/publish.yml) | On `v*` tags and manual dispatch: test, package, Marketplace publish (OIDC), optional Open VSX, GitHub Release. |
| [.vscodeignore](.vscodeignore) | What `vsce package` leaves out of the `.vsix`. |
| [.gitignore](.gitignore) | Ignores `node_modules/`, `out/`, `*.vsix` and `test/mock-data.js`. |
| [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md) | This guide, and a one-line stub that imports it for Claude Code. |


## 4. Architecture

```text
editor: command callMap.show | callMap.showCallers
  │
  ▼
showMap()                                              src/extension.ts
  │  resolveRootItem(editor)
  │    vscode.prepareCallHierarchy(uri, cursor)
  │    └─ no result: vscode.executeDocumentSymbolProvider → enclosingFunction → prepare again
  ▼
new CallMapPanel(context, root, mode)                  one panel per command run
  │  the webview loads dagre.min.js and media/main.js (nonce, CSP)
  │
  │  webview → host   ready
  │  host → webview   init { root, mode }
  │
  │  webview → host   expand { id }        ─► vscode.provideOutgoingCalls(item)
  │  host → webview   expanded { id, children }
  │  webview → host   expandCallers { id } ─► vscode.provideIncomingCalls(item)
  │  host → webview   callersExpanded { id, callers }
  │                                            │
  │                                            ▼
  │                    buildSites(doc, fnStart, call.fromRanges)
  │                      └─ getBranchPath(text, fnStart, offset)     src/branchContext.ts
  │                      └─ fullLabel(path), edgeLabel(paths)
  │
  │  webview → host   open | openSite | savePng    (reveal in editor, save dialog)
```

### 4.1 Extension host (`src/extension.ts`)

**Activation and commands.** `activate` registers `callMap.show` (mode `callees`) and `callMap.showCallers` (mode `callers`). `showMap` shows a warning with `showWarningMessage` when there is no active editor or no root function. Otherwise it creates a new `CallMapPanel`. Every command run opens its own panel. Panels are never reused.

**Root resolution.** `resolveRootItem` first calls `vscode.prepareCallHierarchy` at the cursor (`selection.active`). If that returns nothing, because the cursor is inside a body and not on a name, it calls `vscode.executeDocumentSymbolProvider`. `enclosingFunction` then picks the innermost symbol of kind Function, Method or Constructor that contains the cursor. A nested range replaces the current best match. Finally it prepares the call hierarchy at that symbol's `selectionRange.start`.

**`CallMapPanel`.** Created with `ViewColumn.Beside`, `enableScripts: true`, `retainContextWhenHidden: true`, and `localResourceRoots: [media/, node_modules/]`.

- `items: Map<string, vscode.CallHierarchyItem>` is the only way a message id maps back to a language-server item. Ids are added in `node()`. An unknown id throws `unknown function`, which becomes an `expandError`.
- Node id (`idOf`): `` `${item.uri.toString()}#${line}:${character}` `` of `selectionRange.start`, both 0-based. The same name in two files gives two ids.
- `NodeData`, sent to the webview as `node`:

```ts
interface NodeData {
  id: string;        // idOf(item)
  name: string;      // item.name
  detail: string;    // item.detail (signature), '' if none
  file: string;      // basename of item.uri.fsPath
  path: string;      // file path: relative to its workspace folder if inside one, else the full fsPath; forward slashes
  line: number;      // 1-based line of selectionRange.start
  external: boolean; // outside every workspace folder: shown, never expanded
}
```

`external` is always false when no workspace folder is open. `path` is built by `filePath(uri)`. It keeps two files with the same basename apart. The webview falls back to `file` when `path` is missing.

- `SiteData`, one call site inside a function:

```ts
interface SiteData {
  line: number;       // 0-based
  character: number;  // 0-based
  path: BranchStep[]; // enclosing branches, outermost first; [] = unconditional
  full: string;       // fullLabel(path)
}
```

**Expanding callees (`expand`).** Calls `vscode.provideOutgoingCalls(item)`, opens the document, and sets `fnStart = doc.offsetAt(item.range.start)`, the start of the whole function including its signature. For each outgoing call it builds sites from `call.fromRanges`, registers `call.to` with `this.node()`, and sets `label = edgeLabel(...)`. Children are sorted by the line of their first site, then `expanded` is posted.

**Expanding callers (`expandCallers`).** Calls `vscode.provideIncomingCalls(item)`. Each caller document is opened once per expansion (cache keyed by URI string). Sites are measured from the caller's own start (`call.from.range.start`), because the call sites lie inside the caller. Callers are sorted by name, then `callersExpanded` is posted.

**Reveal (`open`, `openSite`).** `reveal(uri, pos)` shows the document in `ViewColumn.One` with focus, places the caret at `pos`, and reveals that position in the centre if it is outside the viewport. `open` uses the item's `selectionRange.start`. `openSite` uses `callerId` plus `line` and `character`.

**PNG export (`savePng`).** The webview renders the SVG to a 2x canvas and sends a `data:image/png;base64,` URL. The host shows `showSaveDialog` (default name `call-map-<root name>.png`, filter `PNG image`), strips the data-URL prefix, writes the bytes with `workspace.fs.writeFile`, and shows an information message with the path. A cancelled dialog does nothing.

**Errors.** Errors from `expand` and `expandCallers` are posted as `expandError`, and the card shows `!`. Errors from any other message are shown with `showErrorMessage`.

**HTML and CSP (`html()`).** The nonce is a random base-36 string plus `Date.now()`. The CSP is:

```text
default-src 'none'; img-src {cspSource} data: blob:; style-src {cspSource} 'unsafe-inline'; script-src 'nonce-{nonce}';
```

The two scripts, `dagre.min.js` then `media/main.js`, both carry the nonce. `TOOLBAR` is inserted verbatim into `<body>`, followed by the `#cy` and `#tooltip` elements and the help bar, which all live in the same string.

The element ids that must match in both toolbar copies are: `toolbar`, `btn-fit`, `btn-dir`, `btn-expand`, `btn-reset`, `group-wrap`, `btn-group`, `file-menu`, `fm-group`, `file-all`, `file-list`, `btn-png`, `search`, `status`, `cy`, `tooltip`, `help`. The `legend` element is created by main.js and is not in `TOOLBAR`. The harness adds a `select#pick` for choosing mock roots; it does not exist in the product.

The file menu (`#file-menu`) is a child of `#group-wrap`. While it is open, main.js moves it to `<body>`, because the toolbar's `overflow-x: auto` and its backdrop filter would clip or contain a floating panel. It goes back into `#group-wrap` when it closes.

### 4.2 Branch scanner (`src/branchContext.ts`)

**What it answers.** "Which branches enclose this call?" for C-like code. It is a lightweight scanner, not a parser. It tracks braces, statement ends, a few keywords and literals, and skips comments, strings and preprocessor lines. It knows nothing about types, macros or which functions exist. Ternary operators are not branches.

**Inputs and outputs.** `getBranchPath(text, fnStart, callOffset)` takes the whole document text, the offset where the calling function starts, and the offset of the call. It returns the enclosing steps, outermost first. An empty array means the call is unconditional.

**Public API.**

```ts
export type StepKind = 'if' | 'else' | 'switch' | 'case' | 'loop' | 'condition' | 'pp';
export interface BranchStep { kind: StepKind; label: string; }
export function getBranchPath(text: string, fnStart: number, callOffset: number): BranchStep[];
export function shortLabel(path: BranchStep[]): string;   // innermost step, clipped to 40
export function fullLabel(path: BranchStep[]): string;    // steps joined by "  ›  ", clipped to 400
export function edgeLabel(paths: BranchStep[][]): string; // one label for all sites of an edge
export function clean(s: string, max?: number): string;   // collapse whitespace, clip with "…"
```

**Lexing helpers.**

- `skipTrivia(text, i)` skips spaces, tabs, CR and LF, `//` comments, `/* … */` comments, and a `#` that starts a line (`atLineStart`). Backslash continuations are honoured.
- `skipString` skips `"…"`, `'…'` and `` `…` ``. Template literals may span lines. Plain strings end at a newline if unterminated.
- `matchParen` returns the offset after the matching `)` and the text inside.
- `nextWordIs(text, i, word)` checks for a keyword after trivia. It is the `else` look-ahead.
- `logicalLineEnd` joins backslash-continued directive lines.

**Main loop.** The state is:

| State | Meaning |
|---|---|
| `frames: Frame[]` | Open control constructs: `if`, `else`, `switch`, `loop`. Each is braced or braceless. |
| `pending: Pending \| null` | A header (`if (…)`, `else`, `for`/`while`/`switch (…)`, `do`) whose body has not started. |
| `braceDepth` | Current `{` nesting inside the function. |
| `stmtStart` | The next token begins a statement. |
| `lastIfConds` | Conditions known to be false after the `if` that just closed. Used by the next `else`. |
| `afterDo` | The last closed frame was a `do` body, so a following `while` is its tail. |
| `blocks` | Bare `{ }` blocks directly inside a switch body. Their statements count for that switch. |

The walk stops at `callOffset`. For each token:

- A control keyword followed by `(` creates a pending header. If another header was already pending (as in `else if`, or a braceless body), that one first becomes a frame. If the call lies inside the header's parentheses, the result is the steps so far plus `{kind: 'condition', label: 'if (x)'}`. `for` headers are labelled `for (…)`.
- `else` pops the else-wrappers left at this depth. It then creates a pending `else` labelled `else [not (a), not (b)]` from `lastIfConds`, or plain `else` if there are none.
- `do` creates a pending loop labelled `do … while`. A `while` directly after the closing brace of a do body (`afterDo`) is the tail, labelled `do … while (cond)`.
- `{` turns a pending header into a braced frame at `braceDepth + 1`. Otherwise it may open a bare block inside a switch.
- `}` decrements the depth, pops braced frames deeper than the new depth, then pops braceless frames at this depth. The pop stops early when an `if` just closed and an `else` follows (see dangling else).
- `;` ends a statement. A pending header with an empty body (`if (x);`) becomes a frame first. Then braceless frames at this depth are popped.
- Any other token that starts a statement turns a pending header into a braceless frame at the current depth (`startStatement`).

**The output.** `steps()` returns the preprocessor steps first, then every frame in order. A switch frame is followed by its `case` step when it has one. The pending header comes last if there is one. A pending header can be present because the call token itself has not been consumed yet, so the header is the innermost enclosing construct.

**Braced and braceless frames.** A braced frame closes at its `}`. A braceless frame, as in `if (a) f();`, lives at the brace depth where its statement began and closes at that statement's `;`. `depth` records that brace depth.

**Dangling else.** After a statement ends, `popBraceless` pops braceless frames at the current depth. It stops right after popping an `if` when the next word is `else`. That `else` belongs to the `if` that just ended, so enclosing braceless frames (an outer `if`, a `for`, a `while`) stay open. For example, `if (a) if (b) k1(); else k2();` gives `if (a)  ›  else [not (b)]` for `k2` and `if (a)  ›  if (b)` for `k1`. The same look-ahead applies after a `}`, when `closed.kind === 'if'` and the next word is `else`.

**Else labels and else-if chains.** When an `if` frame is popped, `onPop` stores `lastIfConds = [...prior, cond]`. The next `else` builds `else [not (c1), not (c2), …]` from it. An `if` that directly follows an `else` gets `prior = negated`. Its own label is only `if (cond)`, and the negations accumulate down the chain. A statement that starts with no pending header clears `lastIfConds`. An empty-body `if (a);` sets it as well, so `if (a); else k1();` gives `else [not (a)]`.

**Switch frames.** `switch (e) {` becomes a braced frame of kind `switch`. A `case X:` or `default:` label is read up to its single colon (`::` is skipped). It is stored on the innermost switch frame at the current depth:

- The first label becomes `caseLabel`.
- A label that follows another label with no statement in between (`caseOpen`) is stacked: `case 1 / case 2`.
- A label after a case that did not end in a jump (`lastJump` is false) is a fall-through: `case 2 (falls through from case 1)`.
- Otherwise the label is plain.

`onStatement(word)` runs at each statement start in a switch body. It sets `caseOpen = false` and `lastJump` to whether the word is `break`, `return`, `goto` or `continue`. A new case label cuts `frames` back to the switch, which drops braceless frames from the previous case. A switch branch appears in the path as `{kind: 'switch', label: 'switch (s)'}` followed by `{kind: 'case', label: 'case 2'}`.

**Loop frames.** `for`, `while` and `do` produce `loop` steps labelled with their header text. In `edgeKind` a site counts as a loop site when all of its steps are loops.

**Preprocessor masking (`maskPreprocessor`).** Before the walk, the text from `fnStart` to `callOffset` is copied with some `#if` arms blanked. Blanked characters become spaces, but newlines are kept, so offsets and line numbers do not move. `ppGroups` parses every `#if`, `#ifdef`, `#ifndef`, `#elif`, `#else` and `#endif` line with a stack. The result is cached per text. Each group is handled as follows:

- The call lies in one of the group's arms: keep that arm, blank the others (within `fnStart` to the call), and emit a `pp` step for it.
- The group ends before the call: keep the arm that is in effect at `fnStart`, which is the first arm if the group starts inside the function. Blank the others. Emit no step.
- Otherwise: leave the group alone.

Directive lines are never blanked. `pp` steps are sorted by directive offset, so outer groups come first. Labels come from `ppLabel`:

| Arm | Label |
|---|---|
| `#if X` | `#if X` |
| `#ifdef X` | `#ifdef X` |
| `#ifndef X` | `#ifndef X` |
| `#elif Y` | `#elif Y` |
| `#else` | `#else [not A, not B]`. An earlier `#ifndef X` contributes `defined X` instead of `not X`. |

Example: a call inside `if (dma) { k1(); }` within `#ifdef USE_DMA` gives the path `#ifdef USE_DMA  ›  if (dma)`.

**Label storage and clipping.** Conditions and labels are stored whole, after whitespace is collapsed (`clean(…, MAX_COND)`, a 10000-character guard). Clipping happens only at display time:

| Where | Limit |
|---|---|
| `shortLabel` | 40 characters |
| `edgeLabel` (its label text) | 30 characters |
| `fullLabel` | 400 characters, with `…` |
| Hover pill in the webview (`innermost`) | 70 characters |

`MAX_LABEL` (48) is only the default argument of `clean()`, and no call site uses that default.

**Edge labels (`edgeLabel`).** Let `labels` be the distinct `shortLabel` values of the sites (an empty path counts as `always`), and `n` the number of sites.

- One distinct label: `×n label` when `n > 1`, otherwise `label`. For an always-only edge, the result is `×n` when `n > 1`, and empty when `n = 1`.
- More than one distinct label: `· k branches`.

Note that the webview does not draw this label (section 8).

**Worked example.** Input and output for a snippet in the test file:

```ts
const code = 'void f(void) { if (a) if (b) k1(); else k2(); }';
getBranchPath(code, 0, code.indexOf('k2('));
// [ { kind: 'if',   label: 'if (a)' },
//   { kind: 'else', label: 'else [not (b)]' } ]
fullLabel(...)  // "if (a)  ›  else [not (b)]"
```

### 4.3 Webview (`media/main.js`)

The script is one IIFE. It calls `acquireVsCodeApi()` once and posts `ready` at the end.

**Model.**

- `nodes: Map<id, n>`. Each `n` holds `d` (the `NodeData`), `state`, `inState`, `out` and `in` (sets of edge ids), plus its drawing and layout fields (`el`, `x`, `y`, `w`, `h`, `fs`, `match`).
- `state` for callees: `collapsed` | `loading` | `expanded` | `leaf` | `error`. A card starts as `leaf` if `d.external` is true. An expansion that returns no calls also gives `leaf`.
- `inState` for callers: `collapsed` | `loading` | `expanded` | `none` | `error`.
- File filter. `fileKey(d) = d.path || d.file` identifies a file everywhere (colours, group parents, legend, menu). `hiddenFiles: Set<fileKey>` holds the files the menu hides. `knownFiles` remembers the files seen so far. `hideNewFiles` is set by "Unselect all", so that files which appear later start hidden. `isVisible(n)` is true for the start card, and for every card whose file is not hidden. Hidden cards and the edges touching them are left out of the dagre layout and are given `display: none`. The model is not changed by the filter, so `pruneUnreachable()` still uses all nodes, and re-selecting a file brings its cards back. `hiddenFiles` is reset at `init`.
- `edges: Map<id, e>`. The id is `` `${s}->${t}` ``. Each edge has `sites`, `kind` (`always` | `cond` | `loop`), and `owners: Set<string>`.
- An edge lives as long as it has at least one owner. `'out:' + parentId` is added when a parent's callees are expanded. `'in:' + childId` is added when a child's callers are expanded. One edge can have both.
- `edgeKind(sites)` first classifies each site. A site with no steps is `always`. A site whose steps are all loops is `loop`. Any other site is `cond`. If every site has the same class, the edge takes it. Otherwise it is `always` if any site is `always`, and `cond` if not.
- `removeOwned(owner)` removes the owner from every edge, deletes edges that have no owners left, and runs `pruneUnreachable()`.
- `pruneUnreachable()` walks outwards from `rootId` in both directions. It removes every card it cannot reach. Collapsing a card can therefore remove cards that were reachable only through it. `rootId` is never removed.

**Sizing.** `scaleOf(n)` is 1.5 for the root, `1 + 0.4 × min(1, out.size / 8)` for an expanded card, and 1 otherwise. `measure(n)` sets the font size to `round(12.5 × scale)`. The card width is the larger of the `name()` width (600 weight) and the `file:line` width (10.5 px), plus 34. The height is `14 + 12 + fs × 1.25 + 8`. `boxH(n) = n.h + 16`, which leaves 8 px above and below the card for the two badges. `runDagre` uses `boxH`.

**Layout.** `layout(focus, growFrom)` is the only place that positions cards. It:

1. calls `chooseDir()` and `runDagre(rankDir)`;
2. redraws the file group boxes when grouping is on;
3. moves each card. New cards start at the position of `growFrom` and fade in;
4. redraws the edges with the `moving` class (hidden for 330 ms while they are re-routed);
5. updates the legend and fits the view. If the fit scale is at least 0.6 it fits the whole graph. Otherwise it fits the focus card and its direct neighbours.

`runDagre(dir)` builds `dagre.graphlib.Graph({ compound: groupByFile })` with `rankdir: dir`, `nodesep: 28`, `ranksep: 64`, `edgesep: 16`, `marginx: 30`, `marginy: 40` and `ranker: 'network-simplex'`. Each edge has `minlen: 1`. Only visible cards and the edges between two visible cards go into the graph. With grouping on, each card gets a parent node `file:<fileKey>`.

`layout()` begins with `refreshFileLabels()`. It sets a short name per file (`fileLabel(d)`). That is the basename, or, when several files on the map share a basename, the shortest trailing path that tells them apart (`edma/driver.c`, `udma/driver.c`). The card's top line, the group box, the legend and the menu use it. The full `path` is in the card's tooltip.

`chooseDir()` applies to `dirMode === 'auto'`. It lays out both `TB` and `LR`, computes each one's fit scale `min(W / w, H / h)`, and picks `LR` only if its scale is more than 10% better. Auto therefore runs dagre three times per update (two in `chooseDir`, one in `layout`). A fixed direction runs it once. The direction button cycles `Auto → TB → LR → Auto`.

**Rendering.** The SVG tree is `#viewport` containing `#groups`, `#edges` and `#nodes`, plus the `#pill` condition label. Pan and zoom change only the transform of `#viewport` (`view = {k, x, y}`).

- Each card is `g.node[data-id]`. Its `inner` group is shifted 8 px down. It contains `rect.card` (rounded, `rx` 14), `rect.shine`, `rect.stripe` (a 3 px file-colour bar), `text.top` (`file:line`), `text.name` (`name()`), the callee badge `g.badge` on the bottom edge (`+`, `−`, `…`, `!`), and the caller badge `g.badge.badge-up` on the top edge (`↑`, `−`, `…`, `!`). The caller badge gets the class `can` when it is collapsed.
- Card classes: `cat-root`, `cat-expanded`, `cat-leaf`, `cat-collapsed`, plus `loading`, `error`, `focus` (the card most recently expanded or collapsed, drawn amber), and `match` (search).
- Edges are quadratic curves through dagre's points (`curve`). A transparent 14 px `hit` path receives the pointer. Edge classes are `edge <kind>`, `focus-out` (leaving the focus card), and `cross` (the two cards are in different files).
- Stripe colour: `fileColor(fileKey(d))`. Files take colours from a 10-entry palette in first-seen order, cycling, and keep them for the life of the panel. External cards use `EXTERNAL` (`#9a9a9a`).

**Group by file.** With `groupByFile` on, the dagre graph is compound. Each `file:` parent becomes a rounded `rect.group` with `fileLabel` as its label, stroked in the file colour. In `layout()` there is a special case for a file key named `(external)`. That key comes only from the mock generator. Product external nodes are grouped under their path.

**Group by file menu.** The `#btn-group` button opens `#file-menu` (`openFileMenu`, `closeFileMenu`, `renderFileMenu`). The menu has three parts:

- a checkbox row "Group by file", which is the old toggle (`#fm-group`). The button gets class `on` while it is on;
- a header "Show files" with `#file-all`. It reads "Unselect all" when every file row is ticked, and "Select all" otherwise. "Unselect all" hides every file except the start card's, and files that appear later start hidden too. "Select all" shows every file again and clears that rule;
- one row per file on the map (`fileList(() => true)`): a checkbox, the file colour dot, `fileLabel`, and the number of cards of that file. Rows are sorted by label and show the full path as their `title`. The start card's file row is disabled and always ticked ("Start function, always shown").

Changing a checkbox calls `setFileShown` and then `applyFileFilter()`, which runs `layout()` and updates the status line. The menu closes on a click outside it, on Escape, and on the button. The menu is re-rendered at every `layout()` while it is open. The status line reads `N functions shown · M hidden by file filter` when M is greater than 0. The file filter does not affect `pruneUnreachable()`, `hoverNode()` counts, or the sizes of the start card.

**Interactions.** Clicks are handled on `pointerup` with `elementFromPoint`. A drag of 4 px or more pans and never clicks.

| Input | Target | Result |
|---|---|---|
| Click | Card body | `collapsed` or `error`: post `expand`, state becomes `loading`. `expanded`: collapse callees. `leaf`: post `open`. `loading`: nothing. |
| Click | ↑ badge | `inState` `expanded`: collapse callers. Otherwise post `expandCallers`. |
| Ctrl/Cmd+click | Card | Post `open` (definition). |
| Right-click | Card | Post `open` (definition). No context menu is shown. |
| Click | Edge | Post `openSite` for the edge's first site. |
| Hover | Card | Highlight every card that reaches it through incoming edges, plus its direct callees. Tooltip shows `calls n · called by m` on this map. |
| Hover | Edge | Highlight the edge and both of its cards. Show the condition pill at the nearest point of the line. Tooltip lists each call's line and full path. |
| Drag | Background | Pan. |
| Wheel | Anywhere | Zoom about the pointer. `k` is clamped to 0.08 to 3. |
| Search box | Text | Mark cards whose names contain the text (case-insensitive) as `match`, and fit them. |

Toolbar:

- **Fit** calls `fitTo(graphBox)`.
- **Direction** cycles the layout mode (section 4.3, Layout).
- **Expand level** expands every collapsed card once, in the current mode.
- **Reset** removes every card except the root, collapses the root, and expands it again in the current mode.
- **Group by file** opens the file menu (section 4.3, Group by file menu).
- **Export PNG** posts `savePng`.

**Legend.** `#legend` is an HTML element that `main.js` creates and styles through [media/style.css](media/style.css). It explains the card and line styles and lists the visible files, excluding external ones, with `fileLabel` and the path as a tooltip. A click folds it to its title. It starts open only when `window.innerWidth > 900`.

**PNG export (`exportPng`).** The SVG is cloned. Cards and lines hidden by the file filter are removed from the clone. The clone's size is set to the graph bounds plus 20 px of padding, and the viewport is offset by that padding. Transitions and `moving` classes are removed, and a `#0b0f17` background rectangle is inserted. The clone is drawn onto a canvas at 2x through an `Image` with an SVG data URL. The canvas is posted as `savePng`. The whole visible graph is exported, not just the part in view. HTML chrome (toolbar, legend, tooltip, file menu) is not in the SVG, so it is not exported.

**Search.** Sets `match` on the matching visible cards, re-applies their classes, and fits them with `fitTo(boxOf(hits), 80)`. Hidden cards never match.

### 4.4 Styling

Styles are split by purpose:

| Where | Styles |
|---|---|
| [media/style.css](media/style.css) | HTML only: `html, body` (aurora background), `#toolbar` and its buttons (`#btn-fit` is the primary button, `button.on` marks a toggle), `#search`, `#status`, `#cy`, `#legend` (`.closed`, `.title`, `.sep`, `.head`), `#file-menu` (`.fm-row`, `.fm-group`, `.fm-head`, `#file-list`), `#tooltip`, `#help`. |
| `svgStyles()` in [media/main.js](media/main.js) | Everything drawn in the graph: `.node`, `.card`, `.cat-*`, `.focus`, `.match`, `.error`, `.loading`, badges, `.group`, `.edge` (`.cond` dashed, `.loop` dotted, `.focus-out`, `.hl`), `.dimmed`, `#pill`. It is embedded in the SVG, so PNG export keeps it. |

Gradients (`g-glass`, `g-root`, `g-exp`, `g-focus`, `g-rim`, `g-rim-teal`, `g-rim-amber`) and filters (`glow-teal`, `glow-amber`, `card-shadow`) are created in `<defs>` by JavaScript.

Colour tokens:

| Token | Value | Used for |
|---|---|---|
| Page base | `#0a0e16`, plus three radial glows | HTML background (`style.css`) |
| PNG background | `#0b0f17` | Exported image |
| ACCENT (teal) | `#2ee6c5` | Root and expanded card rims, the collapsed callee badge, expanded edges, the Fit button |
| HL (amber) | `#ffb547` | Focus card, highlighted path, border of the conditional pill |
| Loop pill border | `#2ee6c5` | Border of the pill on loop edges |
| Match | `#ffd84d` | Search matches |
| Error | `#ff5a6e` | Error cards |
| External | `#9a9a9a` | External stripe and group colour |
| Edge | `rgba(255,255,255,0.30)` | Normal edges |
| File palette | `#2ee6c5 #8b7bff #4fb3ff #ff7a8a #b6f05a #ff9f43 #f06bd8 #5ce1e6 #ffd84d #7cf0a0` | File stripes and group boxes |

`#ffd84d` is both a palette entry and the match colour. The SVG and the tooltip use `--vscode-font-family` and `--vscode-editor-font-family`, with fallbacks. The legend swatches use inline `style` attributes, which is why styles allow `'unsafe-inline'`.

### 4.5 Function pointers (`src/fnPointers.ts`, `src/extension.ts`)

**Goal.** Calls through a struct field that holds a function pointer, such as `cfg->fxns->readFxn(cfg, ...)`, are invisible to the language server's call hierarchy. The host adds them, type-aware.

**Setting.** `callMap.functionPointers` (boolean, default `true`). When it is `false`, the host runs exactly the code it ran before 0.4.0. Every new step checks the setting first.

**Identity rule.** A field is identified by its definition: the field name in its struct, found with the language server's document symbols. Name alone is never enough. `Flash_Fxns.readFxn`, `EEPROM_Fxns.readFxn` and `Ram_Fxns.readFxn` are three dispatch nodes. The node id is `ptr:<field uri>#<line0>:<char0>`. Dispatch nodes are kept in `dispatches`, not in `items`.

**Text helpers (`fnPointers.ts`).** They only read text, with comments, strings and preprocessor lines blanked first (`maskCode`):

- `findMemberCalls` finds `<expr>-><name>(` and `<expr>.<name>(`. Casts to a pointer type as receiver are skipped. `fieldOffset` is the name, and `callOffset` is the start of the receiver chain.
- `parseAssignments` / `parseRegistration` read `.f = Func`, `.f = &Func`, `.f = (Cast)Func`, `x->f = Func;`. NULL, 0, comparisons and calls on the right are rejected.
- `tableDeclBefore` / `tableNameBefore` give the table variable (and its type) that encloses an offset.
- `positionalInitializers(text, owner)` reads `Owner name[] = { a, &b, (Cast)c, NULL }` at file scope, one result per inner group of an array of tables. Designated tables are skipped.
- `structFieldOrder(text, owner)` gives the field names in declaration order, including function-pointer fields.
- `enclosingTypeName` gives the owner of a field declaration: the typedef name after `}`, or the `struct` tag.

**Host algorithm (`extension.ts`).**

- **Callees (`expand`, normal function).** After the outgoing calls, `findMemberCalls` runs over the function's range. A call that the server already lists (its `fromRanges` cover the name) is skipped. For each other call, `executeDefinitionProvider` at the name gives the field definition, and `fieldAt` checks that it is a struct field. Calls are grouped per field into dispatch children with normal `sites`.
- **Targets (`expand`, dispatch node).** (a) The references of the field that are assignments give the function (`parseAssignments` at the field's reference, then the definition of the function, then `prepareCallHierarchy`). (b) Positional tables: the index of the field in `structFieldOrder` picks the entry in every table of type owner. The workspace files are scanned once per owner (`findFiles`, then only files that contain the owner name). Targets are deduplicated by item id, with their registrations merged.
- **Callers of a dispatch node.** The references of the field that are followed by `(` and preceded by `->` or `.`. They are grouped by the enclosing function (document symbols). Sites carry branch paths.
- **Callers of a normal function.** The references of the function. An assignment on the same line gives the field (through the definition of the field token). A reference inside a positional table gives the table's type, the entry index, and the field through the struct's own symbols (`fieldPosition`). Each field becomes a dispatch child with `via: 'ptr'`.
- **Language-server calls** go through `ls()`, which has a 15 s timeout. On a timeout or error it gives a fallback value and posts a `status` line, so the panel never hangs.
- **Caches (per panel).** Documents (`docs`), document symbols per uri, field identity per position (`fieldCache`), references per position, struct field order per owner (`structCache`), and positional tables per owner (`positionalCache`). The caches are not invalidated: reopen the map after editing.

**Protocol.** See section 5. Dispatch nodes carry `dispatch: {field, owner}`. Children and callers may carry `via: 'ptr'` and `registrations`. The host sends `status` messages before slow steps.

## 5. Message protocol

Messages are plain objects. The webview sends them with `vscode.postMessage`, and the host sends them with `panel.webview.postMessage`. Each side ignores message types it does not know.

### Webview to extension

| `type` | Fields | Host handling | Result |
|---|---|---|---|
| `ready` | none | `init` is posted | Sent by main.js on load. |
| `expand` | `id: string` | `expand(id)` | Posts `expanded`, or `expandError` with `dir: 'out'`. |
| `expandCallers` | `id: string` | `expandCallers(id)` | Posts `callersExpanded`, or `expandError` with `dir: 'in'`. |
| `open` | `id: string` | Reveals the item's selection start | Sent by Ctrl/Cmd+click and right-click. An unknown id is ignored. |
| `openSite` | `callerId: string`, `line: number`, `character: number` (0-based) | Reveals that position in the caller's document | Sent when an edge is clicked. |
| `savePng` | `data: string` (`data:image/png;base64,…`) | `savePng(data)` | Save dialog, then write. |

### Extension to webview

| `type` | Fields | Webview handling |
|---|---|---|
| `init` | `root: NodeData`, `mode: 'callees' \| 'callers'` | Clears the model, adds the root, lays out, and expands in `mode`. Any value other than `callers` is treated as `callees`. |
| `expanded` | `id: string`, `children: { node: NodeData, sites: SiteData[], label: string }[]` | `onExpanded`: adds the callees and their edges, marks the parent `expanded` (or `leaf` if there are none). |
| `callersExpanded` | `id: string`, `callers: { node: NodeData, sites: SiteData[], label: string }[]` | `onCallersExpanded`: adds the callers, marks the target `expanded` (or `none`). |
| `expandError` | `id: string`, `message: string`, `dir: 'out' \| 'in'` | The card becomes `error` (`inState` when `dir` is `in`), and the status line shows the message. |
| `status` | `text: string` | Shows progress text in the status line (for example `Resolving Flash_Fxns.readFxn…`). The next status replaces it. Sent by the host only, never by the webview. |

`NodeData.dispatch?: { field, owner }` marks a function-pointer dispatch node (its id is `ptr:<uri>#<line0>:<char0>`). A child or caller with `via: 'ptr'` is a possible target (dispatch to function) or a dispatch node that calls a function (function to dispatch). `registrations?: { file, path, line, table?, text }[]` says where the target was stored into the field. `expanded` and `callersExpanded` carry these fields in the same way as normal entries.

`label` is sent with each child and caller, but main.js never reads it (section 8).

## 6. Development workflow

### 6.1 Prerequisites

- Node.js 20 or newer. CI runs the tests on 20, and the publish workflow runs them on 22.
- VS Code 1.85 or newer to run the extension.
- A C or C++ workspace with a language extension that provides call hierarchy (for example clangd), to test real results.

### 6.2 Commands

```bash
npm install          # once, after cloning
npm run compile      # tsc -p ./ → out/
npm run watch        # compile on change
npm test             # compile, then the scanner and function-pointer tests
npm run package      # vsce package → branch-call-map-<version>.vsix (git-ignored)
```

Press F5 in VS Code. The "Run Extension" configuration in [.vscode/launch.json](.vscode/launch.json) runs `npm: compile` and starts an Extension Development Host. In that host, open a source file, put the cursor in a function, and run **Call Map: Show Call Map** from the Command Palette.

### 6.3 Browser preview without VS Code

```bash
npm run compile
node test/genMock.js [--dir <folder>]... [--out <file.js>] <file.c> <rootFunction> [more roots...]
python -m http.server 8765
```

Then open `http://localhost:8765/test/harness.html?root=<relative/path/file.c>%23<Function>&mode=callers` (or `mode=callees`).

- `genMock.js` requires `out/branchContext.js`, so compile first.
- `--dir` can be repeated. Every `.c` and `.h` file under each folder is indexed, so calls can resolve across files. `--out` defaults to `test/mock-data.js`, which is git-ignored. Keep any output inside an ignored location.
- `root` must match a root id exactly. The id is `<path relative to the common folder of the indexed files>#<FunctionName>`, for example `src/foo.c#main`. If it matches no root, `init` is sent with an undefined root and the page's script throws.
- The harness has no CSP. Its fake `acquireVsCodeApi` answers `ready`, `expand` and `expandCallers` from the generated `MOCK` object.

**Mock versus product.** Only `branchContext` and the `fnPointers` text helpers are shared between them. The mock finds the type of a pointer field by tracing the receiver through declarations; the product asks the language server.

| Aspect | Product (`src/extension.ts`) | Mock (`test/genMock.js`, `test/harness.html`) |
|---|---|---|
| Definitions | Language server via `vscode.prepareCallHierarchy` | Regex `defRe` at line start, with brace matching |
| Calls | Language server via `provideOutgoingCalls` and `provideIncomingCalls`. Function pointers, macros and overloads follow its rules. | Regex `\b(\w+)\s*\(`, run on text with comments and strings blanked. Keywords and ALL_CAPS names are skipped. |
| Callee resolution | Language server | Same file first, then the nearest folder |
| Unknown callee | Node with the server's name. `external` is true only outside workspace folders. | Grey `(external)` node |
| Ranges | `call.fromRanges`, `selectionRange` | Regex match offsets |
| Branch labels | `getBranchPath` | `getBranchPath` (same code) |
| Environment | Panel, CSP, nonce, commands | Browser page, no CSP |

So the mock is good for UI work and for checking branch labels on real code. It says nothing reliable about call resolution.

### 6.4 Adding a scanner regression test

Tests are in [src/test/branchContext.test.ts](src/test/branchContext.test.ts). There are two kinds.

1. **Snippets** (the `snippets` array) are `[body, calleeName, expectedFullLabel]`. The body is wrapped as `void f(void) { <body> }`, and the scanner is asked about the first `calleeName(` in it. From the file:

```ts
// 1. dangling else keeps the outer if
['if (a) if (b) k1(); else k2();', 'k2', 'if (a)  ›  else [not (b)]'],
```

Preprocessor snippets start with `\n`, so that the `#if` line begins a line. From the file:

```ts
// 11. preprocessor arms: the arm of the call, then the else of the first arm
['\n#if A\n  k1();\n#elif B\n  k2();\n#else\n  k3();\n#endif\n  k4();\n', 'k2', '#elif B'],
```

2. **Cases** (the `cases` array) are `[functionName, expectedLabel]` against the larger `src` sample at the top of the file. The lookup is `src.indexOf(name + '(')`, so the name must first appear where you mean.

Rules:

- Give each snippet a callee name that no earlier part of the body uses with `(`.
- The callee must be followed directly by `(`.
- Expectations are exact strings. `fullLabel` joins steps with `  ›  `, which is two spaces, the arrow and two spaces.
- Run `npm test`. Each check prints `PASS` or `FAIL`, with `(expected: …)` on failures. The summary is `all passed`, or `N failed` with exit code 1.

The suite has 17 cases and 23 snippets, 40 checks in all, and all of them pass at 0.2.0. Changing an existing expectation changes behaviour. Say so in the commit message and the changelog.

### 6.5 Verification checklist before committing

- [ ] `npm test` ends with `all passed`.
- [ ] Each scanner fix has a snippet that fails without the fix and passes with it.
- [ ] `npm run compile` is clean (strict mode).
- [ ] Message changes are made in `media/main.js`, `src/extension.ts`, the harness fake API, and section 5.
- [ ] The element ids in `TOOLBAR` and `test/harness.html` still match (section 4.1).
- [ ] New graph styles are in `svgStyles()`, not in `style.css`.
- [ ] No network calls, no new dependencies, no CDN.
- [ ] `npx vsce ls --tree` lists only the expected files, with no `test/`, `src/`, `.github/`, `AGENTS.md` or `CLAUDE.md`.
- [ ] `git status` shows no `out/`, no `*.vsix`, and no `test/mock-data.js`.
- [ ] UI changes were tried in the Extension Development Host. The harness is fine for quick checks.
- [ ] For a release: `version` agrees in `package.json` and `package-lock.json`, and CHANGELOG has the new section.

## 7. Release process

### 7.1 How publishing works

- [.github/workflows/publish.yml](.github/workflows/publish.yml) runs on pushes of tags that match `v*`, and on manual dispatch. It has `contents: write` (for the GitHub Release) and `id-token: write` (for OIDC).
- Marketplace publishing uses **Trusted Publishing**. The publisher `aswnsnkr` has a policy with owner `aswnsnkr`, repository `call-map-vscode-plugin`, workflow `publish.yml`, and no environment. The workflow runs `npx vsce publish --oidc --packagePath call-map.vsix`. No token is stored in the repository.
- Steps in order: checkout, Node 22, `npm ci`, `npm test`, `npx vsce package --out call-map.vsix`, Marketplace publish, Open VSX publish, and a GitHub Release with the `.vsix` (only when the ref is a `refs/tags/v…` tag).
- The Open VSX step runs only when the repository secret `OVSX_PAT` is set. It is optional: `npx ovsx publish call-map.vsix -p "$OVSX_PAT"`.
- [.github/workflows/ci.yml](.github/workflows/ci.yml) runs on every push, on all branches, and on every pull request. It runs `npm ci`, `npm test` and `npx vsce package`, then uploads `call-map.vsix` as an artifact. It never publishes.
- Global Azure DevOps personal access tokens are retired. Do not reintroduce PAT-based publishing or a `VSCE_PAT` secret. This is the maintainer's policy and cannot be checked from the repository.

### 7.2 Steps for a release

1. Bump `version` in [package.json](package.json) and in the top level of [package-lock.json](package-lock.json). Never reuse a version that was published or tagged.
2. Add a `## X.Y.Z` section at the top of [CHANGELOG.md](CHANGELOG.md).
3. Run `npm test` and `npm run package` locally.
4. Commit to `main` and push it.
5. Create an annotated tag on that commit and push the tag:

```bash
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin vX.Y.Z
```

6. The Publish workflow tests, packages and publishes. Check the Actions run and the Marketplace listing.

## 8. Known limitations and gotchas

- **Ternaries are not branches.** In `a ? f() : g()`, neither call gets a label.
- **Call detection belongs to the language server.** Function pointers, macros and overloads are reported however the server reports them. The scanner does not expand macros, and a call that is written as a macro may not appear at all.
- **Inactive `#if` arms.** Only the arm that contains the call, or the arm in effect at the function start, is used for structure, and the other arms are blanked. A call that sits in an inactive arm still shows up if the language server reports it.
- **The scanner is textual.** Unusual formatting, unbalanced braces, or braces inside macros can misplace labels. Reproduce such cases as snippets.
- **The language server must index first.** Without call hierarchy the command reports "no function found". For C and C++, configure `compile_commands.json` or the include paths. Otherwise calls into headers can be missing or shown as external.
- **Snapshot semantics.** Items are captured when the panel is created. Branch labels are computed from the document text at expansion time. If the file changes while a map is open, the positions can be stale. Reopen the map after editing.
- **No stale-reply guard.** Messages carry no sequence number. `onExpanded` only checks that the card still exists, so a late `expanded` that arrives after Reset can still attach callees to the root.
- **`label` is not drawn.** `edgeLabel` results are sent in `label`, but main.js never reads them. The line label on screen is the webview's own `innermost()` pill, and the tooltip uses `fullLabel`. For a switch, `shortLabel` gives `(s): case 2` while the pill shows `switch (s): case 2`.
- **Function pointers are struct fields only.** A pointer in a plain variable or a parameter is not followed. Possible targets come from the registrations the server finds and from the positional tables in the workspace. They are not filtered by the build configuration, so a target from an inactive `#if` arm can appear.
- **Positional tables are scanned textually.** Entries are matched by their index in the struct. A `#if` inside a table, or a table with a macro, can shift the index. The scan reads each workspace source file that contains the owner name, once per owner.
- **Function-pointer lookups cost language-server requests.** Each field, reference and symbol lookup is cached per panel, but a large project still needs many requests. Each request is bounded by the 15 s timeout, and a timed-out answer is cached for the panel.
- **External cards are leaves.** Clicking one opens its definition. It cannot be expanded, but its ↑ badge still shows callers.
- **Each command opens a new panel.** Panels are not reused, and the `items` map belongs to one panel. `retainContextWhenHidden` keeps each webview alive, which costs memory.
- **Layout cost.** The maintainer measured dagre at about 30 ms for 50 nodes, 80 ms for 200, 240 ms for 500 and 840 ms for 1000. These numbers were not re-measured for this guide. Auto runs three layouts per update (section 4.3).
- **Glass effects are GPU-heavy.** `backdrop-filter`, the SVG blur and glow filters, and drop shadows can be slow on low-end PCs.
- **File identity is the path.** Cards, colours, group boxes and the file menu are keyed by `fileKey` (`path`). Two files that share a basename are told apart by `fileLabel`. Data without `path` falls back to the basename, so old data still shows the old behaviour.
- **The file menu is moved to `<body>` while open.** Keep that in mind when you change its CSS. Rules that depend on `#toolbar` do not reach it. Style it under `#file-menu`.
- **Harness roots** must match `basename#Function` exactly (section 6.3).
- **CSP styles.** Styles allow `'unsafe-inline'`, because the legend swatches use inline styles. Scripts never do.

## 9. Ideas and roadmap (not implemented)

These are ideas only. None of them exists in the code.

- A lightweight mode for large graphs or low-end PCs: no glass filters, no fades, no Auto layout.
- Filters that hide functions from the map, for example asserts or logging helpers.
- Ternary support in the scanner.
- A minimap for large graphs.
- A settings contribution, for example default direction, default mode, or maximum depth.
- A light theme.

## 10. Glossary

| Term | Meaning |
|---|---|
| callee | A function that another function calls. Expanded by the `+` badge. |
| caller | A function that calls another function. Expanded by the ↑ badge. |
| site | One call expression: its position in the caller plus its branch path. Edges carry their sites. |
| path, step | A path is the ordered list of branches that enclose a site (`BranchStep[]`). A step is `{kind, label}`. |
| frame | A control construct that is open at the call: `if`, `else`, `switch` or `loop`, braced or braceless. |
| pending header | A header (`if (…)`, `else`, `for`, `while`, `switch`, `do`) whose body has not started at the call. |
| owner | What keeps an edge alive: `out:<parent id>` or `in:<child id>`. |
| root | The function the panel started from (`rootId`). Pruning never removes it. |
| mode | `callees` or `callers`. It is the direction the root expands first, and what Expand level and Reset use. |
| card | The on-screen box of one function node. |
| external | A function outside the workspace folders. Shown as a grey leaf that cannot be expanded. |
| fnStart | The offset of the function start, where the scanner begins. |
| file key | A file's identity on the map: its `path`, or its basename for older data (`fileKey`). |
| file filter | The file menu's hiding of whole files. Hidden cards are left out of the layout and not drawn. The model keeps them. |
