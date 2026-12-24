/**
 * Pure state transition module for SetShuffle.
 *
 * ZERO dependencies on DOM, network, IndexedDB, or browser APIs so all state
 * rules can be tested deterministically with `node --test`.
 *
 * Schema (play_history.json):
 * {
 *   version: 1,
 *   revision: 0,
 *   folder_id: "...",
 *   set_number: 1,
 *   set_ids: ["fileId..."],
 *   queue: ["remaining fileId..., first is current"],
 *   tracks: { "<fileId>": { name: "a.mp3", play_count: 0 } }
 * }
 *
 * Completed tracks are derived solely from `set_ids` minus `queue`.
 * Do NOT store a duplicate completed list or flag field.
 */

export const HISTORY_VERSION = 1;

/**
 * Deep-clones a SetShuffle history state object.
 * @param {object} state
 * @returns {object}
 */
export function cloneState(state) {
  const tracks = {};
  if (state && state.tracks && typeof state.tracks === 'object') {
    for (const [id, entry] of Object.entries(state.tracks)) {
      tracks[id] = {
        name: entry.name,
        play_count: entry.play_count,
      };
    }
  }
  const cloned = {
    version: state.version,
    revision: state.revision,
    folder_id: state.folder_id,
    set_number: state.set_number,
    set_ids: Array.isArray(state.set_ids) ? [...state.set_ids] : [],
    queue: Array.isArray(state.queue) ? [...state.queue] : [],
    tracks,
  };
  const pos = state?.playback_position;
  if (
    pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    typeof pos.track_id === 'string' &&
    pos.track_id &&
    typeof pos.seconds === 'number' &&
    Number.isFinite(pos.seconds) &&
    pos.seconds >= 0
  ) {
    cloned.playback_position = {
      track_id: pos.track_id,
      seconds: pos.seconds,
    };
  }
  return cloned;
}

/**
 * Deduplicates an array of `{ id, name }` MP3 entries by `id`, keeping the latest name.
 * @param {Array<{ id: string, name: string }>} mp3Files
 * @returns {Array<{ id: string, name: string }>}
 */
function deduplicateMp3Files(mp3Files) {
  const map = new Map();
  if (!Array.isArray(mp3Files)) return [];
  for (const file of mp3Files) {
    if (!file || typeof file.id !== 'string' || !file.id) continue;
    map.set(file.id, {
      id: file.id,
      name: typeof file.name === 'string' && file.name ? file.name : file.id,
    });
  }
  return Array.from(map.values());
}

/**
 * Checks whether two string arrays have identical length and element order.
 * @param {string[]} a
 * @param {string[]} b
 * @returns {boolean}
 */
function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Returns a new shuffled array using the Fisher-Yates algorithm.
 * Does not mutate the input array.
 * @template T
 * @param {T[]} ids
 * @param {() => number} [rng]
 * @returns {T[]}
 */
export function shuffleFisherYates(ids, rng = Math.random) {
  const result = Array.isArray(ids) ? [...ids] : [];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const raw = rng();
    const bounded = Math.min(Math.max(raw, 0), 0.999999999999);
    const j = Math.floor(bounded * (i + 1));
    const temp = result[i];
    result[i] = result[j];
    result[j] = temp;
  }
  return result;
}

/**
 * Validates a parsed `play_history.json` object against the schema.
 * @param {unknown} data
 * @param {string | null} [expectedFolderId]
 * @returns {{ valid: boolean, reason?: string }}
 */
