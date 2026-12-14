import { describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { IndexedDbBackend, MemoryBackend, OpfsBackend, type BlobStore, type VolumeBackend } from "../fs/backends";
import { toBase64 } from "../fs/base64";
import { Volume } from "../fs/Volume";
import { blobsIn, VirtualFS } from "../fs/VirtualFS";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SONG = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 1, 2, 3]);
const volumeOn = (backend: VolumeBackend) => new Volume({ letter: "C", label: "", kind: "hard-disk", backend, saveDelay: 60_000 });

/** A memory backend whose every step is written down, in order, and whose blob store can be made to fail. */
function recorded() {
  const backend = new MemoryBackend();
  const log: string[] = [];
  const store = backend.blobs;
  const fail = { put: false, delete: false };
  const blobs: BlobStore = {
    get: (id) => store.get(id),
    list: () => store.list(),
    put: async (id, bytes) => { log.push(`put ${id}`); if (fail.put) throw new DOMException("full", "QuotaExceededError"); await store.put(id, bytes); },
    delete: async (id) => { log.push(`delete ${id}`); if (fail.delete) throw new Error("busy"); await store.delete(id); },
  };
  const wrapped: VolumeBackend = {
    name: "memory", blobs,
    load: () => backend.load(),
    save: async (data) => { log.push("tree"); await backend.save(data); },
  };
  return { backend: wrapped, store, log, fail };
}

describe("a file system's snapshot", () => {
  it("keeps binary files' bytes apart, by an id that stays while the bytes do", () => {
    const fs = new VirtualFS();
    fs.writeFile("/photo.png", PNG);
    fs.writeFile("/note.txt", "hi");
    const first = fs.snapshot();
    expect(first.tree).not.toContain(toBase64(PNG));
    expect(first.tree).toContain('"content":"hi"');
    const [id] = blobsIn(first.tree);
    expect(first.blobs.get(id)).toEqual(PNG);

    fs.mv("/photo.png", "/renamed.png");
    expect(blobsIn(fs.snapshot().tree)).toEqual([id]);
    fs.writeFile("/renamed.png", SONG);
    expect(blobsIn(fs.snapshot().tree)).not.toEqual([id]);
  });

  it("loads back with its bytes, and a file whose bytes are missing loads empty and is named", () => {
    const fs = new VirtualFS();
    fs.writeFile("/a.png", PNG);
    fs.writeFile("/b.mp3", SONG);
    const { tree, blobs } = fs.snapshot();
    const back = new VirtualFS();
    back.deserialize(tree, blobs);
    expect(back.readBytes("/a.png")).toEqual(PNG);
    expect(back.damaged).toEqual([]);
    // The same bytes keep their id, so a volume doesn't write them again
    expect(back.snapshot().tree).toBe(tree);

    const [, songId] = blobsIn(tree);
    const partial = new Map(blobs);
    partial.delete(songId);
    back.deserialize(tree, partial);
    expect(back.damaged).toEqual(["/b.mp3"]);
    expect(back.readBytes("/b.mp3")).toEqual(new Uint8Array(0));
  });
});

