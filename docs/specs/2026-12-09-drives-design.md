# drives: real disks for @dreamdesk/os

status: draft for review · 2026-12-09

## why

dreamdesk is a web os, and a disk is the place where it can stop pretending. browsers now have real storage: a private file system per site (opfs), indexeddb, and an api that says how much space the site uses and has left. today `@dreamdesk/os` uses none of that:

- all files are one `VirtualFS` tree, saved as one json string in one localStorage key (`dd-fs-v2` in dd-desktop), rewritten on every change
- localStorage holds about 5 MB per site. when it's full, `setItem` throws and the save is silently dropped: the visitor's file just isn't there after a reload
- the only drive is an implied `C:` in the terminal (`ShellEngine`): `C:\` paths, `Volume in drive C is DREAMDESK`, `Invalid drive specification` for any other letter. explorer has no drive at all: "my computer" holds my documents, desktop and downloads directly
- `DIR` never prints windows' `bytes free` line, and nothing shows how full the disk is

the goal is windows 98's model, with every drive backed by something the browser really does.

## goals

1. **a volume concept in `@dreamdesk/os`**: something mounted at a drive letter, with a label, a kind (hard disk, cd, floppy), a storage backend, and real used and free space
2. **`C:` local disk on real storage**: opfs where the browser has it, indexeddb otherwise, localStorage as the last resort. no more 5 MB ceiling, no more silent loss
3. **real numbers**: free space from `navigator.storage.estimate()`; `DIR` ends with `n bytes free`; a disk-full write fails loudly with a windows-style error
4. **ask to keep it**: `navigator.storage.persist()`, so the browser doesn't clear the disk when it's short of space
5. **more drives, each a real thing**:
   - `D:` cd-rom, read-only, files that ship with the site (the player's music, the projects)
   - `A:` floppy: "insert" picks files from the visitor's computer, "eject" downloads them
6. **the os knows about drives everywhere**: the shell (`D:`, `DIR D:\`, `COPY A:\x C:\`), explorer (drives under my computer), and file opening
7. **existing visitors keep their files**: their `dd-fs-v2` data moves onto `C:` once

## non-goals

- binary files. `FSFile.content` stays a string for now; the backend design must not rule binary out (see "later")
- users, permissions, file attributes beyond read-only
- syncing between two tabs editing the same disk (today: last write wins; unchanged)
- mounting a real folder from the visitor's computer (file system access api, chrome only). a nice "network drive" later, not now
- a fake disk-size number chosen for looks (see decision 1)

## anti-goals (would make this a failure even if it works)

- a visitor loses files: during the move to `C:`, on a browser without opfs, or when the disk fills
- `VirtualFS` becomes async. every app reads files synchronously today (explorer, notepad, the terminal); making that async would touch everything for no visible gain
- drives that are only decoration: every letter must be backed by something real

## design

### the shape

```
VirtualFS          (unchanged: in-memory tree, sync api, watch events)
   ▲
Volume             letter, label, kind, readOnly, fs: VirtualFS, backend
   │  load once at mount, save after changes (async, debounced)
   ▼
VolumeBackend      opfs | indexeddb | localStorage | memory | bundle (read-only)
   ▲
