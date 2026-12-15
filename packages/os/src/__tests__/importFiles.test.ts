import { describe, expect, it, vi } from "vitest";
import { VirtualFS } from "../fs/VirtualFS";
import { droppedFiles, importFiles, isText, MAX_IMPORT, readDropped, readText, roomFor, uniqueName, withoutTooBig } from "../fs/importFiles";

/** A dropped folder or file, as the browser's entries give them. */
const fileEntry = (file: File) => ({ isFile: true, isDirectory: false, name: file.name, file: (ok: (f: File) => void) => ok(file) });
const dirEntry = (name: string, children: unknown[]) => {
  let given = false;
  return {
    isFile: false, isDirectory: true, name,
    // In batches, ending with an empty one, as browsers do
    createReader: () => ({ readEntries: (ok: (e: unknown[]) => void) => { ok(given ? [] : children); given = true; } }),
  };
};
const transfer = (entries: unknown[], files: File[] = [], extra: unknown[] = []) =>
  ({ types: ["Files"], items: [...entries.map((e) => ({ kind: "file", webkitGetAsEntry: () => e })), ...extra], files }) as unknown as DataTransfer;
const broken = (name: string) => ({ isFile: true, isDirectory: false, name, file: (_: unknown, fail: (e: Error) => void) => fail(new Error("locked")) });

describe("files dropped from the visitor's computer", () => {
  it("walks dropped folders, keeping their paths, and keeps an empty folder as a folder", async () => {
    const a = new File(["hi"], "a.txt");
    const b = new File(["x"], "b.png");
    const { dropped } = await droppedFiles(transfer([dirEntry("trip", [fileEntry(b), dirEntry("empty", [])]), fileEntry(a)]));
    expect(dropped.map((d) => d.path)).toEqual(["trip/b.png", "trip/empty/", "a.txt"]);
  });

  it("leaves out a link dragged along, keeping the folders", async () => {
    const b = new File(["x"], "b.png");
    const link = { kind: "string", webkitGetAsEntry: () => null };
    const { dropped } = await droppedFiles(transfer([dirEntry("trip", [fileEntry(b)])], [], [link]));
    expect(dropped.map((d) => d.path)).toEqual(["trip/b.png"]);
  });

  it("names what can't be read, and still brings the rest", async () => {
    const b = new File(["x"], "b.png");
    const { dropped, unreadable } = await droppedFiles(transfer([dirEntry("trip", [fileEntry(b), broken("locked.jpg")])]));
    expect(dropped.map((d) => d.path)).toEqual(["trip/b.png"]);
    expect(unreadable).toEqual(["trip/locked.jpg"]);
    const gone = new File(["x"], "gone.txt");
    gone.arrayBuffer = () => Promise.reject(new DOMException("gone", "NotReadableError"));
    const read = await readDropped([{ path: "gone.txt", file: gone }, { path: "b.png", file: b }]);
    expect(read.files.map((f) => f.path)).toEqual(["b.png"]);
    expect(read.unreadable).toEqual(["gone.txt"]);
  });

  it("falls back to the plain files where there are no entries", async () => {
    const a = new File(["hi"], "a.txt");
    const data = { types: ["Files"], items: [], files: [a] } as unknown as DataTransfer;
    expect(await droppedFiles(data)).toEqual({ dropped: [{ path: "a.txt", file: a }], unreadable: [] });
  });

  it("reads text as text and the rest as bytes", async () => {
    const out = await readDropped([
      { path: "note.txt", file: new File(["hello"], "note.txt", { lastModified: 5 }) },
      { path: "trip/pic.png", file: new File([new Uint8Array([0x89, 0, 1])], "pic.png", { lastModified: 6 }) },
      { path: "trip/empty/", file: new File([], "") },
    ]);
    expect(out.files).toEqual([
      { path: "note.txt", content: "hello", modified: 5 },
      { path: "trip/pic.png", content: new Uint8Array([0x89, 0, 1]), modified: 6 },
    ]);
    expect(out.folders).toEqual(["trip/empty"]);
    expect(out.unreadable).toEqual([]);
  });

  it("splits off what's too big, and knows the room the rest takes, before reading any of it", () => {
    const huge = new File(["x"], "film.mp4");
    Object.defineProperty(huge, "size", { value: MAX_IMPORT + 1 });
    const read = vi.spyOn(huge, "arrayBuffer");
    const small = { path: "a.txt", file: new File(["hello"], "a.txt") };
    const { fit, tooBig } = withoutTooBig([small, { path: "film.mp4", file: huge }]);
    expect(fit).toEqual([small]);
    expect(tooBig).toEqual(["film.mp4"]);
    expect(withoutTooBig([small], 4).tooBig).toEqual(["a.txt"]);
    expect(roomFor(fit)).toBe(5);
    expect(roomFor(fit, 32)).toBe(37);
    // Each folder counts once, the ones files are in too: trip, trip/deep, trip/empty
    const nested = [
      { path: "trip/deep/a.txt", file: new File(["ab"], "a.txt") },
      { path: "trip/deep/b.txt", file: new File(["c"], "b.txt") },
      { path: "trip/empty/", file: new File([], "") },
    ];
    expect(roomFor(nested, 32)).toBe(3 + 32 * (2 + 3));
    expect(read).not.toHaveBeenCalled();
  });
});

