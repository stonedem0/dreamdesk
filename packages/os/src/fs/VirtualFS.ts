import { fromBase64, toBase64 } from "./base64";

export interface FSFile {
  kind: "file";
  name: string;
  /** A text file's text, or a binary file's bytes (a picture, a song). */
  content: string | Uint8Array;
  created: number;
  modified: number;
}

export interface FSDir {
  kind: "dir";
  name: string;
  children: Map<string, FSNode>;
  created: number;
  modified: number;
}

export type FSNode = FSFile | FSDir;

export type FSEvent =
  | { type: "created"; path: string; node: FSNode }
  | { type: "modified"; path: string }
  | { type: "deleted"; path: string }
  | { type: "moved"; from: string; to: string };

export type WatchCallback = (event: FSEvent) => void;

// ── Serialization types (Maps don't JSON-serialize directly) ──────────────────

export interface SerializedFile {
  kind: "file";
  name: string;
  /** A binary file's bytes as base64; a text file (and every file saved before binary ones) has none. */
  encoding?: "base64";
  /** The text, the bytes as base64, or "" when the bytes are saved apart (`blob`). */
  content: string;
  /** A binary file whose bytes are saved apart from the tree (snapshot()): their id. */
  blob?: string;
  /** Its size in bytes, when the bytes are saved apart. */
  size?: number;
  created: number;
  modified: number;
}

interface SerializedDir {
  kind: "dir";
  name: string;
  children: Record<string, SerializedNode>;
  created: number;
  modified: number;
}

type SerializedNode = SerializedFile | SerializedDir;

const utf8 = new TextEncoder();

/** Whether a file holds bytes (a picture, a song) rather than text. */
export function isBinary(node: FSNode): boolean {
  return node.kind === "file" && typeof node.content !== "string";
}

/** A file's size in bytes (a text file's as UTF-8); 0 for a folder. */
export function fileSize(node: FSNode): number {
  if (node.kind !== "file") return 0;
  return typeof node.content === "string" ? utf8.encode(node.content).length : node.content.length;
}

/** A file's bytes: a binary file's own, a text file's text as UTF-8. */
export function bytesOf(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? utf8.encode(content) : content;
}

/** A file's text: a text file's own, a binary file's bytes read as UTF-8 (what a text-only app would show). */
export function textOf(content: string | Uint8Array): string {
  return typeof content === "string" ? content : new TextDecoder().decode(content);
}

/** A file as VirtualFS saves it: binary files' bytes as base64. */
export function serializeFile(file: Omit<FSFile, "kind"> & { kind?: "file" }): SerializedFile {
  const { name, content, created, modified } = file;
  return typeof content === "string"
    ? { kind: "file", name, content, created, modified }
    : { kind: "file", name, encoding: "base64", content: toBase64(content), created, modified };
}

/** The ids of the bytes a saved tree refers to (saved apart by snapshot()); none if it can't be read. */
export function blobsIn(data: string): string[] {
  const ids: string[] = [];
  const walk = (node: SerializedNode) => {
    if (node.kind === "file") { if (node.blob) ids.push(node.blob); }
    else Object.values(node.children).forEach(walk);
  };
  try { walk(JSON.parse(data) as SerializedNode); } catch { /* not a tree: deserialize says why */ }
  return ids;
}

const newId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** A file system's tree with each binary file's bytes apart, by id, for storage that keeps them on their own. */
export interface Snapshot {
  tree: string;
  blobs: Map<string, Uint8Array>;
}

// ── VirtualFS ─────────────────────────────────────────────────────────────────

export interface VirtualFSOptions {
  /** A CD: files can be read, and every change throws "Access denied", as DOS said. */
  readOnly?: boolean;
}

export class VirtualFS {
  readonly readOnly: boolean;

  constructor(options: VirtualFSOptions = {}) {
    this.readOnly = options.readOnly ?? false;
  }

  /** Throws on a read-only file system, before anything changes. */
  private writable(path: string): void {
    if (this.readOnly) throw new Error(`Access denied: ${path}`);
  }

  /**
   * The disk's name (its volume label), kept in the root folder's name, where FAT kept it too: it's
   * saved with the tree, so a disk keeps its name wherever it goes. Empty: no name.
   */
  get label(): string {
    return this.root.name;
  }

  set label(label: string) {
    this.writable("/");
    if (label === this.root.name) return;
    this.root.name = label;
    this.emit({ type: "modified", path: "/" });
  }

  private root: FSDir = {
    kind: "dir",
    name: "",
    children: new Map(),
    created: Date.now(),
    modified: Date.now(),
  };

  private watchers: Map<string, Set<WatchCallback>> = new Map();

