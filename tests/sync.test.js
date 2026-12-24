import test from 'node:test';
import assert from 'node:assert/strict';

import { createInitialState, finishTrack, updatePlaybackPosition } from '../js/state.js';
import {
  buildRecordingFilename,
  buildRecordingMetadata,
  encodePcmToWav,
  parseRecordingMetadata,
} from '../js/recorder.js';
import {
  classifyFolderEntries,
  DriveClient,
  DriveFilePermissionError,
  HistoryCorruptedError,
  RetryableDriveError,
  TokenExpiredError,
} from '../js/drive.js';
import { buildConflictBackup, MemoryStore, SyncCoordinator } from '../js/storage.js';
import {
  computeSeekTime,
  computeSeekTimeFromRatio,
  normalizePlaybackRate,
  normalizeTheme,
  shouldLoopBack,
  toggleLoopEnd,
  toggleLoopStart,
} from '../js/player.js';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('새로고침 후 IndexedDB(MemoryStore)에서 queue 순서와 set_number 유지', async () => {
  const store = new MemoryStore();
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
    { id: 'f3', name: 'c.mp3' },
  ];
  const initial = createInitialState('folder-1', files, () => 0.42);
  const afterOne = finishTrack(initial, initial.queue[0], files).state;

  const mockDrive = {
    async downloadHistoryJson() {
      return initial;
    },
    async updateHistoryFile() {
      return { id: 'hist-1' };
    },
  };

  const coord1 = new SyncCoordinator({ store, driveClient: mockDrive });
  await coord1.saveSyncedRecord({
    folderId: 'folder-1',
    folderName: 'Music',
    fileId: 'hist-1',
    state: afterOne,
  });

  // 새로고침 시뮬레이션: 새 인스턴스로 store에서 복원
  const lastFolderId = await store.getMeta('lastFolderId');
  const restored = await store.getFolderRecord(lastFolderId);
  assert.equal(lastFolderId, 'folder-1');
  assert.deepEqual(restored.state.queue, afterOne.queue);
  assert.equal(restored.state.set_number, afterOne.set_number);
  assert.equal(restored.state.revision, afterOne.revision);
});

test('직렬 업로드: 연속 상태 변경 시 동시 업로드가 1건을 넘지 않고 최신 상태까지 반영', async () => {
  const store = new MemoryStore();
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
    { id: 'f3', name: 'c.mp3' },
  ];
  const initial = createInitialState('folder-1', files, () => 0.99);
  let remoteState = { ...initial };
  let activeUploads = 0;
  let maxConcurrent = 0;
  const uploadedRevisions = [];

  const mockDrive = {
    async downloadHistoryJson() {
      return remoteState;
    },
    async updateHistoryFile(_fileId, nextState) {
      activeUploads += 1;
      maxConcurrent = Math.max(maxConcurrent, activeUploads);
      await delay(20);
      uploadedRevisions.push(nextState.revision);
      remoteState = nextState;
      activeUploads -= 1;
      return { id: 'hist-1' };
    },
  };

  const coord = new SyncCoordinator({ store, driveClient: mockDrive });
  await coord.saveSyncedRecord({
    folderId: 'folder-1',
    folderName: 'Music',
    fileId: 'hist-1',
    state: initial,
  });

  const s1 = finishTrack(initial, initial.queue[0], files).state;
  const s2 = finishTrack(s1, s1.queue[0], files).state;
  const s3 = finishTrack(s2, s2.queue[0], files).state;

  // await 업로드 없이 연속 커밋 (재생 논블로킹)
  await coord.commitLocalState('folder-1', s1);
  await coord.commitLocalState('folder-1', s2);
  await coord.commitLocalState('folder-1', s3);

  await delay(120);

  assert.equal(maxConcurrent, 1, '업로드는 동시에 하나씩 직렬 실행되어야 함');
  assert.equal(uploadedRevisions[uploadedRevisions.length - 1], s3.revision);
  assert.equal((await store.getFolderRecord('folder-1')).pendingSync, false);
});

