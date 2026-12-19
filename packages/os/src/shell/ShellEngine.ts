import { fileSize, type VirtualFS, type FSNode } from "../fs/VirtualFS";
import { checkLabel } from "../fs/Volume";

/**
 * A DOS command prompt over VirtualFS drives: DIR, CD, TYPE, COPY and friends,
 * C:\ paths with backslashes (D:\ and the rest when the host gives more drives, each
 * with its own current directory), names matched without regard to case, and DOS's
 * own messages ("Bad command or file name"). Long names are shown as they are.
 */

/** A drive the prompt can reach besides the current one: D: for `DIR D:\` or `COPY D:\x C:\`. */
export interface ShellDrive {
  /** Its files; left out while there's no disk in it, and then it's "Not ready reading drive A". */
  fs?: VirtualFS;
  /** The volume label DIR shows; without one, the volume "has no label". */
  label?: string;
  /** Paths that can't be created, changed or deleted (ACCESS_DENIED). A read-only fs is refused whole. */
  readOnly?: (path: string) => boolean;
  /** Free space, in bytes, for DIR; left out when it isn't known. */
  bytesFree?: number;
  /** The drive is full: COPY and MD refuse, while DEL, REN and MOVE still make room. */
  diskFull?: boolean;
}

export interface ShellContext {
  /** The current drive's files. */
  fs: VirtualFS;
  /** Current directory on the current drive, as a VirtualFS path ("/documents"). */
  cwd: string;
  /** The current drive's letter: C unless said. */
  drive?: string;
  /** The current drive's volume label: DREAMDESK unless said. */
  label?: string;
  /** Opens a file in its app, for START; returns false if nothing can open it. */
  open?: (path: string, drive: string) => boolean;
  /** Paths on the current drive that can't be created, changed or deleted (ACCESS_DENIED). */
  readOnly?: (path: string) => boolean;
  /** Free space on the current drive, in bytes, for DIR; left out when it isn't known. */
  bytesFree?: number;
  /** The current drive is full: COPY and MD refuse, while DEL, REN and MOVE still make room. */
  diskFull?: boolean;
  /** The other drives, by letter ("D"). Without them, the current drive is the only one. */
  drives?: Record<string, ShellDrive>;
  /** The other drives' current directories, by letter: DOS keeps one per drive. A drive not here is at its top. */
  cwds?: Record<string, string>;
}

export interface ShellResult {
  lines: string[];
  /** After changing drive (`D:`): the new current drive's letter. */
  newDrive?: string;
  /** The current directory (a VirtualFS path) on the drive that's current after the command, when it changed: CD, or changing drive. */
  newCwd?: string;
  /** Other drives' current directories that changed, by letter (`CD D:\music` while on C:). */
  cwds?: Record<string, string>;
  /** CLS: clear the screen. */
  clear?: boolean;
  /** EXIT: close the prompt. */
  exit?: boolean;
}

export const SHELL_NAME = "DreamDesk DOS";
export const SHELL_VERSION = "1.0";
/** What the prompt shows when it opens. */
export const SHELL_BANNER = [`${SHELL_NAME} [Version ${SHELL_VERSION}]`, "Type HELP for a list of commands.", ""];

// ── Paths ─────────────────────────────────────────────────────────────────────

/** A VirtualFS path as DOS shows it: "/documents/notes" → "C:\documents\notes" (or on another drive). */
export function toDosPath(path: string, drive = "C"): string {
  return `${drive.toUpperCase()}:\\` + path.split("/").filter(Boolean).join("\\");
}

/** The prompt for a directory: "C:\documents>". */
export const dosPrompt = (cwd: string, drive = "C") => `${toDosPath(cwd, drive)}>`;

const join = (dir: string, name: string) => `${dir === "/" ? "" : dir}/${name}`;
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const isDir = (fs: VirtualFS, path: string) => fs.exists(path) && fs.stat(path).kind === "dir";

/** A child's name as stored, matched without regard to case; null if there's none. */
function findChild(fs: VirtualFS, dir: string, name: string): string | null {
  if (!isDir(fs, dir)) return null;
  const lower = name.toLowerCase();
  return fs.ls(dir).find((n) => n.name.toLowerCase() === lower)?.name ?? null;
}

