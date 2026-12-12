import type { VolumeBackend } from "./backends";
import { isDiskFull, type DiskSpace } from "./space";
import { VirtualFS } from "./VirtualFS";

export type VolumeKind = "hard-disk" | "cd-rom" | "floppy";

export interface VolumeOptions {
  /** The drive letter, without the colon: "C". */
  letter: string;
  /** The volume label DIR shows: "DREAMDESK". */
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
 */
export class Volume {
  readonly letter: string;
  readonly label: string;
  readonly kind: VolumeKind;
  readonly readOnly: boolean;
  readonly backend: VolumeBackend;
  readonly fs: VirtualFS;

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

  constructor(options: VolumeOptions) {
    this.letter = options.letter;
    this.label = options.label;
    this.kind = options.kind;
    this.readOnly = options.readOnly ?? false;
    this.fs = new VirtualFS({ readOnly: this.readOnly });
    this.backend = options.backend;
    this.legacy = options.legacy;
    this.saveDelay = options.saveDelay ?? 300;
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
    const readSaved = saved ? this.read(saved) : false;
    if (!readSaved) {
      // Nothing saved yet, or it can't be read: the old copy, if there is one, is better than nothing
      const old = this.legacy?.();
      if (old && this.read(old) && !this.readOnly) await this.moveOver(old);
    }
    this.fs.watch("/", () => this.changed());
    this.isMounted = true;
  }

  /** Reads a saved tree into fs; if it can't be read, notes why and leaves fs empty. */
  private read(data: string): boolean {
    try {
      this.fs.deserialize(data);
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
    this.saving = this.backend.save(this.fs.serialize())
      .then(() => { this.full = false; this.savedListeners.forEach((listener) => listener()); })
      .catch((error) => { this.dirty = true; this.full = isDiskFull(error); this.report(error); })
      .finally(() => { this.saving = null; });
    await this.saving;
  }

  private report(error: unknown): void {
    this.errorListeners.forEach((listener) => listener(error));
  }
}
