# Google Drive 랜덤 MP3 플레이어 "SetShuffle" 구현 계획서

- **대상 프로젝트**: `SetShuffle` (정적 웹앱, GitHub Pages 배포)
- **생성 시각 (KST)**: `2026-12-23 20:02`
- **수행 모드**: `/ask` (요구사항·API 검증 및 구현 계획서 작성 전용 — 소스 코드 미수정)
- **적용 상태**: 사용자 검토·의사결정 및 승인(`/apply`) 대기 중

---

## 1. 최신 Google 공식 문서 기반 API 검증 결과

### 1.1 Google Identity Services (GIS) 토큰 모델
- **스크립트**: `https://accounts.google.com/gsi/client`
- **초기화 및 요청**:
  - `google.accounts.oauth2.initTokenClient({ client_id, scope, callback, error_callback })`
  - 반드시 사용자의 직접 클릭 이벤트에서 `tokenClient.requestAccessToken({ prompt })`를 호출해야 브라우저 팝업 차단을 피할 수 있음.
  - 요청 권한: `https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file`
- **보안 특성**:
  - `Client Secret` 미사용, 브라우저용 리프레시 토큰 없음.
  - 발급된 `access_token`은 JS 메모리에만 보관하며 `expires_in`(통상 약 3,600초) 기준으로 만료 시각을 관리함.
- **세분화 권한(Granular Permissions) 검증**:
  - GIS는 사용자가 권한 항목을 개별적으로 체크 해제할 수 있으므로, 콜백에서 `google.accounts.oauth2.hasGrantedAllScopes(tokenResponse, 'https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/drive.file')`로 두 권한 모두 승인되었는지 확인함.
- **비-OAuth 팝업 오류 처리**:
  - `error_callback`으로 `popup_failed_to_open`, `popup_closed` 등을 구분해 사용자에게 안내함.

### 1.2 Google Picker API
- **스크립트**: `https://apis.google.com/js/api.js` → `gapi.load('picker', { callback })`
- **폴더 선택용 뷰 구성**:
  ```js
  const view = new google.picker.DocsView(google.picker.ViewId.FOLDERS)
    .setIncludeFolders(true)
    .setSelectFolderEnabled(true)
    .setMode(google.picker.DocsViewMode.LIST);
  ```
  - 공식 문서상 전체 Drive 권한이 아닌 경우 썸네일 접근이 제한될 수 있으므로 `DocsViewMode.LIST` 사용을 권장함.
- **빌더 필수 설정 (`PickerBuilder`)**:
  - `.setOAuthToken(accessToken)`
  - `.setDeveloperKey(API_KEY)`
  - **`.setAppId(PROJECT_NUMBER)` (필수)** — Google Cloud **프로젝트 번호(숫자)**를 전달해야 함. 공식 문서 및 동작 특성상 `drive.file` 권한에서 Picker로 선택한 폴더에 `files.create`로 파일을 생성하려면 `setAppId()`가 반드시 설정되어야 하며, 누락 시 `403 Forbidden` 또는 `404 Not Found`가 발생함.
  - `.setOrigin(window.location.origin)` — cross-origin 메시지 통신 안정화.
- **권한 지속성 범위**:
  - `drive.file` 상태에서 Picker로 폴더를 선택하면 **해당 폴더 객체**에 대한 권한이 프로젝트에 부여되며, 폴더 ID를 IndexedDB에 보관해 새로고침 후 재사용할 수 있음.
  - 단, 폴더 안에 사용자가 수동으로 올려둔 **기존 파일들**까지 자동으로 쓰기 권한이 부여되지는 않음. 따라서 기존 MP3 목록/스트림 읽기는 `drive.readonly`가 담당하고, 앱이 새로 생성한 `play_history.json`의 읽기/쓰기는 `drive.file`이 담당함.

### 1.3 Google Drive API v3 REST 엔드포인트
- **목록 조회 (`files.list`)**:
  - `GET https://www.googleapis.com/drive/v3/files`
  - 파라미터: `q='<folderId>' in parents and trashed = false`, `pageSize=1000`, `fields=nextPageToken,files(id,name,mimeType)`, `pageToken`
  - `nextPageToken`이 응답에 없을 때까지 반복 호출. 중간 페이지 실패 시 즉시 예외를 던져 불완전한 목록으로 상태를 갱신하지 않음.
