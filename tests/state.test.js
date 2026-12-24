import test from 'node:test';
import assert from 'node:assert/strict';

import {
  areStatesEqual,
  computeStats,
  createInitialState,
  finishTrack,
  getSavedPlaybackPosition,
  resetHistory,
  shuffleFisherYates,
  skipTrack,
  syncFolderTracks,
  updatePlaybackPosition,
  validateHistoryData,
} from '../js/state.js';

function makeDeterministicRng(values) {
  let idx = 0;
  return () => {
    const val = values[idx % values.length];
    idx += 1;
    return val;
  };
}

test('3곡 폴더: 한 SET에서 각 곡이 정확히 한 번씩 완료되고 즉시 다음 SET으로 전환', () => {
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
    { id: 'f3', name: 'c.mp3' },
  ];
  const rng = makeDeterministicRng([0.1, 0.7, 0.4, 0.9]);
  let state = createInitialState('folder-1', files, rng);

  assert.equal(state.version, 1);
  assert.equal(state.set_number, 1);
  assert.equal(state.set_ids.length, 3);
  assert.equal(state.queue.length, 3);
  assert.equal('completed' in state, false, '완료 여부를 중복 필드로 저장하지 않아야 함');
  assert.equal(validateHistoryData(state, 'folder-1').valid, true);

  const firstOrder = [...state.queue];
  const played = [];

  for (let i = 0; i < 3; i += 1) {
    const currentId = state.queue[0];
    played.push(currentId);
    const res = finishTrack(state, currentId, files, { rng });
    assert.equal(res.changed, true);
    state = res.state;

    if (i < 2) {
      assert.equal(res.setAdvanced, false);
      assert.equal(state.set_number, 1);
      const stats = computeStats(state);
      assert.equal(stats.completedCount, i + 1);
      assert.equal(stats.totalInSet, 3);
    } else {
      // 3번째 곡 완료 시 같은 계산 안에서 SET 2와 새 queue가 생성되어야 함
      assert.equal(res.setAdvanced, true);
      assert.equal(res.action, 'next_set');
      assert.equal(state.set_number, 2);
      assert.equal(state.set_ids.length, 3);
      assert.equal(state.queue.length, 3);
      assert.deepEqual([...state.queue].sort(), ['f1', 'f2', 'f3']);
      const stats = computeStats(state);
      assert.equal(stats.completedCount, 0);
      assert.equal(stats.totalPlayCount, 3);
    }
  }

  assert.deepEqual([...played].sort(), [...firstOrder].sort());
  for (const id of ['f1', 'f2', 'f3']) {
    assert.equal(state.tracks[id].play_count, 1);
  }
});

test('건너뛰기("다음 곡")는 play_count를 증가시키지 않고 현재 곡을 queue 맨 뒤로 이동', () => {
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
    { id: 'f3', name: 'c.mp3' },
  ];
  const state = createInitialState('folder-1', files, () => 0.99);
  const originalQueue = [...state.queue];
  const res = skipTrack(state);

  assert.equal(res.changed, true);
  assert.equal(res.action, 'skipped');
  assert.equal(res.skippedTrackId, originalQueue[0]);
  assert.deepEqual(res.state.queue, [originalQueue[1], originalQueue[2], originalQueue[0]]);
  assert.equal(res.state.revision, state.revision + 1);
  assert.equal(res.state.tracks[originalQueue[0]].play_count, 0);
  assert.equal(computeStats(res.state).totalPlayCount, 0);
});

