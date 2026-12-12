import * as vscode from 'vscode';
import * as path from 'path';
import { getBranchPath, fullLabel, edgeLabel, BranchStep } from './branchContext';

type Mode = 'callees' | 'callers';

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.commands.registerCommand('callMap.show', () => showMap(context, 'callees')),
    vscode.commands.registerCommand('callMap.showCallers', () => showMap(context, 'callers')),
  );
}

export function deactivate() {}

async function showMap(context: vscode.ExtensionContext, mode: Mode) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage('Call Map: open a source file first.');
    return;
  }
  const root = await resolveRootItem(editor);
  if (!root) {
    vscode.window.showWarningMessage(
      'Call Map: no function found at the cursor. Put the cursor in a function, and make sure a ' +
      'language extension with call hierarchy support is installed (for C/C++: Microsoft C/C++ or clangd).'
    );
    return;
  }
  new CallMapPanel(context, root, mode);
}

// ---------- finding the starting function ----------

async function prepare(uri: vscode.Uri, pos: vscode.Position): Promise<vscode.CallHierarchyItem[]> {
  const r = await vscode.commands.executeCommand<vscode.CallHierarchyItem[] | vscode.CallHierarchyItem>(
    'vscode.prepareCallHierarchy', uri, pos);
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

async function resolveRootItem(editor: vscode.TextEditor): Promise<vscode.CallHierarchyItem | undefined> {
  const { document: doc, selection } = editor;
  const atCursor = await prepare(doc.uri, selection.active);
  if (atCursor.length) return atCursor[0];

  // Cursor is inside a function body: find the enclosing function symbol instead.
  const symbols = await vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[]>(
    'vscode.executeDocumentSymbolProvider', doc.uri) ?? [];
  const fn = enclosingFunction(symbols, selection.active);
  if (!fn) return undefined;
  return (await prepare(doc.uri, fn))[0];
}

const FUNCTION_KINDS = new Set([vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Constructor]);

function enclosingFunction(
  symbols: (vscode.DocumentSymbol | vscode.SymbolInformation)[], pos: vscode.Position
): vscode.Position | undefined {
  let best: { range: vscode.Range; at: vscode.Position } | undefined;
  const visit = (list: (vscode.DocumentSymbol | vscode.SymbolInformation)[]) => {
    for (const s of list) {
      const range = 'range' in s ? s.range : s.location.range;
      if (!range.contains(pos)) continue;
      if (FUNCTION_KINDS.has(s.kind) && (!best || best.range.contains(range))) {
        best = { range, at: 'selectionRange' in s ? s.selectionRange.start : range.start };
      }
      if ('children' in s && s.children) visit(s.children);
    }
  };
  visit(symbols);
  return best?.at;
}

// ---------- the panel ----------

interface NodeData {
  id: string;
  name: string;
  detail: string;
  file: string;   // basename
  path: string;   // workspace-relative (inside the workspace) or full path, forward slashes
  line: number;
  external: boolean;
}

interface SiteData {
  line: number;
  character: number;
  path: BranchStep[];
  full: string;
}

const idOf = (item: vscode.CallHierarchyItem) =>
  `${item.uri.toString()}#${item.selectionRange.start.line}:${item.selectionRange.start.character}`;

/** Workspace-relative path for files in the workspace, the full path otherwise; always forward slashes. */
function filePath(uri: vscode.Uri): string {
  const p = vscode.workspace.getWorkspaceFolder(uri) ? vscode.workspace.asRelativePath(uri, false) : uri.fsPath;
  return p.replace(/\\/g, '/');
}

/**
 * Call sites inside one function, as the webview wants them: each site gets its branch
 * path (if/else, loop, switch) relative to the function's start in `doc`.
 */
function buildSites(doc: vscode.TextDocument, fnStart: number, ranges: readonly vscode.Range[]): SiteData[] {
  const text = doc.getText();
  return ranges
    .map(r => {
      const p = getBranchPath(text, fnStart, doc.offsetAt(r.start));
      return { line: r.start.line, character: r.start.character, path: p, full: fullLabel(p) };
    })
    .sort((a, b) => a.line - b.line || a.character - b.character);
}

class CallMapPanel {
  private readonly panel: vscode.WebviewPanel;
  private readonly items = new Map<string, vscode.CallHierarchyItem>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly root: vscode.CallHierarchyItem,
    private readonly mode: Mode,
  ) {
    const media = vscode.Uri.joinPath(context.extensionUri, 'media');
    const modules = vscode.Uri.joinPath(context.extensionUri, 'node_modules');
    const title = mode === 'callers' ? `Callers: ${root.name}` : `Call Map: ${root.name}`;
    this.panel = vscode.window.createWebviewPanel(
      'callMap', title, vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media, modules] }
    );
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage(m => this.onMessage(m), undefined, context.subscriptions);
  }

  private node(item: vscode.CallHierarchyItem): NodeData {
    const id = idOf(item);
    this.items.set(id, item);
    return {
      id,
      name: item.name,
      detail: item.detail ?? '',
      file: path.basename(item.uri.fsPath),
      path: filePath(item.uri),
      line: item.selectionRange.start.line + 1,
      // library / system headers outside the workspace are shown but not expanded
      external: vscode.workspace.workspaceFolders ? !vscode.workspace.getWorkspaceFolder(item.uri) : false,
    };
  }

  private async onMessage(msg: any) {
    try {
      switch (msg.type) {
        case 'ready':
          this.post({ type: 'init', root: this.node(this.root), mode: this.mode });
          break;
        case 'expand':
          await this.expand(msg.id);
          break;
        case 'expandCallers':
          await this.expandCallers(msg.id);
          break;
        case 'open': {
          const item = this.items.get(msg.id);
          if (item) await this.reveal(item.uri, item.selectionRange.start);
          break;
        }
        case 'openSite': {
          const item = this.items.get(msg.callerId);
          if (item) await this.reveal(item.uri, new vscode.Position(msg.line, msg.character));
          break;
        }
        case 'savePng':
          await this.savePng(msg.data);
          break;
      }
    } catch (e: any) {
      const message = String(e?.message ?? e);
      if (msg.type === 'expand') this.post({ type: 'expandError', id: msg.id, message, dir: 'out' });
      else if (msg.type === 'expandCallers') this.post({ type: 'expandError', id: msg.id, message, dir: 'in' });
      else vscode.window.showErrorMessage(`Call Map: ${message}`);
    }
  }

  private async expand(id: string) {
    const item = this.items.get(id);
    if (!item) throw new Error('unknown function');
    const calls = await vscode.commands.executeCommand<vscode.CallHierarchyOutgoingCall[]>(
      'vscode.provideOutgoingCalls', item) ?? [];

    const doc = await vscode.workspace.openTextDocument(item.uri);
    const fnStart = doc.offsetAt(item.range.start);

    const children = calls.map(call => {
      const sites = buildSites(doc, fnStart, call.fromRanges);
      return { node: this.node(call.to), sites, label: edgeLabel(sites.map(s => s.path)) };
    });
    // keep source order: first call site first
    children.sort((a, b) => (a.sites[0]?.line ?? 0) - (b.sites[0]?.line ?? 0));
    this.post({ type: 'expanded', id, children });
  }

  private async expandCallers(id: string) {
    const item = this.items.get(id);
    if (!item) throw new Error('unknown function');
    const incoming = await vscode.commands.executeCommand<vscode.CallHierarchyIncomingCall[]>(
      'vscode.provideIncomingCalls', item) ?? [];

    // Several callers often live in the same file: open each document only once per expansion.
    const docs = new Map<string, Promise<vscode.TextDocument>>();
    const openDoc = (uri: vscode.Uri) => {
      const key = uri.toString();
      if (!docs.has(key)) docs.set(key, Promise.resolve(vscode.workspace.openTextDocument(uri)));
      return docs.get(key)!;
    };

    const callers = await Promise.all(incoming.map(async call => {
      const doc = await openDoc(call.from.uri);
      // the call sites are inside the caller, so its own start is the branch-path origin
      const sites = buildSites(doc, doc.offsetAt(call.from.range.start), call.fromRanges);
      return { node: this.node(call.from), sites, label: edgeLabel(sites.map(s => s.path)) };
    }));
    callers.sort((a, b) => a.node.name.localeCompare(b.node.name));
    this.post({ type: 'callersExpanded', id, callers });
  }

  private async reveal(uri: vscode.Uri, pos: vscode.Position) {
    const editor = await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.One, preserveFocus: false });
    editor.selection = new vscode.Selection(pos, pos);
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  private async savePng(dataUrl: string) {
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(`call-map-${this.root.name}.png`),
      filters: { 'PNG image': ['png'] },
    });
    if (!target) return;
    const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
    await vscode.workspace.fs.writeFile(target, Buffer.from(b64, 'base64'));
    vscode.window.showInformationMessage(`Call Map saved to ${target.fsPath}`);
  }

  private post(msg: unknown) {
    this.panel.webview.postMessage(msg);
  }

  private html(): string {
    const w = this.panel.webview;
    const uri = (...p: string[]) => w.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, ...p));
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; img-src ${w.cspSource} data: blob:; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('media', 'style.css')}">
</head>
<body>
${TOOLBAR}
<script nonce="${nonce}" src="${uri('node_modules', 'dagre', 'dist', 'dagre.min.js')}"></script>
<script nonce="${nonce}" src="${uri('media', 'main.js')}"></script>
</body>
</html>`;
  }
}

/** Shared with test/harness.html (keep in sync). */
const TOOLBAR = `
<div id="toolbar">
  <button id="btn-fit" title="Fit the whole map in view">Fit</button>
  <button id="btn-dir" title="Switch between top-down and left-right">↕ Top-down</button>
  <button id="btn-expand" title="Expand every collapsed function one level">Expand level</button>
  <button id="btn-reset" title="Collapse back to the starting function">Reset</button>
  <span id="group-wrap">
    <button id="btn-group" title="Group by file, and choose which files are shown">Group by file ▾</button>
    <div id="file-menu" hidden>
      <label class="fm-row fm-group"><input type="checkbox" id="fm-group"> Group by file</label>
      <div class="fm-head"><span>Show files</span><button id="file-all" type="button">Select all</button></div>
      <div id="file-list"></div>
    </div>
  </span>
  <button id="btn-png" title="Save the map as a PNG image">Export PNG</button>
  <input id="search" type="search" placeholder="Find function…">
  <span id="status"></span>
</div>
<div id="cy"></div>
<div id="tooltip" hidden></div>
<div id="help">Click a card: show / hide what it calls · Click ↑: show / hide who calls it · Ctrl+click or right-click: go to definition · Hover a line: see its condition · Drag: pan · Wheel: zoom</div>`;