Drives             the mount table: mount, unmount, get("C"), list(), resolve("D:\\music")
```

each volume owns its own `VirtualFS`. the tree stays in memory and stays synchronous; the backend only loads it at mount and saves it after changes. that keeps every existing app working unchanged, and confines the async part to two places.

### paths

- inside a volume, paths stay what they are today: `/documents/notes`
- across drives, a drive-qualified path: `C:/documents/notes` (the shell shows `C:\documents\notes`, as now)
- **a path without a letter means `C:`**. every saved path today (explorer's open folder, notepad's open file, process state) keeps working with no migration

### backends

| backend | where | used for | notes |
|---|---|---|---|
| `opfs` | `navigator.storage.getDirectory()` | `C:` | the browser's private file system. one file per volume to start (the same json the tree serializes to), so the move is small |
| `indexeddb` | one object store | `C:` when opfs is missing | |
| `localStorage` | one key | last resort, and the source of the one-time move | today's `LocalStorageAdapter` becomes this |
| `memory` | nowhere | tests, and when nothing can be saved | the shell and explorer say the disk can't be saved to |
| `bundle` | a json file shipped with the site | `D:` cd-rom | read-only; `writeFile` throws "access denied" as dos did |

saving: after a change (the `watch` events `VirtualFS` already emits), save the whole tree, debounced (~300 ms), and on `pagehide`. a failed save is reported to the volume's listeners, never swallowed.

### space

- `Volume.usage()`: the size of this volume's saved data
- `Drives.space()`: `navigator.storage.estimate()` → `{ usage, quota }` for the whole site; free = quota − usage
- `DIR` prints `n bytes free` from that; `C:` properties shows used, free and capacity with the pie chart
- a write that would go past the quota fails with "disk full" (`Not enough space on disk` in the shell, a dialog in apps), and nothing already saved is touched
- capacity: see decision 1

### the one-time move for existing visitors

on first mount of `C:` with the new backend:

1. if the new backend already has data, use it (the move happened before)
2. else read the app's old key (dd-desktop passes `dd-fs-v2`; the library takes the key as an option)
3. write it to the new backend and read it back to check
4. only then mark the move done. **the old localStorage copy is kept** until a later release removes it, so a failed or interrupted move loses nothing

### the shell

- `C:`, `D:`, `A:` switch drives; each drive remembers its own current directory, as dos did
- paths with letters work in every command (`DIR D:\`, `COPY A:\song.txt C:\documents`, `TYPE D:\readme.txt`)
- `DIR` ends with `n bytes free`; `Volume in drive D is DREAMDESK_CD`
- writing to `D:` → `Access denied`; an empty `A:` → `Not ready reading drive A` with `Abort, Retry, Fail?` (answered by the next line typed)

### explorer and the library ui (`@dreamdesk/ui`)

- my computer lists the drives: `Local Disk (C:)`, `CD-ROM (D:)`, `3½ Floppy (A:)`, each with its icon (the pink set has `disk drive.png`, `drive-01.png`, `drive-02.png`)
- my documents, desktop and downloads stay one click away: my documents also sits at the top of the tree, as in windows 98
- a drive's properties window: label, kind, used, free, capacity, the pie chart
- `A:`: an "insert disk" button / dropping files on the drive mounts them; "eject" offers them as a download and empties the drive

### what dd-desktop does

- mounts `C:` (key `dd-fs-v2` for the move), `D:` (a bundle with the player's music list and the projects), `A:` (empty)
- `useFileSystem` gets its `VirtualFS` from `C:` instead of building and saving its own
- the recycle bin stays `C:\RECYCLED`

## order of work

1. **volumes + backends + `C:` on opfs**, with the move and loud save failures. no ui changes yet. this alone fixes the silent 5 MB loss
2. **space**: `estimate()`, `persist()`, `bytes free` in `DIR`, disk-full errors
3. **drives in the shell**: letters, per-drive current folder
4. **drives in explorer** + properties window (library ui)
5. **`D:` cd-rom** with bundled files
6. **`A:` floppy**: insert and eject

each step is its own library pr plus a dd-desktop pr, and each is useful on its own.

## decisions for you

1. **disk size.** `estimate()`'s quota is huge and changes by browser (often gigabytes). show it as is (`C: 6.4 GB free`, honest), or cap what `C:` reports at a period size like 2 GB (feels 1998, but is a made-up number)? *my pick: honest numbers.*
2. **`D:` contents.** the player's music, the projects, both, or something else?
3. **`A:` at all?** it's the most fun and the least useful. keep it for the last step, or drop it?
4. **explorer's tree.** windows 98 puts my documents at the top and drives under my computer. keep that, or show only drives?

## later

- binary files: `content: string | Blob`, which opfs stores natively; lets a floppy hold images or songs
- one opfs file per dreamdesk file instead of one big json, for large disks
- a network drive (`Z:`) on a real folder via the file system access api
- other tabs: `BroadcastChannel` so two tabs see each other's changes
