import { describe, it, expect } from "vitest";
import { VirtualFS } from "../fs/VirtualFS";
import { dosPrompt, executeCommand, resolveDosPath, toDosPath } from "../shell/ShellEngine";
import type { ShellContext } from "../shell/ShellEngine";

function makeCtx(cwd = "/", open?: ShellContext["open"]): ShellContext {
  const fs = new VirtualFS();
  fs.mkdir("/docs");
  fs.mkdir("/docs/Work Notes");
  fs.writeFile("/docs/readme.txt", "hello\nworld");
  fs.writeFile("/docs/todo.txt", "milk");
  fs.writeFile("/docs/photo.png", "");
  return { fs, cwd, open };
}

const run = (cmd: string, ctx: ShellContext) => executeCommand(cmd, ctx);
const fromEnd = (lines: string[], n: number) => lines[lines.length - n];

describe("DOS paths", () => {
  it("shows VirtualFS paths as C:\\ paths, long names and all", () => {
    expect(toDosPath("/")).toBe("C:\\");
    expect(toDosPath("/docs/Work Notes")).toBe("C:\\docs\\Work Notes");
    expect(dosPrompt("/docs")).toBe("C:\\docs>");
  });

  it("resolves what's typed, without regard to case, to names as stored", () => {
    const { fs } = makeCtx();
    expect(resolveDosPath("DOCS\\README.TXT", "/", fs)).toBe("/docs/readme.txt");
    expect(resolveDosPath("..\\docs", "/docs", fs)).toBe("/docs");
    expect(resolveDosPath("\\", "/docs", fs)).toBe("/");
    expect(resolveDosPath("C:\\docs\\.", "/", fs)).toBe("/docs");
    expect(resolveDosPath("work notes", "/docs", fs)).toBe("/docs/Work Notes");
  });

  it("keeps a new last name as typed, and refuses other drives and missing folders", () => {
    const { fs } = makeCtx();
    expect(resolveDosPath("New", "/docs", fs)).toBe("/docs/New");
    expect(resolveDosPath("D:\\docs", "/", fs)).toBeNull();
    expect(resolveDosPath("nope\\file.txt", "/", fs)).toBeNull();
    expect(resolveDosPath("readme.txt\\x", "/docs", fs)).toBeNull();
  });
});

describe("the prompt", () => {
  it("answers anything it doesn't know the DOS way, Unix commands included", () => {
    const ctx = makeCtx();
    for (const cmd of ["ls", "cat readme.txt", "pwd", "readme.txt", "constructor", "dirx"]) {
      expect(run(cmd, ctx).lines).toEqual(["Bad command or file name"]);
    }
  });

  it("takes commands in any case, and ignores blank lines", () => {
    const ctx = makeCtx("/docs");
    expect(run("TYPE todo.txt", ctx).lines).toEqual(["milk"]);
    expect(run("Type TODO.TXT", ctx).lines).toEqual(["milk"]);
    expect(run("   ", ctx).lines).toEqual([]);
  });

  it("only has drive C", () => {
    const ctx = makeCtx();
    expect(run("c:", ctx).lines).toEqual([]);
    expect(run("A:", ctx).lines).toEqual(["Invalid drive specification"]);
  });
});

