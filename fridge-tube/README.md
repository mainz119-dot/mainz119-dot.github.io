# fridge-tube — 삼성 패밀리허브(세로 화면)용 유튜브 웹앱

배포 주소: **https://mainz119-dot.github.io/fridge-tube/**

## 무엇을 해 주나

- 냉장고(세로로 긴 화면)에서 아이들 눈높이에 맞춰 **재생 화면 위치를 `위` / `중간` / `아래`**로 원탭 전환 (기본 `아래`, `localStorage` 저장).
- 검색어 입력, 빠른 검색 칩(키즈 애니메이션·동요·뽀로로·유튜브 인기·요리 레시피), **유튜브 링크/영상 ID 붙여넣기** 지원.
- 영상을 고르거나 링크/ID를 입력하면 우회 인스턴스 조회 없이 **즉시 YouTube 공식 임베드(`youtube.com/embed/<ID>`)로 재생**한다.
- 플레이어 바의 **`우회 시도`** 버튼을 누를 때만 Piped / Invidious 공개 인스턴스에서 광고 없는 MP4 스트림을 시도하고, 모두 실패하거나 6초 안에 재생이 시작되지 않으면 공식 플레이어로 되돌아간다. 우회 재생 중에는 `공식 플레이어로 보기` 버튼으로 즉시 공식으로 전환할 수 있다.
- 플레이어 바에 현재 모드 배지(`공식 플레이어` / `우회 연결 중…` / `우회 무광고`).
- ⭐ 즐겨찾기, 🕘 최근 본 영상(`localStorage` 저장).
- 타이젠 구형 Chromium 호환: 프레임워크 없이 바닐라 HTML/CSS/JS, ES2018 이하 문법, `aspect-ratio`/`inset` 등 최신 CSS 미사용.

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면 골격 (단일 페이지) |
| `styles.css` | 다크 테마, 위치별 flex `order` 배치, 44px 이상 터치 버튼, 1080px 넓은 화면용 확대 규칙 |
| `app.js` | 파싱·정규화·공식 임베드 즉시 재생·수동 `우회 시도`(인스턴스 병렬 조회·`<video>` 재생 시도·공식 폴백)·목록/즐겨찾기/히스토리 렌더 |
| `instances.js` | 2026-12-29 실측 기준 Piped/Invidious 인스턴스 우선순위 목록 |
| `tests/test_core.py` | 순수 로직 단위 테스트 (quickjs) — 링크 파싱, 임베드 URL, 스트림 후보 추출, 정규화 |
| `tests/test_e2e.py` | Playwright Chromium DOM/E2E 테스트 — 위치 전환/유지, 즉시 공식 재생, 수동 우회 시도 실패 폴백·성공 재생, 검색/즐겨찾기/최근 본, 중간 위치 목록 분할 |
| `tests/live_probe.py` | 모킹 없이 실제 네트워크로 폴백 동작을 확인하는 진단 스크립트 |
| `tests/screenshots/` | 540×960 / 1080×1920 스크린샷 |

## 테스트 실행

```bash
python3 tests/test_core.py
LD_LIBRARY_PATH=/workspace/.chromedeps/rootfs/usr/lib/x86_64-linux-gnu python3 tests/test_e2e.py
```

## 공개 프록시 인스턴스 현황 (2026-12-29 실측)

작업 환경에서 `curl` 로 확인한 결과:

- Piped `/streams/<id>` 가 정상 JSON 을 준 공개 인스턴스는 **없었음**.
  - `pipedapi.reallyaweso.me`, `api.piped.minionflo.net`, `yapi.vyper.me` → HTTP 200 이지만 JS 챌린지 HTML(또는 브라우저 CORS 헤더 없음)
  - `pipedapi.ducks.party`, `api.piped.private.coffee` → healthcheck 200, `/streams` 500
  - `pipedapi.kavin.rocks` → Cloudflare 521, `pipedapi.adminforge.de` → 410, `pipedapi.leptons.xyz` → 502
  - `piped-api.lunar.icu` → TLS handshake 실패, 나머지 다수는 작업 환경 DNS 에서 이름이 풀리지 않음(Piped 공식 uptime 에서는 Up 으로 표시되어 목록 뒤쪽에 포함)
- Invidious: 공개 목록(`https://api.invidious.io/instances.json`)상 API 가 열린 곳은 `yt.chocolatemoo53.com` 한 곳뿐이었고 이 환경 IP 에서는 403.
  `inv.nadeko.net` → "Endpoint disabled", `yewtu.be`/`invidious.tiekoetter.com`/`invidious.f5.si` → 403,
  `invidious.materialio.us` → 500, `invidious.protokolla.fi`/`inv.tokhmi.xyz` → CAPTCHA HTML.

그래서 앱은:

1. 기본 재생에서는 우회 인스턴스를 전혀 조회하지 않고 즉시 공식 임베드를 띄웁니다.
2. 사용자가 `우회 시도` 버튼을 누르거나 검색·인기 목록을 불러올 때 `api.invidious.io/instances.json`(CORS 허용)을 읽어 API 가 열린 살아 있는 Invidious 인스턴스를 목록 앞쪽에 보태고,
3. Piped → Invidious 순서로 **3개씩 병렬** 조회하며, 성공한 인스턴스(`kind|base`)를 `localStorage` 에 기억해 다음 우회 시도 때 먼저 시도하고,
4. 우회 시도 전체 예산 6초(인스턴스 1회 2.6초, 영상 로드 1회 2.6초) 안에 재생이 시작되지 않으면 공식 임베드로 돌아갑니다.

가정용 회선(냉장고가 붙은 IP)은 데이터센터 IP 와 차단 정책이 다를 수 있어, 위 인스턴스들이 냉장고에서는 살아 있을 가능성을 남겨 두고 모두 시도합니다.
실제로 이 환경에서 링크를 붙여넣으면 **0.06초** 만에 공식 플레이어가 뜨고 임베드 iframe 은 HTTP 200 으로 로드됐습니다. `우회 시도` 를 눌렀을 때는 공개 인스턴스들이 모두 실패해 **6.20초** 만에 공식 플레이어로 돌아왔습니다(`tests/live_probe.py`).

## 배포 위치에 관한 메모

`gh repo create mainz119-dot/fridge-tube` 는 GitHub App 자격증명에 저장소 생성 권한이 없어 `403 Resource not accessible by integration (createRepository)` 로 거부됐습니다.
대신 이미 GitHub Pages 가 켜져 있는 `mainz119-dot/mainz119-dot.github.io` 저장소의 `fridge-tube/` 하위 폴더로 올렸고, 요청하신 주소 `https://mainz119-dot.github.io/fridge-tube/` 그대로 서빙됩니다.
따로 저장소가 필요하면 사용자가 GitHub 에서 빈 저장소 `fridge-tube` 를 만든 뒤 그대로 푸시하면 됩니다 (`work/fridge-tube/site/fridge-tube/` 가 해당 내용).
