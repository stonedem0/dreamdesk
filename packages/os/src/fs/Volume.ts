import type { VolumeBackend } from "./backends";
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
  readonly fs = new VirtualFS();

  private readonly legacy?: () => string | null;
  private readonly saveDelay: number;
  private mounting: Promise<void> | null = null;
  private isMounted = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Changes not yet saved. */
  private dirty = false;
  private saving: Promise<void> | null = null;
  private readonly errorListeners = new Set<(error: unknown) => void>();

  constructor(options: VolumeOptions) {
    this.letter = options.letter;
    this.label = options.label;
    this.kind = options.kind;
    this.readOnly = options.readOnly ?? false;
    this.backend = options.backend;
    this.legacy = options.legacy;
    this.saveDelay = options.saveDelay ?? 300;
  }

  get mounted(): boolean {
    return this.isMounted;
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

  private async load(): Promise<void> {
    const saved = await this.backend.load();
    if (saved) {
      this.fs.deserialize(saved);
    } else {
      const old = this.legacy?.();
      if (old) {
        this.fs.deserialize(old);
        if (!this.readOnly) await this.moveOver(old);
      }
    }
    this.fs.watch("/", () => this.changed());
    this.isMounted = true;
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
      this.report(error);
    }
  }

  private changed(): void {
    if (this.readOnly) return;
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
      .catch((error) => { this.dirty = true; this.report(error); })
      .finally(() => { this.saving = null; });
    await this.saving;
  }

  private report(error: unknown): void {
    this.errorListeners.forEach((listener) => listener(error));
  }
}