describe("DIR", () => {
  it("lists folders and files with dates, sizes and long names, plus . and ..", () => {
    const lines = run("dir", makeCtx("/docs")).lines;
    expect(lines).toContain(" Directory of C:\\docs");
    expect(lines.some((l) => /<DIR>\s+\.$/.test(l))).toBe(true);
    expect(lines.some((l) => /<DIR>\s+Work Notes$/.test(l))).toBe(true);
    expect(lines.some((l) => /^\d\d-\d\d-\d\d {2}\d\d:\d\d[ap]\s+11 readme\.txt$/.test(l))).toBe(true);
    expect(fromEnd(lines, 2)).toMatch(/^\s+3 File\(s\)\s+15 bytes$/);
    expect(fromEnd(lines, 1)).toMatch(/^\s+3 Dir\(s\)$/);
  });

  it("has no . and .. at the root", () => {
    const lines = run("dir", makeCtx()).lines;
    expect(lines.some((l) => /<DIR>\s+\.\.?$/.test(l))).toBe(false);
    expect(fromEnd(lines, 1)).toMatch(/^\s+1 Dir\(s\)$/);
  });

  it("lists another folder, or files by wildcard", () => {
    const ctx = makeCtx();
    expect(run("dir docs", ctx).lines).toContain(" Directory of C:\\docs");
    const txt = run("dir docs\\*.TXT", ctx).lines;
    expect(txt.filter((l) => l.endsWith(".txt"))).toHaveLength(2);
    expect(txt.some((l) => l.endsWith("photo.png"))).toBe(false);
  });

  it("says when nothing matches, and refuses switches it doesn't have", () => {
    const ctx = makeCtx("/docs");
    expect(fromEnd(run("dir *.doc", ctx).lines, 1)).toBe("File not found");
    expect(run("dir /w", ctx).lines).toEqual(["Invalid switch - /w"]);
  });
});

describe("CD", () => {
  it("shows the current directory without an argument", () => {
    expect(run("cd", makeCtx("/docs")).lines).toEqual(["C:\\docs"]);
  });

  it("changes directory, the DOS ways included", () => {
    expect(run("cd docs", makeCtx()).newCwd).toBe("/docs");
    expect(run("cd..", makeCtx("/docs")).newCwd).toBe("/");
    expect(run("cd\\", makeCtx("/docs/Work Notes")).newCwd).toBe("/");
    expect(run("chdir C:\\DOCS", makeCtx()).newCwd).toBe("/docs");
  });

  it("takes names with spaces, quoted or not", () => {
    expect(run("cd Work Notes", makeCtx("/docs")).newCwd).toBe("/docs/Work Notes");
    expect(run('cd "work notes"', makeCtx("/docs")).newCwd).toBe("/docs/Work Notes");
  });

  it("refuses files and folders that don't exist", () => {
    expect(run("cd nope", makeCtx()).lines).toEqual(["Invalid directory"]);
    expect(run("cd readme.txt", makeCtx("/docs")).lines).toEqual(["Invalid directory"]);
  });
});

describe("TYPE", () => {
  it("shows a file line by line", () => {
    expect(run("type readme.txt", makeCtx("/docs")).lines).toEqual(["hello", "world"]);
  });

  it("refuses folders and missing files", () => {
    const ctx = makeCtx("/docs");
    expect(run("type nope.txt", ctx).lines).toEqual(["File not found - nope.txt"]);
    expect(run('type "Work Notes"', ctx).lines).toEqual(["Access denied"]);
    expect(run("type", ctx).lines).toEqual(["Required parameter missing"]);
  });
});

describe("MD and RD", () => {
  it("makes a directory, even with spaces in its name", () => {
    const ctx = makeCtx("/docs");
    expect(run("md Old Stuff", ctx).lines).toEqual([]);
    expect(ctx.fs.stat("/docs/Old Stuff").kind).toBe("dir");
  });

  it("won't make one that exists (in any case) or whose parent doesn't", () => {
    const ctx = makeCtx("/docs");
    expect(run("mkdir WORK NOTES", ctx).lines).toEqual(["Unable to create directory"]);
    expect(run("md nope\\new", ctx).lines).toEqual(["Unable to create directory"]);
  });

  it("removes only empty directories, and not the current one", () => {
    const ctx = makeCtx("/");
    expect(run("rd docs", ctx).lines).toEqual(["Invalid path, not directory,", "or directory not empty"]);
    expect(run("rd docs\\work notes", ctx).lines).toEqual([]);
    expect(ctx.fs.exists("/docs/Work Notes")).toBe(false);
    expect(run("rd .", makeCtx("/docs")).lines).toEqual(["Attempt to remove current directory"]);
  });
});

