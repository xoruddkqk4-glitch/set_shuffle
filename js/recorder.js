/**
 * Pure WAV encoding & metadata helpers for loop-range (`[`~`]`) clip recording.
 *
 * Keep all encoding/formatting helpers free of DOM/browser globals so they can
 * be tested deterministically with `node --test`.
 */

import { computeStats, createInitialState, syncFolderTracks } from './state.js';

export const MAX_CLIP_DURATION_SECONDS = 180;
export const DEFAULT_CLIP_SAMPLE_RATE = 24000;
export const RECORDINGS_FOLDER_NAME = 'setshuffle_recordings';
export const STARRED_RECORDINGS_FOLDER_NAME = 'setshuffle_starred_recordings';

function pad2(n) {
  return String(Math.floor(Math.max(0, n))).padStart(2, '0');
}

function formatDateToken(date) {
  return (
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}_` +
    `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  );
}

/**
 * Formats seconds into a filename-safe token such as `01m12s`.
 * @param {number} seconds
 * @returns {string}
 */
export function formatClipTimeToken(seconds) {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${pad2(mins)}m${pad2(secs)}s`;
}

/**
 * Builds a sanitized `.wav` filename for an extracted loop clip.
 * @param {string} trackName
 * @param {number} startSec
 * @param {number} endSec
 * @param {Date} [now]
 * @returns {string}
 */
export function buildRecordingFilename(trackName, startSec, endSec, now = new Date()) {
  const raw = typeof trackName === 'string' ? trackName : '';
  const withoutExt = raw.replace(/\.mp3$/i, '');
  const sanitized = withoutExt
    .replace(/[/\\:*?"<>|\r\n\t]+/g, '_')
    .replace(/[\s_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36)
    .replace(/_+$/g, '');
  const base = sanitized || 'track';
  return `${base}_${formatClipTimeToken(startSec)}-${formatClipTimeToken(endSec)}_${formatDateToken(now)}.wav`;
}

/**
 * Serializes clip metadata to store in Google Drive file `description`.
 * @param {{ trackId?: string, trackName?: string, startSec: number, endSec: number }} info
 * @returns {string}
 */
export function buildRecordingMetadata({ trackId = '', trackName = '', startSec, endSec }) {
  const safeStart = Number.isFinite(startSec) ? Math.round(startSec * 10) / 10 : 0;
  const safeEnd = Number.isFinite(endSec) ? Math.round(endSec * 10) / 10 : 0;
  const durationSec = Math.max(0, Math.round((safeEnd - safeStart) * 10) / 10);
  return JSON.stringify({
    v: 1,
    trackId: String(trackId || ''),
    trackName: String(trackName || ''),
    startSec: safeStart,
    endSec: safeEnd,
    durationSec,
  });
}

/**
 * Parses a Drive recording file object into a normalized UI item.
 * Falls back safely when `description` is missing or malformed.
 * @param {object} file
 * @param {{ starred?: boolean, folderId?: string }} [options]
 */
export function parseRecordingMetadata(file, { starred = false, folderId = '' } = {}) {
  const id = String(file?.id || '');
  const name = String(file?.name || 'clip.wav');
  const size = Number(file?.size) || 0;
  const createdTime = typeof file?.createdTime === 'string' ? file.createdTime : '';
  const resolvedFolderId = String(
    folderId ||
      (Array.isArray(file?.parents) && typeof file.parents[0] === 'string' ? file.parents[0] : '')
  );

  let trackId = '';
  let trackName = name;
  let startSec = null;
  let endSec = null;
  let durationSec = null;

  if (typeof file?.description === 'string' && file.description.trim()) {
    try {
      const parsed = JSON.parse(file.description);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (typeof parsed.trackId === 'string') trackId = parsed.trackId;
        if (typeof parsed.trackName === 'string' && parsed.trackName) trackName = parsed.trackName;
        if (typeof parsed.startSec === 'number' && Number.isFinite(parsed.startSec)) {
          startSec = parsed.startSec;
        }
        if (typeof parsed.endSec === 'number' && Number.isFinite(parsed.endSec)) {
          endSec = parsed.endSec;
        }
        if (typeof parsed.durationSec === 'number' && Number.isFinite(parsed.durationSec)) {
          durationSec = parsed.durationSec;
        } else if (startSec !== null && endSec !== null && endSec >= startSec) {
          durationSec = Math.round((endSec - startSec) * 10) / 10;
        }
      }
    } catch {
      // Ignore invalid JSON descriptions and use defaults.
    }
  }

  return {
    id,
    name,
    size,
    createdTime,
    trackId,
    trackName,
    startSec,
    endSec,
    durationSec,
    starred: Boolean(starred),
    folderId: resolvedFolderId,
  };
}

/**
 * Merges regular and starred Drive recording file lists into a deduplicated,
 * newest-first list. Starred entries take precedence if an ID appears in both.
 * @param {Array<object>} regularFiles
 * @param {Array<object>} starredFiles
 * @param {{ regularFolderId?: string, starredFolderId?: string }} [options]
 */
export function mergeRecordingLists(
  regularFiles,
  starredFiles,
  { regularFolderId = '', starredFolderId = '' } = {}
) {
  const byId = new Map();

  if (Array.isArray(regularFiles)) {
    for (const file of regularFiles) {
      const parsed = parseRecordingMetadata(file, {
        starred: false,
        folderId: regularFolderId,
      });
      if (parsed.id) {
        byId.set(parsed.id, parsed);
      }
    }
  }

  if (Array.isArray(starredFiles)) {
    for (const file of starredFiles) {
      const parsed = parseRecordingMetadata(file, {
        starred: true,
        folderId: starredFolderId,
      });
      if (parsed.id) {
        byId.set(parsed.id, parsed);
      }
    }
  }

  const getTimestamp = (item) => {
    const ms = Date.parse(item?.createdTime || '');
    return Number.isFinite(ms) ? ms : 0;
  };

  return Array.from(byId.values()).sort((a, b) => getTimestamp(b) - getTimestamp(a));
}

/**
 * Filters a recordings list by view mode (`'all'`, `'regular'`, or `'starred'`).
 * @param {Array<object>} recordings
 * @param {'all' | 'regular' | 'starred'} [filter]
 */
export function filterRecordings(recordings, filter = 'all') {
  if (!Array.isArray(recordings)) return [];
  if (filter === 'starred') {
    return recordings.filter((item) => Boolean(item?.starred));
  }
  if (filter === 'regular') {
    return recordings.filter((item) => !item?.starred);
  }
  return [...recordings];
}

/**
 * Synchronizes a starred-folder SET/Round playback state with the current list
 * of starred recordings.
 *
 * - Before Round 1 has any completed sentences, adding/removing/renaming items
 *   refreshes Round 1 immediately so newly starred sentences join right away.
 * - Once Round 1 is underway (or in Round 2+), delegates to `syncFolderTracks`
 *   so newly starred items join the next round while removals update cleanly.
 *
 * @param {object | null} state
 * @param {Array<object>} starredRecordings
 * @param {{ folderId?: string, rng?: () => number }} [options]
 */
export function syncStarredRoundState(
  state,
  starredRecordings,
  { folderId = 'starred', rng = Math.random } = {}
) {
  const files = Array.isArray(starredRecordings)
    ? starredRecordings
        .filter((item) => item && typeof item.id === 'string' && item.id)
        .map((item) => ({
          id: item.id,
          name: item.trackName || item.name || item.id,
        }))
    : [];

  if (!state) {
    return {
      state: createInitialState(folderId, files, rng),
      changed: true,
      currentTrackRemoved: false,
      setAdvanced: false,
    };
  }

  const isFreshRoundOne =
    state.set_number === 1 &&
    state.set_ids.length === state.queue.length &&
    computeStats(state).totalPlayCount === 0;

  if (isFreshRoundOne) {
    const fileMap = new Map(files.map((f) => [f.id, f]));
    const existingSet = new Set(state.set_ids);
    const isSameSet =
      existingSet.size === fileMap.size &&
      Array.from(fileMap.entries()).every(
        ([id, file]) => existingSet.has(id) && state.tracks?.[id]?.name === file.name
      );

    if (isSameSet) {
      return {
        state,
        changed: false,
        currentTrackRemoved: false,
        setAdvanced: false,
      };
    }

    const prevHead = state.queue[0] || null;
    const fresh = createInitialState(folderId, files, rng);
    fresh.revision = (Number.isInteger(state.revision) ? state.revision : 0) + 1;
    return {
      state: fresh,
      changed: true,
      currentTrackRemoved: Boolean(prevHead && !fileMap.has(prevHead)),
      setAdvanced: false,
    };
  }

  const synced = syncFolderTracks(state, files, rng);
  return {
    state: synced.state,
    changed: synced.changed,
    currentTrackRemoved: synced.currentTrackRemoved,
    setAdvanced: synced.setAdvanced,
  };
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i += 1) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Slices, downmixes to mono, optionally downsamples, and encodes PCM float samples
 * into a standard 44-byte RIFF/WAVE 16-bit PCM byte array.
 *
 * @param {Array<Float32Array | number[]>} channelDataList
 * @param {number} sourceSampleRate
 * @param {number} startSec
 * @param {number} endSec
 * @param {{ targetSampleRate?: number }} [options]
 * @returns {{ wavBytes: Uint8Array, sampleRate: number, durationSec: number }}
 */
export function encodePcmToWav(
  channelDataList,
  sourceSampleRate,
  startSec,
  endSec,
  { targetSampleRate = DEFAULT_CLIP_SAMPLE_RATE } = {}
) {
  if (!Array.isArray(channelDataList) || channelDataList.length === 0) {
    throw new Error('오디오 채널 데이터가 비어 있습니다.');
  }
  if (!Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
    throw new Error('유효하지 않은 샘플레이트입니다.');
  }
  if (
    !Number.isFinite(startSec) ||
    !Number.isFinite(endSec) ||
    startSec < 0 ||
    endSec <= startSec
  ) {
    throw new Error('유효하지 않은 반복 구간입니다.');
  }
  if (endSec - startSec > MAX_CLIP_DURATION_SECONDS) {
    throw new Error('구간 녹음은 최대 3분까지 지원합니다.');
  }

  const numChannels = channelDataList.length;
  const totalSamples = channelDataList[0].length;
  const startIdx = Math.max(0, Math.floor(startSec * sourceSampleRate));
  const endIdx = Math.min(totalSamples, Math.ceil(endSec * sourceSampleRate));
  const sliceLen = endIdx - startIdx;

  if (sliceLen < 1) {
    throw new Error('선택한 구간에 오디오 데이터가 없습니다.');
  }

  // Mix all channels down to mono float32 for compact storage.
  const mono = new Float32Array(sliceLen);
  for (let ch = 0; ch < numChannels; ch += 1) {
    const src = channelDataList[ch];
    for (let i = 0; i < sliceLen; i += 1) {
      mono[i] += (src[startIdx + i] || 0) / numChannels;
    }
  }

  // Linear downsample if sourceSampleRate > targetSampleRate.
  const safeTarget =
    Number.isFinite(targetSampleRate) && targetSampleRate > 0
      ? targetSampleRate
      : sourceSampleRate;
  let outSamples = mono;
  let outSampleRate = Math.round(sourceSampleRate);

  if (sourceSampleRate > safeTarget) {
    const ratio = sourceSampleRate / safeTarget;
    const outLength = Math.max(1, Math.round(sliceLen / ratio));
    const resampled = new Float32Array(outLength);
    for (let i = 0; i < outLength; i += 1) {
      const pos = i * ratio;
      const idx0 = Math.min(sliceLen - 1, Math.floor(pos));
      const idx1 = Math.min(sliceLen - 1, idx0 + 1);
      const frac = pos - idx0;
      resampled[i] = mono[idx0] * (1 - frac) + mono[idx1] * frac;
    }
    outSamples = resampled;
    outSampleRate = Math.round(safeTarget);
  }

  const outLength = outSamples.length;
  const dataByteLength = outLength * 2; // 16-bit mono
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, outSampleRate, true);
  view.setUint32(28, outSampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < outLength; i += 1) {
    const clamped = Math.max(-1, Math.min(1, outSamples[i]));
    const sampleInt16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, sampleInt16, true);
    offset += 2;
  }

  return {
    wavBytes: new Uint8Array(buffer),
    sampleRate: outSampleRate,
    durationSec: outLength / outSampleRate,
  };
}

/**
 * Decodes an MP3 Blob in the browser Web Audio API and extracts `[startSec, endSec]`
 * as a mono 16-bit WAV Blob. Always closes the AudioContext in `finally`.
 *
 * @param {Blob} mp3Blob
 * @param {number} startSec
 * @param {number} endSec
 * @returns {Promise<{ blob: Blob, sampleRate: number, durationSec: number }>}
 */
export async function extractAudioClipBlob(mp3Blob, startSec, endSec) {
  if (!mp3Blob) {
    throw new Error('원본 음원 데이터가 없습니다.');
  }
  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('이 브라우저는 오디오 구간 추출(Web Audio API)을 지원하지 않습니다.');
  }

  const audioCtx = new AudioCtx();
  try {
    const arrayBuffer = await mp3Blob.arrayBuffer();
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
    const channels = [];
    for (let ch = 0; ch < audioBuffer.numberOfChannels; ch += 1) {
      channels.push(audioBuffer.getChannelData(ch));
    }
    const { wavBytes, sampleRate, durationSec } = encodePcmToWav(
      channels,
      audioBuffer.sampleRate,
      startSec,
      endSec
    );
    return {
      blob: new Blob([wavBytes], { type: 'audio/wav' }),
      sampleRate,
      durationSec,
    };
  } finally {
    await audioCtx.close().catch(() => {});
  }
}
