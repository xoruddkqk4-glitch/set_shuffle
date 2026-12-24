import { computeStats } from './state.js';

export const PLAYBACK_RATES = Object.freeze([0.75, 1, 1.25, 1.5, 2]);

/**
 * Normalizes a requested UI theme string.
 * @param {unknown} theme
 * @returns {'light' | 'dark' | null}
 */
export function normalizeTheme(theme) {
  if (theme === 'dark' || theme === 'light') return theme;
  return null;
}

/**
 * Computes a clamped target playback position when skipping by `deltaSeconds`.
 * Returns `null` when duration or current time is unavailable/invalid.
 * @param {number} currentTime
 * @param {number} duration
 * @param {number} deltaSeconds
 * @returns {number | null}
 */
export function computeSeekTime(currentTime, duration, deltaSeconds) {
  if (
    !Number.isFinite(currentTime) ||
    !Number.isFinite(duration) ||
    !Number.isFinite(deltaSeconds) ||
    duration <= 0
  ) {
    return null;
  }
  return Math.min(Math.max(currentTime + deltaSeconds, 0), duration);
}

/**
 * Computes a clamped seek timestamp from a normalized progress bar ratio (`0..1`).
 * Leaves a small end margin (default `0.5s`) so touching the right edge never
 * triggers a spurious `ended` track completion.
 * @param {number} ratio
 * @param {number} duration
 * @param {{ endMarginSeconds?: number }} [options]
 * @returns {number | null}
 */
export function computeSeekTimeFromRatio(ratio, duration, { endMarginSeconds = 0.5 } = {}) {
  if (!Number.isFinite(ratio) || !Number.isFinite(duration) || duration <= 0) {
    return null;
  }
  const clampedRatio = Math.min(Math.max(ratio, 0), 1);
  const raw = clampedRatio * duration;
  const margin = Number.isFinite(endMarginSeconds) && endMarginSeconds > 0 ? endMarginSeconds : 0;
  const maxTime = Math.max(0, duration - margin);
  return Math.min(raw, maxTime);
}

export const MIN_LOOP_GAP_SECONDS = 0.5;

/**
 * Toggles the A-B repeat start point (`[`).
 * Setting `[` while unset marks `start`; pressing `[` when already set clears the loop.
 * @param {{ start: number | null, end: number | null }} loopState
 * @param {number} currentTime
 * @param {number} duration
 * @returns {{ next: { start: number | null, end: number | null }, action: 'invalid' | 'cleared' | 'set_start' }}
 */
export function toggleLoopStart(loopState, currentTime, duration) {
  if (
    !Number.isFinite(currentTime) ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    return { next: loopState, action: 'invalid' };
  }
  const time = Math.min(Math.max(currentTime, 0), duration);
  if (loopState?.start !== null && loopState?.start !== undefined) {
    return { next: { start: null, end: null }, action: 'cleared' };
  }
  return { next: { start: time, end: null }, action: 'set_start' };
}

/**
 * Toggles the A-B repeat end point (`]`).
 * If `[` is unset and `currentTime >= MIN_LOOP_GAP_SECONDS`, loops from `0` to `currentTime`.
 * Pressing `]` while an end point is already set clears the loop.
 * @param {{ start: number | null, end: number | null }} loopState
 * @param {number} currentTime
 * @param {number} duration
 * @returns {{ next: { start: number | null, end: number | null }, action: 'invalid' | 'cleared' | 'need_start' | 'end_before_start' | 'loop_active' }}
 */
export function toggleLoopEnd(loopState, currentTime, duration) {
  if (
    !Number.isFinite(currentTime) ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    return { next: loopState, action: 'invalid' };
  }
  const time = Math.min(Math.max(currentTime, 0), duration);
  if (loopState?.end !== null && loopState?.end !== undefined) {
    return { next: { start: null, end: null }, action: 'cleared' };
  }
  const effectiveStart =
    loopState?.start !== null && loopState?.start !== undefined ? loopState.start : 0;
  if (time < effectiveStart + MIN_LOOP_GAP_SECONDS) {
    return {
      next: loopState,
      action: loopState?.start == null ? 'need_start' : 'end_before_start',
    };
  }
  return { next: { start: effectiveStart, end: time }, action: 'loop_active' };
}

/**
 * Returns whether playback should jump back to the loop start position.
 * @param {{ start: number | null, end: number | null }} loopState
 * @param {number} currentTime
 * @returns {boolean}
 */
export function shouldLoopBack(loopState, currentTime) {
  return Boolean(
    loopState &&
      loopState.start !== null &&
      loopState.end !== null &&
      Number.isFinite(currentTime) &&
      currentTime >= loopState.end
  );
}

/**
 * Normalizes a requested playback rate to one of the supported presets.
 * Invalid, non-finite, or unsupported values fall back to `1`.
 * @param {unknown} rate
 * @returns {number}
 */
export function normalizePlaybackRate(rate) {
  const num = Number(rate);
  if (!Number.isFinite(num)) return 1;
  return PLAYBACK_RATES.includes(num) ? num : 1;
}

function formatPlaybackRate(rate) {
  if (Number.isInteger(rate)) return `${rate.toFixed(1)}x`;
  if (rate === 1.5) return '1.5x';
  return `${rate.toFixed(2)}x`;
}

/**
 * Detects whether programmatic `HTMLAudioElement.volume` control works on this device.
 * On iOS Safari, `audio.volume` is read-only (stuck at 1).
 * @returns {boolean}
 */
export function detectVolumeSupport() {
  if (typeof document === 'undefined') return false;
  const isIOS =
    /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) return false;

  try {
    const testAudio = document.createElement('audio');
    testAudio.volume = 0.5;
    return testAudio.volume !== 1;
  } catch {
    return false;
  }
}

/**
 * Triggers a JSON file download in the browser and immediately cleans up the Blob URL.
 * @param {string} filename
 * @param {string} content
 */
