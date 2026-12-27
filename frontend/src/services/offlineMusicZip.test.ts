import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isIgnoredZipEntry,
  isMp3ZipEntry,
  mergePlaylistTracksPreservingOrder,
  planZipFolderPlaylists,
} from './offlineMusicZip';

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
