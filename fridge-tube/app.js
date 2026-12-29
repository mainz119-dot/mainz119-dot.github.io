/*
 * fridge-tube — 삼성 패밀리허브(세로 화면)용 유튜브 웹앱
 *
 *  · 재생 화면 위치: 위 / 중간 / 아래 (localStorage 저장, 기본 '아래')
 *  · 재생: 영상을 고르면 즉시 YouTube 공식 임베드로 재생 (우회 조회 없음)
 *          플레이어 바의 `우회 시도` 버튼을 누르면 그때 Piped / Invidious 공개 인스턴스에서
 *          광고 없는 스트림을 시도하고, 실패·타임아웃(약 6초) 시 공식 플레이어로 복귀
 *  · 문법: ES2018 이하 호환 (타이젠 구형 Chromium 대응)
 */
(function (global) {
  'use strict';

  var doc = global.document;

  var CONFIG = {
    positions: ['top', 'middle', 'bottom'],
    defaultPosition: 'bottom',
    proxyDeadlineMs: 6000,      // 우회 스트림 전체 시도 예산
    proxyGuardMs: 1200,         // 예산 초과 시 강제 폴백까지 여유
    instanceTimeoutMs: 2600,    // 인스턴스 한 곳당 요청 제한
    videoLoadTimeoutMs: 2600,   // 스트림 URL 하나를 <video>로 시도하는 시간
    searchDeadlineMs: 9000,
    searchTimeoutMs: 3200,
    parallel: 3,                // 동시에 조회하는 인스턴스 수
    maxHistory: 40,
    maxFavorites: 60
  };

  var KEY = {
    pos: 'fridgeTube.position',
    fav: 'fridgeTube.favorites',
    hist: 'fridgeTube.history',
    streamBase: 'fridgeTube.streamBase',
    searchBase: 'fridgeTube.searchBase',
    invCache: 'fridgeTube.invidiousCache'
  };

  var STATUS_LABEL = {
    idle: '대기',
    loading: '우회 연결 중…',
    proxy: '우회 무광고',
    official: '공식 플레이어'
  };

  var TOGGLE_LABEL = {
    idle: '우회 시도',
    loading: '공식 플레이어로 바로 보기',
    proxy: '공식 플레이어로 보기',
    official: '우회 시도'
  };

  var QUICK_CHIPS = [
    { label: '키즈 애니메이션', kind: 'search' },
    { label: '동요', kind: 'search' },
    { label: '뽀로로', kind: 'search' },
    { label: '유튜브 인기', kind: 'trending' },
    { label: '요리 레시피', kind: 'search' }
  ];

  // ---------------------------------------------------------------- storage
  function storeGet(k) {
    try { return global.localStorage.getItem(k); } catch (e) { return null; }
  }
  function storeSet(k, v) {
    try { global.localStorage.setItem(k, v); } catch (e) { /* 저장 불가 환경 무시 */ }
  }
  function readJSON(k, fallback) {
    var raw = storeGet(k);
    if (!raw) return fallback;
    try { return JSON.parse(raw); } catch (e) { return fallback; }
  }
  function writeJSON(k, v) {
    try { storeSet(k, JSON.stringify(v)); } catch (e) { /* ignore */ }
  }

  // ----------------------------------------------------------- pure helpers
  function normalizeId(cand) {
    if (typeof cand !== 'string') return null;
    var s = cand.trim();
    return /^[A-Za-z0-9_-]{11}$/.test(s) ? s : null;
  }

  function extractVideoIdFromUrl(text) {
    var s = String(text || '').trim();
    var url = /^https?:\/\//i.test(s) ? s : 'https://' + s;
    var path = '', query = '';
    try {
      var u = new URL(url);
      path = u.pathname || '';
      query = u.search || '';
    } catch (e) {
      // 아주 오래된 브라우저: 정규식으로 직접 파싱
      var qm = s.match(/\?([^#]*)/);
      query = qm ? '?' + qm[1] : '';
      var pm = s.replace(/^https?:\/\//i, '').match(/^[^/?#]+(\/[^?#]*)?/);
      path = (pm && pm[1]) || '';
    }
    var m = /[?&]v=([A-Za-z0-9_-]{11})(?:[&#]|$)/.exec(query) || /[?&]v=([A-Za-z0-9_-]{11})/.exec(s);
    if (m) return m[1];
    var p = /^\/([A-Za-z0-9_-]{11})(?:[\/?#]|$)/.exec(path);
    if (p) return p[1];
    var named = /^\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{11})/.exec(path) ||
      /\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{11})/.exec(s);
    if (named) return named[1];
    return null;
  }

  function parseYouTubeInput(raw) {
    if (raw === null || raw === undefined) return null;
    var text = String(raw).replace(/^[\s"'<>]+|[\s"'<>]+$/g, '');
    if (!text) return null;
    var lower = text.toLowerCase();
    if (lower.indexOf('youtube.com') >= 0 || lower.indexOf('youtu.be') >= 0 ||
        lower.indexOf('youtube-nocookie.com') >= 0) {
      var id = extractVideoIdFromUrl(text);
      if (id) return { kind: 'video', id: id };
      return { kind: 'query', q: text };
    }
    if (/^[A-Za-z0-9_-]{11}$/.test(text)) return { kind: 'video', id: text };
    return { kind: 'query', q: text };
  }

  function buildEmbedUrl(id) {
    return 'https://www.youtube.com/embed/' + encodeURIComponent(id) +
      '?autoplay=1&rel=0&playsinline=1';
  }

  function thumbUrl(id) {
    return 'https://i.ytimg.com/vi/' + encodeURIComponent(id) + '/mqdefault.jpg';
  }

  function formatDuration(sec) {
    if (sec === null || sec === undefined) return '';
    var n = typeof sec === 'number' ? sec : parseInt(sec, 10);
    if (isNaN(n) || n < 0) return '';
    var h = Math.floor(n / 3600);
    var m = Math.floor((n % 3600) / 60);
    var s = Math.floor(n % 60);
    var mm = (h > 0 && m < 10 ? '0' : '') + m;
    var ss = (s < 10 ? '0' : '') + s;
    return (h > 0 ? h + ':' : '') + mm + ':' + ss;
  }

  function qualityScore(label, mime) {
    var s = String(label || '');
    var m = /(\d{3,4})/.exec(s);
    var h = m ? parseInt(m[1], 10) : 0;
    if (!h) {
      var map = { high: 480, medium: 360, small: 240, tiny: 144, hd720: 720, hd1080: 1080 };
      h = map[s.toLowerCase()] || 0;
    }
    var score;
    if (h === 720) score = 100;
    else if (h === 480) score = 90;
    else if (h === 360) score = 80;
    else if (h === 1080) score = 70;
    else if (h === 240) score = 60;
    else if (h === 144) score = 50;
    else score = 40 + (h > 0 ? Math.min(h, 2000) / 1000 : 0);
    if (mime && /avc1/i.test(mime)) score += 5; // 구형 크로미움은 H.264(mp4)가 가장 안전
    return score;
  }

  function sortCandidates(list) {
    return list
      .map(function (c, i) { return { c: c, i: i, s: qualityScore(c.label, c.mime) }; })
      .sort(function (a, b) { return b.s - a.s || a.i - b.i; })
      .map(function (x) { return x.c; });
  }

  // Piped /streams 응답 → 재생 가능한 (영상+음성) MP4 후보
  function streamCandidatesFromPiped(json) {
    if (!json || !json.videoStreams || !json.videoStreams.length) return [];
    var out = [];
    for (var i = 0; i < json.videoStreams.length; i++) {
      var s = json.videoStreams[i];
      if (!s || !s.url) continue;
      if (s.videoOnly) continue; // 영상만 있는 스트림은 소리가 없다
      var mime = (s.mimeType || '') + ' ' + (s.format || '');
      var ok = /video\/mp4/i.test(s.mimeType || '') || /mpeg_4/i.test(s.format || '') ||
        /mime=video(%2F|\/)mp4/i.test(s.url || '');
      if (!ok) continue;
      out.push({ url: s.url, label: s.quality || '', mime: mime });
    }
    return sortCandidates(out);
  }

  // Invidious /api/v1/videos?local=true 응답 → 재생 가능한 MP4 후보
  function streamCandidatesFromInvidious(json, base) {
    if (!json || !json.formatStreams || !json.formatStreams.length) return [];
    var out = [];
    for (var i = 0; i < json.formatStreams.length; i++) {
      var s = json.formatStreams[i];
      if (!s || !s.url) continue;
      var type = (s.type || '') + ' ' + (s.container || '');
      var isMp4 = /^video\/mp4/i.test(s.type || '') || /^mp4$/i.test(s.container || '') ||
        /mime=video(%2F|\/)mp4/i.test(s.url || '') || /\.mp4(?:[?#]|$)/i.test(s.url || '');
      if (!isMp4) continue;
      var url = s.url;
      if (url.charAt(0) === '/' && base) url = base + url;
      out.push({ url: url, label: s.qualityLabel || s.quality || '', mime: type });
    }
    return sortCandidates(out);
  }

  function normalizePipedItem(it) {
    if (!it) return null;
    if (it.type && it.type !== 'stream') return null;
    var id = null;
    if (it.videoId) id = normalizeId(it.videoId);
    if (!id && it.url) {
      var m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(it.url) || /\/([A-Za-z0-9_-]{11})/.exec(it.url);
      if (m) id = m[1];
    }
    if (!id) return null;
    var dur = null;
    if (typeof it.duration === 'number') dur = it.duration;
    else if (it.duration) {
      var d = parseInt(it.duration, 10);
      if (!isNaN(d)) dur = d;
    }
    return {
      id: id,
      title: it.title || ('유튜브 영상 ' + id),
      author: it.uploaderName || it.uploader || '',
      duration: dur,
      thumb: it.thumbnail || thumbUrl(id),
      views: it.views || 0
    };
  }

  function normalizeInvidiousItem(it) {
    if (!it) return null;
    if (it.type && it.type !== 'video') return null;
    var id = normalizeId(it.videoId || '');
    if (!id) return null;
    var thumb = thumbUrl(id);
    if (it.videoThumbnails && it.videoThumbnails.length) {
      for (var i = 0; i < it.videoThumbnails.length; i++) {
        var t = it.videoThumbnails[i];
        if (t && t.url && (t.quality === 'medium' || t.quality === 'high')) { thumb = t.url; break; }
        if (t && t.url && !thumb) thumb = t.url;
      }
      if (thumb.charAt(0) === '/') thumb = 'https://i.ytimg.com' + thumb;
    }
    var dur = null;
    if (typeof it.lengthSeconds === 'number') dur = it.lengthSeconds;
    else if (it.lengthSeconds) {
      var d = parseInt(it.lengthSeconds, 10);
      if (!isNaN(d)) dur = d;
    }
    return {
      id: id,
      title: it.title || ('유튜브 영상 ' + id),
      author: it.author || '',
      duration: dur,
      thumb: thumb,
      views: it.viewCount || 0
    };
  }

  // --------------------------------------------------------------- network
  function xhrJson(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var finished = false;
      var timer = setTimeout(function () {
        if (finished) return;
        finished = true;
        try { xhr.abort(); } catch (e) {}
        reject(new Error('timeout'));
      }, timeoutMs);
      function fail(reason) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reject(new Error(reason));
      }
      xhr.open('GET', url, true);
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4 || finished) return;
        if (xhr.status >= 200 && xhr.status < 300) {
          var data;
          try { data = JSON.parse(xhr.responseText); } catch (e) { fail('json'); return; }
          finished = true;
          clearTimeout(timer);
          resolve(data);
        } else {
          fail('http_' + xhr.status);
        }
      };
      xhr.onerror = function () { fail('network'); };
      xhr.ontimeout = function () { fail('timeout'); };
      try { xhr.send(); } catch (e) { fail('send'); }
    });
  }

  var dynamicState = { refreshing: null };

  function invalidateDynamic() {
    // 목록이 갱신되면 정렬 캐시를 다시 계산하도록 (없으면 무시)
  }

  function dynamicInvidiousBases() {
    var cfg = global.FRIDGE_TUBE_INSTANCES || {};
    if (!cfg.invidiousListUrl) return [];
    var cached = readJSON(KEY.invCache, null);
    var now = Date.now();
    var fresh = cached && cached.ts && (now - cached.ts) < 12 * 3600 * 1000;
    if (!fresh && !dynamicState.refreshing) {
      dynamicState.refreshing = xhrJson(cfg.invidiousListUrl, 3500).then(function (data) {
        var bases = [];
        if (data && data.length) {
          for (var i = 0; i < data.length; i++) {
            var row = data[i];
            var info = row && row[1];
            if (!info || info.type !== 'https' || !info.api) continue;
            if (info.monitor && info.monitor.down) continue;
            bases.push('https://' + row[0]);
          }
        }
        writeJSON(KEY.invCache, { ts: Date.now(), bases: bases });
        dynamicState.refreshing = null;
        return bases;
      }, function () {
        dynamicState.refreshing = null;
        return [];
      });
    }
    return (cached && cached.bases) || [];
  }

  function orderedInstances(cacheKey) {
    var cfg = global.FRIDGE_TUBE_INSTANCES || { piped: [], invidious: [] };
    var out = [];
    var seen = {};
    var cached = storeGet(cacheKey);
    if (cached) {
      var parts = cached.split('|');
      if (parts.length === 2 && parts[1] && (parts[0] === 'piped' || parts[0] === 'invidious')) {
        out.push({ kind: parts[0], base: parts[1], cached: true });
        seen[cached] = true;
      }
    }
    var i, b, k;
    for (i = 0; i < (cfg.piped || []).length; i++) {
      b = cfg.piped[i];
      k = 'piped|' + b;
      if (!seen[k]) { out.push({ kind: 'piped', base: b }); seen[k] = true; }
    }
    var inv = dynamicInvidiousBases().concat(cfg.invidious || []);
    var seenBase = {};
    for (i = 0; i < inv.length; i++) {
      b = inv[i];
      k = 'invidious|' + b;
      if (seen[k] || seenBase[b]) continue;
      out.push({ kind: 'invidious', base: b });
      seen[k] = true;
      seenBase[b] = true;
    }
    return out;
  }

  function fetchStreams(inst, id, timeoutMs) {
    if (inst.kind === 'piped') {
      return xhrJson(inst.base + '/streams/' + encodeURIComponent(id), timeoutMs).then(function (json) {
        return streamCandidatesFromPiped(json);
      });
    }
    return xhrJson(inst.base + '/api/v1/videos/' + encodeURIComponent(id) + '?local=true', timeoutMs).then(function (json) {
      return streamCandidatesFromInvidious(json, inst.base);
    });
  }

  function fetchSearch(inst, query, timeoutMs) {
    var q = encodeURIComponent(query);
    if (inst.kind === 'piped') {
      return xhrJson(inst.base + '/search?q=' + q + '&filter=videos', timeoutMs).then(function (json) {
        var items = (json && json.items) || [];
        var out = [];
        for (var i = 0; i < items.length; i++) {
          var v = normalizePipedItem(items[i]);
          if (v) out.push(v);
        }
        return out;
      });
    }
    return xhrJson(inst.base + '/api/v1/search?q=' + q + '&type=video', timeoutMs).then(function (json) {
      var out = [];
      if (json && json.length) {
        for (var i = 0; i < json.length; i++) {
          var v = normalizeInvidiousItem(json[i]);
          if (v) out.push(v);
        }
      }
      return out;
    });
  }

  function fetchTrending(inst, timeoutMs) {
    if (inst.kind === 'piped') {
      return xhrJson(inst.base + '/trending?region=KR', timeoutMs).then(function (json) {
        var items = (json && (json.items || json)) || [];
        var out = [];
        for (var i = 0; i < items.length; i++) {
          var v = normalizePipedItem(items[i]);
          if (v) out.push(v);
        }
        return out;
      });
    }
    return xhrJson(inst.base + '/api/v1/trending?region=KR', timeoutMs).then(function (json) {
      var out = [];
      if (json && json.length) {
        for (var i = 0; i < json.length; i++) {
          var v = normalizeInvidiousItem(json[i]);
          if (v) out.push(v);
        }
      }
      return out;
    });
  }

  // 여러 인스턴스를 동시 3개씩 조회해 가장 먼저 성공한 결과를 돌려준다.
  function raceInstances(instances, fetcher, deadline, token) {
    return new Promise(function (resolve) {
      var idx = 0, active = 0, settled = false;
      function finish(v) {
        if (settled) return;
        settled = true;
        resolve(v);
      }
      function cancelled() {
        return token !== null && token !== undefined && token !== playerState.token;
      }
      function pump() {
        if (settled) return;
        if (cancelled()) { finish(null); return; }
        if (Date.now() >= deadline) { if (active === 0) finish(null); return; }
        while (active < CONFIG.parallel && idx < instances.length) {
          start(instances[idx++]);
        }
        if (idx >= instances.length && active === 0) finish(null);
      }
      function start(inst) {
        active++;
        var remain = Math.min(CONFIG.instanceTimeoutMs, Math.max(300, deadline - Date.now()));
        fetcher(inst, remain).then(function (res) {
          active--;
          if (settled) return;
          if (res && res.length) { finish({ inst: inst, items: res }); return; }
          pump();
        }, function () {
          active--;
          if (!settled) pump();
        });
      }
      pump();
    });
  }

  var searchToken = 0;

  function runSearch(query) {
    var deadline = Date.now() + CONFIG.searchDeadlineMs;
    var insts = orderedInstances(KEY.searchBase);
    return raceInstances(insts, function (inst, ms) { return fetchSearch(inst, query, ms); }, deadline, null)
      .then(function (hit) {
        if (!hit) return null;
        storeSet(KEY.searchBase, hit.inst.kind + '|' + hit.inst.base);
        return hit.items;
      });
  }

  function runTrending() {
    var deadline = Date.now() + CONFIG.searchDeadlineMs;
    var insts = orderedInstances(KEY.searchBase);
    return raceInstances(insts, function (inst, ms) { return fetchTrending(inst, ms); }, deadline, null)
      .then(function (hit) {
        if (!hit) return null;
        return hit.items;
      });
  }

  function fetchOEmbed(id) {
    var watch = 'https://www.youtube.com/watch?v=' + id;
    return xhrJson('https://www.youtube.com/oembed?url=' + encodeURIComponent(watch) + '&format=json', 2500)
      .then(function (j) {
        if (!j || !j.title) throw new Error('no title');
        return { title: j.title, author: j.author_name || '', thumb: j.thumbnail_url || thumbUrl(id) };
      })
      .catch(function () {
        return xhrJson('https://noembed.com/embed?url=' + encodeURIComponent(watch), 2500)
          .then(function (j) {
            if (!j || !j.title) return null;
            return { title: j.title, author: j.author_name || '', thumb: j.thumbnail_url || thumbUrl(id) };
          })
          .catch(function () { return null; });
      });
  }

  // ---------------------------------------------------------------- state
  var playerState = {
    token: 0,
    mode: 'idle', // idle | loading | proxy | official
    current: null,
    position: CONFIG.defaultPosition,
    instance: null,
    guard: null
  };

  var state = {
    tab: 'search',
    results: [],
    favorites: [],
    history: [],
    message: '',
    searching: false
  };

  var els = {};
  var docReady = false;

  function loadStoredLists() {
    var f = readJSON(KEY.fav, []);
    var h = readJSON(KEY.hist, []);
    state.favorites = sanitizeList(f);
    state.history = sanitizeList(h);
  }

  function sanitizeList(list) {
    if (!list || !list.length) return [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (v && normalizeId(v.id)) {
        out.push({
          id: v.id,
          title: v.title || ('유튜브 영상 ' + v.id),
          author: v.author || '',
          duration: typeof v.duration === 'number' ? v.duration : null,
          thumb: v.thumb || thumbUrl(v.id)
        });
      }
    }
    return out;
  }

  function isFavorite(id) {
    for (var i = 0; i < state.favorites.length; i++) {
      if (state.favorites[i].id === id) return true;
    }
    return false;
  }

  function toggleFavorite(video) {
    if (!video || !video.id) return;
    if (isFavorite(video.id)) {
      state.favorites = state.favorites.filter(function (v) { return v.id !== video.id; });
    } else {
      state.favorites.unshift(copyVideo(video));
      if (state.favorites.length > CONFIG.maxFavorites) state.favorites.length = CONFIG.maxFavorites;
    }
    writeJSON(KEY.fav, state.favorites);
    renderList();
  }

  function copyVideo(v) {
    return {
      id: v.id,
      title: v.title || ('유튜브 영상 ' + v.id),
      author: v.author || '',
      duration: typeof v.duration === 'number' ? v.duration : null,
      thumb: v.thumb || thumbUrl(v.id)
    };
  }

  function addHistory(video) {
    if (!video || !video.id) return;
    state.history = state.history.filter(function (v) { return v.id !== video.id; });
    state.history.unshift(copyVideo(video));
    if (state.history.length > CONFIG.maxHistory) state.history.length = CONFIG.maxHistory;
    writeJSON(KEY.hist, state.history);
  }

  function updateVideoMeta(video) {
    function patch(list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === video.id) {
          list[i].title = video.title;
          list[i].author = video.author;
          list[i].thumb = video.thumb;
        }
      }
    }
    patch(state.history);
    patch(state.favorites);
    patch(state.results);
    writeJSON(KEY.hist, state.history);
    writeJSON(KEY.fav, state.favorites);
    if (playerState.current && playerState.current.id === video.id) {
      playerState.current.title = video.title;
      playerState.current.author = video.author;
      playerState.current.thumb = video.thumb;
    }
    updateNowTitle();
  }

  // --------------------------------------------------------------- player
  function setBadge() {
    if (!els.badge) return;
    var m = playerState.mode;
    els.badge.className = 'badge ' + m;
    els.badge.textContent = STATUS_LABEL[m] || STATUS_LABEL.idle;
    if (els.toggleBtn) {
      if (m === 'loading' || m === 'proxy' || m === 'official') {
        els.toggleBtn.classList.remove('hidden');
        els.toggleBtn.textContent = TOGGLE_LABEL[m];
      } else {
        els.toggleBtn.classList.add('hidden');
        els.toggleBtn.textContent = TOGGLE_LABEL.idle;
      }
    }
  }

  function updateNowTitle() {
    if (!els.nowTitle) return;
    var c = playerState.current;
    els.nowTitle.textContent = c ? (c.title || ('유튜브 영상 ' + c.id)) : '';
    els.nowTitle.title = els.nowTitle.textContent;
  }

  function hidePlaceholder() {
    if (els.placeholder) els.placeholder.classList.add('hidden');
  }
  function showPlaceholder() {
    if (els.placeholder) els.placeholder.classList.remove('hidden');
  }

  function clearVideoEl() {
    if (!els.video) return;
    try { els.video.pause(); } catch (e) {}
    els.video.removeAttribute('src');
    try { els.video.load(); } catch (e) {}
    els.video.classList.add('hidden');
  }

  function clearFrameEl() {
    if (!els.frame) return;
    els.frame.removeAttribute('src');
    els.frame.classList.add('hidden');
  }

  function setMode(mode) {
    playerState.mode = mode;
    setBadge();
  }

  function showOfficial(video) {
    if (playerState.guard) { clearTimeout(playerState.guard); playerState.guard = null; }
    clearVideoEl();
    hidePlaceholder();
    playerState.instance = null;
    els.frame.src = buildEmbedUrl(video.id);
    els.frame.classList.remove('hidden');
    setMode('official');
  }

  function tryPlayCandidates(cands, token) {
    return new Promise(function (resolve) {
      if (!cands || !cands.length) { resolve(false); return; }
      var videoEl = els.video;
      var i = 0;
      var finished = false;
      var timer = null;

      function cleanup() {
        videoEl.removeEventListener('loadeddata', onOk);
        videoEl.removeEventListener('canplay', onOk);
        videoEl.removeEventListener('playing', onOk);
        videoEl.removeEventListener('error', onErr);
        if (timer) { clearTimeout(timer); timer = null; }
      }
      function done(ok) {
        if (finished) return;
        finished = true;
        cleanup();
        resolve(ok);
      }
      function onOk() { done(true); }
      function onErr() { next(); }
      function next() {
        if (finished) return;
        if (token !== playerState.token) { done(false); return; }
        if (i >= cands.length) { done(false); return; }
        var cand = cands[i++];
        if (timer) clearTimeout(timer);
        els.frame.classList.add('hidden');
        videoEl.classList.remove('hidden');
        hidePlaceholder();
        videoEl.src = cand.url;
        try { videoEl.load(); } catch (e) {}
        try {
          var p = videoEl.play();
          if (p && p.catch) p.catch(function () {});
        } catch (e2) {}
        timer = setTimeout(function () {
          // 이 후보는 로딩이 끝나지 않았다 → 다음 후보
          videoEl.removeEventListener('error', onErr);
          next();
          videoEl.addEventListener('error', onErr);
        }, CONFIG.videoLoadTimeoutMs);
      }

      videoEl.addEventListener('loadeddata', onOk);
      videoEl.addEventListener('canplay', onOk);
      videoEl.addEventListener('playing', onOk);
      videoEl.addEventListener('error', onErr);
      next();
    });
  }

  function attemptProxy(video, token) {
    var deadline = Date.now() + CONFIG.proxyDeadlineMs;
    var insts = orderedInstances(KEY.streamBase);
    var tried = {};
    var chain = Promise.resolve(false);

    function step() {
      if (token !== playerState.token) return Promise.resolve(null);
      if (Date.now() >= deadline) return Promise.resolve(null);
      var remaining = insts.filter(function (x) { return !tried[x.kind + '|' + x.base]; });
      if (!remaining.length) return Promise.resolve(null);
      return raceInstances(remaining, function (inst, ms) {
        return fetchStreams(inst, video.id, ms);
      }, deadline, token).then(function (hit) {
        if (!hit || token !== playerState.token) return null;
        tried[hit.inst.kind + '|' + hit.inst.base] = true;
        return tryPlayCandidates(hit.items, token).then(function (ok) {
          if (token !== playerState.token) return null;
          if (ok) {
            storeSet(KEY.streamBase, hit.inst.kind + '|' + hit.inst.base);
            return hit.inst;
          }
          return step();
        });
      });
    }

    chain = step().then(function (winner) {
      if (token !== playerState.token) return;
      if (winner) {
        if (playerState.guard) { clearTimeout(playerState.guard); playerState.guard = null; }
        clearFrameEl();
        hidePlaceholder();
        els.video.classList.remove('hidden');
        playerState.instance = winner;
        setMode('proxy');
      } else {
        showOfficial(video);
      }
    }, function () {
      if (token !== playerState.token) return;
      showOfficial(video);
    });
    return chain;
  }

  // 기본 재생: 우회 인스턴스를 조회하지 않고 즉시 공식 임베드로 띄운다.
  function playVideo(video) {
    if (!video || !video.id) return;
    playerState.token++; // 진행 중이던 우회 시도가 있으면 무효화
    if (playerState.guard) { clearTimeout(playerState.guard); playerState.guard = null; }
    playerState.current = copyVideo(video);
    playerState.instance = null;
    addHistory(video);
    updateNowTitle();
    clearVideoEl();
    clearFrameEl();
    hidePlaceholder();
    showOfficial(playerState.current);
    if (state.tab === 'hist') renderList();
    else highlightActive();
  }

  // 수동 `우회 시도` 버튼: 지금 재생 중인 영상을 우회 스트림으로 다시 시도해 본다.
  function tryProxy() {
    var v = playerState.current;
    if (!v || !v.id) return;
    playerState.token++;
    var token = playerState.token;
    if (playerState.guard) { clearTimeout(playerState.guard); playerState.guard = null; }
    playerState.instance = null;
    clearVideoEl();
    clearFrameEl();
    hidePlaceholder();
    setMode('loading');

    playerState.guard = setTimeout(function () {
      if (token === playerState.token && playerState.mode === 'loading') {
        playerState.token++; // 진행 중이던 우회 시도 무효화
        showOfficial(playerState.current);
      }
    }, CONFIG.proxyDeadlineMs + CONFIG.proxyGuardMs);

    attemptProxy(playerState.current, token);
  }

  function onToggleMode() {
    var v = playerState.current;
    if (!v) return;
    if (playerState.mode === 'proxy' || playerState.mode === 'loading') {
      playerState.token++;
      showOfficial(v);
    } else if (playerState.mode === 'official') {
      tryProxy();
    }
  }

  // --------------------------------------------------------------- render
  function subText(v) {
    var parts = [];
    if (v.author) parts.push(v.author);
    var d = formatDuration(v.duration);
    if (d) parts.push(d);
    return parts.join(' · ');
  }

  function createItem(video) {
    var li = doc.createElement('li');
    li.className = 'vid-item';
    li.setAttribute('data-id', video.id);
    if (playerState.current && playerState.current.id === video.id) li.classList.add('active');

    var main = doc.createElement('button');
    main.type = 'button';
    main.className = 'vid-main';
    main.setAttribute('data-action', 'play');

    var img = doc.createElement('img');
    img.className = 'vid-thumb';
    img.alt = '';
    img.setAttribute('loading', 'lazy');
    img.src = video.thumb || thumbUrl(video.id);
    img.onerror = function () {
      this.onerror = null;
      this.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(video.id) + '/default.jpg';
    };

    var meta = doc.createElement('span');
    meta.className = 'vid-meta';
    var title = doc.createElement('span');
    title.className = 'vid-title';
    title.textContent = video.title || ('유튜브 영상 ' + video.id);
    var sub = doc.createElement('span');
    sub.className = 'vid-sub';
    sub.textContent = subText(video);
    meta.appendChild(title);
    meta.appendChild(sub);
    main.appendChild(img);
    main.appendChild(meta);
    main.addEventListener('click', function () { playVideo(video); });

    var fav = doc.createElement('button');
    fav.type = 'button';
    fav.className = 'fav-btn';
    var on = isFavorite(video.id);
    fav.textContent = on ? '★' : '☆';
    fav.setAttribute('aria-label', on ? '즐겨찾기 해제' : '즐겨찾기 추가');
    fav.setAttribute('aria-pressed', on ? 'true' : 'false');
    fav.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      toggleFavorite(video);
    });

    li.appendChild(main);
    li.appendChild(fav);
    return li;
  }

  function currentList() {
    if (state.tab === 'favs') return state.favorites;
    if (state.tab === 'hist') return state.history;
    return state.results;
  }

  function renderList() {
    if (!docReady) return;
    var items = currentList();
    var resultsEl = els.results;
    var topEl = els.resultsTop;
    while (resultsEl.firstChild) resultsEl.removeChild(resultsEl.firstChild);
    while (topEl.firstChild) topEl.removeChild(topEl.firstChild);

    var split = (playerState.position === 'middle' && items.length > 1);
    if (split) {
      els.listTop.classList.remove('hidden');
      els.listTop.setAttribute('aria-hidden', 'false');
    } else {
      els.listTop.classList.add('hidden');
      els.listTop.setAttribute('aria-hidden', 'true');
    }

    var half = split ? Math.ceil(items.length / 2) : 0;
    var fragTop = doc.createDocumentFragment();
    var frag = doc.createDocumentFragment();
    for (var i = 0; i < items.length; i++) {
      var node = createItem(items[i]);
      if (i < half) fragTop.appendChild(node);
      else frag.appendChild(node);
    }
    topEl.appendChild(fragTop);
    resultsEl.appendChild(frag);

    var msg = '';
    if (state.searching) msg = '검색 중…';
    else if (state.tab === 'search') {
      msg = items.length ? state.message : (state.message || '검색어를 입력하거나 유튜브 링크를 붙여넣어 보세요.');
    } else if (state.tab === 'favs') {
      msg = items.length ? '' : '아직 즐겨찾기가 없어요. 목록 오른쪽 ☆를 누르면 여기에 저장돼요.';
    } else {
      msg = items.length ? '' : '최근 본 영상이 없어요.';
    }
    els.listMsg.textContent = msg;
    els.listMsg.className = 'list-msg' + (state.searching ? ' searching' : '');
  }

  function highlightActive() {
    if (!docReady) return;
    var nodes = doc.querySelectorAll('.vid-item');
    for (var i = 0; i < nodes.length; i++) {
      var id = nodes[i].getAttribute('data-id');
      if (playerState.current && playerState.current.id === id) nodes[i].classList.add('active');
      else nodes[i].classList.remove('active');
    }
  }

  function renderChips() {
    if (!els.chips) return;
    els.chips.innerHTML = '';
    for (var i = 0; i < QUICK_CHIPS.length; i++) {
      var chip = QUICK_CHIPS[i];
      var b = doc.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.setAttribute('data-chip', chip.label);
      b.setAttribute('data-kind', chip.kind);
      b.textContent = chip.label;
      (function (c) {
        b.addEventListener('click', function () { onChip(c); });
      })(chip);
      els.chips.appendChild(b);
    }
  }

  function setTabUI(tab) {
    if (!els.tabs) return;
    var btns = els.tabs.querySelectorAll('.tab-btn');
    for (var i = 0; i < btns.length; i++) {
      var t = btns[i].getAttribute('data-tab');
      btns[i].setAttribute('aria-selected', t === tab ? 'true' : 'false');
      btns[i].classList.toggle('tab-active', t === tab);
    }
  }

  function switchTab(tab) {
    if (tab !== 'search' && tab !== 'favs' && tab !== 'hist') return;
    state.tab = tab;
    setTabUI(tab);
    renderList();
  }

  function updateSegmentUI() {
    if (!els.seg) return;
    var btns = els.seg.querySelectorAll('.seg-btn');
    for (var i = 0; i < btns.length; i++) {
      var p = btns[i].getAttribute('data-pos');
      var active = p === playerState.position;
      btns[i].setAttribute('aria-pressed', active ? 'true' : 'false');
      btns[i].classList.toggle('seg-active', active);
    }
  }

  function applyPosition(pos, skipRender) {
    if (CONFIG.positions.indexOf(pos) < 0) pos = CONFIG.defaultPosition;
    playerState.position = pos;
    if (doc) doc.body.setAttribute('data-position', pos);
    storeSet(KEY.pos, pos);
    updateSegmentUI();
    if (!skipRender) renderList();
  }

  function readPosition() {
    var p = storeGet(KEY.pos);
    if (p && CONFIG.positions.indexOf(p) >= 0) return p;
    return CONFIG.defaultPosition;
  }

  // ------------------------------------------------------------- searches
  function handleSearchInput(raw) {
    var parsed = parseYouTubeInput(raw);
    if (!parsed) return;
    if (parsed.kind === 'video') {
      searchToken++;
      var video = {
        id: parsed.id,
        title: '유튜브 영상 ' + parsed.id,
        author: '',
        duration: null,
        thumb: thumbUrl(parsed.id)
      };
      state.tab = 'search';
      state.searching = false;
      state.results = [video];
      state.message = '';
      setTabUI('search');
      renderList();
      playVideo(video);
      fetchOEmbed(parsed.id).then(function (info) {
        if (!info) return;
        video.title = info.title || video.title;
        video.author = info.author || '';
        if (info.thumb) video.thumb = info.thumb;
        updateVideoMeta(video);
        renderList();
        updateNowTitle();
      });
      return;
    }
    runQuery(parsed.q);
  }

  function runQuery(q) {
    state.tab = 'search';
    setTabUI('search');
    var tk = ++searchToken;
    state.searching = true;
    state.message = '';
    state.results = [];
    renderList();
    runSearch(q).then(function (items) {
      if (tk !== searchToken) return;
      state.searching = false;
      if (!items) {
        state.results = [];
        state.message = '검색 서버에 연결하지 못했어요. 유튜브 링크나 영상 ID를 붙여넣으면 바로 재생돼요.';
      } else {
        state.results = items;
        state.message = items.length ? '' : '검색 결과가 없어요. 다른 검색어를 입력해 보세요.';
      }
      renderList();
    });
  }

  function loadTrending() {
    state.tab = 'search';
    setTabUI('search');
    var tk = ++searchToken;
    state.searching = true;
    state.message = '';
    state.results = [];
    renderList();
    runTrending().then(function (items) {
      if (tk !== searchToken) return;
      state.searching = false;
      if (!items) {
        state.results = [];
        state.message = '인기 목록을 불러오지 못했어요. 유튜브 링크나 검색어를 이용해 주세요.';
      } else {
        state.results = items;
        state.message = items.length ? '' : '인기 목록이 비어 있어요.';
      }
      renderList();
    });
  }

  function onChip(chip) {
    if (chip.kind === 'trending') {
      loadTrending();
      return;
    }
    if (els.input) els.input.value = '';
    runQuery(chip.label);
  }

  // ---------------------------------------------------------------- wiring
  function bindEvents() {
    els.form.addEventListener('submit', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      var raw = els.input ? els.input.value : '';
      handleSearchInput(raw);
    });
    els.seg.addEventListener('click', function (ev) {
      var t = ev.target;
      while (t && t !== els.seg && !t.getAttribute('data-pos')) t = t.parentNode;
      if (!t || t === els.seg) return;
      applyPosition(t.getAttribute('data-pos'));
    });
    els.tabs.addEventListener('click', function (ev) {
      var t = ev.target;
      while (t && t !== els.tabs && !t.getAttribute('data-tab')) t = t.parentNode;
      if (!t || t === els.tabs) return;
      switchTab(t.getAttribute('data-tab'));
    });
    els.toggleBtn.addEventListener('click', onToggleMode);
  }

  function init() {
    els.form = doc.getElementById('search-form');
    els.input = doc.getElementById('search-input');
    els.seg = doc.getElementById('pos-seg');
    els.tabs = doc.getElementById('tabs');
    els.chips = doc.getElementById('chips');
    els.results = doc.getElementById('results');
    els.resultsTop = doc.getElementById('results-top');
    els.listTop = doc.getElementById('list-top');
    els.listArea = doc.getElementById('list-area');
    els.listMsg = doc.getElementById('list-msg');
    els.playerCard = doc.getElementById('player-card');
    els.video = doc.getElementById('player-video');
    els.frame = doc.getElementById('player-frame');
    els.placeholder = doc.getElementById('player-placeholder');
    els.badge = doc.getElementById('mode-badge');
    els.nowTitle = doc.getElementById('now-title');
    els.toggleBtn = doc.getElementById('toggle-mode-btn');

    if (!els.form || !els.video) return;
    docReady = true;
    loadStoredLists();
    renderChips();
    bindEvents();
    applyPosition(readPosition(), true);
    setTabUI('search');
    setBadge();
    renderList();
  }

  var api = {
    CONFIG: CONFIG,
    KEY: KEY,
    STATUS_LABEL: STATUS_LABEL,
    TOGGLE_LABEL: TOGGLE_LABEL,
    QUICK_CHIPS: QUICK_CHIPS,
    normalizeId: normalizeId,
    extractVideoIdFromUrl: extractVideoIdFromUrl,
    parseYouTubeInput: parseYouTubeInput,
    buildEmbedUrl: buildEmbedUrl,
    thumbUrl: thumbUrl,
    formatDuration: formatDuration,
    qualityScore: qualityScore,
    streamCandidatesFromPiped: streamCandidatesFromPiped,
    streamCandidatesFromInvidious: streamCandidatesFromInvidious,
    normalizePipedItem: normalizePipedItem,
    normalizeInvidiousItem: normalizeInvidiousItem,
    applyPosition: applyPosition,
    readPosition: readPosition,
    getPosition: function () { return playerState.position; },
    getMode: function () { return playerState.mode; },
    getCurrent: function () { return playerState.current; },
    getInstance: function () { return playerState.instance; },
    getTab: function () { return state.tab; },
    getResults: function () { return state.results; },
    getFavorites: function () { return state.favorites; },
    getHistory: function () { return state.history; },
    playVideo: playVideo,
    tryProxy: tryProxy,
    toggleFavorite: toggleFavorite,
    switchTab: switchTab,
    handleSearchInput: handleSearchInput,
    runQuery: runQuery,
    loadTrending: loadTrending,
    onToggleMode: onToggleMode,
    renderList: renderList,
    orderedInstances: orderedInstances
  };
  global.FridgeTube = api;

  if (typeof doc !== 'undefined' && doc) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
    else init();
  }
})(typeof window !== 'undefined' ? window : this);
