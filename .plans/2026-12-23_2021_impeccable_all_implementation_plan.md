# Impeccable 25개 전수 디자인 검증 및 개선 구현 계획서 (SetShuffle)

- **대상 프로젝트**: `SetShuffle` ([index.html](../index.html), [styles.css](../styles.css), [js/player.js](../js/player.js), [js/app.js](../js/app.js))
- **생성 시각 (KST)**: `2026-12-23 20:21`
- **수행 모드**: `/impeccable-all` (정적 엔진 스캔 + 25개 기준 전수 진단 및 계획서 작성 전용 — 소스 코드 미수정)
- **정적 엔진 요약**: `impeccable detect .` **10 anti-patterns + 1 advisory** / `impeccable doctor` **No drift found**
- **종합 판정**: **PASS 9 · WARN 12 · FAIL 4 (총 25개 기준)**
- **적용 상태**: 사용자 검토 및 `/apply` 승인 대기 중

---

## 1. 정적 엔진 실행 결과 (`context`, `detect`, `doctor`)

- **`impeccable.cmd context`**:
  - `NO_PRODUCT_MD`: `PRODUCT.md` 미작성
  - `designPath: null`: `DESIGN.md` 미작성
  - `hasVisualImplementation: true`: 기존 UI 구현을 기준으로 정밀 리파인먼트 가능
- **`impeccable.cmd doctor`**:
  - `No drift found. Every artifact matches what this version reads.`
- **`impeccable.cmd detect .`** (10 anti-patterns + 1 advisory):
  1. **`[low-contrast]` 5건 (FAIL)**: `:hover` 상태 `3.0:1` (기준 `4.5:1`) — `#ffffff` on `#818cf8` (`.btn-primary:hover`)
  2. **`[low-contrast]` 1건 (Advisory)**: 기본 상태 `4.47:1` (기준 `4.5:1`) — `#ffffff` on `#6366f1` (`.btn-primary`)
  3. **`[dark-glow]` 2건 (FAIL)**: Zero-offset / 다크 배경 유채색 글로우 (`#6366f1` / `rgba(79,70,229,0.48)` — `.brand-dot`, `.control-main`)
  4. **`[undersized-ui-text]` 3건 (FAIL)**: `10.88px` 기능성 UI 텍스트 (`0.68rem`, 최소 기준 `11px` 미만) — `"표시 전용"`(`.seek-lock-label`), `"이전"`(`.control-label`), `"다음"`(`.control-label`)

> *참고*: `detect`가 10개 파일을 스캔했으며, `.css`/`.js`는 정규식 기반 스캔이고 `index.html`은 정적 파싱 기반으로 점검되었습니다.

---

## 2. 6대 도메인 25개 전수 검증 스코어카드

