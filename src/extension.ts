import * as vscode from 'vscode';
import * as path from 'path';
import { getBranchPath, fullLabel, edgeLabel, BranchStep } from './branchContext';
import {
  findMemberCalls, parseAssignments, isFunctionName, tableNameBefore, tableDeclBefore,
  positionalInitializers, structFieldOrder, enclosingTypeName, PositionalTable,
} from './fnPointers';

type Mode = 'callees' | 'callers';

/** Language-server calls that take longer than this continue without their answer. */
const LS_TIMEOUT_MS = 15000;
const SOURCE_GLOB = '**/*.{c,cc,cpp,h,hpp}';
const EXCLUDE_GLOB = '**/{node_modules,.git,build,out}/**';
const STRUCT_KINDS = new Set([vscode.SymbolKind.Struct, vscode.SymbolKind.Class, vscode.SymbolKind.Interface, vscode.SymbolKind.TypeParameter]);
const FIELD_KINDS = new Set([vscode.SymbolKind.Field, vscode.SymbolKind.Property]);
const ANONYMOUS_NAME = /anonymous|unnamed|^\s*$/i;
const cfgFunctionPointers = () => vscode.workspace.getConfiguration('callMap').get<boolean>('functionPointers', true);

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

type SymbolLike = vscode.DocumentSymbol | vscode.SymbolInformation;

/** The name (selection) range of a symbol, and its full range. */
const symRange = (s: SymbolLike): vscode.Range => ('selectionRange' in s ? s.selectionRange : s.location.range);
const symFull = (s: SymbolLike): vscode.Range => ('range' in s ? s.range : s.location.range);

/** The innermost function-like symbol whose full range contains pos. */
function innermostFunction(list: SymbolLike[], pos: vscode.Position): SymbolLike | undefined {
  let best: SymbolLike | undefined;
  const visit = (l: SymbolLike[]) => {
    for (const s of l) {
      const range = symFull(s);
      if (!range.contains(pos)) continue;
      if (FUNCTION_KINDS.has(s.kind) && (!best || symFull(best).contains(range))) best = s;
      if ('children' in s && s.children) visit(s.children);
    }
  };
  visit(list);
  return best;
}

function enclosingFunction(symbols: SymbolLike[], pos: vscode.Position): vscode.Position | undefined {
  const s = innermostFunction(symbols, pos);
  return s ? symRange(s).start : undefined;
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
  /** Present only on function-pointer dispatch nodes (a struct field that holds a function pointer). */
  dispatch?: { field: string; owner: string };
}

/** A struct field that holds a function pointer, identified by its definition. */
interface FieldInfo {
  id: string;            // ptr:<uri>#<line0>:<char0> of the field name
  uri: vscode.Uri;
  pos: vscode.Position;  // field name position
  field: string;
  owner: string;         // struct type name
}

interface Registration {
  file: string;
  path: string;
  line: number;   // 1-based
  table?: string;
  text: string;
}

/** One child (callee) or caller entry as the webview receives it. */
interface ChildEntry {
  node: NodeData;
  sites: SiteData[];
  label: string;
  via?: 'ptr';
  registrations?: Registration[];
}

interface FieldSym { name: string; owner: string; pos: vscode.Position; range: vscode.Range; }
interface StructInfo { uri: vscode.Uri; fields: string[]; }
interface PositionalFile { uri: vscode.Uri; tables: PositionalTable[]; }

/** Every field of every struct-like symbol in the document, with its owner type. */
function flattenFields(doc: vscode.TextDocument, list: SymbolLike[], parent: SymbolLike | undefined, out: FieldSym[]): FieldSym[] {
  for (const s of list) {
    if (parent && FIELD_KINDS.has(s.kind) && STRUCT_KINDS.has(parent.kind)) {
      const pos = symRange(s).start;
      const owner = ANONYMOUS_NAME.test(parent.name)
        ? (enclosingTypeName(doc.getText(), doc.offsetAt(pos)) ?? '')
        : parent.name;
      out.push({ name: s.name, owner, pos, range: symFull(s) });
    }
    if ('children' in s && s.children) flattenFields(doc, s.children, s, out);
  }
  return out;
}

