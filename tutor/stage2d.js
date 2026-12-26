/*
 * 3D AI 회화 튜터 — 2D 가벼운 캐릭터 무대 (패밀리허브 냉장고 안전 모드)
 *
 *  · Three.js / WebGL / VRM 을 전혀 쓰지 않습니다 (내려받는 바이트 0).
 *  · avatar.js 와 똑같은 window.AvatarBridge / window.__avatarDebug API 를 제공하므로
 *    app.js(실시간 음성 대화·자막·병음·복습 노트·데모·에코 차단)는 수정 없이 그대로 동작합니다.
 *  · 캐릭터마다 입 다묾/중간/벌림 정지 이미지 3장(characters2d/*.webp)을 겹쳐 두고,
 *    실시간 음성의 RMS 진폭(AvatarBridge.mouth)에 맞춰 크로스페이드해 입 모양을 만듭니다.
 *  · 말할 때는 입 모양과 함께 캐릭터가 살짝 튀어 오르고, 아래 음파 막대가 진폭에 맞춰 춤춥니다.
 *  · 오래된 타이젠(삼성 인터넷)에서도 돌도록 ES5 문법(var/function)만 씁니다.
 */
(function () {
  'use strict';

  var D = (window.__avatarDebug = {
    ready: false,
    modelReady: false,
    modelError: '',
    webgl: false,
    mode2d: true,
    renderMode: '2d',
    pose: 'idle',
    mode: 'en',
    blinkCount: 0,
    mouth: 0,
    speakText: '',
    errors: [],
    frames: 0,
    simTime: 0,
    theme: '',
    bones: 0,
    expressions: [],
    armDeg: { left: 0, right: 0 },
    model: '2d-still',
    character: '',
    characterName: '',
    background: '',
    bgReady: false,
    swaps: 0,
    lowSpec: true,
    effects: { particles: false, rings: false, extraLights: false }
  });
  window.addEventListener('error', function (e) {
    D.errors.push(String((e && e.message) || e));
  });

  var THEMES = {
    en: { accent: '#3CE8C6', bg1: '#071b2b', bg2: '#04101c', glow: 'rgba(60, 232, 198, 0.20)', glow2: 'rgba(61, 139, 255, 0.18)' },
    zh: { accent: '#FFA469', bg1: '#1d0d13', bg2: '#10060a', glow: 'rgba(255, 164, 105, 0.20)', glow2: 'rgba(255, 95, 126, 0.18)' },
    es: { accent: '#FFD76A', bg1: '#1d1608', bg2: '#0f0a04', glow: 'rgba(255, 215, 106, 0.20)', glow2: 'rgba(255, 165, 61, 0.18)' }
  };

  // 캐릭터별 기본 배경·이미지(모두 로컬 characters2d/*.webp)
  var CHARACTERS = {
    victoria: { name: '빅토리아', img: 'characters2d/victoria', bg: 'classroom' },
    shino:    { name: '시노',     img: 'characters2d/shino',    bg: 'study' },
    fumiriya: { name: '후미리야', img: 'characters2d/fumiriya', bg: 'library' },
    vita:     { name: '비타',     img: 'characters2d/vita',     bg: 'studio' },
    vivi:     { name: '비비',     img: 'characters2d/vivi',     bg: 'cafe' }
  };

  var BACKGROUNDS = {
    cafe: 'backgrounds/cafe.webp',
    study: 'backgrounds/study.webp',
    studio: 'backgrounds/studio.webp',
    library: 'backgrounds/library.webp',
    classroom: 'backgrounds/classroom.webp'
  };

  var S = {
    pose: 'idle',
    mode: 'en',
    mouth: 0,
    mouthTarget: 0,
    speaking: false,
    character: '',
    manualMouth: -1,
    charIndex: 0,
    nodPulse: 0,
    theme: THEMES.en
  };
  var BG = { id: '', locked: false, front: 0, els: [] };
  var EL = {};
  var loadSeq = 0;
  var rafId = 0;
  var startedAt = 0;
  var prevTs = 0;
  var lastFrame = 0;
  var FRAME_MS = 33;   // 초당 약 30장 — 아주 가볍게
  var readySent = false;

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function damp(cur, target, lambda, dt) { return lerp(cur, target, 1 - Math.exp(-lambda * dt)); }
  function $id(id) { return document.getElementById(id); }

  function showLoading(show, text) {
    var el = $id('loading');
    if (!el) return;
    var t = $id('loadingText');
    if (t && text) t.textContent = text;
    if (show) el.classList.remove('hidden');
    else el.classList.add('hidden');
  }

  function notifyReady() {
    if (readySent) return;
    readySent = true;
    if (window.AndroidAvatar && window.AndroidAvatar.onReady) {
      try { window.AndroidAvatar.onReady(); } catch (e) {}
    }
  }

  // ------------------------------------------------------------- 배경 (avatar.js 와 동일)
  function initBackground() {
    BG.els = [$id('bgA'), $id('bgB')];
    BG.els.forEach(function (el) { if (el) el.classList.remove('on'); });
  }

  function setBackground(id, lock) {
    var src = BACKGROUNDS[id];
    if (!src) return false;
    if (lock) BG.locked = true;
    if (BG.id === id) { D.background = id; return true; }
    var el = BG.els[1 - BG.front];
    var prev = BG.els[BG.front];
    if (!el || !prev) return false;
    BG.id = id;
    D.background = id;
    var img = new Image();
    img.onload = function () {
      if (BG.id !== id) return;
      el.style.backgroundImage = 'url("' + src + '")';
      el.classList.add('on');
      prev.classList.remove('on');
      BG.front = 1 - BG.front;
      D.bgReady = true;
    };
    img.onerror = function () { D.errors.push('bg: ' + src); };
    img.src = src;
    return true;
  }

  function autoBackground() {
    BG.locked = false;
    var c = CHARACTERS[S.character];
    if (c) setBackground(c.bg);
  }

  // ------------------------------------------------------------- 테마
  function applyTheme(mode) {
    var t = THEMES[mode] || THEMES.en;
    S.theme = t;
    S.mode = mode;
    D.mode = mode;
    D.theme = mode;
    var root = document.documentElement;
    try {
      root.style.setProperty('--bg1', t.bg1);
      root.style.setProperty('--bg2', t.bg2);
      root.style.setProperty('--glow', t.glow);
      root.style.setProperty('--glow2', t.glow2);
      root.style.setProperty('--s2d-accent', t.accent);
    } catch (e) {}
  }

  // ------------------------------------------------------------- 포즈
  function setRootClass() {
    if (!EL.root) return;
    var pos = 'pose-' + S.pose;
    var cls = 's2d-root ' + pos + ((S.pose === 'speaking' || S.mouth > 0.04) ? ' speaking' : '');
    if (EL.root.className !== cls) EL.root.className = cls;
  }

  function applyPose(pose) {
    if (['idle', 'listening', 'thinking', 'speaking'].indexOf(pose) < 0) return false;
    S.pose = pose;
    D.pose = pose;
    S.speaking = pose === 'speaking';
    D.speaking = S.speaking;
    if (pose !== 'speaking') S.mouthTarget = 0;
    setRootClass();
    return true;
  }

  // ------------------------------------------------------------- 캐릭터 이미지
  function applyCharacterImages(c) {
    if (!c) return;
    var base = c.img + '.webp';
    EL.base.src = base;
    EL.base.style.visibility = 'visible';
    EL.mid.src = c.img + '-mid.webp';
    EL.open.src = c.img + '-open.webp';
    EL.mid.style.opacity = '0';
    EL.open.style.opacity = '0';
  }

  function setCharacter(id, bgOverride) {
    var c = CHARACTERS[id];
    if (!c) return false;
    if (bgOverride) BG.locked = false;
    var bg = bgOverride || (BG.locked ? BG.id : c.bg);
    if (bg) setBackground(bg);
    if (S.character === id && D.modelReady) return true;
    S.character = id;
    D.character = id;
    D.characterName = c.name;
    D.swaps++;
    D.modelReady = false;
    showLoading(true, c.name + ' 불러오는 중…');

    var seq = ++loadSeq;
    var probe = new Image();
    probe.onload = function () {
      if (seq !== loadSeq) return;
      applyCharacterImages(c);
      D.modelError = '';
      D.modelReady = true;
      showLoading(false);
      notifyReady();
    };
    probe.onerror = function () {
      if (seq !== loadSeq) return;
      D.modelError = 'img load failed: ' + c.img;
      D.errors.push('char2d: ' + c.img);
      showLoading(false);
      notifyReady();
    };
    probe.src = c.img + '.webp';
    return true;
  }

  // ------------------------------------------------------------- 입 모양·움직임
  function vowelFor(ch) {
    if (!ch) return null;
    var c = ch.charCodeAt(0);
    if (c >= 0xAC00 && c <= 0xD7A3) {
      var j = Math.floor((c - 0xAC00) / 28) % 21;
      if (j === 8 || j === 11 || j === 12) return 'oh';
      if (j === 13 || j === 14 || j === 15 || j === 16 || j === 17 || j === 18) return 'ou';
      if (j === 1 || j === 5 || j === 6 || j === 7 || j === 19 || j === 20) return 'ee';
      if (j === 3) return 'ih';
      return 'aa';
    }
    var l = ch.toLowerCase();
    if ('a'.indexOf(l) >= 0) return 'aa';
    if ('o'.indexOf(l) >= 0 || 'w'.indexOf(l) >= 0 || 'q'.indexOf(l) >= 0) return 'oh';
    if ('u'.indexOf(l) >= 0) return 'ou';
    if ('e'.indexOf(l) >= 0) return 'ee';
    if ('i'.indexOf(l) >= 0 || 'y'.indexOf(l) >= 0) return 'ih';
    return null;
  }
  var VOWEL_OPEN = { aa: 1.0, oh: 0.82, ou: 0.62, ee: 0.52, ih: 0.42 };

  function computeMouthTarget(t) {
    if (S.manualMouth >= 0) return clamp(S.manualMouth, 0, 1);
    if (S.pose === 'speaking' && S.speaking) {
      var txt = D.speakText || '';
      var idx = clamp(S.charIndex, 0, Math.max(0, txt.length - 1));
      var vowel = vowelFor(txt.charAt(idx)) || 'aa';
      var speed = S.mode === 'zh' ? 8.6 : 7.2;
      var syl = 0.5 + 0.5 * Math.sin(t * speed + S.charIndex * 0.62);
      var jitter = 0.5 + 0.5 * Math.sin(t * speed * 1.63 + 1.1);
      var amp = 0.28 + 0.72 * Math.pow(syl * 0.7 + jitter * 0.3, 1.2);
      return clamp(amp * (VOWEL_OPEN[vowel] || 0.8), 0, 1);
    }
    return 0;
  }

  function update(dt, t) {
    S.mouthTarget = computeMouthTarget(t);
    S.mouth = damp(S.mouth, S.mouthTarget, 16, dt);
    if (S.mouth < 0.002) S.mouth = 0;
    D.mouth = S.mouth;
    var m = S.mouth;

    // 입 이미지 3장: 다묾(0) → 중간(0.5) → 벌림(1)
    if (EL.mid) EL.mid.style.opacity = clamp(m / 0.5, 0, 1).toFixed(3);
    if (EL.open) EL.open.style.opacity = clamp((m - 0.5) / 0.5, 0, 1).toFixed(3);

    // 표정·자세별 아주 가벼운 움직임(transform 하나만 바꿉니다)
    var breath = Math.sin(t * 1.5);
    var sway = Math.sin(t * 0.42);
    var ty = 0, rot = 0, sc = 1;
    if (S.pose === 'listening') {
      ty = 0.35 + 0.2 * breath;
      rot = 1.1 + 0.25 * sway;
      sc = 1.005;
    } else if (S.pose === 'thinking') {
      ty = 0.2 + 0.15 * Math.sin(t * 0.9);
      rot = -0.9 + 0.3 * Math.sin(t * 0.7);
      sc = 0.995;
    } else if (S.pose === 'speaking') {
      ty = -0.35 - 1.9 * m;
      sc = 1 + 0.012 * m + 0.003 * breath;
      rot = 0.45 * sway;
    } else {
      ty = 0.35 * breath;
      rot = 0.32 * sway;
      sc = 1 + 0.003 * breath;
    }
    if (S.nodPulse > 0) {
      ty -= Math.sin((1 - S.nodPulse) * Math.PI) * 1.4;
      S.nodPulse = Math.max(0, S.nodPulse - dt * 1.9);
    }
    if (EL.stack) {
      EL.stack.style.transform = 'translate3d(0,' + ty.toFixed(3) + '%,0) rotate(' + rot.toFixed(3) + 'deg) scale(' + sc.toFixed(4) + ')';
      EL.stack.style.webkitTransform = EL.stack.style.transform;
    }

    // 말할 때 배경 빛무리와 음파 막대
    var glowOp = 0.42 + 0.5 * m + 0.06 * Math.sin(t * 0.9);
    if (EL.glow) {
      EL.glow.style.opacity = clamp(glowOp, 0, 1).toFixed(3);
      var gs = 1 + 0.06 * m;
      EL.glow.style.transform = 'scale(' + gs.toFixed(3) + ')';
      EL.glow.style.webkitTransform = EL.glow.style.transform;
    }
    if (EL.bars && EL.bars.length) {
      for (var i = 0; i < EL.bars.length; i++) {
        var ph = t * (5.2 + i * 0.7) + i * 1.7;
        var wob = 0.55 + 0.45 * Math.sin(ph);
        var hgt = 4 + clamp(m * 30 * wob + (S.pose === 'speaking' ? 2 * wob : 0), 0, 34);
        EL.bars[i].style.height = hgt.toFixed(1) + 'px';
        EL.bars[i].style.opacity = (0.45 + 0.55 * m).toFixed(2);
      }
    }
    setRootClass();

    D.frames++;
    D.simTime += dt;
    if (!D.ready) D.ready = true;
  }

  function tick(now) {
    rafId = requestAnimationFrame(tick);
    if (document.hidden) return;
    var ts = (now != null) ? now : ((window.performance && performance.now) ? performance.now() : new Date().getTime());
    if (lastFrame && ts - lastFrame < FRAME_MS) return;
    lastFrame = ts;
    var dt = prevTs ? Math.min(0.1, (ts - prevTs) / 1000) : 0.033;
    if (dt <= 0) dt = 0.033;
    prevTs = ts;
    var t = (ts - startedAt) / 1000;
    try {
      update(dt, t);
    } catch (e) {
      D.errors.push(String((e && e.message) || e));
    }
  }

  // ------------------------------------------------------------- boot
  function buildDom() {
    var stageEl = $id('stage');
    if (!stageEl) return false;
    stageEl.innerHTML = '';
    var root = document.createElement('div');
    root.id = 'stage2d';
    root.className = 's2d-root pose-idle';
    root.innerHTML =
      '<div class="s2d-glow" id="s2dGlow"></div>' +
      '<div class="s2d-char" id="s2dChar"><div class="s2d-stack" id="s2dStack">' +
        '<img class="s2d-img" id="s2dBase" alt="" draggable="false">' +
        '<img class="s2d-img s2d-over" id="s2dMid" alt="" draggable="false">' +
        '<img class="s2d-img s2d-over" id="s2dOpen" alt="" draggable="false">' +
      '</div></div>' +
      '<div class="s2d-dots" id="s2dDots"><i></i><i></i><i></i></div>' +
      '<div class="s2d-wave" id="s2dWave"><i></i><i></i><i></i><i></i><i></i></div>';
    stageEl.appendChild(root);
    EL.root = root;
    EL.glow = $id('s2dGlow');
    EL.stack = $id('s2dStack');
    EL.base = $id('s2dBase');
    EL.mid = $id('s2dMid');
    EL.open = $id('s2dOpen');
    EL.bars = root.querySelectorAll('.s2d-wave i');
    try { EL.base.style.visibility = 'hidden'; } catch (e) {}
    var fb = $id('fallback');
    if (fb) fb.style.display = 'none';
    return true;
  }

  function boot() {
    if (!buildDom()) {
      D.errors.push('stage2d: #stage not found');
      notifyReady();
      return;
    }
    initBackground();
    applyTheme('en');

    window.AvatarBridge = {
      ready: true,
      renderMode: '2d',
      setMode: function (m) { applyTheme(m === 'zh' ? 'zh' : (m === 'es' ? 'es' : 'en')); },
      getMode: function () { return S.mode; },
      setPose: applyPose,
      setState: applyPose,
      setLowSpec: function (on) { D.lowSpec = true; return true; },
      getLowSpec: function () { return true; },
      getLowSpecFps: function () { return Math.round(1000 / FRAME_MS); },
      setCharacter: function (id, bg) { return setCharacter(id, bg); },
      setBackground: function (id) { return setBackground(id, true); },
      autoBackground: autoBackground,
      getCharacter: function () { return S.character; },
      getBackground: function () { return BG.id; },
      characters: function () { return Object.keys(CHARACTERS); },
      backgrounds: function () { return Object.keys(BACKGROUNDS); },
      speakSegment: function (text, lang) {
        D.speakText = text || '';
        S.charIndex = 0;
        S.manualMouth = -1;
        applyPose('speaking');
        if (lang === 'zh' || lang === 'es') S.mode = lang;
      },
      progress: function (i) { S.charIndex = i | 0; },
      mouth: function (v) { S.manualMouth = clamp(Number(v) || 0, 0, 1); },
      endSpeak: function () {
        S.manualMouth = -1;
        D.speakText = '';
        applyPose('idle');
        S.mouthTarget = 0;
      },
      nod: function () { S.nodPulse = 1; }
    };

    var start = window.__AVATAR_CHARACTER;
    if (!start) {
      try { start = new URLSearchParams(location.search).get('c'); } catch (e) { start = ''; }
    }
    setCharacter(start || 'victoria');

    startedAt = (window.performance && performance.now) ? performance.now() : new Date().getTime();
    rafId = requestAnimationFrame(tick);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
