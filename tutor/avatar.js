/*
 * 3D AI 회화 튜터 — 애니풍 3D 사람 아바타 (VRM + @pixiv/three-vrm, 오프라인 번들)
 *
 *  · 5명의 VRM 모델을 assets/www/models/{id}.vrm 에서 로컬 로드하고 앱 안에서 바뀔 수 있음
 *  · 캐릭터마다 어울리는 배경 사진(assets/www/backgrounds/*.webp)을 크로스페이드로 교체
 *  · T-포즈 금지: 상완·전완·어깨를 회전해 팔을 자연스럽게 내린 대기 자세
 *  · 상반신 프레이밍 + 3점 조명 (키·필·림)
 *  · 표정: 눈 깜빡임, 모음(aa·ih·ou·ee·oh) 기반 립싱크, 미소·경청 표정
 *  · 모션: 호흡, 고개 끄덕임·기울임, 시선(lookAt), 스프링본(머리카락)
 *  · 상태: idle · listening · thinking · speaking / 테마: en(민트·블루) · zh(코랄·레드) · es(앰버·골드)
 *
 *  안드로이드에서는 window.AvatarBridge 로 조작합니다.
 *    AvatarBridge.setMode('en'|'zh'|'es')
 *    AvatarBridge.setPose('idle'|'listening'|'thinking'|'speaking')
 *    AvatarBridge.setCharacter('victoria'|'shino'|'fumiriya'|'vita'|'vivi')
 *    AvatarBridge.setBackground('cafe'|'study'|'studio'|'library'|'classroom')
 *    AvatarBridge.autoBackground()   — 캐릭터에 어울리는 기본 배경으로 되돌림
 *    AvatarBridge.speakSegment(text, lang)
 *    AvatarBridge.progress(charIndex)
 *    AvatarBridge.endSpeak()
 *    AvatarBridge.mouth(0..1)
 *    AvatarBridge.nod()
 *    AvatarBridge.setLowSpec(true|false)   — v2.1.3 저사양 3D 모드(픽셀 1배·~26fps·효과 최소)
 */
