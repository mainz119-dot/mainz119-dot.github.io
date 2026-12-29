/*
 * fridge-tube 공개 프록시 인스턴스 목록 (2026-12-29 실측 기준)
 *
 * 작업 환경에서 curl(프록시 없음, 해외 데이터센터 IP)로 각 인스턴스의
 *   Piped     : GET <base>/healthcheck , GET <base>/streams/<VIDEO_ID>
 *   Invidious : GET <base>/api/v1/videos/<VIDEO_ID>
 * 를 조회한 결과를 우선순위에 반영했습니다.
 *
 *  - HTTP 200 응답 (우선 시도)
 *      Piped     : pipedapi.reallyaweso.me, api.piped.minionflo.net, yapi.vyper.me (JS 챌린지 HTML 반환)
 *                  pipedapi.ducks.party (healthcheck 200, /streams 500), api.piped.private.coffee (동일)
 *      Invidious : 없음 (yt.chocolatemoo53.com 은 이 환경 IP 에서 403)
 *  - 응답은 했으나 현재 오류: pipedapi.kavin.rocks(521), pipedapi.adminforge.de(410),
 *      pipedapi.leptons.xyz(502), inv.nadeko.net("Endpoint disabled"), yewtu.be(403),
 *      invidious.tiekoetter.com(403), invidious.f5.si(403), invidious.materialio.us(500),
 *      invidious.protokolla.fi / inv.tokhmi.xyz (CAPTCHA HTML)
 *  - 작업 환경 DNS 로 이름이 풀리지 않았으나 Piped 공식 uptime(status.piped.video, 2026-12-29)에서
 *    "Up" 으로 표시된 인스턴스: piped-api.lunar.icu, api.looleh.xyz, pipedapi.nosebs.ru,
 *      pipedapi-libre.kavin.rocks, pa.il.ax, api.piped.privacydev.net, pipedapi.palveluntarjoaja.eu,
 *      pdapi.vern.cc, api.piped.yt, pipedapi.drgns.space, piapi.ggtyler.dev,
 *      api.piped.minionflo.net, pipedapi.ngn.tf, piped-api.codespace.cz
 *    (가정용 회선에서는 열려 있을 가능성이 있어 뒤쪽 순서로 포함)
 *
 * 브라우저는 방문할 때마다 https://api.invidious.io/instances.json (CORS 허용)을 읽어
 * API 가 열린 살아 있는 Invidious 인스턴스를 목록 맨 앞에 보태기도 합니다.
 */
(function (global) {
  'use strict';

  global.FRIDGE_TUBE_INSTANCES = {
    invidiousListUrl: 'https://api.invidious.io/instances.json',
    piped: [
      'https://pipedapi.reallyaweso.me',
      'https://api.piped.minionflo.net',
      'https://yapi.vyper.me',
      'https://pipedapi.ducks.party',
      'https://api.piped.private.coffee',
      'https://pipedapi.kavin.rocks',
      'https://piped-api.lunar.icu',
      'https://api.looleh.xyz',
      'https://pipedapi.nosebs.ru',
      'https://pipedapi-libre.kavin.rocks',
      'https://pa.il.ax',
      'https://api.piped.privacydev.net',
      'https://pipedapi.palveluntarjoaja.eu',
      'https://pdapi.vern.cc',
      'https://api.piped.yt',
      'https://pipedapi.drgns.space',
      'https://piapi.ggtyler.dev',
      'https://pipedapi.ngn.tf',
      'https://piped-api.codespace.cz',
      'https://pipedapi.leptons.xyz',
      'https://pipedapi.adminforge.de'
    ],
    invidious: [
      'https://yt.chocolatemoo53.com',
      'https://invidious.nerdvpn.de',
      'https://invidious.tiekoetter.com',
      'https://inv.nadeko.net',
      'https://yewtu.be',
      'https://invidious.f5.si',
      'https://invidious.materialio.us',
      'https://invidious.protokolla.fi',
      'https://inv.tokhmi.xyz'
    ]
  };
})(window);
