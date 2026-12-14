import { browserStorage, estimateSpace, type DiskSpace } from "./space";

/** As much of the browser's storage manager as a backend needs to report space. */
type SpaceSource = Partial<Pick<StorageManager, "estimate">> | undefined;

/** Where a volume keeps its files. */
export type BackendName = "opfs" | "indexeddb" | "localStorage" | "memory" | "bundle";

/**
 * Storage for one volume: its whole tree as one string. `save` rejects when
 * the browser refuses (full, storage off), so the volume can say so instead
 * of losing the files quietly.
 */
export interface VolumeBackend {
  readonly name: BackendName;
  load(): Promise<string | null>;
  save(data: string): Promise<void>;
  /** How much room there is; null if the browser won't say. Missing on memory, which keeps nothing. */
  space?(): Promise<DiskSpace | null>;
  /**
   * Where binary files' bytes are kept apart from the tree, each written once, by id. Missing:
   * they go inline in the tree as base64 (localStorage, a floppy, a CD).
   */
  readonly blobs?: BlobStore;
}

/** Binary files' bytes, by id, kept apart from a volume's tree. */
export interface BlobStore {
  /** The bytes, or null if there are none by that id. */
  get(id: string): Promise<Uint8Array | null>;
  put(id: string, bytes: Uint8Array): Promise<void>;
  /** Deleting what isn't there is fine. */
  delete(id: string): Promise<void>;
  /** Every id kept. */
  list(): Promise<string[]>;
}

/** Bytes kept in memory, for as long as the page is open. */
export class MemoryBlobStore implements BlobStore {
  private readonly bytes = new Map<string, Uint8Array>();
  async get(id: string) { return this.bytes.get(id) ?? null; }
  async put(id: string, bytes: Uint8Array) { this.bytes.set(id, bytes); }
  async delete(id: string) { this.bytes.delete(id); }
  async list() { return [...this.bytes.keys()]; }
}

/** Keeps nothing past the page: for tests, and when the browser can't store anything. */
export class MemoryBackend implements VolumeBackend {
  readonly name = "memory";
  readonly blobs = new MemoryBlobStore();
  private data: string | null;

  constructor(initial: string | null = null) {
    this.data = initial;
  }

  async load(): Promise<string | null> {
    return this.data;
  }

  async save(data: string): Promise<void> {
    this.data = data;
  }
}

/**
 * Files that ship with the site, for a CD: `contents` gives the saved tree (built in code,
 * or fetched from a file next to the page). Read-only: every save is refused.
 */
export class BundleBackend implements VolumeBackend {
  readonly name = "bundle";
  private readonly contents: () => string | Promise<string>;
  private loaded: Promise<string> | null = null;

  constructor(contents: () => string | Promise<string>) {
    this.contents = contents;
  }

  load(): Promise<string> {
    this.loaded ??= Promise.resolve().then(this.contents);
    return this.loaded;
  }

  async save(_data: string): Promise<void> {
    throw new DOMException("Access denied: a CD can't be written to", "NotAllowedError");
  }

  /** A pressed disc is full: it's as big as what's on it, with nothing free. */
  async space(): Promise<DiskSpace> {
    const used = new TextEncoder().encode(await this.load()).length;
    return { used, free: 0, capacity: used };
  }
}

/**
 * What browsers let a site keep in localStorage, in characters (keys and values
 * together): about five million in Chrome, Firefox and Safari.
 */
export const LOCAL_STORAGE_CAPACITY = 5_000_000;

/** One localStorage key. About 5 MB for the whole site: the last resort. */
export class LocalStorageBackend implements VolumeBackend {
  readonly name = "localStorage";
  private readonly key: string;
  private readonly storage: Storage;

  constructor(key: string, storage: Storage = localStorage) {
    this.key = key;
    this.storage = storage;
  }

  async load(): Promise<string | null> {
    return this.storage.getItem(this.key);
  }

  async save(data: string): Promise<void> {
    this.storage.setItem(this.key, data);
  }

  /** Every key on the site counts against the same budget, so all of them are added up. */
  async space(): Promise<DiskSpace> {
    let used = 0;
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (key !== null) used += key.length + (this.storage.getItem(key)?.length ?? 0);
    }
    return { used, free: Math.max(0, LOCAL_STORAGE_CAPACITY - used), capacity: LOCAL_STORAGE_CAPACITY };
  }
}

const DB_NAME = "dreamdesk-volumes";
const STORE = "volumes";
// Bytes in a database of their own, so the volumes' database never needs a new version
// (a tab still running the old code would then be refused it)
const BLOB_DB_NAME = "dreamdesk-blobs";
const BLOB_STORE = "blobs";