test('이전 곡(isReplayingPrevious=true) 종료 및 다음 곡 호출은 횟수와 queue를 바꾸지 않음', () => {
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
    { id: 'f3', name: 'c.mp3' },
  ];
  const state = createInitialState('folder-1', files, () => 0.99);

  // 이전 곡 재생이 끝나서 ended 이벤트가 발생한 상황
  const endRes = finishTrack(state, state.queue[0], files, { isReplayingPrevious: true });
  assert.equal(endRes.changed, false);
  assert.equal(endRes.setAdvanced, false);
  assert.equal(endRes.action, 'resume_current_queue_head');
  assert.deepEqual(endRes.state, state);

  // 이전 곡 재생 중 다른 곡 ID로 ended가 와도 무시
  const endOtherRes = finishTrack(state, 'f3', files, { isReplayingPrevious: true });
  assert.equal(endOtherRes.changed, false);
  assert.equal(endOtherRes.action, 'resume_current_queue_head');

  // 이전 곡 재생 중 "다음 곡"은 queue[0]을 뒤로 보내지 않고 재시작 신호만 반환
  const skipRes = skipTrack(state, { isReplayingPrevious: true });
  assert.equal(skipRes.changed, false);
  assert.equal(skipRes.action, 'resume_current_queue_head');
  assert.deepEqual(skipRes.state, state);
});

test('ended가 중복 호출되어도 같은 곡이 두 번 처리되지 않음 (2곡 이상)', () => {
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
  ];
  const state = createInitialState('folder-1', files, () => 0.99);
  const currentId = state.queue[0];

  const first = finishTrack(state, currentId, files);
  assert.equal(first.changed, true);
  assert.equal(first.state.tracks[currentId].play_count, 1);

  const duplicate = finishTrack(first.state, currentId, files);
  assert.equal(duplicate.changed, false);
  assert.equal(duplicate.action, 'ignored');
  assert.equal(duplicate.state.tracks[currentId].play_count, 1);
  assert.equal(duplicate.state.revision, first.state.revision);
  assert.equal(duplicate.state.queue.length, 1);
});

test('1곡 폴더: 완료 시 매번 SET 전환, 다음 곡은 횟수 불변 재시작', () => {
  const files = [{ id: 'solo', name: 'only.mp3' }];
  let state = createInitialState('folder-solo', files);

  const skipRes = skipTrack(state);
  assert.equal(skipRes.changed, false);
  assert.equal(skipRes.action, 'restart_current');
  assert.equal(skipRes.state.tracks.solo.play_count, 0);

  const finish1 = finishTrack(state, 'solo', files);
  assert.equal(finish1.changed, true);
  assert.equal(finish1.setAdvanced, true);
  assert.equal(finish1.state.set_number, 2);
  assert.deepEqual(finish1.state.queue, ['solo']);
  assert.equal(finish1.state.tracks.solo.play_count, 1);
});

test('0곡 폴더: SET을 만들거나 set_number를 올리지 않음', () => {
  const emptyState = createInitialState('folder-empty', []);
  assert.equal(emptyState.set_number, 1);
  assert.deepEqual(emptyState.set_ids, []);
  assert.deepEqual(emptyState.queue, []);

  const syncRes = syncFolderTracks(emptyState, []);
  assert.equal(syncRes.changed, false);
  assert.equal(syncRes.emptyFolder, true);
  assert.equal(syncRes.state.set_number, 1);

  const finishRes = finishTrack(emptyState, 'missing', []);
  assert.equal(finishRes.changed, false);
  assert.equal(finishRes.state.set_number, 1);
});

test('SET 도중 파일 추가: 진행 중인 SET에는 미포함, 다음 SET부터 play_count 0으로 포함', () => {
  const initialFiles = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
  ];
  let state = createInitialState('folder-1', initialFiles, () => 0.99);

  const addedFiles = [...initialFiles, { id: 'f3', name: 'new.mp3' }];
  const syncRes = syncFolderTracks(state, addedFiles, () => 0.5);
  state = syncRes.state;

  assert.equal(syncRes.changed, true);
  assert.deepEqual(state.set_ids, ['f1', 'f2']);
  assert.equal(state.queue.includes('f3'), false);
  assert.deepEqual(state.tracks.f3, { name: 'new.mp3', play_count: 0 });

  // 현재 SET 2곡을 완료하면 다음 SET(SET 2)에 f3 포함
  state = finishTrack(state, state.queue[0], addedFiles).state;
  const set2Res = finishTrack(state, state.queue[0], addedFiles);
  assert.equal(set2Res.setAdvanced, true);
  assert.equal(set2Res.state.set_number, 2);
  assert.deepEqual([...set2Res.state.set_ids].sort(), ['f1', 'f2', 'f3']);
  assert.equal(set2Res.state.tracks.f3.play_count, 0);
});

