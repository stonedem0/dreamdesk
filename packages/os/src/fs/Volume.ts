import type { BlobStore, VolumeBackend } from "./backends";
import { isDiskFull, type DiskSpace } from "./space";
import { blobsIn, VirtualFS } from "./VirtualFS";

export type VolumeKind = "hard-disk" | "cd-rom" | "floppy";

/** The longest volume label: 11 characters, as on FAT. */
export const MAX_LABEL = 11;
/** Characters a volume label can't have, as DOS refused them. */
const BAD_LABEL = /[*?/\\|.,;:+=[\]<>"]/;
/** Whether a label has a control character (a tab, a newline): none can. */
const hasControl = (label: string) => [...label].some((c) => c.charCodeAt(0) < 32);

/** A volume label as given, trimmed, or the error DOS's LABEL gave for it. */
export function checkLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed.length > MAX_LABEL) throw new Error("Too many characters in volume label");
  if (BAD_LABEL.test(trimmed) || hasControl(trimmed)) throw new Error("Invalid characters in volume label");
  return trimmed;
}

export interface VolumeOptions {
  /** The drive letter, without the colon: "C". */
  letter: string;
  /**
   * The volume label DIR shows: "DREAMDESK"; empty for none. A disk that can be written keeps
   * the name it was given (rename()); this is its name until then. A CD's is always this.
   */
  label: string;
  kind: VolumeKind;
  backend: VolumeBackend;
  /** A CD: files can be read, never saved. */
  readOnly?: boolean;
  /**
   * Files saved somewhere else before this volume existed. Read once, when the
   * backend has nothing yet, then saved to the backend. The old copy is left alone.
   */
  legacy?: () => string | null;
  /** How long after the last change to save, in ms. */
  saveDelay?: number;
}

/**
 * A drive: a VirtualFS on a storage backend. The files live in memory, so
 * apps read and write them synchronously as before; the volume loads them
 * once when mounted and saves the whole tree shortly after every change.
 * On a backend that keeps bytes apart (`blobs`), each binary file's bytes are
 * written once, not with every save of the tree.
 */
export class Volume {
  readonly letter: string;
  readonly kind: VolumeKind;
  readonly readOnly: boolean;
  readonly backend: VolumeBackend;
  readonly fs: VirtualFS;

  /** The label it was made with: a CD's for good, and a new disk's until it's renamed. */
  private readonly givenLabel: string;
  private readonly legacy?: () => string | null;
  private readonly saveDelay: number;
  private mounting: Promise<void> | null = null;
  private isMounted = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Changes not yet saved. */
  private dirty = false;
  private saving: Promise<void> | null = null;
  private readonly errorListeners = new Set<(error: unknown) => void>();
  private readonly savedListeners = new Set<() => void>();
  private unreadable: unknown = null;
  /** The drive couldn't be read at all: nothing is saved, so its files aren't overwritten. */
  private frozen = false;
  /** The last save failed because the browser's storage is full. */
  private full = false;
  /**
   * The ids of the bytes this volume's own tree has used (as loaded, saved, or written for a save):
   * the only ones it ever deletes. Bytes another tab wrote, or left over from elsewhere, it leaves alone.
   */
  private known = new Set<string>();

  constructor(options: VolumeOptions) {
    this.letter = options.letter;
    this.givenLabel = options.label;
    this.kind = options.kind;
    this.readOnly = options.readOnly ?? false;
    this.fs = new VirtualFS({ readOnly: this.readOnly });
    this.backend = options.backend;
    this.legacy = options.legacy;
    this.saveDelay = options.saveDelay ?? 300;
  }

  /** The disk's name: the one it was given with rename(), saved with its files; a CD's never changes. */
  get label(): string {
    // A disk that couldn't be read shows the name it was made with: its own is in what couldn't be read
    return this.readOnly || this.frozen ? this.givenLabel : this.fs.label;
  }

  /**
   * Gives the disk a name (empty for none), saved with its files. Throws what DOS's LABEL said for
   * a name too long or with characters it couldn't have, and "Access denied" on a CD.
   */
  rename(label: string): void {
    if (this.readOnly) throw new Error(`Access denied: ${this.letter}:`);
    // Nothing is saved on a disk that couldn't be read, so a name given now would be gone on reload
    if (this.frozen) throw new Error(`Drive ${this.letter}: couldn't be read, so it can't be renamed`);
    this.fs.label = checkLabel(label);
  }

  get mounted(): boolean {
    return this.isMounted;
  }

  /**
   * Why the saved files couldn't be read at mount, or null. The volume then
   * starts empty (or with the legacy copy). If the saved files couldn't be parsed, they're replaced
   * at the next save; if the storage itself couldn't be read, the volume never saves, so whatever
   * is on it survives for the next visit.
   */
  get loadError(): unknown {
    return this.unreadable;
  }

  /** True while the last save failed for lack of space; a save that works clears it. */
  get diskFull(): boolean {
    return this.full;
  }

  /** Whether what's written here lasts past the page: false on memory, and on a read-only volume. */
  get saves(): boolean {
    return !this.readOnly && this.backend.name !== "memory";
  }

  /** How much room the drive has; null when there's nothing to report or the browser won't say. */
  async space(): Promise<DiskSpace | null> {
    try {
      return (await this.backend.space?.()) ?? null;
    } catch {
      return null;
    }
  }

