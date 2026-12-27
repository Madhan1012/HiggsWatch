import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanMp3Filename, parseId3v2Buffer, parseTrackNumber } from './id3';

function encodeSyncsafe(n: number): number[] {
  return [
    (n >>> 21) & 0x7f,
    (n >>> 14) & 0x7f,
    (n >>> 7) & 0x7f,
    n & 0x7f,
  ];
}

function encodeUint32BE(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function encodeUint24BE(n: number): number[] {
  return [(n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function asciiBytes(s: string): number[] {
  return Array.from(s).map((c) => c.charCodeAt(0));
}

function buildId3v23Frame(id: string, payload: number[]): number[] {
  return [...asciiBytes(id), ...encodeUint32BE(payload.length), 0x00, 0x00, ...payload];
}

function buildId3v24Frame(id: string, payload: number[], flags2 = 0x00): number[] {
  return [...asciiBytes(id), ...encodeSyncsafe(payload.length), 0x00, flags2, ...payload];
}

function buildId3v22Frame(id: string, payload: number[]): number[] {
  return [...asciiBytes(id), ...encodeUint24BE(payload.length), ...payload];
}

const FAKE_PNG = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
];

test('cleanMp3Filename and parseTrackNumber handle common patterns', () => {
  assert.equal(cleanMp3Filename('01 - Opening Theme.mp3'), 'Opening Theme');
  assert.equal(cleanMp3Filename('12. Midnight City.MP3'), 'Midnight City');
  assert.equal(cleanMp3Filename('Music/Ado/Show.mp3'), 'Show');
  assert.equal(parseTrackNumber('03/12'), 3);
  assert.equal(parseTrackNumber('7'), 7);
  assert.equal(parseTrackNumber(''), undefined);
});

test('parseId3v2Buffer extracts ID3v2.3 TIT2, TPE1, TALB, TRCK, and APIC cover art', async () => {
  const tit2 = buildId3v23Frame('TIT2', [3, ...asciiBytes('Cruel Angel Thesis')]);
  const tpe1 = buildId3v23Frame('TPE1', [3, ...asciiBytes('Yoko Takahashi')]);
  const talb = buildId3v23Frame('TALB', [3, ...asciiBytes('Neon Genesis')]);
  const trck = buildId3v23Frame('TRCK', [0, ...asciiBytes('02/10')]);
  const apic = buildId3v23Frame('APIC', [
    0,
    ...asciiBytes('image/png'),
    0x00,
    0x03, // Front cover
    ...asciiBytes('Cover'),
    0x00,
    ...FAKE_PNG,
  ]);

  const body = [...tit2, ...tpe1, ...talb, ...trck, ...apic];
  const tag = new Uint8Array([
    ...asciiBytes('ID3'),
    3,
    0,
    0,
    ...encodeSyncsafe(body.length),
    ...body,
  ]);

  const meta = parseId3v2Buffer(tag.buffer);
  assert.equal(meta.title, 'Cruel Angel Thesis');
  assert.equal(meta.artist, 'Yoko Takahashi');
  assert.equal(meta.album, 'Neon Genesis');
  assert.equal(meta.trackNumber, 2);
  assert.equal(meta.coverMime, 'image/png');
  assert.ok(meta.coverBlob);
  assert.equal(meta.coverBlob.size, FAKE_PNG.length);
  const extracted = new Uint8Array(await meta.coverBlob.arrayBuffer());
  assert.deepEqual(Array.from(extracted), FAKE_PNG);
});

test('parseId3v2Buffer extracts ID3v2.2 PIC cover art and TT2/TP1/TAL', async () => {
  const tt2 = buildId3v22Frame('TT2', [0, ...asciiBytes('Usseewa')]);
  const tp1 = buildId3v22Frame('TP1', [0, ...asciiBytes('Ado')]);
  const pic = buildId3v22Frame('PIC', [
    0,
    ...asciiBytes('PNG'),
    0x03,
    0x00,
    ...FAKE_PNG,
  ]);
  const body = [...tt2, ...tp1, ...pic];
  const tag = new Uint8Array([
    ...asciiBytes('ID3'),
    2,
    0,
    0,
    ...encodeSyncsafe(body.length),
    ...body,
  ]);

  const meta = parseId3v2Buffer(tag.buffer);
  assert.equal(meta.title, 'Usseewa');
  assert.equal(meta.artist, 'Ado');
  assert.equal(meta.coverMime, 'image/png');
  assert.ok(meta.coverBlob);
});

test('parseId3v2Buffer handles ID3v2.4 syncsafe frame sizes and unsynchronisation', async () => {
  const apicRaw = [
    0,
    ...asciiBytes('image/jpeg'),
    0x00,
    0x03,
    0x00,
    0xff, 0x00, 0xd8, 0xff, 0x00, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
  ];
  const tit2 = buildId3v24Frame('TIT2', [3, ...asciiBytes('Odo')]);
  const apic = buildId3v24Frame('APIC', apicRaw, 0x02); // unsync flag
  const body = [...tit2, ...apic];
  const tag = new Uint8Array([
    ...asciiBytes('ID3'),
    4,
    0,
    0,
    ...encodeSyncsafe(body.length),
    ...body,
  ]);

  const meta = parseId3v2Buffer(tag.buffer);
  assert.equal(meta.title, 'Odo');
  assert.equal(meta.coverMime, 'image/jpeg');
  assert.ok(meta.coverBlob);
  const extracted = new Uint8Array(await meta.coverBlob.arrayBuffer());
  assert.equal(extracted[0], 0xff);
  assert.equal(extracted[1], 0xd8);
});