test('업로드 실패 재시도 및 오프라인 저장 후 온라인 복구', async () => {
  const store = new MemoryStore();
  const files = [{ id: 'f1', name: 'a.mp3' }];
  const initial = createInitialState('folder-1', files);
  let online = false;
  let attempts = 0;
  let scheduledFn = null;
  let remoteState = { ...initial };
  const statuses = [];

  const mockDrive = {
    async downloadHistoryJson() {
      return remoteState;
    },
    async updateHistoryFile(_fileId, nextState) {
      attempts += 1;
      if (attempts === 1) {
        throw new RetryableDriveError('HTTP 503', 503);
      }
      remoteState = nextState;
      return { id: 'hist-1' };
    },
  };

  const coord = new SyncCoordinator({
    store,
    driveClient: mockDrive,
    isOnlineFn: () => online,
    onStatusChange: (status) => statuses.push(status),
    scheduleRetryFn: (fn) => {
      scheduledFn = fn;
      return 1;
    },
    clearRetryFn: () => {
      scheduledFn = null;
    },
  });

  await coord.saveSyncedRecord({
    folderId: 'folder-1',
    folderName: 'Music',
    fileId: 'hist-1',
    state: initial,
  });

  const next = finishTrack(initial, 'f1', files).state;
  await coord.commitLocalState('folder-1', next);
  assert.equal(coord.status, 'offline');
  assert.equal((await store.getFolderRecord('folder-1')).pendingSync, true);

  // 온라인 복구 → 첫 시도 실패 → 재시도 스케줄
  online = true;
  await coord.handleOnline('folder-1');
  assert.equal(coord.status, 'retrying');
  assert.equal(typeof scheduledFn, 'function');

  // 재시도 실행 → 성공
  await scheduledFn();
  await delay(10);
  assert.equal(coord.status, 'synced');
  assert.equal(attempts, 2);
  assert.equal(remoteState.revision, next.revision);
  assert.equal(statuses.includes('offline'), true);
  assert.equal(statuses.includes('retrying'), true);
});

test('토큰 만료(401): 진행 상황 유지 및 재연결 후 대기 업로드 재개', async () => {
  const store = new MemoryStore();
  const files = [{ id: 'f1', name: 'a.mp3' }];
  const initial = createInitialState('folder-1', files);
  let expired = true;
  let remoteState = { ...initial };
  let tokenExpiredCalled = false;

  const mockDrive = {
    async downloadHistoryJson() {
      if (expired) throw new TokenExpiredError();
      return remoteState;
    },
    async updateHistoryFile(_fileId, nextState) {
      if (expired) throw new TokenExpiredError();
      remoteState = nextState;
      return { id: 'hist-1' };
    },
  };

  const coord = new SyncCoordinator({
    store,
    driveClient: mockDrive,
    onTokenExpired: () => {
      tokenExpiredCalled = true;
    },
  });

  await coord.saveSyncedRecord({
    folderId: 'folder-1',
    folderName: 'Music',
    fileId: 'hist-1',
    state: initial,
  });

  const next = finishTrack(initial, 'f1', files).state;
  await coord.commitLocalState('folder-1', next);
  await delay(15);

  assert.equal(tokenExpiredCalled, true);
  assert.equal(coord.status, 'token_expired');
  const pendingRec = await store.getFolderRecord('folder-1');
  assert.equal(pendingRec.pendingSync, true);
  assert.equal(pendingRec.state.tracks.f1.play_count, 1);

  // 사용자 "다시 연결" 완료
  expired = false;
  await coord.resumeAfterReconnect('folder-1');
  assert.equal(coord.status, 'synced');
  assert.equal(remoteState.tracks.f1.play_count, 1);
});