function firstLocation(r: any): vscode.Location | undefined {
  const first = Array.isArray(r) ? r[0] : r;
  if (!first) return undefined;
  const uri: vscode.Uri | undefined = first.targetUri ?? first.uri;
  const range: vscode.Range | undefined = first.targetSelectionRange ?? first.targetRange ?? first.range;
  return uri && range ? new vscode.Location(uri, range) : undefined;
}

/** The location is the definition of the same field the dispatch node stands for. */
function isSpot(loc: vscode.Location, uri: vscode.Uri, pos: vscode.Position): boolean {
  return loc.uri.toString() === uri.toString() && loc.range.start.line === pos.line && loc.range.start.character === pos.character;
}

/** A registration record for the line holding the function identifier at pos. */
function registrationOf(doc: vscode.TextDocument, pos: vscode.Position, lineText: string, table?: string): Registration {
  return {
    file: path.basename(doc.uri.fsPath),
    path: filePath(doc.uri),
    line: pos.line + 1,
    table: table ?? tableNameBefore(doc.getText(), doc.offsetAt(pos)),
    text: lineText.trim(),
  };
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
  /** Function-pointer dispatch nodes, by their id. Not in `items`. */
  private readonly dispatches = new Map<string, FieldInfo>();
  // per-panel caches for the function-pointer lookups
  private readonly docs = new Map<string, Promise<vscode.TextDocument>>();
  private readonly symbolCache = new Map<string, Promise<SymbolLike[]>>();
  private readonly fieldCache = new Map<string, Promise<FieldInfo | undefined>>();
  private readonly refCache = new Map<string, Promise<vscode.Location[]>>();
  private readonly structCache = new Map<string, Promise<StructInfo | undefined>>();
  private readonly positionalCache = new Map<string, Promise<PositionalFile[]>>();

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
          if (this.dispatches.has(msg.id)) await this.expandDispatch(msg.id);
          else await this.expand(msg.id);
          break;
        case 'expandCallers':
          if (this.dispatches.has(msg.id)) await this.expandDispatchCallers(msg.id);
          else await this.expandCallers(msg.id);
          break;
        case 'open': {
          const item = this.items.get(msg.id);
          if (item) await this.reveal(item.uri, item.selectionRange.start);
          const field = this.dispatches.get(msg.id);
          if (field) await this.reveal(field.uri, field.pos);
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

    const children: ChildEntry[] = calls.map(call => {
      const sites = buildSites(doc, fnStart, call.fromRanges);
      return { node: this.node(call.to), sites, label: edgeLabel(sites.map(s => s.path)) };
    });
    if (cfgFunctionPointers()) children.push(...await this.pointerCallees(item, doc, calls));
    // keep source order: first call site first
    children.sort((a, b) => (a.sites[0]?.line ?? 0) - (b.sites[0]?.line ?? 0));
    this.post({ type: 'expanded', id, children });
  }

  private async expandCallers(id: string) {
    const item = this.items.get(id);
    if (!item) throw new Error('unknown function');
    const incoming = await vscode.commands.executeCommand<vscode.CallHierarchyIncomingCall[]>(
      'vscode.provideIncomingCalls', item) ?? [];

    // Several callers often live in the same file: each document is opened only once (openDoc caches).
    const callers: ChildEntry[] = await Promise.all(incoming.map(async call => {
      const doc = await this.openDoc(call.from.uri);
      // the call sites are inside the caller, so its own start is the branch-path origin
      const sites = buildSites(doc, doc.offsetAt(call.from.range.start), call.fromRanges);
      return { node: this.node(call.from), sites, label: edgeLabel(sites.map(s => s.path)) };
    }));
    if (cfgFunctionPointers()) callers.push(...await this.pointerCallers(item));
    callers.sort((a, b) => a.node.name.localeCompare(b.node.name));
    this.post({ type: 'callersExpanded', id, callers });
  }

  // ---------- function pointers (see AGENTS.md, "Function pointers") ----------

  private status(text: string) {
    this.post({ type: 'status', text });
  }

  /**
   * Runs one language-server request. On error or after LS_TIMEOUT_MS it gives `fallback`
   * (and a status line for the timeout), so a slow server cannot hang the panel.
   */
  private ls<T>(what: string, fallback: T, fn: () => PromiseLike<T> | T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<T>(resolve => {
      timer = setTimeout(() => {
        this.status(`${what} is slow, continuing without it`);
        resolve(fallback);
      }, LS_TIMEOUT_MS);
    });
    const work = Promise.resolve().then(fn).catch(() => fallback);
    return Promise.race([work, slow]).finally(() => clearTimeout(timer));
  }

  private openDoc(uri: vscode.Uri): Promise<vscode.TextDocument> {
    const key = uri.toString();
    let p = this.docs.get(key);
    if (!p) {
      p = Promise.resolve(vscode.workspace.openTextDocument(uri));
      this.docs.set(key, p);
    }
    return p;
  }

  private symbolsOf(uri: vscode.Uri): Promise<SymbolLike[]> {
    const key = uri.toString();
    let p = this.symbolCache.get(key);
    if (!p) {
      p = this.ls<SymbolLike[]>('symbols', [], () =>
        vscode.commands.executeCommand<SymbolLike[]>('vscode.executeDocumentSymbolProvider', uri).then(r => r ?? []));
      this.symbolCache.set(key, p);
    }
    return p;
  }

  private referencesOf(uri: vscode.Uri, pos: vscode.Position): Promise<vscode.Location[]> {
    const key = `${uri.toString()}#${pos.line}:${pos.character}`;
    let p = this.refCache.get(key);
    if (!p) {
      p = this.ls<vscode.Location[]>('references', [], () =>
        vscode.commands.executeCommand<vscode.Location[]>('vscode.executeReferenceProvider', uri, pos).then(r => r ?? []));
      this.refCache.set(key, p);
    }
    return p;
  }

  private async definitionOf(uri: vscode.Uri, pos: vscode.Position): Promise<vscode.Location | undefined> {
    const r = await this.ls<any>('definition', undefined, () =>
      vscode.commands.executeCommand<any>('vscode.executeDefinitionProvider', uri, pos));
    return firstLocation(r);
  }

  /** The function whose definition is at (or near) pos, as a call-hierarchy item. */
  private async resolveFunction(uri: vscode.Uri, pos: vscode.Position): Promise<vscode.CallHierarchyItem | undefined> {
    const def = await this.definitionOf(uri, pos);
    const target = def ?? new vscode.Location(uri, new vscode.Range(pos, pos));
    const items = await this.ls<vscode.CallHierarchyItem[]>('call hierarchy', [], () => prepare(target.uri, target.range.start));
    if (items.length) return items[0];
    const again = await this.ls<vscode.CallHierarchyItem[]>('call hierarchy', [], () => prepare(uri, pos));
    return again[0];
  }

  /** The struct field defined at (or containing) pos, identified by its definition. */
  private fieldAt(uri: vscode.Uri, pos: vscode.Position): Promise<FieldInfo | undefined> {
    const key = `${uri.toString()}#${pos.line}:${pos.character}`;
    let p = this.fieldCache.get(key);
    if (!p) {
      p = this.resolveField(uri, pos);
      this.fieldCache.set(key, p);
    }
    return p;
  }

  private async resolveField(uri: vscode.Uri, pos: vscode.Position): Promise<FieldInfo | undefined> {
    const doc = await this.openDoc(uri);
    const fields = flattenFields(doc, await this.symbolsOf(uri), undefined, []);
    const hit = fields.find(f => f.range.contains(pos));
    if (!hit || !hit.owner) return undefined;
    return {
      id: `ptr:${uri.toString()}#${hit.pos.line}:${hit.pos.character}`,
      uri,
      pos: hit.pos,
      field: hit.name,
      owner: hit.owner,
    };
  }

  private async fieldPosition(uri: vscode.Uri, owner: string, field: string): Promise<vscode.Position | undefined> {
    const doc = await this.openDoc(uri);
    const hit = flattenFields(doc, await this.symbolsOf(uri), undefined, []).find(f => f.name === field && f.owner === owner);
    return hit?.pos;
  }

  /** Node for a dispatch (function-pointer field). Registered so that expand/expandCallers can find it. */
  private dispatchNode(f: FieldInfo): NodeData {
    this.dispatches.set(f.id, f);
    return {
      id: f.id,
      name: `${f.owner}.${f.field}`,
      detail: `function pointer field ${f.owner}.${f.field}`,
      file: path.basename(f.uri.fsPath),
      path: filePath(f.uri),
      line: f.pos.line + 1,
      external: false,
      dispatch: { field: f.field, owner: f.owner },
    };
  }

  /** The struct that declares `owner`: searched in the hint files first, then through the workspace symbols. */
  private structInfo(owner: string, hints: vscode.Uri[]): Promise<StructInfo | undefined> {
    let p = this.structCache.get(owner);
    if (!p) {
      p = this.findStruct(owner, hints);
      this.structCache.set(owner, p);
    }
    return p;
  }

  private async findStruct(owner: string, hints: vscode.Uri[]): Promise<StructInfo | undefined> {
    const candidates: vscode.Uri[] = [...hints];
    const syms = await this.ls<vscode.SymbolInformation[]>('workspace symbols', [], () =>
      vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', owner).then(r => r ?? []));
    for (const s of syms) {
      if (s.name === owner && (s.kind === vscode.SymbolKind.Struct || s.kind === vscode.SymbolKind.Class)) {
        candidates.push(s.location.uri);
      }
    }
    const seen = new Set<string>();
    for (const uri of candidates) {
      if (seen.has(uri.toString())) continue;
      seen.add(uri.toString());
      try {
        const fields = structFieldOrder((await this.openDoc(uri)).getText(), owner);
        if (fields) return { uri, fields };
      } catch { /* unreadable: try the next candidate */ }
    }
    return undefined;
  }

  /** Every file of the workspace that has a positional table of type `owner` (cached per owner). */
  private positionalFiles(owner: string): Promise<PositionalFile[]> {
    let p = this.positionalCache.get(owner);
    if (!p) {
      p = this.scanPositional(owner);
      this.positionalCache.set(owner, p);
    }
    return p;
  }

  private async scanPositional(owner: string): Promise<PositionalFile[]> {
    this.status(`Scanning sources for ${owner} tables…`);
    const uris = await this.ls<vscode.Uri[]>('file search', [], () =>
      vscode.workspace.findFiles(SOURCE_GLOB, EXCLUDE_GLOB, 20000));
    const out: PositionalFile[] = [];
    for (const uri of uris) {
      try {
        const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
        if (!text.includes(owner)) continue;
        const tables = positionalInitializers(text, owner);
        if (tables.length) out.push({ uri, tables });
      } catch { /* unreadable file: skip */ }
    }
    return out;
  }

  /** Calls through function-pointer fields inside `item` that the language server did not resolve. */
  private async pointerCallees(
    item: vscode.CallHierarchyItem, doc: vscode.TextDocument, calls: vscode.CallHierarchyOutgoingCall[],
  ): Promise<ChildEntry[]> {
    try {
      const fnStart = doc.offsetAt(item.range.start);
      const members = findMemberCalls(doc.getText(), fnStart, doc.offsetAt(item.range.end));
      if (!members.length) return [];
      const served: [number, number][] = [];
      for (const c of calls) for (const r of c.fromRanges) served.push([doc.offsetAt(r.start), doc.offsetAt(r.end)]);

      this.status(`Resolving ${members.length} function-pointer call(s)…`);
      const groups = new Map<string, { f: FieldInfo; ranges: vscode.Range[] }>();
      for (const m of members) {
        if (served.some(([a, b]) => m.fieldOffset >= a && m.fieldOffset < b)) continue;
        try {
          const pos = doc.positionAt(m.fieldOffset);
          const def = await this.definitionOf(doc.uri, pos);
          if (!def) continue;
          const f = await this.fieldAt(def.uri, def.range.start);
          if (!f) continue;
          const g = groups.get(f.id) ?? { f, ranges: [] };
          g.ranges.push(new vscode.Range(pos, doc.positionAt(m.fieldOffset + m.field.length)));
          groups.set(f.id, g);
        } catch { /* this call is skipped */ }
      }
      return [...groups.values()].map((g): ChildEntry => {
        const sites = buildSites(doc, fnStart, g.ranges);
        return { node: this.dispatchNode(g.f), sites, label: edgeLabel(sites.map(s => s.path)) };
      });
    } catch (e: any) {
      this.status(`Function pointers skipped: ${String(e?.message ?? e)}`);
      return [];
    }
  }

  /** Possible targets of a dispatch node: explicit registrations first, then positional tables. */
  private async expandDispatch(id: string) {
    const f = this.dispatches.get(id);
    if (!f) throw new Error('unknown function pointer');
    const name = `${f.owner}.${f.field}`;
    this.status(`Resolving ${name}…`);

    const targets = new Map<string, { item: vscode.CallHierarchyItem; regs: Registration[] }>();
    const add = (item: vscode.CallHierarchyItem, reg: Registration) => {
      const key = idOf(item);
      const t = targets.get(key) ?? { item, regs: [] };
      if (!t.regs.some(r => r.path === reg.path && r.line === reg.line)) t.regs.push(reg);
      targets.set(key, t);
    };

    // (a) designated or assignment registrations: the references of the field
    for (const loc of await this.referencesOf(f.uri, f.pos)) {
      if (isSpot(loc, f.uri, f.pos)) continue;
      try {
        const doc = await this.openDoc(loc.uri);
        const line = doc.lineAt(loc.range.start.line).text;
        const a = parseAssignments(line).find(x => x.field === f.field && isFunctionName(x.func));
        if (!a) continue;
        const fnPos = new vscode.Position(loc.range.start.line, a.funcCol);
        const item = await this.resolveFunction(loc.uri, fnPos);
        if (item) add(item, registrationOf(doc, fnPos, line));
      } catch { /* this registration is skipped */ }
    }

    // (b) positional tables: the entry at the field's index in the struct
    try {
      const st = await this.structInfo(f.owner, [f.uri]);
      const index = st ? st.fields.indexOf(f.field) : -1;
      if (index >= 0) {
        for (const pf of await this.positionalFiles(f.owner)) {
          for (const t of pf.tables) {
            const entry = t.entries[index] ?? '';
            const off = t.offsets[index];
            if (off === undefined || !isFunctionName(entry)) continue;
            try {
              const doc = await this.openDoc(pf.uri);
              const pos = doc.positionAt(off);
              const item = await this.resolveFunction(pf.uri, pos);
              if (item) add(item, registrationOf(doc, pos, doc.lineAt(pos.line).text, t.table));
            } catch { /* this entry is skipped */ }
          }
        }
      }
    } catch (e: any) {
      this.status(`Positional tables skipped: ${String(e?.message ?? e)}`);
    }

    const children: ChildEntry[] = [...targets.values()]
      .sort((x, y) => x.item.name.localeCompare(y.item.name))
      .map((t): ChildEntry => ({ node: this.node(t.item), sites: [], label: '', via: 'ptr', registrations: t.regs }));
    this.status(`${name}: ${children.length} possible target${children.length === 1 ? '' : 's'}`);
    this.post({ type: 'expanded', id, children });
  }

  /** The enclosing function of pos, as a call-hierarchy item with its document and start offset. */
  private async enclosingCaller(uri: vscode.Uri, pos: vscode.Position) {
    const fn = innermostFunction(await this.symbolsOf(uri), pos);
    if (!fn) return undefined;
    const doc = await this.openDoc(uri);
    const items = await this.ls<vscode.CallHierarchyItem[]>('call hierarchy', [], () => prepare(uri, symRange(fn).start));
    if (!items[0]) return undefined;
    return { item: items[0], doc, fnStart: doc.offsetAt(symFull(fn).start) };
  }

  /** Functions that call through a dispatch node's field. */
  private async expandDispatchCallers(id: string) {
    const f = this.dispatches.get(id);
    if (!f) throw new Error('unknown function pointer');
    this.status(`Finding callers of ${f.owner}.${f.field}…`);

    const groups = new Map<string, { item: vscode.CallHierarchyItem; doc: vscode.TextDocument; fnStart: number; ranges: vscode.Range[] }>();
    for (const loc of await this.referencesOf(f.uri, f.pos)) {
      if (isSpot(loc, f.uri, f.pos)) continue;
      try {
        const doc = await this.openDoc(loc.uri);
        const col = loc.range.start.character;
        const line = doc.lineAt(loc.range.start.line).text;
        if (line.substr(col, f.field.length) !== f.field) continue;
        // a call: "->field(" or ".field(" (also "(->field)(")
        if (!/(?:->|\.)\s*$/.test(line.slice(0, col))) continue;
        if (!/^\s*\)?\s*\(/.test(line.slice(col + f.field.length))) continue;
        const caller = await this.enclosingCaller(loc.uri, loc.range.start);
        if (!caller) continue;
        const key = idOf(caller.item);
        const g = groups.get(key) ?? { item: caller.item, doc: caller.doc, fnStart: caller.fnStart, ranges: [] };
        g.ranges.push(loc.range);
        groups.set(key, g);
      } catch { /* this reference is skipped */ }
    }

    const callers = [...groups.values()].map((g): ChildEntry => {
      const sites = buildSites(g.doc, g.fnStart, g.ranges);
      return { node: this.node(g.item), sites, label: edgeLabel(sites.map(s => s.path)) };
    }).sort((a, b) => a.node.name.localeCompare(b.node.name));
    this.post({ type: 'callersExpanded', id, callers });
  }

  /** Dispatch nodes whose field this function is stored into (registrations of the function). */
  private async pointerCallers(item: vscode.CallHierarchyItem): Promise<ChildEntry[]> {
    try {
      this.status(`Looking for function-pointer registrations of ${item.name}…`);
      const groups = new Map<string, { f: FieldInfo; regs: Registration[] }>();
      for (const loc of await this.referencesOf(item.uri, item.selectionRange.start)) {
        try {
          const doc = await this.openDoc(loc.uri);
          const line = doc.lineAt(loc.range.start.line).text;
          const col = loc.range.start.character;
          const a = parseAssignments(line).find(x => x.func === item.name && x.funcCol === col);
          let f: FieldInfo | undefined;
          if (a) {
            // designated or assignment: the field token before "="
            const def = await this.definitionOf(loc.uri, new vscode.Position(loc.range.start.line, a.fieldCol));
            if (def) f = await this.fieldAt(def.uri, def.range.start);
          } else {
            f = await this.positionalField(doc, doc.offsetAt(loc.range.start));
          }
          if (!f) continue;
          const g = groups.get(f.id) ?? { f, regs: [] };
          g.regs.push(registrationOf(doc, loc.range.start, line));
          groups.set(f.id, g);
        } catch { /* this reference is skipped */ }
      }
      return [...groups.values()].map((g): ChildEntry =>
        ({ node: this.dispatchNode(g.f), sites: [], label: '', via: 'ptr', registrations: g.regs }));
    } catch (e: any) {
      this.status(`Function pointers skipped: ${String(e?.message ?? e)}`);
      return [];
    }
  }

  /** The field a function is stored into when it sits in a positional table at `off`. */
  private async positionalField(doc: vscode.TextDocument, off: number): Promise<FieldInfo | undefined> {
    const text = doc.getText();
    const decl = tableDeclBefore(text, off);
    if (!decl) return undefined;
    const table = positionalInitializers(text, decl.type).find(t => t.table === decl.name && t.offsets.includes(off));
    if (!table) return undefined;
    const index = table.offsets.indexOf(off);
    const st = await this.structInfo(decl.type, [doc.uri]);
    const fieldName = st?.fields[index];
    if (!st || !fieldName) return undefined;
    const pos = await this.fieldPosition(st.uri, decl.type, fieldName);
    return pos ? this.fieldAt(st.uri, pos) : undefined;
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
