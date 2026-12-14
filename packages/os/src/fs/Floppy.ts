import type { BackendName, VolumeBackend } from "./backends";
import type { DiskSpace } from "./space";
import { VirtualFS } from "./VirtualFS";
import { Volume } from "./Volume";
import type { ZipEntry } from "./zip";

/** A 3½-inch high-density floppy, as Windows formatted it: 1,457,664 bytes. */
export const FLOPPY_CAPACITY = 1_457_664;

type SavedFile = { kind: "file"; name: string; content: string; created: number; modified: number };
type SavedDir = { kind: "dir"; name: string; children: Record<string, SavedFile | SavedDir>; created: number; modified: number };

const bytes = (data: string) => new TextEncoder().encode(data).length;
const full = (message: string) => new DOMException(message, "QuotaExceededError");

/**
 * Storage that holds no more than a disk does: a save past `capacity` is refused the way the
 * browser refuses one past its quota, so the volume reports the disk as full. What's counted is
 * the saved tree, so a little goes on names and dates, as a real disk's directory took room.
 */
class DiskBackend implements VolumeBackend {
  readonly name: BackendName;
  private readonly inner: VolumeBackend;
  private readonly capacity: number;
  private used = 0;

  constructor(inner: VolumeBackend, capacity: number) {
    this.inner = inner;
    this.capacity = capacity;
    this.name = inner.name;
  }

  async load(): Promise<string | null> {
    const data = await this.inner.load();
    this.used = data ? bytes(data) : 0;
    return data;
  }

  async save(data: string): Promise<void> {
    const size = bytes(data);
    if (size > this.capacity) throw full("There is not enough space on the disk");
    await this.inner.save(data);
    this.used = size;
  }

  async space(): Promise<DiskSpace> {
    return { used: this.used, free: Math.max(0, this.capacity - this.used), capacity: this.capacity };
  }
}

export interface FloppyOptions {
  /** The drive letter, without the colon: "A" unless said. */
  letter?: string;
  /** Where the disk in the drive is kept, so it's still in the drive after a reload. Holding "" or nothing: no disk. */
  backend: VolumeBackend;
  /** How much a disk holds, in bytes: FLOPPY_CAPACITY unless said. */
  capacity?: number;
  /** How long after the last change to save, in ms (the volume's). */
  saveDelay?: number;
}

/** Every file on a file system, with its path from the top ("notes/todo.txt"), as a zip lists them. */
function filesOf(fs: VirtualFS, dir = "/", prefix = ""): ZipEntry[] {
  return fs.ls(dir).flatMap((node) => {
    const path = `${dir === "/" ? "" : dir}/${node.name}`;
    return node.kind === "dir"
      ? filesOf(fs, path, `${prefix}${node.name}/`)
      : [{ path: `${prefix}${node.name}`, content: node.content, modified: node.modified }];
  });
}

/**
 * A floppy drive: a disk goes in (files from the visitor's computer) and comes out (its files, to
 * download), and while it's in, it's a volume like any other. The disk stays in the drive across
 * reloads until it's ejected.
 */
export class Floppy {
  readonly letter: string;
  readonly capacity: number;
  private readonly backend: DiskBackend;
  private readonly saveDelay?: number;
  private disk: Volume | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(options: FloppyOptions) {
    this.letter = options.letter ?? "A";
    this.capacity = options.capacity ?? FLOPPY_CAPACITY;
    this.backend = new DiskBackend(options.backend, this.capacity);
    this.saveDelay = options.saveDelay;
  }

  /** The disk in the drive, or null when it's empty. */
  get volume(): Volume | null {
    return this.disk;
  }

  get inserted(): boolean {
    return this.disk !== null;
  }

  /** Finds the disk left in the drive, if there is one. Never throws: a drive that can't be read is empty. */
  async mount(): Promise<void> {
    let saved: string | null = null;
    try { saved = await this.backend.load(); } catch { /* can't be read: no disk */ }
    if (saved) await this.load();
  }

  /**
   * Puts a disk holding `files` in the drive (paths may have folders: "notes/todo.txt").
   * Throws, changing nothing, if a disk is already in, or if they don't fit
   * (QuotaExceededError), or if the disk can't be saved.
   */
  async insert(files: ZipEntry[]): Promise<void> {
    if (this.disk) throw new Error(`There is already a disk in drive ${this.letter}`);
    // The disk's tree as VirtualFS saves it, each file keeping its own date, as copying to a floppy did
    const now = Date.now();
    const tree: SavedDir = { kind: "dir", name: "", children: {}, created: now, modified: now };
    for (const file of files) {
      const parts = file.path.split("/").filter(Boolean);
      const name = parts.pop();
      if (!name) continue;
      let dir = tree;
      for (const part of parts) {
        const next = dir.children[part];
        if (next?.kind === "dir") { dir = next; continue; }
        dir = dir.children[part] = { kind: "dir", name: part, children: {}, created: now, modified: now };
      }
      const time = file.modified ?? now;
      dir.children[name] = { kind: "file", name, content: file.content, created: time, modified: time };
    }
    const data = JSON.stringify(tree);
    if (bytes(data) > this.capacity) throw full("The files don't fit on the disk");
    await this.backend.save(data);
    await this.load();
    this.changed();
  }

  /**
   * Takes the disk out: saves what's pending, empties the drive and gives back every file that
   * was on it, to download. Its files come from memory, so even a disk that couldn't save gives them all.
   */
  async eject(): Promise<ZipEntry[]> {
    const disk = this.disk;
    if (!disk) return [];
    await disk.flush();
    const files = filesOf(disk.fs);
    this.disk = null;
    // If this fails, the disk is back in the drive after a reload: better than gone
    await this.backend.save("").catch(() => {});
    this.changed();
    return files;
  }

  /** Called when a disk goes in or comes out. Returns a function that stops it. */
  onChange(callback: () => void): () => void {
    this.listeners.add(callback);
    return () => { this.listeners.delete(callback); };
  }

  private async load(): Promise<void> {
    const disk = new Volume({ letter: this.letter, label: "", kind: "floppy", backend: this.backend, saveDelay: this.saveDelay });
    await disk.mount();
    this.disk = disk;
  }

  private changed(): void {
    this.listeners.forEach((listener) => listener());
  }
}
