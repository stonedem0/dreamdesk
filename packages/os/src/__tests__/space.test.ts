import { beforeEach, describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { IndexedDbBackend, LocalStorageBackend, MemoryBackend, OpfsBackend, LOCAL_STORAGE_CAPACITY } from "../fs/backends";
import { isDiskFull, persistStorage } from "../fs/space";

beforeEach(() => localStorage.clear());

/** The browser's storage manager, as much of it as space and persist use. */
const manager = (estimate: StorageEstimate, persisted = false, grants = true) => {
  const calls = { persist: 0 };
  const storage = {
    estimate: async () => estimate,
    persisted: async () => persisted,
    persist: async () => { calls.persist++; return grants; },
  };
  return { storage: storage as unknown as StorageManager, calls };
};

describe("isDiskFull", () => {
  it("knows the browsers' ways of saying storage is full", () => {
    expect(isDiskFull(new DOMException("full", "QuotaExceededError"))).toBe(true);
    expect(isDiskFull(new DOMException("full", "NS_ERROR_DOM_QUOTA_REACHED"))).toBe(true); // older Firefox
    expect(isDiskFull({ name: "QuotaExceededError" })).toBe(true); // thrown from another realm (a frame, a worker)
  });

  it("is false for anything else", () => {
    expect(isDiskFull(new DOMException("no", "SecurityError"))).toBe(false);
    expect(isDiskFull(new Error("boom"))).toBe(false);
    expect(isDiskFull(null)).toBe(false);
    expect(isDiskFull("QuotaExceededError")).toBe(false);
  });
});

describe("backend space", () => {
  it("opfs and indexeddb report the whole site's usage and quota from the browser", async () => {
    const { storage } = manager({ usage: 1_000, quota: 10_000 });
    const opfs = new OpfsBackend({} as FileSystemDirectoryHandle, "dd-C.json", storage);
    const idb = new IndexedDbBackend("dd-C", new IDBFactory(), storage);
    const expected = { used: 1_000, free: 9_000, capacity: 10_000 };
    expect(await opfs.space()).toEqual(expected);
    expect(await idb.space()).toEqual(expected);
  });

  it("is null when the browser won't say", async () => {
    const opfs = new OpfsBackend({} as FileSystemDirectoryHandle, "dd-C.json", {} as StorageManager);
    expect(await opfs.space()).toBeNull();
    const { storage } = manager({});
    expect(await new OpfsBackend({} as FileSystemDirectoryHandle, "dd-C.json", storage).space()).toBeNull();
  });

  it("never reports less than nothing free (usage can pass the quota for a moment)", async () => {
    const { storage } = manager({ usage: 12, quota: 10 });
    expect(await new OpfsBackend({} as FileSystemDirectoryHandle, "dd-C.json", storage).space()).toEqual({ used: 12, free: 0, capacity: 10 });
  });

  it("localStorage counts every key on the site against its own small budget", async () => {
    localStorage.setItem("other", "12345");
    const c = new LocalStorageBackend("dd-C");
    await c.save("abc");
    const used = "other".length + "12345".length + "dd-C".length + "abc".length;
    expect(await c.space()).toEqual({ used, free: LOCAL_STORAGE_CAPACITY - used, capacity: LOCAL_STORAGE_CAPACITY });
  });

  it("memory keeps nothing, so it has no space to report", () => {
    expect((new MemoryBackend() as { space?: unknown }).space).toBeUndefined();
  });
});

describe("persistStorage", () => {
  it("asks the browser to keep the site's storage", async () => {
    const { storage, calls } = manager({}, false, true);
    expect(await persistStorage(storage)).toBe(true);
    expect(calls.persist).toBe(1);
  });

  it("doesn't ask again when it's already kept", async () => {
    const { storage, calls } = manager({}, true);
    expect(await persistStorage(storage)).toBe(true);
    expect(calls.persist).toBe(0);
  });

  it("is false when the browser says no, can't be asked, or throws", async () => {
    expect(await persistStorage(manager({}, false, false).storage)).toBe(false);
    expect(await persistStorage({} as StorageManager)).toBe(false);
    const throwing = { persisted: async () => { throw new Error("no"); } } as unknown as StorageManager;
    expect(await persistStorage(throwing)).toBe(false);
  });
});