test('SET 도중 파일 삭제: 현재 곡 삭제, queue 고갈 시 즉시 다음 SET, 전체 삭제 시 0곡 유지', () => {
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
    { id: 'f3', name: 'c.mp3' },
  ];
  let state = createInitialState('folder-1', files, () => 0.99);
  // queue is ['f1', 'f2', 'f3']

  // 현재 재생 중인 f1 삭제 -> f2가 즉시 queue[0]
  const removeCurrent = syncFolderTracks(state, [
    { id: 'f2', name: 'b.mp3' },
    { id: 'f3', name: 'c.mp3' },
  ]);
  assert.equal(removeCurrent.currentTrackRemoved, true);
  assert.equal(removeCurrent.currentTrackChanged, true);
  assert.equal(removeCurrent.setAdvanced, false);
  assert.deepEqual(removeCurrent.state.queue, ['f2', 'f3']);
  state = removeCurrent.state;

  // f2 완료 후 queue=['f3']
  state = finishTrack(state, 'f2', [
    { id: 'f2', name: 'b.mp3' },
    { id: 'f3', name: 'c.mp3' },
  ]).state;
  assert.deepEqual(state.queue, ['f3']);

  // 마지막 남은 queue[0]='f3' 삭제, 폴더에는 f2가 남아 있음 -> 즉시 SET 2로 전환
  const drainToNextSet = syncFolderTracks(state, [{ id: 'f2', name: 'b.mp3' }]);
  assert.equal(drainToNextSet.currentTrackRemoved, true);
  assert.equal(drainToNextSet.setAdvanced, true);
  assert.equal(drainToNextSet.state.set_number, 2);
  assert.deepEqual(drainToNextSet.state.set_ids, ['f2']);
  assert.deepEqual(drainToNextSet.state.queue, ['f2']);
  assert.equal(drainToNextSet.state.tracks.f2.play_count, 1);

  // 모든 파일 삭제 -> 0곡 상태, set_number는 2로 유지
  const removeAll = syncFolderTracks(drainToNextSet.state, []);
  assert.equal(removeAll.emptyFolder, true);
  assert.equal(removeAll.state.set_number, 2);
  assert.deepEqual(removeAll.state.set_ids, []);
  assert.deepEqual(removeAll.state.queue, []);
});

test('파일 이름 변경: 파일 ID 기준으로 이름만 갱신되고 play_count 및 queue 순서 유지', () => {
  const files = [
    { id: 'f1', name: 'old_a.mp3' },
    { id: 'f2', name: 'old_b.mp3' },
  ];
  let state = createInitialState('folder-1', files, () => 0.99);
  state = finishTrack(state, 'f1', files).state;
  assert.equal(state.tracks.f1.play_count, 1);

  const renamed = [
    { id: 'f1', name: 'renamed_a.mp3' },
    { id: 'f2', name: 'renamed_b.mp3' },
  ];
  const syncRes = syncFolderTracks(state, renamed);
  assert.equal(syncRes.changed, true);
  assert.equal(syncRes.currentTrackChanged, false);
  assert.equal(syncRes.state.tracks.f1.name, 'renamed_a.mp3');
  assert.equal(syncRes.state.tracks.f1.play_count, 1);
  assert.deepEqual(syncRes.state.queue, state.queue);
});

test('기록 초기화: set_number 1, play_count 0, revision 증가', () => {
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
  ];
  let state = createInitialState('folder-1', files, () => 0.99);
  state = finishTrack(state, 'f1', files).state;
  state = finishTrack(state, 'f2', files).state;
  assert.equal(state.set_number, 2);

  const prevRev = state.revision;
  const resetRes = resetHistory(state, files, () => 0.1);
  assert.equal(resetRes.state.set_number, 1);
  assert.equal(resetRes.state.revision, prevRev + 1);
  assert.equal(resetRes.state.tracks.f1.play_count, 0);
  assert.equal(resetRes.state.tracks.f2.play_count, 0);
  assert.equal(resetRes.state.queue.length, 2);
});

