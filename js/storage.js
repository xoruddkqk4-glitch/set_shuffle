import { areStatesEqual, cloneState } from './state.js';
import {
  DriveFilePermissionError,
  HistoryCorruptedError,
  TokenExpiredError,
} from './drive.js';

const RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 60000];

function cloneRecordValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

/**
 * Browser IndexedDB persistence wrapper.
 * Stores folder progress snapshots and app metadata (NEVER OAuth access tokens).
 */
export class IndexedDbStore {
  constructor(dbName = 'setshuffle_db', dbVersion = 1) {
    this.dbName = dbName;
    this.dbVersion = dbVersion;
    this._dbPromise = null;
  }

  _open() {
    if (this._dbPromise) return this._dbPromise;
    this._dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, this.dbVersion);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('folders')) {
          db.createObjectStore('folders', { keyPath: 'folderId' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB 열기에 실패했습니다.'));
    });
    return this._dbPromise;
  }

  async _runTx(storeName, mode, operation) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let req;
      try {
        req = operation(store);
      } catch (err) {
        reject(err);
        return;
      }
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB 작업에 실패했습니다.'));
    });
  }

  async getFolderRecord(folderId) {
    const result = await this._runTx('folders', 'readonly', (s) => s.get(folderId));
    return result || null;
  }

  async saveFolderRecord(record) {
    await this._runTx('folders', 'readwrite', (s) => s.put(record));
    return record;
  }

  async deleteFolderRecord(folderId) {
    await this._runTx('folders', 'readwrite', (s) => s.delete(folderId));
  }

  async listFolderRecords() {
    const records = await this._runTx('folders', 'readonly', (s) => s.getAll());
    if (!Array.isArray(records)) return [];
    return records.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async getMeta(key) {
    const entry = await this._runTx('meta', 'readonly', (s) => s.get(key));
    return entry ? entry.value : null;
  }

  async setMeta(key, value) {
    await this._runTx('meta', 'readwrite', (s) => s.put({ key, value }));
  }
}

/**
 * In-memory store implementing the same async interface as IndexedDbStore.
 * Deep-clones values to mimic structured clone persistence semantics in tests.
 */
export class MemoryStore {
  constructor() {
    this.folders = new Map();
    this.meta = new Map();
  }

  async getFolderRecord(folderId) {
    const record = this.folders.get(folderId);
    return record ? cloneRecordValue(record) : null;
  }

  async saveFolderRecord(record) {
    const cloned = cloneRecordValue(record);
    this.folders.set(record.folderId, cloned);
    return cloneRecordValue(cloned);
  }

  async deleteFolderRecord(folderId) {
    this.folders.delete(folderId);
  }

  async listFolderRecords() {
    return Array.from(this.folders.values())
      .map((record) => cloneRecordValue(record))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async getMeta(key) {
    return this.meta.has(key) ? cloneRecordValue(this.meta.get(key)) : null;
  }

  async setMeta(key, value) {
    this.meta.set(key, cloneRecordValue(value));
  }
}

function formatTimestamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/**
 * Builds a downloadable JSON backup payload for the unselected side during revision conflict.
 * @param {object} state
 * @param {'local' | 'remote' | string} sideLabel
 * @param {Date} [now]
 */
export function buildConflictBackup(state, sideLabel, now = new Date()) {
  const safeSide = sideLabel === 'local' ? 'local' : 'remote';
  const rev = Number.isInteger(state?.revision) ? state.revision : 0;
  return {
    filename: `play_history_backup_${safeSide}_rev${rev}_${formatTimestamp(now)}.json`,
    content: JSON.stringify(state, null, 2),
  };
}

/**
 * Coordinates IndexedDB-first local saves and strictly serial non-blocking Drive uploads
 * with optimistic revision conflict detection, retry backoff, and token expiration handling.
 */
export class SyncCoordinator {
  constructor({
    store,
    driveClient,
    onStatusChange = () => {},
    onConflict = () => {},
    onTokenExpired = () => {},
    onPermissionError = () => {},
    isOnlineFn = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    scheduleRetryFn = (fn, delayMs) => setTimeout(fn, delayMs),
    clearRetryFn = (id) => clearTimeout(id),
  }) {
    this.store = store;
    this.driveClient = driveClient;
    this.onStatusChange = onStatusChange;
    this.onConflict = onConflict;
    this.onTokenExpired = onTokenExpired;
    this.onPermissionError = onPermissionError;
    this.isOnlineFn = isOnlineFn;
    this.scheduleRetryFn = scheduleRetryFn;
    this.clearRetryFn = clearRetryFn;

    this.status = 'idle';
    this.retryAttempt = 0;
    this.retryTimer = null;
    this.activeConflict = null;
    this.blockedPermissionFolder = null;
    this.tokenExpiredFolder = null;
    this._inFlightPromise = null;
    this._queuedFolderId = null;
  }