export function validateHistoryData(data, expectedFolderId = null) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { valid: false, reason: 'JSON 최상위 구조가 객체가 아닙니다.' };
  }
  if (data.version !== HISTORY_VERSION) {
    return { valid: false, reason: `지원하지 않는 version입니다: ${String(data.version)}` };
  }
  if (!Number.isInteger(data.revision) || data.revision < 0) {
    return { valid: false, reason: 'revision이 0 이상의 정수가 아닙니다.' };
  }
  if (typeof data.folder_id !== 'string' || !data.folder_id) {
    return { valid: false, reason: 'folder_id가 비어 있거나 문자열이 아닙니다.' };
  }
  if (expectedFolderId && data.folder_id !== expectedFolderId) {
    return { valid: false, reason: '기록 파일의 folder_id가 현재 선택한 폴더와 일치하지 않습니다.' };
  }
  if (!Number.isInteger(data.set_number) || data.set_number < 1) {
    return { valid: false, reason: 'set_number가 1 이상의 정수가 아닙니다.' };
  }
  if (!Array.isArray(data.set_ids) || !Array.isArray(data.queue)) {
    return { valid: false, reason: 'set_ids 또는 queue가 배열이 아닙니다.' };
  }
  if (!data.tracks || typeof data.tracks !== 'object' || Array.isArray(data.tracks)) {
    return { valid: false, reason: 'tracks가 객체가 아닙니다.' };
  }

  for (const [id, entry] of Object.entries(data.tracks)) {
    if (!id || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { valid: false, reason: `tracks 항목이 손상되었습니다: ${id}` };
    }
    if (typeof entry.name !== 'string') {
      return { valid: false, reason: `tracks[${id}].name이 문자열이 아닙니다.` };
    }
    if (!Number.isInteger(entry.play_count) || entry.play_count < 0) {
      return { valid: false, reason: `tracks[${id}].play_count가 0 이상의 정수가 아닙니다.` };
    }
  }

  const setIdSet = new Set();
  for (const id of data.set_ids) {
    if (typeof id !== 'string' || !id) {
      return { valid: false, reason: 'set_ids에 유효하지 않은 파일 ID가 포함되어 있습니다.' };
    }
    if (setIdSet.has(id)) {
      return { valid: false, reason: `set_ids에 중복 ID가 있습니다: ${id}` };
    }
    if (!Object.prototype.hasOwnProperty.call(data.tracks, id)) {
      return { valid: false, reason: `set_ids의 ID(${id})가 tracks에 없습니다.` };
    }
    setIdSet.add(id);
  }

  const queueIdSet = new Set();
  for (const id of data.queue) {
    if (typeof id !== 'string' || !id) {
      return { valid: false, reason: 'queue에 유효하지 않은 파일 ID가 포함되어 있습니다.' };
    }
    if (queueIdSet.has(id)) {
      return { valid: false, reason: `queue에 중복 ID가 있습니다: ${id}` };
    }
    if (!setIdSet.has(id)) {
      return { valid: false, reason: `queue의 ID(${id})가 set_ids에 없습니다.` };
    }
    queueIdSet.add(id);
  }

  if (data.playback_position !== undefined && data.playback_position !== null) {
    const pos = data.playback_position;
    if (typeof pos !== 'object' || Array.isArray(pos)) {
      return { valid: false, reason: 'playback_position이 객체가 아닙니다.' };
    }
    if (typeof pos.track_id !== 'string' || !pos.track_id) {
      return { valid: false, reason: 'playback_position.track_id가 비어 있거나 문자열이 아닙니다.' };
    }
    if (typeof pos.seconds !== 'number' || !Number.isFinite(pos.seconds) || pos.seconds < 0) {
      return { valid: false, reason: 'playback_position.seconds가 0 이상의 유효한 숫자가 아닙니다.' };
    }
  }

  return { valid: true };
}

/**
 * Returns saved playback seconds for `trackId` if present and matching, else 0.
 * @param {object | null} state
 * @param {string | null} trackId
 * @returns {number}
 */
export function getSavedPlaybackPosition(state, trackId) {
  const pos = state?.playback_position;
  if (
    pos &&
    typeof pos === 'object' &&
    trackId &&
    pos.track_id === trackId &&
    typeof pos.seconds === 'number' &&
    Number.isFinite(pos.seconds) &&
    pos.seconds > 0
  ) {
    return pos.seconds;
  }
  return 0;
}

/**
 * Updates `playback_position` for the current head track (`queue[0]`).
 * Rounds to 0.1s, skips deltas smaller than 0.5s, and clears if `< 0.5s`.
 * @param {object | null} state
 * @param {string | null} trackId
 * @param {number} seconds
 * @returns {{ state: object | null, changed: boolean }}
 */
export function updatePlaybackPosition(state, trackId, seconds) {
  if (
    !state ||
    !trackId ||
    typeof seconds !== 'number' ||
    !Number.isFinite(seconds) ||
    seconds < 0 ||
    state.queue?.[0] !== trackId
  ) {
    return { state, changed: false };
  }

  const rounded = Math.round(seconds * 10) / 10;
  if (rounded < 0.5) {
    if (!state.playback_position) {
      return { state, changed: false };
    }
    const next = cloneState(state);
    delete next.playback_position;
    next.revision += 1;
    return { state: next, changed: true };
  }

  if (
    state.playback_position?.track_id === trackId &&
    Math.abs(state.playback_position.seconds - rounded) < 0.5
  ) {
    return { state, changed: false };
  }

  const next = cloneState(state);
  next.playback_position = { track_id: trackId, seconds: rounded };
  next.revision += 1;
  return { state: next, changed: true };
}