- **파일 내용 다운로드 (`files.get`, MP3 및 `play_history.json`)**:
  - `GET https://www.googleapis.com/drive/v3/files/{fileId}?alt=media`
  - 헤더: `Authorization: Bearer <accessToken>`
  - 쿼리 파라미터에 API 키와 액세스 토큰을 혼용하지 않음(`403`/CORS 오류 예방).
  - MP3 응답은 바이너리이므로 `.blob()`으로 수신해 `URL.createObjectURL(blob)` 생성.
- **신규 기록 파일 생성 (`files.create`)**:
  - `POST https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart`
  - 메타데이터: `{ name: 'play_history.json', mimeType: 'application/json', parents: [folderId] }`
  - 본문: JSON 문자열 (`version: 1` 스키마).
- **기록 파일 갱신 (`files.update`)**:
  - `PATCH https://www.googleapis.com/upload/drive/v3/files/{fileId}?uploadType=media`
  - 헤더: `Content-Type: application/json; charset=UTF-8`, `Authorization: Bearer <accessToken>`
  - 사용자가 수동으로 업로드/복사해 둔 `play_history.json`은 `drive.file` 소유가 아니므로 `403` 또는 `404`가 발생할 수 있으며, 이때 강제 덮어쓰기를 하지 않고 원인 및 해결 방법을 안내함.

### 1.4 Restricted Scope (`drive.readonly`) 공개 배포 검증 절차 (README 수록 대상)
- `https://www.googleapis.com/auth/drive.readonly`는 Google의 **제한(Restricted) 권한**으로 분류됨.
- **개인·소수 사용 시**: OAuth 동의 화면을 `테스트(Testing)` 상태로 유지하고 테스트 사용자(최대 100명)에 본인 계정을 등록하면 별도 심사 없이 사용 가능(단, 미검증 앱 경고 화면 및 세션 재인증 안내 필요).
- **불특정 다수 공개 배포(Production) 시**:
  1. Google OAuth 앱 검증(브랜드 확인, 개인정보처리방침 URL, 승인 도메인, `drive.readonly` 사용 정당성 설명 및 시연 영상 제출).
  2. Google 지정 보안 평가 기관을 통한 **CASA(Cloud Application Security Assessment) Tier 2** 보안 평가 수행 및 검증 확인서(LoV) 발급.
  3. 제한 권한을 유지하는 동안 **연례 재평가(갱신)** 필요.
  - *(참고)* 만약 모든 MP3를 Picker로 사용자가 개별 선택하는 구조라면 `drive.file`만으로 CASA를 회피할 수 있으나, 본 앱은 지정 폴더의 MP3 목록을 자동 조회·동기화해야 하므로 `drive.readonly`가 필요함.

---

## 2. 요구사항 간 충돌·모호성 및 API/브라우저 동작 차이 (승인 전 확인 필요)

아래 항목들은 요구사항을 임의로 변경하지 않고 사전 확인이 필요한 지점과 기본 제안안입니다.