describe("a volume that keeps bytes apart", () => {
  it("writes the bytes, then the tree, and deletes bytes only after the tree no longer needs them", async () => {
    const { backend, log } = recorded();
    const volume = volumeOn(backend);
    await volume.mount();
    volume.fs.writeFile("/photo.png", PNG);
    await volume.flush();
    const [id] = blobsIn((await backend.load())!);
    expect(log).toEqual([`put ${id}`, "tree"]);
    expect(log.indexOf(`put ${id}`)).toBeLessThan(log.indexOf("tree"));

    log.length = 0;
    volume.fs.rm("/photo.png");
    await volume.flush();
    expect(log).toEqual(["tree", `delete ${id}`]);
  });

  it("writes a file's bytes once: changing other files saves only the tree", async () => {
    const { backend, log } = recorded();
    const volume = volumeOn(backend);
    await volume.mount();
    volume.fs.writeFile("/photo.png", PNG);
    await volume.flush();
    log.length = 0;
    for (const text of ["a", "ab", "abc"]) { volume.fs.writeFile("/note.txt", text); await volume.flush(); }
    volume.fs.mv("/photo.png", "/moved.png");
    await volume.flush();
    expect(log).toEqual(["tree", "tree", "tree", "tree"]);
  });

  it("has every file after a reload", async () => {
    const { backend } = recorded();
    const volume = volumeOn(backend);
    await volume.mount();
    volume.fs.mkdir("/pics");
    volume.fs.writeFile("/pics/photo.png", PNG);
    volume.fs.writeFile("/note.txt", "hi");
    await volume.flush();
    const again = volumeOn(backend);
    await again.mount();
    expect(again.fs.readBytes("/pics/photo.png")).toEqual(PNG);
    expect(again.fs.readFile("/note.txt")).toBe("hi");
    expect(again.fs.damaged).toEqual([]);
  });

  it("names a file whose bytes went missing, and keeps the rest", async () => {
    const { backend, store } = recorded();
    const volume = volumeOn(backend);
    await volume.mount();
    volume.fs.writeFile("/a.png", PNG);
    volume.fs.writeFile("/note.txt", "hi");
    await volume.flush();
    for (const id of await store.list()) await store.delete(id);
    const again = volumeOn(backend);
    await again.mount();
    expect(again.loadError).toBeNull();
    expect(again.fs.damaged).toEqual(["/a.png"]);
    expect(again.fs.readFile("/note.txt")).toBe("hi");
  });

  it("doesn't save the tree when its bytes couldn't be written, and tries again next time", async () => {
    const { backend, log, fail } = recorded();
    const volume = volumeOn(backend);
    await volume.mount();
    const errors: unknown[] = [];
    volume.onSaveError((e) => errors.push(e));
    fail.put = true;
    volume.fs.writeFile("/photo.png", PNG);
    await volume.flush();
    expect(log).not.toContain("tree");
    expect(volume.diskFull).toBe(true);
    expect(errors).toHaveLength(1);
    fail.put = false;
    await volume.flush();
    expect(log[log.length - 1]).toBe("tree");
    expect(volume.diskFull).toBe(false);
  });

  it("leaves bytes it couldn't delete for later, and deletes them after a later save", async () => {
    const { backend, store, fail } = recorded();
    const volume = volumeOn(backend);
    await volume.mount();
    volume.fs.writeFile("/photo.png", PNG);
    await volume.flush();
    fail.delete = true;
    volume.fs.rm("/photo.png");
    await volume.flush();
    expect(await store.list()).toHaveLength(1);
    fail.delete = false;
    volume.fs.writeFile("/note.txt", "x");
    await volume.flush();
    expect(await store.list()).toEqual([]);
  });

  it("never deletes bytes it didn't use: another tab's, just written for its next tree", async () => {
    const { backend, store } = recorded();
    await store.put("another-tabs", PNG);
    const volume = volumeOn(backend);
    await volume.mount();
    volume.fs.writeFile("/note.txt", "x");
    await volume.flush();
    expect(await store.list()).toEqual(["another-tabs"]);
  });

  it("with two tabs, writes back bytes the other tab deleted while it still has the file", async () => {
    const { backend, store } = recorded();
    const setup = volumeOn(backend);
    await setup.mount();
    setup.fs.writeFile("/photo.png", PNG);
    await setup.flush();
    const a = volumeOn(backend);
    const b = volumeOn(backend);
    await a.mount();
    await b.mount();
    a.fs.rm("/photo.png");
    await a.flush();
    expect(await store.list()).toEqual([]);
    b.fs.writeFile("/note.txt", "x");
    await b.flush();
    // B's tree still has the photo, and its bytes are there again
    const reload = volumeOn(backend);
    await reload.mount();
    expect(reload.fs.damaged).toEqual([]);
    expect(reload.fs.readBytes("/photo.png")).toEqual(PNG);
  });

  it("mounts a drive of text without touching the blob store, even when it's broken", async () => {
    const { backend } = recorded();
    const text = new VirtualFS();
    text.writeFile("/note.txt", "hi");
    await backend.save(text.serialize());
    const fail = async () => { throw new Error("broken"); };
    const broken: VolumeBackend = { ...backend, blobs: { get: fail, put: fail, delete: fail, list: fail } };
    const volume = volumeOn(broken);
    await volume.mount();
    expect(volume.loadError).toBeNull();
    expect(volume.fs.readFile("/note.txt")).toBe("hi");
  });

  it("loads a tree saved with its bytes inline, and keeps them apart from the next save", async () => {
    const { backend, store } = recorded();
    const old = new VirtualFS();
    old.writeFile("/photo.png", PNG);
    await backend.save(old.serialize());
    const volume = volumeOn(backend);
    await volume.mount();
    expect(volume.fs.readBytes("/photo.png")).toEqual(PNG);
    volume.fs.writeFile("/note.txt", "x");
    await volume.flush();
    expect(await backend.load()).not.toContain(toBase64(PNG));
    expect(await store.list()).toHaveLength(1);
  });

  it("doesn't save over a drive whose bytes can't be read at all", async () => {
    const { backend } = recorded();
    const withPhoto = volumeOn(backend);
    await withPhoto.mount();
    withPhoto.fs.writeFile("/photo.png", PNG);
    await withPhoto.flush();
    const broken: VolumeBackend = { ...backend, blobs: { ...backend.blobs!, get: async () => { throw new Error("unreadable"); } } };
    const save = vi.spyOn(backend, "save");
    const volume = volumeOn(broken);
    await volume.mount();
    expect(volume.loadError).toBeInstanceOf(Error);
    volume.fs.writeFile("/x.txt", "x");
    await volume.flush();
    expect(save).not.toHaveBeenCalled();
  });
});