/**
 * Compares two normalized history states for exact structural equality.
 * @param {object | null} a
 * @param {object | null} b
 * @returns {boolean}
 */
export function areStatesEqual(a, b) {
  if (!a || !b) return false;
  return JSON.stringify(cloneState(a)) === JSON.stringify(cloneState(b));
}

/**
 * Creates a brand-new history state for a folder.
 * When `mp3Files` is empty, no SET tracks or queue entries are created.
 * @param {string} folderId
 * @param {Array<{ id: string, name: string }>} mp3Files
 * @param {() => number} [rng]
 * @returns {object}
 */
export function createInitialState(folderId, mp3Files, rng = Math.random) {
  const uniqueFiles = deduplicateMp3Files(mp3Files);
  const tracks = {};
  for (const file of uniqueFiles) {
    tracks[file.id] = { name: file.name, play_count: 0 };
  }

  if (uniqueFiles.length === 0) {
    return {
      version: HISTORY_VERSION,
      revision: 0,
      folder_id: folderId,
      set_number: 1,
      set_ids: [],
      queue: [],
      tracks: {},
    };
  }

  const setIds = uniqueFiles.map((f) => f.id);
  return {
    version: HISTORY_VERSION,
    revision: 0,
    folder_id: folderId,
    set_number: 1,
    set_ids: setIds,
    queue: shuffleFisherYates(setIds, rng),
    tracks,
  };
}

/**
 * Synchronizes the current history state with a COMPLETE folder MP3 snapshot.
 *
 * Rules:
 * - Renamed files update `tracks[id].name` while preserving `play_count`.
 * - Newly added files are registered in `tracks` (`play_count: 0`) and only
 *   enter the active rotation on the NEXT SET (unless the previous SET was
 *   empty with 0 tracks).
 * - Deleted/removed files are removed from `set_ids` and `queue` (historical
 *   `play_count` remains preserved in `tracks`).
 * - If removing files empties `queue` while at least 1 MP3 remains in the
 *   folder, `set_number` increments and a new SET + queue are built in the
 *   same calculation.
 * - If the folder now has 0 MP3s, `set_ids` and `queue` are cleared without
 *   incrementing `set_number`.
 *
 * @param {object} state
 * @param {Array<{ id: string, name: string }>} mp3Files
 * @param {() => number} [rng]
 * @returns {{
 *   state: object,
 *   changed: boolean,
 *   currentTrackChanged: boolean,
 *   currentTrackRemoved: boolean,
 *   setAdvanced: boolean,
 *   emptyFolder: boolean,
 * }}
 */
