# drives step 1: volumes and C: on real storage — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** dreamdesk's files live on a `C:` volume saved in the browser's real storage (opfs → indexeddb → localStorage → memory), existing visitors' files move there once, and a failed save is reported instead of silently dropped.

**Architecture:** `@dreamdesk/os` gets `VolumeBackend` (async load/save of one string), four backends, `pickBackend()`, and `Volume` (a letter + label + kind + a `VirtualFS` + a backend; it loads once on `mount()`, then saves the whole tree debounced after every change). `VirtualFS` is untouched and stays synchronous. dd-desktop mounts `C:` before rendering and `useFileSystem` uses `C.fs` instead of its own localStorage save.

**Tech Stack:** TypeScript, React 19, Vitest + happy-dom, pnpm (dreamdesk-ui), npm (dd-desktop). New dev dependency in `packages/os`: `fake-indexeddb`.

**Spec:** `docs/specs/2026-12-09-drives-design.md` (sections "the shape", "paths", "backends", "the one-time move", "order of work" step 1)

## Global Constraints

- `VirtualFS` keeps its synchronous api; no app reads files asynchronously
- a path without a drive letter means `C:`; no saved path changes in this step
- the old localStorage copy (`dd-fs-v2`) is never deleted in this step
- a failed save is reported to the volume's listeners, never swallowed
- save debounce: 300 ms; also save on `pagehide`
- no ui changes in the library; dd-desktop only adds one alert for a failed save
- commit messages, pr titles and pr bodies lowercase; no co-author trailers
- library and dd-desktop prs share the branch name `feat/drives-volumes` (ci pairs them)

## Review Focus

1. a browser without opfs and without indexeddb (old safari, some private windows): `pickBackend` must fall through to localStorage, then memory, never throw → test in task 4
2. the move is interrupted or the new backend reads back something different: the volume must keep the legacy data in memory, report an error, and not mark anything done → test in task 3
3. saves overlapping (a change while a save is in flight): the last tree wins, saves never interleave → test in task 3
4. quota exceeded on save (`QuotaExceededError` from localStorage / opfs): listeners get the error, the in-memory tree is unchanged, the next change retries → test in task 3
5. React StrictMode running effects twice in dev: preparing the default files must not run twice per mount → test in task 6

---

### Task 1: `VolumeBackend`, memory and localStorage backends

**Files:**
- Create: `packages/os/src/fs/backends.ts`
- Modify: `packages/os/src/fs/FSAdapter.ts` (re-export, see below)
- Test: `packages/os/src/__tests__/backends.test.ts`

**Interfaces:**
- Produces:
  - `type BackendName = "opfs" | "indexeddb" | "localStorage" | "memory"`
  - `interface VolumeBackend { readonly name: BackendName; load(): Promise<string | null>; save(data: string): Promise<void> }` — `save` **rejects** on failure
  - `class MemoryBackend implements VolumeBackend` — `constructor(initial: string | null = null)`
  - `class LocalStorageBackend implements VolumeBackend` — `constructor(key: string)`
- `FSAdapter` / `LocalStorageAdapter` stay exported unchanged (existing api; `LocalStorageAdapter` keeps swallowing errors for back-compat)

- [ ] **Step 1: failing tests** — `memory: load is null, then what was saved`; `localStorage: round-trips under its key, keys isolated`; `localStorage: save rejects when setItem throws` (stub `Storage.prototype.setItem` to throw `new DOMException("full", "QuotaExceededError")`; expect `save("x")` to reject with that error)
- [ ] **Step 2:** `pnpm --filter @dreamdesk/os test backends` → FAIL (module missing)
- [ ] **Step 3:** implement the two classes
- [ ] **Step 4:** tests PASS
- [ ] **Step 5:** commit `os: volume backends (memory, localStorage) that report failed saves`

### Task 2: indexeddb and opfs backends

**Files:**
- Modify: `packages/os/src/fs/backends.ts`
- Modify: `packages/os/package.json` (devDependency `fake-indexeddb`)
- Test: `packages/os/src/__tests__/backends.test.ts`

**Interfaces:**
- Produces:
  - `class IndexedDbBackend implements VolumeBackend` — `constructor(name: string, factory: IDBFactory = indexedDB)`; database `"dreamdesk-volumes"`, object store `"volumes"`, key = `name`, value = the string
  - `class OpfsBackend implements VolumeBackend` — `constructor(dir: FileSystemDirectoryHandle, fileName: string)`; `load` reads the file (null if `NotFoundError`), `save` writes via `createWritable()` and `close()`

