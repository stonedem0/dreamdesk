import { describe, expect, it } from "vitest";
import { MemoryBackend } from "../fs/backends";
import { fromBase64, toBase64 } from "../fs/base64";
import { Floppy, FLOPPY_CAPACITY } from "../fs/Floppy";
import { fileSize, isBinary, VirtualFS } from "../fs/VirtualFS";
import { cp437, executeCommand } from "../shell/ShellEngine";
import { zipFiles } from "../fs/zip";
import { Volume } from "../fs/Volume";

// A PNG's first bytes: \x89PNG\r\n, then Ctrl+Z, then more
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const big = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7) & 0xff);
// toEqual walks big arrays one element at a time (seconds for a photo): compare the bytes directly
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

describe("binary files", () => {
  it("hold bytes, kept whole; text files stay text", () => {
    const fs = new VirtualFS();
    fs.writeFile("/photo.png", PNG);
    fs.writeFile("/note.txt", "café");
    expect(fs.readBytes("/photo.png")).toEqual(PNG);
    expect(isBinary(fs.stat("/photo.png"))).toBe(true);
    expect(isBinary(fs.stat("/note.txt"))).toBe(false);
    expect(fs.readFile("/note.txt")).toBe("café");
    expect(fs.readBytes("/note.txt")).toEqual(new TextEncoder().encode("café"));
    expect(fileSize(fs.stat("/photo.png"))).toBe(16);
    expect(fileSize(fs.stat("/note.txt"))).toBe(5);
    fs.writeFile("/note.txt", PNG);
    expect(isBinary(fs.stat("/note.txt"))).toBe(true);
  });

  it("save and load back byte for byte, and trees saved before binary files load as they were", () => {
    const fs = new VirtualFS();
    fs.mkdir("/pics");
    fs.writeFile("/pics/big.jpg", big(300_000));
    fs.writeFile("/note.txt", "hi");
    const saved = fs.serialize();
    const back = new VirtualFS();
    back.deserialize(saved);
    expect(same(back.readBytes("/pics/big.jpg") as Uint8Array, big(300_000))).toBe(true);
    expect(back.readFile("/note.txt")).toBe("hi");
    expect(isBinary(back.stat("/note.txt"))).toBe(false);

    const old = new VirtualFS();
    old.deserialize(JSON.stringify({ kind: "dir", name: "", created: 1, modified: 1, children: {
      "a.txt": { kind: "file", name: "a.txt", content: "from before", created: 1, modified: 1 },
    } }));
    expect(old.readFile("/a.txt")).toBe("from before");
    expect(isBinary(old.stat("/a.txt"))).toBe(false);
  });

  it("one damaged file loads empty and is named, and the rest of the drive loads as it was", async () => {
    const tree = JSON.stringify({ kind: "dir", name: "", created: 1, modified: 1, children: {
      pics: { kind: "dir", name: "pics", created: 1, modified: 1, children: {
        "bad.png": { kind: "file", name: "bad.png", encoding: "base64", content: "@@not base64@@", created: 1, modified: 1 },
        "good.png": { kind: "file", name: "good.png", encoding: "base64", content: toBase64(PNG), created: 1, modified: 1 },
      } },
      "note.txt": { kind: "file", name: "note.txt", content: "still here", created: 1, modified: 1 },
    } });
    const fs = new VirtualFS();
    fs.deserialize(tree);
    expect(fs.damaged).toEqual(["/pics/bad.png"]);
    expect(fs.readBytes("/pics/bad.png")).toEqual(new Uint8Array(0));
    expect(fs.readBytes("/pics/good.png")).toEqual(PNG);
    expect(fs.readFile("/note.txt")).toBe("still here");

    // On a volume: it mounts with everything, so the next save doesn't empty the drive
    const backend = new MemoryBackend();
    await backend.save(tree);
    const volume = new Volume({ letter: "C", label: "", kind: "hard-disk", backend });
    await volume.mount();
    expect(volume.loadError).toBeNull();
    expect(volume.fs.readFile("/note.txt")).toBe("still here");
    expect(volume.fs.damaged).toEqual(["/pics/bad.png"]);
  });

  it("never share bytes: not between two files, nor with whoever wrote or read them", () => {
    const fs = new VirtualFS();
    const mine = PNG.slice();
    fs.writeFile("/a.png", mine);
    mine[0] = 0;
    expect(fs.readBytes("/a.png")[0]).toBe(0x89);
    fs.readBytes("/a.png")[1] = 0;
    expect(fs.readBytes("/a.png")).toEqual(PNG);
    const c = new VirtualFS();
    c.writeFile("/x.png", PNG);
    const a = new VirtualFS();
    executeCommand("copy x.png a:\\", { fs: c, cwd: "/", drives: { C: { fs: c }, A: { fs: a } } });
    expect(a.stat("/x.png")).not.toBe(c.stat("/x.png"));
    expect((a.stat("/x.png") as { content: Uint8Array }).content).not.toBe((c.stat("/x.png") as { content: Uint8Array }).content);
  });

  it("base64 round-trips every byte, in pieces big enough to need chunking", () => {
    const bytes = big(100_000);
    expect(same(fromBase64(toBase64(bytes)) as Uint8Array, bytes)).toBe(true);
    expect(toBase64(new Uint8Array([0, 255]))).toBe("AP8=");
  });
});

