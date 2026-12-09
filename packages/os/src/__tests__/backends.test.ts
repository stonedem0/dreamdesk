import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { IndexedDbBackend, LocalStorageBackend, MemoryBackend, OpfsBackend } from "../fs/backends";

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
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw full; });
    await expect(new LocalStorageBackend("dd-a").save("x")).rejects.toBe(full);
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
function fakeOpfsDir(opts: { failWrite?: Error } = {}) {
  const files = new Map<string, string>();
  const dir = {
    files,
    async getFileHandle(name: string, { create = false } = {}) {
      if (!files.has(name)) {
        if (!create) throw new DOMException("missing", "NotFoundError");
        files.set(name, "");
      }
      return {
        async getFile() { return { text: async () => files.get(name)! }; },
        async createWritable() {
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
