import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import {
  extractSingleZipEntryBlob,
  isIgnoredZipEntry,
  isMp3ZipEntry,
  mergePlaylistTracksPreservingOrder,
  parseZipCentralDirectory,
  planZipFolderPlaylists,
} from './offlineMusicZip';

function makeSliceOnlyBlob(bytes: Uint8Array): { blob: Blob; sliceCalls: number[] } {
  const real = new Blob([bytes as Uint8Array<ArrayBuffer>]);
  const sliceCalls: number[] = [];
  const guarded = {
    size: real.size,
    type: 'application/zip',
    slice(start?: number, end?: number, contentType?: string) {
      const s = real.slice(start, end, contentType);
      sliceCalls.push(s.size);
      return s;
    },
    arrayBuffer() {
      throw new Error('FORBIDDEN: outer ZIP file.arrayBuffer() must never be called');
    },
  } as unknown as Blob;
  return { blob: guarded, sliceCalls };
}

test('isIgnoredZipEntry and isMp3ZipEntry filter __MACOSX, dotfiles, and non-MP3s', () => {
  assert.equal(isIgnoredZipEntry('__MACOSX/Music/Ado/._song.mp3'), true);
  assert.equal(isIgnoredZipEntry('Music/.DS_Store'), true);
  assert.equal(isIgnoredZipEntry('Music/Tamil/._01.mp3'), true);
  assert.equal(isIgnoredZipEntry('Music/Tamil/'), true);

  assert.equal(isMp3ZipEntry('Music/Tamil/01 - Track.mp3'), true);
  assert.equal(isMp3ZipEntry('Music/Tamil/02 - Track.MP3'), true);
  assert.equal(isMp3ZipEntry('Music/Tamil/notes.txt'), false);
  assert.equal(isMp3ZipEntry('Music/Tamil/song.m4a'), false);
  assert.equal(isMp3ZipEntry('__MACOSX/Music/Tamil/._01.mp3'), false);
});

test('planZipFolderPlaylists strips Music/ root, maps subfolders to playlists, and counts skipped non-MP3s', () => {
  const paths = [
    'Music/',
    'Music/.DS_Store',
    '__MACOSX/Music/Tamil/._01.mp3',
    'Music/Tamil/02 - Second.mp3',
    'Music/Tamil/01 - First.mp3',
    'Music/Tamil/cover.jpg',
    'Music/Ado/Live/Show.mp3',
    'Music/Ado/notes.txt',
    'Music/LooseTrack.mp3',
  ];

  const plan = planZipFolderPlaylists(paths);
  assert.equal(plan.rootFolderName, 'Music');
  assert.equal(plan.totalMp3, 4);
  assert.equal(plan.skippedNonMp3, 2); // cover.jpg + notes.txt

  assert.deepEqual(
    (plan.playlists.get('Tamil') ?? []).map((e) => e.fileName),
    ['01 - First.mp3', '02 - Second.mp3']
  );
  assert.deepEqual(
    (plan.playlists.get('Ado') ?? []).map((e) => e.fileName),
    ['Show.mp3']
  );
  assert.deepEqual(
    (plan.playlists.get('Music') ?? []).map((e) => e.fileName),
    ['LooseTrack.mp3']
  );
});

test('parseZipCentralDirectory & extractSingleZipEntryBlob handle STORE (method 0) and DEFLATE (method 8) without calling outer file.arrayBuffer()', async () => {
  const storePayload = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x00]);
  const deflatePayload = new Uint8Array(2048);
  for (let i = 0; i < deflatePayload.length; i++) {
    deflatePayload[i] = (i % 16) + 65; // highly compressible so DEFLATE (method 8) is used
  }

  const zipBytes = zipSync({
    'Music/StoreList/01 - Stored.mp3': [storePayload, { level: 0 }],
    'Music/DeflateList/01 - Deflated.mp3': [deflatePayload, { level: 6 }],
    '__MACOSX/Music/StoreList/._01 - Stored.mp3': [new Uint8Array([1, 2, 3]), { level: 0 }],
    'Music/StoreList/readme.txt': [new Uint8Array([104, 105]), { level: 0 }],
  });

  const { blob: guardedZip, sliceCalls } = makeSliceOnlyBlob(zipBytes);

  const entries = await parseZipCentralDirectory(guardedZip);
  assert.equal(entries.length, 4);
  assert.ok(sliceCalls.length >= 2, 'must read EOCD and Central Directory via slice()');

  const storeEntry = entries.find((e) => e.filename === 'Music/StoreList/01 - Stored.mp3');
  const deflateEntry = entries.find((e) => e.filename === 'Music/DeflateList/01 - Deflated.mp3');
  assert.ok(storeEntry);
  assert.ok(deflateEntry);
  assert.equal(storeEntry.compressionMethod, 0);
  assert.equal(deflateEntry.compressionMethod, 8);

  const extractedStore = await extractSingleZipEntryBlob(guardedZip, storeEntry);
  assert.equal(extractedStore.type, 'audio/mpeg');
  assert.deepEqual(
    Array.from(new Uint8Array(await extractedStore.arrayBuffer())),
    Array.from(storePayload)
  );

  const extractedDeflate = await extractSingleZipEntryBlob(guardedZip, deflateEntry);
  assert.equal(extractedDeflate.type, 'audio/mpeg');
  assert.deepEqual(
    Array.from(new Uint8Array(await extractedDeflate.arrayBuffer())),
    Array.from(deflatePayload)
  );
});

test('mergePlaylistTracksPreservingOrder keeps custom drag-drop order and appends only new MP3s', () => {
  const existingOrder = ['tr_3', 'tr_1', 'tr_2'];
  const existingNames = ['03.mp3', '01.mp3', '02.mp3'];
  const incoming = [
    { id: 'tr_dup', fileName: '01.MP3' },
    { id: 'tr_4', fileName: '04.mp3' },
    { id: 'tr_5', fileName: '05.mp3' },
  ];

  const merged = mergePlaylistTracksPreservingOrder(
    existingOrder,
    existingNames,
    incoming
  );
  assert.deepEqual(merged.nextTrackIds, ['tr_3', 'tr_1', 'tr_2', 'tr_4', 'tr_5']);
  assert.deepEqual(merged.addedIds, ['tr_4', 'tr_5']);
  assert.equal(merged.skippedDuplicates, 1);
});
