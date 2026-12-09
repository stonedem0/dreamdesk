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

  constructor(key: string) {
    this.key = key;
  }

  async load(): Promise<string | null> {
    return localStorage.getItem(this.key);
  }

  async save(data: string): Promise<void> {
    localStorage.setItem(this.key, data);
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
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { this.db = null; reject(request.error); };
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