(function () {
  'use strict';

  var D = (window.__avatarDebug = {
    ready: false,
    modelReady: false,
    modelError: '',
    webgl: true,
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
    model: '',
    character: '',
    characterName: '',
    background: '',
    bgReady: false,
    swaps: 0,
    lowSpec: false,
    effects: {},
  });
  window.addEventListener('error', function (e) {
    D.errors.push(String((e && e.message) || e));
  });

  var THEMES = {
    en: {
      accent: 0x3ce8c6,
      accent2: 0x3d8bff,
      rim: 0xbdf6ea,
      fill: 0xdcecff,
      key: 0xfff6ec,
      bg1: '#071b2b',
      bg2: '#04101c',
      glow: 'rgba(60, 232, 198, 0.20)',
      glow2: 'rgba(61, 139, 255, 0.18)'
    },
    zh: {
      accent: 0xffa469,
      accent2: 0xff5f7e,
      rim: 0xffd9bb,
      fill: 0xffe8de,
      key: 0xfff4ec,
      bg1: '#1d0d13',
      bg2: '#10060a',
      glow: 'rgba(255, 164, 105, 0.20)',
      glow2: 'rgba(255, 95, 126, 0.18)'
    },
    // v2.1.0 — 스페인어: 따뜻한 앰버·골드
    es: {
      accent: 0xffd76a,
      accent2: 0xffa53d,
      rim: 0xffe9b8,
      fill: 0xfff4dc,
      key: 0xfff8f0,
      bg1: '#1d1608',
      bg2: '#0f0a04',
      glow: 'rgba(255, 215, 106, 0.20)',
      glow2: 'rgba(255, 165, 61, 0.18)'
    }
  };

  // ---------------------------------------------------------- 5명 캐릭터·배경
  // 앱에 내장한 5명(모두 VRoid CC0 샘플). 캐릭터를 바꾸면 어울리는 배경도 함께 바뀝니다.
  var CHARACTERS = {
    victoria: { name: '빅토리아', url: 'models/victoria.vrm', bg: 'classroom' },
    shino:    { name: '시노',     url: 'models/shino.vrm',    bg: 'study' },
    fumiriya: { name: '후미리야', url: 'models/fumiriya.vrm', bg: 'library' },
    vita:     { name: '비타',     url: 'models/vita.vrm',     bg: 'studio' },
    vivi:     { name: '비비',     url: 'models/vivi.vrm',     bg: 'cafe' }
  };
  var BACKGROUNDS = {
    cafe: 'backgrounds/cafe.webp',          // 아늑한 카페 — 비비
    study: 'backgrounds/study.webp',        // 밝은 스터디룸 — 시노
    studio: 'backgrounds/studio.webp',      // 미래적 AI 스튜디오 — 비타
    library: 'backgrounds/library.webp',    // 클래식 서재 — 후미리야
    classroom: 'backgrounds/classroom.webp' // 노을 교실 — 빅토리아
  };
  // 후보 비교 렌더용: window.__VRM_URL 을 주면 그 모델만 배경 없이 띄웁니다.
  var CUSTOM_URL = window.__VRM_URL || '';
  var MODEL_HEIGHT = 1.62; // 월드 단위(미터) — 모델 키를 이 값에 맞춰 정규화

  var S = {
    pose: 'idle',
    mode: 'en',
    mouth: 0,
    mouthTarget: 0,
    speaking: false,
    charIndex: 0,
    manualMouth: -1,
    nodPulse: 0,
    blink: { next: 1.4, t: -1, dur: 0.16, k: 0, double: 0 },
    saccade: { next: 1.0, x: 0, y: 0, tx: 0, ty: 0 },
    gazeX: 0, gazeY: 0,
    headX: 0, headY: 0, headZ: 0,
    bodyY: 0, bodyZ: 0,
    eyeOpen: 1,
    smile: 0,
    theme: THEMES.en,
    character: ''
  };

  var P = {};       // 씬 오브젝트(링·파티클·조명)

  // v2.1.3 — 저사양 3D 모드 (갤럭시 탭 어드밴스드2 2018 / RAM 3GB 등)
  //   · 픽셀 비율 1배 · 화면을 초당 약 26장까지만 그림 · 반짝임(링·글로우·입자·바닥 그림자) 끔
  //   · 앱이 AvatarBridge.setLowSpec(true/false) 로 언제든(통화 중에도) 바꿀 수 있고,
  //     첫 화면부터 적용되도록 index.html?low=1 로도 들어옵니다. 기본값은 꺼짐.
  var LOW = {
    enabled: (function () {
      try {
        return new URLSearchParams(location.search).get('low') === '1';
      } catch (e) {
        return false;
      }
    })(),
    maxFps: 26,
    frameMs: 1000 / 26,
    lastFrame: 0
  };

  function pixelRatio() {
    return LOW.enabled ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  }
  var vrm = null;
  var bones = {};   // 정규화 본 노드
  var expr = {};    // 사용 가능한 표정 이름
  var root = null;  // 모델을 담는 그룹
  var lookTarget = null;

  var renderer, scene, camera, clock, stageEl;
  var camDist = 2.05;
  var focusY = 1.24;
  var wantSize = { h: 0.72, w: 0.60 };

  // ---------------------------------------------------------------- helpers
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function damp(cur, target, lambda, dt) { return lerp(cur, target, 1 - Math.exp(-lambda * dt)); }

  function radialTexture(inner, mid, size) {
    size = size || 256;
    var cv = document.createElement('canvas');
    cv.width = cv.height = size;
    var ctx = cv.getContext('2d');
    var g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, inner);
    g.addColorStop(0.42, mid);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    var tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // ------------------------------------------------------------------ scene
  function buildRenderer() {
    stageEl = document.getElementById('stage');
    try {
      // 웹(냉장고 3D 테스트)용: 안티앨리어싱 끔 · 저전력 GPU 요청 · 스텐실 버퍼 생략으로 최대한 가볍게
      renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'low-power', stencil: false });
    } catch (e) {
      D.webgl = false;
      document.getElementById('fallback').style.display = 'flex';
      return false;
    }
    renderer.setPixelRatio(pixelRatio());
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // MToon(애니풍 셰이딩)은 톤매핑 없이 sRGB 로 그대로 내보낼 때 색이 가장 자연스럽습니다.
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = false;
    stageEl.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(30, 1, 0.05, 30);
    camera.position.set(0, focusY, camDist);
    camera.lookAt(0, focusY, 0);
    return true;
  }

  function buildLights() {
    var t = S.theme;
    scene.add(new THREE.HemisphereLight(0xf2f7ff, 0x232a34, 0.85));

    var key = new THREE.DirectionalLight(t.key, 1.55);
    key.position.set(1.35, 2.35, 2.1);
    scene.add(key);
    P.key = key;

    var fill = new THREE.DirectionalLight(t.fill, 0.55);
    fill.position.set(-1.9, 1.35, 1.75);
    scene.add(fill);
    P.fill = fill;

    var rim = new THREE.DirectionalLight(t.rim, 0.95);
    rim.position.set(-1.9, 2.0, -2.6);
    scene.add(rim);
    P.rim = rim;

    var rim2 = new THREE.DirectionalLight(t.accent2, 0.7);
    rim2.position.set(2.2, 1.5, -2.1);
    scene.add(rim2);
    P.rim2 = rim2;

    var bounce = new THREE.PointLight(0xffd9c2, 0.35, 3.2, 2);
    bounce.position.set(0.2, 0.9, 1.6);
    scene.add(bounce);
    P.bounce = bounce;
  }

  function buildStage() {
    var ringMat1 = new THREE.MeshBasicMaterial({
      color: S.theme.accent, transparent: true, opacity: 0.40,
      blending: THREE.AdditiveBlending, depthWrite: false
    });
    var r1 = new THREE.Mesh(new THREE.TorusGeometry(0.30, 0.004, 8, 128), ringMat1);
    r1.position.set(0, focusY + 0.03, -0.85);
    scene.add(r1);
    P.ring1 = r1;

    var ringMat2 = new THREE.MeshBasicMaterial({
      color: S.theme.accent2, transparent: true, opacity: 0.24,
      blending: THREE.AdditiveBlending, depthWrite: false
    });
    var r2 = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.003, 8, 128), ringMat2);
    r2.position.set(0, focusY + 0.03, -1.05);
    scene.add(r2);
    P.ring2 = r2;

    var glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: radialTexture('rgba(255,255,255,0.45)', 'rgba(255,255,255,0.10)'),
      color: S.theme.accent, transparent: true, opacity: 0.26,
      blending: THREE.AdditiveBlending, depthWrite: false
    }));
    glow.scale.set(1.7, 1.7, 1);
    glow.position.set(0, focusY - 0.02, -1.5);
    scene.add(glow);
    P.glow = glow;

    var COUNT = 70;
    var geo = new THREE.BufferGeometry();
    var pos = new Float32Array(COUNT * 3);
    var seed = new Float32Array(COUNT);
    for (var i = 0; i < COUNT; i++) {
      var a = Math.random() * Math.PI * 2;
      var rad = 0.28 + Math.random() * 0.52;
      pos[i * 3] = Math.cos(a) * rad;
      pos[i * 3 + 1] = focusY - 0.38 + Math.random() * 0.76;
      pos[i * 3 + 2] = Math.sin(a) * rad * 0.45 - 0.55;
      seed[i] = Math.random();
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    var pmat = new THREE.PointsMaterial({
      size: 0.024,
      map: radialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0.3)', 64),
      color: S.theme.accent, transparent: true, opacity: 0.55,
      depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true
    });
    var particles = new THREE.Points(geo, pmat);
    scene.add(particles);
    P.particles = particles;
    P.particleBase = pos.slice(0);
    P.particleSeed = seed;

    var dots = new THREE.Group();
    for (var d = 0; d < 3; d++) {
      var m = new THREE.Mesh(
        new THREE.SphereGeometry(0.019, 14, 12),
        new THREE.MeshBasicMaterial({ color: S.theme.accent, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending })
      );
      m.position.set((d - 1) * 0.062, 0, 0);
      dots.add(m);
    }
    dots.visible = false;
    scene.add(dots);
    P.thinkDots = dots;

    // 발밑 소프트 섀도 — 상반신만 보이므로 아주 옅게.
    var floor = new THREE.Sprite(new THREE.SpriteMaterial({
      map: radialTexture('rgba(0,0,0,0.55)', 'rgba(0,0,0,0.14)'),
      transparent: true, opacity: 0.0, depthWrite: false, color: 0x000000
    }));
    floor.scale.set(1.5, 0.5, 1);
    floor.position.set(0, 0.01, 0.15);
    scene.add(floor);
    P.floor = floor;
  }

  // ------------------------------------------------------------- 저사양 모드
  /** 저사양 모드에서 끄는 무대 효과 — 켜면 원래대로 돌아옵니다. */
  function applyStageEffects() {
    var show = !LOW.enabled;
    if (P.ring1) P.ring1.visible = show;
    if (P.ring2) P.ring2.visible = show;
    if (P.glow) P.glow.visible = show;
    if (P.particles) P.particles.visible = show;
    if (P.floor) P.floor.visible = show;
    // 조명도 두 개(림2·바운스)를 꺼서 픽셀당 계산을 줄입니다(얼굴 밝기는 그대로).
    if (P.rim2) P.rim2.visible = show;
    if (P.bounce) P.bounce.visible = show;
    if (P.thinkDots) P.thinkDots.visible = show && S.pose === 'thinking';
    D.lowSpec = LOW.enabled;
    D.effects = {
      particles: !!(P.particles && P.particles.visible),
      rings: !!(P.ring1 && P.ring1.visible),
      extraLights: !!(P.rim2 && P.rim2.visible)
    };
    try { document.body.classList.toggle('low-spec', LOW.enabled); } catch (e) { }
  }

  function setLowSpec(on, fps) {
    LOW.enabled = !!on;
    // 두 번째 인자로 초당 장면 수를 바꿀 수 있습니다(1~60, 기본 26) — 검증용.
    var f = Number(fps);
    if (f >= 1 && f <= 60) {
      LOW.maxFps = Math.round(f);
      LOW.frameMs = 1000 / LOW.maxFps;
    }
    LOW.lastFrame = 0;
    if (renderer && stageEl) {
      renderer.setPixelRatio(pixelRatio());
      frame();
    }
    applyStageEffects();
    return LOW.enabled;
  }

  // ------------------------------------------------------------- background
  var BG = { id: '', locked: false, front: 0, els: [] };

  function initBackground() {
    BG.els = [document.getElementById('bgA'), document.getElementById('bgB')];
    BG.els.forEach(function (el) { if (el) el.classList.remove('on'); });
  }

  /** 배경을 크로스페이드로 바꿉니다. lock=true 면 사용자가 직접 고른 배경으로 고정합니다. */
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
      if (BG.id !== id) return; // 더 새로운 배경이 먼저 도착했으면 이 요청은 버립니다.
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

  /** 사용자가 직접 고른 배경을 풀고 캐릭터에 어울리는 기본 배경으로 돌아갑니다. */
  function autoBackground() {
    BG.locked = false;
    var c = CHARACTERS[S.character];
    if (c) setBackground(c.bg);
  }

  function showLoading(show, text) {
    var el = document.getElementById('loading');
    if (!el) return;
    var t = document.getElementById('loadingText');
    if (t && text) t.textContent = text;
    el.classList.toggle('hidden', !show);
  }

  // ---------------------------------------------------------------- vrm load
  function humanoidBones() {
    var names = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
      'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
      'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'];
    names.forEach(function (n) {
      try {
        var b = vrm.humanoid.getNormalizedBoneNode(n);
        if (b) bones[n] = b;
      } catch (e) { /* 본이 없는 모델은 건너뜁니다. */ }
    });
  }

  function setupExpressions() {
    var names = ['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight',
      'happy', 'relaxed', 'sad', 'angry', 'neutral'];
    var em = vrm.expressionManager;
    if (!em) return;
    names.forEach(function (n) {
      try {
        if (em.getExpression(n)) { expr[n] = n; D.expressions.push(n); }
      } catch (e) { /* 무시 */ }
    });
    // VRM0 는 blink 하나로 양눈을 감습니다. 없으면 좌우를 함께 씁니다.
    if (!expr.blink && expr.blinkLeft && expr.blinkRight) {
      expr.blinkLeftPair = true;
    }
  }

  function setExpression(name, v) {
    if (!vrm || !vrm.expressionManager || !expr[name]) return;
    try { vrm.expressionManager.setValue(name, clamp(v, 0, 1)); } catch (e) {}
  }

  var loadSeq = 0;

  /** 이전 모델의 GPU 자원(지오메트리·머티리얼·텍스처)을 모두 해제해 메모리 누수를 막습니다. */
  function disposeModel() {
    var old = vrm;
    if (!old && !root) return;
    try {
      if (root) scene.remove(root);
      if (old && old.scene) {
        old.scene.traverse(function (o) {
          if (o.geometry && o.geometry.dispose) o.geometry.dispose();
          var mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : null;
          if (!mats) return;
          mats.forEach(function (m) {
            if (!m) return;
            ['map', 'normalMap', 'emissiveMap', 'alphaMap', 'aoMap', 'roughnessMap', 'metalnessMap',
              'matcap', 'gradientMap', 'shadeMultiplyTexture', 'outlineWidthMultiplyTexture'].forEach(function (k) {
              if (m[k] && m[k].dispose) m[k].dispose();
            });
            if (m.dispose) m.dispose();
          });
        });
      }
      if (VRM && VRM.VRMUtils && VRM.VRMUtils.deepDispose && old && old.scene) {
        VRM.VRMUtils.deepDispose(old.scene);
      }
    } catch (e) { D.errors.push('dispose: ' + e); }
    if (lookTarget) { scene.remove(lookTarget); lookTarget = null; }
    vrm = null;
    root = null;
    bones = {};
    expr = {};
    D.expressions = [];
    D.bones = 0;
  }

  function loadModel(url) {
    var seq = ++loadSeq;
    var loader = new GLTFLoader();
    loader.register(function (parser) { return new VRM.VRMLoaderPlugin(parser); });
    loader.load(url, function (gltf) {
      if (seq !== loadSeq) return; // 더 새로운 요청이 먼저 있으면 늦게 도착한 모델은 버립니다.
      try { attachModel(gltf); } catch (e) { failModel(e); }
    }, undefined, function (err) {
      if (seq !== loadSeq) return;
      failModel(err);
    });
  }

  // ---------------------------------------------------------------- 텍스처 축소(메모리 절약)
  // VRM 텍스처는 최대 1024px 안팎이라 GPU 메모리를 크게 씁니다. 저사양 3D 에서는 512, 일반에서도 1024 로 제한합니다.
  var TEX_MAX_LOW = 512;
  var TEX_MAX_HIGH = 1024;

  function shrinkTexture(tex, maxSize) {
    try {
      var img = tex && tex.image;
      if (!img) return;
      var w = img.width || img.videoWidth || 0;
      var h = img.height || img.videoHeight || 0;
      if (!w || !h) return;
      if (w <= maxSize && h <= maxSize) return;
      var scale = maxSize / (w > h ? w : h);
      var cw = Math.max(1, Math.round(w * scale));
      var ch = Math.max(1, Math.round(h * scale));
      var cv = document.createElement('canvas');
      cv.width = cw; cv.height = ch;
      var ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0, cw, ch);
      if (img.close) { try { img.close(); } catch (e1) {} }
      tex.image = cv;
      tex.needsUpdate = true;
      D.texturesShrunk = (D.texturesShrunk || 0) + 1;
    } catch (e) { D.errors.push('tex: ' + e); }
  }

  function shrinkSlot(v, maxSize) {
    if (!v) return;
    if (v.isTexture) { shrinkTexture(v, maxSize); return; }
    // MToon 은 uniform 슬롯({ value: Texture })에 텍스처를 담습니다.
    if (typeof v === 'object' && v.value && v.value.isTexture) shrinkTexture(v.value, maxSize);
  }

  function shrinkMaterial(m, maxSize) {
    if (!m) return;
    try {
      // map·normalMap 같은 기본 재질 속성
      for (var k in m) {
        if (Object.prototype.hasOwnProperty.call(m, k)) shrinkSlot(m[k], maxSize);
      }
      // @pixiv/three-vrm MToon 의 텍스처 getter 들은 uniforms 를 거쳐 노출됩니다.
      if (m.uniforms) {
        for (var u in m.uniforms) {
          if (Object.prototype.hasOwnProperty.call(m.uniforms, u)) shrinkSlot(m.uniforms[u], maxSize);
        }
      }
      // 구버전 MToonMaterial 을 위한 대비
      ['shadeMultiplyTexture', 'shadingShiftTexture', 'rimMultiplyTexture', 'uvAnimationMaskTexture', 'matcapTexture', 'outlineWidthMultiplyTexture'].forEach(function (n) {
        try { shrinkSlot(m[n], maxSize); } catch (e2) {}
      });
    } catch (e) { D.errors.push('texMat: ' + e); }
  }

  function shrinkModelTextures(model, maxSize) {
    if (!model || !model.scene || !maxSize) return;
    model.scene.traverse(function (o) {
      var mat = o.material;
      if (!mat) return;
      var mats = Array.isArray(mat) ? mat : [mat];
      mats.forEach(function (m) { shrinkMaterial(m, maxSize); });
    });
  }

  function attachModel(gltf) {
    vrm = gltf.userData.vrm;
    if (!vrm) throw new Error('VRM 데이터를 찾지 못했습니다.');
    D.model = (vrm.meta && vrm.meta.name) || (vrm.meta && vrm.meta.title) || '';

    // VRM 0.x 는 -Z 를 바라보므로 +Z(카메라) 쪽으로 돌립니다.
    try {
      if (vrm.meta && String(vrm.meta.metaVersion) === '0') VRM.VRMUtils.rotateVRM0(vrm);
    } catch (e) { D.errors.push('rotateVRM0: ' + e); }

    root = new THREE.Group();
    scene.add(root);
    root.add(vrm.scene);

    vrm.scene.traverse(function (o) {
      o.frustumCulled = false;
      if (o.isMesh || o.isSkinnedMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        if (o.material) {
          var mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach(function (m) { if (m && m.map) m.map.anisotropy = LOW.enabled ? 1 : 4; });
        }
      }
    });

    // 텍스처 축소: 저사양 3D 는 1024px, 그 외 2048px 를 넘는 텍스처를 줄입니다.
    D.texMax = LOW.enabled ? TEX_MAX_LOW : TEX_MAX_HIGH;
    D.texturesShrunk = 0;
    shrinkModelTextures(vrm, D.texMax);

    humanoidBones();
    setupExpressions();
    D.bones = Object.keys(bones).length;

    // 키를 1.62m 로 정규화하고 발을 y=0 에 맞춥니다.
    vrm.scene.updateMatrixWorld(true);
    var box = new THREE.Box3().setFromObject(vrm.scene);
    var h = Math.max(0.001, box.max.y - box.min.y);
    var scale = MODEL_HEIGHT / h;
    root.scale.setScalar(scale);
    root.position.y = -box.min.y * scale;
    root.rotation.y = 0;

    // 시선 타깃 — 카메라 앞쪽에 둡니다.
    lookTarget = new THREE.Object3D();
    lookTarget.position.set(0, focusY + 0.06, 2.2);
    scene.add(lookTarget);
    if (vrm.lookAt) {
      vrm.lookAt.target = lookTarget;
      vrm.lookAt.autoUpdate = true;
    }

    // 상반신 프레이밍: 머리 위치를 기준으로 초점을 잡습니다.
    var headPos = new THREE.Vector3();
    if (bones.head) bones.head.getWorldPosition(headPos);
    else headPos.set(0, MODEL_HEIGHT * 0.9, 0);
    // 머리 위치에서 조금 아래를 초점으로 잡아 상반신을 담습니다.
    // 상단 캐릭터 칩줄이 머리끝을 가리지 않도록 v1.0.2 에서 0.12m 내렸습니다.
    // (window.__FOCUS_OFFSET 은 배치를 비교해 볼 때만 쓰는 실험용 값입니다.)
    focusY = headPos.y + (typeof window.__FOCUS_OFFSET === 'number' ? window.__FOCUS_OFFSET : 0.02);
    wantSize.h = Math.max(0.86, headPos.y * 0.62);
    wantSize.w = 0.58;
    if (P.ring1) P.ring1.position.y = focusY + 0.03;
    if (P.ring2) P.ring2.position.y = focusY + 0.03;
    if (P.glow) P.glow.position.y = focusY - 0.02;
    lookTarget.position.y = focusY + 0.06;
    if (P.thinkDots) P.thinkDots.position.set(0.26, headPos.y + 0.19, 0.12);

    applyPose(S.pose || 'idle', true);
    applyTheme(S.mode, true);
    frame();
    D.framing = {
      fov: camera.fov, camY: camera.position.y, focusY: focusY,
      headY: headPos.y, boxH: h, scale: scale, aspect: wOverH()
    };

    D.modelReady = true;
    D.character = S.character;
    D.characterName = (CHARACTERS[S.character] && CHARACTERS[S.character].name) || '';
    var stage = document.getElementById('stage');
    if (stage) stage.classList.remove('swapping');
    var el = document.getElementById('loading');
    if (el) el.classList.add('hidden');
    notifyReady();
  }

  function swapModel(url) {
    var stage = document.getElementById('stage');
    if (stage) stage.classList.add('swapping');
    D.modelReady = false;
    disposeModel();
    loadModel(url);
  }

  /** 캐릭터를 바꿉니다(같은 캐릭터면 그대로). bgOverride 를 주면 배경까지 함께 지정합니다. */
  function setCharacter(id, bgOverride) {
    var c = CHARACTERS[id];
    if (!c) return false;
    if (bgOverride) BG.locked = false; // 캐릭터를 직접 고를 땐 그 캐릭터의 기본 배경으로
    var bg = bgOverride || (BG.locked ? BG.id : c.bg);
    if (bg) setBackground(bg);
    if (S.character === id && vrm) return true;
    S.character = id;
    D.character = id;
    D.characterName = c.name;
    D.swaps++;
    showLoading(true, c.name + ' 불러오는 중…');
    swapModel(c.url);
    return true;
  }

  var readySent = false;
  function notifyReady() {
    if (readySent) return;
    readySent = true;
    if (window.AndroidAvatar && window.AndroidAvatar.onReady) {
      try { window.AndroidAvatar.onReady(); } catch (e) {}
    }
  }

  function failModel(err) {
    D.modelError = String((err && err.message) || err || 'load failed');
    D.errors.push('model: ' + D.modelError);
    D.modelReady = false;
    var stage = document.getElementById('stage');
    if (stage) stage.classList.remove('swapping');
    showLoading(false);
    var fb = document.getElementById('fallback');
    fb.style.display = 'flex';
    fb.innerHTML = '3D 아바타를 불러오지 못했어요.<br>앱을 다시 실행해 주세요.';
    // 화면이 비어 보이지 않도록 무대만이라도 살려 두고 준비 신호는 보냅니다.
    notifyReady();
  }

  // ---------------------------------------------------------------- pose
  var ARM = {
    down: 1.24,   // 상완을 몸 옆으로 내리는 각(rad) — T-포즈 해제
    out: 0.06,    // 살짝 벌림
    elbow: 0.26,  // 팔꿈치 굽힘
    shoulder: 0.09,
    hand: 0.12
  };

  function applyPose(pose, immediate) {
    if (['idle', 'listening', 'thinking', 'speaking'].indexOf(pose) < 0) return;
    S.pose = pose;
    D.pose = pose;
    S.speaking = pose === 'speaking';
    D.speaking = S.speaking;
    if (P.thinkDots) P.thinkDots.visible = !LOW.enabled && pose === 'thinking';
    if (pose !== 'speaking') S.mouthTarget = 0;
    if (pose === 'listening') S.saccade.next = 0;
    if (immediate) poseArms();
  }

  // T-포즈를 풀어 자연스럽게 팔을 내린 자세를 만듭니다.
  function poseArms() {
    if (!vrm) return;
    var l = bones.leftUpperArm, r = bones.rightUpperArm;
    var ll = bones.leftLowerArm, rl = bones.rightLowerArm;
    var ls = bones.leftShoulder, rs = bones.rightShoulder;
    var lh = bones.leftHand, rh = bones.rightHand;

    if (l) l.rotation.set(ARM.out, 0.10, ARM.down);
    if (r) r.rotation.set(ARM.out, -0.10, -ARM.down);
    if (ll) ll.rotation.set(ARM.elbow, -0.05, 0.02);
    if (rl) rl.rotation.set(ARM.elbow, 0.05, 0.02);
    if (ls) ls.rotation.set(0, 0, -ARM.shoulder);
    if (rs) rs.rotation.set(0, 0, ARM.shoulder);
    if (lh) lh.rotation.set(0.06, 0, -ARM.hand);
    if (rh) rh.rotation.set(0.06, 0, ARM.hand);

    // 실제 각도를 기록해 T-포즈 여부를 검증합니다.
    if (l) D.armDeg.left = THREE.MathUtils.radToDeg(Math.abs(l.rotation.z));
    if (r) D.armDeg.right = THREE.MathUtils.radToDeg(Math.abs(r.rotation.z));
  }

  // ---------------------------------------------------------------- theme
  function applyTheme(mode, immediate) {
    var t = THEMES[mode] || THEMES.en;
    S.theme = t;
    S.mode = mode;
    D.mode = mode;
    D.theme = mode;
    document.documentElement.style.setProperty('--bg1', t.bg1);
    document.documentElement.style.setProperty('--bg2', t.bg2);
    document.documentElement.style.setProperty('--glow', t.glow);
    document.documentElement.style.setProperty('--glow2', t.glow2);

    if (P.ring1) P.ring1.material.color.set(t.accent);
    if (P.ring2) P.ring2.material.color.set(t.accent2);
    if (P.glow) P.glow.material.color.set(t.accent);
    if (P.particles) P.particles.material.color.set(t.accent);
    if (P.rim) P.rim.color.set(t.rim);
    if (P.rim2) P.rim2.color.set(t.accent2);
    if (P.fill) P.fill.color.set(t.fill);
    if (P.key) P.key.color.set(t.key);
    if (P.thinkDots) {
      P.thinkDots.children.forEach(function (d) { d.material.color.set(t.accent); });
    }
  }

  // ------------------------------------------------------------- animation
  function blinkUpdate(dt) {
    var b = S.blink;
    if (b.t >= 0) {
      b.t += dt;
      var p = b.t / b.dur;
      if (p >= 1) {
        b.t = -1;
        b.k = 0;
        D.blinkCount++;
        if (b.double > 0) { b.double--; b.t = 0; }
      } else {
        b.k = p < 0.42 ? (p / 0.42) : (1 - (p - 0.42) / 0.58);
        b.k = b.k * b.k * (3 - 2 * b.k);
      }
    } else {
      b.next -= dt;
      if (b.next <= 0) {
        b.t = 0; b.k = 0;
        b.double = Math.random() < 0.16 ? 1 : 0;
        b.next = 2.2 + Math.random() * 3.8;
      }
    }
  }

  // 발화 중인 글자에 맞춰 모음을 고릅니다(한글 음절 → 모음 인덱스).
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

  function updateMouth(t, dt) {
    var open = 0, vowel = null;
    if (S.manualMouth >= 0) {
      // v2.0.0 — 실시간 음성의 RMS 를 그대로 입 벌림으로 씁니다(앱이 25Hz 로 보냄).
      open = S.manualMouth;
      vowel = S.mode === 'zh' ? 'aa' : 'aa';
      S.mouthTarget = clamp(open, 0, 1);
    } else if (S.pose === 'speaking' && S.speaking) {
      var txt = D.speakText || '';
      var idx = clamp(S.charIndex, 0, Math.max(0, txt.length - 1));
      var ch = txt.charAt(idx);
      vowel = vowelFor(ch) || 'aa';
      var speed = S.mode === 'zh' ? 8.6 : 7.2;
      var syl = 0.5 + 0.5 * Math.sin(t * speed + S.charIndex * 0.62);
      var jitter = 0.5 + 0.5 * Math.sin(t * speed * 1.63 + 1.1);
      var amp = 0.28 + 0.72 * Math.pow(syl * 0.7 + jitter * 0.3, 1.2);
      S.mouthTarget = clamp(amp * (VOWEL_OPEN[vowel] || 0.8), 0, 1);
    } else {
      S.mouthTarget = 0;
    }
    S.mouth = damp(S.mouth, S.mouthTarget, 15, dt);
    D.mouth = S.mouth;

    var weighted = S.mouth * (vowel ? (VOWEL_OPEN[vowel] / 1.0) : 1.0);
    // 입을 크게 벌리는 'aa' 위주로, 나머지 모음은 조금씩 섞어 자연스러운 입모양을 만듭니다.
    setExpression('aa', S.mouth * 0.92);
    setExpression('oh', S.mouth * 0.18);
    setExpression('ih', 0);
    setExpression('ou', 0);
    setExpression('ee', 0);
    if (vowel && vowel !== 'aa') {
      var share = S.mouth * Math.min(0.55, weighted * 0.85);
      setExpression(vowel, share);
      setExpression('aa', S.mouth * (1 - share * 0.6));
    }
  }

  function update(dt, t) {
    if (!vrm) return;
    var pose = S.pose;
    var headXT, headYT, headZT;
    if (pose === 'listening') {
      headXT = 0.055; headYT = 0.045; headZT = -0.05;
    } else if (pose === 'thinking') {
      headXT = -0.055; headYT = -0.16; headZT = -0.07;
    } else if (pose === 'speaking') {
      headXT = 0.015; headYT = 0.0; headZT = 0.01;
    } else {
      headXT = -0.012; headYT = 0.0; headZT = 0.0;
    }

    S.headX = damp(S.headX, headXT, 3.2, dt);
    S.headY = damp(S.headY, headYT, 2.8, dt);
    S.headZ = damp(S.headZ, headZT, 2.8, dt);
    var smileT = pose === 'listening' ? 0.34 : (pose === 'idle' ? 0.20 : (pose === 'speaking' ? 0.24 : 0.04));
    S.smile = damp(S.smile, smileT, 2.4, dt);

    var breath = Math.sin(t * 1.5);
    var sway = Math.sin(t * 0.42);

    // 몸통 호흡 + 좌우로 아주 약한 무게 이동
    S.bodyY = damp(S.bodyY, 0.006 * breath, 6, dt);
    S.bodyZ = 0.018 * Math.sin(t * 0.33);

    var nod = 0;
    if (S.nodPulse > 0) {
      nod = Math.sin((1 - S.nodPulse) * Math.PI) * 0.14;
      S.nodPulse = Math.max(0, S.nodPulse - dt * 1.9);
    }

    if (root) {
      root.rotation.y = 0.055 * sway + 0.012 * Math.sin(t * 0.27);
      root.rotation.z = 0.006 * Math.sin(t * 0.36);
      root.position.y = S.bodyY;
    }

    // 호흡: 가슴·어깨를 아주 살짝 들어 올립니다.
    if (bones.chest) {
      bones.chest.rotation.x = damp(bones.chest.rotation.x, -0.012 * breath, 5, dt);
    }
    if (bones.spine) {
      bones.spine.rotation.z = damp(bones.spine.rotation.z, S.bodyZ * 0.5, 3, dt);
      bones.spine.rotation.x = damp(bones.spine.rotation.x, 0.006 * breath, 5, dt);
    }
    if (bones.leftShoulder && bones.rightShoulder) {
      bones.leftShoulder.rotation.z = -ARM.shoulder + 0.012 * breath;
      bones.rightShoulder.rotation.z = ARM.shoulder - 0.012 * breath;
    }

    var mouthNow = S.mouth;
    var headBob = 0.008 * Math.sin(t * 1.5 + 0.6);
    if (pose === 'speaking') headBob += 0.012 * Math.sin(t * 6.2) * mouthNow;

    if (bones.head) {
      bones.head.rotation.x = S.headX + 0.012 * Math.sin(t * 0.62) + mouthNow * 0.02 + nod;
      bones.head.rotation.y = S.headY + 0.04 * Math.sin(t * 0.47) + (pose === 'listening' ? 0.016 * Math.sin(t * 1.1) : 0);
      bones.head.rotation.z = S.headZ + 0.01 * Math.sin(t * 0.36);
      bones.head.position.y = headBob;
    }
    if (bones.neck) {
      bones.neck.rotation.x = damp(bones.neck.rotation.x, 0.35 * S.headX, 4, dt);
      bones.neck.rotation.y = damp(bones.neck.rotation.y, 0.30 * S.headY, 4, dt);
    }

    // 시선: 생각 중에는 위·옆, 그 외에는 카메라 쪽에서 미세하게 흔들립니다.
    if (lookTarget) {
      if (pose === 'thinking') {
        S.gazeX = damp(S.gazeX, -0.30, 3.5, dt);
        S.gazeY = damp(S.gazeY, 0.26, 3.5, dt);
      } else {
        var sc = S.saccade;
        sc.next -= dt;
        if (sc.next <= 0) {
          sc.tx = (Math.random() - 0.5) * (pose === 'listening' ? 0.10 : 0.16);
          sc.ty = (Math.random() - 0.5) * 0.07;
          sc.next = 0.8 + Math.random() * 2.4;
        }
        S.gazeX = damp(S.gazeX, sc.tx, 10, dt);
        S.gazeY = damp(S.gazeY, sc.ty, 10, dt);
      }
      lookTarget.position.set(S.gazeX, focusY + 0.05 + S.gazeY, 2.2);
    }

    blinkUpdate(dt);
    var bk = S.blink.k;
    if (expr.blink) setExpression('blink', bk);
    else { setExpression('blinkLeft', bk); setExpression('blinkRight', bk); }

    // 표정: 경청·대기 시 부드러운 미소, 생각할 때는 중립.
    setExpression('happy', S.smile * 0.55);
    setExpression('relaxed', S.smile * 0.45);

    updateMouth(t, dt);

    // 팔: 아주 미세하게 흔들리게 해 정지 화면처럼 보이지 않도록.
    if (bones.leftUpperArm && bones.rightUpperArm) {
      bones.leftUpperArm.rotation.z = ARM.down - 0.012 * Math.sin(t * 1.1) - 0.02 * S.smile;
      bones.rightUpperArm.rotation.z = -ARM.down + 0.012 * Math.sin(t * 1.1 + 0.6) + 0.02 * S.smile;
      bones.leftUpperArm.rotation.x = ARM.out + 0.02 * Math.sin(t * 0.9);
      bones.rightUpperArm.rotation.x = ARM.out + 0.02 * Math.sin(t * 0.9 + 1.2);
    }

    // 무대 연출(저사양 모드에서는 꺼 둔 효과라 건너뜁니다)
    if (P.ring1 && P.ring1.visible) {
      P.ring1.rotation.z = t * 0.08;
      var pulse = pose === 'listening' ? (0.5 + 0.3 * Math.sin(t * 3.4)) : 0.38;
      P.ring1.material.opacity = damp(P.ring1.material.opacity, pulse, 3, dt);
    }
    if (P.ring2 && P.ring2.visible) {
      P.ring2.rotation.z = -t * 0.05;
      P.ring2.material.opacity = 0.18 + 0.08 * Math.sin(t * 0.7);
    }
    if (P.glow && P.glow.visible) {
      P.glow.material.opacity = 0.24 + 0.05 * Math.sin(t * 0.9) + (pose === 'speaking' ? 0.05 * mouthNow : 0);
    }
    if (P.thinkDots && P.thinkDots.visible) {
      P.thinkDots.children.forEach(function (d, i) {
        var ph = t * 2.6 - i * 0.5;
        d.position.y = Math.sin(ph) * 0.024;
        d.material.opacity = 0.3 + 0.6 * (0.5 + 0.5 * Math.sin(ph + Math.PI / 2));
      });
      P.thinkDots.rotation.y = Math.sin(t * 0.6) * 0.25;
    }
    if (P.particles && P.particles.visible) {
      var arr = P.particles.geometry.attributes.position.array;
      var baseArr = P.particleBase;
      for (var i = 0; i < P.particleSeed.length; i++) {
        var s = P.particleSeed[i];
        arr[i * 3] = baseArr[i * 3] + Math.sin(t * (0.25 + s * 0.3) + s * 6.28) * 0.07;
        arr[i * 3 + 1] = baseArr[i * 3 + 1] + Math.sin(t * (0.35 + s * 0.25) + s * 3.14) * 0.08;
        arr[i * 3 + 2] = baseArr[i * 3 + 2] + Math.cos(t * (0.22 + s * 0.2) + s * 4.2) * 0.06;
      }
      P.particles.geometry.attributes.position.needsUpdate = true;
      P.particles.rotation.y = t * 0.03;
    }

    // 카메라 미세 드리프트
    camera.position.x = Math.sin(t * 0.26) * 0.012;

    vrm.update(dt);
  }

  // ------------------------------------------------------------------ loop
  function frame() {
    if (!renderer || !stageEl) return;
    var ratio = pixelRatio();
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
    var w = stageEl.clientWidth || window.innerWidth;
    var h = stageEl.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    renderer.setSize(w, h, false);
    var aspect = w / h;
    camera.aspect = aspect;
    var needH = Math.max(wantSize.h, wantSize.w / aspect);
    camera.fov = 2 * Math.atan(needH / (2 * camDist)) * 180 / Math.PI;
    camera.position.set(camera.position.x, focusY + 0.02, camDist);
    camera.lookAt(0, focusY, 0);
    camera.updateProjectionMatrix();
  }

  function resize() { frame(); }

  function wOverH() {
    var w = stageEl.clientWidth || window.innerWidth;
    var h = stageEl.clientHeight || window.innerHeight;
    return h ? w / h : 1;
  }

  function tick() {
    requestAnimationFrame(tick);
    // v2.1.3 — 저사양 모드: 초당 약 26장으로 제한(그 사이 프레임은 그리지 않고 건너뜁니다).
    if (LOW.enabled) {
      var now = (window.performance && performance.now) ? performance.now() : Date.now();
      if (now - LOW.lastFrame < LOW.frameMs) return;
      LOW.lastFrame = now;
    }
    var dt = Math.min(clock.getDelta(), 0.05);
    var t = clock.elapsedTime;
    try {
      update(dt, t);
      renderer.render(scene, camera);
      D.frames++;
      // dispose 누수를 짚어 보기 위해 GPU 자원 수를 가끔 기록합니다.
      if (D.frames % 20 === 0) {
        D.mem = { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures };
      }
      D.simTime += dt;
      if (!D.ready) D.ready = true;
    } catch (e) {
      D.errors.push(String((e && e.message) || e));
    }
  }

  // ------------------------------------------------------------------ boot
  function boot() {
    if (!window.THREE || !window.GLTFLoader || !window.VRM) {
      D.webgl = false;
      document.getElementById('fallback').style.display = 'flex';
      return;
    }
    if (!buildRenderer()) return;
    clock = new THREE.Clock();
    buildLights();
    buildStage();
    applyTheme('en', true);
    applyStageEffects();
    resize();
    window.addEventListener('resize', resize);
    if (window.ResizeObserver) new ResizeObserver(resize).observe(stageEl);

    window.AvatarBridge = {
      ready: true,
      setMode: function (m) { applyTheme(m === 'zh' ? 'zh' : (m === 'es' ? 'es' : 'en')); },
      getMode: function () { return S.mode; },
      setPose: applyPose,
      setState: applyPose,
      /** v2.1.3 — 저사양 3D 모드 즉시 켜기/끄기(픽셀 1배·~26fps·효과 최소). */
      setLowSpec: setLowSpec,
      getLowSpec: function () { return LOW.enabled; },
      getLowSpecFps: function () { return LOW.maxFps; },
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
        S.speakText = '';
        applyPose('idle');
        S.mouthTarget = 0;
      },
      nod: function () { S.nodPulse = 1; }
    };

    requestAnimationFrame(tick);
    initBackground();
    if (CUSTOM_URL) {
      // 후보 렌더용: 배경 없이 지정한 모델만 띄웁니다.
      S.character = 'custom';
      D.character = 'custom';
      loadModel(CUSTOM_URL);
    } else {
      var start = window.__AVATAR_CHARACTER;
      if (!start) {
        try { start = new URLSearchParams(location.search).get('c'); } catch (e) { start = ''; }
      }
      setCharacter(start || 'victoria');
    }

    // 모델 로딩이 오래 걸리면 무대만 먼저 보여 주고 준비 신호를 보냅니다.
    setTimeout(function () {
      if (!D.modelReady && !D.modelError) notifyReady();
    }, 9000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