describe("DEL", () => {
  it("deletes a file, or files by wildcard", () => {
    const ctx = makeCtx("/docs");
    run("del README.TXT", ctx);
    expect(ctx.fs.exists("/docs/readme.txt")).toBe(false);
    run("erase *.txt", ctx);
    expect(ctx.fs.ls("/docs").map((n) => n.name)).toEqual(["Work Notes", "photo.png"]);
  });

  it("doesn't delete folders, or what isn't there", () => {
    const ctx = makeCtx("/docs");
    expect(run('del "Work Notes"', ctx).lines).toEqual(["Access denied"]);
    expect(run("del *.doc", ctx).lines).toEqual(["File not found"]);
  });
});

describe("REN", () => {
  it("renames, including just changing the case", () => {
    const ctx = makeCtx("/docs");
    run("ren todo.txt shopping.txt", ctx);
    expect(ctx.fs.readFile("/docs/shopping.txt")).toBe("milk");
    run("rename shopping.txt Shopping.txt", ctx);
    expect(ctx.fs.exists("/docs/Shopping.txt")).toBe(true);
  });

  it("won't take another file's name, rename into another folder, or find what isn't there", () => {
    const ctx = makeCtx("/docs");
    expect(run("ren todo.txt README.txt", ctx).lines).toEqual(["Duplicate file name or file not found"]);
    expect(run("ren nope.txt x.txt", ctx).lines).toEqual(["Duplicate file name or file not found"]);
    expect(run("ren todo.txt \\todo.txt", ctx).lines).toEqual(["Invalid parameter"]);
  });
});

describe("COPY and MOVE", () => {
  it("copies a file to a new name, or into a folder", () => {
    const ctx = makeCtx("/docs");
    expect(run("copy todo.txt list.txt", ctx).lines).toEqual(["        1 file(s) copied"]);
    expect(ctx.fs.readFile("/docs/list.txt")).toBe("milk");
    run('copy *.txt "work notes"', ctx);
    expect(ctx.fs.ls("/docs/Work Notes").map((n) => n.name)).toEqual(["readme.txt", "todo.txt", "list.txt"]);
  });

  it("won't copy a file onto itself, or what isn't there", () => {
    const ctx = makeCtx("/docs");
    expect(run("copy todo.txt TODO.TXT", ctx).lines[0]).toBe("File cannot be copied onto itself");
    expect(run("copy nope.txt x.txt", ctx).lines).toEqual(["File not found - nope.txt"]);
    expect(run("copy *.txt one.txt", ctx).lines).toEqual(["Invalid directory"]);
  });

  it("moves files into a folder", () => {
    const ctx = makeCtx("/docs");
    expect(run("move *.txt \\", ctx).lines).toEqual(["        2 file(s) moved"]);
    expect(ctx.fs.ls("/").map((n) => n.name)).toEqual(["docs", "readme.txt", "todo.txt"]);
    expect(ctx.fs.exists("/docs/todo.txt")).toBe(false);
  });
});

describe("START", () => {
  it("opens a file in its program", () => {
    const opened: string[] = [];
    const ctx = makeCtx("/docs", (path) => { opened.push(path); return true; });
    expect(run("start README.TXT", ctx).lines).toEqual([]);
    expect(opened).toEqual(["/docs/readme.txt"]);
  });

  it("says when nothing can open it, or it isn't there", () => {
    const ctx = makeCtx("/docs", () => false);
    expect(run("start photo.png", ctx).lines).toEqual(["No program is associated with 'photo.png'."]);
    expect(run("start nope.txt", ctx).lines[0]).toMatch(/^Cannot find the file 'nope.txt'/);
  });
});