export function syncFolderTracks(state, mp3Files, rng = Math.random) {
  const uniqueFiles = deduplicateMp3Files(mp3Files);
  const fileMap = new Map(uniqueFiles.map((f) => [f.id, f]));
  const next = cloneState(state);

  const prevHead = state.queue.length > 0 ? state.queue[0] : null;
  let dataChanged = false;

  // Update names for existing files and register newly added files (play_count: 0).
  for (const file of uniqueFiles) {
    if (!Object.prototype.hasOwnProperty.call(next.tracks, file.id)) {
      next.tracks[file.id] = { name: file.name, play_count: 0 };
      dataChanged = true;
    } else if (next.tracks[file.id].name !== file.name) {
      next.tracks[file.id].name = file.name;
      dataChanged = true;
    }
  }

  // Remove deleted/excluded files from set_ids and queue.
  const filteredSetIds = next.set_ids.filter((id) => fileMap.has(id));
  const filteredQueue = next.queue.filter((id) => fileMap.has(id));

  if (!arraysEqual(filteredSetIds, next.set_ids)) {
    next.set_ids = filteredSetIds;
    dataChanged = true;
  }
  if (!arraysEqual(filteredQueue, next.queue)) {
    next.queue = filteredQueue;
    dataChanged = true;
  }

  const currentTrackRemoved = prevHead !== null && !fileMap.has(prevHead);
  let setAdvanced = false;
  let emptyFolder = false;

  if (uniqueFiles.length === 0) {
    // 0 MP3s: do NOT create a SET or increment set_number.
    if (next.set_ids.length !== 0 || next.queue.length !== 0) {
      next.set_ids = [];
      next.queue = [];
      dataChanged = true;
    }
    emptyFolder = true;
  } else if (state.set_ids.length === 0 && state.queue.length === 0) {
    // Previously empty folder now has MP3s: populate current SET without bumping set_number.
    const setIds = uniqueFiles.map((f) => f.id);
    next.set_ids = setIds;
    next.queue = shuffleFisherYates(setIds, rng);
    dataChanged = true;
  } else if (next.queue.length === 0) {
    // Deletions drained the remaining queue while MP3s still exist: advance to next SET immediately.
    const setIds = uniqueFiles.map((f) => f.id);
    next.set_number += 1;
    next.set_ids = setIds;
    next.queue = shuffleFisherYates(setIds, rng);
    setAdvanced = true;
    dataChanged = true;
  }

  const nextHead = next.queue.length > 0 ? next.queue[0] : null;
  const currentTrackChanged = prevHead !== nextHead;

  if (next.playback_position && (!nextHead || next.playback_position.track_id !== nextHead)) {
    delete next.playback_position;
    dataChanged = true;
  }

  if (dataChanged) {
    next.revision += 1;
    return {
      state: next,
      changed: true,
      currentTrackChanged,
      currentTrackRemoved,
      setAdvanced,
      emptyFolder,
    };
  }

  return {
    state,
    changed: false,
    currentTrackChanged: false,
    currentTrackRemoved: false,
    setAdvanced: false,
    emptyFolder,
  };
}

/**
 * Handles an `<audio>` `ended` event strictly for `queue[0]`.
 *
 * - Ignored when `isReplayingPrevious` is true (`action: 'resume_current_queue_head'`).
 * - Ignored when `endedTrackId !== state.queue[0]` (guards duplicate `ended` calls).
 * - When completing the last track in `queue`, increments `set_number` and builds
 *   the new `set_ids` + Fisher-Yates `queue` in the SAME calculation if at least
 *   one MP3 exists; otherwise leaves `set_number` unchanged with empty lists.
 *
 * @param {object} state
 * @param {string} endedTrackId
 * @param {Array<{ id: string, name: string }> | null} [latestMp3Files]
 * @param {{ isReplayingPrevious?: boolean, rng?: () => number }} [options]
 * @returns {{ state: object, changed: boolean, setAdvanced: boolean, action: string }}
 */
export function finishTrack(state, endedTrackId, latestMp3Files = null, options = {}) {
  const { isReplayingPrevious = false, rng = Math.random } = options;

  if (isReplayingPrevious) {
    return {
      state,
      changed: false,
      setAdvanced: false,
      action: 'resume_current_queue_head',
    };
  }

  if (!state || state.queue.length === 0 || state.queue[0] !== endedTrackId) {
    return {
      state,
      changed: false,
      setAdvanced: false,
      action: 'ignored',
    };
  }

  const next = cloneState(state);
  if (!Object.prototype.hasOwnProperty.call(next.tracks, endedTrackId)) {
    next.tracks[endedTrackId] = { name: endedTrackId, play_count: 0 };
  }
  next.tracks[endedTrackId].play_count += 1;
  next.queue.shift();
  delete next.playback_position;
  next.revision += 1;

  let setAdvanced = false;
  if (next.queue.length === 0) {
    const candidates = Array.isArray(latestMp3Files)
      ? deduplicateMp3Files(latestMp3Files)
      : next.set_ids.map((id) => ({
          id,
          name: next.tracks[id]?.name || id,
        }));

    for (const file of candidates) {
      if (!Object.prototype.hasOwnProperty.call(next.tracks, file.id)) {
        next.tracks[file.id] = { name: file.name, play_count: 0 };
      } else {
        next.tracks[file.id].name = file.name;
      }
    }

    if (candidates.length >= 1) {
      const setIds = candidates.map((f) => f.id);
      next.set_number += 1;
      next.set_ids = setIds;
      next.queue = shuffleFisherYates(setIds, rng);
      setAdvanced = true;
    } else {
      // 0 MP3s: never create a SET or increment set_number.
      next.set_ids = [];
      next.queue = [];
    }
  }

  let action = 'next_track';
  if (setAdvanced) {
    action = 'next_set';
  } else if (next.queue.length === 0) {
    action = 'empty';
  }

  return {
    state: next,
    changed: true,
    setAdvanced,
    action,
  };
}