- [ ] **Step 1: failing tests** — `indexeddb: round-trips, two names isolated, survives a new backend instance on the same factory` (use `new IDBFactory()` from `fake-indexeddb`); `opfs: round-trips; load is null for a missing file; save rejects when the writable throws` (use a small fake `FileSystemDirectoryHandle` in the test file implementing `getFileHandle(name, { create })`, `getFile()`, `createWritable()`)
- [ ] **Step 2:** run → FAIL
- [ ] **Step 3:** `pnpm --filter @dreamdesk/os add -D fake-indexeddb`; implement both
- [ ] **Step 4:** PASS
- [ ] **Step 5:** commit `os: indexeddb and opfs volume backends`

### Task 3: `Volume`

**Files:**
- Create: `packages/os/src/fs/Volume.ts`
- Test: `packages/os/src/__tests__/Volume.test.ts`

**Interfaces:**
- Consumes: `VolumeBackend`, `VirtualFS`
- Produces:
  - `type VolumeKind = "hard-disk" | "cd-rom" | "floppy"`
  - `interface VolumeOptions { letter: string; label: string; kind: VolumeKind; backend: VolumeBackend; readOnly?: boolean; legacy?: () => string | null; saveDelay?: number /* ms, default 300 */ }`
  - `class Volume { readonly letter: string; readonly label: string; readonly kind: VolumeKind; readonly readOnly: boolean; readonly fs: VirtualFS; readonly backend: VolumeBackend; get mounted(): boolean; mount(): Promise<void>; flush(): Promise<void>; onSaveError(cb: (error: unknown) => void): () => void }`

`mount()`: `backend.load()`; if non-null, `fs.deserialize` it. Else if `legacy?.()` is non-null: deserialize it, `backend.save` it, `backend.load()` and compare; on mismatch or rejection, keep the legacy tree in memory and report the error. Then start watching `/` and schedule a save after `saveDelay` on every event (not for `readOnly`). Saves run one at a time; a change during a save schedules one more save of the latest tree. `flush()` cancels the timer and saves now if anything is pending, resolving after the save. Mounting twice is a no-op.

- [ ] **Step 1: failing tests** (fake timers, `MemoryBackend`):
  - `mount loads what the backend has`
  - `mount moves legacy data when the backend is empty, saves it, and leaves legacy alone` (legacy fn called once; backend now holds it)
  - `mount ignores legacy when the backend already has data`
  - `a failed move keeps the legacy files in memory and reports the error` (backend whose `save` rejects)
  - `a move whose read-back differs reports an error` (backend whose `load` after save returns `"{}"`)
  - `changes save once after 300 ms, not per change` (3 writes → 1 save)
  - `a change during a save is saved after it, never two saves at once` (backend with a controllable pending save; assert max concurrency 1 and last saved string has the final change)
  - `a failed save reaches every listener, keeps the files, and the next change retries` (`QuotaExceededError`)
  - `flush saves pending changes right away`
  - `a read-only volume never saves`
  - `mounting twice loads once`
- [ ] **Step 2:** run → FAIL
- [ ] **Step 3:** implement
- [ ] **Step 4:** PASS
- [ ] **Step 5:** commit `os: Volume, a VirtualFS mounted on a backend, saved after changes`

### Task 4: `pickBackend` and exports

**Files:**
- Modify: `packages/os/src/fs/backends.ts`, `packages/os/src/index.ts`, `packages/os/README.md`
- Test: `packages/os/src/__tests__/backends.test.ts`

**Interfaces:**
- Produces: `pickBackend(name: string, env?: { storage?: Pick<StorageManager, "getDirectory">; indexedDB?: IDBFactory; localStorage?: Storage }): Promise<VolumeBackend>` — tries, in order: `env.storage.getDirectory()` → `OpfsBackend(dir, `${name}.json`)`; opening `env.indexedDB` → `IndexedDbBackend(name)`; a test `setItem`/`removeItem` on `env.localStorage` → `LocalStorageBackend(name)`; else `MemoryBackend`. Any step that throws or is missing falls through. `env` defaults to the browser's globals.
- Exports from `@dreamdesk/os`: `Volume`, `pickBackend`, `MemoryBackend`, `LocalStorageBackend`, `IndexedDbBackend`, `OpfsBackend`, types `VolumeBackend`, `BackendName`, `VolumeKind`, `VolumeOptions`

- [ ] **Step 1: failing tests** — `prefers opfs`; `falls back to indexeddb when getDirectory rejects`; `falls back to localStorage when there's no indexeddb`; `falls back to memory when localStorage throws`; `never throws` (env where every api throws → `name === "memory"`)
- [ ] **Step 2:** run → FAIL
- [ ] **Step 3:** implement; add exports; README section "volumes" (what a volume is, the fallback order, the one-time move, `onSaveError`)
- [ ] **Step 4:** `pnpm --filter @dreamdesk/os test && pnpm --filter @dreamdesk/os typecheck && pnpm lint` → all pass
- [ ] **Step 5:** commit `os: pickBackend chooses the best storage the browser has`; push `feat/drives-volumes`; open the library pr