/** Opens one of dreamdesk's databases at version 1, with its one store. */
function openDb(factory: IDBFactory, name: string, store: string, forget: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(store); };
    request.onsuccess = () => {
      const db = request.result;
      // A newer version opened in another tab: let it upgrade rather than block it
      db.onversionchange = () => { db.close(); forget(); };
      resolve(db);
    };
    request.onerror = () => { forget(); reject(request.error); };
    request.onblocked = () => { forget(); reject(new DOMException("IndexedDB is blocked by another tab", "AbortError")); };
  });
}

/** Resolves when a transaction has committed. */
const committed = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error ?? new DOMException("Save aborted", "AbortError"));
});

/** A volume's bytes in IndexedDB, keyed "<volume>/<id>". */
class IndexedDbBlobStore implements BlobStore {
  private readonly prefix: string;
  private readonly factory: IDBFactory;
  private db: Promise<IDBDatabase> | null = null;

  constructor(volume: string, factory: IDBFactory) {
    this.prefix = `${volume}/`;
    this.factory = factory;
  }

  /** The database, opened once. It wasn't probed with the volume's, so it gets the probe's patience: no more. */
  private open(): Promise<IDBDatabase> {
    const forget = () => { this.db = null; };
    this.db ??= withTimeout(openDb(this.factory, BLOB_DB_NAME, BLOB_STORE, forget), PROBE_TIMEOUT)
      .catch((error) => { forget(); throw error; });
    return this.db;
  }

  // Each request is made in the same step as its transaction: older Safari closed a transaction
  // left waiting for a later step

  async get(id: string): Promise<Uint8Array | null> {
    const db = await this.open();
    const value = await done(db.transaction(BLOB_STORE, "readonly").objectStore(BLOB_STORE).get(this.prefix + id));
    return value instanceof Uint8Array ? value : null;
  }

  async put(id: string, bytes: Uint8Array): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(BLOB_STORE, "readwrite");
    tx.objectStore(BLOB_STORE).put(bytes, this.prefix + id);
    await committed(tx);
  }

  async delete(id: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(BLOB_STORE, "readwrite");
    tx.objectStore(BLOB_STORE).delete(this.prefix + id);
    await committed(tx);
  }

  async list(): Promise<string[]> {
    // Every volume's keys, then this one's: a few per photo or song, and no IDBKeyRange global needed
    const db = await this.open();
    const keys = await done(db.transaction(BLOB_STORE, "readonly").objectStore(BLOB_STORE).getAllKeys());
    return keys.map(String).filter((key) => key.startsWith(this.prefix)).map((key) => key.slice(this.prefix.length));
  }
}

/** IndexedDB's callbacks as a promise. */
const done = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** One record in IndexedDB: for browsers without the private file system. */
export class IndexedDbBackend implements VolumeBackend {
  readonly name = "indexeddb";
  readonly blobs: BlobStore;
  private readonly key: string;
  private readonly factory: IDBFactory;
  private readonly storage: SpaceSource;
  private db: Promise<IDBDatabase> | null = null;

  constructor(name: string, factory: IDBFactory = indexedDB, storage: SpaceSource = browserStorage()) {
    this.key = name;
    this.factory = factory;
    this.storage = storage;
    this.blobs = new IndexedDbBlobStore(name, factory);
  }

  /** The whole site's space: IndexedDB shares the browser's quota with everything else. */
  space(): Promise<DiskSpace | null> {
    return estimateSpace(this.storage);
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= openDb(this.factory, DB_NAME, STORE, () => { this.db = null; });
    return this.db;
  }

  async load(): Promise<string | null> {
    const db = await this.open();
    const value = await done(db.transaction(STORE, "readonly").objectStore(STORE).get(this.key));
    return typeof value === "string" ? value : null;
  }

  async save(data: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(data, this.key);
    await committed(tx);
  }
}

/** Writes a file in the private file system whole, or not at all. */
async function writeWhole(dir: FileSystemDirectoryHandle, name: string, data: string | Uint8Array): Promise<void> {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(data as FileSystemWriteChunkType);
    await writable.close();
  } catch (e) {
    // Nothing is written until close, so the old file stays as it was
    await writable.abort?.().catch(() => {});
    throw e;
  }
}

const notFound = (e: unknown) => e instanceof DOMException && e.name === "NotFoundError";

/** A volume's bytes in the private file system: a folder beside its tree's file, one file per id. */
class OpfsBlobStore implements BlobStore {
  private readonly parent: FileSystemDirectoryHandle;
  private readonly name: string;
  private dir: Promise<FileSystemDirectoryHandle> | null = null;

  constructor(parent: FileSystemDirectoryHandle, name: string) {
    this.parent = parent;
    this.name = name;
  }

  /** The folder, found (or made) once; asked again after a failure. */
  private folder(): Promise<FileSystemDirectoryHandle> {
    this.dir ??= this.parent.getDirectoryHandle(this.name, { create: true }).catch((error) => { this.dir = null; throw error; });
    return this.dir;
  }

