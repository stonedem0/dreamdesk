import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalStorageBackend, MemoryBackend } from "../fs/backends";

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