| 번호 | 항목 | 충돌 / API·브라우저 동작 차이 | 기본 제안안 (승인 시 적용) |
| :--- | :--- | :--- | :--- |
| 1 | **Google Picker `setAppId` (프로젝트 번호)** | 요구사항 11은 "OAuth 클라이언트 ID와 API 키 입력"만 언급했으나, 공식 문서상 `drive.file` + 폴더 내 파일 생성 시 `setAppId(PROJECT_NUMBER)`가 필수임. | `CLIENT_ID`(`<PROJECT_NUMBER>-xxx.apps.googleusercontent.com`) 앞 숫자에서 자동 추출하고, 필요 시 `config.js`의 `APP_ID`로 명시적 덮어쓰기 허용 |
| 2 | **새로고침 진행 유지 vs 토큰 메모리 전용 보관** | 액세스 토큰은 메모리에만 있으므로 새로고침 시 토큰이 사라짐. 또한 자동 `requestAccessToken()`은 브라우저 팝업 차단에 걸릴 수 있음. | 새로고침 직후 IndexedDB에서 마지막 폴더·SET·진행률·`queue[0]`을 즉시 표시하고, 사용자가 **"Google 연결 / 다시 연결"** 버튼을 눌러 토큰을 재발급받으면 동기화·재생 재개 |
| 3 | **"이전 곡" 재청취 경계 조건** (`play_history.json` 스키마 미변경) | 직전 곡을 ① 완료(`ended`)된 곡 + ② 건너뛴 곡 모두로 볼지, 완료곡만 볼지 미정의. 또한 `isReplayingPrevious === true` 중 **"다음 곡"**을 눌렀을 때 동작 및 직전 곡 삭제 시 처리 기준이 필요. | 완료·건너뛰기 모두 직전 1곡으로 메모리(`previousTrackId`)에 기록(새로고침 시 초기화). `isReplayingPrevious` 중 "다음 곡"은 `queue[0]`을 뒤로 보내지 않고 `queue[0]` 처음부터 재생으로 복귀. 직전 곡이 삭제되었으면 재청취 불가 안내 후 `queue[0]` 유지 |
| 4 | **잠금 화면(Media Session) 탐색 차단 한계** | `setActionHandler('seekto'|'seekbackward'|'seekforward', null)` 처리와 표시 전용 UI를 적용해도, 일부 OS(특히 iOS Safari)는 잠금 화면에 기본 스크러버를 표시하거나 `currentTime` 변경을 시도할 수 있음. | Media Session 탐색 핸들러 명시적 `null` + 표시 전용 프로그레스 바 적용. *(확인 요청: `<audio>`의 `seeking` 이벤트로 이전 재생 위치로 되돌리는 소프트 가드까지 추가할지 여부)* |
| 5 | **MP3 판별 기준 & 공유 드라이브 지원** | Drive 업로드 환경에 따라 MP3 MIME이 `audio/mpeg`, `audio/mp3`, `application/octet-stream` 등으로 혼재. 기본 `files.list`는 내 드라이브만 대상임. | 폴더(`application/vnd.google-apps.folder`) 제외 후 확장자 `.mp3`(대소문자 무시) 또는 `audio/mpeg`/`audio/mp3` MIME 매칭. 공유 드라이브 옵션(`supportsAllDrives=true&includeItemsFromAllDrives=true`) 포함 여부는 확인 요청 |
| 6 | **`revision` 충돌 감지 방식 & 기록 초기화 시 `revision`** | Drive API `files.update`는 JSON 내부 `revision`에 대한 서버 원자적 CAS를 제공하지 않음. 또한 오프라인 다건 변경 후 자신의 변경을 충돌로 오판하지 않아야 함. "기록 초기화" 시 `revision`을 `0`으로 되돌리면 충돌 감지가 깨질 수 있음. | 업로드 직전 원격 `play_history.json`을 `GET`해 `remote.revision !== lastSyncedRevision`을 비교(낙관적 검사, 동시 다기기 미지원 안내와 일치). 오프라인 변경은 `lastSyncedRevision`을 별도 저장해 구분. 초기화 시 `set_number: 1`, `play_count: 0`으로 초기화하되 `revision`은 `currentRevision + 1`로 증가 |
| 7 | **모바일 볼륨 제한 & 화면 잠금 연속 재생** | iOS Safari는 `HTMLAudioElement.volume`이 읽기 전용(`1` 고정)임. 화면 잠금 상태의 연속 트랙 전환은 OS 백그라운드 정책 영향을 받음. | 임시 `<audio>`에 `volume = 0.5` 대입 후 실제 반영 여부로 기능 감지해 미지원 기기에서는 볼륨 UI 숨김. 다음 곡 Blob 프리페치 + `ended` 시 동기 전환을 구현하되, 실기기 검증 전에는 잠금 화면 연속 재생 성공을 단정하지 않음 |

> **추가 확인(소소한 스키마 세부)**: 폴더에서 파일이 삭제된 경우 `set_ids`와 `queue`에서는 즉시 제거하되, `tracks` 내 기존 `{ name, play_count }` 항목을 유지할지 제거할지 결정이 필요합니다.
> - **기본 제안안**: `tracks`에는 누적 이력을 보존(실수로 폴더에서 뺐다가 재추가해도 `play_count` 유지, 누적 총 횟수는 `tracks` 전체 합계 기준)하되, 다음 SET 생성 시에는 **최신 폴더 목록에 실제로 존재하는 파일 ID만** `set_ids`와 `queue`에 포함합니다.

---

## 3. 파일 및 모듈 아키텍처 설계

빌드 도구 및 외부 런타임 의존성 없이 GitHub Pages에서 즉시 동작하는 순수 HTML/CSS/ES Modules 구조입니다.