test('revision 충돌: 덮어쓰기 중단, JSON 백업 생성, 로컬/원격 선택 해결', async () => {
  const store = new MemoryStore();
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
  ];
  const base = createInitialState('folder-1', files, () => 0.99);
  const remoteChanged = finishTrack(finishTrack(base, 'f1', files).state, 'f2', files).state; // rev 2
  const localChanged = finishTrack(base, 'f1', files).state; // rev 1

  let writeCount = 0;
  let remoteState = remoteChanged;
  let conflictEvent = null;

  const mockDrive = {
    async downloadHistoryJson() {
      return remoteState;
    },
    async updateHistoryFile(_fileId, nextState) {
      writeCount += 1;
      remoteState = nextState;
      return { id: 'hist-1' };
    },
  };

  const coord = new SyncCoordinator({
    store,
    driveClient: mockDrive,
    onConflict: (payload) => {
      conflictEvent = payload;
    },
  });

  await coord.saveSyncedRecord({
    folderId: 'folder-1',
    folderName: 'Music',
    fileId: 'hist-1',
    state: base,
  });

  await coord.commitLocalState('folder-1', localChanged);
  await delay(15);

  assert.equal(writeCount, 0, '충돌 시 원격을 덮어쓰면 안 됨');
  assert.equal(coord.status, 'conflict');
  assert.ok(conflictEvent);

  // 선택 전 비선택 쪽 JSON 백업 생성 확인
  const remoteBackup = buildConflictBackup(conflictEvent.remoteState, 'remote', new Date(2026, 11, 23, 20, 10, 0));
  assert.match(remoteBackup.filename, /^play_history_backup_remote_rev2_20261223_201000\.json$/);
  assert.deepEqual(JSON.parse(remoteBackup.content), remoteChanged);

  // 로컬 선택 -> revision을 remote.revision + 1로 올려서 업로드
  const resolvedLocal = await coord.resolveConflict('folder-1', 'local');
  assert.equal(resolvedLocal.revision, 3);
  assert.equal(writeCount, 1);
  assert.equal(remoteState.revision, 3);
  assert.equal(coord.status, 'synced');

  // 원격 선택 시나리오도 검증
  coord.setConflict({
    folderId: 'folder-1',
    fileId: 'hist-1',
    localState: localChanged,
    remoteState: remoteChanged,
  });
  const resolvedRemote = await coord.resolveConflict('folder-1', 'remote');
  assert.deepEqual(resolvedRemote, remoteChanged);
  assert.equal(coord.status, 'synced');
});

