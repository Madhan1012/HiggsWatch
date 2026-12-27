/**
 * Zero-dependency ID3v2 (v2.2 / v2.3 / v2.4) MP3 metadata and embedded cover art
 * (APIC / PIC) parser. Reads only ID3 header/tag bytes — never decodes audio.
 */

export interface Mp3TagMetadata {
  title?: string;
  artist?: string;
  album?: string;
  trackNumber?: number;
  coverBlob?: Blob;
  coverMime?: string;
}

const LEADING_TRACK_NUM_RE = /^\s*\d{1,3}\s*[-._)\]]+\s*/;

/** Strips `.mp3` and optional leading track numbers (`01 - `) for a clean fallback title. */
export function cleanMp3Filename(filename: string): string {
  const base = filename.split('/').pop() ?? filename;
  const withoutExt = base.replace(/\.mp3$/i, '');
  const cleaned = withoutExt.replace(LEADING_TRACK_NUM_RE, '').trim();
  return cleaned || withoutExt;
}

/** Parses ID3 TRCK / TRK strings like `"3"`, `"03/12"` into a positive integer. */
export function parseTrackNumber(raw?: string): number | undefined {
  if (!raw) return undefined;
  const match = raw.trim().match(/^(\d+)/);
  if (!match) return undefined;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function readSyncsafeUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] & 0x7f) << 21) |
    ((bytes[offset + 1] & 0x7f) << 14) |
    ((bytes[offset + 2] & 0x7f) << 7) |
    (bytes[offset + 3] & 0x7f)
  );
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

function readUint24BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2];
}

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end && i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/** Removes ID3v2 unsynchronisation (`0xFF 0x00` -> `0xFF`). */
function deunsync(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(data.length));
  let w = 0;
  for (let i = 0; i < data.length; i++) {
    out[w++] = data[i];
    if (data[i] === 0xff && i + 1 < data.length && data[i + 1] === 0x00) {
      i++;
    }
  }
  return out.subarray(0, w);
}

function decodeText(encoding: number, data: Uint8Array): string {
  if (data.length === 0) return '';
  try {
    if (encoding === 0) {
      // ISO-8859-1
      let s = '';
      for (let i = 0; i < data.length; i++) {
        if (data[i] === 0) break;
        s += String.fromCharCode(data[i]);
      }
      return s.trim();
    }
    if (encoding === 1) {
      // UTF-16 with BOM
      if (data.length >= 2) {
        const isLE = data[0] === 0xff && data[1] === 0xfe;
        const isBE = data[0] === 0xfe && data[1] === 0xff;
        const slice = isLE || isBE ? data.subarray(2) : data;
        const decoder = new TextDecoder(isBE ? 'utf-16be' : 'utf-16le');
        return decoder.decode(slice).replace(/\0+$/g, '').trim();
      }
      return '';
    }
    if (encoding === 2) {
      // UTF-16BE without BOM
      return new TextDecoder('utf-16be').decode(data).replace(/\0+$/g, '').trim();
    }
    if (encoding === 3) {
      // UTF-8
      return new TextDecoder('utf-8').decode(data).replace(/\0+$/g, '').trim();
    }
  } catch {
    // Fallback to ASCII decoding below
  }
  return readAscii(data, 0, data.length).replace(/\0+$/g, '').trim();
}

function findNullTerminator(
  data: Uint8Array,
  start: number,
  doubleByte: boolean
): number {
  if (!doubleByte) {
    for (let i = start; i < data.length; i++) {
      if (data[i] === 0x00) return i;
    }
    return data.length;
  }
  for (let i = start; i + 1 < data.length; i += 2) {
    if (data[i] === 0x00 && data[i + 1] === 0x00) return i;
  }
  return data.length;
}