  _setStatus(status, detail = '') {
    this.status = status;
    this.onStatusChange(status, detail);
  }

  _cancelRetry() {
    if (this.retryTimer !== null && this.retryTimer !== undefined) {
      this.clearRetryFn(this.retryTimer);
      this.retryTimer = null;
    }
  }

  async saveSyncedRecord({ folderId, folderName, fileId, state }) {
    this._cancelRetry();
    this.retryAttempt = 0;
    this.activeConflict = null;
    this.blockedPermissionFolder = null;
    this.tokenExpiredFolder = null;

    const record = {
      folderId,
      folderName: folderName || folderId,
      fileId: fileId || null,
      state: cloneState(state),
      lastSyncedRevision: state.revision,
      pendingSync: false,
      lastError: null,
      updatedAt: Date.now(),
    };
    await this.store.saveFolderRecord(record);
    await this.store.setMeta('lastFolderId', folderId);
    this._setStatus('synced', '동기화 완료');
    return record;
  }

  /**
   * Saves state to IndexedDB first (awaited), then triggers background serial upload
   * WITHOUT awaiting network I/O so audio playback never stalls.
   * @param {string} folderId
   * @param {object} nextState
   * @param {{ folderName?: string, fileId?: string | null }} [extra]
   */
  async commitLocalState(folderId, nextState, extra = {}) {
    const existing = await this.store.getFolderRecord(folderId);
    const record = {
      folderId,
      folderName: extra.folderName ?? existing?.folderName ?? folderId,
      fileId: extra.fileId !== undefined ? extra.fileId : existing?.fileId ?? null,
      state: cloneState(nextState),
      lastSyncedRevision: existing ? existing.lastSyncedRevision : null,
      pendingSync: true,
      lastError: null,
      updatedAt: Date.now(),
    };

    await this.store.saveFolderRecord(record);
    await this.store.setMeta('lastFolderId', folderId);

    if (this.activeConflict?.folderId === folderId) {
      this._setStatus('conflict', '다른 기기 변경과 충돌');
      return record;
    }
    if (this.blockedPermissionFolder === folderId) {
      this._setStatus('permission_error', 'play_history.json 권한 오류');
      return record;
    }
    if (this.tokenExpiredFolder === folderId) {
      this._setStatus('token_expired', '다시 연결 필요');
      return record;
    }

    this._setStatus('pending', '저장 대기 중');
    this._kickFlush(folderId);
    return record;
  }

  _kickFlush(folderId) {
    this._queuedFolderId = folderId;
    if (!this._inFlightPromise) {
      this.flush(folderId).catch(() => {
        // Errors are handled inside flush() via status callbacks.
      });
    }
  }