  /** Loads the files. Mounting again does nothing. */
  mount(): Promise<void> {
    this.mounting ??= this.load();
    return this.mounting;
  }

  /** Saves any changes now, rather than after the delay. */
  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    await this.save();
  }

  /** Called with the error whenever a save fails. Returns a function that stops it. */
  onSaveError(callback: (error: unknown) => void): () => void {
    this.errorListeners.add(callback);
    return () => { this.errorListeners.delete(callback); };
  }

  /** Called after each save that worked. Returns a function that stops it. */
  onSaved(callback: () => void): () => void {
    this.savedListeners.add(callback);
    return () => { this.savedListeners.delete(callback); };
  }

  private async load(): Promise<void> {
    let saved: string | null;
    try {
      saved = await this.backend.load();
    } catch (error) {
      // The drive can't be read right now, but the files may still be on it: start empty
      // and never save, so nothing here overwrites them
      this.unreadable = error;
      this.frozen = true;
      this.isMounted = true;
      return;
    }
    // The bytes the tree refers to, kept apart: read before the tree, which can't load without them
    let bytes: Map<string, Uint8Array> | undefined;
    const blobs = this.backend.blobs;
    const ids = blobs && saved ? blobsIn(saved) : [];
    // Only the bytes the tree needs: a drive of text never touches the blob store to mount
    if (blobs && ids.length) {
      try {
        const found = await Promise.all(ids.map((id) => blobs.get(id)));
        bytes = new Map(ids.flatMap((id, i) => (found[i] ? [[id, found[i]] as const] : [])));
        this.known = new Set(ids);
      } catch (error) {
        // As above: the files may be there, so start empty and never save over them
        this.unreadable = error;
        this.frozen = true;
        this.isMounted = true;
        return;
      }
    }
    const readSaved = saved ? this.read(saved, bytes) : false;
    if (!readSaved) {
      // Nothing saved yet, or it can't be read: the old copy, if there is one, is better than nothing
      const old = this.legacy?.();
      const fromOld = !!old && this.read(old);
      // A new disk: the name it was made with (before watching, so this alone isn't a change to save;
      // before moving the old copy over, so the name is in what's saved)
      if (!this.readOnly && !this.fs.label) this.fs.label = this.givenLabel;
      if (fromOld && !this.readOnly) await this.moveOver(this.fs.serialize());
    }
    this.fs.watch("/", () => this.changed());
    this.isMounted = true;
  }

  /** Reads a saved tree into fs; if it can't be read, notes why and leaves fs empty. */
  private read(data: string, bytes?: ReadonlyMap<string, Uint8Array>): boolean {
    try {
      this.fs.deserialize(data, bytes);
      if (this.fs.stat("/").kind !== "dir") throw new Error(`Drive ${this.letter}: the saved files aren't a folder`);
      return true;
    } catch (error) {
      this.unreadable = error instanceof Error ? error : new Error(String(error));
      this.fs.deserialize(JSON.stringify({ kind: "dir", name: "", children: {}, created: Date.now(), modified: Date.now() }));
      return false;
    }
  }

  /** Saves the old files to the backend and checks they read back the same. */
  private async moveOver(data: string): Promise<void> {
    try {
      await this.backend.save(data);
      if ((await this.backend.load()) !== data) {
        throw new Error(`Drive ${this.letter}: didn't read back what was saved`);
      }
    } catch (error) {
      // The files are still in memory; the next change or flush tries again
      this.dirty = true;
      this.full = isDiskFull(error);
      this.report(error);
    }
  }

  private changed(): void {
    if (this.readOnly || this.frozen) return;
    this.dirty = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.save(); }, this.saveDelay);
  }

  /** One save at a time; whoever comes after a save saves what changed since. */
  private async save(): Promise<void> {
    while (this.saving) await this.saving;
    if (!this.dirty) return;
    this.dirty = false;
    const blobs = this.backend.blobs;
    this.saving = (blobs ? this.saveApart(blobs) : this.backend.save(this.fs.serialize()))
      .then(() => { this.full = false; this.savedListeners.forEach((listener) => listener()); })
      .catch((error) => { this.dirty = true; this.full = isDiskFull(error); this.report(error); })
      .finally(() => { this.saving = null; });
    await this.saving;
  }

  /**
   * Saves in an order that can't lose a file: first the bytes the tree needs that aren't in the
   * store (asked afresh each time: another tab may have deleted some), then the tree, and only
   * then the bytes this volume's tree no longer uses. Stopped at any point, the saved tree still
   * has every byte it refers to; what couldn't be deleted is tried again after the next save.
   */
  private async saveApart(blobs: BlobStore): Promise<void> {
    const { tree, blobs: bytes } = this.fs.snapshot();
    const present = new Set(await blobs.list());
    for (const [id, data] of bytes) {
      if (present.has(id)) continue;
      await blobs.put(id, data);
      this.known.add(id);
    }
    await this.backend.save(tree);
    const kept = new Set(bytes.keys());
    for (const id of this.known) {
      if (kept.has(id)) continue;
      try { await blobs.delete(id); } catch { kept.add(id); /* next time */ }
    }
    this.known = kept;
  }

  private report(error: unknown): void {
    this.errorListeners.forEach((listener) => listener(error));
  }
}