```text
15-set_shuffle/
├── index.html          # 세로 한 페이지 UI, GIS/gapi 스크립트, ES Module 진입점
├── styles.css          # 모바일 세로 반응형 스타일, 표시 전용 바, 모달/배너
├── js/
│   ├── config.js       # CLIENT_ID, API_KEY, APP_ID(선택), 스코프, 안내 상수
│   ├── state.js        # 순수 함수 상태 로직 모듈 (DOM/네트워크/스토리지 무의존)
│   ├── drive.js        # GIS 인증, Google Picker, Drive API v3 연동 모듈
│   ├── storage.js      # IndexedDB 영속 저장 + 직렬 업로드/충돌 복구 큐 모듈
│   ├── player.js       # Audio 재생, 프리페치/Blob 해제, Media Session, UI 렌더링 모듈
│   └── app.js          # 앱 초기화 및 모듈 간 오케스트레이션
├── tests/
│   ├── state.test.js   # 상태 순수 로직 단위 테스트 (node --test)
│   └── sync.test.js    # 저장/직렬 업로드/충돌/만료/권한오류 테스트 (node --test)
└── README.md           # Google Cloud 설정, 배포, Restricted Scope 절차, 알려진 한계
```

### 3.1 `js/state.js` — 순수 함수 상태 로직 모듈
- **저장 스키마 (`play_history.json`)**:
  ```json
  {
    "version": 1,
    "revision": 0,
    "folder_id": "...",
    "set_number": 1,
    "set_ids": ["이번 SET의 대상 파일 ID"],
    "queue": ["남은 곡 ID, 첫 번째가 현재 곡"],
    "tracks": { "파일ID": { "name": "a.mp3", "play_count": 0 } }
  }
  ```
  - 완료한 곡은 `set_ids`에서 `queue`를 뺀 차집합으로만 계산하며, 별도 완료 필드를 중복 저장하지 않음.
- **주요 순수 함수**:
  - `shuffleFisherYates(ids, rng = Math.random)`: 원본 배열을 변형하지 않고 Fisher-Yates 셔플 결과 반환.
  - `validateHistoryData(data, expectedFolderId)`: `version === 1`, 정수형 `revision`/`set_number`, 배열형 `set_ids`/`queue`, 객체형 `tracks`, `folder_id` 일치 여부 검증.
  - `createInitialState(folderId, mp3Files, rng)`: MP3가 1개 이상이면 `set_number: 1`, `set_ids`, Fisher-Yates `queue`, `tracks` 생성. **0곡이면 `set_number: 1`, `set_ids: []`, `queue: []`, `tracks: {}`로 두고 SET을 시작/전환하지 않음**.
  - `syncFolderTracks(state, mp3Files, rng)`:
    - 파일 ID 기준으로 `tracks[id].name` 갱신(`play_count` 유지).
    - 신규 파일은 현재 SET 진행 중에는 `set_ids`/`queue`에 넣지 않고 `tracks[id] = { name, play_count: 0 }`로만 등록해 **다음 SET부터 포함**. (단, 기존 `set_ids`가 비어 있고 `queue`도 빈 0곡 대기 상태에서 파일이 새로 들어온 경우에만 즉시 SET 생성).
    - 폴더에서 삭제/제외된 파일은 `set_ids`와 `queue`에서 제거.
    - 그 결과 `queue[0]`이 사라졌거나 `queue`가 비었다면 즉시 다음 곡으로 전환하거나(남은 MP3가 1개 이상이면) **같은 계산 안에서** `set_number + 1`, 최신 MP3 목록으로 새 `set_ids`/`queue` 생성.
    - 변경이 있는 경우에만 `revision + 1`.
  - `finishTrack(state, endedTrackId, latestMp3Files, { isReplayingPrevious = false, rng = Math.random })`:
    - `isReplayingPrevious === true`: 상태 불변, `{ state, changed: false, action: 'resume_current_queue_head' }`.
    - `endedTrackId !== state.queue[0]` 또는 `queue.length === 0`: 중복 `ended`/불일치 방어, 상태 불변(`changed: false`).
    - 정상 완료: `tracks[endedTrackId].play_count += 1`, `queue`에서 첫 곡 제거, `revision += 1`.
    - 제거 후 `queue.length === 0`: 최신 MP3가 1개 이상이면 **같은 계산 안에서** `set_number += 1`, 신규 파일 반영(`play_count: 0`), 최신 MP3 전체로 새 `set_ids`와 Fisher-Yates `queue`를 한 번에 생성. 최신 MP3가 0개면 `set_number`를 올리지 않고 빈 `set_ids`/`queue` 유지.
  - `skipTrack(state, { isReplayingPrevious = false })`:
    - `isReplayingPrevious === true`: 횟수/`queue` 불변, `{ action: 'resume_current_queue_head' }`.
    - `queue.length === 0`: 무동작.
    - `queue.length === 1`: 횟수/`queue` 불변, `{ action: 'restart_current' }`.
    - `queue.length >= 2`: 횟수 증가 없이 `queue[0]`을 맨 뒤로 이동, `revision += 1`.
  - `resetHistory(state, latestMp3Files, rng)`: `set_number: 1`, 모든 곡 `play_count: 0`, 최신 MP3로 새 `set_ids`/Fisher-Yates `queue`, `revision: state.revision + 1`.
  - `computeStats(state)`: `{ setNumber, completedCount, totalInSet, currentTrackId, currentTrackName, currentTrackPlayCount, totalPlayCount }`.