  /**
   * Flushes pending local state to Google Drive strictly one request at a time.
   * If newer local states arrive while an upload is running, loops after completion.
   * @param {string} folderId
   */
  flush(folderId) {
    if (this._inFlightPromise) {
      this._queuedFolderId = folderId;
      return this._inFlightPromise;
    }

    this._inFlightPromise = this._runFlushLoop(folderId).finally(() => {
      this._inFlightPromise = null;
      const queued = this._queuedFolderId;
      this._queuedFolderId = null;
      if (
        queued &&
        this.activeConflict?.folderId !== queued &&
        this.blockedPermissionFolder !== queued &&
        this.tokenExpiredFolder !== queued &&
        this.isOnlineFn()
      ) {
        this.store.getFolderRecord(queued).then((rec) => {
          if (rec?.pendingSync && !this._inFlightPromise && !this.retryTimer) {
            this._kickFlush(queued);
          }
        }).catch(() => {});
      }
    });

    return this._inFlightPromise;
  }

  async _runFlushLoop(folderId) {
    this._cancelRetry();

    if (this.activeConflict?.folderId === folderId) {
      this._setStatus('conflict', '다른 기기 변경과 충돌');
      return;
    }
    if (this.blockedPermissionFolder === folderId) {
      this._setStatus('permission_error', 'play_history.json 권한 오류');
      return;
    }
    if (this.tokenExpiredFolder === folderId) {
      this._setStatus('token_expired', '다시 연결 필요');
      return;
    }
    if (!this.isOnlineFn()) {
      this._setStatus('offline', '오프라인 (기기에 저장됨)');
      return;
    }

    while (true) {
      const record = await this.store.getFolderRecord(folderId);
      if (!record || !record.pendingSync) {
        if (record && !record.pendingSync) {
          this._setStatus('synced', '동기화 완료');
        }
        return;
      }

      if (!this.isOnlineFn()) {
        this._setStatus('offline', '오프라인 (기기에 저장됨)');
        return;
      }

      const stateToUpload = cloneState(record.state);
      this._setStatus('syncing', 'Drive 업로드 중...');

      try {
        let activeFileId = record.fileId;

        if (activeFileId) {
          // Optimistic concurrency check: compare remote revision against lastSyncedRevision.
          const remoteState = await this.driveClient.downloadHistoryJson(activeFileId, folderId);
          if (
            record.lastSyncedRevision !== null &&
            remoteState.revision !== record.lastSyncedRevision
          ) {
            if (!areStatesEqual(stateToUpload, remoteState)) {
              this.activeConflict = {
                folderId,
                fileId: activeFileId,
                localState: stateToUpload,
                remoteState,
              };
              this._setStatus('conflict', '다른 기기 변경과 충돌');
              this.onConflict(this.activeConflict);
              return;
            }
            // Identical state already reached Drive (e.g., via pagehide keepalive PATCH); skip redundant upload.
          } else {
            await this.driveClient.updateHistoryFile(activeFileId, stateToUpload);
          }
        } else {
          const created = await this.driveClient.createHistoryFile(folderId, stateToUpload);
          activeFileId = created?.id || null;
        }

        // Upload succeeded. Re-read store in case newer state was committed during upload.
        this.retryAttempt = 0;
        const latest = await this.store.getFolderRecord(folderId);
        const stillSameRev = !latest || latest.state.revision === stateToUpload.revision;
        const updatedRecord = {
          ...(latest || record),
          fileId: activeFileId,
          lastSyncedRevision: stateToUpload.revision,
          pendingSync: !stillSameRev,
          lastError: null,
          updatedAt: Date.now(),
        };
        await this.store.saveFolderRecord(updatedRecord);

        if (stillSameRev) {
          this._setStatus('synced', '동기화 완료');
          return;
        }
        // Newer local state exists; continue loop serially.
      } catch (err) {
        const latest = await this.store.getFolderRecord(folderId);
        if (latest) {
          await this.store.saveFolderRecord({
            ...latest,
            pendingSync: true,
            lastError: err?.message || '동기화 오류',
            updatedAt: Date.now(),
          });
        }

        if (err instanceof TokenExpiredError) {
          this.tokenExpiredFolder = folderId;
          this._setStatus('token_expired', '다시 연결 필요');
          this.onTokenExpired(err);
          return;
        }

        if (err instanceof DriveFilePermissionError) {
          this.blockedPermissionFolder = folderId;
          this._setStatus('permission_error', 'play_history.json 권한 오류');
          this.onPermissionError(err);
          return;
        }

        if (err instanceof HistoryCorruptedError) {
          this._setStatus('retrying', '원격 기록 파일 손상 감지');
          this.onPermissionError(err);
          return;
        }

        const delayMs =
          RETRY_DELAYS_MS[Math.min(this.retryAttempt, RETRY_DELAYS_MS.length - 1)];
        this.retryAttempt += 1;
        this._setStatus('retrying', `업로드 실패 · ${Math.round(delayMs / 1000)}초 후 재시도`);
        this.retryTimer = this.scheduleRetryFn(() => {
          this.retryTimer = null;
          this.flush(folderId).catch(() => {});
        }, delayMs);
        return;
      }
    }
  }

