import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { BundleBackend, IndexedDbBackend, LocalStorageBackend, MemoryBackend, OpfsBackend, pickBackend } from "../fs/backends";

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("MemoryBackend", () => {
  it("loads null until something is saved, then what was saved", async () => {
    const backend = new MemoryBackend();
    expect(backend.name).toBe("memory");
    expect(await backend.load()).toBeNull();
    await backend.save("tree");
    expect(await backend.load()).toBe("tree");
  });
});

describe("BundleBackend", () => {
  it("loads what ships with the site, and refuses every save", async () => {
    const backend = new BundleBackend(async () => "tree");
    expect(backend.name).toBe("bundle");
    expect(await backend.load()).toBe("tree");
    await expect(backend.save("other")).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(await backend.load()).toBe("tree");
  });

  it("is full: its size is what it holds, in bytes, with nothing free", async () => {
    const backend = new BundleBackend(() => "é…");
    expect(await backend.space()).toEqual({ used: 5, free: 0, capacity: 5 });
  });
});

describe("LocalStorageBackend", () => {
  it("round-trips under its own key, separate from other keys", async () => {
    const a = new LocalStorageBackend("dd-a");
    const b = new LocalStorageBackend("dd-b");
    expect(a.name).toBe("localStorage");
    await a.save("aaa");
    expect(await a.load()).toBe("aaa");
    expect(await b.load()).toBeNull();
    expect(localStorage.getItem("dd-a")).toBe("aaa");
  });

  it("rejects a save when the browser refuses it, rather than dropping it silently", async () => {
    const full = new DOMException("full", "QuotaExceededError");
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw full; });
    await expect(new LocalStorageBackend("dd-a").save("x")).rejects.toBe(full);
    setItem.mockRestore();
  });
});

describe("IndexedDbBackend", () => {
  it("round-trips, keeps names apart, and is still there for a new backend on the same database", async () => {
    const factory = new IDBFactory();
    const c = new IndexedDbBackend("dd-C", factory);
    expect(c.name).toBe("indexeddb");
    expect(await c.load()).toBeNull();
    await c.save("tree");
    expect(await c.load()).toBe("tree");
    expect(await new IndexedDbBackend("dd-D", factory).load()).toBeNull();
    expect(await new IndexedDbBackend("dd-C", factory).load()).toBe("tree");
  });
});

/** A folder in the browser's private file system, as much of it as the backend uses. */
function fakeOpfsDir(opts: { failWrite?: Error; noWritable?: boolean } = {}) {
  const files = new Map<string, string>();
  const dir = {
    files,
    async removeEntry(name: string) { files.delete(name); },
    async getFileHandle(name: string, { create = false } = {}) {
      if (!files.has(name)) {
        if (!create) throw new DOMException("missing", "NotFoundError");
        files.set(name, "");
      }
      return {
        async getFile() { return { text: async () => files.get(name)! }; },
        createWritable: opts.noWritable ? undefined : async () => {
          let next = "";
          return {
            async write(data: string) {
              if (opts.failWrite) throw opts.failWrite;
              next += data;
            },
            async close() { files.set(name, next); },
          };
        },
      };
    },
  };
  return dir as unknown as FileSystemDirectoryHandle & { files: Map<string, string> };
}

describe("OpfsBackend", () => {
  it("round-trips through its file", async () => {
    const dir = fakeOpfsDir();
    const c = new OpfsBackend(dir, "dd-C.json");
    expect(c.name).toBe("opfs");
    await c.save("tree");
    expect(await c.load()).toBe("tree");
    expect(dir.files.get("dd-C.json")).toBe("tree");
  });

  it("loads null when the file isn't there yet", async () => {
    expect(await new OpfsBackend(fakeOpfsDir(), "dd-C.json").load()).toBeNull();
  });

  it("rejects a save the browser refuses", async () => {
    const full = new DOMException("full", "QuotaExceededError");
    await expect(new OpfsBackend(fakeOpfsDir({ failWrite: full }), "dd-C.json").save("x")).rejects.toBe(full);
  });
});

describe("pickBackend", () => {
  const opfs = { getDirectory: async () => fakeOpfsDir() } as unknown as Pick<StorageManager, "getDirectory">;
  const noOpfs = { getDirectory: async () => { throw new DOMException("no", "SecurityError"); } } as unknown as Pick<StorageManager, "getDirectory">;
  const brokenStorage = {
    setItem: () => { throw new DOMException("no", "SecurityError"); },
    getItem: () => { throw new DOMException("no", "SecurityError"); },
    removeItem: () => {},
  } as unknown as Storage;

  it("prefers the private file system", async () => {
    const backend = await pickBackend("dd-C", { storage: opfs, indexedDB: new IDBFactory(), localStorage });
    expect(backend.name).toBe("opfs");
  });

  it("skips a private file system it can't write to (Safari before 26 has no createWritable)", async () => {
    const readOnlyOpfs = { getDirectory: async () => fakeOpfsDir({ noWritable: true }) } as unknown as Pick<StorageManager, "getDirectory">;
    const backend = await pickBackend("dd-C", { storage: readOnlyOpfs, indexedDB: new IDBFactory(), localStorage });
    expect(backend.name).toBe("indexeddb");
  });

  it("leaves no probe file behind in the private file system", async () => {
    const dir = fakeOpfsDir();
    await pickBackend("dd-C", { storage: { getDirectory: async () => dir } as unknown as Pick<StorageManager, "getDirectory"> });
    expect([...dir.files.keys()]).toEqual([]);
  });

  it("gives up on an IndexedDB that never answers, and moves on to localStorage", async () => {
    vi.useFakeTimers();
    const silent = { open: () => ({}) } as unknown as IDBFactory; // a request that never fires (old WebKit)
    const picking = pickBackend("dd-C", { indexedDB: silent, localStorage });
    await vi.advanceTimersByTimeAsync(2000);
    expect((await picking).name).toBe("localStorage");
    vi.useRealTimers();
  });

  it("falls back to IndexedDB when the private file system is refused", async () => {
    const backend = await pickBackend("dd-C", { storage: noOpfs, indexedDB: new IDBFactory(), localStorage });
    expect(backend.name).toBe("indexeddb");
  });

  it("falls back to localStorage when there's no IndexedDB", async () => {
    const backend = await pickBackend("dd-C", { localStorage });
    expect(backend.name).toBe("localStorage");
  });

  it("falls back to memory when localStorage throws", async () => {
    const backend = await pickBackend("dd-C", { localStorage: brokenStorage });
    expect(backend.name).toBe("memory");
  });

  it("never throws, even when everything is refused", async () => {
    const brokenIdb = { open: () => { throw new DOMException("no", "SecurityError"); } } as unknown as IDBFactory;
    const backend = await pickBackend("dd-C", { storage: noOpfs, indexedDB: brokenIdb, localStorage: brokenStorage });
    expect(backend.name).toBe("memory");
  });
});