/** A drive with a disk in it. */
type Ready = ShellDrive & { fs: VirtualFS };

/** Every drive the prompt reaches, the current one included, and where each one is. */
interface Drives {
  current: string;
  get(letter: string): ShellDrive | undefined;
  cwd(letter: string): string;
  open?: ShellContext["open"];
}

function drivesOf(ctx: ShellContext): Drives {
  const current = (ctx.drive ?? "C").toUpperCase();
  const all: Record<string, ShellDrive> = {};
  for (const [letter, d] of Object.entries(ctx.drives ?? {})) all[letter.toUpperCase()] = d;
  all[current] = { fs: ctx.fs, label: ctx.label ?? "DREAMDESK", readOnly: ctx.readOnly, bytesFree: ctx.bytesFree, diskFull: ctx.diskFull };
  const cwds: Record<string, string> = {};
  for (const [letter, cwd] of Object.entries(ctx.cwds ?? {})) cwds[letter.toUpperCase()] = cwd;
  return {
    current,
    get: (letter) => all[letter.toUpperCase()],
    cwd: (letter) => {
      const l = letter.toUpperCase();
      if (l === current) return ctx.cwd;
      const fs = all[l]?.fs;
      const cwd = cwds[l];
      return fs && cwd && isDir(fs, cwd) ? cwd : "/";
    },
    open: ctx.open,
  };
}

/** A place on a drive. */
interface Place { letter: string; drive: Ready; path: string }

const INVALID_DRIVE = "Invalid drive specification";
const notReady = (letter: string) => `Not ready reading drive ${letter}`;

/** The drive a typed path is on: its letter, the drive and the rest of the path; or what DOS said when it isn't there. */
function driveOf(input: string, drives: Drives): { letter: string; drive: Ready; rest: string } | string {
  const typed = input.match(/^([a-z]):/i);
  const letter = typed ? typed[1].toUpperCase() : drives.current;
  const drive = drives.get(letter);
  if (!drive) return INVALID_DRIVE;
  if (!drive.fs) return notReady(letter);
  return { letter, drive: drive as Ready, rest: typed ? input.slice(2) : input };
}

/**
 * What was typed ("..\notes", "D:\music", "\", "README.TXT", "D:"), resolved against
 * its drive's current directory, with names as stored. A last name that doesn't exist
 * is kept as typed, so it can be created. A string for a drive that isn't there or isn't
 * ready (what DOS said), null for a path through folders that don't exist.
 */
function locate(input: string, drives: Drives): Place | string | null {
  const on = driveOf(input, drives);
  if (typeof on === "string") return on;
  const { letter, drive, rest } = on;
  const fs = drive.fs;
  let path = rest.startsWith("\\") ? "/" : drives.cwd(letter);
  const segments = rest.split("\\").filter(Boolean);
  for (const [i, seg] of segments.entries()) {
    if (seg === ".") continue;
    if (seg === "..") { path = parentOf(path); continue; }
    if (!isDir(fs, path)) return null;
    const found = findChild(fs, path, seg);
    if (!found && i < segments.length - 1) return null;
    path = join(path, found ?? seg);
  }
  return { letter, drive, path };
}

/**
 * Resolves what was typed ("..\notes", "C:\documents", "\", "README.TXT")
 * against `cwd`, to a VirtualFS path with names as stored. A last name that
 * doesn't exist is kept as typed, so it can be created. Null for another drive,
 * or a path through folders that don't exist.
 */
export function resolveDosPath(input: string, cwd: string, fs: VirtualFS): string | null {
  const place = locate(input, drivesOf({ fs, cwd }));
  return place && typeof place !== "string" ? place.path : null;
}

// ── Wildcards ─────────────────────────────────────────────────────────────────