describe("read-only paths", () => {
  it("can be listed and read, but not changed", () => {
    const ctx = { ...makeCtx("/docs"), readOnly: (p: string) => p.startsWith("/docs/Work Notes") || p === "/docs/Empty" };
    ctx.fs.writeFile("/docs/Work Notes/plan.txt", "x");
    ctx.fs.mkdir("/docs/Empty");
    expect(run('dir "Work Notes"', ctx).lines.some((l) => l.endsWith("plan.txt"))).toBe(true);
    expect(run('type "Work Notes\\plan.txt"', ctx).lines).toEqual(["x"]);
    for (const cmd of ['md "Work Notes\\new"', "rd Empty", 'del "Work Notes\\plan.txt"', 'ren "Work Notes" Old', 'copy todo.txt "Work Notes"', 'move "Work Notes\\plan.txt" .']) {
      expect(run(cmd, ctx).lines, cmd).toEqual(["Access denied"]);
    }
    expect(ctx.fs.ls("/docs/Work Notes").map((n) => n.name)).toEqual(["plan.txt"]);
  });
});

describe("other commands", () => {
  it("ECHO shows a message, its state, or an empty line", () => {
    const ctx = makeCtx();
    expect(run("echo Hello there", ctx).lines).toEqual(["Hello there"]);
    expect(run("echo", ctx).lines).toEqual(["ECHO is on"]);
    expect(run("echo.", ctx).lines).toEqual([""]);
  });

  it("CLS clears, EXIT closes", () => {
    const ctx = makeCtx();
    expect(run("cls", ctx).clear).toBe(true);
    expect(run("exit", ctx).exit).toBe(true);
  });

  it("VER, DATE, TIME and HELP answer", () => {
    const ctx = makeCtx();
    expect(run("ver", ctx).lines).toContain("DreamDesk DOS [Version 1.0]");
    expect(run("date", ctx).lines[0]).toMatch(/^Current date is \w{3} \d\d-\d\d-\d{4}$/);
    expect(run("time", ctx).lines[0]).toMatch(/^Current time is \d{1,2}:\d\d:\d\d\.\d\d[ap]$/);
    expect(run("help", ctx).lines.some((l) => l.startsWith("DIR"))).toBe(true);
  });
});

describe("disk space", () => {
  it("DIR ends with the bytes free, as DOS did, when the prompt knows them", () => {
    const ctx = { ...makeCtx("/docs"), bytesFree: 6_442_450_944 };
    expect(fromEnd(run("dir", ctx).lines, 1)).toMatch(/^\s+3 Dir\(s\)\s+6,442,450,944 bytes free$/);
  });

  it("DIR leaves the free space out when the prompt doesn't know it", () => {
    expect(fromEnd(run("dir", makeCtx("/docs")).lines, 1)).toMatch(/^\s+3 Dir\(s\)$/);
  });

  it("COPY refuses when the disk is full, and copies nothing", () => {
    const ctx = { ...makeCtx("/docs"), diskFull: true };
    expect(run("copy todo.txt copy.txt", ctx).lines).toEqual(["Insufficient disk space", "        0 file(s) copied"]);
    expect(ctx.fs.exists("/docs/copy.txt")).toBe(false);
  });

  it("MD refuses when the disk is full", () => {
    const ctx = { ...makeCtx("/docs"), diskFull: true };
    expect(run("md new", ctx).lines).toEqual(["Insufficient disk space"]);
    expect(ctx.fs.exists("/docs/new")).toBe(false);
  });

  it("deleting, renaming and moving still work on a full disk, so space can be made", () => {
    const ctx = { ...makeCtx("/docs"), diskFull: true };
    expect(run("del photo.png", ctx).lines).toEqual([]);
    expect(run("ren todo.txt list.txt", ctx).lines).toEqual([]);
    expect(run("move list.txt ..", ctx).lines).toEqual(["        1 file(s) moved"]);
  });
});

