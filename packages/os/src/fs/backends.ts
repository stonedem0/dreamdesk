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
