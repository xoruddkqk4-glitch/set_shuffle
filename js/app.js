import { CONFIG, getEffectiveAppId, isConfigReady } from './config.js';
import {
  AuthManager,
  DriveClient,
  DriveFilePermissionError,
  HistoryCorruptedError,
  openFolderPicker,
  TokenExpiredError,
} from './drive.js';
import {
  areStatesEqual,
  createInitialState,
  finishTrack,
  getSavedPlaybackPosition,
  resetHistory,
  skipTrack,
  syncFolderTracks,
  updatePlaybackPosition,
} from './state.js';
import {
  buildRecordingFilename,
  buildRecordingMetadata,
  extractAudioClipBlob,
  filterRecordings,
  mergeRecordingLists,
  parseRecordingMetadata,
  RECORDINGS_FOLDER_NAME,
  STARRED_RECORDINGS_FOLDER_NAME,
  syncStarredRoundState,
} from './recorder.js';
import { buildConflictBackup, IndexedDbStore, SyncCoordinator } from './storage.js';
import { PlayerUIController, TrackPrefetcher, triggerJsonDownload } from './player.js';

const PAUSE_SAVE_DELAY_MS = 60_000;
const PENDING_POSITION_STORAGE_KEY = 'setshuffle_pending_position';

const appState = {
  folderId: null,
  folderName: '',
  fileId: null,
  state: null,
  latestMp3Files: null,
  previousTrackId: null,
  isReplayingPrevious: false,
  conflictPayload: null,
  recordingsFolderId: null,
  starredRecordingsFolderId: null,
  recordings: [],
  starredState: null,
  isStarredRandomPlaying: false,
  starredPreviousClipId: null,
  isReplayingStarredPrevious: false,
  starredPrefetchInFlightId: null,
  clipUrlCache: new Map(),
  clipBlobCache: new Map(),
};

let pauseSaveTimer = null;

const authManager = new AuthManager();
let authInitialized = false;

const driveClient = new DriveClient({
  getAccessToken: () => authManager.getValidToken(),
  historyFilename: CONFIG.HISTORY_FILENAME,
  recordingsFolderName: RECORDINGS_FOLDER_NAME,
  starredRecordingsFolderName: STARRED_RECORDINGS_FOLDER_NAME,
});

const store = new IndexedDbStore(CONFIG.DB_NAME, CONFIG.DB_VERSION);

const prefetcher = new TrackPrefetcher({
  downloadTrackBlob: (fileId, signal) => driveClient.downloadTrackBlob(fileId, signal),
});

let ui;

const syncCoordinator = new SyncCoordinator({
  store,
  driveClient,
  onStatusChange: (status, detail) => {
    ui?.setSyncStatus(status, detail);
  },
  onConflict: (payload) => {
    appState.conflictPayload = payload;
    ui?.showConflictModal(payload);
  },
  onTokenExpired: () => {
    authManager.markExpired();
    ui?.setConnected(false);
    ui?.setReconnectVisible(true);
    ui?.showToast('로그인 토큰이 만료되었습니다. "다시 연결"을 눌러 주세요.');
  },
  onPermissionError: (err) => {
    if (err instanceof HistoryCorruptedError) {
      ui?.showWarningModal(
        '기록 파일 손상 감지',
        `${err.message}\n\n데이터 보호를 위해 기존 파일을 덮어쓰지 않았습니다. Google Drive에서 파일을 확인해 주세요.`
      );
      return;
    }
    ui?.showPermissionErrorModal(err?.message);
  },
});

function revokeClipUrls() {
  for (const url of appState.clipUrlCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore already-revoked URLs.
    }
  }
  appState.clipUrlCache.clear();
  appState.clipBlobCache.clear();
  ui?.clearClipAudioCache();
}

function clearPauseSaveTimer() {
  if (pauseSaveTimer !== null) {
    clearTimeout(pauseSaveTimer);
    pauseSaveTimer = null;
  }
}

