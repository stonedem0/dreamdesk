/** A file to put in a zip: its path inside it ("notes/todo.txt"), its text, and when it last changed. */
export interface ZipEntry {
  path: string;
  /** Text (written as UTF-8) or bytes. */
  content: string | Uint8Array;
  modified?: number;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A time as zip keeps it: MS-DOS's date and time, to two seconds, from 1980 on. */
function dosTime(time: number): { date: number; time: number } {
  const d = new Date(Math.max(time, Date.UTC(1980, 0, 1, 12)));
  return {
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
  };
}

/**
 * Packs text files into a zip, stored as they are (no compression: a floppy's worth of text is small,
 * and every unzip reads it). Names are UTF-8. Folders come from the paths.
 */
export function zipFiles(entries: ZipEntry[]): Uint8Array {
  const utf8 = new TextEncoder();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = utf8.encode(entry.path);
    const data = typeof entry.content === "string" ? utf8.encode(entry.content) : entry.content;
    const crc = crc32(data);
    const { date, time } = dosTime(entry.modified ?? Date.now());

    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);   // local file header
    head.setUint16(4, 20, true);           // version needed: 2.0
    head.setUint16(6, 0x0800, true);       // names are UTF-8
    head.setUint16(8, 0, true);            // stored
    head.setUint16(10, time, true);
    head.setUint16(12, date, true);
    head.setUint32(14, crc, true);
    head.setUint32(18, data.length, true);
    head.setUint32(22, data.length, true);
    head.setUint16(26, name.length, true);
    head.setUint16(28, 0, true);
    local.push(new Uint8Array(head.buffer), name, data);

    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);    // central directory header
    dir.setUint16(4, 20, true);            // made by: 2.0
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, 0, true);
    dir.setUint16(12, time, true);
    dir.setUint16(14, date, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, data.length, true);
    dir.setUint16(28, name.length, true);
    dir.setUint32(42, offset, true);       // where its local header is
    central.push(new Uint8Array(dir.buffer), name);

    offset += 30 + name.length + data.length;
  }
  const centralSize = central.reduce((n, part) => n + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);      // end of central directory
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  const parts = [...local, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
