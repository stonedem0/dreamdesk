import type { VirtualFS } from "./VirtualFS";
import type { ZipEntry } from "./zip";

/** The biggest file taken from the visitor's computer by default: every file is kept in memory. */
export const MAX_IMPORT = 50 * 1024 * 1024;

/** A file from the visitor's computer, with its path inside a dropped folder ("trip/beach.jpg"; "trip/empty/" for an empty folder). */
export interface Dropped {
  path: string;
  file: File;
}

/** Whether a drag holds files from the visitor's computer (not text, or something dragged inside the page). */
export const hasFiles = (data: DataTransfer | null | undefined) => !!data && [...data.types].includes("Files");

/** All of a dropped folder's entries: readEntries gives them a batch at a time, until an empty one. */
async function entriesOf(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return all;
    all.push(...batch);
  }
}

async function walk(entry: FileSystemEntry, prefix: string): Promise<Dropped[]> {
  const path = `${prefix}${entry.name}`;
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    return [{ path, file }];
  }
  const children = await entriesOf(entry as FileSystemDirectoryEntry);
  const inside = (await Promise.all(children.map((child) => walk(child, `${path}/`)))).flat();
  // An empty folder still comes in, as a folder
  return inside.length ? inside : [{ path: `${path}/`, file: new File([], "") }];
}

/**
 * What was dropped: files, and folders with everything in them. Call it in the drop event itself:
 * the browser lets a drop's entries be read only then (the reading itself can go on after).
 */
export function droppedFiles(data: DataTransfer): Promise<Dropped[]> {
  const entries = [...data.items].map((item) => item.webkitGetAsEntry?.() ?? null);
  if (entries.length && entries.every(Boolean)) {
    return Promise.all(entries.map((entry) => walk(entry!, ""))).then((lists) => lists.flat());
  }
  // No entries (older browsers, or tests): the files, without folders
  return Promise.resolve([...data.files].map((file) => ({ path: file.name, file })));
}

/** Splits off the files over `max` bytes (by their paths), before a byte of them is read. */
export function withoutTooBig(list: Dropped[], max = MAX_IMPORT): { fit: Dropped[]; tooBig: string[] } {
  const tooBig = list.filter((d) => !d.path.endsWith("/") && d.file.size > max);
  return { fit: list.filter((d) => !tooBig.includes(d)), tooBig: tooBig.map((d) => d.path) };
}

/**
 * Roughly the room files take on a disk, known before reading them: their sizes, plus `perEntry`
 * bytes for each file and folder (`FLOPPY_ENTRY` on a floppy; 0 on a hard disk).
 */
export const roomFor = (list: Dropped[], perEntry = 0) => list.reduce((n, d) => n + d.file.size + perEntry, 0);

/** Extensions of files that are text whatever their encoding, by default. */
export const TEXT_EXTENSIONS = ["txt", "log", "ini", "md", "csv", "bat", "url"];

/**
 * A file's bytes as UTF-8 text, or null if they aren't: they must decode cleanly and have no NUL
 * bytes (which no text file has, and nearly every image, song or program does).
 */
function utf8(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Whether a file's bytes are UTF-8 text. */
export const isText = (bytes: Uint8Array) => utf8(bytes) !== null;

/**
 * A file's text, or null if it isn't text. UTF-8 is text; so is UTF-16 with its byte order mark
 * (Windows Notepad's "Unicode"); and a file with one of `textExtensions` that's neither is read as
 * Windows-1252 (Notepad's "ANSI", how most older .txt files were saved).
 */
export function readText(name: string, bytes: Uint8Array, textExtensions: Iterable<string> = TEXT_EXTENSIONS): string | null {
  const text = utf8(bytes);
  if (text !== null) return text;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (name.includes(".") && new Set(textExtensions).has(ext) && !bytes.includes(0)) return new TextDecoder("windows-1252").decode(bytes);
  return null;
}

/** Reads files from the visitor's computer: text as text (so a text editor edits it), the rest as bytes. */
export async function readDropped(list: Dropped[], textExtensions?: Iterable<string>): Promise<{ files: ZipEntry[]; folders: string[] }> {
  const files: ZipEntry[] = [];
  const folders: string[] = [];
  for (const { path, file } of list) {
    if (path.endsWith("/")) { folders.push(path.slice(0, -1)); continue; }
    const bytes = new Uint8Array(await file.arrayBuffer());
    files.push({ path, content: readText(file.name, bytes, textExtensions) ?? bytes, modified: file.lastModified });
  }
  return { files, folders };
}

/** `name`, or the first of "name (2).ext", "name (3).ext"… that isn't in `taken` (case ignored), as Windows named copies. */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  if (!lower.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!lower.has(candidate.toLowerCase())) return candidate;
  }
}

const child = (dir: string, name: string) => `${dir === "/" ? "" : dir}/${name}`;

/**
 * Copies files in from the visitor's computer into `parent`. `files` paths may have folders
 * ("trip/beach.jpg"); `folders` are empty ones ("trip/empty"). Each file or folder at the top that
 * takes a name already in `parent`, or one given earlier in the same call, gets a new one
 * ("photo (2).jpg"); inside a dropped folder, names are kept. `alsoTaken` adds names to avoid
 * besides what's in `parent` (folders an app shows under other names). Returns the paths of what
 * was copied in, at the top.
 */
export function importFiles(
  fs: VirtualFS,
  parent: string,
  files: { path: string; content: string | Uint8Array }[],
  folders: string[] = [],
  alsoTaken: string[] = [],
): string[] {
  const tops = new Map<string, string>();
  const place = (path: string, isFolder: boolean) => {
    const [top, ...rest] = path.split("/").filter(Boolean);
    if (!tops.has(top)) {
      tops.set(top, uniqueName(top, [...fs.ls(parent).map((n) => n.name), ...alsoTaken, ...tops.values()]));
      // Claimed now, so the next file or folder sees the name is taken
      if (rest.length || isFolder) fs.mkdir(child(parent, tops.get(top)!));
    }
    let at = child(parent, tops.get(top)!);
    rest.forEach((part, i) => {
      at = child(at, part);
      if (i < rest.length - 1 || isFolder) fs.mkdir(at);
    });
    return at;
  };
  for (const folder of folders) place(folder, true);
  for (const file of files) {
    const path = place(file.path, false);
    // A folder came in with this name: the file can't take its place
    if (!fs.exists(path) || fs.stat(path).kind === "file") fs.writeFile(path, file.content);
  }
  return [...tops.values()].map((name) => child(parent, name));
}