| 도메인 | 번호 · 항목 | 판정 | 주요 발견 사항 |
| :--- | :--- | :---: | :--- |
| **1. 시스템 & 컨텍스트** | 1. `detect` | ❌ FAIL | 10개 안티패턴(`low-contrast` 5, `dark-glow` 2, `undersized-ui-text` 3) + 1개 권고(`#6366f1` 4.47:1) |
| | 2. `doctor` | ✅ PASS | 아티팩트 드리프트 없음 (`No drift found`) |
| | 3. `init` | ⚠️ WARN | `PRODUCT.md` 미작성 (`NO_PRODUCT_MD`) |
| | 4. `document` | ⚠️ WARN | `DESIGN.md` 미작성 (`designPath: null`) |
| | 5. `extract` | ⚠️ WARN | `:root` 토큰 외 컴포넌트 내부 하드코딩 색상(`#818cf8`, `#38bdf8`, `#c7d2fe`, `#86efac`, `#fca5a5`, `#fcd34d`, `#fde68a`, `#4f46e5` 등) 다수 및 포커스 링 토큰 부재 |
| **2. 사용성 & 접근성** | 6. `critique` | ⚠️ WARN | 닐슨 휴리스틱 약 **32/40**: 모달 `Escape`/포커스 관리 부재, 트랙 로딩 중 버튼 `aria-busy` 피드백 미흡 |
| | 7. `audit` | ❌ FAIL | WCAG AA 명도 대비 미달(3.0:1 / 4.47:1), `:focus-visible` 스타일 부재, `.btn-sm` 터치 타깃 `44px` 미만(약 28~30px), 모달 `aria-labelledby` 누락, `prefers-reduced-motion` 미대응 |
| | 8. `clarify` | ✅ PASS | 한국어 오류/충돌/권한 가이드 명확 *(보완 제안: `새로고침` → `목록 동기화`)* |
| **3. 시각 & 타이포그래피** | 9. `typeset` | ❌ FAIL | `.seek-lock-label`·`.control-label` `0.68rem`(10.88px) 11px 하한 위반, `.rev-tag`(0.7rem)·배지(0.72rem) 경계 크기 → 최소 `0.75rem`(12px) 체계 정돈 필요 |
| | 10. `colorize` | ⚠️ WARN | 액센트 기본/호버 대비 부족 및 인디고-스카이 과채도 그라데이션 → 시맨틱 컬러 토큰화 및 AA(6.2:1+) 보정 필요 |
| | 11. `layout` | ⚠️ WARN | `6px/10px/14px/18px/22px` 비표준 간격 혼재 → 8pt 그리드(`8px/12px/16px/24px`) 정돈 및 좁은 화면 `.folder-actions` 정렬 보강 |
| | 12. `bolder` | ✅ PASS | 다크 슬레이트 대비 + 92px 중앙 대형 재생 버튼으로 핵심 조작 위계 선명 |
| | 13. `quieter` | ❌ FAIL | `.brand-dot` 및 `.control-main` 유채색 글로우 2건(`dark-glow`) → 중립 그림자 + 절제된 1px 상단 하이라이트로 정제 필요 |
| **4. 디테일 & 인터랙션** | 14. `polish` | ⚠️ WARN | 곡률 `5px/10px/12px/20px/999px` 분산 → 3단계(`8px/12px/16px` + `999px`) 통일 및 `:focus-visible` 마감 필요 |
| | 15. `animate` | ⚠️ WARN | 모달/토스트 마이크로 트랜지션 및 `prefers-reduced-motion: reduce` 대응 누락 |
| | 16. `delight` | ⚠️ WARN | 재생 활성 상태의 절제된 인디케이터 및 음원 로딩 상태 피드백 강화 여지 |
| | 17. `overdrive` | ✅ PASS | `Operate` 모드(모바일 유틸리티 플레이어)에 맞게 과잉 연출 배제 유지 |
| **5. 견고성 & 상태 처리** | 18. `harden` | ⚠️ WARN | 모달 열림 시 배경 스크롤 잠금(`overflow: hidden`), 트랙 로딩 중 버튼 `aria-busy` 중복 클릭 방지, `sync-badge` 말줄임 시 `title` 툴팁 보강 필요 |
| | 19. `onboard` | ⚠️ WARN | 최초 진입 빈 상태에 3단계 시작 가이드(① Google 연결 → ② MP3 폴더 선택 → ③ 재생 시작) 추가 권장 |
| | 20. `distill` | ✅ PASS | 세로 한 페이지에 12개 필수 요소를 군더더기 없이 응집 |
| | 21. `adapt` | ⚠️ WARN | `.btn-sm` 모바일 44px 터치 영역 미달 및 짧은 세로 화면(`max-height: 680px`) 대응 여백 축소 필요 |
| | 22. `optimize` | ✅ PASS | 외부 프레임워크/웹폰트 0개, 인라인 SVG, `URL.revokeObjectURL()` 즉시 해제 |
| **6. 구조 & 대안 탐색** | 23. `shape` | ✅ PASS | 모바일 한 손 조작 중심 IA(상단 상태/폴더 → 중앙 플레이어 → 하단 통계/유틸리티) 적합 |
| | 24. `live` | ✅ PASS | 시맨틱 클래스 분리로 실시간 스타일 변형 탐색 가능 |
| | 25. `generate` | ✅ PASS | 디자인 토큰 정리 후 버튼/배지 변형 확장 용이 |

---

## 3. 우선순위별 핵심 개선 과제 (P1 / P2 / P3)

### P1 (Critical — `detect` 0건 달성 및 접근성 필수 수정)
1. **WCAG AA 명도 대비 보정**
   - `--accent`를 `#4f46e5`(`#ffffff` 대비 **6.29:1**), `--accent-hover`를 `#4338ca`(**8.55:1**)로 변경하여 `.btn-primary` 기본·호버 및 `.control-main` 대비를 모두 AA+ 충족.
2. **`dark-glow` 완전 제거**
   - `.brand-dot`의 `box-shadow` 제거(단색 또는 미세 링).
   - `.control-main`의 유채색 그림자(`rgba(79,70,229,0.48)`)를 중립 입체 그림자(`0 8px 20px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.14)`)로 교체.
3. **기능 텍스트 12px 하한 준수**
   - `.seek-lock-label`, `.control-label`, `.rev-tag`, `.sync-badge`, `.folder-label`, `.replay-badge`, `.app-footer` 모두 최소 `0.75rem`(12px) 이상으로 상향.
4. **키보드 포커스 링(`:focus-visible`) 추가**
   - `--focus-ring: #93c5fd` 기반 `outline: 2px solid var(--focus-ring); outline-offset: 2px;`를 모든 버튼/슬라이더에 일관 적용.
5. **모바일 터치 타깃 44px 확보**
   - `.btn`, `.btn-sm`에 `min-height: 44px` 적용(상단 액션 버튼과 모달 버튼 터치 오류 예방).
6. **모달 접근성 & 스크롤 잠금**
   - 모든 모달에 `aria-labelledby` 연결, `Escape` 키 닫기(비파괴 모달: 경고/권한/초기화), 모달 열림 시 `document.body.classList.add('modal-open')` 및 내부 첫 버튼 포커스.