function wildcard(pattern: string): (name: string) => boolean {
  if (pattern === "*.*" || pattern === "*") return () => true;
  const re = new RegExp("^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
  return (name) => re.test(name);
}

/** What a name like "*.txt" (files only) or "readme.txt" (anything) names: its folder and names; or why there's none. */
function match(input: string, drives: Drives): { at: Place; names: string[] } | string | null {
  const on = driveOf(input, drives);
  if (typeof on === "string") return on;
  const slash = on.rest.lastIndexOf("\\");
  const last = on.rest.slice(slash + 1);
  if (!/[*?]/.test(last)) {
    const place = locate(input, drives);
    if (!place || typeof place === "string") return place;
    if (!place.drive.fs.exists(place.path)) return null;
    return { at: { ...place, path: parentOf(place.path) }, names: [baseName(place.path)] };
  }
  // The folder part, drive letter and all ("D:" alone is that drive's current folder)
  const at = locate(input.slice(0, input.length - last.length), drives);
  if (!at || typeof at === "string") return at;
  if (!isDir(at.drive.fs, at.path)) return null;
  const matches = wildcard(last);
  const names = at.drive.fs.ls(at.path).filter((n) => n.kind === "file" && matches(n.name)).map((n) => n.name);
  return names.length ? { at, names } : null;
}

// ── Formatting ────────────────────────────────────────────────────────────────

const pad2 = (n: number) => String(n).padStart(2, "0");

// Code page 437, the PC's characters: what DOS showed for each byte. Tab, line feed and carriage
// return stay themselves, so lines still break where a file's do.
const CP437_LOW = " ☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼";
const CP437_HIGH = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";
/** TYPE on a binary file: its bytes as DOS printed them, up to the first Ctrl+Z (end of file to DOS) and at most 2 KB. */
export function cp437(bytes: Uint8Array): string {
  const end = bytes.indexOf(0x1a);
  let text = "";
  for (const b of bytes.subarray(0, Math.min(end === -1 ? bytes.length : end, 2048))) {
    text += b === 9 || b === 10 || b === 13 ? String.fromCharCode(b) : b < 32 ? CP437_LOW[b] : b === 127 ? "⌂" : b < 128 ? String.fromCharCode(b) : CP437_HIGH[b - 128];
  }
  return text;
}

const thousands = (n: number) => n.toLocaleString("en-US");

function stamp(time: number): string {
  const d = new Date(time);
  const ampm = d.getHours() < 12 ? "a" : "p";
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getFullYear() % 100)}  ${pad2(d.getHours() % 12 || 12)}:${pad2(d.getMinutes())}${ampm}`;
}

const dirLine = (time: number, name: string) => `${stamp(time)}    <DIR>          ${name}`;
const fileLine = (time: number, size: number, name: string) => `${stamp(time)}    ${thousands(size).padStart(14)} ${name}`;
const volumeLine = (letter: string, drive: ShellDrive) =>
  drive.label ? ` Volume in drive ${letter} is ${drive.label}` : ` Volume in drive ${letter} has no label`;

// ── Commands ──────────────────────────────────────────────────────────────────

const BAD_COMMAND = "Bad command or file name";
const ACCESS_DENIED = "Access denied";
const FILE_NOT_FOUND = "File not found";
const REQUIRED_PARAMETER = "Required parameter missing";
const INVALID_DIRECTORY = "Invalid directory";
const DISK_FULL = "Insufficient disk space";

/** A command gets its arguments, the drives, and the rest of the line as typed (for names with spaces). */
type Command = (args: string[], drives: Drives, line: string) => ShellResult;
const out = (...lines: string[]): ShellResult => ({ lines });
/** Whether a place can't be changed: a read-only drive (a CD), or a path its host keeps as it is. */
const locked = (...places: Place[]) => places.some((p) => p.drive.fs.readOnly || p.drive.readOnly?.(p.path));
const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, "$1").trim();

const dir: Command = (args, drives) => {
  const switches = args.filter((a) => a.startsWith("/"));
  if (switches.length) return out(`Invalid switch - ${switches[0]}`);
  const target = args[0] ?? ".";

  const on = driveOf(target, drives);
  if (typeof on === "string") return out(on);
  const { letter, drive } = on;
  const fs = drive.fs;
  const place = locate(target, drives);
  let folder: string;
  let entries: FSNode[];
  if (place && typeof place !== "string" && isDir(fs, place.path)) {
    folder = place.path;
    entries = fs.ls(folder);
  } else {
    const found = match(target, drives);
    if (!found || typeof found === "string") return out("", volumeLine(letter, drive), "", FILE_NOT_FOUND);
    folder = found.at.path;
    entries = found.names.map((n) => fs.stat(join(folder, n)));
  }

  const dots = folder === "/" ? [] : [
    dirLine(fs.stat(folder).modified, "."),
    dirLine(fs.stat(parentOf(folder)).modified, ".."),
  ];
  const files = entries.filter((n) => n.kind === "file");
  const dirCount = entries.length - files.length + dots.length;
  const total = files.reduce((sum, f) => sum + fileSize(f), 0);
  return out(
    "",
    volumeLine(letter, drive),
    ` Directory of ${toDosPath(folder, letter)}`,
    "",
    ...dots,
    ...entries.map((n) => (n.kind === "dir" ? dirLine(n.modified, n.name) : fileLine(n.modified, fileSize(n), n.name))),
    `${String(files.length).padStart(16)} File(s) ${thousands(total).padStart(14)} bytes`,
    `${String(dirCount).padStart(16)} Dir(s)${drive.bytesFree === undefined ? "" : ` ${thousands(drive.bytesFree).padStart(15)} bytes free`}`,
  );
};

const cd: Command = (_args, drives, line) => {
  const target = unquote(line);
  if (!target) return out(toDosPath(drives.cwd(drives.current), drives.current));
  // "CD D:" says where D: is, without going there
  const only = target.match(/^([a-z]):$/i);
  if (only) {
    const on = driveOf(target, drives);
    return out(typeof on === "string" ? on : toDosPath(drives.cwd(on.letter), on.letter));
  }
  const place = locate(target, drives);
  if (typeof place === "string") return out(place);
  if (!place || !isDir(place.drive.fs, place.path)) return out(INVALID_DIRECTORY);
  // Another drive's directory changes, but the current drive stays current
  return place.letter === drives.current
    ? { lines: [], newCwd: place.path }
    : { lines: [], cwds: { [place.letter]: place.path } };
};

const md: Command = (_args, drives, line) => {
  const name = unquote(line);
  if (!name) return out(REQUIRED_PARAMETER);
  const place = locate(name, drives);
  if (typeof place === "string") return out(place);
  if (!place || place.path === "/" || place.drive.fs.exists(place.path)) return out("Unable to create directory");
  if (locked(place)) return out(ACCESS_DENIED);
  if (place.drive.diskFull) return out(DISK_FULL);
  place.drive.fs.mkdir(place.path);
  return out();
};

const rd: Command = (_args, drives, line) => {
  const name = unquote(line);
  if (!name) return out(REQUIRED_PARAMETER);
  const place = locate(name, drives);
  if (typeof place === "string") return out(place);
  if (place && place.path === drives.cwd(place.letter)) return out("Attempt to remove current directory");
  if (!place || place.path === "/" || !isDir(place.drive.fs, place.path) || place.drive.fs.ls(place.path).length > 0) {
    return out("Invalid path, not directory,", "or directory not empty");
  }
  if (locked(place)) return out(ACCESS_DENIED);
  place.drive.fs.rm(place.path);
  return out();
};

const del: Command = (args, drives) => {
  if (!args[0]) return out(REQUIRED_PARAMETER);
  const found = match(args[0], drives);
  if (typeof found === "string") return out(found);
  if (!found) return out(FILE_NOT_FOUND);
  const { at } = found;
  const places = found.names.map((n) => ({ ...at, path: join(at.path, n) }));
  if (places.some((p) => isDir(at.drive.fs, p.path)) || locked(...places)) return out(ACCESS_DENIED);
  places.forEach((p) => at.drive.fs.rm(p.path));
  return out();
};

const type: Command = (args, drives) => {
  if (!args[0]) return out(REQUIRED_PARAMETER);
  const place = locate(args[0], drives);
  if (typeof place === "string") return out(place);
  if (!place || !place.drive.fs.exists(place.path)) return out(`File not found - ${args[0]}`);
  if (isDir(place.drive.fs, place.path)) return out(ACCESS_DENIED);
  // A binary file's own bytes, not readBytes' copy of them: TYPE shows 2 KB at most
  const node = place.drive.fs.stat(place.path);
  const text = node.kind === "file" && typeof node.content !== "string" ? cp437(node.content) : place.drive.fs.readFile(place.path);
  return out(...text.split(/\r?\n/));
};

const ren: Command = (args, drives) => {
  if (args.length < 2) return out(REQUIRED_PARAMETER);
  if (/[\\:]/.test(args[1])) return out("Invalid parameter");
  const place = locate(args[0], drives);
  if (typeof place === "string") return out(place);
  const fs = place?.drive.fs;
  if (!place || !fs || place.path === "/" || !fs.exists(place.path)) return out("Duplicate file name or file not found");
  // Changing only the case of a name is fine; taking another one's name isn't
  const taken = findChild(fs, parentOf(place.path), args[1]);
  if (taken && taken !== baseName(place.path)) return out("Duplicate file name or file not found");
  if (locked(place)) return out(ACCESS_DENIED);
  fs.mv(place.path, join(parentOf(place.path), args[1]));
  return out();
};

/** COPY and MOVE: one file, or several by wildcard, into a folder or to a new name, on any drive. */
const transfer = (move: boolean): Command => (args, drives) => {
  const done = (n: number) => `${String(n).padStart(9)} file(s) ${move ? "moved" : "copied"}`;
  if (!args[0]) return out(REQUIRED_PARAMETER);
  const found = match(args[0], drives);
  if (typeof found === "string") return out(found);
  if (!found || found.names.some((n) => isDir(found.at.drive.fs, join(found.at.path, n)))) return out(`File not found - ${args[0]}`);
  const dest = locate(args[1] ?? ".", drives);
  if (typeof dest === "string") return out(dest);
  const intoFolder = !!dest && isDir(dest.drive.fs, dest.path);
  if (!dest || (!intoFolder && (found.names.length > 1 || !isDir(dest.drive.fs, parentOf(dest.path))))) return out(INVALID_DIRECTORY);
  const from = found.at;
  const sameDrive = from.letter === dest.letter;
  // A move on one drive only renames; anything else writes to the destination, which needs the room
  const writes = !move || !sameDrive;
  if (writes && dest.drive.fs.readOnly) return out(ACCESS_DENIED);
  const needed = found.names.reduce((n, name) => n + fileSize(from.drive.fs.stat(join(from.path, name))), 0);
  if (writes && (dest.drive.diskFull || (dest.drive.bytesFree !== undefined && needed > dest.drive.bytesFree))) return out(DISK_FULL, done(0));

  let count = 0;
  for (const name of found.names) {
    const source: Place = { ...from, path: join(from.path, name) };
    const target: Place = { ...dest, path: intoFolder ? join(dest.path, findChild(dest.drive.fs, dest.path, name) ?? name) : dest.path };
    if (sameDrive && target.path === source.path) return out("File cannot be copied onto itself", done(count));
    if (locked(target) || (move && locked(source))) return out(ACCESS_DENIED, ...(count ? [done(count)] : []));
    if (move && sameDrive) {
      if (dest.drive.fs.exists(target.path)) dest.drive.fs.rm(target.path);
      dest.drive.fs.mv(source.path, target.path);
    } else {
      const file = from.drive.fs.stat(source.path);
      if (file.kind === "file") dest.drive.fs.writeFile(target.path, file.content);
      if (move) from.drive.fs.rm(source.path);
    }
    count++;
  }
  return out(done(count));
};

const start: Command = (args, drives) => {
  if (!args[0]) return out(REQUIRED_PARAMETER);
  const place = locate(args[0], drives);
  if (typeof place === "string") return out(place);
  if (!place || !place.drive.fs.exists(place.path)) return out(`Cannot find the file '${args[0]}' (or one of its components).`);
  if (isDir(place.drive.fs, place.path)) return out(ACCESS_DENIED);
  if (!drives.open?.(place.path, place.letter)) return out(`No program is associated with '${baseName(place.path)}'.`);
  return out();
};

const echo: Command = (_args, _drives, line) => {
  if (line === "") return out("ECHO is on");
  // "ECHO." prints an empty line
  return out(line === "." ? "" : line);
};

const date: Command = () => {
  const d = new Date();
  const day = d.toLocaleDateString("en-US", { weekday: "short" });
  return out(`Current date is ${day} ${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${d.getFullYear()}`);
};

const time: Command = () => {
  const d = new Date();
  const ampm = d.getHours() < 12 ? "a" : "p";
  return out(`Current time is ${d.getHours() % 12 || 12}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad2(Math.floor(d.getMilliseconds() / 10))}${ampm}`);
};

/** LABEL [d:] [name]: shows a disk's name, or gives it one. */
const label: Command = (args, drives) => {
  const typed = /^[a-z]:$/i.test(args[0] ?? "");
  const on = driveOf(typed ? args[0] : "", drives);
  if (typeof on === "string") return out(on);
  const name = (typed ? args.slice(1) : args).join(" ");
  if (!name) return out(volumeLine(on.letter, on.drive));
  // A CD's name can't change, nor one on a drive the host keeps from changing
  if (locked({ letter: on.letter, drive: on.drive, path: "/" })) return out(ACCESS_DENIED);
  try {
    on.drive.fs.label = checkLabel(name);
  } catch (error) {
    return out(error instanceof Error && !error.message.startsWith("Access denied") ? error.message : ACCESS_DENIED);
  }
  return out();
};

const HELP = [
  "CD       Shows the current directory, or changes to another",
  "CLS      Clears the screen",
  "COPY     Copies files",
  "DATE     Shows the date",
  "DEL      Deletes files",
  "DIR      Lists the files and directories in a directory",
  "ECHO     Shows a message",
  "EXIT     Closes the prompt",
  "HELP     Lists these commands",
  "LABEL    Shows a disk's name, or gives it one",
  "MD       Makes a directory",
  "MOVE     Moves files",
  "RD       Removes an empty directory",
  "REN      Renames a file or directory",
  "START    Opens a file in its program",
  "TIME     Shows the time",
  "TYPE     Shows what's in a text file",
  "VER      Shows the version",
  "D:       Changes to drive D (any letter)",
];

const COMMANDS: Record<string, Command> = {
  dir,
  cd, chdir: cd,
  md, mkdir: md,
  rd, rmdir: rd,
  del, erase: del,
  type,
  ren, rename: ren,
  label,
  copy: transfer(false),
  move: transfer(true),
  start,
  echo,
  date,
  time,
  cls: () => ({ lines: [], clear: true }),
  ver: () => out("", `${SHELL_NAME} [Version ${SHELL_VERSION}]`, ""),
  help: () => out(...HELP),
  exit: () => ({ lines: [], exit: true }),
};

/** Arguments split on spaces; "quoted names" keep theirs. */
function splitArgs(s: string): string[] {
  return Array.from(s.matchAll(/"([^"]*)"|(\S+)/g), (m) => m[1] ?? m[2]);
}

/** Runs one line typed at the prompt. */
export function executeCommand(input: string, ctx: ShellContext): ShellResult {
  const line = input.trim();
  if (!line) return out();

  const drives = drivesOf(ctx);

  // Changing drive: to where that drive was left
  const change = line.match(/^([a-z]):$/i);
  if (change) {
    const on = driveOf(line, drives);
    if (typeof on === "string") return out(on);
    return on.letter === drives.current ? out() : { lines: [], newDrive: on.letter, newCwd: drives.cwd(on.letter) };
  }

  // The name ends at a space, dot or slash, so "cd.." and "cd\" work as in DOS
  const m = line.match(/^([a-z]+)([\s.\\/].*)?$/i);
  const name = m?.[1].toLowerCase();
  const command = name && Object.prototype.hasOwnProperty.call(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!m || !command) return out(BAD_COMMAND);
  const rest = (m[2] ?? "").replace(/^\s/, "");
  return command(splitArgs(rest), drives, rest.trim());
}