  // ── Path helpers ────────────────────────────────────────────────────────────

  private parts(path: string): string[] {
    return path.split("/").filter(Boolean);
  }

  private normalize(path: string): string {
    return "/" + this.parts(path).join("/");
  }

  private parentPath(path: string): string {
    const p = this.parts(path);
    return p.length <= 1 ? "/" : "/" + p.slice(0, -1).join("/");
  }

  private basename(path: string): string {
    const p = this.parts(path);
    return p[p.length - 1] ?? "";
  }

  // ── Internal node lookup ────────────────────────────────────────────────────

  private getNode(path: string): FSNode | null {
    if (path === "/") return this.root;
    const p = this.parts(path);
    let cur: FSNode = this.root;
    for (const part of p) {
      if (cur.kind !== "dir") return null;
      const next = cur.children.get(part);
      if (!next) return null;
      cur = next;
    }
    return cur;
  }

  private getDir(path: string): FSDir {
    const node = this.getNode(path);
    if (!node) throw new Error(`Directory not found: ${path}`);
    if (node.kind !== "dir") throw new Error(`Not a directory: ${path}`);
    return node;
  }

  // ── Watcher helpers ─────────────────────────────────────────────────────────

  private emit(event: FSEvent) {
    const affected = new Set<WatchCallback>();

    // Exact path match
    const key = "type" in event && event.type === "moved" ? event.from : (event as { path: string }).path;
    const exact = this.watchers.get(key);
    if (exact) exact.forEach(cb => affected.add(cb));

    // Parent path match (directory watching children)
    const parent = this.parentPath(key);
    const parentWatchers = this.watchers.get(parent);
    if (parentWatchers) parentWatchers.forEach(cb => affected.add(cb));

    // Root catch-all
    const rootWatchers = this.watchers.get("/");
    if (rootWatchers) rootWatchers.forEach(cb => affected.add(cb));

    affected.forEach(cb => cb(event));
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  exists(path: string): boolean {
    return this.getNode(this.normalize(path)) !== null;
  }

  /** A file's text. A binary file's bytes come back read as UTF-8: use readBytes for them. */
  readFile(path: string): string {
    return textOf(this.file(path).content);
  }

  /** A file's bytes (a copy): a binary file's own, a text file's text as UTF-8. */
  readBytes(path: string): Uint8Array {
    // A copy: changing it can't change the file behind its back
    const { content } = this.file(path);
    return typeof content === "string" ? bytesOf(content) : content.slice();
  }

  private file(path: string): FSFile {
    const node = this.getNode(this.normalize(path));
    if (!node) throw new Error(`File not found: ${path}`);
    if (node.kind !== "file") throw new Error(`Not a file: ${path}`);
    return node;
  }

  /** Writes a text file (a string) or a binary one (bytes), making it or replacing what it held. */
  writeFile(path: string, content: string | Uint8Array): void {
    this.writable(path);
    // Bytes are copied in, so two files (COPY) or a caller reusing its buffer never share them
    if (typeof content !== "string") content = content.slice();
    const norm = this.normalize(path);
    const existing = this.getNode(norm);

    if (existing) {
      if (existing.kind !== "file") throw new Error(`Path is a directory: ${path}`);
      existing.content = content;
      existing.modified = Date.now();
      this.emit({ type: "modified", path: norm });
    } else {
      const parentDir = this.getDir(this.parentPath(norm));
      const name = this.basename(norm);
      const file: FSFile = { kind: "file", name, content, created: Date.now(), modified: Date.now() };
      parentDir.children.set(name, file);
      parentDir.modified = Date.now();
      this.emit({ type: "created", path: norm, node: file });
    }
  }

  mkdir(path: string): void {
    this.writable(path);
    const norm = this.normalize(path);
    if (this.exists(norm)) return;
    const parentDir = this.getDir(this.parentPath(norm));
    const name = this.basename(norm);
    const dir: FSDir = { kind: "dir", name, children: new Map(), created: Date.now(), modified: Date.now() };
    parentDir.children.set(name, dir);
    parentDir.modified = Date.now();
    this.emit({ type: "created", path: norm, node: dir });
  }

  rm(path: string): void {
    this.writable(path);
    const norm = this.normalize(path);
    if (!this.exists(norm)) throw new Error(`Path not found: ${path}`);
    if (norm === "/") throw new Error("Cannot remove root");
    const parentDir = this.getDir(this.parentPath(norm));
    parentDir.children.delete(this.basename(norm));
    parentDir.modified = Date.now();
    this.emit({ type: "deleted", path: norm });
  }

  mv(src: string, dest: string): void {
    this.writable(src);
    const normSrc = this.normalize(src);
    const normDest = this.normalize(dest);
    const node = this.getNode(normSrc);
    if (!node) throw new Error(`Path not found: ${src}`);

    const destParent = this.getDir(this.parentPath(normDest));
    const srcParent = this.getDir(this.parentPath(normSrc));

    const destName = this.basename(normDest);
    srcParent.children.delete(this.basename(normSrc));
    destParent.children.set(destName, { ...node, name: destName } as FSNode);
    destParent.modified = Date.now();
    srcParent.modified = Date.now();

    this.emit({ type: "moved", from: normSrc, to: normDest });
  }

  ls(path: string = "/"): FSNode[] {
    const dir = this.getDir(this.normalize(path));
    return Array.from(dir.children.values());
  }

  stat(path: string): FSNode {
    const node = this.getNode(this.normalize(path));
    if (!node) throw new Error(`Path not found: ${path}`);
    return node;
  }

  watch(path: string, callback: WatchCallback): () => void {
    const norm = this.normalize(path);
    if (!this.watchers.has(norm)) this.watchers.set(norm, new Set());
    this.watchers.get(norm)!.add(callback);
    return () => this.watchers.get(norm)?.delete(callback);
  }

  // ── Persistence ─────────────────────────────────────────────────────────────

  /** The whole tree as one string, binary files inline as base64. */
  serialize(): string {
    return JSON.stringify(this.serializeNode(this.root, serializeFile));
  }

  /**
   * The tree with each binary file's bytes apart, by id, so storage can keep them on their own
   * and write each only once. A file's id stays while its bytes do (renamed, moved), and a file
   * written again gets a new one: bytes are never changed in place, so the same bytes are the same id.
   */
  snapshot(): Snapshot {
    const blobs = new Map<string, Uint8Array>();
    const tree = JSON.stringify(this.serializeNode(this.root, (file) => {
      if (typeof file.content === "string") return serializeFile(file);
      const blob = this.idOf(file.content);
      blobs.set(blob, file.content);
      const { name, created, modified } = file;
      return { kind: "file", name, content: "", blob, size: file.content.length, created, modified };
    }));
    return { tree, blobs };
  }

  /** Each binary file's bytes' id, for as long as they're kept. */
  private ids = new WeakMap<Uint8Array, string>();

  private idOf(bytes: Uint8Array): string {
    let id = this.ids.get(bytes);
    if (!id) this.ids.set(bytes, id = newId());
    return id;
  }

  private serializeNode(node: FSNode, file: (node: FSFile) => SerializedFile): SerializedNode {
    if (node.kind === "file") return file(node);
    return {
      kind: "dir",
      name: node.name,
      created: node.created,
      modified: node.modified,
      children: Object.fromEntries(
        Array.from(node.children.entries()).map(([k, v]) => [k, this.serializeNode(v, file)])
      ),
    };
  }

  notify(): void {
    this.emit({ type: "modified", path: "/" });
  }

  /**
   * Binary files whose saved bytes couldn't be read at the last deserialize(): they're there,
   * empty, so one damaged file doesn't cost the rest of the drive.
   */
  damaged: string[] = [];

  /**
   * Loads a saved tree. `blobs` holds the bytes of the binary files it refers to (saved apart by
   * snapshot()); one whose bytes are missing loads empty and is listed in `damaged`.
   */
  deserialize(data: string, blobs?: ReadonlyMap<string, Uint8Array>): void {
    const damaged: string[] = [];
    const deserializeNode = (s: SerializedNode, path: string): FSNode => {
      if (s.kind === "file") {
        const { name, content, created, modified } = s;
        if (s.blob) {
          const bytes = blobs?.get(s.blob);
          if (!bytes) damaged.push(path);
          else this.ids.set(bytes, s.blob);
          return { kind: "file", name, content: bytes ?? new Uint8Array(0), created, modified };
        }
        if (s.encoding !== "base64") return { kind: "file", name, content, created, modified };
        try {
          return { kind: "file", name, content: fromBase64(content), created, modified };
        } catch {
          damaged.push(path);
          return { kind: "file", name, content: new Uint8Array(0), created, modified };
        }
      }
      return {
        kind: "dir",
        name: s.name,
        created: s.created,
        modified: s.modified,
        children: new Map(
          Object.entries(s.children).map(([k, v]) => [k, deserializeNode(v, `${path === "/" ? "" : path}/${k}`)])
        ),
      };
    };
    const parsed = JSON.parse(data) as SerializedNode;
    this.root = deserializeNode(parsed, "/") as FSDir;
    this.damaged = damaged;
  }
}