describe("telling text from bytes", () => {
  it("knows UTF-8 text from what isn't", () => {
    expect(isText(new TextEncoder().encode("plain text, café\n"))).toBe(true);
    expect(isText(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))).toBe(false); // a PNG
    expect(isText(new Uint8Array([0xff, 0xfe, 0x41]))).toBe(false);
    expect(isText(new Uint8Array([]))).toBe(true);
  });

  it("reads text saved the old ways: UTF-16 with its mark, and ANSI files with a text extension", () => {
    expect(readText("u.txt", new Uint8Array([0xff, 0xfe, 0x68, 0, 0xe9, 0]))).toBe("hé");
    expect(readText("u.txt", new Uint8Array([0xfe, 0xff, 0, 0x68, 0, 0xe9]))).toBe("hé");
    expect(readText("café.txt", new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe("café");
    expect(readText("link.URL", new Uint8Array([0x55, 0xe9]))).toBe("Ué");
    expect(readText("photo.png", new Uint8Array([0x63, 0xe9]))).toBeNull();
    expect(readText("x.txt", new Uint8Array([0x63, 0, 0xe9]))).toBeNull();
    // Starts like UTF-16 but isn't: an odd length, or a lone surrogate
    expect(readText("song.mp2", new Uint8Array([0xff, 0xfe, 0x41]))).toBeNull();
    expect(readText("data.bin", new Uint8Array([0xff, 0xfe, 0x00, 0xd8, 0x41, 0x00]))).toBeNull();
    // An app's own text extensions
    expect(readText("x.nfo", new Uint8Array([0x63, 0xe9]), ["nfo"])).toBe("cé");
    expect(readText("x.txt", new Uint8Array([0x63, 0xe9]), ["nfo"])).toBeNull();
  });
});

describe("uniqueName", () => {
  it("keeps a free name, and numbers a taken one as Windows did, case ignored", () => {
    expect(uniqueName("New Folder", ["Other"])).toBe("New Folder");
    expect(uniqueName("New Folder", ["new folder", "New Folder (2)"])).toBe("New Folder (3)");
    expect(uniqueName("notes.txt", ["notes.txt"])).toBe("notes (2).txt");
    expect(uniqueName(".env", [".env"])).toBe(".env (2)");
  });
});

describe("importFiles", () => {
  const fsWith = () => {
    const fs = new VirtualFS();
    fs.mkdir("/docs");
    fs.writeFile("/docs/readme.txt", "old");
    return fs;
  };

  it("copies files and folders in, renaming what's taken at the top, keeping names inside", () => {
    const fs = fsWith();
    const tops = importFiles(fs, "/docs", [
      { path: "readme.txt", content: "new" },
      { path: "trip/readme.txt", content: "inside" },
      { path: "pic.png", content: new Uint8Array([1, 2]) },
    ], ["trip/empty"]);
    expect(tops).toEqual(["/docs/trip", "/docs/readme (2).txt", "/docs/pic.png"]);
    expect(fs.readFile("/docs/readme.txt")).toBe("old");
    expect(fs.readFile("/docs/readme (2).txt")).toBe("new");
    expect(fs.readFile("/docs/trip/readme.txt")).toBe("inside");
    expect(fs.ls("/docs/trip/empty")).toEqual([]);
    expect(fs.readBytes("/docs/pic.png")).toEqual(new Uint8Array([1, 2]));
  });

  it("never gives two of them the same name, even one named like another's new name", () => {
    const fs = fsWith();
    importFiles(fs, "/docs", [{ path: "readme.txt", content: "one" }, { path: "readme (2).txt", content: "two" }]);
    expect(fs.readFile("/docs/readme (2).txt")).toBe("one");
    expect(fs.readFile("/docs/readme (2) (2).txt")).toBe("two");
  });

  it("brings in two files of the same name, and puts folders of the same name together", () => {
    const fs = new VirtualFS();
    const tops = importFiles(fs, "/", [
      { path: "IMG_0001.jpg", content: "first" },
      { path: "IMG_0001.jpg", content: "second" },
      { path: "trip/a.txt", content: "a" },
      { path: "trip/b.txt", content: "b" },
    ]);
    expect(tops).toEqual(["/IMG_0001.jpg", "/IMG_0001 (2).jpg", "/trip"]);
    expect(fs.readFile("/IMG_0001.jpg")).toBe("first");
    expect(fs.readFile("/IMG_0001 (2).jpg")).toBe("second");
    expect(fs.ls("/trip").map((n) => n.name).sort()).toEqual(["a.txt", "b.txt"]);
  });

  it("avoids the names it's told are taken, and copies into the top folder", () => {
    const fs = new VirtualFS();
    expect(importFiles(fs, "/", [{ path: "My Documents", content: "x" }], [], ["My Documents"])).toEqual(["/My Documents (2)"]);
  });
});
