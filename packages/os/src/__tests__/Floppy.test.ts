import { describe, expect, it, vi } from "vitest";
import { MemoryBackend } from "../fs/backends";
import { Floppy, FLOPPY_CAPACITY } from "../fs/Floppy";

const files = [
  { path: "readme.txt", content: "hello", modified: Date.UTC(1998, 5, 25) },
  { path: "notes/todo.txt", content: "milk" },
];

describe("Floppy", () => {
  it("starts empty, and a disk goes in with its files, folders and dates", async () => {
    const a = new Floppy({ backend: new MemoryBackend() });
    await a.mount();
    expect(a.inserted).toBe(false);
    expect(a.volume).toBeNull();
    const changed = vi.fn();
    a.onChange(changed);
    await a.insert(files);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(a.inserted).toBe(true);
    const disk = a.volume!;
    expect(disk.letter).toBe("A");
    expect(disk.kind).toBe("floppy");
    expect(disk.fs.readFile("/readme.txt")).toBe("hello");
    expect(disk.fs.readFile("/notes/todo.txt")).toBe("milk");
    expect(disk.fs.stat("/readme.txt").modified).toBe(Date.UTC(1998, 5, 25));
  });

  it("is still in the drive after a reload, with what was written on it", async () => {
    vi.useFakeTimers();
    const backend = new MemoryBackend();
    const first = new Floppy({ backend });
    await first.insert(files);
    first.volume!.fs.writeFile("/new.txt", "written on the disk");
    await vi.advanceTimersByTimeAsync(300);
    vi.useRealTimers();

    const again = new Floppy({ backend });
    await again.mount();
    expect(again.volume!.fs.readFile("/new.txt")).toBe("written on the disk");
  });

  it("ejects: gives back every file to download, saved or not, and the drive is empty, after a reload too", async () => {
    const backend = new MemoryBackend();
    const a = new Floppy({ backend, saveDelay: 60_000 });
    await a.insert(files);
    a.volume!.fs.writeFile("/notes/todo.txt", "milk, eggs");
    const changed = vi.fn();
    a.onChange(changed);
    const out = await a.eject();
    expect(out.map((f) => [f.path, f.content])).toEqual([["readme.txt", "hello"], ["notes/todo.txt", "milk, eggs"]]);
    expect(out[0].modified).toBe(Date.UTC(1998, 5, 25));
    expect(a.inserted).toBe(false);
    expect(changed).toHaveBeenCalled();
    expect(await a.eject()).toEqual([]);

    const again = new Floppy({ backend });
    await again.mount();
    expect(again.inserted).toBe(false);
  });

  it("holds 1.44 MB: files that don't fit don't go in, and a disk filled up says so", async () => {
    expect(FLOPPY_CAPACITY).toBe(1_457_664);
    const a = new Floppy({ backend: new MemoryBackend(), capacity: 1000 });
    await expect(a.insert([{ path: "big.txt", content: "x".repeat(2000) }])).rejects.toMatchObject({ name: "QuotaExceededError" });
    expect(a.inserted).toBe(false);

    await a.insert([{ path: "small.txt", content: "x" }]);
    const space = await a.volume!.space();
    expect(space!.capacity).toBe(1000);
    expect(space!.used + space!.free).toBe(1000);
    const failed = vi.fn();
    a.volume!.onSaveError(failed);
    a.volume!.fs.writeFile("/big.txt", "x".repeat(2000));
    await a.volume!.flush();
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ name: "QuotaExceededError" }));
    expect(a.volume!.diskFull).toBe(true);
  });

  it("takes one disk at a time", async () => {
    const a = new Floppy({ backend: new MemoryBackend() });
    await a.insert(files);
    await expect(a.insert(files)).rejects.toThrow("There is already a disk in drive A");
  });

  it("is empty when its storage can't be read", async () => {
    const a = new Floppy({ backend: { name: "opfs", load: async () => { throw new Error("no"); }, save: async () => {} } });
    await a.mount();
    expect(a.inserted).toBe(false);
  });
});