### 3.2 `js/drive.js` — Google Auth / Picker / Drive API v3 연동 모듈
- `AuthManager`:
  - GIS `initTokenClient`, 메모리 전용 `accessToken` + `expiresAt`, `isTokenValid()`, `requestToken()`, `hasGrantedAllScopes()` 확인.
  - `error_callback` 및 OAuth 오류를 사용자 친화적 메시지로 변환.
- `openFolderPicker({ accessToken, apiKey, appId })`:
  - `gapi.load('picker')` 후 `DocsView(ViewId.FOLDERS)` + `setIncludeFolders(true)` + `setSelectFolderEnabled(true)` + `setMode(DocsViewMode.LIST)` + `setAppId` + `setOrigin`.
- `fetchFolderSnapshot(folderId)`:
  - `files.list`를 `trashed = false`, `pageSize=1000`, `nextPageToken`이 없을 때까지 반복 조회.
  - 중간 요청 실패 시 즉시 throw(불완전 목록 반환 금지).
  - 반환: `{ mp3Files: [{ id, name, mimeType }], historyFiles: [{ id, name, mimeType }] }`.
- `downloadHistoryJson(fileId)`:
  - `GET ?alt=media`, JSON 파싱 실패 또는 `validateHistoryData()` 실패 시 `HistoryCorruptedError` 발생.
- `createHistoryFile(folderId, state)` / `updateHistoryFile(fileId, state)`:
  - HTTP `401` → `TokenExpiredError`
  - HTTP `403` / `404` → `DriveFilePermissionError` (수동 업로드/복사된 `play_history.json` 안내 트리거)
  - 기타 `429`/`5xx`/네트워크 오류 → 재시도 가능 오류(`RetryableSyncError`).
- `downloadTrackBlob(fileId, signal)`:
  - `GET ?alt=media` + `Authorization: Bearer` 헤더, `AbortController` 취소 지원.

### 3.3 `js/storage.js` — IndexedDB 로컬 저장 + 직렬 업로드/충돌 복구 큐
- **IndexedDB (`setshuffle_v1`)**:
  - `folders` store (`keyPath: 'folderId'`): `{ folderId, folderName, fileId, state, lastSyncedRevision, pendingSync, lastError, updatedAt }`
  - `meta` store (`keyPath: 'key'`): `lastFolderId` 등
- **`SyncCoordinator`**:
  - `commitLocalAndEnqueue(nextState)`: IndexedDB에 먼저 저장(선저장 보장) 후 비동기 직렬 업로드 루프 트리거. 재생 흐름은 `await`하지 않으므로 다음 곡 전환이 업로드 지연에 막히지 않음.
  - **직렬 실행**: 동시에 하나의 업로드 작업만 실행(`inFlight` 락). 업로드 도중 상태가 여러 번 바뀌면 완료 직후 최신 로컬 스냅샷 1건으로 이어서 업로드.
  - **충돌 감지 (`revision`)**:
    - 업로드 직전 원격 `play_history.json`을 조회해 `remote.revision !== lastSyncedRevision`이면 덮어쓰기를 즉시 중단하고 충돌 상태(`conflict`)로 전환, `{ localState, remoteState, fileId }`를 UI에 전달.
    - 사용자가 선택하기 전에 **선택되지 않은 쪽 JSON을 파일로 다운로드(백업)**할 수 있는 헬퍼(`buildBackupPayload` / 다운로드 버튼) 제공.
  - **오류 복구**:
    - 네트워크 오류/`429`/`5xx`: 지수 백오프 재시도(예: 2초 → 5초 → 10초 → 20초 → 최대 60초) 및 브라우저 `online` 이벤트 시 즉시 재시도.
    - `401` 토큰 만료: 업로드는 `pendingSync: true` 상태로 대기, UI에 **"다시 연결"** 버튼 표시, 재연결 완료 시 자동 재개.
    - `403`/`404` 권한 오류: 덮어쓰기 중단, 원인 및 해결 방법 안내 모달 표시.

