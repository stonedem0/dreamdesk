import { describe, expect, it } from "vitest";
import { BundleBackend, MemoryBackend, type VolumeBackend } from "../fs/backends";
import { Floppy } from "../fs/Floppy";
import { VirtualFS } from "../fs/VirtualFS";
import { checkLabel, Volume } from "../fs/Volume";
import { executeCommand, type ShellContext } from "../shell/ShellEngine";

const disk = (backend: VolumeBackend = new MemoryBackend(), label = "") =>
  new Volume({ letter: "D", label, kind: "hard-disk", backend, saveDelay: 60_000 });

describe("a disk's name", () => {
  it("is the one it was made with until it's renamed, and is kept with its files", async () => {
    const backend = new MemoryBackend();
    const d = disk(backend, "DATA");
    await d.mount();
    expect(d.label).toBe("DATA");
    d.rename(" games ");
    expect(d.label).toBe("games");
    await d.flush();
    const again = disk(backend, "DATA");
    await again.mount();
    expect(again.label).toBe("games");
    // No name is a name too: it doesn't go back to the one it was made with
    again.rename("");
    await again.flush();
    const third = disk(backend, "DATA");
    await third.mount();
    expect(third.label).toBe("");
  });

  it("is saved when it changes, like a file", async () => {
    const backend = new MemoryBackend();
    const d = disk(backend);
    await d.mount();
    d.rename("photos");
    await d.flush();
    expect(JSON.parse((await backend.load())!).name).toBe("photos");
  });

  it("reads a disk saved before disks had names as one without a name", async () => {
    const fs = new VirtualFS();
    fs.writeFile("/a.txt", "a");
    const d = disk(new MemoryBackend(fs.serialize()), "DATA");
    await d.mount();
    expect(d.label).toBe("");
  });

  it("is refused as DOS refused it: too long, or with characters a label can't have", async () => {
    const d = disk();
    await d.mount();
    expect(() => d.rename("twelve chars")).toThrow("Too many characters in volume label");
    expect(() => d.rename("a.b")).toThrow("Invalid characters in volume label");
    expect(() => d.rename("c:")).toThrow("Invalid characters in volume label");
    expect(() => d.rename("a\\b")).toThrow("Invalid characters in volume label");
    expect(() => d.rename("a\tb")).toThrow("Invalid characters in volume label");
    expect(d.label).toBe("");
    expect(checkLabel("eleven char")).toBe("eleven char");
  });

  it("keeps the name it was made with on a disk moved over from its old copy", async () => {
    const backend = new MemoryBackend();
    const old = new VirtualFS();
    old.writeFile("/a.txt", "a");
    const d = new Volume({ letter: "C", label: "DREAMDESK", kind: "hard-disk", backend, legacy: () => old.serialize() });
    await d.mount();
    expect(d.label).toBe("DREAMDESK");
    const again = disk(backend);
    await again.mount();
    expect(again.label).toBe("DREAMDESK");
    expect(again.fs.readFile("/a.txt")).toBe("a");
  });

  it("can't be renamed on a disk that couldn't be read, which shows the name it was made with", async () => {
    const d = disk({ name: "indexeddb", load: async () => { throw new Error("unreadable"); }, save: async () => {} }, "DATA");
    await d.mount();
    expect(d.label).toBe("DATA");
    expect(() => d.rename("games")).toThrow("couldn't be read");
    expect(d.label).toBe("DATA");
  });

  it("can't change on a CD", async () => {
    const cd = new Volume({ letter: "E", label: "DREAMDESK_CD", kind: "cd-rom", readOnly: true, backend: new BundleBackend(() => new VirtualFS().serialize()) });
    await cd.mount();
    expect(() => cd.rename("mine")).toThrow("Access denied");
    expect(cd.label).toBe("DREAMDESK_CD");
  });

  it("goes with a floppy: a new disk has none", async () => {
    const backend = new MemoryBackend();
    const a = new Floppy({ backend, saveDelay: 60_000 });
    await a.mount();
    await a.insert([{ path: "a.txt", content: "a" }]);
    a.volume!.rename("mixtape");
    await a.volume!.flush();
    const again = new Floppy({ backend, saveDelay: 60_000 });
    await again.mount();
    expect(again.volume!.label).toBe("mixtape");
    await again.eject();
    await again.insert([{ path: "b.txt", content: "b" }]);
    expect(again.volume!.label).toBe("");
  });
});

describe("LABEL", () => {
  const ctxFor = (d: Volume, cd: Volume): ShellContext => ({
    fs: d.fs, cwd: "/", drive: "D", label: d.label,
    drives: { E: { fs: cd.fs, label: cd.label, readOnly: () => true } },
  });

  it("shows a disk's name, gives it one, and refuses what DOS refused", async () => {
    const d = disk(new MemoryBackend(), "DATA");
    await d.mount();
    const cd = new Volume({ letter: "E", label: "DREAMDESK_CD", kind: "cd-rom", readOnly: true, backend: new BundleBackend(() => new VirtualFS().serialize()) });
    await cd.mount();
    expect(executeCommand("label", ctxFor(d, cd)).lines).toEqual([" Volume in drive D is DATA"]);
    expect(executeCommand("label games", ctxFor(d, cd)).lines).toEqual([]);
    expect(d.label).toBe("games");
    expect(executeCommand("label d: old games", ctxFor(d, cd)).lines).toEqual([]);
    expect(d.label).toBe("old games");
    expect(executeCommand("label far too long name", ctxFor(d, cd)).lines).toEqual(["Too many characters in volume label"]);
    expect(executeCommand("label e:", ctxFor(d, cd)).lines).toEqual([" Volume in drive E is DREAMDESK_CD"]);
    expect(executeCommand("label e: mine", ctxFor(d, cd)).lines).toEqual(["Access denied"]);
    expect(executeCommand("label f: x", ctxFor(d, cd)).lines).toEqual(["Invalid drive specification"]);
    // A drive the host keeps from changing
    const locked = { ...ctxFor(d, cd), readOnly: () => true };
    expect(executeCommand("label kept", locked).lines).toEqual(["Access denied"]);
    expect(d.label).toBe("old games");
  });
});