/**
 * Handles the "Next Track" (skip) button without incrementing play_count.
 *
 * - While replaying previous track: exits replay and restarts `queue[0]` without moving it.
 * - With 0 tracks: no-op.
 * - With 1 track: keeps count & queue unchanged and signals `restart_current`.
 * - With 2+ tracks: moves `queue[0]` to the end of `queue` and increments `revision`.
 *
 * @param {object} state
 * @param {{ isReplayingPrevious?: boolean }} [options]
 * @returns {{ state: object, changed: boolean, action: string, skippedTrackId: string | null }}
 */
export function skipTrack(state, options = {}) {
  const { isReplayingPrevious = false } = options;

  if (isReplayingPrevious) {
    return {
      state,
      changed: false,
      action: 'resume_current_queue_head',
      skippedTrackId: null,
    };
  }

  if (!state || state.queue.length === 0) {
    return {
      state,
      changed: false,
      action: 'empty',
      skippedTrackId: null,
    };
  }

  if (state.queue.length === 1) {
    return {
      state,
      changed: false,
      action: 'restart_current',
      skippedTrackId: null,
    };
  }

  const next = cloneState(state);
  const skippedTrackId = next.queue.shift();
  next.queue.push(skippedTrackId);
  delete next.playback_position;
  next.revision += 1;

  return {
    state: next,
    changed: true,
    action: 'skipped',
    skippedTrackId,
  };
}

/**
 * Resets play history back to SET 1 and play_count 0 while incrementing `revision`
 * so optimistic conflict detection across devices/backups stays monotonic.
 * @param {object} state
 * @param {Array<{ id: string, name: string }> | null} [latestMp3Files]
 * @param {() => number} [rng]
 * @returns {{ state: object, changed: boolean }}
 */
export function resetHistory(state, latestMp3Files = null, rng = Math.random) {
  const candidates = Array.isArray(latestMp3Files)
    ? deduplicateMp3Files(latestMp3Files)
    : Object.entries(state?.tracks || {}).map(([id, entry]) => ({
        id,
        name: entry.name,
      }));

  const tracks = {};
  if (state && state.tracks && typeof state.tracks === 'object') {
    for (const [id, entry] of Object.entries(state.tracks)) {
      tracks[id] = { name: entry.name, play_count: 0 };
    }
  }
  for (const file of candidates) {
    tracks[file.id] = { name: file.name, play_count: 0 };
  }

  const setIds = candidates.map((f) => f.id);
  const next = {
    version: HISTORY_VERSION,
    revision: (Number.isInteger(state?.revision) ? state.revision : 0) + 1,
    folder_id: state.folder_id,
    set_number: 1,
    set_ids: setIds,
    queue: setIds.length > 0 ? shuffleFisherYates(setIds, rng) : [],
    tracks,
  };

  return { state: next, changed: true };
}

/**
 * Computes derived playback statistics directly from the state without
 * duplicating completion fields in storage.
 * @param {object | null} state
 */
export function computeStats(state) {
  if (!state) {
    return {
      setNumber: 0,
      completedCount: 0,
      totalInSet: 0,
      remainingCount: 0,
      currentTrackId: null,
      currentTrackName: '',
      currentTrackPlayCount: 0,
      totalPlayCount: 0,
    };
  }

  const totalInSet = state.set_ids.length;
  const remainingCount = state.queue.length;
  const completedCount = Math.max(0, totalInSet - remainingCount);
  const currentTrackId = state.queue[0] ?? null;
  const currentTrack = currentTrackId ? state.tracks[currentTrackId] : null;
  const totalPlayCount = Object.values(state.tracks || {}).reduce(
    (sum, entry) => sum + (Number.isInteger(entry?.play_count) ? entry.play_count : 0),
    0
  );

  return {
    setNumber: state.set_number,
    completedCount,
    totalInSet,
    remainingCount,
    currentTrackId,
    currentTrackName: currentTrack?.name ?? '',
    currentTrackPlayCount: currentTrack?.play_count ?? 0,
    totalPlayCount,
  };
}