### 3.4 `js/player.js` — 재생 / 프리페치 / Media Session / UI 모듈
- **오디오 재생 및 중복 `ended` 방어**:
  - 최초 재생은 반드시 사용자 버튼 클릭으로 시작(`audio.play()`).
  - 재생 세션마다 증가하는 `playbackToken`과 `playingTrackId`를 보관해, `ended` 발생 시 ① 세션 일치 ② `playingTrackId === state.queue[0]` ③ `!hasHandledEndedForSession`을 모두 검증한 뒤 단 한 번만 `finishTrack()` 호출.
- **프리페치 & Blob URL 메모리 해제**:
  - 현재 곡 재생 중 다음 곡(`queue[1]`, 1곡이면 재프리페치 불필요)을 백그라운드 다운로드하여 `URL.createObjectURL(blob)` 캐시.
  - 곡 전환·일시정지 해제·폴더 변경·초기화·`beforeunload` 시 더 이상 참조하지 않는 Blob URL은 즉시 `URL.revokeObjectURL(url)` 호출.
- **이전 곡 재청취 (`isReplayingPrevious`)**:
  - 별도 플래그 `isReplayingPrevious`와 `previousTrackId`를 메모리에 보관.
  - 이전 곡 버튼 클릭 시 `isReplayingPrevious = true`로 설정하고 직전 곡을 로드·재생(`play_count`, `queue` 불변).
  - 이전 곡의 `ended` 이벤트 발생 시 `finishTrack()`을 실행하지 않고 `isReplayingPrevious = false`로 되돌린 뒤 곧바로 `queue[0]`을 처음부터 재생.
- **Media Session API**:
  - `navigator.mediaSession.metadata`: 곡 이름, `SET N · 완료/전체` 표시.
  - 등록 핸들러: `play`, `pause`, `previoustrack`, `nexttrack`.
  - 탐색 비활성화: `seekto`, `seekbackward`, `seekforward`에 명시적으로 `null` 설정.
- **세로 한 페이지 UI 구성요소**:
  - 상단 상태 바: 폴더 이름, **저장 대기/동기화 중/오프라인/완료 배지**, `폴더 변경` 버튼, `Google 연결 / 다시 연결` 버튼
  - 메인 정보: `SET 번호`, `SET 진행률 (완료/전체)`, 현재 곡 이름(긴 파일명 줄바꿈 대응), 이전 곡 재청취 표시 배지
  - 표시 전용 재생 막대: `<div role="progressbar">` (클릭·드래그 탐색 불가) + 경과/전체 시간 표시
  - 메인 컨트롤: 이전 곡 / **큰 재생·일시정지 버튼** / 다음 곡
  - 통계 영역: 현재 곡 누적 횟수, 누적 총 횟수
  - 보조 컨트롤: 볼륨 슬라이더(기능 감지 지원 기기에서만 표시), `기록 초기화`(확인 창 필수)
  - 하단 고정 안내 문구: **"동시에 여러 기기에서 사용하는 것은 지원하지 않습니다."**
  - 안내 모달:
    1. `revision` 충돌 선택 모달 (로컬 사용 / 원격 사용 + 선택 전 비선택 JSON 백업 다운로드 버튼)
    2. 수동 `play_history.json` `drive.file` `403`/`404` 권한 오류 해결 안내 모달 (기존 파일 이름 변경 또는 다른 폴더로 이동 후 앱이 새로 생성하도록 유도)
    3. `play_history.json` 손상 또는 복수 존재 경고 모달 (덮어쓰기 금지)
    4. 기록 초기화 확인 모달

