# @dreamdesk/os

The OS layer for [DreamDesk](https://github.com/stonedem0/dreamdesk): what
makes a desktop of windows behave like an operating system. Files and
folders, a recycle bin, processes with windows, file types, app state that
survives a reload, and a DOS prompt.

It holds no UI of its own: pair it with
[`@dreamdesk/ui`](https://www.npmjs.com/package/@dreamdesk/ui) for the windows,
or use it with anything. Everything works on its own; `OSProvider` is
optional.

> 0.x: the API is still settling and may change between minor versions.

```bash
npm install @dreamdesk/os
```

React 18 or later is a peer dependency (for the hooks).

## Files: `VirtualFS` and `RecycleBin`

```ts
import { VirtualFS, RecycleBin } from "@dreamdesk/os";

const fs = new VirtualFS();
fs.mkdir("/documents");
fs.writeFile("/documents/readme.txt", "hello");
fs.ls("/documents");                 // [{ kind: "file", name: "readme.txt", … }]

// Deleting the Windows 98 way: into C:\RECYCLED, restorable
const bin = new RecycleBin(fs);
const item = bin.recycle("/documents/readme.txt");
bin.restore(item.id);                // back where it was

// Save and load (e.g. localStorage)
localStorage.setItem("files", fs.serialize());
fs.deserialize(localStorage.getItem("files")!);
```

A file holds text (a string) or bytes (a `Uint8Array`: a picture, a song), and keeps what it was given:

```ts
fs.writeFile("/photo.png", bytes);   // a binary file
fs.readBytes("/photo.png");          // its bytes (a text file's come back as UTF-8)
fs.readFile("/photo.png");           // its bytes read as UTF-8: what a text-only app would show
isBinary(fs.stat("/photo.png"));     // true
fileSize(fs.stat("/photo.png"));     // in bytes, a text file's as UTF-8
```

`serialize()` keeps binary files inline as base64; a tree saved before binary files loads as it was. A binary file whose saved bytes can't be read loads empty and is listed in `fs.damaged`, so one damaged file doesn't cost the rest of the drive. Bytes are copied in by `writeFile` and out by `readBytes`, so no two files, and no caller, share them.

`useFSVersion(fs)` re-renders a React component when the files change.

## Drives: `Volume` and `pickBackend`

A `Volume` is a drive: a `VirtualFS` on real browser storage. Files stay in memory, so reading and writing them is synchronous as above; the volume loads them once when mounted and saves the whole tree 300 ms after the last change.

```ts
import { Volume, pickBackend } from "@dreamdesk/os";

const c = new Volume({
  letter: "C",
  label: "DREAMDESK",
  kind: "hard-disk",
  backend: await pickBackend("my-C"),
  // optional: files saved before volumes existed, moved over once (the old copy is kept)
  legacy: () => localStorage.getItem("files"),
});
await c.mount();
c.fs.writeFile("/readme.txt", "saved for real");

c.onSaveError((error) => alert(`Couldn't save: ${error}`)); // full disk, storage off
c.onSaved(() => console.log("saved"));
addEventListener("pagehide", () => void c.flush());       // save before the tab goes
```

`pickBackend(name)` tries each of these for real and uses the first that works: the browser's private file system (OPFS), IndexedDB, localStorage (about 5 MB for the whole site), then memory (nothing kept). It never throws.

Binary files' bytes are kept apart from the tree where the backend can (`backend.blobs`: OPFS keeps them in a folder beside the tree's file, IndexedDB in a database of its own, memory in a map), so a photo is written once, not with every save. The volume saves the bytes the store lacks first (asked afresh at each save, so bytes another tab deleted are written back), then the tree, and only then deletes bytes its own tree stopped using (never another tab's), so a save stopped part-way never leaves the tree pointing at bytes that aren't there. A drive of text never touches the blob store to mount. A file whose bytes are missing at mount loads empty and is listed in `fs.damaged`. localStorage, a floppy and a CD keep bytes inline, as base64. `fs.snapshot()` gives the tree and the bytes apart, by id.

A failed save is never dropped quietly: `onSaveError` listeners hear about it, the files stay in memory, and the next change tries again.

A CD is a `readOnly` volume on a `BundleBackend`: files that ship with the site. Its `fs` can be read, and every change throws `Access denied` (as does any `new VirtualFS({ readOnly: true })`); its space is what it holds, with nothing free.

```ts
const d = new Volume({
  letter: "D",
  label: "DREAMDESK_CD",
  kind: "cd-rom",
  readOnly: true,
  backend: new BundleBackend(() => fetch("/cd.json").then((r) => r.text())), // or a tree built in code
});
await d.mount();
d.fs.readFile("/readme.txt");
d.fs.writeFile("/x.txt", "x"); // throws Access denied
```

Space is the browser's real quota, not a made-up disk size:

```ts
await c.space();      // { used, free, capacity } in bytes, or null (memory, or the browser won't say)
c.diskFull;           // true while the last save failed for lack of space
c.saves;              // false on memory: nothing lasts past the page
isDiskFull(error);    // a save error that means "full"
await persistStorage(); // ask the browser not to clear the site's storage when space runs low
```

On OPFS and IndexedDB, space is the whole site's (they share one quota); on localStorage it's counted against that store's own ~5 million characters.

### A floppy: `Floppy`

A drive whose disk comes and goes. `insert(files)` puts in a disk holding them (paths may have folders: `notes/todo.txt`); while it's in, `volume` is an ordinary `Volume` (kind `floppy`, no label) to read and write. `eject()` saves, empties the drive and gives back every file, to download, with `zipFiles` to pack them. The disk stays in the drive across reloads until it's ejected.

```ts
import { Floppy, pickBackend, zipFiles } from "@dreamdesk/os";

const a = new Floppy({ backend: await pickBackend("my-A") });
await a.mount();                                  // a disk left in the drive is still there
a.onChange(() => render());                       // a disk went in or came out
await a.insert([{ path: "notes.txt", content: "hi", modified: file.lastModified }]);
a.volume?.fs.writeFile("/more.txt", "...");
const zip = zipFiles(await a.eject());            // a Uint8Array: new Blob([zip], { type: "application/zip" })
```

A disk holds 1,457,664 bytes (`FLOPPY_CAPACITY`, or `capacity`): files that don't fit aren't inserted (`QuotaExceededError`), and a save past it fails like a full disk (`diskFull`, `onSaveError`). What's counted is each file's bytes (a picture's own, not its base64) and 32 bytes for every file and folder's directory entry, as on a FAT disk.

`zipFiles(entries)` packs `{ path, content, modified }` files, text or bytes, into a zip (stored, UTF-8 names) that any unzip reads.

## Windows and apps: `ProcessManager`

```ts
import { ProcessManager, useProcesses } from "@dreamdesk/os";

const pm = new ProcessManager();
pm.spawn("explorer", { pid: "explorer", title: "Explorer", position: { x: 40, y: 30 } });
pm.spawn("explorer", { pid: "explorer" });   // already running: brought to the front
pm.move("explorer", { x: 100, y: 60 });
pm.stackOrder();                              // pids, back to front

localStorage.setItem("windows", pm.serialize());
pm.restore(localStorage.getItem("windows")!); // ids, titles, positions, stacking
```

`useProcesses(pm)` re-renders with the running processes.

## App state across reloads: `useProcessState`

Like `useState`, kept per window; forget it when the window closes.

```tsx
const [folder, setFolder] = useProcessState("explorer", "folder", () => "/documents",
  (saved) => (typeof saved === "string" ? saved : undefined));
```

`forgetProcessState(pid)`, `forgetAllProcessState()`.

## Opening files by type

```ts
import { appsForFile } from "@dreamdesk/os";

const apps = { browser: { extensions: ["url"] }, notepad: { extensions: ["txt", "md"] } };
appsForFile(apps, "/desktop/site.url");  // ["browser"]
```

## The DOS prompt: `executeCommand`

A DOS shell over a `VirtualFS`: `DIR`, `CD`, `TYPE`, `MD`, `RD`, `DEL`, `REN`,
`COPY`, `MOVE` (with wildcards), `START`, `ECHO`, `CLS`, `VER`, `DATE`, `TIME`,
`HELP`, `EXIT`; `C:\` paths (and other drives), case-insensitive names, DOS's own messages.

```ts
import { executeCommand, dosPrompt } from "@dreamdesk/os";

let cwd = "/";
const result = executeCommand("cd documents", { fs, cwd });
if (result.newCwd) cwd = result.newCwd;
dosPrompt(cwd);                                   // "C:\documents>"
executeCommand("dir *.txt", { fs, cwd }).lines;   // what DIR prints
```

`open` (for `START`), `readOnly` (paths that can't be changed), `bytesFree` (DIR ends with `n bytes free`) and `diskFull` (`COPY` and `MD` answer `Insufficient disk space`; `DEL`, `REN` and `MOVE` still work, to make room) are optional.

### More than one drive

Give the other drives in `drives`, by letter, and the shell reaches them all: `D:` changes drive, `DIR D:\`, `TYPE D:\readme.txt`, `COPY D:\music\*.mp3 C:\`, `CD D:\music`. Each drive keeps its own current directory, as DOS did. The context describes the current drive (`fs`, `cwd`, `drive`, `label` and the options above), and `cwds` holds where the others are:

```ts
let drive = "C";
let cwds: Record<string, string> = { C: "/" };
const drives = { C: { fs: c.fs, label: "DREAMDESK" }, D: { fs: d.fs, label: "DREAMDESK_CD" }, A: {} }; // A: has no disk
const result = executeCommand(line, {
  ...drives[drive], drive, cwd: cwds[drive] ?? "/", cwds, drives,
});
drive = result.newDrive ?? drive;                                    // after "D:"
cwds = { ...cwds, ...result.cwds, ...(result.newCwd && { [drive]: result.newCwd }) };
dosPrompt(cwds[drive] ?? "/", drive);                                // "D:\music>"
```

A drive with no `fs` is "Not ready reading drive A"; an unknown letter is "Invalid drive specification". A read-only `VirtualFS` (a CD) refuses every change with `Access denied`. `open(path, drive)` gets the drive's letter too.

## License

MIT
