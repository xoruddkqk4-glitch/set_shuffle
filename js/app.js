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
  createInitialState,
  finishTrack,
  resetHistory,
  skipTrack,
  syncFolderTracks,
} from './state.js';
import { buildConflictBackup, IndexedDbStore, SyncCoordinator } from './storage.js';
import { PlayerUIController, TrackPrefetcher, triggerJsonDownload } from './player.js';

const appState = {
  folderId: null,
  folderName: '',
  fileId: null,
  state: null,
  latestMp3Files: null,
  previousTrackId: null,
  isReplayingPrevious: false,
  conflictPayload: null,
};

const authManager = new AuthManager();
let authInitialized = false;

const driveClient = new DriveClient({
  getAccessToken: () => authManager.getValidToken(),
  historyFilename: CONFIG.HISTORY_FILENAME,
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

function renderCurrentUI() {
  const prevName =
    appState.previousTrackId && appState.state?.tracks?.[appState.previousTrackId]?.name
      ? appState.state.tracks[appState.previousTrackId].name
      : '';

  ui.renderState({
    folderName: appState.folderName,
    state: appState.state,
    isReplayingPrevious: appState.isReplayingPrevious,
    previousTrackName: prevName,
    hasPrevious: Boolean(appState.previousTrackId),
    hasToken: Boolean(authManager.getValidToken()),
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

async function playTrackById(trackId) {
  if (!trackId) return;
  const token = authManager.getValidToken();
  if (!token) {
    ui.setReconnectVisible(true);
    ui.showToast('Google 연결이 필요합니다. "Google 연결" 또는 "다시 연결" 버튼을 눌러 주세요.');
    return;
  }

  ui.setLoading(true, '음원을 불러오는 중...');
  try {
    const blobUrl = await prefetcher.acquireTrackUrl(trackId);
    renderCurrentUI();
    await ui.loadAndPlay(trackId, blobUrl);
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

  const { mp3Files, historyFiles } = snapshot;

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
    prefetcher.revokeAll();
    ui.stopAndClear();
    appState.previousTrackId = null;
    appState.isReplayingPrevious = false;
  }

  appState.folderId = folderId;
  appState.folderName = folderName || localRecord?.folderName || folderId;
  appState.latestMp3Files = mp3Files;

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
      return;
    }
    ui.stopAndClear();
  }

  prefetchNextTrack();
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
      prefetcher.revokeAll();
      ui.stopAndClear();
      appState.folderId = null;
      appState.folderName = '';
      appState.fileId = null;
      appState.state = null;
      appState.latestMp3Files = null;
      appState.previousTrackId = null;
      appState.isReplayingPrevious = false;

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

  // First play MUST be initiated by user button click.
  if (ui.hasLoadedTrack(targetTrackId)) {
    try {
      await ui.resume();
    } catch {
      await playTrackById(targetTrackId);
    }
    return;
  }

  await playTrackById(targetTrackId);
}

async function handleTrackEnded(endedTrackId) {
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
        appState.folderId = record.folderId;
        appState.folderName = record.folderName || record.folderId;
        appState.fileId = record.fileId || null;
        appState.state = record.state;
        ui.setSyncStatus(
          record.pendingSync ? 'pending' : 'idle',
          record.pendingSync ? '재연결 후 업로드 대기' : '복원됨'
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

  window.addEventListener('beforeunload', () => {
    prefetcher.revokeAll();
  });
}

bootstrap();
