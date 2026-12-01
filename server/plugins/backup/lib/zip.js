const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/**
 * Minimal ZIP R/W for the backup plugin — no npm dependency (pure zlib).
 * Writer: DEFLATE entries + central directory + EOCD (UTF-8 names).
 * Reader: EOCD search → central directory → local headers, supports
 * STORED (0) and DEFLATE (8) entries. Files here are small (config db).
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** entries: [{ name, data? , file? }] → zip Buffer. */
function writeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const data = e.data || fs.readFileSync(e.file);
    const name = Buffer.from(e.name, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 6 });
    const useDeflate = deflated.length < data.length;
    const method = useDeflate ? 8 : 0;
    const stored = useDeflate ? deflated : data;
    const { time, date } = dosTime(e.time || new Date());
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); // local header signature
    head.writeUInt16LE(20, 4); // version needed
    head.writeUInt16LE(0x0800, 6); // UTF-8 name flag
    head.writeUInt16LE(method, 8);
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(stored.length, 18); // compressed size
    head.writeUInt32LE(data.length, 22); // uncompressed size
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(0, 28); // extra field length
    parts.push(head, name, stored);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4); // version made by
    dir.writeUInt16LE(20, 6); // version needed
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(method, 10);
    dir.writeUInt16LE(time, 12);
    dir.writeUInt16LE(date, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(stored.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt16LE(0, 30); // extra
    dir.writeUInt16LE(0, 32); // comment
    dir.writeUInt16LE(0, 34); // disk
    dir.writeUInt16LE(0, 36); // internal attrs
    dir.writeUInt32LE(0, 38); // external attrs
    dir.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([dir, name]));
    offset += 30 + name.length + stored.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20); // comment length
  return Buffer.concat([...parts, directory, end]);
}

/** zip Buffer → [{ name, data }]. */
function readZip(buf) {
  // EOCD: signature within the last 64 KiB + optional zipped comment
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file (no end-of-directory record)');
  const count = buf.readUInt16LE(eocd + 10);
  const dirSize = buf.readUInt32LE(eocd + 12);
  const dirStart = buf.readUInt32LE(eocd + 16);
  const out = [];
  let p = dirStart;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt zip central directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncoSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue; // folder record
    // local header: skip its own name/extra copies
    const l = localOffset;
    if (buf.readUInt32LE(l) !== 0x04034b50) throw new Error(`corrupt zip local header for ${name}`);
    const lNameLen = buf.readUInt16LE(l + 26);
    const lExtraLen = buf.readUInt16LE(l + 28);
    const start = l + 30 + lNameLen + lExtraLen;
    const raw = buf.slice(start, start + compSize);
    const expectCrc = buf.readUInt32LE(l + 14);
    const data = method === 0
      ? raw
      : method === 8
        ? zlib.inflateRawSync(raw)
        : (() => { throw new Error(`unsupported compression ${method} in ${name}`); })();
    if (data.length !== uncoSize) throw new Error(`size mismatch for ${name}`);
    if (expectCrc !== crc32(data)) throw new Error(`CRC mismatch for ${name} — the zip is damaged`);
    out.push({ name, data });
  }
  return out;
}

/** Recursively list files of dir as [{ name, file }] zip-entry specs. */
function walkDir(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const name = prefix + entry.name;
    if (entry.isDirectory()) out.push(...walkDir(full, `${name}/`));
    else out.push({ name, file: full });
  }
  return out;
}

module.exports = { writeZip, readZip, walkDir };
