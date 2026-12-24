# SetShuffle — Google Drive 랜덤 MP3 플레이어

별도 백엔드 없이 **HTML / CSS / 순수 JavaScript (ES Modules)**로 구현해 GitHub Pages에 정적 배포하는 모바일 우선 Google Drive 랜덤 MP3 플레이어입니다.

현재 **SET**에 포함된 모든 MP3를 한 번씩 끝까지(`ended`) 들어야 다음 SET으로 넘어가며, 진행 상황은 기기(IndexedDB)와 폴더 안의 `play_history.json`에 저장됩니다.

- **라이브 웹앱**: https://xoruddkqk4-glitch.github.io/set_shuffle/

---

## 주요 기능 및 규칙

- **SET 기반 Fisher-Yates 셔플**
  - SET 시작 시 한 번만 `queue`를 생성하고 저장합니다.
  - 앱을 닫거나 새로고침하면 IndexedDB에 저장된 `queue[0]`을 복원하고, 저장된 재생 위치(`playback_position`)가 있으면 Google 연결 후 해당 시점부터 이어서 재생합니다.
  - 일시정지 후 **1분 이상** 지나거나 창을 닫을 때(`visibilitychange`, `pagehide`, `beforeunload`) 재생 위치를 `play_history.json`에 `keepalive` PATCH로 저장하며, 곡 완료·건너뛰기·현재 곡 삭제·기록 초기화 시 자동으로 비웁니다.
  - 완료한 곡은 `set_ids`에서 `queue`를 뺀 값으로만 계산하며 별도 완료 필드를 중복 저장하지 않습니다.
  - MP3가 0개이면 SET을 만들거나 `set_number`를 올리지 않습니다.
- **엄격한 재생/완료 규칙**
  - `<audio>`의 네이티브 `ended` 이벤트가 `queue[0]`에 대해 발생했을 때만 `play_count + 1` 처리합니다.
  - 재생 막대는 클릭·모바일 터치·드래그 탐색(Seek, 44px 터치 영역·키보드 슬라이더 지원)이 가능하며, 우측 끝 0.5초 마진 클램핑으로 의도치 않은 `ended` 완료 집계를 방지합니다. Media Session 잠금 화면 컨트롤의 탐색(`seekto`, `seekbackward`, `seekforward`)은 계속 `null`로 비활성화하고 `seeking` 소프트 가드로 외부 스크러버를 보호합니다.
  - **다음 곡**: 횟수 증가 없이 현재 곡을 `queue` 맨 뒤로 이동합니다(1곡 남으면 처음부터 재생).
  - **이전 곡**: `isReplayingPrevious` 플래그를 켜서 직전 곡을 다시 듣기만 합니다. 이전 곡 재생이 끝나 `ended`가 발생해도 완료 처리(`finishTrack`)를 실행하지 않고 즉시 `queue[0]`을 처음부터 재생합니다.
  - **재생 속도 조절**: `0.75x`, `1.0x`, `1.25x`, `1.5x`, `2.0x` 프리셋을 지원하며 음정 유지(`preservesPitch`)가 적용됩니다. 선택한 속도는 기기(IndexedDB)에 저장되어 곡이 바뀌거나 새로고침해도 유지됩니다.
  - **구간 반복 (`[` / `녹음` / `]`) 및 구간 녹음 목록·별표 폴더**: 재생 컨트롤 최상단 3열에 직각 모서리 파스텔 블루 `[` / `]` 버튼과 가운데 `녹음` 버튼(`#btn-loop-record`)을 배치했습니다. 반복 구간이 활성화된 상태에서 `녹음`을 누르면 Web Audio API로 해당 구간만 모노 16-bit WAV(최대 24kHz, 3분 제한)로 추출해 Google Drive의 `setshuffle_recordings` 하위 폴더에 저장합니다.
    - **기본 반복 & 페이드 인/아웃 제거**: 저장된 구간 음성을 터치하면 **반복 재생(`loop`)을 기본값**으로 동작하며, `1.0x` 배속에서는 Web Audio API `AudioBufferSourceNode` + 고정 볼륨 `GainNode`(웜 스타트 `10ms` / 콜드 스타트 `60~180ms` 싱크 웨이크업 리드인)를 사용해 페이드 인/아웃 없이 앞·뒤 문장을 선명하게 재생합니다. `1.0x`가 아닌 배속에서는 음높이 유지(`preservesPitch`)를 위해 `<audio loop>`로 자동 전환합니다.
    - **별표 폴더 (`setshuffle_starred_recordings`) & 라운드 랜덤 재생**: 각 녹음 항목의 별표(☆/★) 버튼으로 Google Drive의 `setshuffle_recordings` ↔ `setshuffle_starred_recordings` 폴더 사이를 이동할 수 있습니다. 메인 `구간 녹음` 목록에는 일반 녹음만 표시되며, 상단 **`별표 폴더`** 버튼으로 여는 전용 바텀 시트(`#modal-starred-folder`)에서 문장 터치 시 **단일 문장 무한 반복**, 상단 **`랜덤 재생 (ROUND N)`** 버튼으로 **모든 별표 문장이 1회씩 끝까지 재생된 뒤 다음 라운드를 새로 셔플**하는 라운드 랜덤 재생(백그라운드 프리디코딩, `이전`/`다음`/`초기화`, IndexedDB `starredState:<folderId>` 저장)을 지원합니다.
    - `삭제` → `확인`(3초 자동 복귀) 2단계 터치로 휴지통 이동이 가능하며, 구간 녹음 저장 성공 시 구간 반복(`[`, `]`)을 자동 해제합니다. 시작 지점 없이 `]`를 누르면 0.5초 이상일 때 `0:00 ~ 현재 시간`을 반복하며, 구간 반복 중 `ended`가 발생해도 곡 완료로 집계하지 않고 시작 지점으로 되감습니다(곡 변경·재시작·정지 시 자동 해제).
  - 최초 재생은 반드시 사용자가 재생 버튼을 눌러 시작합니다.
