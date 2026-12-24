# 재생 가로 그래프 클릭·터치 탐색(Seek) 구현 계획

- 작성 시각: 2026-12-24 18:29 (KST)
- 모드: `/ask` 계획 전용 (소스 코드 미수정, `/apply` 수신 시 실행)

---

## 1. 요청 요약 및 현재 구현 분석

### 사용자 요청
- 재생 가로 그래프(`#progress-bar`)를 데스크톱에서 **클릭**하거나 모바일에서 **손가락으로 터치(및 드래그)**하면 해당 시간 위치로 즉시 건너뛰기.

### 현재 코드 상태
- [index.html](../index.html#L127-L143)
  - `#progress-bar`는 `role="progressbar"`, `aria-label="재생 진행 상태 (표시 전용)"`으로 되어 있으며 하단 중앙에 `표시 전용` 라벨이 노출되어 있습니다.
- [styles.css](../styles.css#L615-L660)
  - `.progress-bar`는 `height: 8px`, `pointer-events: none`으로 클릭·터치 입력이 완전히 차단되어 있습니다.
- [js/player.js](../js/player.js#L515-L625)
  - 이미 `_beginProgrammaticSeek(targetTime, releaseDelayMs)` 가드가 구현되어 있어, 의도적인 위치 이동은 허용하면서도 잠금 화면 등 외부 스크러버 시크는 기존처럼 `seeking` 리스너에서 보호할 수 있습니다.
  - 또한 `10초전` / `10초후` 버튼이 이미 `seekBy(±10)`로 동작 중이므로 동일한 탐색 흐름을 재사용할 수 있습니다.

---

## 2. 핵심 설계 결정

1. **Pointer Events 통합 처리**
   - `pointerdown`, `pointermove`, `pointerup`, `pointercancel` 및 `setPointerCapture`를 사용해 데스크톱 마우스 클릭/드래그와 모바일 손가락 터치/드래그를 단일 로직으로 처리합니다.
   - 드래그 중에는 `.is-scrubbing` 상태를 적용해 CSS `width` 전환 애니메이션을 끄고, 시간 라벨(`#time-current`)과 막대 너비·핸들(thumb)을 실시간 미리보기로 갱신합니다.
   - 실제 오디오 `currentTime` 이동은 `pointerup` 시점에 확정(단일 클릭/탭은 즉시 해당 위치로 이동)해 드래그 중 오디오가 끊기는 현상을 방지합니다.

2. **모바일 44px 터치 영역 확보**
   - 시각적 레일 높이는 기존과 동일한 `8px`로 유지해 깔끔한 외형을 지키되, 외부 히트 영역(`.progress-bar`)을 `min-height: 44px`, `pointer-events: auto`, `touch-action: none`, `cursor: pointer`로 확장해 모바일 손가락 오터치와 페이지 세로 스크롤 간섭을 방지합니다.

3. **완료(`ended`) 오집계 방지 클램핑**
   - 우측 끝(100%)을 클릭/터치해 `audio.currentTime = duration`이 되면 네이티브 `ended` 이벤트가 즉시 발생해 `play_count + 1` 및 다음 곡 전환이 의도치 않게 실행될 수 있습니다.
   - 이를 막기 위해 최대 탐색 위치를 `Math.max(0, duration - 0.5)`로 클램핑합니다(0.5초 미만의 매우 짧은 음원은 `0`으로 처리).

4. **구간 반복(`[ ~ ]`)과의 상호작용**
   - 반복 구간이 활성화된 상태에서 **안쪽**을 터치하면 구간 반복을 유지한 채 해당 지점으로 이동합니다.
   - 반복 구간 **바깥쪽**을 터치하면 `clearLoop({ silent: true })`로 구간 반복을 자동 해제한 뒤 선택한 위치로 이동합니다.
   - **녹음 구간 보장 확인**: 현재 코드(`js/player.js`의 `btnLoopRecord` 클릭 핸들러, `js/app.js`의 `handleRecordLoop`, `js/recorder.js`의 `encodePcmToWav`)는 녹음 버튼을 누른 시점의 `audio.currentTime`이 아니라 **항상 설정된 `[loop.start, loop.end]` 구간 전체를 처음부터 끝까지 1번만** 추출·저장합니다. 진행 막대로 반복 구간 안쪽을 터치해 재생 위치를 옮겨도 `loop.start`/`loop.end` 값은 그대로 유지되므로 동일하게 동작합니다.

5. **미재생 상태 처리**
   - 음원이 아직 로드되지 않은 상태에서 그래프를 클릭/터치하면 기존 `10초전` / `10초후` 버튼과 동일하게 `'재생을 먼저 시작해 주세요.'` 토스트 안내를 표시합니다.

6. **접근성 및 안내 문구**
   - `#progress-bar`를 `role="slider"`, `tabindex="0"`, `aria-label="재생 위치 이동"`, `aria-valuetext`로 전환하고, 키보드 `ArrowLeft` / `ArrowRight`(±5초), `Home`(0초), `End`(끝단 마진) 조작을 지원합니다.
   - 하단 중앙의 `표시 전용` 문구를 `터치로 이동`으로 변경합니다.
   - 잠금 화면(Media Session)의 `seekto`/`seekbackward`/`seekforward` 비활성화 정책은 별도 변경하지 않습니다.

---

## 3. 파일별 상세 변경 계획

### 3.1 `index.html`
- `#progress-bar` 속성 변경: `role="slider"`, `tabindex="0"`, `aria-label="재생 위치 이동"`, `aria-valuemin="0"`, `aria-valuemax="100"`, `aria-valuenow="0"`, `aria-valuetext="0:00 / 0:00"`.
- 시각 레일·구간 표시·드래그 핸들 구조를 내부에 배치:
  - `.progress-track` (8px 높이 레일, `overflow: hidden`)
    - `#progress-fill.progress-fill`
    - `#progress-loop-range.progress-loop-range`
  - `#progress-thumb.progress-thumb` (터치/호버/드래그/포커스 시 강조되는 원형 핸들)
- `.seek-lock-label` 텍스트를 `표시 전용` → `터치로 이동`으로 수정.

### 3.2 `styles.css`
- `.progress-bar`:
  - `min-height: 44px`, `display: flex`, `align-items: center`, `pointer-events: auto`, `touch-action: none`, `cursor: pointer`, `user-select: none`.
  - `:focus-visible` 포커스 링 적용(`--color-focus-ring`).
  - 내부 레일 `.progress-track`: `position: relative`, `width: 100%`, `height: 8px`, `border-radius: var(--radius-full)`, `background-color: var(--color-surface-raised)`, `overflow: hidden`.
- `.progress-thumb`:
  - `position: absolute`, `left: 0%`, `top: 50%`, `transform: translate(-50%, -50%)`, `width: 16px`, `height: 16px`, `border-radius: var(--radius-full)`, `background-color: var(--color-primary)`, `border: 2px solid var(--color-canvas)`, `pointer-events: none`.
  - `.progress-bar.is-scrubbing .progress-fill`의 `transition: none` 처리 및 `.progress-bar.is-scrubbing .progress-thumb` 크기 강조(라이트/다크 테마 토큰 모두 대응).
- 기존 `.progress-bar`의 `pointer-events: none` 제거 및 `gap` 미세 조정(상하 여백이 과하게 벌어지지 않도록 `.display-progress-section`의 `gap: 0` 검토).

### 3.3 `js/player.js`
- **순수 헬퍼 함수 추가 및 export**:
  - `computeSeekTimeFromRatio(ratio, duration, { endMarginSeconds = 0.5 } = {})`
    - `ratio`, `duration`이 유효하지 않거나 `duration <= 0`이면 `null` 반환.
    - `ratio`를 `[0, 1]`로 클램핑 후 `ratio * duration` 계산.
    - 최대값을 `Math.max(0, duration - endMarginSeconds)`로 클램핑해 우측 끝 터치 시 의도치 않은 `ended` 완료 집계 방지.
- **`PlayerUIController` 메서드 및 상태**:
  - 캐시 요소 추가: `this.el.progressThumb`.
  - 드래그 상태 추가: `this._isScrubbing = false`, `this._scrubPointerId = null`, `this._scrubTargetTime = null`.
  - `seekToTime(targetSeconds)`:
    - 미재생/미로드 상태면 `'재생을 먼저 시작해 주세요.'` 토스트 표시 후 종료.
    - 반복 구간(`[ ~ ]`)이 활성화되어 있고 `targetSeconds < loop.start || targetSeconds > loop.end`면 `this.clearLoop({ silent: true })` 호출.
    - `_beginProgrammaticSeek(clamped, 180)` 호출 후 `this.audio.currentTime = clamped`, `_renderProgress()` 수행.
  - Pointer 이벤트 바인딩(`pointerdown` / `pointermove` / `pointerup` / `pointercancel`):
    - `getBoundingClientRect()` 기준 `(clientX - rect.left) / rect.width`로 비율 계산.
    - `pointerdown`: 음원 로드 여부 확인 → `setPointerCapture` → 프리뷰 갱신.
    - `pointermove`: 캡처된 동일 포인터일 때 프리뷰만 실시간 갱신.
    - `pointerup`: 캡처 해제 → `seekToTime(target)` 확정.
    - `pointercancel`: 캡처 해제 및 프리뷰 복원(오디오 위치 변경 없음).
  - 키보드 이벤트 바인딩(`keydown`):
    - `ArrowLeft` (`-5초`), `ArrowRight` (`+5초`), `Home` (`0초`), `End` (`Math.max(0, duration - 0.5)`).
  - `_renderProgress()` 갱신:
    - `#progress-thumb`의 `left` 위치 및 `aria-valuetext` 동기화.

### 3.4 `tests/sync.test.js`
- `computeSeekTimeFromRatio` 단위 테스트 추가:
  - `0` → `0`, `0.5` (`duration = 120`) → `60`
  - `1` (`duration = 120`) → `119.5` (끝단 0.5초 마진 클램핑)
  - 음수(`-0.2`) → `0`, 1 초과(`1.4`) → `119.5`
  - `NaN` / `duration = 0` / `duration = NaN` → `null`
  - `0.5초 미만` 짧은 음원(`duration = 0.3`, `ratio = 1`) → `0`

---

## 4. 검증 계획 (`/apply` 이후 실행)

```powershell
node --check js/player.js
node --test tests/state.test.js tests/sync.test.js
```

- 프로젝트 규칙(`.agents/rules/rules.md`)에 따라 자동 브라우저 검증 및 자동 커밋/푸시는 수행하지 않으며, 사용자가 원할 경우 `/scratchpad`로 모바일·데스크톱 터치 영역과 핸들 표시를 추가 검증합니다.

---

## 5. 확인·선택 포인트 (기본안으로 진행 가능)

1. **구간 반복(`[ ~ ]`) 활성 중 바깥쪽을 터치했을 때 동작**
   - **기본안**: 구간 반복을 자동 해제하고 터치한 위치로 이동
   - **대안**: 구간 반복을 유지한 채 반복 구간 `[start, end]` 안쪽으로만 이동 제한
2. **그래프 하단 중앙 보조 문구**
   - **기본안**: `표시 전용` → `터치로 이동`으로 변경
   - **대안**: 보조 문구 완전 숨김(좌측 현재 시간·우측 총 시간만 표시)