  /**
   * Manually enters conflict state (e.g., detected during initial folder load).
   * @param {{ folderId: string, fileId: string, localState: object, remoteState: object }} payload
   */
  setConflict(payload) {
    this._cancelRetry();
    this.activeConflict = payload;
    this._setStatus('conflict', '다른 기기 변경과 충돌');
    this.onConflict(payload);
  }

  /**
   * Resolves the active revision conflict using the user's explicit choice.
   * @param {string} folderId
   * @param {'local' | 'remote'} choice
   * @returns {Promise<object>} The winning state.
   */
  async resolveConflict(folderId, choice) {
    if (!this.activeConflict || this.activeConflict.folderId !== folderId) {
      throw new Error('해결할 충돌 항목이 없습니다.');
    }

    const { fileId, localState, remoteState } = this.activeConflict;
    const existing = await this.store.getFolderRecord(folderId);
    this.activeConflict = null;
    this.retryAttempt = 0;

    if (choice === 'remote') {
      const winningState = cloneState(remoteState);
      await this.store.saveFolderRecord({
        folderId,
        folderName: existing?.folderName ?? folderId,
        fileId,
        state: winningState,
        lastSyncedRevision: winningState.revision,
        pendingSync: false,
        lastError: null,
        updatedAt: Date.now(),
      });
      this._setStatus('synced', '원격 기록 적용됨');
      return winningState;
    }

    if (choice === 'local') {
      const winningState = cloneState(localState);
      winningState.revision = Math.max(localState.revision, remoteState.revision) + 1;
      await this.store.saveFolderRecord({
        folderId,
        folderName: existing?.folderName ?? folderId,
        fileId,
        state: winningState,
        lastSyncedRevision: remoteState.revision,
        pendingSync: true,
        lastError: null,
        updatedAt: Date.now(),
      });
      this._setStatus('pending', '로컬 기록 업로드 대기 중');
      await this.flush(folderId);
      return winningState;
    }

    throw new Error(`지원하지 않는 충돌 선택입니다: ${choice}`);
  }

  clearPermissionBlock(folderId) {
    if (!folderId || this.blockedPermissionFolder === folderId) {
      this.blockedPermissionFolder = null;
    }
  }

  async resumeAfterReconnect(folderId) {
    this._cancelRetry();
    this.retryAttempt = 0;
    if (!folderId || this.tokenExpiredFolder === folderId) {
      this.tokenExpiredFolder = null;
    }
    const record = await this.store.getFolderRecord(folderId);
    if (record?.pendingSync) {
      await this.flush(folderId);
    }
  }

  async handleOnline(folderId) {
    this._cancelRetry();
    this.retryAttempt = 0;
    if (!folderId) return;
    const record = await this.store.getFolderRecord(folderId);
    if (record?.pendingSync) {
      await this.flush(folderId);
    } else if (record) {
      this._setStatus('synced', '동기화 완료');
    }
  }
}