  async get(id: string): Promise<Uint8Array | null> {
    try {
      const file = await (await (await this.folder()).getFileHandle(id)).getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch (e) {
      if (notFound(e)) return null;
      throw e;
    }
  }

  async put(id: string, bytes: Uint8Array): Promise<void> {
    await writeWhole(await this.folder(), id, bytes);
  }

  async delete(id: string): Promise<void> {
    await (await this.folder()).removeEntry(id).catch((e) => { if (!notFound(e)) throw e; });
  }

  async list(): Promise<string[]> {
    const ids: string[] = [];
    // The folder's names (DOM's types don't list its async iteration in every lib setting)
    for await (const id of (await this.folder() as unknown as { keys(): AsyncIterable<string> }).keys()) ids.push(id);
    return ids;
  }
}

/** One file in the browser's private file system (OPFS): the real disk. Binary files' bytes are in a folder beside it. */
export class OpfsBackend implements VolumeBackend {
  readonly name = "opfs";
  readonly blobs: BlobStore;
  private readonly dir: FileSystemDirectoryHandle;
  private readonly fileName: string;
  private readonly storage: SpaceSource;

  constructor(dir: FileSystemDirectoryHandle, fileName: string, storage: SpaceSource = browserStorage()) {
    this.dir = dir;
    this.fileName = fileName;
    this.storage = storage;
    this.blobs = new OpfsBlobStore(dir, `${fileName.replace(/\.json$/, "")}.blobs`);
  }

  /** The whole site's space: the private file system shares the browser's quota with everything else. */
  space(): Promise<DiskSpace | null> {
    return estimateSpace(this.storage);
  }

  async load(): Promise<string | null> {
    try {
      const file = await (await this.dir.getFileHandle(this.fileName)).getFile();
      return await file.text();
    } catch (e) {
      if (notFound(e)) return null;
      throw e;
    }
  }

  async save(data: string): Promise<void> {
    await writeWhole(this.dir, this.fileName, data);
  }
}

/** The browser storage pickBackend may use; the real ones by default. */
export interface BackendEnvironment {
  storage?: Pick<StorageManager, "getDirectory"> & Partial<Pick<StorageManager, "estimate">>;
  indexedDB?: IDBFactory;
  localStorage?: Storage;
}

/** The browser's own storage, where reading it doesn't throw. */
function browserEnvironment(): BackendEnvironment {
  const get = <T>(read: () => T): T | undefined => { try { return read(); } catch { return undefined; } };
  return {
    storage: get(() => (typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function" ? navigator.storage : undefined)),
    indexedDB: get(() => (typeof indexedDB !== "undefined" ? indexedDB : undefined)),
    localStorage: get(() => (typeof localStorage !== "undefined" ? localStorage : undefined)),
  };
}

/** How long a storage probe may take before it counts as refused. Some WebKit versions never answer. */
const PROBE_TIMEOUT = 1500;

const withTimeout = <T>(work: Promise<T>, ms: number) => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new DOMException("Storage didn't answer", "TimeoutError")), ms);
  work.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
});

/**
 * Writes and reads back a small file, as a real save would. Safari 15.2–18
 * has the private file system but can't write to it (no createWritable).
 */
async function probeOpfs(dir: FileSystemDirectoryHandle, name: string): Promise<void> {
  const probeName = `${name}.probe`;
  const probe = new OpfsBackend(dir, probeName);
  await probe.save("1");
  if ((await probe.load()) !== "1") throw new Error("The private file system didn't read back what was written");
  await dir.removeEntry(probeName).catch(() => {});
}

/**
 * The best storage this browser will give a volume called `name`: the private
 * file system, then IndexedDB, then localStorage, then memory. Each one is
 * tried for real, since private windows often have the api but refuse to use it.
 * Never throws.
 */
export async function pickBackend(name: string, env: BackendEnvironment = browserEnvironment()): Promise<VolumeBackend> {
  if (env.storage) {
    try {
      const dir = await withTimeout(env.storage.getDirectory(), PROBE_TIMEOUT);
      await withTimeout(probeOpfs(dir, name), PROBE_TIMEOUT);
      return new OpfsBackend(dir, `${name}.json`, env.storage);
    } catch { /* refused or can't write: next */ }
  }
  if (env.indexedDB) {
    try {
      const backend = new IndexedDbBackend(name, env.indexedDB, env.storage ?? browserStorage());
      await withTimeout(backend.load(), PROBE_TIMEOUT);
      return backend;
    } catch { /* refused or silent: next */ }
  }
  if (env.localStorage) {
    try {
      const probe = `${name}:probe`;
      env.localStorage.setItem(probe, "1");
      env.localStorage.removeItem(probe);
      return new LocalStorageBackend(name, env.localStorage);
    } catch { /* refused: next */ }
  }
  return new MemoryBackend();
}