describe("binary files in the shell", () => {
  const drives = () => {
    const c = new VirtualFS();
    c.mkdir("/pics");
    c.writeFile("/pics/photo.png", PNG);
    c.writeFile("/pics/big.jpg", big(2_097_152));
    const a = new VirtualFS();
    return { c, a, ctx: { fs: c, cwd: "/pics", drives: { C: { fs: c }, A: { fs: a, bytesFree: FLOPPY_CAPACITY } } } };
  };

  it("DIR shows their real sizes", () => {
    const { ctx } = drives();
    const lines = executeCommand("dir", ctx).lines.join("\n");
    expect(lines).toMatch(/2,097,152 big\.jpg/);
    expect(lines).toMatch(/16 photo\.png/);
  });

  it("TYPE prints them as DOS did: code page 437, up to the first Ctrl+Z", () => {
    const { ctx } = drives();
    expect(executeCommand("type photo.png", ctx).lines).toEqual(["ëPNG", ""]);
    expect(cp437(new Uint8Array([1, 2, 0xb0, 0xdb, 0x41, 0x7f]))).toBe("☺☻░█A⌂");
    expect(cp437(big(10_000)).length).toBeLessThanOrEqual(2048);
  });

  it("COPY and MOVE keep them whole between drives, and refuse what doesn't fit", () => {
    const { c, a, ctx } = drives();
    expect(executeCommand("copy photo.png a:\\", ctx).lines).toEqual(["        1 file(s) copied"]);
    expect(a.readBytes("/photo.png")).toEqual(PNG);
    expect(isBinary(a.stat("/photo.png"))).toBe(true);
    expect(executeCommand("copy big.jpg a:\\", ctx).lines[0]).toBe("Insufficient disk space");
    executeCommand("move a:\\photo.png c:\\moved.png", ctx);
    expect(c.readBytes("/moved.png")).toEqual(PNG);
    expect(a.exists("/photo.png")).toBe(false);
  });
});

describe("binary files on a floppy and in its zip", () => {
  it("go on the disk, counted by their bytes (not their base64), and come back whole", async () => {
    const floppy = new Floppy({ backend: new MemoryBackend() });
    // A photo of 1.2 MB: 1.6 MB as base64, but it fits a 1.44 MB disk, as it did
    await floppy.insert([{ path: "photo.jpg", content: big(1_200_000) }, { path: "note.txt", content: "hi" }]);
    expect(same(floppy.volume!.fs.readBytes("/photo.jpg") as Uint8Array, big(1_200_000))).toBe(true);
    const space = await floppy.volume!.space();
    expect(space!.used).toBe(1_200_000 + 2 + 2 * 32);
    const out = await floppy.eject();
    expect(same(out.find((f) => f.path === "photo.jpg")!.content as Uint8Array, big(1_200_000))).toBe(true);
  });

  it("still in the drive after a reload, bytes and all", async () => {
    const backend = new MemoryBackend();
    await new Floppy({ backend }).insert([{ path: "photo.png", content: PNG }]);
    const again = new Floppy({ backend });
    await again.mount();
    expect(again.volume!.fs.readBytes("/photo.png")).toEqual(PNG);
  });

  it("don't go in when the bytes don't fit", async () => {
    const floppy = new Floppy({ backend: new MemoryBackend() });
    await expect(floppy.insert([{ path: "big.jpg", content: big(FLOPPY_CAPACITY) }])).rejects.toThrow("don't fit");
    expect(floppy.inserted).toBe(false);
  });

  it("zip as their bytes", () => {
    const zip = zipFiles([{ path: "photo.png", content: PNG }]);
    const at = zip.indexOf(0x89);
    expect(zip.subarray(at, at + PNG.length)).toEqual(PNG);
  });
});
