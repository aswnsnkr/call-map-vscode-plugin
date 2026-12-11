# Call Map – Branch-Aware Call Graph

An interactive, branch-aware call map for VS Code.

## Install

- **Marketplace**: search for "Call Map" in the Extensions view once it is published.
- **Manual**: download the `.vsix` from the GitHub Actions artifacts or the Releases page, then run
  "Extensions: Install from VSIX…" from the Command Palette.

## Features

- **Show Call Map** (right-click in a function, or `Ctrl+Alt+M`) opens a layered, top-down call graph of the function's direct callees.
- **Click** a function card to expand what it calls; click again to collapse. A function already on the map gets another arrow
  instead of a duplicate card, so shared callees, cycles and recursion stay visible.
- Cards are sized by importance (start function largest, then functions that call many others) and coloured by state:
  green = start / expanded, blue-grey = click to expand, grey = no further calls or outside the workspace, orange = selected.
- **Cross-file**: callees are resolved by the language server across the whole workspace. Each card shows `file:line` and a
  colour stripe per file (listed in the legend); **Group by file** draws a box around each file's functions.
- Line style shows how the call happens: solid = always, dashed = inside an if/else/switch, dotted = inside a loop.
  **Hover a line** to see its condition on the line and every call site's full branch path; click it to jump to the call.
- Calls inside `#if` / `#ifdef` / `#ifndef` arms show their preprocessor condition (for example `#ifdef USE_DMA`). Stacked
  `case` labels are shown as `case 1 / case 2`, and labels that fall through from the previous case as
  `case 2 (falls through from case 1)`.
- **Callers (backtracking)**: every card has a ↑ badge; click it to show / hide the functions that call it. Use the
  **Show Callers Map** command (`Ctrl+Alt+Shift+M`) to open a panel that starts from the function's callers.
- Hover a card to highlight every call path from the start function down to it.
- **Ctrl+click / right-click** a card to go to its definition. Drag to pan, wheel to zoom.
- Toolbar: Fit, layout direction (Auto picks top-down or left-right to fit the panel), Expand level, Reset, Group by file,
  Export PNG, search.

## Requirements
Callee resolution uses VS Code's call hierarchy, so the language needs an extension that provides it.
For C/C++ use a C/C++ language extension that provides call hierarchy, or clangd, with `compile_commands.json` / include paths set up.
Branch labels use a built-in scanner for C-like languages (C, C++, Java, C#, JS/TS).

## Limitations
- Ternary operators (`a ? f() : g()`) are not treated as branches.
- For preprocessor groups, only the arm that contains the call is used, or the first arm when the call comes after the
  group. The other arms are ignored when reading the structure.

## Privacy
- Everything runs locally. The extension makes no network requests.
- The graph webview has a strict Content Security Policy that only allows the extension's own scripts and styles.
- Source code is read only by your local language server and the local branch scanner.

## Develop
```
npm install
npm test            # compile + branch-scanner tests
```
Press F5 in VS Code to run it in an Extension Development Host. `npm run package` builds a `.vsix`.

### Trying the graph UI without VS Code
```
node test/genMock.js --dir path/to/sources path/to/file.c FunctionA FunctionB ...
python -m http.server 8765
```
then open http://localhost:8765/test/harness.html.

`test/mock-data.js` is generated from your own sources by `test/genMock.js` and is git-ignored. Never commit it:
it can contain excerpts of third-party code.

## Release
Publishing uses **Marketplace Trusted Publishing** (OIDC), so no personal access token is stored in the repository.

One-time setup:
1. Create the publisher `aswnsnkr` at https://marketplace.visualstudio.com/manage.
2. Under that publisher, open **Trusted Publishing** → **Create policy** with:
   - Owner: `aswnsnkr`
   - Repository: `call-map-vscode-plugin`
   - Workflow: `publish.yml`
   - Environment: (leave empty)
3. Optional: add the repository secret `OVSX_PAT` (an Open VSX access token) to also publish to Open VSX.

To release:
1. Bump `version` in `package.json` and add a section to `CHANGELOG.md`.
2. Commit, then push a tag such as `vX.Y.Z`.
3. The `Publish` workflow tests and packages the extension, publishes it to the Marketplace, and attaches the `.vsix`
   to a GitHub Release.
