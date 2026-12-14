import { describe, expect, it } from "vitest";
import { crc32, zipFiles } from "../fs/zip";

/** Reads a stored zip back from its central directory: each file's name, text and date. */
function unzip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const text = new TextDecoder();
  const out: { name: string; content: string; crcOk: boolean; date: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = text.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(local, true)).toBe(0x04034b50);
    const start = local + 30 + view.getUint16(local + 26, true);
    const data = bytes.subarray(start, start + size);
    out.push({ name, content: text.decode(data), crcOk: crc32(data) === crc, date: view.getUint16(at + 14, true) });
    at += 46 + nameLength;
  }
  return out;
}

describe("zipFiles", () => {
  it("packs text files, folders in their paths and UTF-8 names, that read back", () => {
    const zip = zipFiles([
      { path: "readme.txt", content: "hello", modified: new Date(1998, 5, 25, 10, 30).getTime() },
      { path: "notes/café.txt", content: "crème brûlée" },
    ]);
    const files = unzip(zip);
    expect(files.map((f) => [f.name, f.content, f.crcOk])).toEqual([
      ["readme.txt", "hello", true],
      ["notes/café.txt", "crème brûlée", true],
    ]);
    expect(files[0].date).toBe(((1998 - 1980) << 9) | (6 << 5) | 25);
  });

  it("makes an empty zip of nothing", () => {
    expect(unzip(zipFiles([]))).toEqual([]);
  });

  it("checks with the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});
