# binary files: pictures and songs on dreamdesk's disks

status: draft design, decisions below · 2026-12-14

## why

every file in `@dreamdesk/os` is text: `FSFile.content` is a string, and a volume saves its whole tree as one json string. so a photo put on the floppy is turned away ("isn't text, so it stays off the disk"), a song can only be an address pointing at a recording on the site, and nothing opens a picture. the drives work (`docs/specs/2026-12-09-drives-design.md`) left this for later on purpose: `content: string | Blob`.

the goal: drop a photo or a song from your computer onto any disk dreamdesk can write to, and it's a real file there: the picture opens in a viewer, the song plays in the player, a picture can be the wallpaper, and the terminal, explorer, the bin and the floppy all handle it.

## goals

1. **files hold bytes**: a file is text or binary; every part of the os keeps binary files whole (copy, move, rename, the bin, the floppy, the zip a floppy ejects as)
2. **big files don't slow anything**: a 5 MB photo isn't rewritten on every keystroke in notepad. each binary file's bytes are saved once, on their own
3. **D: is a hard disk for your stuff**: as on many windows 98 pcs, `C:` is the system disk and `D:` a second one (`DATA`) for photos, music and games. the CD moves to `E:`
4. **drag and drop**: drop files from your computer onto the folder explorer shows, on any drive that can be written to, or onto the desktop
5. **an imaging viewer**: pictures open in a picture window
6. **real songs**: an `.mp3` on a disk is the song itself and plays in the player
7. **set as wallpaper**: right-click a picture, as in windows
8. **a binary-safe terminal**: `DIR` shows real sizes, `COPY` / `MOVE` / `DEL` keep bytes whole, `TYPE` on a picture prints gibberish, as dos did
9. **existing visitors keep everything**: saved trees from before load as they are (all text)

## non-goals

- editing pictures (paint): the viewer is view-only. paint can come later
- video, and files bigger than the per-file limit (50 MB)
- thumbnails in explorer's icon view (later)
- a made-up size for any disk: C: and D: show the browser's real space, which they share
- burning to the CD: `E:` stays read-only, files ship with the site

## anti-goals (would make this a failure even if it works)

- a visitor loses a file: a half-saved binary, a tree pointing at bytes that were never written, bytes deleted while the tree still needs them
- `VirtualFS` becomes async. every app reads files synchronously today; binary files are in memory once mounted, like text ones
- typing in notepad gets slow because there are photos on the disk
- a picture opened in notepad and saved back, garbling it

## design

### files: text or binary (`VirtualFS`)

```ts
type FSFile = { kind: "file"; name; content: string | Uint8Array; created; modified };
```