test('Fisher-Yates 셔플은 원본 배열을 변경하지 않음', () => {
  const original = ['a', 'b', 'c', 'd'];
  const shuffled = shuffleFisherYates(original, makeDeterministicRng([0.1, 0.2, 0.3]));
  assert.deepEqual(original, ['a', 'b', 'c', 'd']);
  assert.deepEqual([...shuffled].sort(), original);
});

test('재생 위치(playback_position) 저장·반올림·중복 방지·검증', () => {
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
  ];
  const initial = createInitialState('folder-1', files, () => 0.99);
  const headId = initial.queue[0];
  const otherId = initial.queue[1];

  assert.equal(getSavedPlaybackPosition(initial, headId), 0);
  assert.equal(validateHistoryData(initial, 'folder-1').valid, true);

  // 현재 곡(queue[0])이 아닌 곡은 무시
  const wrongTrack = updatePlaybackPosition(initial, otherId, 42.3);
  assert.equal(wrongTrack.changed, false);
  assert.equal(wrongTrack.state, initial);

  // 0.1초 단위 반올림 저장
  const saved = updatePlaybackPosition(initial, headId, 42.36);
  assert.equal(saved.changed, true);
  assert.deepEqual(saved.state.playback_position, { track_id: headId, seconds: 42.4 });
  assert.equal(saved.state.revision, initial.revision + 1);
  assert.equal(getSavedPlaybackPosition(saved.state, headId), 42.4);
  assert.equal(getSavedPlaybackPosition(saved.state, otherId), 0);
  assert.equal(validateHistoryData(saved.state, 'folder-1').valid, true);

  // 0.5초 미만 변화는 revision을 올리지 않음
  const tinyDelta = updatePlaybackPosition(saved.state, headId, 42.7);
  assert.equal(tinyDelta.changed, false);
  assert.equal(tinyDelta.state.revision, saved.state.revision);

  // 0.5초 미만으로 되돌아가면 playback_position 삭제
  const cleared = updatePlaybackPosition(saved.state, headId, 0.2);
  assert.equal(cleared.changed, true);
  assert.equal('playback_position' in cleared.state, false);
  assert.equal(cleared.state.revision, saved.state.revision + 1);

  // 잘못된 playback_position 검증 실패
  assert.equal(
    validateHistoryData({ ...initial, playback_position: { track_id: '', seconds: 10 } }).valid,
    false
  );
  assert.equal(
    validateHistoryData({ ...initial, playback_position: { track_id: headId, seconds: -5 } }).valid,
    false
  );
  assert.equal(
    validateHistoryData({ ...initial, playback_position: 'invalid' }).valid,
    false
  );
});

test('완료·건너뛰기·현재 곡 삭제·초기화 시 playback_position 제거 및 areStatesEqual 비교', () => {
  const files = [
    { id: 'f1', name: 'a.mp3' },
    { id: 'f2', name: 'b.mp3' },
  ];
  const initial = createInitialState('folder-1', files, () => 0.99);
  const headId = initial.queue[0];
  const withPos = updatePlaybackPosition(initial, headId, 33.2).state;

  assert.equal(areStatesEqual(withPos, { ...withPos }), true);
  assert.equal(areStatesEqual(withPos, initial), false);
  assert.equal(areStatesEqual(withPos, updatePlaybackPosition(withPos, headId, 50).state), false);

  const afterFinish = finishTrack(withPos, headId, files).state;
  assert.equal('playback_position' in afterFinish, false);

  const afterSkip = skipTrack(withPos).state;
  assert.equal('playback_position' in afterSkip, false);

  const afterHeadRemoved = syncFolderTracks(withPos, [{ id: 'f2', name: 'b.mp3' }]).state;
  assert.equal('playback_position' in afterHeadRemoved, false);

  const afterReset = resetHistory(withPos, files).state;
  assert.equal('playback_position' in afterReset, false);
});
