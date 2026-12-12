import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryBackend, type VolumeBackend } from "../fs/backends";
import { VirtualFS } from "../fs/VirtualFS";
import { Volume, type VolumeOptions } from "../fs/Volume";

/** A saved tree with one file in it. */
function tree(file = "readme.txt", content = "hi") {
  const fs = new VirtualFS();
  fs.writeFile(`/${file}`, content);
  return fs.serialize();
}

const volume = (backend: VolumeBackend, opts: Partial<VolumeOptions> = {}) =>
  new Volume({ letter: "C", label: "DREAMDESK", kind: "hard-disk", backend, ...opts });

/** A backend whose saves wait until the test lets them finish, and that counts them. */
function slowBackend() {
  let data: string | null = null;
  let inFlight = 0;
  let maxInFlight = 0;
  const pending: (() => void)[] = [];
  const saved: string[] = [];
  const backend: VolumeBackend = {
    name: "memory",
    load: async () => data,
    save: (d) => new Promise<void>((resolve) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      pending.push(() => { data = d; saved.push(d); inFlight--; resolve(); });
    }),
  };
  return { backend, saved, finishNext: () => pending.shift()?.(), get maxInFlight() { return maxInFlight; }, get waiting() { return pending.length; } };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Volume: mounting", () => {
  it("loads what the backend has", async () => {
    const c = volume(new MemoryBackend(tree("a.txt", "A")));
    expect(c.mounted).toBe(false);
    await c.mount();
    expect(c.mounted).toBe(true);
    expect(c.fs.readFile("/a.txt")).toBe("A");
    expect(c.letter).toBe("C");
    expect(c.kind).toBe("hard-disk");
  });

  it("moves the old saved files over when the backend is empty, and leaves the old copy alone", async () => {
    const backend = new MemoryBackend();
    const legacy = vi.fn(() => tree("old.txt", "kept"));
    const c = volume(backend, { legacy });
    await c.mount();
    expect(legacy).toHaveBeenCalledTimes(1);
    expect(c.fs.readFile("/old.txt")).toBe("kept");
    expect(JSON.parse((await backend.load())!).children["old.txt"].content).toBe("kept");
  });

  it("ignores the old files when the backend already has its own", async () => {
    const legacy = vi.fn(() => tree("old.txt"));
    const c = volume(new MemoryBackend(tree("new.txt")), { legacy });
    await c.mount();
    expect(legacy).not.toHaveBeenCalled();
    expect(c.fs.exists("/old.txt")).toBe(false);
  });

  it("treats an empty saved file like nothing saved", async () => {
    const c = volume(new MemoryBackend(""), { legacy: () => tree("old.txt") });
    await c.mount();
    expect(c.fs.exists("/old.txt")).toBe(true);
  });

  it("keeps the old files in memory and reports it when the move can't be saved", async () => {
    const full = new DOMException("full", "QuotaExceededError");
    const backend: VolumeBackend = { name: "memory", load: async () => null, save: async () => { throw full; } };
    const c = volume(backend, { legacy: () => tree("old.txt", "kept") });
    const errors: unknown[] = [];
    c.onSaveError((e) => errors.push(e));
    await c.mount();
    expect(c.fs.readFile("/old.txt")).toBe("kept");
    expect(errors).toEqual([full]);
  });

  it("reports it when the moved files read back differently", async () => {
    let data: string | null = null;
    const backend: VolumeBackend = { name: "memory", load: async () => (data === null ? null : "{}"), save: async (d) => { data = d; } };
    const c = volume(backend, { legacy: () => tree("old.txt", "kept") });
    const errors: unknown[] = [];
    c.onSaveError((e) => errors.push(e));
    await c.mount();
    expect(c.fs.readFile("/old.txt")).toBe("kept");
    expect(errors).toHaveLength(1);
  });

  it("starts empty, and says why, when what's saved can't be read", async () => {
    const c = volume(new MemoryBackend("not json"), { legacy: () => "also not json" });
    await c.mount();
    expect(c.mounted).toBe(true);
    expect(c.fs.ls("/")).toEqual([]);
    expect(c.loadError).toBeInstanceOf(Error);
  });

  it("uses the old files when what's saved can't be read but they can", async () => {
    const c = volume(new MemoryBackend("not json"), { legacy: () => tree("old.txt", "kept") });
    await c.mount();
    expect(c.fs.readFile("/old.txt")).toBe("kept");
  });

  it("still mounts when the storage itself can't be read, and then never saves over it", async () => {
    const broken = new DOMException("gone", "NotReadableError");
    const backend: VolumeBackend = { name: "opfs", load: async () => { throw broken; }, save: vi.fn(async () => {}) };
    const c = volume(backend, { legacy: () => tree("old.txt") });
    await c.mount();
    expect(c.mounted).toBe(true);
    expect(c.loadError).toBe(broken);
    expect(c.fs.ls("/")).toEqual([]); // not the old copy either: the real files may still be on the drive
    c.fs.writeFile("/a.txt", "x");
    await vi.advanceTimersByTimeAsync(1000);
    await c.flush();
    expect(backend.save).not.toHaveBeenCalled();
  });

  it("has no load error when it loads fine", async () => {
    const c = volume(new MemoryBackend(tree()));
    await c.mount();
    expect(c.loadError).toBeNull();
  });

  it("mounting twice loads once", async () => {
    const backend = new MemoryBackend(tree());
    const load = vi.spyOn(backend, "load");
    const c = volume(backend);
    await Promise.all([c.mount(), c.mount()]);
    await c.mount();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("Volume: saving", () => {
  it("saves once, 300 ms after a burst of changes", async () => {
    const backend = new MemoryBackend();
    const save = vi.spyOn(backend, "save");
    const c = volume(backend);
    await c.mount();
    c.fs.writeFile("/a.txt", "1");
    c.fs.writeFile("/b.txt", "2");
    c.fs.writeFile("/a.txt", "3");
    await vi.advanceTimersByTimeAsync(299);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(JSON.parse((await backend.load())!).children["a.txt"].content).toBe("3");
  });

  it("never runs two saves at once, and saves a change made during a save after it", async () => {
    const slow = slowBackend();
    const c = volume(slow.backend);
    await c.mount();
    c.fs.writeFile("/a.txt", "first");
    await vi.advanceTimersByTimeAsync(300);
    expect(slow.waiting).toBe(1);
    c.fs.writeFile("/a.txt", "second");
    await vi.advanceTimersByTimeAsync(300);
    expect(slow.maxInFlight).toBe(1);
    slow.finishNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(slow.waiting).toBe(1);
    slow.finishNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(slow.maxInFlight).toBe(1);
    expect(JSON.parse(slow.saved[slow.saved.length - 1]).children["a.txt"].content).toBe("second");
  });

  it("tells every listener when a save fails, keeps the files, and tries again on the next change", async () => {
    const full = new DOMException("full", "QuotaExceededError");
    let fail = true;
    const backend = new MemoryBackend();
    const save = vi.spyOn(backend, "save").mockImplementation(async () => { if (fail) throw full; });
    const c = volume(backend);
    await c.mount();
    const a: unknown[] = [];
    const b: unknown[] = [];
    c.onSaveError((e) => a.push(e));
    const stop = c.onSaveError((e) => b.push(e));
    c.fs.writeFile("/a.txt", "x");
    await vi.advanceTimersByTimeAsync(300);
    expect(a).toEqual([full]);
    expect(b).toEqual([full]);
    expect(c.fs.readFile("/a.txt")).toBe("x");
    stop();
    fail = false;
    c.fs.writeFile("/a.txt", "y");
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(2);
    expect(a).toHaveLength(1);
  });

  it("tells onSaved listeners after each save that worked, and not after one that failed", async () => {
    let fail = false;
    const backend = new MemoryBackend();
    vi.spyOn(backend, "save").mockImplementation(async () => { if (fail) throw new Error("full"); });
    const c = volume(backend);
    await c.mount();
    const saved = vi.fn();
    const stop = c.onSaved(saved);
    c.fs.writeFile("/a.txt", "1");
    await vi.advanceTimersByTimeAsync(300);
    expect(saved).toHaveBeenCalledTimes(1);
    fail = true;
    c.fs.writeFile("/a.txt", "2");
    await vi.advanceTimersByTimeAsync(300);
    expect(saved).toHaveBeenCalledTimes(1);
    stop();
    fail = false;
    c.fs.writeFile("/a.txt", "3");
    await vi.advanceTimersByTimeAsync(300);
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it("flush saves pending changes right away", async () => {
    const backend = new MemoryBackend();
    const c = volume(backend);
    await c.mount();
    c.fs.writeFile("/a.txt", "now");
    await c.flush();
    expect(JSON.parse((await backend.load())!).children["a.txt"].content).toBe("now");
  });

  it("flush with nothing pending doesn't save", async () => {
    const backend = new MemoryBackend(tree());
    const save = vi.spyOn(backend, "save");
    const c = volume(backend);
    await c.mount();
    await c.flush();
    expect(save).not.toHaveBeenCalled();
  });

  it("a read-only volume never saves: its files can be read, never changed", async () => {
    const backend = new MemoryBackend(tree());
    const save = vi.spyOn(backend, "save");
    const d = volume(backend, { letter: "D", kind: "cd-rom", readOnly: true });
    await d.mount();
    expect(d.fs.readOnly).toBe(true);
    expect(d.fs.readFile("/readme.txt")).toBe("hi");
    expect(() => d.fs.writeFile("/x.txt", "x")).toThrow("Access denied");
    await vi.advanceTimersByTimeAsync(1000);
    await d.flush();
    expect(save).not.toHaveBeenCalled();
  });
});

describe("Volume: space", () => {
  it("is full after a save fails for lack of space, and not after the next save works", async () => {
    let fail = true;
    const backend = new MemoryBackend();
    vi.spyOn(backend, "save").mockImplementation(async () => { if (fail) throw new DOMException("full", "QuotaExceededError"); });
    const c = volume(backend);
    await c.mount();
    expect(c.diskFull).toBe(false);
    c.fs.writeFile("/a.txt", "1");
    await vi.advanceTimersByTimeAsync(300);
    expect(c.diskFull).toBe(true);
    fail = false;
    c.fs.rm("/a.txt");
    await vi.advanceTimersByTimeAsync(300);
    expect(c.diskFull).toBe(false);
  });

  it("isn't full when a save fails for another reason", async () => {
    const backend = new MemoryBackend();
    vi.spyOn(backend, "save").mockRejectedValue(new DOMException("no", "SecurityError"));
    const c = volume(backend);
    await c.mount();
    c.fs.writeFile("/a.txt", "1");
    await vi.advanceTimersByTimeAsync(300);
    expect(c.diskFull).toBe(false);
  });

  it("asks its backend how much space there is", async () => {
    const backend: VolumeBackend = { name: "opfs", load: async () => null, save: async () => {}, space: async () => ({ used: 1, free: 2, capacity: 3 }) };
    expect(await volume(backend).space()).toEqual({ used: 1, free: 2, capacity: 3 });
  });

  it("has no space to report on memory, or when the backend can't say", async () => {
    expect(await volume(new MemoryBackend()).space()).toBeNull();
    const broken: VolumeBackend = { name: "opfs", load: async () => null, save: async () => {}, space: async () => { throw new Error("no"); } };
    expect(await volume(broken).space()).toBeNull();
  });

  it("says when nothing it saves will last past the page", () => {
    expect(volume(new MemoryBackend()).saves).toBe(false);
    expect(volume({ name: "opfs", load: async () => null, save: async () => {} }).saves).toBe(true);
    expect(volume({ name: "opfs", load: async () => null, save: async () => {} }, { readOnly: true }).saves).toBe(false);
  });
});