- `writeFile(path, string | Uint8Array)`: a string makes a text file, bytes a binary one
- `readFile(path): string`: a text file's text; a binary file's bytes decoded as utf-8 (replacement characters where they aren't), which is what an app that only knows text would show
- `readBytes(path): Uint8Array`: any file's bytes (text encoded as utf-8)
- `fileSize(node)` (bytes, a text file's as utf-8) and `isBinary(node)`, for what `stat` and `ls` return
- `serialize()` / `deserialize()` keep working on their own: binary files go inline as base64 (`{ kind: "file", encoding: "base64", content: "..." }`). a tree saved before this has no `encoding` and loads as text
- `snapshot()`: the tree with each binary file replaced by a reference (`{ kind: "file", blob: "<id>", size }`) plus the bytes to store, for volumes that keep bytes apart (below). bytes are never changed in place (copied in and out), so the byte array itself is the version: its id (`crypto.randomUUID()`) is given the first time it's saved and kept while the file keeps those bytes (renamed, moved); a rewrite gets a new one

typescript flags every place that assumes `content` is a string (about ten across the os and dd-desktop): each one decides what binary means there.

### storage: bytes apart from the tree (`Volume`, backends)

the tree stays one small json document; each binary file's bytes are stored once, on their own, by id.

```ts
interface VolumeBackend {
  ...
  /** Where binary files' bytes are kept, by id. Missing: they go inline in the tree, as base64. */
  blobs?: {
    get(id: string): Promise<Uint8Array | null>;
    put(id: string, bytes: Uint8Array): Promise<void>;
    delete(id: string): Promise<void>;
    list(): Promise<string[]>;
  };
}
```

| backend | bytes kept in |
|---|---|
| `opfs` | a folder next to the tree's file (`dd-C.blobs/`), one file per id |
| `indexeddb` | a database of its own (`dreamdesk-blobs`), keys `<volume>/<id>`: the volumes' database keeps version 1, so a tab still running old code is never refused it |
| `memory` | a map |
| `localStorage` | no blob store: inline base64, so its 5 MB fills quickly and says "disk full" |
| `bundle` (the cd) | none: the cd ships text, and its songs stay addresses (see "later") |

**saving, in an order that can't lose a file:**
1. put the bytes of every binary file the saved tree doesn't have yet
2. save the tree
3. only then delete bytes no file uses any more

a crash after 1 leaves unused bytes (deleted next time); a crash after 2 leaves unused bytes too. the tree never points at bytes that aren't there.

**mounting:** load the tree, then the bytes of every binary file in it, into memory. a file whose bytes are missing (storage cleared halfway) loads as an empty binary file and is listed in `fs.damaged`, not silently dropped; a blob store that can't be read at all freezes the volume, as an unreadable backend does.

**the move:** nothing to move. trees saved before this are all text, and stay one json document.

### space

- C: and D: show the browser's real usage and quota, which they share, so both show the same free space
- a file over **50 MB** isn't taken ("photo.jpg is too big: dreamdesk takes files up to 50 MB"); the host sets the limit
- everything mounted is in memory, so the limit keeps a disk of photos and songs to what a browser tab holds comfortably

### the shell

- `DIR`: sizes from `fileSize`, so a 2 MB photo shows 2,097,152 bytes
- `COPY`, `MOVE`, `DEL`, `REN`, `MD`, `RD`: binary files whole, between any drives; `COPY`'s room check counts bytes
- `TYPE` on a binary file prints its bytes in code page 437 up to the first ctrl+z (end of file to dos) and at most 2 KB, the gibberish dos showed (a png stops after `ëPNG`)
- `START photo.jpg` opens it in the viewer (through the host's `open`)

### the floppy and the zip

- `Floppy.insert` takes binary files; the 1.44 MB count is bytes (a file's own, not its base64) plus 32 for each directory entry, as on fat. a photo that fits goes in, one that doesn't says so
- `ZipEntry.content: string | Uint8Array`; eject downloads pictures and songs whole
- dd-desktop stops leaving non-text files off a disk

## what dd-desktop does

### the drives: D: is DATA, the cd moves to E:

```
My Computer
├─ 3½ Floppy (A:)     take files out, small ones in
├─ Local Disk (C:)    system: My Documents, Desktop, Downloads
├─ Local Disk (D:)    DATA: photos, music, games (empty to start)
└─ CD-ROM (E:)        the shipped songs and projects, read-only
```

- `D:` is a new volume, label `DATA`, on `pickBackend("dd-D")`, saved like C:
- the cd keeps its files and becomes `E:`: explorer's tree, the terminal (`E:`), the projects shortcut (`E:\PROJECTS`), `PROJECTS_FOLDER`
- **a one-time move for returning visitors**: where explorer or the terminal was left on the cd (`D:/...` in saved state) now says `E:`; done once, noted in localStorage

### drag and drop

- drop files from your computer onto explorer's list: they go into the folder it shows, on any drive that can be written to: C:, D:, A: (with a disk in it)
- the cd says `Access denied: a CD can't be written to`; an empty A: offers to insert a disk; my computer and the desktop root take them into C:'s Desktop folder (the desktop root is that folder)
- drop onto the desktop itself: C:'s Desktop folder, so they show as icons
- a name that's taken gets a new one, as new folders do (`photo (2).jpg`)
- while files are dragged over, the list shows where they'll land (a highlighted folder, and the drive's name in the status bar)
- folders dropped from the computer come in with their files (`webkitGetAsEntry`), each file under the limit

### the imaging viewer

- a new window, `imaging` (title: the file's name), opens `.jpg`, `.jpeg`, `.png`, `.gif`, `.bmp`, `.webp`
- shows the picture fitted to the window; **Fit** / **100%** in its View menu and toolbar; previous / next picture in the same folder (←, →)
- status bar: `1024 × 768 · 2.3 MB`
- File → Set as Wallpaper, File → Close
- explorer: picture types ("JPEG Image", "PNG Image", ...) and an image icon; START and double-click open it

### real songs

- an `.mp3` with bytes plays in the player: the host gives `play` a blob url (`URL.createObjectURL`) and the title from the song's tags (the player's `readTags`, exported) or else its file name
- the cd's songs stay addresses and play as now
- the player's playlist keeps a played file's song until the page closes (blob urls don't last past it)

### set as wallpaper

- right-click a picture in explorer, or File in the viewer: **Set as Wallpaper**
- the desktop's background becomes that picture (cover, centred), remembered by the file's id; if the file goes away (deleted, its disk ejected), the default wallpaper comes back
- the start menu's "Reset layout" also resets the wallpaper

### notepad and files it can't show

- opening goes by type (`fileApps.ts`): pictures → viewer, `.mp3` → player, `.url` → browser, text → notepad
- a binary file of a type nothing opens says `There is no program for photo.xyz` instead of opening in notepad, so notepad never saves over a binary file

## order of work

each step is its own library pr and/or dd-desktop pr, useful on its own.

1. **binary files in the os** (library): `VirtualFS` text or binary, `readBytes`, `size`, inline base64 in `serialize`; the shell binary-safe (DIR sizes, TYPE gibberish, COPY by bytes); the zip and the floppy take bytes. dd-desktop: the floppy takes any file, explorer shows real sizes, notepad doesn't open binary files
2. **bytes apart from the tree** (library): `blobs` on the opfs, indexeddb and memory backends; `Volume.snapshot`-based saving in the safe order; loading bytes at mount; missing bytes in `loadError`
3. **D: DATA, the cd on E:** (dd-desktop): the new volume, the letters, the one-time move of saved state
4. **drag and drop** (dd-desktop): onto explorer and the desktop, any writable drive, the 50 MB limit, folders from the computer
5. **the imaging viewer** (dd-desktop): the window, picture types and icons in explorer
6. **real songs** (dd-desktop, the player exports `readTags`)
7. **set as wallpaper** (dd-desktop)

## decisions (2026-12-13 / 14)

1. **getting files in: drag and drop**, onto any drive that can be written to. the floppy stays a faithful 1.44 MB, for taking files out (eject downloads them) and bringing small ones in the old way
2. **D: is a writable hard disk, `DATA`**, for photos, music and games, as on windows 98 pcs; **the cd moves to E:**
3. **space is real**: C: and D: share the browser's quota and show the same free space
4. **pictures open in an imaging viewer** (view-only); paint is later
5. **also: real songs, set as wallpaper, a binary-safe terminal**

proposed here, to confirm:

- the per-file limit: **50 MB**
- a name that's taken gets a new one (`photo (2).jpg`) rather than asking to replace it
- the wallpaper covers the screen (no center / tile / stretch choice yet)

## later

- thumbnails in explorer's icon view
- paint: draw on a picture and save it
- the cd's songs as real files (they'd have to be fetched when the cd mounts: several MB, so lazily)
- display properties: center, tile or stretch the wallpaper
- one opfs file per text file too, for very large disks