- **폴더 동기화 & `play_history.json` 보호**
  - 선택한 폴더 바로 아래의 MP3만 대상이며 하위 폴더는 제외합니다.
  - `files.list`에 `trashed = false`를 적용하고 `nextPageToken`이 없을 때까지 전체 페이지를 조회합니다. 중간 페이지가 실패하면 기존 상태를 유지합니다.
  - `play_history.json`이 손상되었거나 2개 이상이면 덮어쓰지 않고 사용자에게 알립니다.
  - 수동 업로드/복사한 기존 `play_history.json` 때문에 `drive.file` 쓰기 오류(`403`/`404`)가 발생하면 덮어쓰지 않고 원인 및 해결 방법(기존 파일 이름 변경/이동 후 앱이 새로 생성)을 화면에 안내합니다.
- **IndexedDB 선저장 & 비동기 직렬 업로드**
  - 상태 변경 시 먼저 IndexedDB에 저장한 뒤 Drive에 순서대로 하나씩 백그라운드 업로드합니다(다음 곡 재생을 막지 않음).
  - 업로드 실패/오프라인 시 지수 백오프 재시도 및 `online` 이벤트 복구를 수행합니다.
  - `revision` 충돌 시 덮어쓰지 않고 로컬/원격 비교 모달과 **JSON 백업 다운로드 버튼**을 제공합니다.
  - **액세스 토큰은 메모리에만 보관**하며 `Client Secret`은 절대 사용하지 않습니다.

---

## 파일 구조

```text
15-set_shuffle/
├── .github/
│   └── workflows/
│       └── deploy.yml  # GitHub Actions 테스트 + Secrets 기반 Pages 자동 배포
├── .gitignore          # js/config.js 등 로컬 설정 파일 커밋 제외
├── index.html          # 세로 한 페이지 UI 마크업
├── styles.css          # 모바일 세로 반응형 스타일
├── js/
│   ├── config.example.js # 설정 템플릿 (저장소 포함)
│   ├── config.js       # 로컬 전용 설정 파일 (.gitignore 제외, CI에서 자동 생성)
│   ├── state.js        # 순수 함수 상태 로직 모듈 (DOM/네트워크/스토리지 무의존)
│   ├── drive.js        # GIS 인증, Google Picker, Drive API v3 연동 모듈
│   ├── storage.js      # IndexedDB 저장소 + 직렬 업로드/충돌 복구 큐
│   ├── player.js       # 오디오 재생, 프리페치/Blob 해제, Media Session, UI 렌더링
│   ├── recorder.js     # 반복 구간 WAV 추출·인코딩 및 녹음 메타데이터 모듈
│   └── app.js          # 모듈 간 오케스트레이션
├── tests/
│   ├── state.test.js   # 상태 로직 자동 테스트 (node --test)
│   └── sync.test.js    # 저장/업로드/충돌/만료/권한 오류 자동 테스트 (node --test)
└── README.md
```

