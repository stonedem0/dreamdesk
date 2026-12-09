/** Where a volume keeps its files. */
export type BackendName = "opfs" | "indexeddb" | "localStorage" | "memory";

/**
 * Storage for one volume: its whole tree as one string. `save` rejects when
 * the browser refuses (full, storage off), so the volume can say so instead
 * of losing the files quietly.
 */
export interface VolumeBackend {
  readonly name: BackendName;
  load(): Promise<string | null>;
  save(data: string): Promise<void>;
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
  private db: Promise<IDBDatabase> | null = null;

  constructor(name: string, factory: IDBFactory = indexedDB) {
    this.key = name;
    this.factory = factory;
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

  constructor(dir: FileSystemDirectoryHandle, fileName: string) {
    this.dir = dir;
    this.fileName = fileName;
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
  storage?: Pick<StorageManager, "getDirectory">;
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
      return new OpfsBackend(dir, `${name}.json`);
    } catch { /* refused or can't write: next */ }
  }
  if (env.indexedDB) {
    try {
      const backend = new IndexedDbBackend(name, env.indexedDB);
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