### 3.5 `js/app.js` — 앱 오케스트레이션
- 페이지 로드 시 IndexedDB에서 마지막 폴더·로컬 상태 즉시 복원(토큰 없이도 진행 현황 열람 가능).
- 사용자가 연결/폴더 변경/재생 버튼 클릭 시 GIS 인증 → 폴더 동기화(`fetchFolderSnapshot`):
  - `play_history.json` **0개**: 로컬 상태가 없으면 `createInitialState`로 생성, 있으면 업로드 시 생성.
  - `play_history.json` **1개**: 다운로드 후 `validateHistoryData`. 정상이고 로컬 pending이 없으면 동기화, 로컬 pending이 있거나 `revision`이 다르면 충돌 선택 모달 표시. 손상되었으면 덮어쓰지 않고 경고 모달 표시.
  - `play_history.json` **2개 이상**: 덮어쓰지 않고 복수 파일 정리 안내 모달 표시.
- 동기화 완료 후 `syncFolderTracks()` 적용 → `queue[0]` 표시 및 재생 대기.

---

## 4. 핵심 시나리오별 상세 동작 흐름

1. **최초 실행 → 폴더 선택 → 재생 시작**
   - `Google 연결` 클릭 → GIS 토큰 발급 + 스코프 검증 → Google Picker로 폴더 선택 → `files.list` 전체 조회 → `play_history.json` 생성(0개일 때) 및 IndexedDB 저장 → 사용자가 재생 버튼 클릭 → `queue[0]` Blob 다운로드 후 재생 + `queue[1]` 프리페치.
2. **정상 곡 완료 (`ended`) 및 SET 전환**
   - `ended` 발생 → 세션/중복 가드 통과 → `finishTrack()` 실행(같은 계산에서 `queue` 고갈 시 `set_number + 1` 및 새 `queue` 생성) → IndexedDB 선저장 → 다음 곡 즉시 재생 시작(업로드 대기 없음) → 비동기 직렬 Drive 업로드.
3. **건너뛰기("다음 곡") / 이전 곡(`isReplayingPrevious`)**
   - 다음 곡: `play_count` 증가 없이 `queue[0]`을 맨 뒤로 이동(1곡이면 처음부터 재생) → IndexedDB 저장 → 직렬 업로드.
   - 이전 곡: `isReplayingPrevious = true`, 직전 곡 재생 → `ended` 시 완료 처리 없이 곧바로 `queue[0]` 처음부터 재생.
4. **폴더 동기화**
   - `files.list`가 `nextPageToken` 끝까지 성공한 경우에만 `syncFolderTracks()` 실행.
   - 중간 실패 시 기존 상태와 `queue`를 그대로 유지하고 오류 배지 표시.
   - 현재 곡(`queue[0]`)이 삭제되어 사라지면 즉시 재생을 전환(새 `queue[0]` 또는 다음 SET).
5. **오프라인 / 실패 재시도 / 토큰 만료 / 충돌 / 수동 파일 권한 오류**
   - 오프라인·일시 실패: IndexedDB에 유지, 저장 대기 배지 표시, 백오프 및 `online` 이벤트 시 자동 재시도.
   - `401` 만료: 진행 상황 유지 + **"다시 연결"** 버튼 노출, 재연결 즉시 대기 중인 업로드 재개.
   - `revision` 충돌: 덮어쓰기 중단, 양쪽 요약 정보(SET, 총 횟수, `revision`) 비교 + **비선택 JSON 다운로드 백업 버튼** + 사용자 선택 적용.
   - 수동 `play_history.json`으로 인한 `403`/`404`: 덮어쓰기 중단, `drive.file` 권한 원인과 해결 절차(Drive에서 기존 `play_history.json` 이름 변경 또는 다른 폴더로 이동 → 새로고침/재동기화로 앱이 새 파일 생성) 안내.

---

## 5. 자동 테스트 계획 (`node --test`, 외부 패키지 없음)

현재 환경에 `Node.js v24.15.0`이 설치되어 있어 내장 `node --test`로 별도 패키지 설치 없이 테스트를 실행할 수 있습니다.

