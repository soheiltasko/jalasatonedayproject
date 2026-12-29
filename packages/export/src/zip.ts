/**
 * Minimal ZIP writer (method 0 = stored).
 *
 * DOCX is a ZIP of XML parts, and a meeting bundle is a ZIP of exports, so the product needs an
 * archive writer that behaves identically in Node (API) and the browser (web/desktop UI) without
 * a dependency — hence plain `Uint8Array`/`DataView` and no `Buffer` (this package is bundled
 * into the web app). Stored entries are valid ZIP: Word, Explorer, 7-Zip, `unzip` and Node's
 * `zlib` all read them. Compression is deliberately skipped because `zlib` is unavailable in the
 * browser and a half-compressed container is worse than a larger valid one.
 */

export interface ZipEntryLike {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE: number[] = [];
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb8_8320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  let c = 0xff_ff_ff_ff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xff_ff_ff_ff) >>> 0;
}

/** Fixed DOS timestamp (1980-01-01 00:00:02) keeps generated archives byte-stable. */
const DOS_TIME = 0x0000;
const DOS_DATE = 0x2151;

class ByteWriter {
  private readonly parts: Uint8Array[] = [];
  private size = 0;

  get length(): number {
    return this.size;
  }

  bytes(view: Uint8Array): void {
    this.parts.push(view);
    this.size += view.length;
  }

  u16(value: number): void {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, value, true);
    this.bytes(b);
  }

  u32(value: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, value, true);
    this.bytes(b);
  }

  result(): Uint8Array {
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const part of this.parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
}

function header(size: number): { view: DataView; bytes: Uint8Array } {
  const bytes = new Uint8Array(size);
  return { view: new DataView(bytes.buffer), bytes };
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

export function buildZip(entries: readonly ZipEntryLike[]): Uint8Array {
  const out = new ByteWriter();
  const central = new ByteWriter();
  const offsets: number[] = [];

  for (const entry of entries) {
    // Archive members are written to disk by clients, so a name must never escape its folder:
    // no backslashes (Windows traversal), no leading slash, no drive letter, no `..` segment.
    const unsafe =
      entry.name.includes('\\') ||
      entry.name.startsWith('/') ||
      /^[a-zA-Z]:/.test(entry.name) ||
      entry.name.split('/').includes('..');
    if (unsafe) {
      throw new Error(`zip entry name must be a relative POSIX path: ${entry.name}`);
    }
    const name = utf8(entry.name);
    const crc = crc32(entry.data);
    offsets.push(out.length);

    const local = header(30);
    local.view.setUint32(0, 0x0403_4b50, true);
    local.view.setUint16(4, 20, true); // version needed
    local.view.setUint16(6, 0x0800, true); // bit 11: UTF-8 names
    local.view.setUint16(8, 0, true); // method: stored
    local.view.setUint16(10, DOS_TIME, true);
    local.view.setUint16(12, DOS_DATE, true);
    local.view.setUint32(14, crc, true);
    local.view.setUint32(18, entry.data.length, true);
    local.view.setUint32(22, entry.data.length, true);
    local.view.setUint16(26, name.length, true);
    local.view.setUint16(28, 0, true);
    out.bytes(local.bytes);
    out.bytes(name);
    out.bytes(entry.data);

    const dir = header(46);
    dir.view.setUint32(0, 0x0201_4b50, true);
    dir.view.setUint16(4, 20, true); // version made by
    dir.view.setUint16(6, 20, true); // version needed
    dir.view.setUint16(8, 0x0800, true);
    dir.view.setUint16(10, 0, true); // method
    dir.view.setUint16(12, DOS_TIME, true);
    dir.view.setUint16(14, DOS_DATE, true);
    dir.view.setUint32(16, crc, true);
    dir.view.setUint32(20, entry.data.length, true);
    dir.view.setUint32(24, entry.data.length, true);
    dir.view.setUint16(28, name.length, true);
    dir.view.setUint32(38, 0, true); // external attributes
    dir.view.setUint32(42, offsets[offsets.length - 1], true);
    central.bytes(dir.bytes);
    central.bytes(name);
  }

  const centralBytes = central.result();
  const end = header(22);
  end.view.setUint32(0, 0x0605_4b50, true);
  end.view.setUint16(8, entries.length, true);
  end.view.setUint16(10, entries.length, true);
  end.view.setUint32(12, centralBytes.length, true);
  end.view.setUint32(16, out.length, true);

  const archive = new Uint8Array(out.length + centralBytes.length + end.bytes.length);
  archive.set(out.result(), 0);
  archive.set(centralBytes, out.length);
  archive.set(end.bytes, out.length + centralBytes.length);
  return archive;
}

/** Lets tests prove the container is real without an external `unzip`. */
export function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, Uint8Array>();
  if (view.byteLength < 22 || view.getUint32(view.byteLength - 22, true) !== 0x0605_4b50) {
    throw new Error('missing zip end-of-central-directory');
  }
  let cursor = 0;
  while (cursor + 30 <= view.byteLength && view.getUint32(cursor, true) === 0x0403_4b50) {
    const method = view.getUint16(cursor + 8, true);
    const crc = view.getUint32(cursor + 14, true);
    const size = view.getUint32(cursor + 18, true);
    const nameLength = view.getUint16(cursor + 26, true);
    const extraLength = view.getUint16(cursor + 28, true);
    const nameStart = cursor + 30;
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength));
    const dataStart = nameStart + nameLength + extraLength;
    const data = bytes.subarray(dataStart, dataStart + size);
    if (method !== 0) throw new Error(`unsupported zip method ${method} for ${name}`);
    if (crc32(data) !== crc) throw new Error(`zip CRC mismatch for ${name}`);
    out.set(name, new Uint8Array(data));
    cursor = dataStart + size;
  }
  return out;
}