export function triggerJsonDownload(filename, content) {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatClipDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) {
    return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}초`;
  }
  return formatTime(seconds);
}

function formatClipCreatedAt(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function createSvgIcon(pathD) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pathD);
  svg.appendChild(path);
  return svg;
}

/**
 * Downloads and caches the current and next MP3 Blob URLs, revoking every
 * Blob URL as soon as it is no longer needed.
 */
export class TrackPrefetcher {
  constructor({ downloadTrackBlob }) {
    this.downloadTrackBlob = downloadTrackBlob;
    this.current = null; // { trackId, url, blob }
    this.prefetched = null; // { trackId, url, blob }
    this._prefetchAbort = null;
    this._prefetchTargetId = null;
    this._currentAbort = null;
  }

  _safeRevoke(url) {
    if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked URLs.
      }
    }
  }

  /**
   * Returns the cached MP3 Blob for `trackId` if currently loaded or prefetched.
   * @param {string | null} trackId
   * @returns {Blob | null}
   */
  getTrackBlob(trackId) {
    if (!trackId) return null;
    if (this.current?.trackId === trackId && this.current.blob) {
      return this.current.blob;
    }
    if (this.prefetched?.trackId === trackId && this.prefetched.blob) {
      return this.prefetched.blob;
    }
    return null;
  }

  /**
   * Acquires an Object URL for `trackId`, synchronously promoting the prefetched
   * URL if available so track transitions do not stall on network I/O.
   * @param {string} trackId
   * @returns {Promise<string>}
   */
  async acquireTrackUrl(trackId) {
    if (this._currentAbort) {
      this._currentAbort.abort();
      this._currentAbort = null;
    }

    // Reuse already-active current track URL (e.g., restarting single track).
    if (this.current?.trackId === trackId && this.current.url) {
      return this.current.url;
    }

    // Promote prefetched track synchronously if it matches!
    if (this.prefetched?.trackId === trackId && this.prefetched.url) {
      const oldCurrentUrl = this.current?.url;
      this.current = this.prefetched;
      this.prefetched = null;
      if (oldCurrentUrl && oldCurrentUrl !== this.current.url) {
        this._safeRevoke(oldCurrentUrl);
      }
      return this.current.url;
    }

    const controller = new AbortController();
    this._currentAbort = controller;

    try {
      const blob = await this.downloadTrackBlob(trackId, controller.signal);
      if (controller.signal.aborted) {
        throw new DOMException('Track download aborted', 'AbortError');
      }
      const nextUrl = URL.createObjectURL(blob);
      const oldCurrentUrl = this.current?.url;
      this.current = { trackId, url: nextUrl, blob };
      if (oldCurrentUrl && oldCurrentUrl !== nextUrl) {
        this._safeRevoke(oldCurrentUrl);
      }
      return nextUrl;
    } finally {
      if (this._currentAbort === controller) {
        this._currentAbort = null;
      }
    }
  }

  /**
   * Prefetches the upcoming track in the background without blocking playback.
   * @param {string | null} trackId
   */
  prefetch(trackId) {
    if (!trackId) {
      this.clearPrefetch();
      return;
    }
    if (this.current?.trackId === trackId) return;
    if (this.prefetched?.trackId === trackId) return;
    if (this._prefetchTargetId === trackId) return;

    this.clearPrefetch();
    const controller = new AbortController();
    this._prefetchAbort = controller;
    this._prefetchTargetId = trackId;

    this.downloadTrackBlob(trackId, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted || this._prefetchTargetId !== trackId) return;
        const url = URL.createObjectURL(blob);
        const oldUrl = this.prefetched?.url;
        this.prefetched = { trackId, url, blob };
        if (oldUrl && oldUrl !== url) {
          this._safeRevoke(oldUrl);
        }
      })
      .catch(() => {
        // Prefetch errors are non-fatal; playback will retry on demand.
      })
      .finally(() => {
        if (this._prefetchAbort === controller) {
          this._prefetchAbort = null;
          this._prefetchTargetId = null;
        }
      });
  }

  clearPrefetch() {
    if (this._prefetchAbort) {
      this._prefetchAbort.abort();
      this._prefetchAbort = null;
    }
    this._prefetchTargetId = null;
    if (this.prefetched?.url) {
      this._safeRevoke(this.prefetched.url);
    }
    this.prefetched = null;
  }

  revokeAll() {
    if (this._currentAbort) {
      this._currentAbort.abort();
      this._currentAbort = null;
    }
    this.clearPrefetch();
    if (this.current?.url) {
      this._safeRevoke(this.current.url);
    }
    this.current = null;
  }
}

const SYNC_STATUS_META = {
  idle: { label: '대기', className: 'badge-idle' },
  pending: { label: '저장 대기', className: 'badge-pending' },
  syncing: { label: '업로드 중', className: 'badge-syncing' },
  synced: { label: '동기화됨', className: 'badge-synced' },
  offline: { label: '오프라인 저장됨', className: 'badge-offline' },
  retrying: { label: '재시도 대기', className: 'badge-pending' },
  token_expired: { label: '재연결 필요', className: 'badge-warning' },
  conflict: { label: '충돌 확인 필요', className: 'badge-danger' },
  permission_error: { label: '권한 오류', className: 'badge-danger' },
};

/**
 * Manages the single-page vertical player UI, `<audio>` lifecycle,
 * Media Session integration (with seek controls explicitly disabled),
 * and confirmation/recovery modals.
 */
export class PlayerUIController {
  constructor(handlers) {
    this.handlers = handlers;
    this.audio = document.getElementById('audio-element');
    this.clipAudio = document.getElementById('clip-audio-element');
    this.volumeSupported = detectVolumeSupport();

    this.playbackToken = 0;
    this.activeTrackId = null;
    this.endedHandledForToken = -1;
    this.lastAllowedTime = 0;
    this.pendingSeekTime = null;
    this.isProgrammaticSeek = false;
    this._programmaticSeekTimer = null;
    this.isLoadingTrack = false;
    this.playbackRate = 1;
    this.loop = { start: null, end: null };
    this._loopMonitorId = null;
    this._isScrubbing = false;
    this._scrubPointerId = null;
    this._scrubTargetTime = null;
    this.isRecordingClip = false;
    this.activeClipId = null;
    this.loadingClipId = null;
    this.recordings = [];
    this._recordingsContext = { currentTrackId: null, hasToken: false };
    this._confirmDeleteClipId = null;
    this._confirmDeleteTimer = null;
    this.theme = normalizeTheme(document.documentElement?.dataset?.theme) || 'light';
    this._toastTimer = null;
    this._activeModal = null;

    this._cacheElements();
    this._bindEvents();
    this._initVolume();
    this._renderLoopUI();
    this._renderThemeIcon(this.theme);
    this._disableMediaSessionSeek();
  }

  _cacheElements() {
    this.el = {
      configBanner: document.getElementById('config-banner'),
      reconnectBanner: document.getElementById('reconnect-banner'),
      reconnectBtn: document.getElementById('btn-reconnect'),
      syncBadge: document.getElementById('sync-badge'),
      btnTheme: document.getElementById('btn-theme'),
      themeIconMoon: document.getElementById('theme-icon-moon'),
      themeIconSun: document.getElementById('theme-icon-sun'),
      folderName: document.getElementById('folder-name'),
      btnConnect: document.getElementById('btn-connect'),
      btnFolder: document.getElementById('btn-folder'),
      btnRefreshFolder: document.getElementById('btn-refresh-folder'),
      playerCard: document.querySelector('.player-card'),
      emptyOnboarding: document.getElementById('empty-onboarding'),
      setNumber: document.getElementById('set-number'),
      setProgress: document.getElementById('set-progress'),
      replayBadge: document.getElementById('replay-badge'),
      trackTitle: document.getElementById('track-title'),
      trackSubtitle: document.getElementById('track-subtitle'),
      progressBar: document.getElementById('progress-bar'),
      progressFill: document.getElementById('progress-fill'),
      progressLoopRange: document.getElementById('progress-loop-range'),
      progressThumb: document.getElementById('progress-thumb'),
      timeCurrent: document.getElementById('time-current'),
      timeTotal: document.getElementById('time-total'),
      btnLoopStart: document.getElementById('btn-loop-start'),
      btnLoopRecord: document.getElementById('btn-loop-record'),
      loopRecordLabel: document.getElementById('loop-record-label'),
      btnLoopEnd: document.getElementById('btn-loop-end'),
      loopStartLabel: document.getElementById('loop-start-label'),
      loopEndLabel: document.getElementById('loop-end-label'),
      recordingsPanel: document.getElementById('recordings-panel'),
      recordingsCount: document.getElementById('recordings-count'),
      recordingsList: document.getElementById('recordings-list'),
      recordingsEmpty: document.getElementById('recordings-empty'),
      btnPrev: document.getElementById('btn-prev'),
      btnSeekBack: document.getElementById('btn-seek-back'),
      btnPlayPause: document.getElementById('btn-play-pause'),
      playIcon: document.getElementById('play-icon'),
      pauseIcon: document.getElementById('pause-icon'),
      btnSeekForward: document.getElementById('btn-seek-forward'),
      btnNext: document.getElementById('btn-next'),
      trackPlayCount: document.getElementById('track-play-count'),
      totalPlayCount: document.getElementById('total-play-count'),
      speedValue: document.getElementById('speed-value'),
      speedButtons: Array.from(document.querySelectorAll('.speed-btn')),
      volumeSection: document.getElementById('volume-section'),
      volumeSlider: document.getElementById('volume-slider'),
      volumeValue: document.getElementById('volume-value'),
      btnReset: document.getElementById('btn-reset'),
      toast: document.getElementById('toast'),

      // Conflict modal
      conflictModal: document.getElementById('modal-conflict'),
      conflictLocalRev: document.getElementById('conflict-local-rev'),
      conflictLocalSet: document.getElementById('conflict-local-set'),
      conflictLocalProgress: document.getElementById('conflict-local-progress'),
      conflictLocalTotal: document.getElementById('conflict-local-total'),
      conflictRemoteRev: document.getElementById('conflict-remote-rev'),
      conflictRemoteSet: document.getElementById('conflict-remote-set'),
      conflictRemoteProgress: document.getElementById('conflict-remote-progress'),
      conflictRemoteTotal: document.getElementById('conflict-remote-total'),
      btnBackupLocal: document.getElementById('btn-backup-local'),
      btnBackupRemote: document.getElementById('btn-backup-remote'),
      btnChooseLocal: document.getElementById('btn-choose-local'),
      btnChooseRemote: document.getElementById('btn-choose-remote'),

      // Permission error modal
      permissionModal: document.getElementById('modal-permission'),
      permissionDetail: document.getElementById('permission-detail'),
      btnPermissionClose: document.getElementById('btn-permission-close'),
      btnPermissionRetry: document.getElementById('btn-permission-retry'),

      // Warning modal (corrupted / multiple play_history.json)
      warningModal: document.getElementById('modal-warning'),
      warningTitle: document.getElementById('warning-title'),
      warningMessage: document.getElementById('warning-message'),
      btnWarningClose: document.getElementById('btn-warning-close'),

      // Quick folder switcher modal
      foldersModal: document.getElementById('modal-folders'),
      recentFoldersList: document.getElementById('recent-folders-list'),
      recentFoldersEmpty: document.getElementById('recent-folders-empty'),
      btnFoldersClose: document.getElementById('btn-folders-close'),
      btnPickNewFolder: document.getElementById('btn-pick-new-folder'),

      // Reset confirm modal & collapsed disclosure
      advancedDisclosure: document.getElementById('advanced-disclosure'),
      resetModal: document.getElementById('modal-reset'),
      resetConfirmCheckbox: document.getElementById('reset-confirm-checkbox'),
      btnResetCancel: document.getElementById('btn-reset-cancel'),
      btnResetConfirm: document.getElementById('btn-reset-confirm'),
    };
  }

  _bindEvents() {
    this.el.btnConnect.addEventListener('click', () => this.handlers.onConnect());
    this.el.btnTheme?.addEventListener('click', () => {
      const nextTheme = this.theme === 'dark' ? 'light' : 'dark';
      this.setTheme(nextTheme);
      this.handlers.onThemeChange?.(nextTheme);
    });
    this.el.reconnectBtn.addEventListener('click', () => this.handlers.onConnect());
    this.el.btnFolder.addEventListener('click', () => this.handlers.onOpenFolderSheet());
    this.el.btnRefreshFolder.addEventListener('click', () => this.handlers.onRefreshFolder());
    this.el.btnFoldersClose.addEventListener('click', () => this.hideModal(this.el.foldersModal));
    this.el.btnPickNewFolder.addEventListener('click', () => {
      this.hideModal(this.el.foldersModal);
      this.handlers.onPickNewFolder();
    });
    this.el.btnPlayPause.addEventListener('click', () => this.handlers.onTogglePlayPause());
    this.el.btnLoopStart?.addEventListener('click', () => this.handleLoopStartClick());
    this.el.btnLoopRecord?.addEventListener('click', () => {
      if (!this.isLoopActive() || !this.activeTrackId || this.isRecordingClip) return;
      this.handlers.onRecordLoop?.({
        trackId: this.activeTrackId,
        start: this.loop.start,
        end: this.loop.end,
      });
    });
    this.el.btnLoopEnd?.addEventListener('click', () => this.handleLoopEndClick());
    this.el.btnSeekBack.addEventListener('click', () => this.seekBy(-10));
    this.el.btnSeekForward.addEventListener('click', () => this.seekBy(10));
    this.el.btnNext.addEventListener('click', () => this.handlers.onNext());
    this.el.btnPrev.addEventListener('click', () => this.handlers.onPrevious());
    this.el.btnReset.addEventListener('click', () => this.showResetModal());

    // Progress bar pointer seek (click, touch, drag) and keyboard slider controls.
    if (this.el.progressBar) {
      const canSeekBar = () =>
        Boolean(
          this.activeTrackId &&
            this.audio.getAttribute('src') &&
            Number.isFinite(this.audio.duration) &&
            this.audio.duration > 0
        );

      this.el.progressBar.addEventListener('pointerdown', (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (!canSeekBar()) {
          this.showToast('재생을 먼저 시작해 주세요.');
          return;
        }
        const target = computeSeekTimeFromRatio(
          this._getRatioFromClientX(event.clientX),
          this.audio.duration
        );
        if (target === null) return;
        this._isScrubbing = true;
        this._scrubPointerId = event.pointerId;
        this._scrubTargetTime = target;
        this.el.progressBar.classList.add('is-scrubbing');
        try {
          this.el.progressBar.setPointerCapture?.(event.pointerId);
        } catch {
          // Ignore environments where pointer capture is unavailable.
        }
        this._renderScrubPreview(target);
      });

      this.el.progressBar.addEventListener('pointermove', (event) => {
        if (!this._isScrubbing || event.pointerId !== this._scrubPointerId) return;
        const target = computeSeekTimeFromRatio(
          this._getRatioFromClientX(event.clientX),
          this.audio.duration
        );
        if (target === null) return;
        this._scrubTargetTime = target;
        this._renderScrubPreview(target);
      });

      const finishScrub = (event) => {
        if (!this._isScrubbing || event.pointerId !== this._scrubPointerId) return;
        try {
          this.el.progressBar.releasePointerCapture?.(event.pointerId);
        } catch {
          // Ignore release failures.
        }
        const computed = computeSeekTimeFromRatio(
          this._getRatioFromClientX(event.clientX),
          this.audio.duration
        );
        const target = computed !== null ? computed : this._scrubTargetTime;
        this._cancelScrub();
        if (target !== null) {
          this.seekToTime(target);
        }
      };

      this.el.progressBar.addEventListener('pointerup', finishScrub);
      this.el.progressBar.addEventListener('pointercancel', (event) => {
        if (!this._isScrubbing || event.pointerId !== this._scrubPointerId) return;
        try {
          this.el.progressBar.releasePointerCapture?.(event.pointerId);
        } catch {
          // Ignore release failures.
        }
        this._cancelScrub({ restoreProgress: true });
      });

      this.el.progressBar.addEventListener('keydown', (event) => {
        if (
          event.key !== 'ArrowLeft' &&
          event.key !== 'ArrowRight' &&
          event.key !== 'Home' &&
          event.key !== 'End'
        ) {
          return;
        }
        event.preventDefault();
        if (!canSeekBar()) {
          this.showToast('재생을 먼저 시작해 주세요.');
          return;
        }
        if (event.key === 'ArrowLeft') {
          this.seekToTime(this.audio.currentTime - 5);
        } else if (event.key === 'ArrowRight') {
          this.seekToTime(this.audio.currentTime + 5);
        } else if (event.key === 'Home') {
          this.seekToTime(0);
        } else if (event.key === 'End') {
          this.seekToTime(Math.max(0, this.audio.duration - 0.5));
        }
      });
    }

    this.el.resetConfirmCheckbox.addEventListener('change', () => {
      this.el.btnResetConfirm.disabled = !this.el.resetConfirmCheckbox.checked;
    });
    this.el.btnResetCancel.addEventListener('click', () => this.hideModal(this.el.resetModal));
    this.el.btnResetConfirm.addEventListener('click', () => {
      if (!this.el.resetConfirmCheckbox.checked) return;
      this.hideModal(this.el.resetModal);
      if (this.el.advancedDisclosure) {
        this.el.advancedDisclosure.open = false;
      }
      this.handlers.onConfirmReset();
    });

    this.el.btnBackupLocal.addEventListener('click', () => this.handlers.onBackupConflict('local'));
    this.el.btnBackupRemote.addEventListener('click', () => this.handlers.onBackupConflict('remote'));
    this.el.btnChooseLocal.addEventListener('click', () => this.handlers.onResolveConflict('local'));
    this.el.btnChooseRemote.addEventListener('click', () => this.handlers.onResolveConflict('remote'));

    this.el.btnPermissionClose.addEventListener('click', () => this.hideModal(this.el.permissionModal));
    this.el.btnPermissionRetry.addEventListener('click', () => {
      this.hideModal(this.el.permissionModal);
      this.handlers.onRetryPermissionSync();
    });

    this.el.btnWarningClose.addEventListener('click', () => this.hideModal(this.el.warningModal));

    for (const btn of this.el.speedButtons) {
      btn.addEventListener('click', () => {
        const rate = normalizePlaybackRate(btn.dataset.rate);
        this.setPlaybackRate(rate);
        this.handlers.onSpeedChange?.(this.playbackRate);
      });
    }

    // Close non-destructive modals with Escape or backdrop tap (conflict modal requires an explicit choice).
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this._activeModal) return;
      if (this._activeModal === this.el.conflictModal) return;
      this.hideModal(this._activeModal);
    });

    for (const modalEl of [
      this.el.foldersModal,
      this.el.permissionModal,
      this.el.warningModal,
      this.el.resetModal,
    ]) {
      modalEl.addEventListener('click', (event) => {
        if (event.target === modalEl) {
          this.hideModal(modalEl);
        }
      });
    }

    // Audio events
    this.audio.addEventListener('timeupdate', () => {
      if (!this.isProgrammaticSeek) {
        this.lastAllowedTime = this.audio.currentTime;
      }
      if (shouldLoopBack(this.loop, this.audio.currentTime)) {
        this._jumpToLoopStart(false);
        return;
      }
      if (!this._isScrubbing) {
        this._renderProgress();
      }
    });

    this.audio.addEventListener('loadedmetadata', () => {
      this._applyPlaybackRateToAudio();
      this._applyPendingSeek();
      this._renderLoopUI();
      this._renderProgress();
    });

    // Soft seek guard: snap back if an OS lock-screen scrubber tries to seek.
    this.audio.addEventListener('seeking', () => {
      if (this.isProgrammaticSeek) return;
      if (Math.abs(this.audio.currentTime - this.lastAllowedTime) > 1.5) {
        this._beginProgrammaticSeek(this.lastAllowedTime, 60);
        this.audio.currentTime = this.lastAllowedTime;
      }
    });

    const syncPlayingUI = () => {
      this._renderPlayPauseIcon(true);
      this.el.playerCard?.classList.add('is-playing');
      this._setMediaSessionPlaybackState('playing');
      this._syncLoopMonitor();
      if (this.el.replayBadge.hidden) {
        this.el.trackSubtitle.textContent = '재생 중';
      }
      this.handlers.onAudioPlay?.(this.getCurrentPlaybackInfo());
    };

    this.audio.addEventListener('play', syncPlayingUI);
    this.audio.addEventListener('playing', syncPlayingUI);

    this.audio.addEventListener('pause', () => {
      this._renderPlayPauseIcon(false);
      this.el.playerCard?.classList.remove('is-playing');
      this._setMediaSessionPlaybackState('paused');
      this._stopLoopMonitor();
      if (this.activeTrackId && !this.audio.ended) {
        if (this.el.replayBadge.hidden) {
          this.el.trackSubtitle.textContent = '일시정지됨';
        }
        this.handlers.onAudioPause?.(this.getCurrentPlaybackInfo());
      }
    });

    // Saved loop clip audio events (kept completely separate from main player completion).
    if (this.clipAudio) {
      const refreshClips = () => this._renderRecordingsList();
      this.clipAudio.addEventListener('play', refreshClips);
      this.clipAudio.addEventListener('pause', refreshClips);
      this.clipAudio.addEventListener('ended', () => {
        this.activeClipId = null;
        this.loadingClipId = null;
        this._renderRecordingsList();
      });
      this.clipAudio.addEventListener('error', () => {
        if (!this.activeClipId) return;
        this.activeClipId = null;
        this.loadingClipId = null;
        this._renderRecordingsList();
        this.showToast('녹음 음성을 재생하지 못했습니다.');
      });
    }

    // ONLY the native `ended` event credits a track completion.
    this.audio.addEventListener('ended', () => {
      const token = this.playbackToken;
      const trackId = this.activeTrackId;
      if (!trackId) return;
      if (this.isLoopActive()) {
        this._jumpToLoopStart(true);
        return;
      }
      if (this.endedHandledForToken === token) return;
      this.endedHandledForToken = token;
      this._renderProgress(true);
      this.handlers.onTrackEnded(trackId);
    });

    this.audio.addEventListener('error', () => {
      if (!this.activeTrackId) return;
      this.showToast('오디오를 재생하지 못했습니다. 다시 시도해 주세요.');
      this._renderPlayPauseIcon(false);
    });
  }

  _initVolume() {
    if (!this.volumeSupported) {
      this.el.volumeSection.hidden = true;
      return;
    }
    this.el.volumeSection.hidden = false;
    this.el.volumeSlider.value = String(Math.round(this.audio.volume * 100));
    this.el.volumeValue.textContent = `${this.el.volumeSlider.value}%`;
    this.el.volumeSlider.addEventListener('input', () => {
      const pct = Number(this.el.volumeSlider.value);
      const volume = Math.min(Math.max(pct / 100, 0), 1);
      this.audio.volume = volume;
      if (this.clipAudio) {
        this.clipAudio.volume = volume;
      }
      this.el.volumeValue.textContent = `${pct}%`;
    });
  }

  _beginProgrammaticSeek(targetTime, releaseDelayMs = 150) {
    this.isProgrammaticSeek = true;
    this.lastAllowedTime = Number.isFinite(targetTime) && targetTime >= 0 ? targetTime : 0;
    if (this._programmaticSeekTimer !== null) {
      clearTimeout(this._programmaticSeekTimer);
    }
    this._programmaticSeekTimer = setTimeout(() => {
      this._programmaticSeekTimer = null;
      this.isProgrammaticSeek = false;
    }, releaseDelayMs);
  }

  _applyPendingSeek() {
    if (
      this.pendingSeekTime === null ||
      !Number.isFinite(this.audio.duration) ||
      this.audio.duration <= 0
    ) {
      return;
    }
    const maxSeek = Math.max(0, this.audio.duration - 0.5);
    const clamped = Math.min(Math.max(this.pendingSeekTime, 0), maxSeek);
    this.pendingSeekTime = null;
    if (clamped <= 0) return;

    this._beginProgrammaticSeek(clamped, 220);
    try {
      this.audio.currentTime = clamped;
    } catch {
      // Ignore transient seek failures on browsers still buffering metadata.
    }
    this._renderProgress();
  }

  getCurrentPlaybackInfo() {
    return {
      trackId: this.activeTrackId,
      currentTime: this.audio.currentTime,
      duration: this.audio.duration,
      paused: this.audio.paused,
      ended: this.audio.ended,
    };
  }

  _applyPlaybackRateToAudio() {
    this.audio.defaultPlaybackRate = this.playbackRate;
    this.audio.playbackRate = this.playbackRate;
    if ('preservesPitch' in this.audio) {
      this.audio.preservesPitch = true;
    } else if ('webkitPreservesPitch' in this.audio) {
      this.audio.webkitPreservesPitch = true;
    }
    if (this.clipAudio) {
      this.clipAudio.defaultPlaybackRate = this.playbackRate;
      this.clipAudio.playbackRate = this.playbackRate;
      if ('preservesPitch' in this.clipAudio) {
        this.clipAudio.preservesPitch = true;
      } else if ('webkitPreservesPitch' in this.clipAudio) {
        this.clipAudio.webkitPreservesPitch = true;
      }
    }
  }

  setPlaybackRate(rate) {
    const normalized = normalizePlaybackRate(rate);
    this.playbackRate = normalized;
    this._applyPlaybackRateToAudio();

    if (this.el.speedValue) {
      this.el.speedValue.textContent = formatPlaybackRate(normalized);
    }
    for (const btn of this.el.speedButtons) {
      const isActive = normalizePlaybackRate(btn.dataset.rate) === normalized;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  }

  _disableMediaSessionSeek() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const trySet = (action, handler) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Some browsers throw for unsupported action names.
      }
    };
    trySet('play', () => this.handlers.onTogglePlayPause(true));
    trySet('pause', () => this.handlers.onTogglePlayPause(false));
    trySet('previoustrack', () => this.handlers.onPrevious());
    trySet('nexttrack', () => this.handlers.onNext());
    // Explicitly disable lock-screen seeking/scrubbing actions.
    trySet('seekto', null);
    trySet('seekbackward', null);
    trySet('seekforward', null);
  }

  _setMediaSessionPlaybackState(state) {
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = state;
      } catch {
        // Ignore unsupported environments.
      }
    }
  }

  updateMediaSessionMetadata({ title, setNumber, completedCount, totalInSet, isReplayingPrevious }) {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    try {
      const albumText = isReplayingPrevious
        ? `이전 곡 다시 듣기 · SET ${setNumber}`
        : `SET ${setNumber} · ${completedCount}/${totalInSet}`;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title || 'SetShuffle',
        artist: 'SetShuffle',
        album: albumText,
        artwork: [
          {
            src: new URL('./icons/icon-192.png', window.location.href).href,
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: new URL('./icons/icon-512.png', window.location.href).href,
            sizes: '512x512',
            type: 'image/png',
          },
        ],
      });
    } catch {
      // Ignore metadata errors on older browsers.
    }
  }

  setTheme(theme) {
    const normalized = normalizeTheme(theme) || 'light';
    this.theme = normalized;
    document.documentElement.dataset.theme = normalized;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', normalized === 'dark' ? '#090F16' : '#FFFFFF');
    }
    this._renderThemeIcon(normalized);
  }

  _renderThemeIcon(theme) {
    if (!this.el.btnTheme || !this.el.themeIconMoon || !this.el.themeIconSun) return;
    const isDark = theme === 'dark';
    // Toggle both `.is-hidden` and `hidden` attribute because SVGElement lacks HTMLElement.hidden.
    this.el.themeIconMoon.classList.toggle('is-hidden', isDark);
    this.el.themeIconMoon.toggleAttribute('hidden', isDark);
    this.el.themeIconSun.classList.toggle('is-hidden', !isDark);
    this.el.themeIconSun.toggleAttribute('hidden', !isDark);
    const label = isDark ? '낮모드로 전환' : '밤모드로 전환';
    this.el.btnTheme.setAttribute('aria-label', label);
    this.el.btnTheme.setAttribute('title', label);
  }

  setConfigReady(ready) {
    this.el.configBanner.hidden = ready;
  }

  setConnected(connected) {
    this.el.btnConnect.textContent = connected ? '연결됨' : 'Google 연결';
    this.el.btnConnect.classList.toggle('btn-connected', connected);
    this.el.btnRefreshFolder.disabled = !connected;
    if (connected) {
      this.el.reconnectBanner.hidden = true;
    }
  }

  setReconnectVisible(visible) {
    this.el.reconnectBanner.hidden = !visible;
  }

  setSyncStatus(status, detail = '') {
    const meta = SYNC_STATUS_META[status] || SYNC_STATUS_META.idle;
    const text = detail ? `${meta.label} · ${detail}` : meta.label;
    this.el.syncBadge.className = `sync-badge ${meta.className}`;
    this.el.syncBadge.textContent = text;
    this.el.syncBadge.title = text;
  }

  setLoading(isLoading, message = '') {
    this.isLoadingTrack = isLoading;
    this.el.btnPlayPause.setAttribute('aria-busy', isLoading ? 'true' : 'false');
    if (isLoading && message) {
      this.el.trackSubtitle.textContent = message;
    }
  }

  renderState({
    folderName,
    state,
    isReplayingPrevious,
    previousTrackName,
    hasPrevious,
    hasToken,
    savedPositionSeconds = 0,
  }) {
    const stats = computeStats(state);
    this.el.folderName.textContent = folderName || '선택된 폴더 없음';
    if (this.el.emptyOnboarding) {
      this.el.emptyOnboarding.hidden = Boolean(state);
    }

    if (!state) {
      this.el.setNumber.textContent = 'SET -';
      this.el.setProgress.textContent = '0 / 0';
      this.el.trackTitle.textContent = '폴더를 선택해 주세요';
      this.el.trackSubtitle.textContent = 'Google 연결 후 MP3 폴더를 고르면 시작됩니다.';
      this.el.replayBadge.hidden = true;
      this.el.trackPlayCount.textContent = '0';
      this.el.totalPlayCount.textContent = '0';
      this.el.btnPlayPause.disabled = true;
      this.el.btnLoopStart.disabled = true;
      if (this.el.btnLoopRecord) this.el.btnLoopRecord.disabled = true;
      this.el.btnLoopEnd.disabled = true;
      this.el.btnSeekBack.disabled = true;
      this.el.btnSeekForward.disabled = true;
      this.el.btnNext.disabled = true;
      this.el.btnPrev.disabled = true;
      this.el.btnReset.disabled = true;
      this.clearLoop({ silent: true });
      this._renderProgress(false, true);
      return;
    }

    this.el.setNumber.textContent = `SET ${stats.setNumber}`;
    this.el.setProgress.textContent = `${stats.completedCount} / ${stats.totalInSet}`;
    this.el.totalPlayCount.textContent = String(stats.totalPlayCount);
    this.el.replayBadge.hidden = !isReplayingPrevious;
    this.el.btnReset.disabled = false;

    if (stats.totalInSet === 0 || !stats.currentTrackId) {
      this.el.trackTitle.textContent = '재생할 MP3가 없습니다';
      this.el.trackSubtitle.textContent = '선택한 폴더 바로 아래에 MP3 파일을 추가한 뒤 새로고침하세요.';
      this.el.trackPlayCount.textContent = '0';
      this.el.btnPlayPause.disabled = true;
      this.el.btnLoopStart.disabled = true;
      if (this.el.btnLoopRecord) this.el.btnLoopRecord.disabled = true;
      this.el.btnLoopEnd.disabled = true;
      this.el.btnSeekBack.disabled = true;
      this.el.btnSeekForward.disabled = true;
      this.el.btnNext.disabled = true;
      this.el.btnPrev.disabled = true;
      this.clearLoop({ silent: true });
      this._renderProgress(false, true);
      return;
    }

    const hasSavedPos =
      !isReplayingPrevious &&
      !this.hasLoadedTrack(stats.currentTrackId) &&
      Number.isFinite(savedPositionSeconds) &&
      savedPositionSeconds > 0;

    if (isReplayingPrevious) {
      this.el.trackTitle.textContent = previousTrackName || '이전 곡';
      this.el.trackSubtitle.textContent = '다시 듣기 중 · 완료 횟수는 증가하지 않습니다';
    } else {
      this.el.trackTitle.textContent = stats.currentTrackName || stats.currentTrackId;
      if (!hasToken) {
        this.el.trackSubtitle.textContent = hasSavedPos
          ? `진행 상황이 복원되었습니다 (${formatTime(savedPositionSeconds)}) · Google 연결 후 재생 가능`
          : '진행 상황이 복원되었습니다 · Google 연결 후 재생 가능';
      } else if (!this.audio.paused && this.hasLoadedTrack(stats.currentTrackId)) {
        this.el.trackSubtitle.textContent = '재생 중';
      } else if (this.audio.paused && this.hasLoadedTrack(stats.currentTrackId)) {
        this.el.trackSubtitle.textContent = '일시정지됨';
      } else {
        this.el.trackSubtitle.textContent = hasSavedPos
          ? `${formatTime(savedPositionSeconds)}부터 이어서 재생`
          : '재생 버튼을 눌러 듣기 시작하세요';
      }
    }

    if (hasSavedPos) {
      this.el.timeCurrent.textContent = formatTime(savedPositionSeconds);
    }

    this.el.trackPlayCount.textContent = String(stats.currentTrackPlayCount);
    this.el.btnPlayPause.disabled = false;
    this.el.btnLoopStart.disabled = false;
    this.el.btnLoopEnd.disabled = false;
    this.el.btnSeekBack.disabled = false;
    this.el.btnSeekForward.disabled = false;
    this.el.btnNext.disabled = false;
    this.el.btnPrev.disabled = !hasPrevious;
    this._renderLoopUI();

    this.updateMediaSessionMetadata({
      title: isReplayingPrevious ? previousTrackName : stats.currentTrackName,
      setNumber: stats.setNumber,
      completedCount: stats.completedCount,
      totalInSet: stats.totalInSet,
      isReplayingPrevious,
    });
  }

  /**
   * Loads an Object URL into `<audio>` and starts playback from `startTime` (default 0).
   * Increments `playbackToken` so stale `ended` events are ignored.
   */
  async loadAndPlay(trackId, blobUrl, startTime = 0) {
    this._cancelScrub();
    this.clearLoop({ silent: true });
    this.playbackToken += 1;
    const token = this.playbackToken;
    this.activeTrackId = trackId;
    this.endedHandledForToken = -1;
    const safeStart = Number.isFinite(startTime) && startTime > 0 ? startTime : 0;
    this.pendingSeekTime = safeStart > 0 ? safeStart : null;
    this._beginProgrammaticSeek(safeStart, 220);

    this.audio.src = blobUrl;
    this._applyPlaybackRateToAudio();
    if (this.audio.readyState >= 1) {
      this._applyPendingSeek();
    } else if (safeStart === 0) {
      try {
        this.audio.currentTime = 0;
      } catch {
        // Setting currentTime before metadata loads may throw on some browsers.
      }
    }
    this._renderProgress(false, safeStart === 0);
    if (safeStart > 0) {
      this.el.timeCurrent.textContent = formatTime(safeStart);
    }

    await this.audio.play();
    if (this.playbackToken === token) {
      this._applyPendingSeek();
      this._renderPlayPauseIcon(true);
    }
  }

  restartCurrentTrack() {
    this.clearLoop({ silent: true });
    this.endedHandledForToken = -1;
    this.pendingSeekTime = null;
    this._beginProgrammaticSeek(0, 120);
    this.audio.currentTime = 0;
    this._renderProgress(false, true);
    this.audio.play().catch(() => {
      this.showToast('다시 재생 버튼을 눌러 시작해 주세요.');
    });
  }

  pause() {
    this.audio.pause();
    this._renderPlayPauseIcon(false);
  }

  async resume() {
    await this.audio.play();
    this._renderPlayPauseIcon(true);
  }

  seekBy(deltaSeconds) {
    if (!this.activeTrackId || !this.audio.getAttribute('src')) {
      this.showToast('재생을 먼저 시작해 주세요.');
      return;
    }
    const target = computeSeekTime(this.audio.currentTime, this.audio.duration, deltaSeconds);
    if (target === null) return;

    this._beginProgrammaticSeek(target, 150);
    this.audio.currentTime = target;
    this._renderProgress();
  }

  _getRatioFromClientX(clientX) {
    const rect = this.el.progressBar?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
  }

  _renderScrubPreview(targetSeconds) {
    const duration = this.audio.duration;
    const pct =
      Number.isFinite(duration) && duration > 0
        ? Math.min(Math.max((targetSeconds / duration) * 100, 0), 100)
        : 0;
    this.el.progressFill.style.width = `${pct.toFixed(1)}%`;
    if (this.el.progressThumb) {
      this.el.progressThumb.style.left = `${pct.toFixed(1)}%`;
    }
    this.el.progressBar.setAttribute('aria-valuenow', String(Math.round(pct)));
    this.el.progressBar.setAttribute(
      'aria-valuetext',
      `${formatTime(targetSeconds)} / ${formatTime(duration)}`
    );
    this.el.timeCurrent.textContent = formatTime(targetSeconds);
  }

  _cancelScrub({ restoreProgress = false } = {}) {
    this._isScrubbing = false;
    this._scrubPointerId = null;
    this._scrubTargetTime = null;
    this.el.progressBar?.classList.remove('is-scrubbing');
    if (restoreProgress) {
      this._renderProgress();
    }
  }

  seekToTime(targetSeconds) {
    if (
      !this.activeTrackId ||
      !this.audio.getAttribute('src') ||
      !Number.isFinite(this.audio.duration) ||
      this.audio.duration <= 0
    ) {
      this.showToast('재생을 먼저 시작해 주세요.');
      return;
    }
    const maxTime = Math.max(0, this.audio.duration - 0.5);
    const clamped = Math.min(Math.max(targetSeconds, 0), maxTime);
    if (this.isLoopActive() && (clamped < this.loop.start || clamped >= this.loop.end)) {
      this.clearLoop({ silent: true });
    }
    this._beginProgrammaticSeek(clamped, 180);
    this.audio.currentTime = clamped;
    this._renderProgress();
  }

  isLoopActive() {
    return this.loop.start !== null && this.loop.end !== null;
  }

  handleLoopStartClick() {
    if (!this.activeTrackId || !this.audio.getAttribute('src')) {
      this.showToast('재생을 먼저 시작해 주세요.');
      return;
    }
    const wasActive = this.isLoopActive();
    const res = toggleLoopStart(this.loop, this.audio.currentTime, this.audio.duration);
    if (res.action === 'invalid') return;

    this.loop = res.next;
    this._syncLoopMonitor();
    this._renderLoopUI();

    if (res.action === 'set_start') {
      this.showToast(`반복 시작 지점: ${formatTime(this.loop.start)}`);
    } else if (res.action === 'cleared') {
      this.showToast(wasActive ? '구간 반복을 해제했습니다.' : '반복 시작 지점을 해제했습니다.');
    }
  }

  handleLoopEndClick() {
    if (!this.activeTrackId || !this.audio.getAttribute('src')) {
      this.showToast('재생을 먼저 시작해 주세요.');
      return;
    }
    const res = toggleLoopEnd(this.loop, this.audio.currentTime, this.audio.duration);
    if (res.action === 'invalid') return;
    if (res.action === 'need_start') {
      this.showToast('먼저 반복 시작([) 지점을 설정해 주세요.');
      return;
    }
    if (res.action === 'end_before_start') {
      this.showToast('반복 끝 지점은 시작 지점보다 뒤에 있어야 합니다.');
      return;
    }
    if (res.action === 'cleared') {
      this.loop = res.next;
      this._syncLoopMonitor();
      this._renderLoopUI();
      this.showToast('구간 반복을 해제했습니다.');
      return;
    }
    if (res.action === 'loop_active') {
      this.loop = res.next;
      this._renderLoopUI();
      this._jumpToLoopStart(false);
      this._syncLoopMonitor();
      this.showToast(`구간 반복 시작: ${formatTime(this.loop.start)} ~ ${formatTime(this.loop.end)}`);
    }
  }

  clearLoop({ silent = false } = {}) {
    this.loop = { start: null, end: null };
    this._stopLoopMonitor();
    this._renderLoopUI();
    if (!silent) {
      this.showToast('구간 반복을 해제했습니다.');
    }
  }

  _jumpToLoopStart(forcePlay = false) {
    if (this.loop.start === null) return;
    this._beginProgrammaticSeek(this.loop.start, 150);
    this.audio.currentTime = this.loop.start;
    this._renderProgress();
    if (forcePlay) {
      this.audio.play().catch(() => {});
    }
  }

  setRecordingBusy(busy) {
    this.isRecordingClip = Boolean(busy);
    if (this.el.btnLoopRecord) {
      this.el.btnLoopRecord.classList.toggle('is-recording', this.isRecordingClip);
      this.el.btnLoopRecord.setAttribute('aria-busy', this.isRecordingClip ? 'true' : 'false');
    }
    if (this.el.loopRecordLabel) {
      this.el.loopRecordLabel.textContent = this.isRecordingClip ? '저장 중...' : '녹음';
    }
    this._renderLoopUI();
  }

  _syncLoopMonitor() {
    this._stopLoopMonitor();
    if (!this.isLoopActive() || this.audio.paused) return;
    this._loopMonitorId = setInterval(() => {
      if (shouldLoopBack(this.loop, this.audio.currentTime)) {
        this._jumpToLoopStart(false);
      }
    }, 50);
  }

  _stopLoopMonitor() {
    if (this._loopMonitorId !== null) {
      clearInterval(this._loopMonitorId);
      this._loopMonitorId = null;
    }
  }

  _renderLoopUI() {
    const hasStart = this.loop.start !== null;
    const isActive = this.isLoopActive();

    if (this.el.btnLoopStart) {
      this.el.btnLoopStart.classList.toggle('is-active', isActive);
      this.el.btnLoopStart.classList.toggle('is-armed', hasStart && !isActive);
      this.el.btnLoopStart.setAttribute('aria-pressed', hasStart ? 'true' : 'false');
      this.el.btnLoopStart.setAttribute(
        'aria-label',
        hasStart ? `반복 시작 ${formatTime(this.loop.start)} (해제하려면 누르세요)` : '반복 시작 지점 설정'
      );
    }
    if (this.el.loopStartLabel) {
      this.el.loopStartLabel.textContent = hasStart ? formatTime(this.loop.start) : '';
      this.el.loopStartLabel.hidden = !hasStart;
    }

    if (this.el.btnLoopRecord) {
      const canRecord = isActive && Boolean(this.activeTrackId) && !this.isRecordingClip;
      this.el.btnLoopRecord.disabled = !canRecord;
      this.el.btnLoopRecord.setAttribute(
        'aria-label',
        this.isRecordingClip
          ? '반복 구간 저장 중'
          : isActive
            ? `반복 구간 ${formatTime(this.loop.start)}~${formatTime(this.loop.end)} 녹음 저장`
            : '반복 구간을 설정한 뒤 녹음할 수 있습니다'
      );
    }

    if (this.el.btnLoopEnd) {
      this.el.btnLoopEnd.classList.toggle('is-active', isActive);
      this.el.btnLoopEnd.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      this.el.btnLoopEnd.setAttribute(
        'aria-label',
        isActive ? `반복 끝 ${formatTime(this.loop.end)} (해제하려면 누르세요)` : '반복 끝 지점 설정'
      );
    }
    if (this.el.loopEndLabel) {
      this.el.loopEndLabel.textContent = isActive ? formatTime(this.loop.end) : '';
      this.el.loopEndLabel.hidden = !isActive;
    }

    if (this.el.progressLoopRange) {
      const duration = this.audio.duration;
      if (Number.isFinite(duration) && duration > 0 && isActive) {
        const leftPct = (this.loop.start / duration) * 100;
        const widthPct = Math.max(((this.loop.end - this.loop.start) / duration) * 100, 1);
        this.el.progressLoopRange.style.left = `${leftPct.toFixed(2)}%`;
        this.el.progressLoopRange.style.width = `${widthPct.toFixed(2)}%`;
        this.el.progressLoopRange.hidden = false;
      } else if (Number.isFinite(duration) && duration > 0 && hasStart) {
        const leftPct = (this.loop.start / duration) * 100;
        this.el.progressLoopRange.style.left = `${leftPct.toFixed(2)}%`;
        this.el.progressLoopRange.style.width = '3px';
        this.el.progressLoopRange.hidden = false;
      } else {
        this.el.progressLoopRange.hidden = true;
      }
    }
  }

  stopAndClear() {
    this._cancelScrub();
    this.clearLoop({ silent: true });
    this.playbackToken += 1;
    this.activeTrackId = null;
    this.pendingSeekTime = null;
    this.endedHandledForToken = -1;
    this.lastAllowedTime = 0;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.el.playerCard?.classList.remove('is-playing');
    this._renderPlayPauseIcon(false);
    this._renderProgress(false, true);
  }

  setClipLoading(clipId) {
    this.loadingClipId = clipId;
    this._renderRecordingsList();
  }

  isClipPlaying(clipId) {
    return Boolean(
      clipId &&
        this.activeClipId === clipId &&
        this.clipAudio &&
        !this.clipAudio.paused &&
        !this.clipAudio.ended
    );
  }

  toggleClipPause(clipId) {
    if (!this.clipAudio || this.activeClipId !== clipId) return false;
    if (this.clipAudio.paused) {
      this.audio.pause();
      this.clipAudio.play().catch(() => {});
    } else {
      this.clipAudio.pause();
    }
    this._renderRecordingsList();
    return true;
  }

  async playClipUrl(clipId, blobUrl) {
    if (!this.clipAudio) return;
    if (!this.audio.paused) {
      this.audio.pause();
    }
    this.activeClipId = clipId;
    this.loadingClipId = null;
    this.clipAudio.src = blobUrl;
    this._applyPlaybackRateToAudio();
    this._renderRecordingsList();
    try {
      await this.clipAudio.play();
    } finally {
      this._renderRecordingsList();
    }
  }

  stopClipPlayback() {
    if (this.clipAudio) {
      this.clipAudio.pause();
      this.clipAudio.removeAttribute('src');
      this.clipAudio.load();
    }
    this.activeClipId = null;
    this.loadingClipId = null;
    this._renderRecordingsList();
  }

  renderRecordings(recordings, context = {}) {
    this.recordings = Array.isArray(recordings) ? recordings : [];
    this._recordingsContext = {
      currentTrackId: context.currentTrackId || null,
      hasToken: Boolean(context.hasToken),
    };
    this._renderRecordingsList();
  }

  _clearDeleteConfirmation() {
    this._confirmDeleteClipId = null;
    if (this._confirmDeleteTimer !== null) {
      clearTimeout(this._confirmDeleteTimer);
      this._confirmDeleteTimer = null;
    }
  }

  _renderRecordingsList() {
    if (!this.el.recordingsList || !this.el.recordingsCount || !this.el.recordingsEmpty) return;

    const listEl = this.el.recordingsList;
    while (listEl.firstChild) {
      listEl.removeChild(listEl.firstChild);
    }

    const items = this.recordings;
    this.el.recordingsCount.textContent = String(items.length);
    this.el.recordingsEmpty.hidden = items.length > 0;

    const playPath = 'M8 5v14l11-7z';
    const pausePath = 'M6 19h4V5H6zm8-14v14h4V5z';

    for (const clip of items) {
      const isPlaying = this.isClipPlaying(clip.id);
      const isLoading = this.loadingClipId === clip.id;
      const isCurrentTrack = Boolean(
        this._recordingsContext.currentTrackId &&
          clip.trackId === this._recordingsContext.currentTrackId
      );
      const isConfirming = this._confirmDeleteClipId === clip.id;

      const row = document.createElement('div');
      row.className = 'recording-item';
      if (isPlaying) row.classList.add('is-playing');
      if (isCurrentTrack) row.classList.add('is-current-track');

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'recording-play-btn';
      playBtn.setAttribute(
        'aria-label',
        isPlaying ? `${clip.trackName} 녹음 정지` : `${clip.trackName} 녹음 재생`
      );
      playBtn.setAttribute('aria-pressed', isPlaying ? 'true' : 'false');

      const iconWrap = document.createElement('span');
      iconWrap.className = 'recording-play-icon';
      iconWrap.appendChild(createSvgIcon(isPlaying ? pausePath : playPath));

      const textWrap = document.createElement('span');
      textWrap.className = 'recording-text';

      const nameEl = document.createElement('span');
      nameEl.className = 'recording-name';
      nameEl.textContent = clip.trackName || clip.name;

      const metaParts = [];
      if (clip.startSec !== null && clip.endSec !== null) {
        metaParts.push(`[${formatTime(clip.startSec)} ~ ${formatTime(clip.endSec)}]`);
      }
      const durText = formatClipDuration(clip.durationSec);
      if (durText) metaParts.push(durText);
      const createdText = formatClipCreatedAt(clip.createdTime);
      if (createdText) metaParts.push(createdText);
      if (isLoading) metaParts.push('불러오는 중...');

      const metaEl = document.createElement('span');
      metaEl.className = 'recording-meta';
      metaEl.textContent = metaParts.join(' · ') || '저장된 음성';

      textWrap.appendChild(nameEl);
      textWrap.appendChild(metaEl);
      playBtn.appendChild(iconWrap);
      playBtn.appendChild(textWrap);
      playBtn.addEventListener('click', () => {
        this.handlers.onToggleClipPlay?.(clip);
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = isConfirming
        ? 'recording-delete-btn is-confirming'
        : 'recording-delete-btn';
      deleteBtn.textContent = isConfirming ? '확인' : '삭제';
      deleteBtn.setAttribute(
        'aria-label',
        isConfirming ? `${clip.trackName} 녹음 삭제 확인` : `${clip.trackName} 녹음 삭제`
      );
      deleteBtn.addEventListener('click', () => {
        if (this._confirmDeleteClipId !== clip.id) {
          this._clearDeleteConfirmation();
          this._confirmDeleteClipId = clip.id;
          this._confirmDeleteTimer = setTimeout(() => {
            this._confirmDeleteClipId = null;
            this._confirmDeleteTimer = null;
            this._renderRecordingsList();
          }, 3000);
          this._renderRecordingsList();
          return;
        }
        this._clearDeleteConfirmation();
        this._renderRecordingsList();
        this.handlers.onDeleteClip?.(clip);
      });

      row.appendChild(playBtn);
      row.appendChild(deleteBtn);
      listEl.appendChild(row);
    }
  }

  isPaused() {
    return this.audio.paused;
  }

  hasLoadedTrack(trackId) {
    return Boolean(this.activeTrackId && this.activeTrackId === trackId && this.audio.getAttribute('src'));
  }

  _renderPlayPauseIcon(isPlaying) {
    // Toggle both `.is-hidden` and the `hidden` attribute because SVGElement lacks HTMLElement.hidden.
    this.el.playIcon.classList.toggle('is-hidden', isPlaying);
    this.el.playIcon.toggleAttribute('hidden', isPlaying);
    this.el.pauseIcon.classList.toggle('is-hidden', !isPlaying);
    this.el.pauseIcon.toggleAttribute('hidden', !isPlaying);
    this.el.btnPlayPause.setAttribute('aria-label', isPlaying ? '일시정지' : '재생');
    this.el.btnPlayPause.setAttribute('aria-pressed', isPlaying ? 'true' : 'false');
  }

  _renderProgress(forceComplete = false, forceReset = false) {
    if (forceReset) {
      this.el.progressFill.style.width = '0%';
      if (this.el.progressThumb) {
        this.el.progressThumb.style.left = '0%';
      }
      this.el.progressBar.setAttribute('aria-valuenow', '0');
      this.el.progressBar.setAttribute('aria-valuetext', '0:00 / 0:00');
      this.el.timeCurrent.textContent = '0:00';
      this.el.timeTotal.textContent = '0:00';
      return;
    }

    const duration = this.audio.duration;
    const current = forceComplete ? duration : this.audio.currentTime;
    const pct =
      Number.isFinite(duration) && duration > 0
        ? Math.min(Math.max((current / duration) * 100, 0), 100)
        : 0;

    this.el.progressFill.style.width = `${pct.toFixed(1)}%`;
    if (this.el.progressThumb) {
      this.el.progressThumb.style.left = `${pct.toFixed(1)}%`;
    }
    this.el.progressBar.setAttribute('aria-valuenow', String(Math.round(pct)));
    this.el.progressBar.setAttribute(
      'aria-valuetext',
      `${formatTime(current)} / ${formatTime(duration)}`
    );
    this.el.timeCurrent.textContent = formatTime(current);
    this.el.timeTotal.textContent = formatTime(duration);
  }

  showToast(message, durationMs = 3200) {
    this.el.toast.textContent = message;
    this.el.toast.hidden = false;
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this.el.toast.hidden = true;
    }, durationMs);
  }

  showConflictModal({ localState, remoteState }) {
    const localStats = computeStats(localState);
    const remoteStats = computeStats(remoteState);

    this.el.conflictLocalRev.textContent = `rev ${localState.revision}`;
    this.el.conflictLocalSet.textContent = `SET ${localStats.setNumber}`;
    this.el.conflictLocalProgress.textContent = `${localStats.completedCount} / ${localStats.totalInSet}`;
    this.el.conflictLocalTotal.textContent = `${localStats.totalPlayCount}회`;

    this.el.conflictRemoteRev.textContent = `rev ${remoteState.revision}`;
    this.el.conflictRemoteSet.textContent = `SET ${remoteStats.setNumber}`;
    this.el.conflictRemoteProgress.textContent = `${remoteStats.completedCount} / ${remoteStats.totalInSet}`;
    this.el.conflictRemoteTotal.textContent = `${remoteStats.totalPlayCount}회`;

    this.showModal(this.el.conflictModal);
  }

  hideConflictModal() {
    this.hideModal(this.el.conflictModal);
  }

  showPermissionErrorModal(detailMessage) {
    this.el.permissionDetail.textContent =
      detailMessage || '기존 play_history.json 파일에 쓰기 권한이 없습니다.';
    this.showModal(this.el.permissionModal);
  }

  showWarningModal(title, message) {
    this.el.warningTitle.textContent = title;
    this.el.warningMessage.textContent = message;
    this.showModal(this.el.warningModal);
  }

  showFoldersModal(records, currentFolderId) {
    const listEl = this.el.recentFoldersList;
    while (listEl.firstChild) {
      listEl.removeChild(listEl.firstChild);
    }

    const items = Array.isArray(records) ? records : [];
    this.el.recentFoldersEmpty.hidden = items.length > 0;

    for (const record of items) {
      const isCurrent = record.folderId === currentFolderId;
      const stats = computeStats(record.state);
      const displayName = record.folderName || record.folderId;

      const row = document.createElement('div');
      row.className = isCurrent ? 'recent-folder-item is-current' : 'recent-folder-item';

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'recent-folder-select';

      const nameEl = document.createElement('span');
      nameEl.className = 'recent-folder-name';
      nameEl.textContent = displayName;

      const metaEl = document.createElement('span');
      metaEl.className = 'recent-folder-meta';
      metaEl.textContent =
        `SET ${stats.setNumber} · ${stats.completedCount}/${stats.totalInSet} · 총 ${stats.totalPlayCount}회` +
        (isCurrent ? ' · 현재' : '');

      selectBtn.appendChild(nameEl);
      selectBtn.appendChild(metaEl);
      selectBtn.addEventListener('click', () => {
        this.hideModal(this.el.foldersModal);
        this.handlers.onSelectRecentFolder(record);
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'recent-folder-remove';
      removeBtn.textContent = '제거';
      removeBtn.setAttribute('aria-label', `${displayName} 목록에서 제거`);
      removeBtn.addEventListener('click', () => {
        this.handlers.onRemoveRecentFolder(record.folderId);
      });

      row.appendChild(selectBtn);
      row.appendChild(removeBtn);
      listEl.appendChild(row);
    }

    this.showModal(this.el.foldersModal);
  }

  showResetModal() {
    this.el.resetConfirmCheckbox.checked = false;
    this.el.btnResetConfirm.disabled = true;
    this.showModal(this.el.resetModal);
  }

  showModal(modalEl) {
    modalEl.hidden = false;
    this._activeModal = modalEl;
    document.body.classList.add('modal-open');
    const firstBtn = modalEl.querySelector('button:not(:disabled)');
    if (firstBtn && typeof firstBtn.focus === 'function') {
      firstBtn.focus();
    }
  }

  hideModal(modalEl) {
    modalEl.hidden = true;
    if (this._activeModal === modalEl) {
      this._activeModal = null;
    }
    const stillOpen = document.querySelector('.modal-backdrop:not([hidden])');
    if (!stillOpen) {
      document.body.classList.remove('modal-open');
    }
  }
}