function normalizeImageMime(raw: string, imageBytes: Uint8Array): string {
  const lower = raw.trim().toLowerCase();
  if (lower === 'image/png' || lower === 'png') return 'image/png';
  if (lower === 'image/webp' || lower === 'webp') return 'image/webp';
  if (lower === 'image/gif' || lower === 'gif') return 'image/gif';
  if (lower === 'image/jpeg' || lower === 'image/jpg' || lower === 'jpg' || lower === 'jpeg') {
    return 'image/jpeg';
  }
  // Sniff magic bytes as fallback
  if (
    imageBytes.length >= 8 &&
    imageBytes[0] === 0x89 &&
    imageBytes[1] === 0x50 &&
    imageBytes[2] === 0x4e &&
    imageBytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    imageBytes.length >= 12 &&
    readAscii(imageBytes, 0, 4) === 'RIFF' &&
    readAscii(imageBytes, 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return 'image/jpeg';
}

function parseApicFrame(payload: Uint8Array): { bytes: Uint8Array; mime: string; picType: number } | null {
  if (payload.length < 4) return null;
  const encoding = payload[0];
  const mimeEnd = findNullTerminator(payload, 1, false);
  if (mimeEnd >= payload.length) return null;
  const rawMime = readAscii(payload, 1, mimeEnd);
  const picTypeOffset = mimeEnd + 1;
  if (picTypeOffset >= payload.length) return null;
  const picType = payload[picTypeOffset];
  const descStart = picTypeOffset + 1;
  const doubleByte = encoding === 1 || encoding === 2;
  const descEnd = findNullTerminator(payload, descStart, doubleByte);
  const imgStart = descEnd + (doubleByte ? 2 : 1);
  if (imgStart >= payload.length) return null;
  const imageBytes = payload.subarray(imgStart);
  if (imageBytes.length < 16) return null;
  return {
    bytes: imageBytes,
    mime: normalizeImageMime(rawMime, imageBytes),
    picType,
  };
}

function parsePicFrame(payload: Uint8Array): { bytes: Uint8Array; mime: string; picType: number } | null {
  // ID3v2.2 PIC: [encoding:1][format:3][picType:1][desc:null-terminated][data]
  if (payload.length < 6) return null;
  const encoding = payload[0];
  const rawFormat = readAscii(payload, 1, 4);
  const picType = payload[4];
  const descStart = 5;
  const doubleByte = encoding === 1 || encoding === 2;
  const descEnd = findNullTerminator(payload, descStart, doubleByte);
  const imgStart = descEnd + (doubleByte ? 2 : 1);
  if (imgStart >= payload.length) return null;
  const imageBytes = payload.subarray(imgStart);
  if (imageBytes.length < 16) return null;
  return {
    bytes: imageBytes,
    mime: normalizeImageMime(rawFormat, imageBytes),
    picType,
  };
}

/**
 * Parses ID3v2 metadata & embedded cover art from a byte slice starting at offset 0 of an MP3.
 */
export function parseId3v2Bytes(bytes: Uint8Array): Mp3TagMetadata {
  if (bytes.length < 10) return {};
  if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) {
    return {};
  }

  const versionMajor = bytes[3];
  const headerFlags = bytes[5];
  const tagSize = readSyncsafeUint32(bytes, 6);
  const tagEnd = Math.min(bytes.length, 10 + tagSize);

  const tagUnsync = (headerFlags & 0x80) !== 0;
  const hasExtHeader = (headerFlags & 0x40) !== 0;

  let body: Uint8Array = bytes.subarray(10, tagEnd);
  if (tagUnsync && versionMajor < 4) {
    body = deunsync(body);
  }

  let offset = 0;
  if (hasExtHeader && body.length >= 4) {
    const extSize =
      versionMajor === 4 ? readSyncsafeUint32(body, 0) : readUint32BE(body, 0) + 4;
    if (extSize > 0 && extSize < body.length) {
      offset = extSize;
    }
  }

  const meta: Mp3TagMetadata = {};
  let bestArt: { bytes: Uint8Array; mime: string; picType: number } | null = null;

  const considerArt = (art: { bytes: Uint8Array; mime: string; picType: number } | null) => {
    if (!art) return;
    // Prefer Front Cover (picType === 3) over other embedded pictures
    if (!bestArt || (bestArt.picType !== 3 && art.picType === 3)) {
      bestArt = art;
    }
  };

  while (offset < body.length) {
    if (body[offset] === 0x00) break;

    if (versionMajor === 2) {
      if (offset + 6 > body.length) break;
      const frameId = readAscii(body, offset, offset + 3);
      const frameSize = readUint24BE(body, offset + 3);
      offset += 6;
      if (frameSize <= 0 || offset + frameSize > body.length) break;
      const payload = body.subarray(offset, offset + frameSize);
      offset += frameSize;

      if (frameId === 'TT2' && !meta.title && payload.length > 1) {
        meta.title = decodeText(payload[0], payload.subarray(1));
      } else if (frameId === 'TP1' && !meta.artist && payload.length > 1) {
        meta.artist = decodeText(payload[0], payload.subarray(1));
      } else if (frameId === 'TAL' && !meta.album && payload.length > 1) {
        meta.album = decodeText(payload[0], payload.subarray(1));
      } else if (frameId === 'TRK' && meta.trackNumber === undefined && payload.length > 1) {
        meta.trackNumber = parseTrackNumber(decodeText(payload[0], payload.subarray(1)));
      } else if (frameId === 'PIC') {
        considerArt(parsePicFrame(payload));
      }
      continue;
    }

    // ID3v2.3 & ID3v2.4
    if (offset + 10 > body.length) break;
    const frameId = readAscii(body, offset, offset + 4);
    const frameSize =
      versionMajor === 4
        ? readSyncsafeUint32(body, offset + 4)
        : readUint32BE(body, offset + 4);
    const frameFlags2 = body[offset + 9];
    offset += 10;

    if (frameSize <= 0 || offset + frameSize > body.length) break;
    let payload: Uint8Array = body.subarray(offset, offset + frameSize);
    offset += frameSize;

    if (versionMajor === 4) {
      const hasDataLen = (frameFlags2 & 0x01) !== 0;
      const frameUnsync = (frameFlags2 & 0x02) !== 0 || tagUnsync;
      if (hasDataLen && payload.length >= 4) {
        payload = payload.subarray(4);
      }
      if (frameUnsync) {
        payload = deunsync(payload);
      }
    }

    if (frameId === 'TIT2' && !meta.title && payload.length > 1) {
      meta.title = decodeText(payload[0], payload.subarray(1));
    } else if (frameId === 'TPE1' && !meta.artist && payload.length > 1) {
      meta.artist = decodeText(payload[0], payload.subarray(1));
    } else if (frameId === 'TALB' && !meta.album && payload.length > 1) {
      meta.album = decodeText(payload[0], payload.subarray(1));
    } else if (frameId === 'TRCK' && meta.trackNumber === undefined && payload.length > 1) {
      meta.trackNumber = parseTrackNumber(decodeText(payload[0], payload.subarray(1)));
    } else if (frameId === 'APIC') {
      considerArt(parseApicFrame(payload));
    }
  }

  if (bestArt) {
    const art = bestArt as { bytes: Uint8Array; mime: string; picType: number };
    const copy = new Uint8Array(new ArrayBuffer(art.bytes.byteLength));
    copy.set(art.bytes);
    meta.coverBlob = new Blob([copy], { type: art.mime });
    meta.coverMime = art.mime;
  }

  return meta;
}

export function parseId3v2Buffer(buffer: ArrayBuffer): Mp3TagMetadata {
  return parseId3v2Bytes(new Uint8Array(buffer));
}

/**
 * Reads only the ID3v2 header + tag bytes from a Blob or Uint8Array (capped at 12 MB
 * so large audio bodies are never copied into memory during metadata scanning).
 */
export async function extractMp3Metadata(input: Blob | Uint8Array): Promise<Mp3TagMetadata> {
  if (input instanceof Uint8Array) {
    if (input.byteLength < 10) return {};
    if (input[0] !== 0x49 || input[1] !== 0x44 || input[2] !== 0x33) return {};
    const tagSize = readSyncsafeUint32(input, 6);
    const maxTagBytes = 12 * 1024 * 1024;
    const totalToRead = Math.min(input.byteLength, 10 + Math.min(tagSize, maxTagBytes));
    return parseId3v2Bytes(input.subarray(0, totalToRead));
  }

  if (input.size < 10) return {};
  try {
    const headerBuf = await input.slice(0, 10).arrayBuffer();
    const header = new Uint8Array(headerBuf);
    if (header[0] !== 0x49 || header[1] !== 0x44 || header[2] !== 0x33) {
      return {};
    }
    const tagSize = readSyncsafeUint32(header, 6);
    const maxTagBytes = 12 * 1024 * 1024;
    const totalToRead = Math.min(input.size, 10 + Math.min(tagSize, maxTagBytes));
    const fullTagBuf = await input.slice(0, totalToRead).arrayBuffer();
    return parseId3v2Buffer(fullTagBuf);
  } catch {
    return {};
  }
}