describe("drives", () => {
  /** C: with docs, D: a read-only CD with music, A: with no disk. */
  function withDrives(over: Partial<ShellContext> = {}): ShellContext {
    const ctx = makeCtx("/docs");
    const cd = new VirtualFS();
    cd.mkdir("/music");
    cd.writeFile("/music/song.mp3", "/music/song.mp3");
    cd.writeFile("/readme.txt", "on the cd");
    const disc = new VirtualFS({ readOnly: true });
    disc.deserialize(cd.serialize());
    return {
      ...ctx,
      bytesFree: 1000,
      drives: { D: { fs: disc, label: "DREAMDESK_CD", bytesFree: 0 }, A: {} },
      ...over,
    };
  }
  /** Runs commands one after another, keeping the drive and each drive's directory as a host would. */
  function session(ctx: ShellContext) {
    let state = { drive: ctx.drive ?? "C", cwds: { ...ctx.cwds, [ctx.drive ?? "C"]: ctx.cwd } as Record<string, string> };
    const fsOf = (l: string) => (l === "C" ? ctx.fs : ctx.drives![l].fs!);
    return {
      run(cmd: string) {
        const r = executeCommand(cmd, { ...ctx, fs: fsOf(state.drive), drive: state.drive, cwd: state.cwds[state.drive] ?? "/", cwds: state.cwds,
          label: state.drive === "C" ? undefined : ctx.drives![state.drive].label,
          drives: { ...ctx.drives, C: { fs: ctx.fs, label: "DREAMDESK", bytesFree: ctx.bytesFree } } });
        const drive = r.newDrive ?? state.drive;
        state = { drive, cwds: { ...state.cwds, ...r.cwds, ...(r.newCwd ? { [drive]: r.newCwd } : {}) } };
        return r;
      },
      get prompt() { return dosPrompt(state.cwds[state.drive] ?? "/", state.drive); },
    };
  }

  it("shows paths and the prompt on any drive", () => {
    expect(toDosPath("/music", "D")).toBe("D:\\music");
    expect(dosPrompt("/", "d")).toBe("D:\\>");
  });

  it("changes drive, each keeping its own directory, as DOS did", () => {
    const s = session(withDrives());
    expect(s.prompt).toBe("C:\\docs>");
    expect(s.run("d:")).toEqual({ lines: [], newDrive: "D", newCwd: "/" });
    expect(s.prompt).toBe("D:\\>");
    s.run("cd music");
    expect(s.prompt).toBe("D:\\music>");
    s.run("C:");
    expect(s.prompt).toBe("C:\\docs>");
    s.run("d:");
    expect(s.prompt).toBe("D:\\music>");
    expect(s.run("d:")).toEqual({ lines: [] });
  });

  it("says a drive isn't there, or has no disk in it", () => {
    const ctx = withDrives();
    expect(run("e:", ctx).lines).toEqual(["Invalid drive specification"]);
    expect(run("a:", ctx).lines).toEqual(["Not ready reading drive A"]);
    expect(run("dir a:\\", ctx).lines).toEqual(["Not ready reading drive A"]);
    expect(run("type e:\\x.txt", ctx).lines).toEqual(["Invalid drive specification"]);
  });

  it("lists another drive with its label, its own directory and free space", () => {
    const lines = run("dir D:\\music", withDrives()).lines;
    expect(lines[1]).toBe(" Volume in drive D is DREAMDESK_CD");
    expect(lines[2]).toBe(" Directory of D:\\music");
    expect(lines.some((l) => l.endsWith(" song.mp3"))).toBe(true);
    expect(fromEnd(lines, 1)).toMatch(/Dir\(s\)\s+0 bytes free$/);
    expect(run("dir d:", withDrives({ cwds: { D: "/music" } })).lines[2]).toBe(" Directory of D:\\music");
    expect(run("dir", withDrives({ drives: { D: { fs: new VirtualFS() } } })).lines[1]).toBe(" Volume in drive C is DREAMDESK");
    expect(run("dir d:\\", withDrives({ drives: { D: { fs: new VirtualFS() } } })).lines[1]).toBe(" Volume in drive D has no label");
  });

  it("CD on another drive changes its directory there, not the current drive", () => {
    const ctx = withDrives();
    expect(run("cd d:\\music", ctx)).toEqual({ lines: [], cwds: { D: "/music" } });
    expect(run("cd d:", withDrives({ cwds: { D: "/music" } })).lines).toEqual(["D:\\music"]);
    expect(run("cd", ctx).lines).toEqual(["C:\\docs"]);
    expect(run("cd d:\\nope", ctx).lines).toEqual(["Invalid directory"]);
  });

  it("forgets a directory a drive no longer has", () => {
    expect(run("cd d:", withDrives({ cwds: { D: "/gone" } })).lines).toEqual(["D:\\"]);
  });

  it("reads and opens files on another drive", () => {
    const opened: [string, string][] = [];
    const ctx = withDrives({ open: (path, drive) => { opened.push([path, drive]); return true; } });
    expect(run("type d:\\README.TXT", ctx).lines).toEqual(["on the cd"]);
    expect(run("start d:\\music\\song.mp3", ctx).lines).toEqual([]);
    expect(opened).toEqual([["/music/song.mp3", "D"]]);
  });

  it("copies between drives, and moves (copy, then delete the original)", () => {
    const ctx = withDrives();
    expect(run("copy d:\\music\\song.mp3 c:\\", ctx).lines).toEqual(["        1 file(s) copied"]);
    expect(ctx.fs.readFile("/song.mp3")).toBe("/music/song.mp3");
    expect(run("copy d:\\*.txt", ctx).lines).toEqual(["        1 file(s) copied"]);
    expect(ctx.fs.readFile("/docs/readme.txt")).toBe("on the cd");

    const floppy = new VirtualFS();
    const two = withDrives({ drives: { ...withDrives().drives, A: { fs: floppy } } });
    expect(run("move todo.txt a:\\", two).lines).toEqual(["        1 file(s) moved"]);
    expect(floppy.readFile("/todo.txt")).toBe("milk");
    expect(two.fs.exists("/docs/todo.txt")).toBe(false);
  });

  it("refuses every change on a read-only drive, with Access denied", () => {
    const ctx = withDrives();
    const before = ctx.drives!.D.fs!.serialize();
    expect(run("copy todo.txt d:\\", ctx).lines).toEqual(["Access denied"]);
    expect(run("md d:\\new", ctx).lines).toEqual(["Access denied"]);
    expect(run("del d:\\readme.txt", ctx).lines).toEqual(["Access denied"]);
    expect(run("ren d:\\readme.txt x.txt", ctx).lines).toEqual(["Access denied"]);
    expect(run("move d:\\readme.txt c:\\", ctx).lines).toEqual(["Access denied"]);
    expect(ctx.fs.exists("/readme.txt")).toBe(false); // nothing half-moved
    expect(ctx.drives!.D.fs!.serialize()).toBe(before);
    // On the CD itself too
    const onD = withDrives({ fs: ctx.drives!.D.fs!, drive: "D", cwd: "/", label: "DREAMDESK_CD" });
    expect(run("md new", onD).lines).toEqual(["Access denied"]);
  });

  it("refuses to copy more than the destination has room for", () => {
    const floppy = new VirtualFS();
    const ctx = withDrives({ drives: { A: { fs: floppy, bytesFree: 4 } } });
    expect(run("copy todo.txt a:\\", ctx).lines).toEqual(["        1 file(s) copied"]); // "milk": 4 bytes
    expect(run("copy readme.txt a:\\", ctx).lines).toEqual(["Insufficient disk space", "        0 file(s) copied"]);
    expect(floppy.exists("/readme.txt")).toBe(false);
  });

  it("refuses to copy to a full drive, but copies from it", () => {
    const floppy = new VirtualFS();
    const ctx = withDrives({ drives: { A: { fs: floppy, diskFull: true } }, diskFull: false });
    expect(run("copy todo.txt a:\\", ctx).lines).toEqual(["Insufficient disk space", "        0 file(s) copied"]);
    expect(floppy.exists("/todo.txt")).toBe(false);
  });
});