---

## Google Cloud Console 설정

1. **프로젝트 생성 및 프로젝트 번호 확인**
   - [Google Cloud Console](https://console.cloud.google.com/)에서 새 프로젝트를 만듭니다.
   - 대시보드의 **프로젝트 번호(숫자)**를 메모해 둡니다(Google Picker `setAppId`에 사용).
2. **API 사용 설정**
   - **API 및 서비스 → 라이브러리**에서 아래 두 API를 활성화합니다.
     - **Google Drive API**
     - **Google Picker API**
3. **OAuth 동의 화면 구성**
   - 사용자 유형: **외부(External)**
   - 앱 이름, 지원 이메일, 개발자 연락처 이메일 입력
   - 데이터 액세스(범위)에 아래 두 스코프를 추가합니다.
     - `https://www.googleapis.com/auth/drive.readonly` (음원 읽기 — 제한 권한)
     - `https://www.googleapis.com/auth/drive.file` (앱이 만든 `play_history.json` 읽기/쓰기)
   - 게시 상태를 **테스트(Testing)**로 유지하고 **테스트 사용자**에 본인 Google 계정을 등록합니다(최대 100명).
4. **OAuth 2.0 클라이언트 ID 생성**
   - **API 및 서비스 → 사용자 인증 정보 → 사용자 인증 정보 만들기 → OAuth 클라이언트 ID**
   - 애플리케이션 유형: **웹 애플리케이션**
   - **승인된 JavaScript 원본**에 실행/배포 주소를 추가합니다.
     - 로컬 테스트 예: `http://localhost:8080`
     - GitHub Pages 예: `https://<github-username>.github.io` *(경로 `/repo-name` 제외, origin만 입력)*
   - 발급된 **클라이언트 ID**만 복사합니다. (**Client Secret은 절대 프론트엔드 코드에 넣지 마세요.**)
5. **API 키 생성 (Google Picker용)**
   - **사용자 인증 정보 만들기 → API 키**
   - 보안을 위해 키 제한을 설정합니다.
     - 애플리케이션 제한사항: **웹사이트** (`http://localhost:8080/*`, `https://<github-username>.github.io/*`)
     - API 제한사항: **Google Picker API**만 선택

---

## 로컬 설정 (`js/config.js`)

`js/config.js`는 `.gitignore`에 포함되어 있어 Git 저장소에는 커밋되지 않습니다. 로컬에서 실행할 때는 [js/config.example.js](./js/config.example.js)를 복사해 `js/config.js`를 만들고 값을 입력하세요.

```bash
cp js/config.example.js js/config.js
```

```js
export const CONFIG = Object.freeze({
  CLIENT_ID: '123456789012-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com',
  API_KEY: 'AIzaSyXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
  APP_ID: '', // 비워 두면 CLIENT_ID 앞 숫자(프로젝트 번호)를 자동 추출합니다.
  ...
});
```

> `drive.file` 권한으로 Google Picker에서 선택한 폴더에 `play_history.json`을 생성하려면 **Google Cloud 프로젝트 번호(`setAppId`)**가 반드시 필요합니다. OAuth 클라이언트 ID가 `<프로젝트번호>-...` 형식이 아니면 `APP_ID`에 직접 숫자를 입력하세요.

---

## 제한(`drive.readonly`) 권한 공개 배포 시 검증 절차

`https://www.googleapis.com/auth/drive.readonly`는 Google의 **제한(Restricted) 권한**입니다.

- **개인/소수 사용**: OAuth 동의 화면을 **테스트(Testing)** 상태로 두고 테스트 사용자(최대 100명)에 본인 계정을 등록하면 별도 심사 없이 사용할 수 있습니다.
- **불특정 다수 공개 배포(Production)**:
  1. **Google OAuth 앱 검증 제출**: 도메인 소유권 확인, 개인정보처리방침 URL, 브랜드 정보, `drive.readonly` 사용 사유 및 실제 동작 시연 영상 제출.
  2. **CASA (Cloud Application Security Assessment) Tier 2 보안 평가**: Google 지정 평가 기관을 통한 보안 점검(SAQ/DAST 등) 완료 및 확인서(LoV) 발급.
  3. **연례 갱신**: 제한 권한을 계속 요청하는 동안 매년 재검증을 갱신해야 합니다.

---

## 배포 방법 (GitHub Pages + GitHub Actions Secrets)

`js/config.js`를 Git 저장소에 올리지 않고도 모바일에서 별도 입력 없이 쓸 수 있도록 [.github/workflows/deploy.yml](./.github/workflows/deploy.yml)이 자동 배포를 처리합니다.

1. GitHub 저장소 **Settings → Secrets and variables → Actions → New repository secret**에서 아래 시크릿을 등록합니다.
   - `GOOGLE_CLIENT_ID` *(필수)*: OAuth 2.0 웹 클라이언트 ID
   - `GOOGLE_API_KEY` *(필수)*: Google Picker용 API 키
   - `GOOGLE_APP_ID` *(선택)*: Google Cloud 프로젝트 번호(숫자). 비워 두면 `GOOGLE_CLIENT_ID` 앞 숫자에서 자동 추출합니다.
2. 저장소 **Settings → Pages → Build and deployment → Source**를 **GitHub Actions**로 변경합니다.
3. `main` 브랜치에 푸시하거나 **Actions → Deploy SetShuffle to GitHub Pages → Run workflow**로 수동 실행합니다.
   - 워크플로가 자동 테스트(`node --test`)를 통과하면 `_site/js/config.js`를 생성하고 GitHub Pages로 배포합니다.
4. 발급된 https://xoruddkqk4-glitch.github.io/set_shuffle/ 로 접속해 사용합니다.

> **보안 참고**: Git 저장소와 커밋 이력에는 키가 남지 않지만, 배포된 웹 페이지의 브라우저 JavaScript 파일(`_site/js/config.js`)에는 실행 특성상 값이 포함됩니다. 따라서 Google Cloud Console의 **승인된 JavaScript 원본**, **API 키 제한(웹사이트 + Google Picker API만 허용)**, **OAuth 테스트 사용자 제한**을 반드시 함께 설정하세요.

로컬 테스트 시에는 정적 HTTP 서버로 실행하세요(`file://`에서는 ES Module 및 GIS/Picker가 동작하지 않습니다).

```bash
python -m http.server 8080
# 브라우저에서 http://localhost:8080 접속
```

---

## 자동 테스트 실행

Node.js 내장 테스트 러너를 사용합니다(외부 패키지 설치 불필요).

```bash
node --test tests/state.test.js tests/sync.test.js
```

검증 항목:
- 3곡 폴더의 SET당 정확히 1회 완료 및 즉시 다음 SET 전환
- 건너뛰기 및 이전 곡(`isReplayingPrevious`) 시 횟수/`queue` 불변
- `ended` 중복 호출 방어 (2곡 이상)
- 1곡 폴더 및 0곡 폴더
- SET 도중 파일 추가, 삭제(현재 곡 삭제 및 `queue` 고갈로 즉시 다음 SET 전환 포함), 이름 변경
- 새로고침 후 저장소 복원(`queue` 순서 및 `set_number` 유지)
- 직렬 업로드, 업로드 실패 재시도, 오프라인 저장 후 온라인 복구
- 토큰 만료(401) 후 진행 유지 및 재연결 재개
- `revision` 충돌 감지, 덮어쓰기 중단, 비선택 쪽 JSON 백업 생성
- `files.list` 페이징 중간 실패 시 불완전 목록 차단
- 수동 `play_history.json` 쓰기 `403`/`404` 권한 오류 분기
- 손상된 `play_history.json` 및 2개 이상 중복 파일 감지
- 구간 반복 시작(`[`) / 끝(`]`) 상태 전이(`toggleLoopStart`, `toggleLoopEnd`) 및 `shouldLoopBack` 판정
- 재생 위치(`playback_position`) 저장·반올림·중복 방지·검증 및 완료/건너뛰기/현재 곡 삭제/초기화 시 제거
- `keepalive` 업로드로 원격과 동일 상태일 때(`areStatesEqual`) `SyncCoordinator` 충돌 없이 동기화 처리
- `setshuffle_recordings` 폴더 식별/MP3 제외, Drive `keepalive` PATCH 및 녹음 폴더·업로드·목록·휴지통 API 호출
- `js/recorder.js` WAV 인코딩(RIFF/WAVE 헤더·모노 다운믹스·다운샘플·3분 제한) 및 메타데이터 직렬화/파싱 왕복 검증
- 재생 바 비율 이동(`computeSeekTimeFromRatio`) 경계값 및 끝단 0.5초 마진 클램핑
- `setshuffle_starred_recordings` 폴더 식별/MP3 제외, `ensureStarredRecordingsFolder`, `moveFileToFolder` (명시적/자동 부모 조회)
- `mergeRecordingLists`, `filterRecordings` (`all`/`regular`/`starred`), `syncStarredRoundState` (초기 라운드/진행 중 추가/라운드 전환/제거), `computeClipStartDelay` (웜/콜드 지연)

---

## 알려진 한계

1. **동시 다기기 사용 미지원**: `revision` 기반 낙관적 충돌 감지와 수동 선택/JSON 백업은 제공하지만, Drive API 특성상 서버 원자적 잠금은 없습니다.
2. **새로고침 시 재연결 필요**: 보안을 위해 액세스 토큰을 메모리에만 저장하므로 페이지를 새로고침하면 진행 상황은 IndexedDB에서 즉시 복원되지만, 음원 재생과 Drive 동기화를 위해 **Google 연결 / 다시 연결** 버튼을 다시 눌러야 합니다.
3. **모바일 화면 잠금 상태 연속 재생**: 다음 곡 Blob을 미리 받아 두고 `ended` 시 즉시 전환하도록 구현했지만, iOS Safari / Android Chrome의 백그라운드 정책에 따라 화면이 잠긴 상태에서 다음 곡으로 자동 넘어가지 않을 수 있습니다. **실기기 테스트로 확인하기 전에는 동작을 보장하지 않습니다.**
4. **iOS Safari 볼륨 제한**: iOS에서는 `HTMLAudioElement.volume`이 읽기 전용(`1` 고정)이므로 기능 감지 후 볼륨 슬라이더를 자동으로 숨깁니다.
5. **잠금 화면 탐색 UI**: Media Session의 `seekto`/`seekbackward`/`seekforward`를 `null`로 비활성화하고 `seeking` 소프트 가드를 적용했지만, 일부 OS는 잠금 화면에 기본 타임라인을 표시할 수 있습니다.

---

## [2026-12-23 20:19] 업데이트 이력 (Commit ID: 503a7dd)
- **수정 내용**: Google Drive 랜덤 MP3 플레이어 "SetShuffle" 웹앱 전체 구현(`index.html`, `styles.css`, `js/state.js`, `js/drive.js`, `js/storage.js`, `js/player.js`, `js/app.js`, `js/config.example.js`), 자동 테스트(`tests/state.test.js`, `tests/sync.test.js`), `.gitignore` 및 GitHub Actions Secrets 기반 Pages 자동 배포 워크플로(`.github/workflows/deploy.yml`) 추가
- **검증 결과**: `node --check` 전체 JS 구문 통과, `node --test tests/state.test.js tests/sync.test.js` 19/19 통과, 워크플로 `js/config.js` 생성 스크립트 검증 통과 (`js/config.js`는 `.gitignore`로 커밋 제외 확인)

## [2026-12-23 20:29] 업데이트 이력 (Commit ID: fca6dad)
- **수정 내용**: Apple DesignMD 원문(`DESIGN.md`) 반영 및 `/impeccable-all` 25개 전수 검증 개선안 적용(`styles.css`, `index.html`, `js/player.js`, `.plans/2026-12-23_2021_impeccable_all_implementation_plan.md`) — Apple Light 컬러블로킹 팔레트·타이포그래피 램프·필 버튼(44px)·포커스 링·모달 접근성(`aria-labelledby`, `Escape`, 스크롤 잠금)·빈 상태 3단계 온보딩·로딩 `aria-busy` 반영
- **검증 결과**: `impeccable detect .` 0 anti-patterns / 0 advisories (`10 + 1 → 0`), `impeccable doctor` No drift, `node --check` 전체 통과, `node --test tests/state.test.js tests/sync.test.js` 19/19 통과

## [2026-12-23 21:13] 업데이트 이력 (Commit ID: 7c4e5a2)
- **수정 내용**: MP3 재생 속도 조절 기능(`0.75x / 1.0x / 1.25x / 1.5x / 2.0x`, 음정 유지, IndexedDB `meta.playbackRate` 영속 저장, 곡 전환 시 속도 자동 재적용) 추가(`index.html`, `styles.css`, `js/player.js`, `js/app.js`, `tests/sync.test.js`) 및 `README.md`에 라이브 웹앱 URL(`https://xoruddkqk4-glitch.github.io/set_shuffle/`) 반영
- **검증 결과**: `impeccable detect .` 0 anti-patterns / 0 advisories, `node --check` 전체 통과, `node --test tests/state.test.js tests/sync.test.js` 20/20 통과

## [2026-12-23 21:27] 업데이트 이력 (Commit ID: 9bfec4d)
- **수정 내용**: 최근 폴더 1탭 전환 바텀 시트(`#modal-folders`, `listFolderRecords`) 및 Google Picker `내 드라이브` 루트 계층 탐색 개선(`js/drive.js`), 모바일 세로 화면 압축 및 재생 속도 5버튼 1줄 고정(`styles.css`), `기록 초기화`를 하단 접힘 `고급 관리` + 확인 체크박스 2중 안전장치로 보호(`index.html`, `js/player.js`, `js/app.js`), 웹앱 아이콘 4종(`icons/`), PWA `manifest.webmanifest`, 헤더 브랜드 아이콘·Media Session 아트워크 및 배포 워크플로(`.github/workflows/deploy.yml`) 반영
- **검증 결과**: `impeccable detect .` 0 anti-patterns / 0 advisories, `manifest.webmanifest` JSON 검증 통과, `node --check` 전체 통과, `node --test tests/state.test.js tests/sync.test.js` 21/21 통과, 생성 아이콘 시각 검증 완료

## [2026-12-23 21:33] 업데이트 이력 (Commit ID: e3b6af6)
- **수정 내용**: `SVGElement.hidden` 미지원으로 재생/일시정지 아이콘이 바뀌지 않던 버그 수정(`.is-hidden` + `toggleAttribute('hidden')`, `play`/`playing`/`pause` 동기화) 및 재생 컨트롤 3버튼 → 5버튼(`이전`, `10초전`, `재생|일시정지`, `10초후`, `이후`, `computeSeekTime` / `seekBy(±10)`) 확장(`index.html`, `styles.css`, `js/player.js`, `tests/sync.test.js`)
- **검증 결과**: `impeccable detect .` 0 anti-patterns / 0 advisories, `node --check` 전체 통과, `node --test tests/state.test.js tests/sync.test.js` 22/22 통과

## [2026-12-23 21:40] 업데이트 이력 (Commit ID: 870294a)
- **수정 내용**: 재생 컨트롤 5버튼을 2행 레이아웃으로 재구성(`index.html`, `styles.css`) — 윗행 1/3 균등 둥근 버튼(`10초전`, `재생|일시정지`, `10초후`), 아래행 1/2 균등 각진 직사각형 버튼(`이전`, `이후`)
- **검증 결과**: `impeccable detect .` 0 anti-patterns / 0 advisories, `node --check` 전체 통과, `node --test tests/state.test.js tests/sync.test.js` 22/22 통과

## [2026-12-23 21:59] 업데이트 이력 (Commit ID: b3fc713)
- **수정 내용**: Apple `DESIGN.md` `themes.light` / `themes.dark` 팔레트 기반 낮모드·밤모드 전환 기능 추가(`index.html`, `styles.css`, `js/player.js`, `js/app.js`, `tests/sync.test.js`) — 깜빡임 방지 초기 부트 스크립트, 상단 44×44 달/해 토글 버튼(`#btn-theme`), `localStorage` + IndexedDB(`meta.theme`) 영속 저장, `<meta name="theme-color">` 동적 갱신
- **검증 결과**: `impeccable detect .` 0 anti-patterns / 0 advisories, `node --check` 전체 통과, `node --test tests/state.test.js tests/sync.test.js` 23/23 통과

## [2026-12-24 08:43] 업데이트 이력 (Commit ID: 7503b81)
- **수정 내용**: 재생 컨트롤 최상단(3행 레이아웃)에 아래 `이전`/`이후` 버튼과 동일한 직각 모서리·1/2 너비·동일 높이(`48px`, `max-height: 680px`에서 `44px`)의 구간 반복 시작(`[`)·끝(`]`) 버튼과 옅은 파스텔 블루 배경 토큰(라이트 `#EBF4FF` / 다크 `#14253B`) 추가, 기본 텍스트 제거 후 기호만 표시(설정 시 타임스탬프 표시), 진행 막대 A-B 구간 표시(`#progress-loop-range`), `toggleLoopStart`/`toggleLoopEnd`/`shouldLoopBack` 순수 로직 및 `ended` 완료 보호 구현(`index.html`, `styles.css`, `js/player.js`, `tests/sync.test.js`)
- **검증 결과**: `node --check js/player.js js/app.js` 통과, `node --test tests/state.test.js tests/sync.test.js` 24/24 통과, `/scratchpad` 브라우저 시각 검증(라이트/다크/낮은 뷰포트 4버튼 동일 치수·`0px` 모서리·HTTP 200·앱 오류 0건 확인; `evaluate_script` 권한 제한 항목 제외)

## [2026-12-24 18:08] 업데이트 이력 (Commit ID: bbcec7e)
- **수정 내용**: 재생 위치 자동 저장·이어 듣기(`playback_position`, 일시정지 1분 경과 및 `visibilitychange`/`pagehide`/`beforeunload` `keepalive` PATCH 저장, `areStatesEqual` 충돌 방지), `[`·`]` 사이 구간 녹음 버튼(`#btn-loop-record`, 3열 레이아웃) 및 Web Audio 모노 16-bit WAV 구간 추출(`js/recorder.js`), Google Drive `setshuffle_recordings` 하위 폴더 업로드/목록/휴지통 삭제(`js/drive.js`), 플레이어 하단 터치 재생 `구간 녹음` 목록(`#recordings-panel`, `#clip-audio-element`), Pages 배포 워크플로에 `js/recorder.js` 포함(`.github/workflows/deploy.yml`)
- **검증 결과**: `node --check` 6개 JS 모듈(`state.js`, `recorder.js`, `drive.js`, `storage.js`, `player.js`, `app.js`) 통과, `node --test tests/state.test.js tests/sync.test.js` 30/30 통과

## [2026-12-24 18:18] 업데이트 이력 (Commit ID: cab2ec7)
- **수정 내용**: 폴더 수동 갱신 버튼(`#btn-refresh-folder`)의 `동기화` 텍스트를 `btn-icon-only`(44×44) 새로고침(`↻`) SVG 아이콘과 `"폴더 새로고침"` 접근성 라벨·툴팁으로 변경하고, 빈 폴더 안내 문구를 `새로고침하세요.`로 통일(`index.html`, `js/player.js`)
- **검증 결과**: `node --check js/player.js` 통과, `node --test tests/state.test.js tests/sync.test.js` 30/30 통과

## [2026-12-24 18:26] 업데이트 이력 (Commit ID: 9f4d087)
- **수정 내용**: 구간 녹음 저장 성공 시 같은 구간이 중복 녹음되지 않도록 `handleRecordLoop`에서 `ui.clearLoop({ silent: true })`를 호출해 구간 반복(`[`, `]`) 및 `#progress-loop-range`를 자동 해제하고 성공 토스트 문구를 갱신(저장 실패 시에는 재시도를 위해 반복 구간 유지)(`js/app.js`)
- **검증 결과**: `node --check js/app.js` 통과, `node --test tests/state.test.js tests/sync.test.js` 30/30 통과

## [2026-12-24 18:35] 업데이트 이력 (Commit ID: 2304fc1)
- **수정 내용**: 재생 가로 그래프(`#progress-bar`) 클릭·모바일 터치·드래그 탐색(Seek) 구현(`index.html`, `styles.css`, `js/player.js`, `tests/sync.test.js`, `.plans/2026-12-24_1829_progress_bar_seek_plan.md`) — 8px 레일 + 44px 터치 영역(`touch-action: none`), `#progress-thumb` 핸들 및 `.is-scrubbing` 실시간 프리뷰, `computeSeekTimeFromRatio` 우측 끝 0.5초 마진 클램핑(`ended` 오집계 방지), `role="slider"`·키보드(`ArrowLeft`/`ArrowRight`/`Home`/`End`) 지원, 구간 반복 바깥 터치 시 자동 해제 및 안쪽 터치 시 구간 유지
- **검증 결과**: `node --check js/player.js` 통과, `node --test tests/state.test.js tests/sync.test.js` 31/31 통과

## [2026-12-24 23:09] 업데이트 이력 (Commit ID: f19426d)
- **수정 내용**: 저장된 구간 음성 기본 반복 재생·페이드 인/아웃 제거·별표 전용 폴더 및 라운드 랜덤 재생 구현(`index.html`, `styles.css`, `js/recorder.js`, `js/drive.js`, `js/player.js`, `js/app.js`, `tests/sync.test.js`) — Web Audio API `AudioBufferSourceNode` + 고정 볼륨 `GainNode`(`1.0x` 무페이드 루프, 웜 스타트 `10ms`/콜드 스타트 `60~180ms` 리드인, 배속 변경 시 `<audio loop>` 음정 유지 폴백), Google Drive `setshuffle_starred_recordings` 별도 폴더 생성/이동(`moveFileToFolder`), 전용 `별표 폴더` 바텀 시트(`#modal-starred-folder`), 별표 문장 단위 무한 반복 + `ROUND N` Fisher-Yates 랜덤 재생(`syncStarredRoundState`, 프리디코딩, `이전`/`다음`/`초기화`, IndexedDB `starredState:<folderId>` 저장)
- **검증 결과**: `node --check` 4개 JS 모듈(`recorder.js`, `drive.js`, `player.js`, `app.js`) 통과, `node --test tests/state.test.js tests/sync.test.js` 36/36 통과

## [2026-12-24 23:18] 업데이트 이력 (Commit ID: 1f57124)
- **수정 내용**: 모바일 터치 sticky `:hover`로 별표 미선택 버튼(`☆`) 배경이 노란색으로 남던 현상 수정(`styles.css`) — 노란색 별표 스타일을 `.recording-star-btn.is-starred` 전용으로 분리하고, `.recording-star-btn` 중립 호버 및 `.recording-delete-btn` 호버를 `@media (hover: hover) and (pointer: fine)`으로 제한
- **검증 결과**: `node --test tests/state.test.js tests/sync.test.js` 36/36 통과

## [2026-12-24 23:24] 업데이트 이력 (Commit ID: f3c6a05)
- **수정 내용**: 플레이어 하단 패널 순서를 재생 속도 → 구간 녹음 → 누적 관련 정보 순으로 재배치(`index.html`)하고, 누적 횟수 2개 패널(`.stat-card`)을 1줄 가로형(`min-height: 36px`, `padding: 8px 12px`, 라벨 `0.6875rem`, 수치 `0.9375rem`)으로 변경해 세로 높이를 기존 대비 약 1/2로 축소(`styles.css`)
- **검증 결과**: `node --test tests/state.test.js tests/sync.test.js` 36/36 통과
