import { validateHistoryData } from './state.js';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

export class TokenExpiredError extends Error {
  constructor(message = '액세스 토큰이 만료되었거나 연결되지 않았습니다.') {
    super(message);
    this.name = 'TokenExpiredError';
    this.status = 401;
  }
}

export class DriveFilePermissionError extends Error {
  constructor(
    message = '기존 play_history.json 파일에 대한 쓰기 권한(drive.file)이 없습니다.',
    status = 403
  ) {
    super(message);
    this.name = 'DriveFilePermissionError';
    this.status = status;
  }
}

export class HistoryCorruptedError extends Error {
  constructor(message = 'play_history.json 파일이 손상되었거나 형식이 올바르지 않습니다.') {
    super(message);
    this.name = 'HistoryCorruptedError';
  }
}

export class MultipleHistoryFilesError extends Error {
  constructor(files = []) {
    super(`폴더 안에 play_history.json 파일이 ${files.length}개 존재합니다.`);
    this.name = 'MultipleHistoryFilesError';
    this.files = files;
  }
}

export class RetryableDriveError extends Error {
  constructor(message = '일시적인 네트워크 또는 Google Drive 오류가 발생했습니다.', status = 0) {
    super(message);
    this.name = 'RetryableDriveError';
    this.status = status;
  }
}

export class DriveApiError extends Error {
  constructor(message = 'Google Drive API 요청에 실패했습니다.', status = 0) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}

/**
 * Separates direct folder children into MP3 audio entries, history JSON entries,
 * and optional recordings / starred recordings subfolder IDs. Excludes subfolders
 * and Drive shortcuts from MP3 listings.
 * @param {Array<{ id: string, name: string, mimeType?: string }>} files
 * @param {string} [historyFilename]
 * @param {string} [recordingsFolderName]
 * @param {string} [starredRecordingsFolderName]
 */
export function classifyFolderEntries(
  files,
  historyFilename = 'play_history.json',
  recordingsFolderName = 'setshuffle_recordings',
  starredRecordingsFolderName = 'setshuffle_starred_recordings'
) {
  const mp3Files = [];
  const historyFiles = [];
  let recordingsFolderId = null;
  let starredRecordingsFolderId = null;

  if (!Array.isArray(files)) {
    return { mp3Files, historyFiles, recordingsFolderId, starredRecordingsFolderId };
  }

  for (const file of files) {
    if (!file || typeof file.id !== 'string' || typeof file.name !== 'string') continue;
    const mimeType = typeof file.mimeType === 'string' ? file.mimeType : '';
    if (mimeType === FOLDER_MIME) {
      if (file.name === recordingsFolderName && !recordingsFolderId) {
        recordingsFolderId = file.id;
      } else if (file.name === starredRecordingsFolderName && !starredRecordingsFolderId) {
        starredRecordingsFolderId = file.id;
      }
      continue;
    }
    if (mimeType === SHORTCUT_MIME) continue;

    if (file.name === historyFilename) {
      historyFiles.push({ id: file.id, name: file.name, mimeType });
      continue;
    }

    const lowerName = file.name.toLowerCase();
    const isMp3 =
      lowerName.endsWith('.mp3') || mimeType === 'audio/mpeg' || mimeType === 'audio/mp3';
    if (isMp3) {
      mp3Files.push({ id: file.id, name: file.name, mimeType });
    }
  }

  return { mp3Files, historyFiles, recordingsFolderId, starredRecordingsFolderId };
}

function escapeDriveQueryValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function waitForGlobal(predicate, timeoutMs = 10000, intervalMs = 100) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error('Google API 스크립트를 불러오지 못했습니다. 네트워크를 확인해 주세요.'));
        return;
      }
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function buildMultipartBody(metadata, jsonBody, boundary) {
  return (
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${jsonBody}\r\n` +
    `--${boundary}--`
  );
}

/**
 * Manages Google Identity Services (GIS) OAuth 2.0 access tokens strictly in memory.
 * Never persists tokens to localStorage, sessionStorage, or IndexedDB.
 */
export class AuthManager {
  constructor() {
    this.tokenClient = null;
    this.accessToken = null;
    this.expiresAt = 0;
    this.scopes = [];
    this._pendingResolve = null;
    this._pendingReject = null;
  }

  async init(clientId, scopes) {
    this.scopes = Array.isArray(scopes) ? [...scopes] : [];
    await waitForGlobal(() => Boolean(globalThis.google?.accounts?.oauth2?.initTokenClient));

    this.tokenClient = globalThis.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: this.scopes.join(' '),
      callback: (response) => this._handleTokenResponse(response),
      error_callback: (err) => this._handleNonOAuthError(err),
    });
  }

  _handleTokenResponse(response) {
    const resolve = this._pendingResolve;
    const reject = this._pendingReject;
    this._pendingResolve = null;
    this._pendingReject = null;

    if (!response || response.error) {
      const code = response?.error || 'unknown_error';
      const detail = response?.error_description || '';
      reject?.(
        new Error(
          code === 'access_denied'
            ? 'Google Drive 권한 승인이 취소되었습니다.'
            : `Google 인증 오류(${code})${detail ? `: ${detail}` : ''}`
        )
      );
      return;
    }

    const oauth2 = globalThis.google?.accounts?.oauth2;
    if (oauth2?.hasGrantedAllScopes && this.scopes.length > 0) {
      const grantedAll = oauth2.hasGrantedAllScopes(response, ...this.scopes);
      if (!grantedAll) {
        this.markExpired();
        reject?.(
          new Error(
            '음원 읽기(drive.readonly)와 기록 저장(drive.file) 권한을 모두 허용해야 합니다.'
          )
        );
        return;
      }
    }

    const expiresInSec = Number(response.expires_in) || 3600;
    this.accessToken = response.access_token;
    this.expiresAt = Date.now() + expiresInSec * 1000;
    resolve?.({ accessToken: this.accessToken, expiresIn: expiresInSec });
  }

  _handleNonOAuthError(err) {
    const reject = this._pendingReject;
    this._pendingResolve = null;
    this._pendingReject = null;

    if (err?.type === 'popup_failed_to_open') {
      reject?.(new Error('로그인 팝업이 차단되었습니다. 브라우저 팝업 차단을 해제하고 다시 시도해 주세요.'));
      return;
    }
    if (err?.type === 'popup_closed') {
      reject?.(new Error('Google 로그인 창이 닫혀 연결이 취소되었습니다.'));
      return;
    }
    reject?.(new Error('Google 인증 팝업을 처리하는 중 오류가 발생했습니다.'));
  }

  /**
   * Must be invoked directly from a user gesture (click handler).
   * @param {{ prompt?: string }} [options]
   */
  requestAccessToken({ prompt = '' } = {}) {
    if (!this.tokenClient) {
      return Promise.reject(new Error('Google 인증 클라이언트가 아직 초기화되지 않았습니다.'));
    }
    if (this._pendingReject) {
      this._pendingReject(new Error('이전 로그인 요청이 새 요청으로 대체되었습니다.'));
      this._pendingResolve = null;
      this._pendingReject = null;
    }
    return new Promise((resolve, reject) => {
      this._pendingResolve = resolve;
      this._pendingReject = reject;
      this.tokenClient.requestAccessToken({ prompt });
    });
  }

  getValidToken() {
    if (!this.accessToken) return null;
    if (Date.now() >= this.expiresAt - 30_000) {
      this.markExpired();
      return null;
    }
    return this.accessToken;
  }

  markExpired() {
    this.accessToken = null;
    this.expiresAt = 0;
  }
}

/**
 * Opens the Google Picker dialog configured for folder selection under `drive.file`.
 * `appId` (numeric Google Cloud Project Number) is REQUIRED so subsequent
 * `files.create` calls into the selected folder succeed under `drive.file`.
 *
 * @param {{ accessToken: string, apiKey: string, appId: string }} options
 * @returns {Promise<{ id: string, name: string } | null>}
 */
export async function openFolderPicker({ accessToken, apiKey, appId }) {
  if (!accessToken) {
    throw new TokenExpiredError();
  }
  if (!appId) {
    throw new Error('Google Cloud 프로젝트 번호(APP_ID)를 확인할 수 없습니다. js/config.js를 확인해 주세요.');
  }

  await waitForGlobal(() => Boolean(globalThis.gapi?.load));
  await new Promise((resolve, reject) => {
    globalThis.gapi.load('picker', {
      callback: () => resolve(),
      onerror: () => reject(new Error('Google Picker API를 불러오지 못했습니다.')),
      timeout: 10000,
      ontimeout: () => reject(new Error('Google Picker API 로드가 시간 초과되었습니다.')),
    });
  });

  return new Promise((resolve) => {
    const pickerApi = globalThis.google.picker;
    // Primary view: My Drive root hierarchy (much easier to browse on mobile).
    const myDriveView = new pickerApi.DocsView(pickerApi.ViewId.FOLDERS)
      .setParent('root')
      .setOwnedByMe(true)
      .setIncludeFolders(true)
      .setSelectFolderEnabled(true)
      .setMode(pickerApi.DocsViewMode.LIST);

    // Secondary view: all accessible folders (including shared folders).
    const allFoldersView = new pickerApi.DocsView(pickerApi.ViewId.FOLDERS)
      .setIncludeFolders(true)
      .setSelectFolderEnabled(true)
      .setMode(pickerApi.DocsViewMode.LIST);

    const picker = new pickerApi.PickerBuilder()
      .setAppId(appId)
      .setDeveloperKey(apiKey)
      .setOAuthToken(accessToken)
      .setOrigin(window.location.origin)
      .addView(myDriveView)
      .addView(allFoldersView)
      .setCallback((data) => {
        const action = data?.[pickerApi.Response.ACTION];
        if (action === pickerApi.Action.PICKED) {
          const doc = data?.[pickerApi.Response.DOCUMENTS]?.[0];
          if (doc) {
            resolve({
              id: doc[pickerApi.Document.ID],
              name: doc[pickerApi.Document.NAME] || '선택된 폴더',
            });
            return;
          }
        }
        if (action === pickerApi.Action.CANCEL) {
          resolve(null);
        }
      })
      .build();

    picker.setVisible(true);
  });
}

/**
 * Minimal Google Drive API v3 REST client using Authorization Bearer headers.
 */
export class DriveClient {
  constructor({
    getAccessToken,
    fetchFn = globalThis.fetch.bind(globalThis),
    historyFilename = 'play_history.json',
    recordingsFolderName = 'setshuffle_recordings',
    starredRecordingsFolderName = 'setshuffle_starred_recordings',
  }) {
    this.getAccessToken = getAccessToken;
    this.fetchFn = fetchFn;
    this.historyFilename = historyFilename;
    this.recordingsFolderName = recordingsFolderName;
    this.starredRecordingsFolderName = starredRecordingsFolderName;
  }

  _requireToken() {
    const token = this.getAccessToken?.();
    if (!token) {
      throw new TokenExpiredError();
    }
    return token;
  }

  async _fetchWithHandling(url, options = {}, { permissionAsDriveFileError = false } = {}) {
    const token = this._requireToken();
    const headers = new Headers(options.headers || {});
    headers.set('Authorization', `Bearer ${token}`);

    let response;
    try {
      response = await this.fetchFn(url, { ...options, headers });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new RetryableDriveError(err?.message || '네트워크 연결에 실패했습니다.', 0);
    }

    if (response.ok) return response;

    if (response.status === 401) {
      throw new TokenExpiredError();
    }
    if (permissionAsDriveFileError && (response.status === 403 || response.status === 404)) {
      throw new DriveFilePermissionError(
        `play_history.json 쓰기 권한 오류(HTTP ${response.status}): 수동 업로드/복사된 파일은 drive.file 권한으로 수정할 수 없습니다.`,
        response.status
      );
    }
    if (response.status === 429 || response.status >= 500) {
      throw new RetryableDriveError(
        `Google Drive 일시적 오류(HTTP ${response.status})`,
        response.status
      );
    }

    let detail = '';
    try {
      const text = await response.text();
      if (text) detail = `: ${text.slice(0, 180)}`;
    } catch {
      // Ignore body read failures on error responses.
    }
    throw new DriveApiError(
      `Google Drive API 오류(HTTP ${response.status})${detail}`,
      response.status
    );
  }

  /**
   * Lists ALL non-trashed direct children of `folderId` by following every `nextPageToken`.
   * If any page fails, rejects immediately without returning partial data.
   * @param {string} folderId
   */
  async fetchFolderSnapshot(folderId) {
    const escapedId = escapeDriveQueryValue(folderId);
    const query = `'${escapedId}' in parents and trashed = false`;
    const allFiles = [];
    let pageToken = '';

    do {
      const params = new URLSearchParams({
        q: query,
        pageSize: '1000',
        fields: 'nextPageToken,files(id,name,mimeType)',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) {
        params.set('pageToken', pageToken);
      }

      const url = `https://www.googleapis.com/drive/v3/files?${params.toString()}`;
      const response = await this._fetchWithHandling(url, { method: 'GET' });
      const data = await response.json();

      if (!data || !Array.isArray(data.files)) {
        throw new RetryableDriveError('폴더 목록 응답 형식이 올바르지 않습니다.', response.status);
      }

      allFiles.push(...data.files);
      pageToken = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
    } while (pageToken);

    return classifyFolderEntries(
      allFiles,
      this.historyFilename,
      this.recordingsFolderName,
      this.starredRecordingsFolderName
    );
  }

  /**
   * Downloads and validates `play_history.json`.
   * Throws `HistoryCorruptedError` if JSON parsing or schema validation fails.
   * @param {string} fileId
   * @param {string} [expectedFolderId]
   */
  async downloadHistoryJson(fileId, expectedFolderId = null) {
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
    const response = await this._fetchWithHandling(
      url,
      { method: 'GET' },
      { permissionAsDriveFileError: true }
    );

    const rawText = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new HistoryCorruptedError('play_history.json의 JSON 구문이 손상되었습니다.');
    }

    const validation = validateHistoryData(parsed, expectedFolderId);
    if (!validation.valid) {
      throw new HistoryCorruptedError(`play_history.json 형식 오류: ${validation.reason}`);
    }

    return parsed;
  }

  /**
   * Creates a new `play_history.json` inside `folderId` via multipart upload.
   * @param {string} folderId
   * @param {object} state
   * @returns {Promise<{ id: string, name: string }>}
   */
  async createHistoryFile(folderId, state) {
    const boundary = `setshuffle_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const metadata = {
      name: this.historyFilename,
      mimeType: 'application/json',
      parents: [folderId],
    };
    const body = buildMultipartBody(metadata, JSON.stringify(state, null, 2), boundary);
    const url =
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name&supportsAllDrives=true';

    const response = await this._fetchWithHandling(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      },
      { permissionAsDriveFileError: true }
    );

    return response.json();
  }

  /**
   * Updates an existing app-owned `play_history.json` content via `uploadType=media`.
   * Throws `DriveFilePermissionError` on HTTP 403/404.
   * When `keepalive` is true and the serialized body fits under 60 KiB, sends with `fetch(..., { keepalive: true })`.
   * @param {string} fileId
   * @param {object} state
   * @param {{ keepalive?: boolean }} [options]
   */
  async updateHistoryFile(fileId, state, { keepalive = false } = {}) {
    const url = `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id&supportsAllDrives=true`;
    const body = JSON.stringify(state, null, 2);
    const fetchOptions = {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body,
    };
    if (keepalive) {
      const byteLength = new TextEncoder().encode(body).length;
      if (byteLength <= 60_000) {
        fetchOptions.keepalive = true;
      }
    }
    const response = await this._fetchWithHandling(
      url,
      fetchOptions,
      { permissionAsDriveFileError: true }
    );

    return response.json();
  }

  /**
   * Finds an existing subfolder by name directly inside `parentFolderId`.
   * @param {string} parentFolderId
   * @param {string} folderName
   * @returns {Promise<string | null>}
   */
  async findSubfolder(parentFolderId, folderName) {
    const escapedParent = escapeDriveQueryValue(parentFolderId);
    const escapedName = escapeDriveQueryValue(folderName);
    const query = `'${escapedParent}' in parents and name = '${escapedName}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
    const params = new URLSearchParams({
      q: query,
      pageSize: '10',
      fields: 'files(id,name)',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    const url = `https://www.googleapis.com/drive/v3/files?${params.toString()}`;
    const response = await this._fetchWithHandling(url, { method: 'GET' });
    const data = await response.json();
    return data?.files?.[0]?.id || null;
  }

  /**
   * Creates a subfolder with `folderName` directly inside `parentFolderId`.
   * @param {string} parentFolderId
   * @param {string} folderName
   * @returns {Promise<string>}
   */
  async createSubfolder(parentFolderId, folderName) {
    const url = 'https://www.googleapis.com/drive/v3/files?fields=id,name&supportsAllDrives=true';
    const response = await this._fetchWithHandling(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        name: folderName,
        mimeType: FOLDER_MIME,
        parents: [parentFolderId],
      }),
    });
    const created = await response.json();
    return created.id;
  }

  /**
   * Ensures a named subfolder exists inside `parentFolderId` and returns its ID.
   * @param {string} parentFolderId
   * @param {string} folderName
   * @param {string | null} [cachedId]
   * @returns {Promise<string>}
   */
  async ensureSubfolder(parentFolderId, folderName, cachedId = null) {
    if (cachedId) return cachedId;
    const found = await this.findSubfolder(parentFolderId, folderName);
    if (found) return found;
    return this.createSubfolder(parentFolderId, folderName);
  }

  /**
   * Finds an existing recordings subfolder directly inside `parentFolderId`.
   * @param {string} parentFolderId
   * @returns {Promise<string | null>}
   */
  async findRecordingsFolder(parentFolderId) {
    return this.findSubfolder(parentFolderId, this.recordingsFolderName);
  }

  /**
   * Creates the recordings subfolder directly inside `parentFolderId`.
   * @param {string} parentFolderId
   * @returns {Promise<string>}
   */
  async createRecordingsFolder(parentFolderId) {
    return this.createSubfolder(parentFolderId, this.recordingsFolderName);
  }

  /**
   * Ensures the recordings subfolder exists and returns its Drive file ID.
   * @param {string} parentFolderId
   * @param {string | null} [cachedId]
   * @returns {Promise<string>}
   */
  async ensureRecordingsFolder(parentFolderId, cachedId = null) {
    return this.ensureSubfolder(parentFolderId, this.recordingsFolderName, cachedId);
  }

  /**
   * Finds an existing starred recordings subfolder directly inside `parentFolderId`.
   * @param {string} parentFolderId
   * @returns {Promise<string | null>}
   */
  async findStarredRecordingsFolder(parentFolderId) {
    return this.findSubfolder(parentFolderId, this.starredRecordingsFolderName);
  }

  /**
   * Creates the starred recordings subfolder directly inside `parentFolderId`.
   * @param {string} parentFolderId
   * @returns {Promise<string>}
   */
  async createStarredRecordingsFolder(parentFolderId) {
    return this.createSubfolder(parentFolderId, this.starredRecordingsFolderName);
  }

  /**
   * Ensures the starred recordings subfolder exists and returns its Drive file ID.
   * @param {string} parentFolderId
   * @param {string | null} [cachedId]
   * @returns {Promise<string>}
   */
  async ensureStarredRecordingsFolder(parentFolderId, cachedId = null) {
    return this.ensureSubfolder(parentFolderId, this.starredRecordingsFolderName, cachedId);
  }

  /**
   * Moves a Drive file into `addParentId`, removing `removeParentId` (or existing
   * non-destination parents fetched from Drive when `removeParentId` is omitted).
   * @param {string} fileId
   * @param {{ addParentId: string, removeParentId?: string }} options
   */
  async moveFileToFolder(fileId, { addParentId, removeParentId = '' } = {}) {
    if (!fileId) {
      throw new Error('이동할 파일 ID가 없습니다.');
    }
    if (!addParentId) {
      throw new Error('대상 폴더 ID가 없습니다.');
    }

    let removeIds = [];
    if (removeParentId) {
      if (removeParentId !== addParentId) {
        removeIds = [removeParentId];
      }
    } else {
      const metaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=parents&supportsAllDrives=true`;
      const metaResponse = await this._fetchWithHandling(metaUrl, { method: 'GET' });
      const meta = await metaResponse.json();
      const parents = Array.isArray(meta?.parents) ? meta.parents : [];
      removeIds = parents.filter((p) => p && p !== addParentId);
      if (removeIds.length === 0 && parents.includes(addParentId)) {
        return { id: fileId, parents: [addParentId] };
      }
    }

    const params = new URLSearchParams({
      addParents: addParentId,
      fields: 'id,parents',
      supportsAllDrives: 'true',
    });
    if (removeIds.length > 0) {
      params.set('removeParents', removeIds.join(','));
    }

    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`;
    const response = await this._fetchWithHandling(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: '{}',
    });
    return response.json();
  }

  /**
   * Lists all non-trashed audio clip files inside `recordingsFolderId`.
   * @param {string | null} recordingsFolderId
   * @returns {Promise<Array<object>>}
   */
  async listRecordings(recordingsFolderId) {
    if (!recordingsFolderId) return [];
    const escapedId = escapeDriveQueryValue(recordingsFolderId);
    const query = `'${escapedId}' in parents and trashed = false`;
    const allFiles = [];
    let pageToken = '';

    do {
      const params = new URLSearchParams({
        q: query,
        orderBy: 'createdTime desc',
        pageSize: '200',
        fields: 'nextPageToken,files(id,name,mimeType,size,createdTime,description,parents)',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) {
        params.set('pageToken', pageToken);
      }

      const url = `https://www.googleapis.com/drive/v3/files?${params.toString()}`;
      const response = await this._fetchWithHandling(url, { method: 'GET' });
      const data = await response.json();
      if (!data || !Array.isArray(data.files)) {
        throw new RetryableDriveError('녹음 목록 응답 형식이 올바르지 않습니다.', response.status);
      }
      allFiles.push(...data.files);
      pageToken = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
    } while (pageToken);

    return allFiles.filter((file) => {
      if (!file || typeof file.id !== 'string' || typeof file.name !== 'string') return false;
      const mimeType = typeof file.mimeType === 'string' ? file.mimeType : '';
      if (mimeType === FOLDER_MIME || mimeType === SHORTCUT_MIME) return false;
      const lower = file.name.toLowerCase();
      return (
        mimeType.startsWith('audio/') ||
        lower.endsWith('.wav') ||
        lower.endsWith('.mp3') ||
        lower.endsWith('.m4a') ||
        lower.endsWith('.webm')
      );
    });
  }

  /**
   * Uploads an extracted audio clip Blob to `recordingsFolderId` via binary multipart upload.
   * @param {string} recordingsFolderId
   * @param {{ filename: string, blob: Blob, description?: string }} clip
   */
  async uploadRecordingClip(recordingsFolderId, { filename, blob, description = '' }) {
    const boundary = `setshuffle_clip_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const mimeType = blob?.type || 'audio/wav';
    const metadata = {
      name: filename,
      mimeType,
      parents: [recordingsFolderId],
      description,
    };
    const metaPart =
      `--${boundary}\r\n` +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`;
    const endPart = `\r\n--${boundary}--`;
    const body = new Blob([metaPart, blob, endPart]);
    const url =
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,createdTime,description&supportsAllDrives=true';

    const response = await this._fetchWithHandling(url, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    });
    return response.json();
  }

  /**
   * Moves a Drive file to the trash (`trashed: true`) so it can be recovered if needed.
   * @param {string} fileId
   */
  async trashFile(fileId) {
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,trashed&supportsAllDrives=true`;
    const response = await this._fetchWithHandling(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({ trashed: true }),
    });
    return response.json();
  }

  /**
   * Downloads an MP3 track binary using Authorization Bearer header ONLY.
   * @param {string} fileId
   * @param {AbortSignal} [signal]
   * @returns {Promise<Blob>}
   */
  async downloadTrackBlob(fileId, signal) {
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
    const response = await this._fetchWithHandling(url, {
      method: 'GET',
      signal,
    });
    return response.blob();
  }
}