### Task 5: dd-desktop mounts `C:`

**Files:**
- Create: `dd-desktop/src/drives.ts`
- Modify: `dd-desktop/src/main.tsx`
- Test: `dd-desktop/src/drives.test.ts`

**Interfaces:**
- Consumes: `Volume`, `pickBackend` from `@dreamdesk/os`
- Produces:
  - `driveC(): Volume` — the mounted `C:`; throws `"C: isn't mounted"` before `mountDriveC`
  - `mountDriveC(volume?: Volume): Promise<Volume>` — default volume: letter `"C"`, label `"DREAMDESK"`, kind `"hard-disk"`, backend `await pickBackend("dd-C")`, legacy `() => localStorage.getItem("dd-fs-v2")` (in try/catch → null); mounts it, runs `prepareFiles(volume.fs)` (task 6), stores it for `driveC()`
  - `main.tsx`: `await mountDriveC()` before `createRoot(...).render`; `addEventListener("pagehide", () => void driveC().flush())`

- [ ] **Step 1: failing tests** — `driveC throws before mounting`; `mountDriveC moves dd-fs-v2 onto C: and leaves dd-fs-v2 in place` (localStorage preset with a saved tree; volume with `MemoryBackend`); `a second mount with the same backend doesn't read dd-fs-v2 again`
- [ ] **Step 2:** `npx vitest run src/drives.test.ts` → FAIL
- [ ] **Step 3:** implement
- [ ] **Step 4:** PASS
- [ ] **Step 5:** commit `mount C: on real storage before the desktop renders`

### Task 6: `useFileSystem` uses `C:`

**Files:**
- Modify: `dd-desktop/src/useFileSystem.ts`, `dd-desktop/src/drives.ts`
- Create: `dd-desktop/src/test/drives.ts` (test helper), register it in `vite.config.ts` `test.setupFiles`
- Test: `dd-desktop/src/useFileSystem.test.ts`, `dd-desktop/src/flows.test.tsx` (update), `dd-desktop/src/Desktop.test.tsx` (update)

**Interfaces:**
- Consumes: `driveC()`, `mountDriveC()`
- Produces:
  - `prepareFiles(fs: VirtualFS): void` exported from `useFileSystem.ts` — what `load()` does today minus reading `dd-fs-v2`: if `fs` is empty, fill it from `dd-files-v1` or `INITIAL`; then `seed`, then `retire`. Idempotent.
  - `useFileSystem()` takes `fs` from `driveC().fs`; its `localStorage.setItem(STORAGE_KEY, …)` effect is removed (the volume saves); `dd-files-v1` is still removed once the tree is on `C:`
  - test helper `resetDriveC(): Promise<Volume>` — mounts a fresh volume with `MemoryBackend` and the same `dd-fs-v2` legacy reader; the setup file calls it in `beforeEach`; tests that preset localStorage call it again after presetting

- [ ] **Step 1: failing tests** — `prepareFiles twice leaves the same tree` (StrictMode safety); `files created in Explorer reach C:'s backend after 300 ms` (fake timers; read `driveC().backend.load()`); update existing reload tests to `await resetDriveC()` with the previous backend's data instead of reading `dd-fs-v2`
- [ ] **Step 2:** `npm test` → the new tests FAIL
- [ ] **Step 3:** implement
- [ ] **Step 4:** `npm run lint && npx tsc -b && npm test` → all pass
- [ ] **Step 5:** commit `useFileSystem keeps its files on C: instead of its own localStorage key`

### Task 7: a failed save is said out loud

**Files:**
- Modify: `dd-desktop/src/Desktop.tsx`
- Test: `dd-desktop/src/Desktop.test.tsx`

**Interfaces:**
- Consumes: `driveC().onSaveError`, `useDialog()` from `@dreamdesk/ui`

On the first error after a successful save (not every retry), `dialog.alert("dreamdesk couldn't save your files: the disk is full or storage is off. your changes are still here until you close the tab.", { title: "Save failed" })`.

- [ ] **Step 1: failing tests** — `a failed save shows one alert`; `a second failure in a row doesn't show another`; `after a save works again, the next failure shows one`
- [ ] **Step 2:** run → FAIL
- [ ] **Step 3:** implement
- [ ] **Step 4:** `npm run lint && npx tsc -b && npm test` → pass; build; in headless chrome, create a file, reload, file still there; `dd-fs-v2` still present; opfs holds `dd-C.json`
- [ ] **Step 5:** commit `say so when the files couldn't be saved`; push `feat/drives-volumes`; open the dd-desktop pr (needs the library pr)