### P2 (Important — 토큰·리듬·상태 견고성)
1. **CSS 토큰 일원화 & 3단계 곡률 체계**
   - `--radius-sm: 8px`, `--radius-md: 12px`, `--radius-lg: 16px`, `--radius-pill: 999px` 통일.
   - 컴포넌트 내부 하드코딩 색상을 `:root` 시맨틱 변수(`--text-accent`, `--status-*-bg/fg/border`, `--focus-ring` 등)로 추출.
2. **8pt 그리드 여백 리듬**
   - `app-shell`, `player-card`, `stats-grid`, `utility-panel`, `modal-card` 간격을 `8px / 12px / 16px / 24px` 배수로 정돈.
3. **UX 카피 명확화 & 3단계 빈 상태 온보딩**
   - `새로고침` → `목록 동기화`로 변경.
   - 폴더 미선택 시 간단한 3단계 안내(① Google 연결 → ② MP3 폴더 선택 → ③ 재생 시작) 표시.
4. **로딩/동기화 견고성**
   - 트랙 로딩 중 `btn-play-pause`에 `aria-busy="true"` 및 로딩 상태 스타일 적용.
   - `sync-badge` 말줄임 시 전체 문구 확인용 `title` 속성 동기화.
5. **반응형 & 모션 접근성**
   - `@media (prefers-reduced-motion: reduce)` 대응.
   - `@media (max-height: 680px)` 짧은 화면 여백 축소.

### P3 (Polish — 문서화 및 미세 완성도)
1. 모달/토스트 페이드 트랜지션(`0.18s ease`) 및 재생 활성 시 `.player-card.is-playing` 절제된 보더 강조.
2. *(선택)* 추후 필요 시 `PRODUCT.md` / `DESIGN.md` 문서화 추가.

---

## 4. 파일별 구체적 코드 수정 지침 (승인 `/apply` 시 적용 순서)

### Step 1: [styles.css](../styles.css)
- `:root`에 시맨틱 토큰(`--accent: #4f46e5`, `--accent-hover: #4338ca`, `--focus-ring: #93c5fd`, `--text-accent`, 상태 배지 `--status-*-bg/fg/border`) 및 3단계 곡률(`--radius-sm: 8px`, `--radius-md: 12px`, `--radius-lg: 16px`, `--radius-pill: 999px`) 추가/정리.
- `.brand-dot`의 `box-shadow` 글로우 제거 및 `.control-main` 그림자를 중립 입체 그림자로 교체.
- 기능성 텍스트(`.seek-lock-label`, `.control-label`, `.rev-tag`, `.sync-badge`, `.folder-label`, `.replay-badge`, `.app-footer`)를 최소 `0.75rem`(12px) 이상으로 통일.
- `.btn`, `.btn-sm`에 `min-height: 44px` 적용.
- 모든 `button:focus-visible`, `input:focus-visible`에 2px 포커스 링 적용.
- 여백을 8pt 배수(`8px / 12px / 16px / 24px`)로 정돈.
- `body.modal-open { overflow: hidden; }`, `.player-card.is-playing` 미세 보더 강조, `.control-main[aria-busy="true"]` 로딩 피드백, `.empty-onboarding` 리스트 스타일, 모달/토스트 페이드 트랜지션 추가.
- `@media (prefers-reduced-motion: reduce)` 및 `@media (max-height: 680px)` 미디어 쿼리 추가.

### Step 2: [index.html](../index.html)
- `#btn-refresh-folder` 레이블을 `새로고침` → `목록 동기화`로 변경.
- 4개 모달(`modal-conflict`, `modal-permission`, `modal-warning`, `modal-reset`)에 `aria-labelledby` 및 대응 제목 `id` 추가.
- `.track-area` 하단(또는 내부)에 빈 상태용 3단계 온보딩 블록(`#empty-onboarding`) 추가(폴더가 로드되면 `hidden`).

### Step 3: [js/player.js](../js/player.js)
- `this.el`에 `playerCard`(`.player-card`), `emptyOnboarding`(`#empty-onboarding`) 참조 추가.
- `setLoading(isLoading, message)`: `btnPlayPause`에 `aria-busy` 속성 반영.
- `setSyncStatus(status, detail)`: `syncBadge.title`에 전체 상태 문구 동기화.
- `renderState(...)`: 폴더 미선택(`!state`)일 때만 `#empty-onboarding` 노출.
- `play`/`pause`/`stopAndClear`: `.player-card.is-playing` 클래스 토글.
- `showModal`/`hideModal`: `document.body.classList.toggle('modal-open', ...)` + 모달 열림 시 첫 포커스 이동 + 비파괴 모달(`modal-warning`, `modal-permission`, `modal-reset`)에 `Escape` 키 닫기 지원(충돌 모달은 선택/백업 강제를 위해 제외).

---

## 5. 적용 후 검증 계획

1. `.\.agents\skills\impeccable\scripts\impeccable.cmd detect .` → **0 anti-patterns, 0 advisories** 확인
2. `node --check js/player.js` 및 `js/*.js` 전체 구문 검증 통과
3. `node --test tests/state.test.js tests/sync.test.js` → **19 / 19 통과** 확인
