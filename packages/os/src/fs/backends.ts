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
}

/** Keeps nothing past the page: for tests, and when the browser can't store anything. */
export class MemoryBackend implements VolumeBackend {
  readonly name = "memory";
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

/** IndexedDB's callbacks as a promise. */
const done = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** One record in IndexedDB: for browsers without the private file system. */
export class IndexedDbBackend implements VolumeBackend {
  readonly name = "indexeddb";
  private readonly key: string;
  private readonly factory: IDBFactory;
  private readonly storage: SpaceSource;
  private db: Promise<IDBDatabase> | null = null;

  constructor(name: string, factory: IDBFactory = indexedDB, storage: SpaceSource = browserStorage()) {
    this.key = name;
    this.factory = factory;
    this.storage = storage;
  }

  /** The whole site's space: IndexedDB shares the browser's quota with everything else. */
  space(): Promise<DiskSpace | null> {
    return estimateSpace(this.storage);
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const request = this.factory.open(DB_NAME, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
      request.onsuccess = () => {
        const db = request.result;
        // A newer version opened in another tab: let it upgrade rather than block it
        db.onversionchange = () => { db.close(); this.db = null; };
        resolve(db);
      };
      request.onerror = () => { this.db = null; reject(request.error); };
      request.onblocked = () => { this.db = null; reject(new DOMException("IndexedDB is blocked by another tab", "AbortError")); };
    });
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
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new DOMException("Save aborted", "AbortError"));
    });
  }
}

/** One file in the browser's private file system (OPFS): the real disk. */
export class OpfsBackend implements VolumeBackend {
  readonly name = "opfs";
  private readonly dir: FileSystemDirectoryHandle;
  private readonly fileName: string;
  private readonly storage: SpaceSource;

  constructor(dir: FileSystemDirectoryHandle, fileName: string, storage: SpaceSource = browserStorage()) {
    this.dir = dir;
    this.fileName = fileName;
    this.storage = storage;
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
      if (e instanceof DOMException && e.name === "NotFoundError") return null;
      throw e;
    }
  }

  async save(data: string): Promise<void> {
    const handle = await this.dir.getFileHandle(this.fileName, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(data);
      await writable.close();
    } catch (e) {
      // Nothing is written until close, so the old file stays as it was
      await writable.abort?.().catch(() => {});
      throw e;
    }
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