- **`tests/state.test.js`** (순수 함수 상태 로직 검증):
  1. 3곡 폴더에서 한 SET 동안 각 곡이 정확히 1회씩 완료되고, 3곡 완료 시 같은 계산에서 SET 2로 넘어가며 새 `queue`가 생성됨.
  2. 건너뛰기("다음 곡")는 `play_count`를 올리지 않고 현재 곡을 `queue` 맨 뒤로 이동함.
  3. 이전 곡(`isReplayingPrevious = true`) 완료 시 `finishTrack()`이 상태를 바꾸지 않고 `resume_current_queue_head`를 반환함.
  4. `ended` 이벤트가 중복 호출되어도 같은 곡이 두 번 처리되지 않음(2곡 이상 폴더).
  5. 1곡 폴더: 완료 시 매번 SET +1, "다음 곡" 시 횟수 증가 없이 `restart_current`.
  6. 0곡 폴더: SET을 만들거나 `set_number`를 올리지 않음.
  7. SET 도중 파일 추가: 진행 중인 `set_ids`/`queue`에는 포함되지 않고 다음 SET부터 `play_count: 0`으로 포함됨.
  8. SET 도중 파일 삭제: 일반 곡 삭제, 현재 재생 중인 `queue[0]` 삭제, 모든 남은 `queue` 삭제 시 즉시 다음 곡 또는 다음 SET으로 전환.
  9. 파일 이름 변경: 파일 ID 기준으로 `tracks[id].name`만 갱신되고 `play_count` 및 `queue` 순서 유지.
  10. `completedCount = set_ids.length - queue.length` 일관성 및 중복 완료 필드 미존재 검증.
  11. 기록 초기화 시 `set_number: 1`, `play_count: 0`, `revision` 증가 검증.

- **`tests/sync.test.js`** (저장·직렬 업로드·복구·오류 분기 검증 — Mock Drive API & Mock Store 주입):
  1. 새로고침 시뮬레이션: IndexedDB 저장본 복원 후 `queue` 순서·`set_number`·진행률 유지.
  2. 직렬 업로드 보장 및 논블로킹: 연속 상태 변경 시 Drive 업로드가 동시에 겹치지 않고 순서대로 1건씩 실행됨.
  3. 업로드 실패 재시도 및 오프라인 저장 후 온라인 복구.
  4. `401` 토큰 만료 시 로컬 진행 상태 유지 및 재연결 후 대기 업로드 재개.
  5. `revision` 충돌 감지: 덮어쓰기 중단, 양쪽 JSON 확인, 선택되지 않은 쪽 백업 JSON 데이터 생성 검증.
  6. `files.list` 페이징 중간 실패 시 불완전 목록으로 상태를 바꾸지 않음.
  7. 수동 `play_history.json` 쓰기 `403`/`404` 오류 시 덮어쓰지 않고 `DriveFilePermissionError` 분기.
  8. 손상된 `play_history.json` 및 2개 이상 중복 `play_history.json` 감지 시 덮어쓰기 방지.

---

## 6. README 및 완료 보고 계획

- **`README.md` 수록 내용**:
  - 프로젝트 개요 및 주요 기능
  - Google Cloud Console 설정 가이드 (프로젝트 생성, Google Drive API / Google Picker API 활성화, OAuth 동의 화면 및 테스트 사용자 등록, 웹 애플리케이션 OAuth 클라이언트 ID·승인된 JavaScript 원본·API 키·프로젝트 번호(`APP_ID`) 설정)
  - `js/config.js` 입력 항목 안내
  - **`drive.readonly` 제한(Restricted) 권한 공개 배포 시 검증 절차** (OAuth 앱 검증, 시연 영상, 개인정보처리방침, **CASA Tier 2** 보안 평가 및 연례 갱신)
  - GitHub Pages 배포 방법
  - 자동 테스트 실행 방법 (`node --test tests/*.test.js`)
  - 알려진 한계 (동시 다기기 미지원, 새로고침 시 메모리 토큰 만료로 재연결 필요, 모바일 잠금 화면 연속 재생은 실기기 테스트 필요, iOS Safari 볼륨 제어 제한)
- **구현 완료 보고 원칙**:
  - **직접 확인한 항목**(자동 테스트 통과 내역, JS 구문/모듈 점검, 로컬 정적 검증)과 **직접 확인하지 못한 항목**(실제 Google Cloud OAuth/Picker/Drive API 실연동, iOS/Android 실기기 화면 잠금 연속 재생 및 Media Session UI 동작)을 명확히 구분해 보고함.

---

## 7. 승인 후 구현 순서

1. `js/state.js` + `tests/state.test.js` 작성 및 `node --test` 검증
2. `js/storage.js` + `js/drive.js` + `tests/sync.test.js` 작성 및 `node --test` 검증
3. `index.html`, `styles.css`, `js/config.js`, `js/player.js`, `js/app.js` 작성
4. `README.md` 작성 및 전체 자동 테스트 재실행
5. 직접 확인 항목 / 미확인 항목을 구분한 최종 완료 보고