describe("blob stores", () => {
  const checks = async (a: BlobStore, b: BlobStore) => {
    expect(await a.get("x")).toBeNull();
    await a.put("x", PNG);
    await a.put("y", SONG);
    await b.put("x", SONG);
    expect(await a.get("x")).toEqual(PNG);
    expect((await a.list()).sort()).toEqual(["x", "y"]);
    expect(await b.list()).toEqual(["x"]);
    await a.delete("x");
    await a.delete("missing");
    expect(await a.list()).toEqual(["y"]);
    expect(await b.get("x")).toEqual(SONG);
  };

  it("in IndexedDB: per volume, in a database of their own", async () => {
    const factory = new IDBFactory();
    await checks(new IndexedDbBackend("dd-C", factory).blobs, new IndexedDbBackend("dd-D", factory).blobs);
    const names = (await factory.databases()).map((d) => d.name).sort();
    expect(names).toEqual(["dreamdesk-blobs"]);
  });

  it("in the private file system: a folder beside each volume's file", async () => {
    const root = fakeDir();
    await checks(new OpfsBackend(root as unknown as FileSystemDirectoryHandle, "dd-C.json").blobs, new OpfsBackend(root as unknown as FileSystemDirectoryHandle, "dd-D.json").blobs);
    expect([...root.dirs.keys()].sort()).toEqual(["dd-C.blobs", "dd-D.blobs"]);
  });
});

/** A folder in the private file system holding files of bytes and folders, as much of it as the stores use. */
interface FakeDir { files: Map<string, Uint8Array>; dirs: Map<string, FakeDir> }
function fakeDir(): FakeDir {
  const files = new Map<string, Uint8Array>();
  const dirs = new Map<string, FakeDir>();
  const missing = () => new DOMException("missing", "NotFoundError");
  const dir: FakeDir & Record<string, unknown> = {
    files, dirs,
    async getDirectoryHandle(name: string, { create = false } = {}) {
      if (!dirs.has(name)) { if (!create) throw missing(); dirs.set(name, fakeDir()); }
      return dirs.get(name)!;
    },
    async getFileHandle(name: string, { create = false } = {}) {
      if (!files.has(name)) { if (!create) throw missing(); files.set(name, new Uint8Array(0)); }
      return {
        async getFile() { const bytes = files.get(name)!; return { arrayBuffer: async () => bytes.slice().buffer, text: async () => new TextDecoder().decode(bytes) }; },
        async createWritable() {
          let next = new Uint8Array(0);
          return {
            async write(data: string | Uint8Array) { next = typeof data === "string" ? new TextEncoder().encode(data) : data.slice(); },
            async close() { files.set(name, next); },
          };
        },
      };
    },
    async removeEntry(name: string) { if (!files.delete(name)) throw missing(); },
    async *keys() { yield* files.keys(); },
  };
  return dir;
}