test('files.list 페이징 중간 실패 시 불완전 목록을 반환하지 않음', async () => {
  let callCount = 0;
  const mockFetch = async (url) => {
    callCount += 1;
    if (callCount === 1) {
      assert.match(url, /trashed\+%3D\+false|trashed=false|trashed%3Dfalse/i);
      return new Response(
        JSON.stringify({
          nextPageToken: 'page-2',
          files: [{ id: 'f1', name: 'a.mp3', mimeType: 'audio/mpeg' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('server error', { status: 500 });
  };

  const client = new DriveClient({
    getAccessToken: () => 'fake-token',
    fetchFn: mockFetch,
  });

  await assert.rejects(() => client.fetchFolderSnapshot('folder-1'), RetryableDriveError);
  assert.equal(callCount, 2);
});

test('수동 play_history.json 쓰기 403/404 오류 시 덮어쓰기 중단 및 PermissionError 발생', async () => {
  const client403 = new DriveClient({
    getAccessToken: () => 'fake-token',
    fetchFn: async () => new Response('forbidden', { status: 403 }),
  });
  await assert.rejects(
    () => client403.updateHistoryFile('manual-id', { version: 1 }),
    DriveFilePermissionError
  );

  const client404 = new DriveClient({
    getAccessToken: () => 'fake-token',
    fetchFn: async () => new Response('not found', { status: 404 }),
  });
  await assert.rejects(
    () => client404.updateHistoryFile('manual-id', { version: 1 }),
    DriveFilePermissionError
  );

  const store = new MemoryStore();
  const base = createInitialState('folder-1', [{ id: 'f1', name: 'a.mp3' }]);
  let permissionNotified = false;
  const coord = new SyncCoordinator({
    store,
    driveClient: {
      async downloadHistoryJson() {
        return base;
      },
      async updateHistoryFile() {
        throw new DriveFilePermissionError('forbidden', 403);
      },
    },
    onPermissionError: () => {
      permissionNotified = true;
    },
  });

  await coord.saveSyncedRecord({
    folderId: 'folder-1',
    folderName: 'Music',
    fileId: 'manual-id',
    state: base,
  });
  await coord.commitLocalState('folder-1', finishTrack(base, 'f1', [{ id: 'f1', name: 'a.mp3' }]).state);
  await delay(15);

  assert.equal(permissionNotified, true);
  assert.equal(coord.status, 'permission_error');
});

test('손상된 play_history.json 및 중복 파일 감지', async () => {
  const corruptedClient = new DriveClient({
    getAccessToken: () => 'fake-token',
    fetchFn: async () => new Response('{not valid json', { status: 200 }),
  });
  await assert.rejects(
    () => corruptedClient.downloadHistoryJson('hist-1', 'folder-1'),
    HistoryCorruptedError
  );

  const invalidSchemaClient = new DriveClient({
    getAccessToken: () => 'fake-token',
    fetchFn: async () =>
      new Response(JSON.stringify({ version: 99, folder_id: 'folder-1' }), { status: 200 }),
  });
  await assert.rejects(
    () => invalidSchemaClient.downloadHistoryJson('hist-1', 'folder-1'),
    HistoryCorruptedError
  );

  const classified = classifyFolderEntries([
    { id: 'h1', name: 'play_history.json', mimeType: 'application/json' },
    { id: 'h2', name: 'play_history.json', mimeType: 'application/json' },
    { id: 'dir1', name: 'sub.mp3', mimeType: 'application/vnd.google-apps.folder' },
    { id: 'm1', name: 'song.MP3', mimeType: 'application/octet-stream' },
  ]);
  assert.equal(classified.historyFiles.length, 2);
  assert.deepEqual(classified.mp3Files, [
    { id: 'm1', name: 'song.MP3', mimeType: 'application/octet-stream' },
  ]);
});

test('재생 속도 정규화 및 기기 저장소(meta.playbackRate) 유지', async () => {
  assert.equal(normalizePlaybackRate(0.75), 0.75);
  assert.equal(normalizePlaybackRate(1), 1);
  assert.equal(normalizePlaybackRate(1.25), 1.25);
  assert.equal(normalizePlaybackRate(1.5), 1.5);
  assert.equal(normalizePlaybackRate(2), 2);
  assert.equal(normalizePlaybackRate('1.25'), 1.25);
  assert.equal(normalizePlaybackRate(3.5), 1);
  assert.equal(normalizePlaybackRate(NaN), 1);
  assert.equal(normalizePlaybackRate(undefined), 1);

  const store = new MemoryStore();
  await store.setMeta('playbackRate', 1.5);
  assert.equal(await store.getMeta('playbackRate'), 1.5);
});

test('최근 폴더 목록(listFolderRecords) 최신순 정렬 및 제거(deleteFolderRecord)', async () => {
  const store = new MemoryStore();
  await store.saveFolderRecord({
    folderId: 'f-old',
    folderName: 'Old Folder',
    fileId: null,
    state: createInitialState('f-old', []),
    lastSyncedRevision: 0,
    pendingSync: false,
    updatedAt: 1000,
  });
  await store.saveFolderRecord({
    folderId: 'f-new',
    folderName: 'New Folder',
    fileId: null,
    state: createInitialState('f-new', []),
    lastSyncedRevision: 0,
    pendingSync: false,
    updatedAt: 2000,
  });

  const listed = await store.listFolderRecords();
  assert.deepEqual(
    listed.map((r) => r.folderId),
    ['f-new', 'f-old']
  );

  await store.deleteFolderRecord('f-new');
  const afterDelete = await store.listFolderRecords();
  assert.deepEqual(
    afterDelete.map((r) => r.folderId),
    ['f-old']
  );
});

test('10초 전/후 이동(computeSeekTime) 범위 클램핑 및 예외 처리', () => {
  assert.equal(computeSeekTime(35, 120, -10), 25);
  assert.equal(computeSeekTime(35, 120, 10), 45);
  assert.equal(computeSeekTime(4, 120, -10), 0);
  assert.equal(computeSeekTime(115, 120, 10), 120);
  assert.equal(computeSeekTime(0, 0, 10), null);
  assert.equal(computeSeekTime(10, NaN, -10), null);
});

test('낮/밤 모드 정규화(normalizeTheme) 및 기기 저장소(meta.theme) 유지', async () => {
  assert.equal(normalizeTheme('light'), 'light');
  assert.equal(normalizeTheme('dark'), 'dark');
  assert.equal(normalizeTheme('auto'), null);
  assert.equal(normalizeTheme(null), null);
  assert.equal(normalizeTheme(undefined), null);

  const store = new MemoryStore();
  await store.setMeta('theme', 'dark');
  assert.equal(await store.getMeta('theme'), 'dark');
});

test('구간 반복 시작([)/끝(]) 상태 전이 및 shouldLoopBack 판정', () => {
  const empty = { start: null, end: null };

  // 유효하지 않은 시간/길이
  assert.equal(toggleLoopStart(empty, 10, 0).action, 'invalid');
  assert.equal(toggleLoopStart(empty, NaN, 120).action, 'invalid');
  assert.equal(toggleLoopEnd(empty, 10, 0).action, 'invalid');
  assert.equal(toggleLoopEnd(empty, 10, NaN).action, 'invalid');

  // 시작 지점 설정 및 재클릭 해제
  const started = toggleLoopStart(empty, 12, 120);
  assert.equal(started.action, 'set_start');
  assert.deepEqual(started.next, { start: 12, end: null });

  const startCleared = toggleLoopStart(started.next, 20, 120);
  assert.equal(startCleared.action, 'cleared');
  assert.deepEqual(startCleared.next, empty);

  // 시작 지점 이후 끝 지점 설정 -> 활성화
  const endTooEarly = toggleLoopEnd(started.next, 12.2, 120);
  assert.equal(endTooEarly.action, 'end_before_start');
  assert.deepEqual(endTooEarly.next, started.next);

  const active = toggleLoopEnd(started.next, 30, 120);
  assert.equal(active.action, 'loop_active');
  assert.deepEqual(active.next, { start: 12, end: 30 });

  // shouldLoopBack 판정
  assert.equal(shouldLoopBack(active.next, 29.9), false);
  assert.equal(shouldLoopBack(active.next, 30), true);
  assert.equal(shouldLoopBack(active.next, 31.2), true);
  assert.equal(shouldLoopBack(started.next, 50), false);
  assert.equal(shouldLoopBack(empty, 50), false);

  // 활성화 상태에서 [ 또는 ] 클릭 시 양쪽 모두 해제
  const clearedByStart = toggleLoopStart(active.next, 15, 120);
  assert.equal(clearedByStart.action, 'cleared');
  assert.deepEqual(clearedByStart.next, empty);

  const clearedByEnd = toggleLoopEnd(active.next, 25, 120);
  assert.equal(clearedByEnd.action, 'cleared');
  assert.deepEqual(clearedByEnd.next, empty);

  // 시작 지점 없이 ] 클릭: 0.5초 미만이면 need_start, 이상이면 0초~현재시간 반복
  const needStart = toggleLoopEnd(empty, 0.3, 120);
  assert.equal(needStart.action, 'need_start');
  assert.deepEqual(needStart.next, empty);

  const fromZero = toggleLoopEnd(empty, 15, 120);
  assert.equal(fromZero.action, 'loop_active');
  assert.deepEqual(fromZero.next, { start: 0, end: 15 });
});

test('keepalive 업로드로 원격과 동일 상태일 때 SyncCoordinator는 충돌 없이 동기화 처리', async () => {
  const store = new MemoryStore();
  const files = [{ id: 'f1', name: 'a.mp3' }];
  const base = createInitialState('folder-1', files);
  const withPos = updatePlaybackPosition(base, 'f1', 55.4).state;

  let conflictCalled = false;
  let updateCalled = false;
  const coord = new SyncCoordinator({
    store,
    driveClient: {
      async downloadHistoryJson() {
        // Simulates pagehide keepalive PATCH having already landed on Drive.
        return withPos;
      },
      async updateHistoryFile() {
        updateCalled = true;
        return { id: 'hist-1' };
      },
    },
    onConflict: () => {
      conflictCalled = true;
    },
  });

  await coord.saveSyncedRecord({
    folderId: 'folder-1',
    folderName: 'Music',
    fileId: 'hist-1',
    state: base,
  });

  await coord.commitLocalState('folder-1', withPos);
  await delay(15);

  assert.equal(conflictCalled, false);
  assert.equal(updateCalled, false);
  assert.equal(coord.status, 'synced');
  const rec = await store.getFolderRecord('folder-1');
  assert.equal(rec.pendingSync, false);
  assert.equal(rec.lastSyncedRevision, withPos.revision);
});

test('classifyFolderEntries는 setshuffle_recordings 폴더를 식별하되 mp3Files에서 제외', () => {
  const classified = classifyFolderEntries([
    { id: 'rec-dir', name: 'setshuffle_recordings', mimeType: 'application/vnd.google-apps.folder' },
    { id: 'other-dir', name: 'other', mimeType: 'application/vnd.google-apps.folder' },
    { id: 'm1', name: 'lesson01.mp3', mimeType: 'audio/mpeg' },
    { id: 'h1', name: 'play_history.json', mimeType: 'application/json' },
  ]);
  assert.equal(classified.recordingsFolderId, 'rec-dir');
  assert.deepEqual(classified.mp3Files, [{ id: 'm1', name: 'lesson01.mp3', mimeType: 'audio/mpeg' }]);
  assert.equal(classified.historyFiles.length, 1);
});

test('DriveClient: keepalive PATCH 및 녹음 폴더·업로드·목록·휴지통 API 호출 검증', async () => {
  const calls = [];
  const mockFetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', options });
    const u = String(url);
    if (options.method === 'PATCH' && u.includes('uploadType=media')) {
      return new Response(JSON.stringify({ id: 'hist-1' }), { status: 200 });
    }
    if (options.method === 'GET' && u.includes('setshuffle_recordings')) {
      return new Response(JSON.stringify({ files: [] }), { status: 200 });
    }
    if (options.method === 'POST' && !u.includes('uploadType=multipart')) {
      return new Response(JSON.stringify({ id: 'new-rec-dir', name: 'setshuffle_recordings' }), {
        status: 200,
      });
    }
    if (options.method === 'POST' && u.includes('uploadType=multipart')) {
      return new Response(
        JSON.stringify({ id: 'clip-1', name: 'clip.wav', mimeType: 'audio/wav', size: '128' }),
        { status: 200 }
      );
    }
    if (options.method === 'GET' && u.includes('rec-dir')) {
      return new Response(
        JSON.stringify({
          files: [
            { id: 'clip-1', name: 'a.wav', mimeType: 'audio/wav', size: '100' },
            { id: 'note-1', name: 'notes.txt', mimeType: 'text/plain', size: '10' },
          ],
        }),
        { status: 200 }
      );
    }
    if (options.method === 'PATCH' && u.includes('fields=id,trashed')) {
      return new Response(JSON.stringify({ id: 'clip-1', trashed: true }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };

  const client = new DriveClient({
    getAccessToken: () => 'fake-token',
    fetchFn: mockFetch,
  });

  await client.updateHistoryFile('hist-1', { version: 1, revision: 1 }, { keepalive: true });
  assert.equal(calls[0].options.keepalive, true);

  const folderId = await client.ensureRecordingsFolder('parent-1');
  assert.equal(folderId, 'new-rec-dir');

  const uploaded = await client.uploadRecordingClip('new-rec-dir', {
    filename: 'clip.wav',
    blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' }),
    description: '{"v":1}',
  });
  assert.equal(uploaded.id, 'clip-1');

  const listed = await client.listRecordings('rec-dir');
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'clip-1');

  const trashed = await client.trashFile('clip-1');
  assert.equal(trashed.trashed, true);
});

test('recorder.js: WAV 인코딩 헤더·다운믹스·다운샘플·길이 제한 및 메타데이터 왕복 검증', () => {
  // 48kHz stereo 2-second sine-like signal -> slice [0.5, 1.5] -> 24kHz mono 1-second WAV
  const srcRate = 48000;
  const total = srcRate * 2;
  const ch0 = new Float32Array(total);
  const ch1 = new Float32Array(total);
  for (let i = 0; i < total; i += 1) {
    ch0[i] = 0.5;
    ch1[i] = -0.5;
  }

  const encoded = encodePcmToWav([ch0, ch1], srcRate, 0.5, 1.5);
  assert.equal(encoded.sampleRate, 24000);
  assert.equal(Math.round(encoded.durationSec * 100) / 100, 1);
  assert.equal(encoded.wavBytes.byteLength, 44 + 24000 * 2);

  const view = new DataView(encoded.wavBytes.buffer);
  const ascii = (offset, len) =>
    String.fromCharCode(...encoded.wavBytes.slice(offset, offset + len));
  assert.equal(ascii(0, 4), 'RIFF');
  assert.equal(ascii(8, 4), 'WAVE');
  assert.equal(ascii(12, 4), 'fmt ');
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(ascii(36, 4), 'data');
  assert.equal(view.getUint32(40, true), 24000 * 2);
  // Stereo (+0.5, -0.5) mixed to mono should be 0.
  assert.equal(view.getInt16(44, true), 0);

  // 3분(180초) 초과 거부
  assert.throws(() => encodePcmToWav([new Float32Array(100)], 100, 0, 181));

  // 파일명 정제 및 메타데이터 직렬화/파싱
  const filename = buildRecordingFilename(
    '영어 회화: Unit 1/2?.mp3',
    72.4,
    85.9,
    new Date(2026, 11, 24, 18, 5, 9)
  );
  assert.equal(filename, '영어_회화_Unit_1_2_01m12s-01m25s_20261224_180509.wav');

  const desc = buildRecordingMetadata({
    trackId: 't-1',
    trackName: 'lesson1.mp3',
    startSec: 12.34,
    endSec: 25.67,
  });
  const parsed = parseRecordingMetadata({
    id: 'clip-1',
    name: filename,
    size: '48044',
    createdTime: '2026-12-24T09:05:09.000Z',
    description: desc,
  });
  assert.equal(parsed.trackId, 't-1');
  assert.equal(parsed.trackName, 'lesson1.mp3');
  assert.equal(parsed.startSec, 12.3);
  assert.equal(parsed.endSec, 25.7);
  assert.equal(parsed.durationSec, 13.4);

  // 손상된 description fallback
  const fallback = parseRecordingMetadata({
    id: 'clip-2',
    name: 'legacy.wav',
    description: '{bad json',
  });
  assert.equal(fallback.trackName, 'legacy.wav');
  assert.equal(fallback.startSec, null);
  assert.equal(fallback.endSec, null);
});

test('재생 바 비율 이동(computeSeekTimeFromRatio) 경계값 및 끝단 마진 클램핑', () => {
  assert.equal(computeSeekTimeFromRatio(0, 120), 0);
  assert.equal(computeSeekTimeFromRatio(0.5, 120), 60);
  assert.equal(computeSeekTimeFromRatio(1, 120), 119.5);
  assert.equal(computeSeekTimeFromRatio(-0.2, 120), 0);
  assert.equal(computeSeekTimeFromRatio(1.4, 120), 119.5);
  assert.equal(computeSeekTimeFromRatio(0.5, 0), null);
  assert.equal(computeSeekTimeFromRatio(NaN, 120), null);
  assert.equal(computeSeekTimeFromRatio(0.5, NaN), null);
  assert.equal(computeSeekTimeFromRatio(1, 0.3), 0);
});