function clearPendingPositionBackup() {
  try {
    localStorage.removeItem(PENDING_POSITION_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions.
  }
}

function recordingsCacheKey(folderId) {
  return `recordings:${folderId}`;
}

function starredStateCacheKey(folderId) {
  return `starredState:${folderId}`;
}

function stopStarredRandomMode() {
  appState.isStarredRandomPlaying = false;
  appState.isReplayingStarredPrevious = false;
}

function getStarredTrackEntries() {
  return filterRecordings(appState.recordings, 'starred').map((item) => ({
    id: item.id,
    name: item.trackName || item.name || item.id,
  }));
}

async function persistStarredState(folderId) {
  if (!folderId) return;
  try {
    await store.setMeta(starredStateCacheKey(folderId), appState.starredState);
  } catch {
    // Non-fatal: round state stays active in memory for this session.
  }
}

async function syncStarredStateWithRecordings({ persist = true } = {}) {
  const starredClips = filterRecordings(appState.recordings, 'starred');
  const res = syncStarredRoundState(appState.starredState, starredClips, {
    folderId: appState.starredRecordingsFolderId || appState.folderId || 'starred',
  });
  appState.starredState = res.state;
  if (persist && appState.folderId && res.changed) {
    await persistStarredState(appState.folderId);
  }
  return res;
}

async function persistRecordingsCache(folderId) {
  if (!folderId) return;
  try {
    await store.setMeta(recordingsCacheKey(folderId), {
      recordingsFolderId: appState.recordingsFolderId,
      starredRecordingsFolderId: appState.starredRecordingsFolderId,
      recordings: appState.recordings,
    });
  } catch {
    // Non-fatal: Drive still holds the authoritative recordings.
  }
}

async function refreshRecordingsList() {
  if (!appState.folderId || !authManager.getValidToken()) return;
  try {
    const [regularFolderId, starredFolderId] = await Promise.all([
      appState.recordingsFolderId
        ? Promise.resolve(appState.recordingsFolderId)
        : driveClient.findRecordingsFolder(appState.folderId),
      appState.starredRecordingsFolderId
        ? Promise.resolve(appState.starredRecordingsFolderId)
        : driveClient.findStarredRecordingsFolder(appState.folderId),
    ]);
    appState.recordingsFolderId = regularFolderId || null;
    appState.starredRecordingsFolderId = starredFolderId || null;

    const [regularFiles, starredFiles] = await Promise.all([
      appState.recordingsFolderId
        ? driveClient.listRecordings(appState.recordingsFolderId)
        : Promise.resolve([]),
      appState.starredRecordingsFolderId
        ? driveClient.listRecordings(appState.starredRecordingsFolderId)
        : Promise.resolve([]),
    ]);

    appState.recordings = mergeRecordingLists(regularFiles, starredFiles, {
      regularFolderId: appState.recordingsFolderId || '',
      starredFolderId: appState.starredRecordingsFolderId || '',
    });
    await syncStarredStateWithRecordings();
    await persistRecordingsCache(appState.folderId);
    renderCurrentUI();
  } catch {
    // Non-fatal: keep cached recordings list visible if Drive listing fails.
  }
}

async function savePlaybackPosition({ reason, useKeepalive = false } = {}) {
  clearPauseSaveTimer();
  if (!ui || !appState.folderId || !appState.state || appState.isReplayingPrevious) return;

  const info = ui.getCurrentPlaybackInfo();
  if (!info?.trackId || info.ended || info.trackId !== appState.state.queue?.[0]) return;

  const res = updatePlaybackPosition(appState.state, info.trackId, info.currentTime);
  if (!res.changed) return;

  appState.state = res.state;

  if (useKeepalive) {
    try {
      localStorage.setItem(
        PENDING_POSITION_STORAGE_KEY,
        JSON.stringify({
          folderId: appState.folderId,
          state: res.state,
          savedAt: Date.now(),
        })
      );
    } catch {
      // Ignore storage quota or private browsing restrictions.
    }

    syncCoordinator
      .commitLocalState(appState.folderId, res.state, {
        folderName: appState.folderName,
      })
      .catch(() => {});

    if (
      appState.fileId &&
      authManager.getValidToken() &&
      !syncCoordinator.activeConflict &&
      syncCoordinator.blockedPermissionFolder !== appState.folderId
    ) {
      driveClient.updateHistoryFile(appState.fileId, res.state, { keepalive: true }).catch(() => {});
    }
    return;
  }

  clearPendingPositionBackup();
  await syncCoordinator.commitLocalState(appState.folderId, res.state, {
    folderName: appState.folderName,
  });
  if (reason === 'pause_timeout') {
    ui.showToast('재생 위치를 Google Drive에 저장했습니다.');
  }
}

function handleAudioPlay() {
  clearPauseSaveTimer();
  stopStarredRandomMode();
  ui?.stopClipPlayback();
}

function handleAudioPause(info) {
  clearPauseSaveTimer();
  if (
    !appState.folderId ||
    !appState.state ||
    appState.isReplayingPrevious ||
    !info?.trackId ||
    info.trackId !== appState.state.queue?.[0]
  ) {
    return;
  }
  pauseSaveTimer = setTimeout(() => {
    pauseSaveTimer = null;
    savePlaybackPosition({ reason: 'pause_timeout', useKeepalive: false }).catch(() => {});
  }, PAUSE_SAVE_DELAY_MS);
}

function renderCurrentUI() {
  const prevName =
    appState.previousTrackId && appState.state?.tracks?.[appState.previousTrackId]?.name
      ? appState.state.tracks[appState.previousTrackId].name
      : '';
  const savedPositionSeconds =
    appState.state && !appState.isReplayingPrevious
      ? getSavedPlaybackPosition(appState.state, appState.state.queue[0])
      : 0;

  ui.renderState({
    folderName: appState.folderName,
    state: appState.state,
    isReplayingPrevious: appState.isReplayingPrevious,
    previousTrackName: prevName,
    hasPrevious: Boolean(appState.previousTrackId),
    hasToken: Boolean(authManager.getValidToken()),
    savedPositionSeconds,
  });

  const previousStarredClip = appState.starredPreviousClipId
    ? appState.recordings.find((item) => item.id === appState.starredPreviousClipId && item.starred) ||
      null
    : null;

  ui.renderRecordings(appState.recordings, {
    currentTrackId: appState.state?.queue?.[0] || null,
    hasToken: Boolean(authManager.getValidToken()),
    starredRound: {
      starredState: appState.starredState,
      isRandomPlaying: appState.isStarredRandomPlaying,
      isReplayingPrevious: appState.isReplayingStarredPrevious,
      hasPrevious: Boolean(previousStarredClip),
      previousClip: previousStarredClip,
    },
  });
}

function prefetchNextTrack() {
  if (!appState.state || !authManager.getValidToken()) return;
  if (appState.isReplayingPrevious) {
    // While replaying previous track, ensure queue[0] is prefetched for immediate resume.
    prefetcher.prefetch(appState.state.queue[0] || null);
    return;
  }
  const nextId = appState.state.queue.length >= 2 ? appState.state.queue[1] : null;
  prefetcher.prefetch(nextId);
}

async function ensureAuthReady() {
  if (!isConfigReady(CONFIG)) {
    ui.setConfigReady(false);
    ui.showToast('먼저 js/config.js에 OAuth 클라이언트 ID와 API 키를 입력해 주세요.', 5000);
    return false;
  }
  if (!authInitialized) {
    await authManager.init(CONFIG.CLIENT_ID, CONFIG.SCOPES);
    authInitialized = true;
  }
  return true;
}

async function ensureAccessToken({ prompt = '' } = {}) {
  const existing = authManager.getValidToken();
  if (existing) return existing;

  const ready = await ensureAuthReady();
  if (!ready) return null;

  const result = await authManager.requestAccessToken({ prompt });
  ui.setConnected(true);
  ui.setReconnectVisible(false);
  return result.accessToken;
}

async function playTrackById(trackId, { startTime = 0 } = {}) {
  if (!trackId) return;
  const token = authManager.getValidToken();
  if (!token) {
    ui.setReconnectVisible(true);
    ui.showToast('Google 연결이 필요합니다. "Google 연결" 또는 "다시 연결" 버튼을 눌러 주세요.');
    return;
  }

  stopStarredRandomMode();
  ui.stopClipPlayback();
  ui.setLoading(true, '음원을 불러오는 중...');
  try {
    const blobUrl = await prefetcher.acquireTrackUrl(trackId);
    renderCurrentUI();
    await ui.loadAndPlay(trackId, blobUrl, startTime);
    prefetchNextTrack();
  } catch (err) {
    if (err?.name === 'AbortError') return;
    if (err instanceof TokenExpiredError) {
      authManager.markExpired();
      ui.setConnected(false);
      ui.setReconnectVisible(true);
      ui.showToast('토큰이 만료되었습니다. "다시 연결" 버튼을 눌러 계속 들을 수 있습니다.');
      return;
    }
    ui.showToast(err?.message || '음원 다운로드에 실패했습니다.');
  } finally {
    ui.setLoading(false);
    renderCurrentUI();
  }
}

async function loadAndSyncFolder(folderId, folderName) {
  ui.setSyncStatus('syncing', '폴더 목록 조회 중...');
  let snapshot;
  try {
    snapshot = await driveClient.fetchFolderSnapshot(folderId);
  } catch (err) {
    if (err instanceof TokenExpiredError) {
      authManager.markExpired();
      ui.setConnected(false);
      ui.setReconnectVisible(true);
    }
    ui.setSyncStatus('retrying', '목록 조회 실패');
    ui.showToast(`폴더 목록 조회 실패 (기존 상태 유지): ${err?.message || '오류'}`, 4500);
    return;
  }

  const { mp3Files, historyFiles, recordingsFolderId, starredRecordingsFolderId } = snapshot;

  // Never overwrite if multiple play_history.json files exist.
  if (historyFiles.length > 1) {
    ui.setSyncStatus('permission_error', '중복 기록 파일 발견');
    ui.showWarningModal(
      'play_history.json 파일이 여러 개 있습니다',
      `선택한 폴더 안에 play_history.json 파일이 ${historyFiles.length}개 존재합니다.\n\n데이터 손실을 막기 위해 어떤 파일도 덮어쓰지 않았습니다. Google Drive에서 중복 파일을 정리해 1개만 남기거나, 모두 이름 변경/이동 후 다시 시도해 주세요.`
    );
    return;
  }

  const prevHead = appState.state?.queue?.[0] || null;
  const isSameFolder = appState.folderId === folderId;
  const localRecord = await store.getFolderRecord(folderId);

  if (!isSameFolder) {
    clearPauseSaveTimer();
    prefetcher.revokeAll();
    revokeClipUrls();
    ui.stopClipPlayback();
    ui.stopAndClear();
    appState.previousTrackId = null;
    appState.isReplayingPrevious = false;
    appState.starredRecordingsFolderId = null;
    appState.starredState = null;
    appState.starredPreviousClipId = null;
    stopStarredRandomMode();
    appState.recordings = [];
  }

  appState.folderId = folderId;
  appState.folderName = folderName || localRecord?.folderName || folderId;
  appState.latestMp3Files = mp3Files;
  appState.recordingsFolderId = recordingsFolderId || null;
  appState.starredRecordingsFolderId = starredRecordingsFolderId || null;

  // Load cached recordings immediately so the UI feels instant while Drive sync finishes.
  if (!isSameFolder) {
    try {
      const cached = await store.getMeta(recordingsCacheKey(folderId));
      if (cached && Array.isArray(cached.recordings)) {
        appState.recordings = cached.recordings;
      }
      if (!appState.recordingsFolderId && cached?.recordingsFolderId) {
        appState.recordingsFolderId = cached.recordingsFolderId;
      }
      if (!appState.starredRecordingsFolderId && cached?.starredRecordingsFolderId) {
        appState.starredRecordingsFolderId = cached.starredRecordingsFolderId;
      }
      const savedStarredState = await store.getMeta(starredStateCacheKey(folderId));
      appState.starredState = savedStarredState || null;
      await syncStarredStateWithRecordings({ persist: false });
    } catch {
      // Ignore cache read error.
    }
  }

  // Case 1: Remote play_history.json exists (exactly 1 file).
  if (historyFiles.length === 1) {
    const remoteFileId = historyFiles[0].id;
    let remoteState;
    try {
      remoteState = await driveClient.downloadHistoryJson(remoteFileId, folderId);
    } catch (err) {
      if (err instanceof HistoryCorruptedError) {
        ui.setSyncStatus('permission_error', '기록 파일 손상');
        ui.showWarningModal(
          'play_history.json 파일이 손상되었습니다',
          `${err.message}\n\n안전하게 보존하기 위해 기존 파일을 덮어쓰지 않았습니다. Google Drive에서 기존 파일을 백업/이름 변경한 뒤 다시 시도해 주세요.`
        );
        return;
      }
      if (err instanceof DriveFilePermissionError) {
        ui.setSyncStatus('permission_error', '권한 오류');
        ui.showPermissionErrorModal(err.message);
        return;
      }
      if (err instanceof TokenExpiredError) {
        authManager.markExpired();
        ui.setConnected(false);
        ui.setReconnectVisible(true);
      }
      ui.showToast(`기록 파일 읽기 실패: ${err?.message || '오류'}`, 4500);
      return;
    }

    appState.fileId = remoteFileId;

    // Detect offline/local divergence before overwriting remote.
    if (localRecord?.pendingSync) {
      if (
        localRecord.lastSyncedRevision !== null &&
        remoteState.revision !== localRecord.lastSyncedRevision
      ) {
        if (areStatesEqual(localRecord.state, remoteState)) {
          // Keepalive upload from page close already landed on Drive cleanly.
          clearPendingPositionBackup();
          await syncCoordinator.saveSyncedRecord({
            folderId,
            folderName: appState.folderName,
            fileId: remoteFileId,
            state: remoteState,
          });
          const syncRes = syncFolderTracks(remoteState, mp3Files);
          appState.state = syncRes.state;
          if (syncRes.changed) {
            await syncCoordinator.commitLocalState(folderId, syncRes.state, {
              folderName: appState.folderName,
              fileId: remoteFileId,
            });
          }
          await handlePostSyncPlayback(prevHead, syncRes, isSameFolder);
          return;
        }
        appState.state = localRecord.state;
        renderCurrentUI();
        syncCoordinator.setConflict({
          folderId,
          fileId: remoteFileId,
          localState: localRecord.state,
          remoteState,
        });
        return;
      }

      // Same base revision: keep local pending changes, sync folder tracks, and flush.
      const syncRes = syncFolderTracks(localRecord.state, mp3Files);
      appState.state = syncRes.state;
      await syncCoordinator.commitLocalState(folderId, syncRes.state, {
        folderName: appState.folderName,
        fileId: remoteFileId,
      });
      await handlePostSyncPlayback(prevHead, syncRes, isSameFolder);
      return;
    }

    // No pending local changes: adopt remote state and sync latest MP3 list.
    await syncCoordinator.saveSyncedRecord({
      folderId,
      folderName: appState.folderName,
      fileId: remoteFileId,
      state: remoteState,
    });

    const syncRes = syncFolderTracks(remoteState, mp3Files);
    appState.state = syncRes.state;
    if (syncRes.changed) {
      await syncCoordinator.commitLocalState(folderId, syncRes.state, {
        folderName: appState.folderName,
        fileId: remoteFileId,
      });
    }
    await handlePostSyncPlayback(prevHead, syncRes, isSameFolder);
    return;
  }

  // Case 2: No play_history.json in folder (0 files).
  appState.fileId = null;
  let baseState;
  if (localRecord?.state && localRecord.state.folder_id === folderId) {
    baseState = syncFolderTracks(localRecord.state, mp3Files).state;
  } else {
    baseState = createInitialState(folderId, mp3Files);
  }
  appState.state = baseState;
  renderCurrentUI();

  await syncCoordinator.commitLocalState(folderId, baseState, {
    folderName: appState.folderName,
    fileId: null,
  });
  // Ensure fresh creation happens now (non-blocking if slow, status badge tracks progress).
  syncCoordinator.clearPermissionBlock(folderId);
  await handlePostSyncPlayback(prevHead, { currentTrackRemoved: false, setAdvanced: false }, isSameFolder);
}

async function handlePostSyncPlayback(prevHead, syncRes, isSameFolder) {
  const newHead = appState.state?.queue?.[0] || null;
  renderCurrentUI();

  if (!newHead) {
    ui.stopAndClear();
    prefetcher.revokeAll();
    return;
  }

  if (isSameFolder && !appState.isReplayingPrevious && prevHead && syncRes.currentTrackRemoved) {
    // Current playing track was removed from folder: switch immediately.
    const wasPlaying = !ui.isPaused();
    ui.showToast(
      syncRes.setAdvanced
        ? `현재 곡이 폴더에서 제거되어 SET ${appState.state.set_number}로 전환합니다.`
        : '현재 곡이 폴더에서 제거되어 다음 곡으로 전환합니다.'
    );
    if (wasPlaying) {
      await playTrackById(newHead);
      refreshRecordingsList().catch(() => {});
      return;
    }
    ui.stopAndClear();
  }

  prefetchNextTrack();
  refreshRecordingsList().catch(() => {});
}

async function handleConnect() {
  try {
    await ensureAccessToken({ prompt: '' });
    if (appState.folderId) {
      await syncCoordinator.resumeAfterReconnect(appState.folderId);
      if (!syncCoordinator.activeConflict) {
        await loadAndSyncFolder(appState.folderId, appState.folderName);
      }
    } else {
      ui.showToast('Google 연결 완료! 폴더를 선택해 주세요.');
    }
    renderCurrentUI();
  } catch (err) {
    ui.showToast(err?.message || 'Google 연결에 실패했습니다.', 4500);
  }
}

async function handleSelectFolder() {
  try {
    const token = await ensureAccessToken({ prompt: '' });
    if (!token) return;

    const picked = await openFolderPicker({
      accessToken: token,
      apiKey: CONFIG.API_KEY,
      appId: getEffectiveAppId(CONFIG),
    });
    if (!picked) return;

    await loadAndSyncFolder(picked.id, picked.name);
  } catch (err) {
    if (err instanceof TokenExpiredError) {
      authManager.markExpired();
      ui.setConnected(false);
      ui.setReconnectVisible(true);
    }
    ui.showToast(err?.message || '폴더 선택 중 오류가 발생했습니다.', 4500);
  }
}

async function handleOpenFolderSheet() {
  try {
    const records = await store.listFolderRecords();
    ui.showFoldersModal(records, appState.folderId);
  } catch {
    await handleSelectFolder();
  }
}

async function handleSelectRecentFolder(record) {
  if (!record?.folderId) return;
  try {
    const token = await ensureAccessToken({ prompt: '' });
    if (!token) return;
    await loadAndSyncFolder(record.folderId, record.folderName || record.folderId);
  } catch (err) {
    if (err instanceof TokenExpiredError) {
      authManager.markExpired();
      ui.setConnected(false);
      ui.setReconnectVisible(true);
    }
    ui.showToast(err?.message || '폴더 전환 중 오류가 발생했습니다.', 4500);
  }
}

async function handleRemoveRecentFolder(folderId) {
  try {
    await store.deleteFolderRecord(folderId);
    const remaining = await store.listFolderRecords();

    if (appState.folderId === folderId) {
      clearPauseSaveTimer();
      prefetcher.revokeAll();
      revokeClipUrls();
      ui.stopClipPlayback();
      ui.stopAndClear();
      appState.folderId = null;
      appState.folderName = '';
      appState.fileId = null;
      appState.state = null;
      appState.latestMp3Files = null;
      appState.previousTrackId = null;
      appState.isReplayingPrevious = false;
      appState.recordingsFolderId = null;
      appState.starredRecordingsFolderId = null;
      appState.starredState = null;
      appState.starredPreviousClipId = null;
      stopStarredRandomMode();
      appState.recordings = [];

      const nextFolderId = remaining[0]?.folderId || null;
      await store.setMeta('lastFolderId', nextFolderId);
      renderCurrentUI();
    } else {
      const lastFolderId = await store.getMeta('lastFolderId');
      if (lastFolderId === folderId) {
        await store.setMeta('lastFolderId', remaining[0]?.folderId || null);
      }
    }

    ui.showFoldersModal(remaining, appState.folderId);
    ui.showToast('목록에서 제거했습니다 (Drive 파일은 유지됩니다).');
  } catch {
    ui.showToast('목록에서 제거하지 못했습니다.');
  }
}

async function handleRefreshFolder() {
  if (!appState.folderId) {
    ui.showToast('먼저 폴더를 선택해 주세요.');
    return;
  }
  await loadAndSyncFolder(appState.folderId, appState.folderName);
}

async function handleTogglePlayPause(forcePlay) {
  if (!appState.state || appState.state.queue.length === 0) return;

  const targetTrackId = appState.isReplayingPrevious
    ? appState.previousTrackId
    : appState.state.queue[0];
  if (!targetTrackId) return;

  if (forcePlay === false || (forcePlay === undefined && !ui.isPaused())) {
    ui.pause();
    return;
  }

  stopStarredRandomMode();
  ui.stopClipPlayback();

  // First play MUST be initiated by user button click.
  if (ui.hasLoadedTrack(targetTrackId)) {
    try {
      await ui.resume();
    } catch {
      const startTime = appState.isReplayingPrevious
        ? 0
        : getSavedPlaybackPosition(appState.state, targetTrackId);
      await playTrackById(targetTrackId, { startTime });
    }
    return;
  }

  const startTime = appState.isReplayingPrevious
    ? 0
    : getSavedPlaybackPosition(appState.state, targetTrackId);
  await playTrackById(targetTrackId, { startTime });
}

async function handleRecordLoop({ trackId, start, end }) {
  if (!appState.folderId || !trackId || start === null || end === null || end <= start) {
    ui.showToast('먼저 반복 시작([)과 끝(]) 지점을 설정해 주세요.');
    return;
  }
  const token = authManager.getValidToken();
  if (!token) {
    ui.setReconnectVisible(true);
    ui.showToast('Google 연결이 필요합니다. "다시 연결" 후 녹음해 주세요.');
    return;
  }

  ui.setRecordingBusy(true);
  try {
    let mp3Blob = prefetcher.getTrackBlob(trackId);
    if (!mp3Blob) {
      mp3Blob = await driveClient.downloadTrackBlob(trackId);
    }
    const { blob: wavBlob, durationSec } = await extractAudioClipBlob(mp3Blob, start, end);
    const recordingsFolderId = await driveClient.ensureRecordingsFolder(
      appState.folderId,
      appState.recordingsFolderId
    );
    appState.recordingsFolderId = recordingsFolderId;

    const trackName = appState.state?.tracks?.[trackId]?.name || trackId;
    const filename = buildRecordingFilename(trackName, start, end);
    const description = buildRecordingMetadata({
      trackId,
      trackName,
      startSec: start,
      endSec: end,
    });
    const created = await driveClient.uploadRecordingClip(recordingsFolderId, {
      filename,
      blob: wavBlob,
      description,
    });
    const clipItem = parseRecordingMetadata(
      {
        ...created,
        size: created?.size || wavBlob.size,
        createdTime: created?.createdTime || new Date().toISOString(),
        description: created?.description || description,
      },
      { starred: false, folderId: recordingsFolderId }
    );
    if (clipItem.durationSec === null) {
      clipItem.durationSec = Math.round(durationSec * 10) / 10;
    }

    // Cache local WAV Blob & Object URL immediately so tapping the new item plays instantly.
    appState.clipBlobCache.set(clipItem.id, wavBlob);
    appState.clipUrlCache.set(clipItem.id, URL.createObjectURL(wavBlob));
    appState.recordings = [
      clipItem,
      ...appState.recordings.filter((item) => item.id !== clipItem.id),
    ];
    await persistRecordingsCache(appState.folderId);
    ui.clearLoop({ silent: true });
    renderCurrentUI();
    ui.showToast('구간 녹음을 Google Drive에 저장했습니다. (구간 반복 해제)');
  } catch (err) {
    if (err instanceof TokenExpiredError) {
      authManager.markExpired();
      ui.setConnected(false);
      ui.setReconnectVisible(true);
      ui.showToast('토큰이 만료되었습니다. "다시 연결" 후 녹음해 주세요.');
      return;
    }
    ui.showToast(err?.message || '구간 녹음 저장에 실패했습니다.', 4500);
  } finally {
    ui.setRecordingBusy(false);
  }
}

async function loadAndPlayClip(clip, { loop = true } = {}) {
  const cachedUrl = appState.clipUrlCache.get(clip.id) || '';
  const cachedBlob = appState.clipBlobCache.get(clip.id) || null;
  if (cachedUrl || cachedBlob) {
    try {
      await ui.playClip(clip.id, { blob: cachedBlob, url: cachedUrl, loop });
      return true;
    } catch {
      appState.clipUrlCache.delete(clip.id);
      appState.clipBlobCache.delete(clip.id);
      ui.clearClipAudioCache(clip.id);
      if (cachedUrl) {
        try {
          URL.revokeObjectURL(cachedUrl);
        } catch {
          // Ignore.
        }
      }
    }
  }

  const token = authManager.getValidToken();
  if (!token) {
    ui.setReconnectVisible(true);
    ui.showToast('녹음을 들으려면 "Google 연결" 또는 "다시 연결"이 필요합니다.');
    return false;
  }

  ui.setClipLoading(clip.id);
  try {
    const blob = await driveClient.downloadTrackBlob(clip.id);
    const url = URL.createObjectURL(blob);
    appState.clipBlobCache.set(clip.id, blob);
    appState.clipUrlCache.set(clip.id, url);
    await ui.playClip(clip.id, { blob, url, loop });
    return true;
  } catch (err) {
    ui.stopClipPlayback();
    if (err instanceof TokenExpiredError) {
      authManager.markExpired();
      ui.setConnected(false);
      ui.setReconnectVisible(true);
      ui.showToast('토큰이 만료되었습니다. "다시 연결" 후 재생해 주세요.');
      return false;
    }
    ui.showToast(err?.message || '녹음 음성을 불러오지 못했습니다.');
    return false;
  }
}

function prefetchNextStarredClip() {
  if (!appState.isStarredRandomPlaying || !appState.starredState || !authManager.getValidToken()) {
    return;
  }
  const nextId = appState.isReplayingStarredPrevious
    ? appState.starredState.queue?.[0]
    : appState.starredState.queue?.[1];
  if (
    !nextId ||
    appState.clipBlobCache.has(nextId) ||
    appState.starredPrefetchInFlightId === nextId
  ) {
    return;
  }
  appState.starredPrefetchInFlightId = nextId;
  driveClient
    .downloadTrackBlob(nextId)
    .then((blob) => {
      appState.clipBlobCache.set(nextId, blob);
      if (!appState.clipUrlCache.has(nextId)) {
        appState.clipUrlCache.set(nextId, URL.createObjectURL(blob));
      }
      ui.predecodeClipAudio(nextId, blob);
    })
    .catch(() => {
      // Prefetch errors are non-fatal; next playback downloads on demand.
    })
    .finally(() => {
      if (appState.starredPrefetchInFlightId === nextId) {
        appState.starredPrefetchInFlightId = null;
      }
    });
}

async function playCurrentStarredRoundClip() {
  if (!appState.starredState) {
    stopStarredRandomMode();
    renderCurrentUI();
    return false;
  }
  const targetId = appState.isReplayingStarredPrevious
    ? appState.starredPreviousClipId
    : appState.starredState.queue?.[0];
  const clip = targetId
    ? appState.recordings.find((item) => item.id === targetId && item.starred)
    : null;
  if (!clip) {
    stopStarredRandomMode();
    ui.stopClipPlayback();
    renderCurrentUI();
    return false;
  }

  renderCurrentUI();
  const ok = await loadAndPlayClip(clip, { loop: false });
  if (!ok) {
    stopStarredRandomMode();
    renderCurrentUI();
    return false;
  }
  prefetchNextStarredClip();
  return true;
}

async function handleToggleClipPlay(clip) {
  if (!clip?.id) return;
  if (ui.isClipPlaying(clip.id) && !appState.isStarredRandomPlaying) {
    ui.stopClipPlayback();
    return;
  }

  // Must run synchronously inside the tap gesture before any await.
  ui.prepareClipAudio();
  stopStarredRandomMode();

  if (!ui.isPaused()) {
    ui.pause();
  }

  await loadAndPlayClip(clip, { loop: true });
  renderCurrentUI();
}

async function handleToggleStarredRandomPlay() {
  await syncStarredStateWithRecordings();
  const starredClips = filterRecordings(appState.recordings, 'starred');
  if (starredClips.length === 0 || !appState.starredState?.queue?.length) {
    ui.showToast('별표 폴더에 저장된 문장이 없습니다.');
    return;
  }

  if (appState.isStarredRandomPlaying) {
    stopStarredRandomMode();
    ui.stopClipPlayback();
    renderCurrentUI();
    return;
  }

  // Must run synchronously inside the tap gesture before any await.
  ui.prepareClipAudio();

  if (!ui.isPaused()) {
    ui.pause();
  }

  appState.isStarredRandomPlaying = true;
  await playCurrentStarredRoundClip();
}

async function handleClipEnded(endedClipId) {
  if (!appState.isStarredRandomPlaying || !appState.starredState) return;

  // When replaying the previous starred sentence, do NOT increment count or advance queue.
  if (appState.isReplayingStarredPrevious) {
    appState.isReplayingStarredPrevious = false;
    renderCurrentUI();
    await playCurrentStarredRoundClip();
    return;
  }

  const res = finishTrack(appState.starredState, endedClipId, getStarredTrackEntries());
  if (!res.changed) return;

  appState.starredPreviousClipId = endedClipId;
  appState.starredState = res.state;
  await persistStarredState(appState.folderId);
  renderCurrentUI();

  if (res.setAdvanced) {
    ui.showToast(`별표 ROUND ${appState.starredState.set_number} 시작!`);
  }

  if (appState.starredState.queue?.[0]) {
    await playCurrentStarredRoundClip();
  } else {
    stopStarredRandomMode();
    ui.stopClipPlayback();
    renderCurrentUI();
  }
}

async function handleStarredNext() {
  if (!appState.starredState || appState.starredState.queue.length === 0) return;
  ui.prepareClipAudio();
  if (!ui.isPaused()) {
    ui.pause();
  }

  if (appState.isReplayingStarredPrevious) {
    appState.isReplayingStarredPrevious = false;
    appState.isStarredRandomPlaying = true;
    await playCurrentStarredRoundClip();
    return;
  }

  const res = skipTrack(appState.starredState);
  if (res.action === 'restart_current') {
    appState.isStarredRandomPlaying = true;
    await playCurrentStarredRoundClip();
    return;
  }
  if (!res.changed) return;

  appState.starredPreviousClipId = res.skippedTrackId;
  appState.starredState = res.state;
  await persistStarredState(appState.folderId);
  appState.isStarredRandomPlaying = true;
  await playCurrentStarredRoundClip();
}

async function handleStarredPrevious() {
  if (!appState.starredState || !appState.starredPreviousClipId) {
    ui.showToast('다시 들을 이전 별표 문장이 없습니다.');
    return;
  }
  const exists = appState.recordings.some(
    (item) => item.id === appState.starredPreviousClipId && item.starred
  );
  if (!exists) {
    appState.starredPreviousClipId = null;
    renderCurrentUI();
    ui.showToast('이전 별표 문장이 폴더에서 제거되어 다시 들을 수 없습니다.');
    return;
  }

  ui.prepareClipAudio();
  if (!ui.isPaused()) {
    ui.pause();
  }

  appState.isReplayingStarredPrevious = true;
  appState.isStarredRandomPlaying = true;
  await playCurrentStarredRoundClip();
}

async function handleStarredReset() {
  if (!appState.starredState) return;
  const res = resetHistory(appState.starredState, getStarredTrackEntries());
  appState.starredState = res.state;
  appState.starredPreviousClipId = null;
  stopStarredRandomMode();
  ui.stopClipPlayback();
  await persistStarredState(appState.folderId);
  renderCurrentUI();
  ui.showToast('별표 라운드를 ROUND 1로 초기화했습니다.');
}

async function handleToggleClipStar(clip) {
  if (!clip?.id || !appState.folderId) return;
  if (ui.starringClipIds.has(clip.id)) return;

  const token = authManager.getValidToken();
  if (!token) {
    ui.setReconnectVisible(true);
    ui.showToast('별표를 변경하려면 "Google 연결" 또는 "다시 연결"이 필요합니다.');
    return;
  }

  ui.setClipStarring(clip.id, true);
  try {
    const nextStarred = !clip.starred;
    let destFolderId;
    if (nextStarred) {
      destFolderId = await driveClient.ensureStarredRecordingsFolder(
        appState.folderId,
        appState.starredRecordingsFolderId
      );
      appState.starredRecordingsFolderId = destFolderId;
    } else {
      destFolderId = await driveClient.ensureRecordingsFolder(
        appState.folderId,
        appState.recordingsFolderId
      );
      appState.recordingsFolderId = destFolderId;
    }

    const sourceFolderId =
      clip.folderId ||
      (clip.starred ? appState.starredRecordingsFolderId : appState.recordingsFolderId) ||
      '';

    await driveClient.moveFileToFolder(clip.id, {
      addParentId: destFolderId,
      removeParentId: sourceFolderId,
    });

    appState.recordings = appState.recordings.map((item) =>
      item.id === clip.id ? { ...item, starred: nextStarred, folderId: destFolderId } : item
    );

    const syncRes = await syncStarredStateWithRecordings();
    const isReplayingRemoved =
      appState.isReplayingStarredPrevious && appState.starredPreviousClipId === clip.id;
    if (!nextStarred && isReplayingRemoved) {
      appState.starredPreviousClipId = null;
      appState.isReplayingStarredPrevious = false;
    }

    await persistRecordingsCache(appState.folderId);
    renderCurrentUI();

    if (!nextStarred && appState.isStarredRandomPlaying && (syncRes.currentTrackRemoved || isReplayingRemoved)) {
      if (appState.starredState?.queue?.[0]) {
        await playCurrentStarredRoundClip();
      } else {
        stopStarredRandomMode();
        ui.stopClipPlayback();
        renderCurrentUI();
      }
    } else if (!nextStarred && !appState.isStarredRandomPlaying && ui.activeClipId === clip.id) {
      ui.stopClipPlayback();
    }

    ui.showToast(
      nextStarred
        ? `별표 폴더(${STARRED_RECORDINGS_FOLDER_NAME})로 이동했습니다.`
        : '별표를 해제하고 기본 녹음 폴더로 이동했습니다.'
    );
  } catch (err) {
    if (err instanceof TokenExpiredError) {
      authManager.markExpired();
      ui.setConnected(false);
      ui.setReconnectVisible(true);
      ui.showToast('토큰이 만료되었습니다. "다시 연결" 후 별표를 변경해 주세요.');
      return;
    }
    ui.showToast(err?.message || '별표 폴더 이동에 실패했습니다.');
  } finally {
    ui.setClipStarring(clip.id, false);
  }
}

async function handleDeleteClip(clip) {
  if (!clip?.id) return;
  const token = authManager.getValidToken();
  if (!token) {
    ui.setReconnectVisible(true);
    ui.showToast('녹음을 삭제하려면 "Google 연결" 또는 "다시 연결"이 필요합니다.');
    return;
  }

  if (ui.isClipPlaying(clip.id) || ui.activeClipId === clip.id) {
    ui.stopClipPlayback();
  }

  try {
    await driveClient.trashFile(clip.id);
    const cachedUrl = appState.clipUrlCache.get(clip.id);
    if (cachedUrl) {
      try {
        URL.revokeObjectURL(cachedUrl);
      } catch {
        // Ignore.
      }
      appState.clipUrlCache.delete(clip.id);
    }
    appState.clipBlobCache.delete(clip.id);
    ui.clearClipAudioCache(clip.id);
    appState.recordings = appState.recordings.filter((item) => item.id !== clip.id);
    const syncRes = await syncStarredStateWithRecordings();
    const isReplayingDeleted =
      appState.isReplayingStarredPrevious && appState.starredPreviousClipId === clip.id;
    if (isReplayingDeleted) {
      appState.starredPreviousClipId = null;
      appState.isReplayingStarredPrevious = false;
    }
    await persistRecordingsCache(appState.folderId);
    renderCurrentUI();

    if (appState.isStarredRandomPlaying && (syncRes.currentTrackRemoved || isReplayingDeleted)) {
      if (appState.starredState?.queue?.[0]) {
        await playCurrentStarredRoundClip();
      } else {
        stopStarredRandomMode();
        ui.stopClipPlayback();
        renderCurrentUI();
      }
    }

    ui.showToast('구간 녹음을 삭제했습니다 (Drive 휴지통에서 복구 가능).');
  } catch (err) {
    if (err instanceof TokenExpiredError) {
      authManager.markExpired();
      ui.setConnected(false);
      ui.setReconnectVisible(true);
      ui.showToast('토큰이 만료되었습니다. "다시 연결" 후 삭제해 주세요.');
      return;
    }
    ui.showToast(err?.message || '녹음 삭제에 실패했습니다.');
  }
}

async function handleTrackEnded(endedTrackId) {
  clearPauseSaveTimer();
  clearPendingPositionBackup();
  if (!appState.state) return;

  // CRITICAL: If we were replaying the previous track, DO NOT run finishTrack.
  // Clear the flag and immediately play queue[0] from the beginning.
  if (appState.isReplayingPrevious) {
    appState.isReplayingPrevious = false;
    renderCurrentUI();
    const headId = appState.state.queue[0];
    if (headId) {
      await playTrackById(headId);
    }
    return;
  }

  const res = finishTrack(appState.state, endedTrackId, appState.latestMp3Files);
  if (!res.changed) return;

  appState.previousTrackId = endedTrackId;
  appState.state = res.state;
  renderCurrentUI();

  // Save to IndexedDB FIRST, then enqueue non-blocking background Drive upload.
  await syncCoordinator.commitLocalState(appState.folderId, appState.state, {
    folderName: appState.folderName,
  });

  if (res.setAdvanced) {
    ui.showToast(`SET ${appState.state.set_number} 시작!`);
  }

  const nextTrackId = appState.state.queue[0];
  if (nextTrackId) {
    await playTrackById(nextTrackId);
  } else {
    ui.stopAndClear();
    prefetcher.revokeAll();
  }
}

async function handleNext() {
  if (!appState.state || appState.state.queue.length === 0) return;

  if (appState.isReplayingPrevious) {
    appState.isReplayingPrevious = false;
    renderCurrentUI();
    await playTrackById(appState.state.queue[0]);
    return;
  }

  clearPauseSaveTimer();
  clearPendingPositionBackup();
  const res = skipTrack(appState.state);
  if (res.action === 'restart_current') {
    if (ui.hasLoadedTrack(appState.state.queue[0])) {
      ui.restartCurrentTrack();
    } else {
      await playTrackById(appState.state.queue[0]);
    }
    return;
  }

  if (!res.changed) return;

  appState.previousTrackId = res.skippedTrackId;
  appState.state = res.state;
  renderCurrentUI();

  await syncCoordinator.commitLocalState(appState.folderId, appState.state, {
    folderName: appState.folderName,
  });

  const nextId = appState.state.queue[0];
  if (nextId) {
    await playTrackById(nextId);
  }
}

async function handlePrevious() {
  if (!appState.state || !appState.previousTrackId) {
    ui.showToast('다시 들을 직전 곡이 없습니다.');
    return;
  }

  if (Array.isArray(appState.latestMp3Files)) {
    const exists = appState.latestMp3Files.some((f) => f.id === appState.previousTrackId);
    if (!exists) {
      ui.showToast('직전 곡이 폴더에서 제거되어 다시 들을 수 없습니다.');
      appState.previousTrackId = null;
      renderCurrentUI();
      return;
    }
  }

  // Flag ensures the upcoming `ended` event does NOT count as completing a track.
  appState.isReplayingPrevious = true;
  renderCurrentUI();
  await playTrackById(appState.previousTrackId);
}

async function handleConfirmReset() {
  if (!appState.state || !appState.folderId) return;

  clearPauseSaveTimer();
  clearPendingPositionBackup();
  const res = resetHistory(appState.state, appState.latestMp3Files);
  appState.previousTrackId = null;
  appState.isReplayingPrevious = false;
  appState.state = res.state;

  prefetcher.revokeAll();
  ui.stopAndClear();
  renderCurrentUI();

  await syncCoordinator.commitLocalState(appState.folderId, appState.state, {
    folderName: appState.folderName,
  });
  ui.showToast('재생 기록을 초기화했습니다.');
}

function handleBackupConflict(side) {
  const payload = appState.conflictPayload;
  if (!payload) return;
  const targetState = side === 'local' ? payload.localState : payload.remoteState;
  const backup = buildConflictBackup(targetState, side);
  triggerJsonDownload(backup.filename, backup.content);
  ui.showToast(`${side === 'local' ? '로컬' : '원격'} 기록을 JSON으로 백업했습니다.`);
}

async function handleResolveConflict(choice) {
  if (!appState.folderId || !appState.conflictPayload) return;
  try {
    const winning = await syncCoordinator.resolveConflict(appState.folderId, choice);
    appState.conflictPayload = null;
    appState.state = winning;
    appState.isReplayingPrevious = false;
    ui.hideConflictModal();

    if (Array.isArray(appState.latestMp3Files)) {
      const syncRes = syncFolderTracks(appState.state, appState.latestMp3Files);
      appState.state = syncRes.state;
      if (syncRes.changed) {
        await syncCoordinator.commitLocalState(appState.folderId, appState.state, {
          folderName: appState.folderName,
        });
      }
    }

    ui.stopAndClear();
    prefetcher.revokeAll();
    renderCurrentUI();
    prefetchNextTrack();
    ui.showToast(choice === 'local' ? '로컬 기록을 적용했습니다.' : '원격 기록을 적용했습니다.');
  } catch (err) {
    ui.showToast(err?.message || '충돌 해결에 실패했습니다.');
  }
}

async function handleRetryPermissionSync() {
  if (!appState.folderId) return;
  syncCoordinator.clearPermissionBlock(appState.folderId);
  await loadAndSyncFolder(appState.folderId, appState.folderName);
}

function handleSpeedChange(rate) {
  store.setMeta('playbackRate', rate).catch(() => {
    // Non-fatal: current session still applies the chosen speed.
  });
}

function handleThemeChange(theme) {
  try {
    localStorage.setItem('setshuffle_theme', theme);
  } catch {
    // Ignore storage quota or private browsing restrictions.
  }
  store.setMeta('theme', theme).catch(() => {
    // Non-fatal: active session and localStorage still keep the theme.
  });
}

async function bootstrap() {
  ui = new PlayerUIController({
    onConnect: handleConnect,
    onOpenFolderSheet: handleOpenFolderSheet,
    onPickNewFolder: handleSelectFolder,
    onSelectRecentFolder: handleSelectRecentFolder,
    onRemoveRecentFolder: handleRemoveRecentFolder,
    onRefreshFolder: handleRefreshFolder,
    onTogglePlayPause: handleTogglePlayPause,
    onAudioPlay: handleAudioPlay,
    onAudioPause: handleAudioPause,
    onRecordLoop: handleRecordLoop,
    onToggleClipPlay: handleToggleClipPlay,
    onToggleClipStar: handleToggleClipStar,
    onDeleteClip: handleDeleteClip,
    onClipEnded: handleClipEnded,
    onToggleStarredRandomPlay: handleToggleStarredRandomPlay,
    onStarredNext: handleStarredNext,
    onStarredPrevious: handleStarredPrevious,
    onStarredReset: handleStarredReset,
    onTrackEnded: handleTrackEnded,
    onNext: handleNext,
    onPrevious: handlePrevious,
    onConfirmReset: handleConfirmReset,
    onBackupConflict: handleBackupConflict,
    onResolveConflict: handleResolveConflict,
    onRetryPermissionSync: handleRetryPermissionSync,
    onSpeedChange: handleSpeedChange,
    onThemeChange: handleThemeChange,
  });

  ui.setConfigReady(isConfigReady(CONFIG));
  ui.setConnected(false);

  // Restore saved theme, playback speed, and last folder progress from IndexedDB immediately.
  try {
    let savedLocalTheme = null;
    try {
      savedLocalTheme = localStorage.getItem('setshuffle_theme');
    } catch {
      savedLocalTheme = null;
    }
    const savedDbTheme = await store.getMeta('theme');
    if (savedLocalTheme === 'dark' || savedLocalTheme === 'light') {
      ui.setTheme(savedLocalTheme);
    } else if (savedDbTheme === 'dark' || savedDbTheme === 'light') {
      ui.setTheme(savedDbTheme);
      try {
        localStorage.setItem('setshuffle_theme', savedDbTheme);
      } catch {
        // Ignore storage restrictions.
      }
    } else {
      ui.setTheme(ui.theme);
    }

    const savedRate = await store.getMeta('playbackRate');
    ui.setPlaybackRate(savedRate !== null ? savedRate : 1);

    const lastFolderId = await store.getMeta('lastFolderId');
    if (lastFolderId) {
      const record = await store.getFolderRecord(lastFolderId);
      if (record?.state) {
        let restoredState = record.state;
        let restoredPending = Boolean(record.pendingSync);

        // Apply synchronous pagehide position backup if newer than IndexedDB snapshot.
        try {
          const rawBackup = localStorage.getItem(PENDING_POSITION_STORAGE_KEY);
          if (rawBackup) {
            const parsed = JSON.parse(rawBackup);
            if (
              parsed?.folderId === lastFolderId &&
              parsed?.state &&
              Number.isInteger(parsed.state.revision) &&
              parsed.state.revision > restoredState.revision
            ) {
              restoredState = parsed.state;
              restoredPending = true;
              await store.saveFolderRecord({
                ...record,
                state: restoredState,
                pendingSync: true,
                updatedAt: Date.now(),
              });
            }
            localStorage.removeItem(PENDING_POSITION_STORAGE_KEY);
          }
        } catch {
          // Ignore malformed or inaccessible localStorage backup.
        }

        appState.folderId = record.folderId;
        appState.folderName = record.folderName || record.folderId;
        appState.fileId = record.fileId || null;
        appState.state = restoredState;

        try {
          const cachedRecs = await store.getMeta(recordingsCacheKey(lastFolderId));
          if (cachedRecs && Array.isArray(cachedRecs.recordings)) {
            appState.recordings = cachedRecs.recordings;
          }
          if (cachedRecs?.recordingsFolderId) {
            appState.recordingsFolderId = cachedRecs.recordingsFolderId;
          }
          if (cachedRecs?.starredRecordingsFolderId) {
            appState.starredRecordingsFolderId = cachedRecs.starredRecordingsFolderId;
          }
          const savedStarredState = await store.getMeta(starredStateCacheKey(lastFolderId));
          appState.starredState = savedStarredState || null;
          await syncStarredStateWithRecordings({ persist: false });
        } catch {
          // Ignore cache read error.
        }

        ui.setSyncStatus(
          restoredPending ? 'pending' : 'idle',
          restoredPending ? '재연결 후 업로드 대기' : '복원됨'
        );
        ui.setReconnectVisible(true);
      }
    }
  } catch {
    ui.showToast('기기 저장소(IndexedDB)를 불러오지 못했습니다.');
  }

  renderCurrentUI();

  window.addEventListener('online', () => {
    if (appState.folderId) {
      syncCoordinator.handleOnline(appState.folderId);
    }
  });

  window.addEventListener('offline', () => {
    ui.setSyncStatus('offline', '오프라인 (기기에 저장됨)');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      savePlaybackPosition({ reason: 'hidden', useKeepalive: true }).catch(() => {});
    }
  });

  window.addEventListener('pagehide', () => {
    savePlaybackPosition({ reason: 'pagehide', useKeepalive: true }).catch(() => {});
    prefetcher.revokeAll();
    revokeClipUrls();
  });

  window.addEventListener('beforeunload', () => {
    savePlaybackPosition({ reason: 'beforeunload', useKeepalive: true }).catch(() => {});
    prefetcher.revokeAll();
    revokeClipUrls();
  });
}

bootstrap();
