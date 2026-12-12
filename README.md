# Call Map – Branch-Aware Call Graph

**See what a function calls, who calls it, and under which conditions, as an interactive graph inside VS Code.**

<a href="https://buymeacoffee.com/aswnsnkr"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="40"></a>

![Call Map in action](images/demo.gif)

## Why Call Map

- **Every branch is visible.** Each call site is labelled with the `if`, `else`, `switch`, loop or `#ifdef` that encloses it, so you see when a call happens, not just that it exists.
- **Explore in both directions.** Expand what a function calls, or backtrack to who calls it, one click per card.
- **Works across files.** Callees and callers are resolved by your language server across the whole workspace.
- **Stays on your machine.** No network requests, no telemetry, and a strict Content Security Policy in the graph view.
- **Light and fast.** One small runtime dependency, a compact package, and a graph that is drawn only when you ask for it.

## Features

**Interactive expansion.** Click a card to expand or collapse what that function calls. Click the **↑** badge on its top edge to show or hide who calls it. A function that is already on the map gets another arrow instead of a duplicate card, so shared callees, cycles and recursion stay visible.

![A call map of a function, with callers and callees expanded](images/hero.png)

**Branch-aware lines.** The line style shows how a call happens:

| Line | Meaning |
|---|---|
| Solid | Always called |
| Dashed | Inside an `if`, `else` or `switch` |
| Dotted | Inside a loop |

Hover a line to see its condition, such as `else [not (a)]` or `switch (s)  ›  case 1 / case 2`, and the full branch path of every call site. Calls inside preprocessor arms show their condition too, for example `#ifdef USE_DMA`. Stacked labels (`case 1 / case 2`) and fall-through labels (`case 2 (falls through from case 1)`) are shown as written.

![Branch condition on hover](images/conditions.png)

**Callers (backtracking).** Use **Show Callers Map** (`Ctrl+Alt+Shift+M`) to start from the callers of a function, or click the **↑** badge on any card to reveal them in place.

![Callers](images/callers.png)

**Cross-file navigation.** `Ctrl+click` (`Cmd+click` on macOS) or right-click a card to open its definition. Click a line to jump to the exact call site. Hover a card to highlight every path from the start function down to it.

**Same names, separate files.** Files with the same name in different folders are told apart. Labels show the folder when needed, and each file keeps its own colour and group.

**Group by file.** Draw a box around each file's functions. A file picker lets you show or hide individual files, with Select all and Unselect all.

**Function pointers.** Calls made through a struct field that holds a function pointer, such as `cfg->fxns->readFxn(cfg, ...)`, are resolved to the functions that are stored in that field. Resolution is type-aware: `Storage_Fxns.readFxn` and `Nvm_Fxns.readFxn` are two different fields, so a storage read pointer only leads to storage implementations. The field appears as a **dispatch node** (for example `Storage_Fxns.readFxn`). Expand it to see the functions stored in it, with the file and line of each registration. Callers work too: Show Callers on a function that is stored in a field lists the dispatch node, and the callers of a dispatch node are the functions that call through that field. The search uses the language server, so the references must be indexed. Turn the feature off with the setting `callMap.functionPointers`.

**Layout and navigation.** Auto, top-down or left-right layout, search by function name, Fit, Expand level, Reset, and PNG export of the whole graph.

**Liquid-glass dark UI.** The graph is always dark, independent of your VS Code theme.

## Quick start

1. **Install** from the Extensions view by searching for "Call Map", or run:
   ```
   code --install-extension aswnsnkr.branch-call-map
   ```
2. **Index your code.** Make sure a language extension that provides call hierarchy is installed and has indexed the project. For C and C++ this is the C/C++ extension or clangd, with `compile_commands.json` or the include paths configured.
3. **Open the map.** Put the cursor inside a function, then right-click and choose **Show Call Map** (`Ctrl+Alt+M`, `Cmd+Alt+M` on macOS). Use **Show Callers Map** (`Ctrl+Alt+Shift+M`) to start from the callers instead.

## How to use

| Action | Where | Result |
|---|---|---|
| Click | Card | Expand or collapse what the function calls |
| Click | **↑** badge on the top edge | Show or hide who calls the function |
| `Ctrl+click` / `Cmd+click`, or right-click | Card | Open the function's definition |
| Hover | Card | Highlight every path from the start function to it |
| Hover | Line | Show its condition and a tooltip with every call site and its full branch path |
| Click | Line | Jump to the call site |
| Drag | Background | Pan |
| Wheel | Anywhere | Zoom about the pointer |
| **Fit** | Toolbar | Fit the whole graph in the panel |
| **Direction** | Toolbar | Cycle Auto, top-down and left-right layout |
| **Expand level** | Toolbar | Expand every collapsed card once |
| **Reset** | Toolbar | Remove all cards except the start function, then expand it again |
| **Group by file** | Toolbar | Turn file boxes on or off, and choose which files to show |
| **Export PNG** | Toolbar | Save the whole graph as a PNG image |
| **Search** | Toolbar | Highlight functions whose names contain the text, and fit them |

## Supported languages

Call Map works with any language whose VS Code extension provides Call Hierarchy. Branch labels are read by a built-in scanner that is tuned for C-like syntax: **C, C++, Java, C#, JavaScript and TypeScript**.

## Requirements

- VS Code 1.85 or newer.
- A language extension that provides Call Hierarchy for your language (for C and C++, the C/C++ extension or clangd), with the project indexed.

## Privacy

- Everything runs locally. The extension makes no network requests and collects no telemetry.
- The graph view has a strict Content Security Policy. It allows only the extension's own scripts and styles.
- Your source code is read only by your local language server and the local branch scanner.

## Limitations

- Ternary operators (`a ? f() : g()`) are not treated as branches.
- Function pointers: only calls through struct fields are resolved. The possible targets are not filtered by the build configuration, so a target from an inactive `#if` arm can be listed. Positional tables are found by scanning the workspace source files.
- Only the preprocessor arm that contains the call is used to read the structure, or the first arm when the call comes after the group. The other arms are ignored for that reading.
- What appears on the map depends on the language server's index. If calls into headers are missing, check the include paths or `compile_commands.json`.

## Support

If Call Map saves you time, you can [buy me a coffee](https://buymeacoffee.com/aswnsnkr). It helps keep the project going.

Found a bug or have an idea? Open an issue at https://github.com/aswnsnkr/call-map-vscode-plugin/issues.

## Development

```
npm install
npm test            # compile + branch-scanner tests
```

Press F5 in VS Code to run the extension in an Extension Development Host. `npm run package` builds a `.vsix`.

The `demo/` folder holds a small, original C project used to produce the screenshots. Open it in a workspace with a call-hierarchy language server to try the map. Start from `Hub_process` in `demo/main.c`.

For the architecture, message protocol, scanner rules and release steps, read [AGENTS.md](AGENTS.md).

### Trying the graph UI without VS Code

```
node test/genMock.js --dir path/to/sources path/to/file.c FunctionA FunctionB ...
python -m http.server 8765
```

Then open http://localhost:8765/test/harness.html. `test/mock-data.js` is generated from your own sources and is git-ignored. Never commit it: it can contain excerpts of third-party code.

## Release

Publishing uses **Marketplace Trusted Publishing** (OIDC), so no personal access token is stored in the repository. The `publish.yml` workflow runs on `v*` tags. To release, bump `version` in `package.json` and `package-lock.json`, add a section to `CHANGELOG.md`, commit, and push a tag such as `vX.Y.Z`. AGENTS.md section 7 has the one-time setup and the full steps.

## License

MIT. See [LICENSE](LICENSE).
