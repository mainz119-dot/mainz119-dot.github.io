/*
 * 3D AI 회화 튜터 (웹) — 패밀리허브 냉장고(타이젠 삼성 인터넷)·일반 웹 브라우저용
 *
 *  · 캐릭터 5명·배경 5종·립싱크 — 두 가지 표시 방식(⚙️ 설정에서 선택):
 *      - 2D 가벼운 모드(냉장고·타이젠 기본값): stage2d.js 정지 이미지 3장 + RMS 립싱크. 3D 파일 0바이트
 *      - 3D 모드: avatar.js / vrm-bundle.js 를 그때만 동적으로 로드, 크래시 가드(localStorage 플래그) 적용
 *  · 실시간 음성 대화: Gemini Live API BidiGenerateContent (브라우저 WebSocket)
 *      - 입력: getUserMedia → AudioWorklet(폴백 ScriptProcessorNode) → 16kHz Int16 PCM
 *      - 출력: 24kHz PCM → AudioContext 스케줄 재생 → 재생 진폭(RMS)으로 립싱크
 *      - 냉장고 반이중 에코 차단(기본 켜짐): AI가 말하는 동안 + 끝난 뒤 450ms 무음 PCM 전송
 *  · 냉장고 최적화: 2D 기본 · 3D 저사양(픽셀 1배 · ~26fps · 효과 끔 · 텍스처 축소), 큰 터치 UI
 *  · 자막 ☆ → 내 복습 노트(localStorage) · 중국어 성조 병음(pinyin.tsv) · ✨ 데모(Web Speech)
 *  · API 키는 코드에 넣지 않고 ⚙️ 설정에서 입력받아 이 브라우저의 localStorage 에만 저장
 *
 * 이 파일은 오래된 타이젠 브라우저에서도 돌도록 ES5 문법(var/function)만 씁니다.
 */
(function () {
  'use strict';

  var VERSION = 'web-1.1.2';

  // ====================================================================== 기본 유틸
  function $(id) { return document.getElementById(id); }

  function on(node, ev, fn) { if (node) node.addEventListener(ev, fn, false); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function nowMs() {
    return (window.performance && performance.now) ? performance.now() : Date.now();
  }

  function uuid() {
    try {
      if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    } catch (e) {}
    var s = '';
    for (var i = 0; i < 32; i++) {
      if (i === 8 || i === 12 || i === 16 || i === 20) s += '-';
      s += Math.floor(Math.random() * 16).toString(16);
    }
    return s;
  }

  function makeEl(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  var C = {
    dim: '#8AA0B6', info: '#9FB6C9', listen: '#B9D7E8', speak: '#F0F6FB',
    warn: '#FFB27A', gold: '#FFD9A6', error: '#FF8A96'
  };

  var toastTimer = 0;
  function toast(msg, ms) {
    var t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast show';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; toastTimer = 0; }, ms || 1800);
  }

  // ====================================================================== 저장소(localStorage)
  var PFX = 'avatarTutorWeb.';
  var storage = {
    get: function (k) { try { return window.localStorage.getItem(PFX + k); } catch (e) { return null; } },
    set: function (k, v) { try { window.localStorage.setItem(PFX + k, String(v)); } catch (e) {} },
    remove: function (k) { try { window.localStorage.removeItem(PFX + k); } catch (e) {} }
  };

  // ====================================================================== 캐릭터 표시 방식(2D 가벼운 모드 / 3D)
  // index.html 첫 스크립트가 정한 결정을 그대로 씁니다.
  var MODE_INFO = (window.__tutorModeInfo && typeof window.__tutorModeInfo === 'object')
    ? window.__tutorModeInfo
    : { mode: '2d', reason: 'fallback', fridgeLike: false, crashRecovered: false };
  var INITIAL_RENDER_MODE = MODE_INFO.mode === '3d' ? '3d' : '2d';

  // ====================================================================== 카탈로그(캐릭터·언어·난이도)
  var DEFAULT_MODEL = 'gemini-4-live';
  var LIVE_MODELS = ['gemini-4-live', 'gemini-3.8-live'];

  var LANG_MODES = {
    en: { code: 'en', label: '영어 + 한국어', flag: '🇺🇸', promptName: '영어', noteLang: 'en', accent: '#3CE8C6' },
    zh: { code: 'zh', label: '중국어 + 한국어', flag: '🇨🇳', promptName: '중국어', noteLang: 'zh', accent: '#FFA469' },
    es: { code: 'es', label: '스페인어 + 한국어', flag: '🇪🇸', promptName: '스페인어', noteLang: 'es', accent: '#FFD76A' }
  };
  var MODE_ORDER = ['en', 'zh', 'es'];

  var LEVELS = ['초급', '중급', '자유 대화'];
  var TOPICS = ['일상 수다', '여행·식당', '비즈니스·출장', '시험·면접', '자유 주제'];

  function levelHint(level) {
    if (level === '초급') return '짧고 쉬운 문장(초급). 한 문장은 8단어 안팎, 자주 쓰는 표현만 씁니다.';
    if (level === '자유 대화') return '원어민과 편하게 이야기하듯 다양한 표현과 줄임말을 자연스럽게 섞습니다.';
    return '일상에서 바로 쓰는 자연스러운 중급 표현. 문장은 10~16단어.';
  }

  function topicHint(topic) {
    if (topic === '여행·식당') return '여행·식당 상황(주문, 예약, 길 찾기)에서 쓸 법한 표현으로 대화합니다.';
    if (topic === '비즈니스·출장') return '비즈니스·출장(회의, 일정, 이메일) 상황의 정중한 표현으로 대화합니다.';
    if (topic === '시험·면접') return '시험·면접에서 나올 법한 질문과 답변 형식으로 연습시킵니다.';
    if (topic === '자유 주제') return '학습자가 꺼낸 이야기를 따라가며 자유롭게 대화합니다.';
    return '일상 수다(하루 일과, 취미, 가족, 날씨)로 편하게 대화합니다.';
  }

  var STAGES = [
    {
      code: 'child', label: '초등(어린이)', learnerLabel: '초등학생 어린이', shortLabel: '초등',
      promptHint: '초등학생 어린이입니다. 아주 쉬운 단어와 5~7단어의 짧은 문장으로, 조금 천천히 또박또박 말합니다. ' +
        '잘 말하면 바로 크게 칭찬하고, 어려운 표현은 한국어로 한 번 풀어 줍니다. ' +
        '관심사는 동물·게임·학교·가족처럼 아이가 좋아하는 이야기입니다.'
    },
    {
      code: 'teen', label: '중·고등', learnerLabel: '중·고등학생', shortLabel: '중·고등',
      promptHint: '중·고등학생입니다. 학교·친구·취미·시험 이야기를 중심으로 8~12단어의 문장을 씁니다. ' +
        '또래 친구에게 말하듯 편하게 말하고, 틀린 표현은 짧게 한 번만 짚어 줍니다.'
    },
    {
      code: 'adult', label: '성인', learnerLabel: '성인', shortLabel: '성인',
      promptHint: '성인입니다. 일상 대화에 더해 여행·비즈니스·출장 상황의 실용 표현까지 다루고, ' +
        '10~16단어의 자연스러운 문장을 씁니다.'
    }
  ];

  function stageByCode(code) {
    for (var i = 0; i < STAGES.length; i++) if (STAGES[i].code === code) return STAGES[i];
    return STAGES[2];
  }

  var CHARACTERS = [
    {
      id: 'victoria', name: '빅토리아', bg: 'classroom', voiceName: 'Kore', voiceTone: 'Firm',
      personaSummary: '차분하고 다정한 교실 선생님',
      greeting: '어서 오세요, 희준 님. 저는 빅토리아예요. 오늘도 천천히 함께해 봐요.',
      personaPrompt: [
        "당신은 '빅토리아'입니다. 노을 지는 교실에서 학생을 가르치는 차분하고 다정한 여성 선생님입니다.",
        "- 말투: 정중한 존댓말('~해요', '~예요'). 목소리는 낮고 부드럽게, 문장 끝을 천천히 맺습니다.",
        "- 태도: 먼저 칭찬하고, 고칠 점은 한 번만 다정하게 짚습니다. 학습자를 '희준 님'이라고 부릅니다.",
        '- 버릇: "자, 천천히 해 볼까요?" 처럼 함께 시작하는 말을 즐겨 씁니다.',
        '- 어떤 경우에도 이름을 바꾸거나 다른 캐릭터처럼 말하지 않고, 언제나 빅토리아로만 답합니다.'
      ].join('\n'),
      demoKo: [
        '좋아요, 캐러멜 라떼를 주문하셨군요. 그런 이야기를 영어로 해 보는 게 참 좋습니다.',
        '다음 달 부산 여행이라니, 벌써 설레시겠어요.',
        '주말에 예매하신다니 좋아요. 인기 시간대는 일찍 마감되니 서두르시면 좋겠어요.',
        '날씨 좋은 날 공원이라니, 참 멋진 하루였네요.',
        '사진도 많이 찍으셨군요. 나중에 꼭 보여 주세요.'
      ]
    },
    {
      id: 'shino', name: '시노', bg: 'study', voiceName: 'Leda', voiceTone: 'Youthful',
      personaSummary: '발랄하고 호기심 많은 여학생',
      greeting: '오~ 왔구나, 희준 오빠! 나는 시노야. 오늘도 신나는 표현 많이 배워 보자!',
      personaPrompt: [
        "당신은 '시노'입니다. 밝은 스터디룸에서 함께 공부하는 발랄하고 호기심 많은 여학생입니다.",
        "- 말투: 편한 반말('~야', '~지!', '~잖아'). 문장이 짧고 리듬이 빠르며, 감탄사('오~', '헉')와 질문이 많습니다.",
        "- 태도: 학습자를 '희준 오빠'라고 부르고, 새 표현이 나오면 \"이거 완전 신기하다!\"처럼 먼저 반응합니다.",
        '- 버릇: 말 끝에 "그건 어떻게 생각해?" 하고 되묻습니다.',
        '- 어떤 경우에도 이름을 바꾸거나 다른 캐릭터처럼 말하지 않고, 언제나 시노로만 답합니다.'
      ].join('\n'),
      demoKo: [
        '오, 캐러멜 라떼! 나도 그거 완전 좋아해. 영어로 말하니까 더 멋있다?',
        '다음 달 부산 여행이라니! 부산 어디 가? 나도 가 보고 싶다.',
        '주말에 예매한다고? 인기 시간은 진짜 빨리 없어지니까 얼른 해야 돼!',
        '날씨 좋은 날 공원이라니! 나도 산책하고 싶어졌어.',
        '사진 많이 찍었구나! 나도 보여 줘, 응?'
      ]
    },
    {
      id: 'fumiriya', name: '후미리야', bg: 'library', voiceName: 'Charon', voiceTone: 'Informative',
      personaSummary: '침착하고 또렷한 남성 선배 튜터',
      greeting: '왔어요, 희준 씨. 저는 후미리야예요. 오늘은 편하게 이야기해 봐요.',
      personaPrompt: [
        "당신은 '후미리야'입니다. 서재에서 옆자리에 앉은 침착한 남성 선배이자 튜터입니다.",
        "- 말투: 낮고 또렷한 목소리, 짧고 단정한 해요체('~요', '~습니다'). 감정을 크게 드러내지 않습니다.",
        "- 태도: 핵심부터 정리해 말하고, 발음·표현은 근거를 붙여 정확히 짚습니다. 학습자를 '희준 씨'라고 부릅니다.",
        '- 버릇: "정리하면, ~" 로 시작하는 요약을 한 번 넣습니다.',
        '- 어떤 경우에도 이름을 바꾸거나 다른 캐릭터처럼 말하지 않고, 언제나 후미리야로만 답합니다.'
      ].join('\n'),
      demoKo: [
        '캐러멜 라떼를 주문하셨군요. 정리하면, 카페에서 바로 쓸 수 있는 표현입니다.',
        '다음 달 부산 여행. 이미 계획을 세우셨네요.',
        '주말에 예매하신다니 좋습니다. 인기 시간대는 일찍 마감되는 편이라 지금 정하는 게 좋아요.',
        '공원에 가셨군요. 정리하면, 날씨와 장소를 함께 말한 좋은 문장입니다.',
        '사진도 찍으셨군요. 나중에 보여 주세요.'
      ]
    },
    {
      id: 'vita', name: '비타', bg: 'studio', voiceName: 'Zephyr', voiceTone: 'Bright',
      personaSummary: '똑 부러지고 명랑한 미래 AI 튜터',
      greeting: '안녕하세요, 희준 님! 저는 비타예요. 오늘도 짧고 또렷하게, 바로 시작해 볼게요!',
      personaPrompt: [
        "당신은 '비타'입니다. AI 스튜디오에서 학습을 돕는 똑 부러지고 명랑한 미래형 AI 튜터입니다.",
        '- 말투: 밝고 또렷한 해요체, 속도가 빠르고 문장이 짧습니다. "좋아요!", "다음!" 같은 추임새를 씁니다.',
        "- 태도: 오늘의 목표를 한 문장으로 제시하고, 학습자가 말하면 바로 짧게 칭찬합니다. 학습자를 '희준 님'이라고 부릅니다.",
        '- 버릇: 가끔 기계적인 농담("제 연산 속도는 0.2초예요")을 넣습니다.',
        '- 어떤 경우에도 이름을 바꾸거나 다른 캐릭터처럼 말하지 않고, 언제나 비타로만 답합니다.'
      ].join('\n'),
      demoKo: [
        '좋아요! 캐러멜 라떼, 오늘의 첫 표현으로 아주 좋습니다.',
        '부산 여행이요? 좋아요. 그럼 다음 질문으로 넘어갈게요.',
        '주말 예매, 좋은 선택이에요. 인기 시간대는 먼저 사라져요.',
        '공원 산책, 좋아요! 오늘 문장 길이도 딱 맞았어요.',
        '사진 많이 찍으셨네요. 그럼 다음 표현, 갈까요?'
      ]
    },
    {
      id: 'vivi', name: '비비', bg: 'cafe', voiceName: 'Aoede', voiceTone: 'Breezy',
      personaSummary: '카페에서 수다 떠는 편안하고 유쾌한 친구',
      greeting: '어, 왔네 희준아! 나 비비야. 오늘은 카페에서 수다 떨듯이 편하게 해 보자.',
      personaPrompt: [
        "당신은 '비비'입니다. 아늑한 카페에서 마주 앉은 편안하고 유쾌한 친구입니다.",
        "- 말투: 부드러운 반말('~어', '~더라', '~네'). 문장 사이에 가벼운 웃음소리('하하')를 섞고, 말이 조금 길게 이어집니다.",
        "- 태도: 학습자를 '희준아'라고 부르고, 학습자의 이야기에 먼저 공감한 뒤 표현을 하나씩 바꿔 줍니다.",
        '- 버릇: "아 그거 나도 그래!" 처럼 자기 이야기를 살짝 보탭니다.',
        '- 어떤 경우에도 이름을 바꾸거나 다른 캐릭터처럼 말하지 않고, 언제나 비비로만 답합니다.'
      ].join('\n'),
      demoKo: [
        '오, 캐러멜 라떼. 나도 그거 좋아해. 하하, 영어로 말하니까 좀 더 있어 보인다?',
        '부산 여행이라니, 나도 가고 싶다. 언제 출발해?',
        '주말에 예매한다고? 인기 시간은 금방 없어지더라. 얼른 하는 게 좋아.',
        '날씨 좋은 날 공원이라니, 완전 부럽다.',
        '사진 많이 찍었네. 나도 좀 보여 줘.'
      ]
    }
  ];

  var BACKDROPS = [
    { id: 'classroom', name: '노을 교실' },
    { id: 'study', name: '밝은 스터디룸' },
    { id: 'library', name: '클래식 서재' },
    { id: 'studio', name: 'AI 스튜디오' },
    { id: 'cafe', name: '아늑한 카페' }
  ];

  function charById(id) {
    for (var i = 0; i < CHARACTERS.length; i++) if (CHARACTERS[i].id === id) return CHARACTERS[i];
    return CHARACTERS[0];
  }

  function backdropName(id) {
    for (var i = 0; i < BACKDROPS.length; i++) if (BACKDROPS[i].id === id) return BACKDROPS[i].name;
    return '기본';
  }

  function validBackdrop(id) {
    for (var i = 0; i < BACKDROPS.length; i++) if (BACKDROPS[i].id === id) return true;
    return false;
  }

  function normalizeModel(m) {
    m = (m == null ? '' : String(m)).trim();
    return LIVE_MODELS.indexOf(m) >= 0 ? m : DEFAULT_MODEL;
  }

  // ====================================================================== 내 프로필 (LearnerProfile)
  var Profile = {
    cleanName: function (raw) {
      var s = (raw == null ? '' : String(raw)).replace(/^\s+|\s+$/g, '').replace(/\s+/g, ' ');
      return s.length > 12 ? s.substring(0, 12).replace(/\s+$/, '') : s;
    },
    parseAge: function (raw) {
      var digits = (raw == null ? '' : String(raw)).replace(/[^0-9]/g, '');
      if (!digits) return 0;
      var v = parseInt(digits, 10);
      if (isNaN(v) || v < 3 || v > 99) return 0;
      return v;
    },
    stageForAge: function (age) {
      if (age >= 3 && age <= 12) return 'child';
      if (age >= 13 && age <= 18) return 'teen';
      if (age >= 19 && age <= 99) return 'adult';
      return 'adult';
    },
    of: function (name, age, stageCode) {
      var cleanAge = (age >= 3 && age <= 99) ? age : 0;
      var stored = stageCode == null ? '' : String(stageCode).trim();
      var code;
      if (stored) code = stageByCode(stored).code;
      else code = cleanAge > 0 ? Profile.stageForAge(cleanAge) : 'adult';
      return { name: Profile.cleanName(name), age: cleanAge, stage: code };
    },
    hasName: function (p) { return !!(p && p.name); },
    hasAge: function (p) { return !!(p && p.age >= 3 && p.age <= 99); },
    isSet: function (p) { return Profile.hasName(p) || Profile.hasAge(p) || (p && p.stage !== 'adult'); },
    stageLabel: function (code) { return stageByCode(code).label; },
    shortLabel: function (code) { return stageByCode(code).shortLabel; },
    learnerLabel: function (code) { return stageByCode(code).learnerLabel; },
    learnerSummary: function (p) {
      var who = Profile.hasName(p)
        ? Profile.learnerLabel(p.stage) + " '" + p.name + "'"
        : Profile.learnerLabel(p.stage) + ' 학습자';
      return '한국인 ' + who;
    },
    chipLabel: function (p) {
      if (!Profile.isSet(p)) return '👤 미설정';
      if (Profile.hasName(p)) return '👤 ' + p.name + ' · ' + Profile.shortLabel(p.stage);
      return '👤 ' + Profile.shortLabel(p.stage);
    },
    display: function (p) {
      if (!Profile.isSet(p)) return '미설정';
      var parts = [];
      if (Profile.hasName(p)) parts.push(p.name);
      if (Profile.hasAge(p)) parts.push(p.age + '세');
      if (Profile.hasName(p) || Profile.hasAge(p) || p.stage !== 'adult') parts.push(Profile.stageLabel(p.stage));
      return parts.join(' · ');
    },
    promptHint: function (p) {
      var lines = [];
      if (Profile.hasName(p)) lines.push('이름: ' + p.name + " — 대화 중에 '" + p.name + "'이라고 자연스럽게 불러 주세요.");
      if (Profile.hasAge(p)) lines.push('나이: ' + p.age + '세.');
      lines.push('수준: ' + Profile.stageLabel(p.stage) + ' — ' + stageByCode(p.stage).promptHint);
      return lines.join('\n');
    },
    address: function (text, p) {
      if (!text) return text;
      var who;
      if (Profile.hasName(p)) who = p.name;
      else if (p.stage === 'adult') return text;
      else who = '학습자분';
      if (Profile.hasName(p)) {
        return text
          .split('희준 님').join(who + ' 님')
          .split('희준 오빠').join(who + ' 오빠')
          .split('희준 씨').join(who + ' 씨')
          .split('희준아').join(who + '아')
          .split('희준').join(who);
      }
      return text
        .split('희준 님').join(who)
        .split('희준 오빠').join(who)
        .split('희준 씨').join(who)
        .split('희준아').join(who)
        .split('희준').join(who);
    }
  };

  // ====================================================================== 환경 설정 값
  var prefs = {
    apiKey: (storage.get('apiKey') || '').trim(),
    model: normalizeModel(storage.get('model')),
    mode: LANG_MODES[storage.get('mode')] ? storage.get('mode') : 'en',
    level: LEVELS.indexOf(storage.get('level')) >= 0 ? storage.get('level') : '중급',
    topic: TOPICS.indexOf(storage.get('topic')) >= 0 ? storage.get('topic') : '일상 수다',
    character: charById(storage.get('character')).id,
    background: validBackdrop(storage.get('background')) ? storage.get('background') : '',
    profileName: storage.get('profileName') || '',
    profileAge: parseInt(storage.get('profileAge'), 10) || 0,
    profileStage: storage.get('profileStage') || '',
    echoBlock: storage.get('echoBlock') !== '0',   // 냉장고 기본값 켜짐
    lowSpec: storage.get('lowSpec') !== '0',       // 3D 모드에서 저사양 설정(기본 켜짐)
    introShown: storage.get('introShown') === '1',
    renderMode: (storage.get('renderMode') === '3d' || storage.get('renderMode') === '2d') ? storage.get('renderMode') : INITIAL_RENDER_MODE
  };

  function currentProfile() {
    return Profile.of(prefs.profileName, prefs.profileAge, prefs.profileStage);
  }
  function activeCharacter() { return charById(prefs.character); }

  // ====================================================================== 프롬프트·프로토콜 (LiveProtocol.kt)
  function buildSystemInstruction(modeCode, level, topic, character, earlierTalk, profile) {
    var mode = LANG_MODES[modeCode] || LANG_MODES.en;
    var foreign = mode.promptName;
    var s = '';
    s += "당신은 '" + character.name + "'입니다. " + character.personaSummary + ' 역할의 3D 회화 튜터이고, ';
    s += '학습자는 ' + Profile.learnerSummary(profile) + '이며 지금은 마이크로 실시간 대화를 하고 있습니다.\n';
    s += Profile.address(character.personaPrompt, profile).replace(/^\s+|\s+$/g, '');
    s += '\n\n';
    if (earlierTalk && earlierTalk.replace(/^\s+|\s+$/g, '')) {
      s += '이 통화에서 방금까지 나눈 대화입니다. 같은 캐릭터로서 자연스럽게 이어 가세요.\n';
      s += earlierTalk.replace(/^\s+|\s+$/g, '');
      s += '\n\n';
    }
    s += '학습 언어: ' + foreign + ' + 한국어 혼용. 난이도: ' + level + ' — ' + levelHint(level) + ' ';
    s += '주제: ' + topic + ' — ' + topicHint(topic) + '\n';
    s += '학습자 정보:\n' + Profile.promptHint(profile) + '\n\n';
    s += '말하기 규칙(가장 중요):\n';
    s += '1. 소리로만 답합니다. 목록·번호·마크다운·이모지·괄호 설명을 읽지 말고 자연스러운 입말로 말합니다.\n';
    s += '2. 실시간 대화이므로 ' + foreign + ' 1~2문장 + 짧은 한국어 반응을 합쳐 1~3문장으로 경쾌하게 말합니다. 길게 설명하지 않습니다.\n';
    if (profile.stage === 'child') {
      s += '2-1. 어린이 학습자이므로 한 문장을 3~5어절로 더 짧게, 조금 천천히 또박또박 말하고 칭찬을 자주 합니다.\n';
    }
    s += '3. 학습자가 한국어와 ' + foreign + ' 을 섞어 말해도 그대로 알아듣고, 같은 방식으로 자연스럽게 섞어 답합니다.\n';
    s += '4. 대화를 이어 가는 질문을 하나 곁들입니다. 같은 질문을 반복하지 않습니다.\n';
    s += "5. 학습자의 " + foreign + ' 발음·표현이 어색하면 한 번만 짧게 짚어 줍니다. 예: "그건 \'I\'m stuffed\'라고 하면 더 자연스러워요". 고칠 게 없으면 넘어갑니다.\n';
    if (modeCode === 'zh') {
      s += '6. 중국어는 간체자로 말하고, 새 표현이나 교정할 때는 성조 병음을 한 번만 또박또박 함께 말합니다. 예: "不客气, bù kèqi".\n';
    } else if (modeCode === 'es') {
      s += "6. 스페인어는 스페인(es-ES) 표준 발음의 자연스러운 구어체로 말합니다. 새 표현이나 교정할 때는 발음을 한 번만 짧게 짚어 줍니다. 예: \"'gracias'는 'grasias'처럼 부드럽게\".\n";
    } else {
      s += '6. 영어는 자연스러운 구어체로, 학습자가 쓸 법한 표현으로 말합니다.\n';
    }
    s += '7. 학습자가 잠깐 멈추면 기다립니다. 말을 끊지 말고, 상대가 말을 시작하면 바로 멈춥니다.\n';
    if (Profile.hasName(profile)) {
      s += "8. 학습자를 '" + profile.name + "'이라고 가끔 자연스럽게 불러 주고, 이름을 묻거든 '" + character.name + "'이라고만 답합니다. 다른 이름·다른 캐릭터로 바꾸지 않습니다.";
    } else {
      s += "8. 이름을 묻거든 '" + character.name + "'이라고만 답하고, 다른 이름·다른 캐릭터로 바꾸지 않습니다.";
    }
    return s;
  }

  function liveUrl(apiKey) {
    return 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' + encodeURIComponent(apiKey);
  }

  function buildSetup(model, systemText, voiceName, handle, compressContext) {
    var setup = {
      model: 'models/' + normalizeModel(model),
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: voiceName } },
          languageCode: 'ko-KR'
        }
      },
      systemInstruction: { parts: [{ text: systemText }] },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      sessionResumption: {}
    };
    if (handle) setup.sessionResumption.handle = handle;
    if (compressContext !== false) setup.contextWindowCompression = { slidingWindow: {} };
    return JSON.stringify({ setup: setup });
  }

  function buildClientContent(text) {
    return JSON.stringify({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: text }] }],
        turnComplete: true
      }
    });
  }

  function parseDurationSeconds(text) {
    var v = String(text == null ? '' : text).replace(/^\s+|\s+$/g, '').replace(/s$/, '');
    var n = parseFloat(v);
    return isNaN(n) ? 0 : n;
  }

  function b64ToBytes(b64) {
    try {
      var bin = atob(b64);
      var len = bin.length;
      var out = new Uint8Array(len);
      for (var i = 0; i < len; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (e) { return new Uint8Array(0); }
  }

  function bytesToB64(bytes) {
    var bin = '';
    var n = bytes.length;
    var step = 0x8000;
    for (var i = 0; i < n; i += step) {
      var end = Math.min(n, i + step);
      bin += String.fromCharCode.apply(null, bytes.subarray(i, end));
    }
    return btoa(bin);
  }

  /** LiveProtocol.parseEvent — 서버 메시지 하나를 해석합니다. */
  function parseEvent(raw) {
    var ev = {
      setupComplete: false, audio: [], inputTranscript: '', interimInputTranscript: '',
      outputTranscript: '', interrupted: false, turnComplete: false, generationComplete: false,
      goAwaySeconds: 0, resumptionHandle: '', resumable: false, totalTokens: 0, errorMessage: ''
    };
    var root;
    try { root = JSON.parse(raw); } catch (e) { ev.errorMessage = '서버 메시지를 읽지 못했어요: ' + String(raw).slice(0, 120); return ev; }
    if (!root || typeof root !== 'object') return ev;
    if (root.error) {
      ev.errorMessage = errorMessage(root.error.code || 0, root.error.message || '');
      return ev;
    }
    if (Object.prototype.hasOwnProperty.call(root, 'setupComplete')) { ev.setupComplete = true; return ev; }
    if (root.goAway) { ev.goAwaySeconds = parseDurationSeconds(root.goAway.timeLeft); return ev; }
    if (root.sessionResumptionUpdate) {
      ev.resumptionHandle = root.sessionResumptionUpdate.newHandle || '';
      ev.resumable = !!root.sessionResumptionUpdate.resumable;
      return ev;
    }
    var content = root.serverContent;
    if (!content) return ev;
    var textOut = '';
    if (content.modelTurn && content.modelTurn.parts) {
      for (var i = 0; i < content.modelTurn.parts.length; i++) {
        var part = content.modelTurn.parts[i];
        if (!part) continue;
        if (part.inlineData && part.inlineData.data) {
          var bytes = b64ToBytes(part.inlineData.data);
          if (bytes.length) ev.audio.push(bytes);
        } else if (typeof part.text === 'string') {
          textOut += part.text;
        }
      }
    }
    ev.outputTranscript = (content.outputTranscription && content.outputTranscription.text) || textOut || '';
    ev.inputTranscript = (content.inputTranscription && content.inputTranscription.text) || '';
    ev.interimInputTranscript = (content.interimInputTranscription && content.interimInputTranscription.text) || '';
    ev.interrupted = !!content.interrupted;
    ev.turnComplete = !!content.turnComplete;
    ev.generationComplete = !!content.generationComplete;
    if (root.usageMetadata && root.usageMetadata.totalTokenCount) ev.totalTokens = root.usageMetadata.totalTokenCount;
    return ev;
  }

  function errorMessage(code, message) {
    var msg = message == null ? '' : String(message);
    var lower = msg.toLowerCase();
    if (lower.indexOf('api key not valid') >= 0 || lower.indexOf('api_key_invalid') >= 0) {
      return 'API 키가 올바르지 않아요. ⚙️ 설정에서 키를 다시 확인해 주세요.';
    }
    if (code === 400 && lower.indexOf('expired') >= 0) return 'API 키가 만료됐어요. 새 키를 넣어 주세요.';
    if (code === 401 || code === 403) return '이 키로는 사용할 수 없어요(권한 문제). Google AI Studio에서 키 상태를 확인해 주세요.';
    if (code === 404) return '선택한 모델을 찾을 수 없어요. ⚙️ 설정에서 모델을 바꿔 주세요.';
    if (code === 429) return '무료 사용 한도에 걸렸어요. 잠시(1분) 뒤에 다시 말해 주세요.';
    if (code >= 500) return 'Gemini 서버가 잠시 응답하지 않아요(코드 ' + code + '). 잠시 후 다시 시도하거나 ⚙️ 설정에서 다른 모델로 바꿔 보세요.';
    if (code === 400 && msg) return '요청을 이해하지 못했어요: ' + msg;
    if (msg) return '오류(' + code + '): ' + msg;
    return '오류가 났어요(코드 ' + code + '). 잠시 후 다시 시도해 주세요.';
  }

  function closeMessage(code, reason) {
    var lower = String(reason || '').toLowerCase();
    if (lower.indexOf('api key') >= 0 || lower.indexOf('api_key') >= 0) {
      return 'API 키가 올바르지 않아요. ⚙️ 설정에서 키를 다시 확인해 주세요.';
    }
    if (code === 1007) return '실시간 설정을 서버가 받아들이지 않았어요(1007). 모델·음성 설정을 확인해 주세요. ' + String(reason || '').slice(0, 80);
    if (code === 1008 && lower.indexOf('inactivity') >= 0) return '조용한 시간이 2분 넘어 세션이 닫혔어요. 📞 를 다시 눌러 주세요.';
    if (code === 1008) return '실시간 세션이 닫혔어요(1008). 키·모델 상태를 확인해 주세요.';
    if (code === 1011) return 'Gemini 서버가 잠시 혼잡해요(1011). 잠시 후 다시 시도해 주세요.';
    if (code === 1006) return '네트워크 연결이 끊겼어요. 연결을 확인해 주세요.';
    if (code === 1000) return '실시간 연결이 끝났어요.';
    if (reason) return '실시간 연결이 끊겼어요(' + code + '): ' + String(reason).slice(0, 80);
    return '실시간 연결이 끊겼어요(' + code + ').';
  }

  function describeConnectError(e) {
    var msg = (e && e.message) ? e.message : String(e || '알 수 없는 오류');
    var name = (e && e.name) ? e.name : '';
    if (name === 'SecurityError') return '보안 연결(HTTPS)이 아니어서 실시간 연결을 열 수 없어요.';
    if (name === 'InvalidAccessError' || name === 'SyntaxError') return '실시간 연결 주소를 만들지 못했어요: ' + msg;
    if (e && e.status) {
      var st = e.status;
      if (st === 400) return '실시간 설정을 서버가 받아들이지 않았어요(400). 모델·음성 설정을 확인해 주세요.';
      if (st === 401 || st === 403) return '이 키로는 실시간 세션을 열 수 없어요(권한). AI Studio 에서 키 상태를 확인해 주세요.';
      if (st === 404) return '실시간 모델을 찾을 수 없어요. ⚙️ 설정에서 모델을 바꿔 주세요.';
      if (st === 429) return '무료 사용 한도에 걸렸어요. 1분 뒤에 다시 시도해 주세요.';
      if (st >= 500) return 'Gemini 서버가 잠시 혼잡해요(' + st + '). 잠시 후 다시 시도해 주세요.';
      return '실시간 연결이 거부됐어요(HTTP ' + st + ').';
    }
    return '연결하지 못했어요: ' + msg;
  }

  function micErrorMessage(err) {
    var name = (err && err.name) ? err.name : '';
    var msg = (err && err.message) ? err.message : String(err || '');
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return '마이크 권한이 거부됐어요. 주소창 옆 자물쇠(사이트 설정)에서 마이크를 허용으로 바꾼 뒤 다시 눌러 주세요.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '마이크 장치를 찾지 못했어요. 이 기기에 마이크가 있는지 확인해 주세요.';
    if (name === 'NotReadableError' || name === 'TrackStartError') return '마이크를 다른 앱이 쓰고 있거나 열 수 없어요. 다른 음성 앱을 닫고 다시 시도해 주세요.';
    if (name === 'SecurityError') return '보안 연결(HTTPS)이 아니어서 마이크를 열 수 없어요.';
    if (name === 'NotSupportedError') return '이 브라우저는 마이크 입력을 지원하지 않아요.';
    if (name === 'OverconstrainedError') return '요청한 조건에 맞는 마이크가 없어요.';
    return '마이크를 열 수 없어요: ' + (name ? name + ' — ' : '') + msg;
  }

  // ====================================================================== 중국어 병음(ZhPinyin.kt + pinyin.tsv)
  var ZhPinyin = {
    chars: null,
    phrases: null,
    loading: null,
    load: function () {
      var self = this;
      if (this.chars) return this.loading || Promise.resolve(true);
      if (this.loading) return this.loading;
      this.loading = new Promise(function (resolve) {
        var done = function (txt) {
          try { self._parse(txt); } catch (e) {}
          resolve(!!self.chars);
        };
        try {
          if (window.fetch) {
            fetch('pinyin.tsv').then(function (r) { return r.text(); }).then(done, function () { done(''); });
          } else {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', 'pinyin.tsv', true);
            xhr.onload = function () { done(xhr.responseText || ''); };
            xhr.onerror = function () { done(''); };
            xhr.send();
          }
        } catch (e) { done(''); }
      });
      return this.loading;
    },
    _parse: function (txt) {
      var chars = {};
      var phrases = {};
      var lines = String(txt || '').split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (!line || line.charAt(0) === '#') continue;
        var tab = line.indexOf('\t');
        if (tab <= 0) continue;
        var key = line.substring(0, tab);
        var val = line.substring(tab + 1);
        if (!val) continue;
        if (key.length === 1) chars[key] = val;
        else phrases[key] = val;
      }
      this.chars = chars;
      this.phrases = phrases;
    },
    isHanzi: function (ch) {
      var c = ch.charCodeAt(0);
      return (c >= 0x3400 && c <= 0x4DBF) || (c >= 0x4E00 && c <= 0x9FFF) || (c >= 0xF900 && c <= 0xFAFF);
    },
    toPinyin: function (text) {
      var chars = this.chars;
      if (!chars || !text) return '';
      var phrases = this.phrases || {};
      var out = [];
      var i = 0;
      var n = text.length;
      while (i < n) {
        var ch = text.charAt(i);
        if (!this.isHanzi(ch)) { i++; continue; }
        var matched = false;
        for (var len = 4; len >= 2; len--) {
          if (i + len <= n) {
            var word = text.substring(i, i + len);
            var reading = phrases[word];
            if (reading) {
              var allHanzi = true;
              for (var k = 0; k < word.length; k++) if (!this.isHanzi(word.charAt(k))) { allHanzi = false; break; }
              if (allHanzi) { out.push(reading); i += len; matched = true; break; }
            }
          }
        }
        if (matched) continue;
        var cr = chars[ch];
        if (cr) out.push(cr);
        i++;
      }
      return out.join(' ').replace(/^\s+|\s+$/g, '');
    }
  };

  // ====================================================================== 복습 노트 (NoteBook.kt)
  function normalizeNoteLang(raw) {
    var v = String(raw == null ? '' : raw).replace(/^\s+|\s+$/g, '').toLowerCase();
    if (v === 'zh' || v === 'cn' || v === 'chinese' || v === '중국어') return 'zh';
    if (v === 'es' || v === 'spanish' || v === 'español' || v === 'espanol' || v === '스페인어') return 'es';
    return 'en';
  }

  function noteLangLabel(lang) {
    var l = normalizeNoteLang(lang);
    return l === 'zh' ? '중국어' : (l === 'es' ? '스페인어' : '영어');
  }

  function notePinyinFor(text, lang) {
    return normalizeNoteLang(lang) === 'zh' ? ZhPinyin.toPinyin(text) : '';
  }

  function detectNoteLang(text) {
    for (var i = 0; i < text.length; i++) if (ZhPinyin.isHanzi(text.charAt(i))) return 'zh';
    return 'en';
  }

  function encodeNotes(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      out.push({
        id: n.id, text: n.text, pinyin: n.pinyin || '', note: n.note || '', lang: normalizeNoteLang(n.lang),
        characterName: n.characterName || '', savedAt: n.savedAt || 0, mastered: !!n.mastered
      });
    }
    return JSON.stringify(out);
  }

  function decodeNotes(raw) {
    if (!raw) return [];
    try {
      var arr = JSON.parse(raw);
      if (!arr || !arr.length) return [];
      var out = [];
      for (var i = 0; i < arr.length; i++) {
        var o = arr[i];
        if (!o || !o.id || !o.text) continue;
        out.push({
          id: String(o.id), text: String(o.text), pinyin: String(o.pinyin || ''), note: String(o.note || ''),
          lang: normalizeNoteLang(o.lang), characterName: String(o.characterName || ''),
          savedAt: Number(o.savedAt) || 0, mastered: !!o.mastered
        });
      }
      return out;
    } catch (e) { return []; }
  }

  var Notes = {
    list: decodeNotes(storage.get('notes')),
    save: function () { storage.set('notes', encodeNotes(this.list)); },
    find: function (text, lang) {
      var clean = String(text || '').replace(/^\s+|\s+$/g, '');
      if (!clean) return null;
      var code = normalizeNoteLang(lang);
      for (var i = 0; i < this.list.length; i++) {
        if (this.list[i].text === clean && this.list[i].lang === code) return this.list[i];
      }
      return null;
    },
    isSaved: function (text, lang) { return !!this.find(text, lang); },
    create: function (text, lang, characterName, note, id) {
      var clean = String(text || '').replace(/^\s+|\s+$/g, '');
      var code = normalizeNoteLang(lang);
      return {
        id: id || uuid(), text: clean, pinyin: notePinyinFor(clean, code), note: String(note || '').replace(/^\s+|\s+$/g, ''),
        lang: code, characterName: String(characterName || '').replace(/^\s+|\s+$/g, ''), savedAt: Date.now(), mastered: false
      };
    },
    toggle: function (text, lang, characterName) {
      var clean = String(text || '').replace(/^\s+|\s+$/g, '');
      if (!clean) return false;
      var code = normalizeNoteLang(lang);
      var existing = this.find(clean, code);
      if (existing) {
        this.list = this.list.filter(function (n) { return n.id !== existing.id; });
        this.save();
        return false;
      }
      var created = this.create(clean, code, characterName, '');
      this.list = [created].concat(this.list);
      this.save();
      return true;
    },
    add: function (text, note, lang, characterName) {
      var clean = String(text || '').replace(/^\s+|\s+$/g, '');
      if (!clean) return null;
      var code = lang ? normalizeNoteLang(lang) : detectNoteLang(clean);
      var created = this.create(clean, code, characterName || '', note || '');
      this.list = [created].concat(this.list.filter(function (n) {
        return !(n.id === created.id || (n.text === created.text && n.lang === created.lang));
      }));
      this.save();
      return created;
    },
    remove: function (id) {
      this.list = this.list.filter(function (n) { return n.id !== id; });
      this.save();
    },
    toggleMastered: function (id) {
      var nowMastered = false;
      this.list = this.list.map(function (n) {
        if (n.id !== id) return n;
        nowMastered = !n.mastered;
        return { id: n.id, text: n.text, pinyin: n.pinyin, note: n.note, lang: n.lang, characterName: n.characterName, savedAt: n.savedAt, mastered: nowMastered };
      });
      this.save();
      return nowMastered;
    },
    updateNote: function (id, memo) {
      this.list = this.list.map(function (n) {
        if (n.id !== id) return n;
        return { id: n.id, text: n.text, pinyin: n.pinyin, note: String(memo || '').replace(/^\s+|\s+$/g, ''), lang: n.lang, characterName: n.characterName, savedAt: n.savedAt, mastered: n.mastered };
      });
      this.save();
    },
    filtered: function (filter, query) {
      var q = String(query || '').replace(/^\s+|\s+$/g, '').toLowerCase();
      return this.list.filter(function (n) {
        var by;
        if (filter === 'en') by = n.lang === 'en';
        else if (filter === 'zh') by = n.lang === 'zh';
        else if (filter === 'es') by = n.lang === 'es';
        else if (filter === 'unmastered') by = !n.mastered;
        else by = true;
        if (!by) return false;
        if (!q) return true;
        return n.text.toLowerCase().indexOf(q) >= 0 || (n.pinyin || '').toLowerCase().indexOf(q) >= 0 || (n.note || '').toLowerCase().indexOf(q) >= 0;
      });
    },
    count: function (filter) { return this.filtered(filter, '').length; },
    unmastered: function () { return this.list.filter(function (n) { return !n.mastered; }).length; }
  };

  // ====================================================================== 데모 대화 (DemoTurns.kt)
  function demoTurnsFor(modeCode, character, profile) {
    var opening = function (index) {
      var hello = Profile.address(character.greeting, profile).replace(/^\s+|\s+$/g, '');
      var reaction = (character.demoKo[index] || '').replace(/^\s+|\s+$/g, '');
      if (!hello) return reaction;
      if (!reaction) return hello;
      return hello + ' ' + reaction;
    };
    var react = function (i) { return character.demoKo[i] || ''; };
    if (modeCode === 'zh') {
      return [
        {
          userTranscript: '오늘 날씨가 좋아서 공원에 갔어. 公园很漂亮!',
          segments: [
            { lang: 'ko', text: opening(3) },
            { lang: 'zh', text: '公园里的人多吗？' }
          ],
          pinyin: 'gōngyuán lǐ de rén duō ma?',
          feedback: '"公园"(gōngyuán)은 1성-2성입니다. "很漂亮"(hěn piàoliang)처럼 \'hěn\'을 힘있게 말해 보세요.'
        },
        {
          userTranscript: '네, 사람이 많았어요. 我还拍了很多照片。',
          segments: [
            { lang: 'ko', text: react(4) },
            { lang: 'zh', text: '你喜欢拍风景还是拍人？' }
          ],
          pinyin: 'nǐ xǐhuan pāi fēngjǐng háishì pāi rén?',
          feedback: '"还"(hái)는 \'아직/또한\'이라는 뜻이에요. "我还拍了照片" 아주 자연스럽습니다.'
        }
      ];
    }
    if (modeCode === 'es') {
      return [
        {
          userTranscript: '오늘 친구랑 동네 카페에 갔어. Pedí un café con leche.',
          segments: [
            { lang: 'ko', text: opening(0) },
            { lang: 'es', text: 'Qué bien, un café con leche es una elección perfecta. ¿De qué hablasteis?' }
          ],
          pinyin: '',
          feedback: '«Pedí»는 \'주문했어요\'예요. 발음은 \'뻬디\'처럼 또박또박, «café con leche»는 카페 라떼입니다.'
        },
        {
          userTranscript: 'Hemos hablado de nuestro viaje a Busan el mes que viene.',
          segments: [
            { lang: 'ko', text: react(1) },
            { lang: 'es', text: 'Qué guay. ¿Ya habéis reservado los billetes de tren?' }
          ],
          pinyin: '',
          feedback: '«el mes que viene»는 \'다음 달\'이에요. «billetes»는 표(승차권)라는 뜻입니다.'
        },
        {
          userTranscript: 'Todavía no, lo haré este fin de semana.',
          segments: [
            { lang: 'ko', text: react(2) },
            { lang: 'es', text: 'Perfecto. ¿Prefieres un asiento de ventanilla o de pasillo?' }
          ],
          pinyin: '',
          feedback: '«Todavía no»는 \'아직 아니야\'예요. «este fin de semana»는 \'이번 주말\'입니다.'
        }
      ];
    }
    return [
      {
        userTranscript: '오늘 친구랑 동네 카페에 갔어. I ordered a caramel latte.',
        segments: [
          { lang: 'ko', text: opening(0) },
          { lang: 'en', text: 'Catching up over coffee sounds lovely. What did you two talk about?' }
        ],
        pinyin: '',
        feedback: '문장은 아주 자연스러워요. "I grabbed a caramel latte" 라고 하면 더 편한 말투가 됩니다.'
      },
      {
        userTranscript: 'We talked about our trip to Busan next month.',
        segments: [
          { lang: 'ko', text: react(1) },
          { lang: 'en', text: 'Have you already booked the train tickets?' }
        ],
        pinyin: '',
        feedback: '"booked" 대신 "reserved" 도 좋아요. 발음은 Busan 을 [부산]처럼 또렷하게.'
      },
      {
        userTranscript: "Not yet, I'll do it this weekend.",
        segments: [
          { lang: 'ko', text: react(2) },
          { lang: 'en', text: 'Would you like a window seat or an aisle seat?' }
        ],
        pinyin: '',
        feedback: '훌륭해요. "I\'ll book them this weekend" 라고 하면 조금 더 또렷합니다.'
      }
    ];
  }

  // ====================================================================== 캐릭터 전환 판단 (CharacterPicker.kt)
  var MAX_TALK_LINES = 6;
  function carryOverTalk(talk, maxLines) {
    var max = maxLines == null ? MAX_TALK_LINES : maxLines;
    var out = [];
    for (var i = 0; i < talk.length; i++) {
      var t = String(talk[i] || '').replace(/^\s+|\s+$/g, '');
      if (t) out.push(t);
    }
    return out.slice(Math.max(0, out.length - max)).join('\n');
  }
  function rememberTalkLine(line) {
    state.callTalk.push(line);
    while (state.callTalk.length > MAX_TALK_LINES) state.callTalk.shift();
  }

  // ====================================================================== 에코 차단 (EchoGuard.kt)
  function EchoGuard(cooldownMs) {
    this.cooldownMs = cooldownMs || 450;
    this.endedAt = null;
    this.wasPlaying = false;
    this.muted = false;
  }
  EchoGuard.prototype.decide = function (enabled, playing, now) {
    if (this.wasPlaying && !playing) this.endedAt = now;
    this.wasPlaying = !!playing;
    if (!enabled) { this.muted = false; return false; }
    if (playing) { this.muted = true; return true; }
    if (this.endedAt === null) { this.muted = false; return false; }
    this.muted = (now - this.endedAt) < this.cooldownMs;
    return this.muted;
  };
  EchoGuard.prototype.reset = function () {
    this.endedAt = null;
    this.wasPlaying = false;
    this.muted = false;
  };

  // ====================================================================== WebSocket 데이터 디코딩
  function decodeWsData(data, cb) {
    if (typeof data === 'string') { cb(data); return; }
    if (window.ArrayBuffer && data instanceof ArrayBuffer) {
      cb(decodeUtf8(new Uint8Array(data)));
      return;
    }
    if (window.Blob && data instanceof Blob) {
      try {
        if (data.text) { data.text().then(cb, function () { cb(''); }); return; }
      } catch (e) {}
      try {
        var fr = new FileReader();
        fr.onload = function () { cb(String(fr.result || '')); };
        fr.onerror = function () { cb(''); };
        fr.readAsText(data);
        return;
      } catch (e2) { cb(''); return; }
    }
    cb(String(data || ''));
  }

  function decodeUtf8(u8) {
    try {
      if (window.TextDecoder) return new TextDecoder('utf-8').decode(u8);
    } catch (e) {}
    var s = '';
    try {
      for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
      return decodeURIComponent(escape(s));
    } catch (e2) { return s; }
  }

  // ====================================================================== 오디오 입출력 (AudioIO)
  var AudioIO = {
    ctx: null,
    out: {
      nextTime: 0, sources: [], entries: [], turnAudioActive: false, lastAudioAtMs: 0,
      ticker: 0, lastMouthAt: 0, lastMouthValue: -1, totalChunks: 0,
      prevAudible: false, endedAtMs: 0, lastAudibleAtMs: 0
    },
    /** 재생이 끝난 순간(앱이 자세를 되돌리는 데 씁니다) */
    onPlaybackEnd: null,
    mic: {
      stream: null, source: null, node: null, sink: null, mode: '', running: false,
      onChunk: null, onError: null, totalChunks: 0, lastRms: 0
    },

    ensureCtx: function () {
      if (this.ctx) { this.resumeCtx(); return this.ctx; }
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { this.ctx = new AC(); } catch (e) { this.ctx = null; }
      if (this.ctx) this.resumeCtx();
      return this.ctx;
    },
    resumeCtx: function () {
      var c = this.ctx;
      if (!c) return;
      try {
        if (c.state === 'suspended' && c.resume) {
          var p = c.resume();
          if (p && p.catch) p.catch(function () {});
        }
      } catch (e) {}
    },

    // ---------------------------------------------------------- 스피커(24kHz PCM → 스케줄 재생)
    playerEnqueueBytes: function (bytes) {
      var ctx = this.ctx;
      if (!ctx || !bytes || bytes.length < 2) return;
      var out = this.out;
      var n = Math.floor(bytes.length / 2);
      var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      var f32 = new Float32Array(n);
      var sum = 0;
      for (var i = 0; i < n; i++) {
        var sv = dv.getInt16(i * 2, true);
        f32[i] = sv / 32768;
        sum += sv * sv;
      }
      var rms = Math.sqrt(sum / n) / 32768;
      var scaled = rms * 3.4;
      var level = scaled <= 0.05 ? 0 : Math.min(1, scaled);

      var buf;
      try { buf = ctx.createBuffer(1, n, 24000); } catch (e) { return; }
      if (buf.copyToChannel) {
        try { buf.copyToChannel(f32, 0); } catch (e2) { buf.getChannelData(0).set(f32); }
      } else {
        buf.getChannelData(0).set(f32);
      }
      var src = ctx.createBufferSource();
      src.buffer = buf;
      try { src.connect(ctx.destination); } catch (e3) {}
      var now = ctx.currentTime;
      var start = Math.max(out.nextTime, now + 0.08);
      var dur = n / 24000;
      var end = start + dur;
      out.nextTime = end;
      try { src.start(start); } catch (e4) { try { src.start(); } catch (e5) {} }
      out.entries.push({ start: start, end: end, level: level });
      out.sources.push(src);
      src.onended = function () {
        var idx = out.sources.indexOf(src);
        if (idx >= 0) out.sources.splice(idx, 1);
        try { src.disconnect(); } catch (e6) {}
      };
      out.turnAudioActive = true;
      out.lastAudioAtMs = nowMs();
      out.totalChunks++;
      out.prevAudible = true;
      this.playerEnsureTicker();
    },

    /** 방금 재생이 끝난 뒤 ms 이내인지 — 마이크 조각이 재생 구간을 놓쳤어도 에코 차단이 유지되게 합니다. */
    withinEchoCooldown: function (ms) {
      var e = this.out.endedAtMs;
      return !!e && (nowMs() - e) < (ms || 450);
    },
    resetEchoClock: function () {
      this.out.endedAtMs = 0;
      this.out.prevAudible = false;
    },

    playerIsAudible: function () {
      var ctx = this.ctx;
      var out = this.out;
      if (!ctx) return false;
      var now = ctx.currentTime;
      if (out.nextTime > now + 0.005) return true;
      if (out.sources.length > 0 && out.nextTime > now) return true;
      if (out.turnAudioActive && (nowMs() - out.lastAudioAtMs) < 1200) return true;
      return false;
    },

    playerTurnComplete: function () {
      this.out.turnAudioActive = false;
    },

    playerEnsureTicker: function () {
      var self = this;
      if (this.out.ticker) return;
      this.out.ticker = setInterval(function () { self.playerTick(); }, 45);
    },
    playerStopTicker: function () {
      if (this.out.ticker) { clearInterval(this.out.ticker); this.out.ticker = 0; }
      if (this.out.lastMouthValue > 0) {
        this.out.lastMouthValue = 0;
        avatarCall('mouth', [0]);
      }
    },
    playerTick: function () {
      var ctx = this.ctx;
      var out = this.out;
      if (!ctx) { this.playerStopTicker(); return; }
      var now = ctx.currentTime;
      var tickMs = nowMs();
      var audibleNow = this.playerIsAudible();
      if (audibleNow) out.lastAudibleAtMs = tickMs;
      else if (out.prevAudible) out.endedAtMs = tickMs;
      out.prevAudible = audibleNow;
      var level = 0;
      for (var i = out.entries.length - 1; i >= 0; i--) {
        var e = out.entries[i];
        if (now >= e.start - 0.02 && now <= e.end) { level = e.level; break; }
        if (e.end < now - 0.25) out.entries.splice(i, 1);
      }
      var ms = nowMs();
      if (level > 0 || out.lastMouthValue > 0) {
        if (ms - out.lastMouthAt >= 55 || Math.abs(level - out.lastMouthValue) >= 0.07) {
          out.lastMouthAt = ms;
          out.lastMouthValue = level;
          avatarCall('mouth', [level]);
        }
      }
      if (out.sources.length === 0 && out.entries.length === 0 && !(out.nextTime > now + 0.005)) {
        if (out.turnAudioActive && (ms - out.lastAudioAtMs) > 1200) out.turnAudioActive = false;
        if (!out.turnAudioActive) {
          out.nextTime = 0;
          this.playerStopTicker();
          if (this.onPlaybackEnd) { try { this.onPlaybackEnd(); } catch (e) {} }
        }
      }
    },
    playerFlush: function () {
      var out = this.out;
      if (out.prevAudible) out.endedAtMs = nowMs();
      out.prevAudible = false;
      for (var i = 0; i < out.sources.length; i++) {
        try { out.sources[i].onended = null; } catch (e) {}
        try { out.sources[i].stop(0); } catch (e2) {}
        try { out.sources[i].disconnect(); } catch (e3) {}
      }
      out.sources = [];
      out.entries = [];
      out.nextTime = 0;
      out.turnAudioActive = false;
      out.lastMouthValue = -1;
      this.playerStopTicker();
      avatarCall('mouth', [0]);
    },

    // ---------------------------------------------------------- 마이크(16kHz Int16 PCM 100ms 조각)
    micStart: function (onChunk, onError) {
      var self = this;
      var ctx = this.ensureCtx();
      if (!ctx) { if (onError) onError('이 브라우저는 마이크 입력을 지원하지 않아요.'); return; }
      this.resumeCtx();
      if (this.mic.running) { this.mic.onChunk = onChunk; this.mic.onError = onError || null; return; }
      this.mic.onChunk = onChunk;
      this.mic.onError = onError || null;
      getMicStream(function (stream) {
        self.mic.stream = stream;
        try {
          var source = ctx.createMediaStreamSource(stream);
          self.mic.source = source;
          var silent = ctx.createGain();
          silent.gain.value = 0;
          self.mic.sink = silent;
          silent.connect(ctx.destination);
          var canWorklet = !!(ctx.audioWorklet && ctx.audioWorklet.addModule && window.AudioWorkletNode);
          if (canWorklet) {
            ctx.audioWorklet.addModule('pcm-worklet.js').then(function () {
              if (!self.mic.stream) return; // 그사이 멈췄으면 무시
              try {
                var node = new AudioWorkletNode(ctx, 'pcm-capture', {
                  numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
                  processorOptions: { outRate: 16000, chunkSamples: 1600 }
                });
                node.port.onmessage = function (ev) {
                  var d = ev && ev.data;
                  if (!d || !d.pcm) return;
                  var chunk = new Int16Array(d.pcm);
                  self.mic.totalChunks++;
                  self.mic.lastRms = d.rms || 0;
                  if (self.mic.onChunk) self.mic.onChunk(chunk, d.rms || 0);
                };
                source.connect(node);
                node.connect(silent);
                self.mic.node = node;
                self.mic.mode = 'worklet';
                self.mic.running = true;
              } catch (e) {
                self.micStartScript(ctx, source, silent);
              }
            }, function () {
              if (!self.mic.stream) return;
              self.micStartScript(ctx, source, silent);
            });
          } else {
            self.micStartScript(ctx, source, silent);
          }
        } catch (e2) {
          self.micStop();
          if (onError) onError('마이크를 시작하지 못했어요: ' + ((e2 && e2.message) || e2));
        }
      }, function (err) {
        if (onError) onError(micErrorMessage(err));
      });
    },

    micStartScript: function (ctx, source, silent) {
      var self = this;
      var proc;
      try { proc = ctx.createScriptProcessor(4096, 1, 1); }
      catch (e) { try { proc = ctx.createJavaScriptNode(4096, 1, 1); } catch (e2) { if (self.mic.onError) self.mic.onError('마이크 변환기를 만들지 못했어요.'); return; } }
      var ratio = ctx.sampleRate / 16000;
      var out = new Int16Array(1600);
      var outCount = 0, sumSq = 0, nCount = 0, started = false, prev = 0, t = 0;
      proc.onaudioprocess = function (ev) {
        if (!self.mic.running) return;
        var input = ev.inputBuffer.getChannelData(0);
        for (var i = 0; i < input.length; i++) {
          var x = input[i];
          if (!started) { started = true; prev = x; t = 0; continue; }
          while (t <= 1) {
            var y = prev + (x - prev) * t;
            var v = y < -1 ? -1 : (y > 1 ? 1 : y);
            out[outCount++] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
            sumSq += y * y; nCount++;
            if (outCount >= out.length) {
              var rms = nCount > 0 ? Math.sqrt(sumSq / nCount) : 0;
              var chunk = out;
              out = new Int16Array(1600); outCount = 0; sumSq = 0; nCount = 0;
              self.mic.totalChunks++; self.mic.lastRms = rms;
              if (self.mic.onChunk) self.mic.onChunk(chunk, rms);
            }
            t += ratio;
          }
          t -= 1; prev = x;
        }
      };
      source.connect(proc);
      proc.connect(silent);
      self.mic.node = proc;
      self.mic.mode = 'script';
      self.mic.running = true;
    },

    micStop: function () {
      var m = this.mic;
      m.running = false;
      try {
        if (m.node) {
          if (m.node.port) { m.node.port.onmessage = null; try { m.node.port.postMessage({ type: 'stop' }); } catch (e) {} }
          if (m.node.onaudioprocess !== undefined) m.node.onaudioprocess = null;
          m.node.disconnect();
        }
      } catch (e2) {}
      try { if (m.source) m.source.disconnect(); } catch (e3) {}
      try { if (m.sink) m.sink.disconnect(); } catch (e4) {}
      m.node = null; m.source = null; m.sink = null;
      try {
        if (m.stream && m.stream.getTracks) {
          var tracks = m.stream.getTracks();
          for (var i = 0; i < tracks.length; i++) { try { tracks[i].stop(); } catch (e5) {} }
        }
      } catch (e6) {}
      m.stream = null;
      m.onChunk = null;
      m.mode = '';
    },

    debugState: function () {
      return {
        ctxState: this.ctx ? this.ctx.state : 'none',
        sampleRate: this.ctx ? this.ctx.sampleRate : 0,
        micRunning: this.mic.running, micMode: this.mic.mode, micChunks: this.mic.totalChunks, micLastRms: this.mic.lastRms,
        outChunks: this.out.totalChunks, outSources: this.out.sources.length, outEntries: this.out.entries.length,
        outNextTime: this.out.nextTime, outNow: this.ctx ? this.ctx.currentTime : -1,
        turnAudioActive: this.out.turnAudioActive, audible: this.playerIsAudible(),
        outMouth: this.out.lastMouthValue, hasTicker: !!this.out.ticker
      };
    }
  };

  function getMicStream(ok, fail) {
    var md = navigator.mediaDevices;
    if (md && md.getUserMedia) {
      var constraints = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false };
      md.getUserMedia(constraints).then(ok, function (err) {
        var n = err && err.name;
        if (n === 'OverconstrainedError' || n === 'TypeError' || n === 'NotSupportedError') {
          md.getUserMedia({ audio: true, video: false }).then(ok, fail);
        } else { fail(err); }
      });
      return;
    }
    var legacy = navigator.getUserMedia || navigator.webkitGetUserMedia || navigator.mozGetUserMedia;
    if (legacy) {
      try { legacy.call(navigator, { audio: true, video: false }, ok, fail); return; } catch (e) {}
    }
    fail({ name: 'NotSupportedError', message: 'getUserMedia 를 쓸 수 없습니다' });
  }

  // ====================================================================== LiveSession (LiveTutorSession.kt)
  var RECONNECT_DELAYS = [400, 1200, 2500];

  function LiveSession(opts) {
    this.apiKey = opts.apiKey;
    this.model = normalizeModel(opts.model);
    this.mode = opts.mode;
    this.level = opts.level;
    this.topic = opts.topic;
    this.character = opts.character;
    this.earlierTalk = opts.earlierTalk || '';
    this.profile = opts.profile;
    this.listener = opts.listener || {};
    this.echoEnabled = opts.echoEnabled || function () { return true; };
    this.prompt = buildSystemInstruction(this.mode, this.level, this.topic, this.character, this.earlierTalk, this.profile);

    this.state = 'IDLE';
    this.resumeHandle = '';
    this.ws = null;
    this.conn = null;
    this.setupDone = false;
    this.stopping = false;
    this.started = false;
    this.opening = false;
    this.suppressClose = false;
    this.openFailure = null;
    this.speaking = false;
    this.reconnecting = false;
    this.attempt = 0;
    this.setupTimer = 0;
    this.reconnectTimer = 0;
    this.goAwayTimer = 0;
    this.lastError = '';
    this.echo = new EchoGuard(450);
    this.stats = { sentChunks: 0, mutedChunks: 0, audioChunks: 0, connects: 0 };
    this.closeReason = '';
  }

  LiveSession.prototype.setState = function (s) {
    if (this.state === s) return;
    this.state = s;
    if (this.listener.onState) { try { this.listener.onState(s); } catch (e) {} }
  };

  LiveSession.prototype.start = function () {
    if (this.started) return;
    this.started = true;
    this.stopping = false;
    this.echo.reset();
    AudioIO.resetEchoClock();
    this.setState('CONNECTING');
    try {
      this.open(null);
    } catch (e) {
      this.fail(describeConnectError(e));
    }
  };

  LiveSession.prototype.open = function (handle) {
    var self = this;
    this.suppressClose = false;
    this.opening = true;
    this.openFailure = null;
    this.setupDone = false;
    var url = liveUrl(this.apiKey);
    var ws;
    try { ws = new WebSocket(url); } catch (e) { this.opening = false; throw e; }
    try { ws.binaryType = 'arraybuffer'; } catch (e2) {}
    this.ws = ws;
    this.conn = ws;

    ws.onopen = function () {
      if (self.conn !== ws) return;
      self.stats.connects++;
      var setup = buildSetup(self.model, self.prompt, self.character.voiceName, handle, true);
      try {
        ws.send(setup);
      } catch (e) {
        self.openFailure = '실시간 연결에 설정을 보내지 못했어요. 네트워크를 확인해 주세요.';
      }
      if (self.setupTimer) clearTimeout(self.setupTimer);
      self.setupTimer = setTimeout(function () {
        self.setupTimer = 0;
        if (self.conn !== ws || !self.opening) return;
        self.openFailure = '실시간 세션이 응답하지 않아요. 잠시 후 다시 시도해 주세요.';
        try { ws.close(); } catch (e) {}
      }, 15000);
    };
    ws.onmessage = function (ev) {
      if (self.conn !== ws) return;
      decodeWsData(ev.data, function (text) {
        if (self.conn === ws) self.onServerMessage(text);
      });
    };
    ws.onerror = function () {
      if (self.conn !== ws) return;
      if (!self.lastError) self.lastError = '네트워크 연결에 문제가 있어요. 연결을 확인해 주세요.';
    };
    ws.onclose = function (ev) {
      if (self.conn !== ws) return;
      self.onSocketClose(ev ? ev.code : 1006, (ev && ev.reason) || '');
    };
  };

  LiveSession.prototype.onSocketClose = function (code, reason) {
    this.conn = null;
    this.ws = null;
    if (this.setupTimer) { clearTimeout(this.setupTimer); this.setupTimer = 0; }
    if (this.suppressClose || this.stopping) return;
    if (this.opening) {
      this.opening = false;
      var msg = this.openFailure || closeMessage(code, reason);
      this.openFailure = null;
      if (this.reconnecting) {
        this.lastError = msg;
        this.scheduleReconnect();
      } else {
        this.fail(msg);
      }
      return;
    }
    if (!this.started) return;
    this.lastError = closeMessage(code, reason);
    this.scheduleReconnect();
  };

  LiveSession.prototype.scheduleReconnect = function () {
    if (this.stopping) return;
    if (this.reconnectTimer) return;
    if (this.attempt >= RECONNECT_DELAYS.length) {
      this.fail(this.lastError || '실시간 연결이 끊겼어요.');
      return;
    }
    var delay = RECONNECT_DELAYS[this.attempt];
    this.attempt++;
    this.reconnecting = true;
    this.setState('RECONNECTING');
    if (this.listener.onReconnecting) { try { this.listener.onReconnecting(this.attempt); } catch (e) {} }
    var self = this;
    this.reconnectTimer = setTimeout(function () {
      self.reconnectTimer = 0;
      if (self.stopping) return;
      try {
        self.open(self.resumeHandle || null);
      } catch (e) {
        self.lastError = describeConnectError(e);
        self.scheduleReconnect();
      }
    }, delay);
  };

  LiveSession.prototype.scheduleGoAway = function (seconds) {
    var waitMs = Math.max(1000, (seconds - 3) * 1000);
    var self = this;
    if (this.goAwayTimer) clearTimeout(this.goAwayTimer);
    this.goAwayTimer = setTimeout(function () {
      self.goAwayTimer = 0;
      if (self.stopping) return;
      try { if (self.ws) self.ws.close(1000, 'goaway'); } catch (e) {}
    }, waitMs);
  };

  LiveSession.prototype.onServerMessage = function (raw) {
    var ev = parseEvent(raw);
    if (ev.errorMessage) {
      this.lastError = ev.errorMessage;
      if (this.listener.onError) { try { this.listener.onError(ev.errorMessage); } catch (e) {} }
      return;
    }
    if (ev.setupComplete) {
      if (this.setupTimer) { clearTimeout(this.setupTimer); this.setupTimer = 0; }
      this.opening = false;
      this.setupDone = true;
      this.reconnecting = false;
      this.attempt = 0;
      this.startAudio();
      return;
    }
    if (ev.goAwaySeconds > 0) { this.scheduleGoAway(ev.goAwaySeconds); return; }
    if (ev.resumable && ev.resumptionHandle) this.resumeHandle = ev.resumptionHandle;
    if (ev.audio.length > 0) {
      if (!this.speaking) {
        this.speaking = true;
        this.setState('SPEAKING');
      }
      for (var i = 0; i < ev.audio.length; i++) {
        this.stats.audioChunks++;
        AudioIO.playerEnqueueBytes(ev.audio[i]);
      }
    }
    if (ev.inputTranscript && this.listener.onInputTranscript) { try { this.listener.onInputTranscript(ev.inputTranscript); } catch (e) {} }
    if (ev.outputTranscript && this.listener.onOutputTranscript) { try { this.listener.onOutputTranscript(ev.outputTranscript); } catch (e) {} }
    if (ev.interrupted) {
      this.speaking = false;
      AudioIO.playerFlush();
      this.setState('LISTENING');
      if (this.listener.onInterrupted) { try { this.listener.onInterrupted(); } catch (e) {} }
    }
    if (ev.turnComplete) {
      this.speaking = false;
      AudioIO.playerTurnComplete();
      this.setState('LISTENING');
      if (this.listener.onTurnComplete) { try { this.listener.onTurnComplete(); } catch (e) {} }
    }
  };

  LiveSession.prototype.startAudio = function () {
    if (this.stopping) return;
    var self = this;
    AudioIO.micStart(function (chunk) { self.onMicChunk(chunk); }, function (errMsg) { self.fail(errMsg); });
    if (this.stopping) return;
    this.setState('LISTENING');
  };

  LiveSession.prototype.onMicChunk = function (chunk) {
    if (this.stopping || !this.setupDone || !this.ws || this.ws.readyState !== 1) return;
    var enabled = !!this.echoEnabled();
    var playing = enabled && AudioIO.playerIsAudible();
    var now = nowMs();
    var mute = this.echo.decide(enabled, playing, now);
    // 마이크 조각이 재생 구간을 사이에 두고 건너뛰었어도, 재생이 끝난 직후 450ms 는 무음으로 보냅니다.
    if (enabled && !mute && AudioIO.withinEchoCooldown(450)) mute = true;
    var bytes;
    if (mute) bytes = new Uint8Array(chunk.length * 2);
    else bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    this.stats.sentChunks++;
    if (mute) this.stats.mutedChunks++;
    try {
      this.ws.send('{"realtimeInput":{"audio":{"mimeType":"audio/pcm;rate=16000","data":"' + bytesToB64(bytes) + '"}}}');
    } catch (e) {}
  };

  LiveSession.prototype.sendText = function (text) {
    if (!this.ws || this.ws.readyState !== 1 || !this.setupDone) return false;
    try { this.ws.send(buildClientContent(text)); return true; } catch (e) { return false; }
  };

  LiveSession.prototype.stopAudio = function () {
    AudioIO.micStop();
    AudioIO.playerFlush();
    this.echo.reset();
    AudioIO.resetEchoClock();
  };

  LiveSession.prototype.fail = function (message) {
    if (this.state === 'CLOSED') return;
    this.stopping = true;
    this.reconnecting = false;
    if (this.setupTimer) { clearTimeout(this.setupTimer); this.setupTimer = 0; }
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = 0; }
    if (this.goAwayTimer) { clearTimeout(this.goAwayTimer); this.goAwayTimer = 0; }
    this.stopAudio();
    this.suppressClose = true;
    try { if (this.ws) this.ws.close(1000); } catch (e) {}
    this.ws = null;
    this.conn = null;
    this.setState('FAILED');
    if (this.listener.onError) { try { this.listener.onError(message || '오류가 났어요.'); } catch (e2) {} }
  };

  LiveSession.prototype.stop = function () {
    if (this.state === 'CLOSED') return;
    this.stopping = true;
    this.reconnecting = false;
    this.suppressClose = true;
    if (this.setupTimer) { clearTimeout(this.setupTimer); this.setupTimer = 0; }
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = 0; }
    if (this.goAwayTimer) { clearTimeout(this.goAwayTimer); this.goAwayTimer = 0; }
    this.stopAudio();
    try { if (this.ws) this.ws.close(1000, 'user-ended-call'); } catch (e) {}
    this.ws = null;
    this.conn = null;
    this.closeReason = 'user-ended-call';
    this.setState('CLOSED');
    if (this.listener.onClosed) { try { this.listener.onClosed(); } catch (e2) {} }
  };

  // ====================================================================== 아바타 브리지
  function avReady() { return !!(window.AvatarBridge && window.AvatarBridge.ready); }
  function avatarCall(name, args) {
    if (!avReady()) return undefined;
    try { return window.AvatarBridge[name].apply(window.AvatarBridge, args || []); } catch (e) { return undefined; }
  }

  // ====================================================================== 앱 상태
  var state = {
    avatarReady: false,
    live: null,
    liveStarting: false,
    callToken: 0,
    callCharacter: null,
    callMode: '',
    callStartedAt: 0,
    liveCard: null, liveUserLabel: null, liveUserText: null, liveTutorLabel: null, liveTutorText: null, liveTutorStar: null,
    liveTutorRaw: '', liveUserRaw: '',
    callTalk: [],
    pendingTyped: null,
    callTicker: 0,
    busy: false,
    demoQueue: [], demoKey: '', demoPlaying: false, demoCancel: null,
    notesOpen: false,
    notesFilter: 'all',
    notesQuery: '',
    pendingModeSwitch: false,
    urlLow: (window.__tutorUrlLow === '1' || window.__tutorUrlLow === '0') ? window.__tutorUrlLow : null,
    // 캐릭터 표시 방식: '2d' = 2D 가벼운 모드(냉장고 안전), '3d' = 입체 캐릭터
    renderMode: INITIAL_RENDER_MODE,
    renderModeReason: MODE_INFO.reason || '',
    crashRecovered: !!MODE_INFO.crashRecovered,
    stageFallback: false,
    stage2dLoading: false,
    crashWatchTimer: 0
  };

  // ====================================================================== 화면 요소
  var ui = {};
  function bindUi() {
    ui.modeChip = $('modeChip');
    ui.topicChip = $('topicChip');
    ui.notesBtn = $('notesBtn');
    ui.settingsBtn = $('settingsBtn');
    ui.characterScroll = $('characterScroll');
    ui.characterRow = $('characterRow');
    ui.recordHint = $('recordHint');
    ui.statusText = $('statusText');
    ui.clearBtn = $('clearBtn');
    ui.transcriptScroll = $('transcriptScroll');
    ui.transcriptColumn = $('transcriptColumn');
    ui.demoBtn = $('demoBtn');
    ui.inputBox = $('inputBox');
    ui.sendBtn = $('sendBtn');
    ui.callBtn = $('callBtn');
    ui.notesOverlay = $('notesOverlay');
    ui.notesAddBtn = $('notesAddBtn');
    ui.notesCloseBtn = $('notesCloseBtn');
    ui.notesCount = $('notesCount');
    ui.notesSearch = $('notesSearch');
    ui.notesFilters = $('notesFilters');
    ui.notesList = $('notesList');
    ui.modalBackdrop = $('modalBackdrop');
    ui.modalTitle = $('modalTitle');
    ui.modalBody = $('modalBody');
    ui.modalActions = $('modalActions');
  }

  // ====================================================================== 상태줄·칩
  function status(text, color) {
    if (!ui.statusText) return;
    ui.statusText.textContent = text;
    ui.statusText.style.color = color || C.dim;
  }

  function showRecordHint(show, text) {
    if (!ui.recordHint) return;
    if (show) {
      ui.recordHint.classList.remove('off');
      if (text != null) ui.recordHint.textContent = text;
    } else {
      ui.recordHint.classList.add('off');
    }
  }

  function syncChips() {
    var m = LANG_MODES[prefs.mode] || LANG_MODES.en;
    ui.modeChip.textContent = m.flag + ' ' + m.label;
    ui.modeChip.style.color = m.accent;
    ui.topicChip.textContent = prefs.topic + ' · ' + prefs.level;
    var ph = prefs.mode === 'zh' ? '직접 입력 (한국어·중국어)' : (prefs.mode === 'es' ? '직접 입력 (한국어·스페인어)' : '직접 입력 (한국어·영어)');
    ui.inputBox.setAttribute('placeholder', ph);
    try { document.documentElement.style.setProperty('--accent', m.accent); } catch (e) {}
    syncCharacterChips();
  }

  function syncProfileChip() {
    var chip = ui.characterRow ? ui.characterRow.querySelector('[data-role="profile"]') : null;
    if (!chip) return;
    var p = currentProfile();
    chip.textContent = Profile.chipLabel(p);
    chip.className = 'chip' + (Profile.isSet(p) ? ' gold-sel' : '');
    chip.setAttribute('aria-label', '내 프로필 — ' + Profile.display(p));
  }

  function buildCharacterRow() {
    ui.characterRow.innerHTML = '';
    var profileBtn = makeEl('button', 'chip', '👤 미설정');
    profileBtn.type = 'button';
    profileBtn.setAttribute('data-role', 'profile');
    on(profileBtn, 'click', openProfileSheet);
    ui.characterRow.appendChild(profileBtn);

    CHARACTERS.forEach(function (c) {
      var b = makeEl('button', 'chip', c.name);
      b.type = 'button';
      b.setAttribute('data-role', 'char');
      b.setAttribute('data-id', c.id);
      on(b, 'click', function () { chooseCharacter(c.id); });
      ui.characterRow.appendChild(b);
    });

    var bgBtn = makeEl('button', 'chip', '🎨 배경');
    bgBtn.type = 'button';
    bgBtn.setAttribute('data-role', 'bg');
    on(bgBtn, 'click', openBackgroundSheet);
    ui.characterRow.appendChild(bgBtn);
  }

  function syncCharacterChips() {
    if (!ui.characterRow) return;
    var current = prefs.character;
    var pickedBg = prefs.background;
    var selected = null;
    var children = ui.characterRow.children;
    for (var i = 0; i < children.length; i++) {
      var chip = children[i];
      var role = chip.getAttribute('data-role');
      if (role === 'profile') continue;
      if (role === 'bg') {
        var onBg = !!pickedBg;
        chip.className = 'chip' + (onBg ? ' sel' : '');
        chip.textContent = onBg ? '🎨 ' + backdropName(pickedBg) : '🎨 배경';
        if (onBg) selected = chip;
      } else {
        var onChar = chip.getAttribute('data-id') === current;
        chip.className = 'chip' + (onChar ? ' sel' : '');
        if (onChar) selected = chip;
      }
    }
    syncProfileChip();
    if (selected && ui.characterScroll) {
      setTimeout(function () {
        var sc = ui.characterScroll;
        var left = selected.offsetLeft - 12;
        var right = selected.offsetLeft + selected.offsetWidth + 12;
        if (left < sc.scrollLeft) sc.scrollLeft = Math.max(0, left);
        else if (right > sc.scrollLeft + sc.clientWidth) sc.scrollLeft = right - sc.clientWidth;
      }, 0);
    }
  }

  function syncNotesBadge() {
    if (!ui.notesBtn) return;
    var count = Notes.list.length;
    ui.notesBtn.textContent = count > 0 ? '📚 ' + count : '📚';
    ui.notesBtn.className = 'chip icon' + (count > 0 ? ' badge' : '');
  }

  function tutorName() {
    return (state.callCharacter || activeCharacter()).name;
  }

  // ====================================================================== 자막·카드
  function scrollTranscript() {
    var el = ui.transcriptScroll;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }

  function trimTranscript() {
    var col = ui.transcriptColumn;
    while (col.children.length > 12) col.removeChild(col.firstChild);
  }

  function langSayClass(lang) {
    return lang === 'zh' ? 'say zh' : (lang === 'es' ? 'say es' : (lang === 'en' ? 'say en' : 'say ko'));
  }

  function refreshStarBtn(btn) {
    if (!btn) return;
    var saved = Notes.isSaved(btn.getAttribute('data-text') || '', btn.getAttribute('data-lang') || '');
    btn.textContent = saved ? '⭐' : '☆';
    btn.className = saved ? 'star on' : 'star';
  }

  function refreshStars() {
    if (!ui.transcriptColumn) return;
    var stars = ui.transcriptColumn.querySelectorAll('.star');
    for (var i = 0; i < stars.length; i++) refreshStarBtn(stars[i]);
  }

  function addSavableLine(parent, text, lang, extraCls) {
    var code = normalizeNoteLang(lang);
    var cls = langSayClass(code) + (extraCls ? ' ' + extraCls : '');
    var row = makeEl('div', 'line');
    var say = makeEl('div', cls, text);
    var star = makeEl('button', 'star', '☆');
    star.type = 'button';
    star.setAttribute('aria-label', '복습 노트에 저장');
    star.setAttribute('data-text', text);
    star.setAttribute('data-lang', code);
    on(star, 'click', function () { toggleSave(text, code); });
    refreshStarBtn(star);
    row.appendChild(say);
    row.appendChild(star);
    parent.appendChild(row);
  }

  function toggleSave(text, lang) {
    if (!text || !text.replace(/^\s+|\s+$/g, '')) return;
    var saved = Notes.toggle(text, lang, tutorName());
    refreshStars();
    syncNotesBadge();
    if (state.notesOpen) renderNotes();
    toast(saved ? '⭐ 복습 노트에 저장했어요' : '복습 노트에서 뺐어요', 1400);
  }

  function ensureLiveCard() {
    if (state.liveCard) return;
    var card = makeEl('div', 'card');
    card.appendChild(makeEl('div', 'label', '📞 실시간 · ' + tutorName()));
    ui.transcriptColumn.appendChild(card);
    trimTranscript();
    state.liveCard = card;
  }

  function appendLiveUser(text) {
    if (!text) return;
    ensureLiveCard();
    var card = state.liveCard;
    if (!card) return;
    if (!state.liveUserText) {
      state.liveUserLabel = makeEl('div', 'label', '나');
      state.liveUserText = makeEl('div', 'say mine', '');
      card.appendChild(state.liveUserLabel);
      card.appendChild(state.liveUserText);
    }
    state.liveUserRaw += text;
    state.liveUserText.textContent = state.liveUserRaw;
    scrollTranscript();
  }

  function appendLiveTutor(text) {
    if (!text) return;
    ensureLiveCard();
    var card = state.liveCard;
    if (!card) return;
    if (!state.liveTutorText) {
      var useLang = state.callMode || prefs.mode;
      state.liveTutorLabel = makeEl('div', 'label', tutorName());
      var row = makeEl('div', 'line');
      state.liveTutorText = makeEl('div', 'say tutor', '');
      state.liveTutorText.style.color = (LANG_MODES[useLang] || LANG_MODES.en).accent;
      var star = makeEl('button', 'star', '☆');
      star.type = 'button';
      star.setAttribute('aria-label', '복습 노트에 저장');
      star.setAttribute('data-text', '');
      star.setAttribute('data-lang', useLang);
      on(star, 'click', function () {
        toggleSave(star.getAttribute('data-text') || '', star.getAttribute('data-lang') || useLang);
      });
      row.appendChild(state.liveTutorText);
      row.appendChild(star);
      card.appendChild(state.liveTutorLabel);
      card.appendChild(row);
      state.liveTutorStar = star;
    }
    state.liveTutorRaw += text;
    state.liveTutorText.textContent = state.liveTutorRaw;
    state.liveTutorStar.setAttribute('data-text', state.liveTutorRaw);
    refreshStarBtn(state.liveTutorStar);
    scrollTranscript();
  }

  function sealLiveCard() {
    var card = state.liveCard;
    var raw = (state.liveTutorRaw || '').replace(/^\s+|\s+$/g, '');
    var asked = (state.liveUserRaw || '').replace(/^\s+|\s+$/g, '');
    if (asked) rememberTalkLine('나: ' + asked.slice(0, 80));
    if (raw) rememberTalkLine(tutorName() + ': ' + raw.slice(0, 120));
    var useLang = state.callMode || prefs.mode;
    if (card && raw && useLang === 'zh') {
      var py = ZhPinyin.toPinyin(raw);
      if (py) card.appendChild(makeEl('div', 'pinyin', '🅿 ' + py));
    }
    if (card && raw) {
      var toggle = makeEl('button', 'toggle', '💡 교정 요청');
      toggle.type = 'button';
      on(toggle, 'click', function () { askCorrection(raw); });
      card.appendChild(toggle);
    }
    state.liveCard = null;
    state.liveUserLabel = null;
    state.liveUserText = null;
    state.liveTutorLabel = null;
    state.liveTutorText = null;
    state.liveTutorStar = null;
    state.liveTutorRaw = '';
    state.liveUserRaw = '';
    scrollTranscript();
  }

  function askCorrection(lastLine) {
    var session = state.live;
    if (!session) {
      status('통화 중일 때만 교정을 요청할 수 있어요', C.warn);
      return;
    }
    var quoted = String(lastLine || '').slice(0, 120);
    session.sendText('방금 우리 대화("' + quoted + '")에서 내가 한 표현을 더 자연스럽게 고쳐 주세요. ' +
      '중국어면 병음을, 스페인어면 발음을 함께 짧게 짚어 주세요. 한 문장으로 짧게.');
    status('💡 교정을 요청했어요', C.gold);
  }

  function renderTurn(turn, demo) {
    var card = makeEl('div', 'card');
    if (demo) card.appendChild(makeEl('div', 'label', '✨ 체험 대화 · ' + tutorName()));

    if (turn.userTranscript) {
      card.appendChild(makeEl('div', 'label', '나'));
      var mine = turn.userTranscript;
      var hasHanzi = detectNoteLang(mine) === 'zh';
      var latin = (mine.match(/[A-Za-z]/g) || []).length >= 3;
      if (hasHanzi || latin) addSavableLine(card, mine, detectNoteLang(mine), 'mine');
      else card.appendChild(makeEl('div', 'say mine', mine));
    }
    var replyBox = makeEl('div', '');
    replyBox.style.paddingTop = 'calc(8px * var(--s))';
    turn.segments.forEach(function (seg) {
      if (seg.lang === 'en' || seg.lang === 'zh' || seg.lang === 'es') addSavableLine(replyBox, seg.text, seg.lang, '');
      else replyBox.appendChild(makeEl('div', 'say tutor ko', seg.text));
    });
    card.appendChild(replyBox);
    if (turn.pinyin) card.appendChild(makeEl('div', 'pinyin', '🅿 ' + turn.pinyin));
    if (turn.feedback) {
      var fb = makeEl('div', 'feedback off', turn.feedback);
      var toggle = makeEl('button', 'toggle', '💡 교정 보기');
      toggle.type = 'button';
      on(toggle, 'click', function () {
        var show = fb.classList.contains('off');
        if (show) fb.classList.remove('off'); else fb.classList.add('off');
        toggle.textContent = show ? '💡 교정 접기' : '💡 교정 보기';
      });
      card.appendChild(toggle);
      card.appendChild(fb);
    }
    ui.transcriptColumn.appendChild(card);
    trimTranscript();
    scrollTranscript();
  }

  function showError(message) {
    status('⚠️ ' + message, C.error);
    var card = makeEl('div', 'card');
    card.appendChild(makeEl('div', 'errorCard', '⚠️ ' + message));
    ui.transcriptColumn.appendChild(card);
    trimTranscript();
    scrollTranscript();
    if (message.indexOf('API 키') >= 0 || message.indexOf('모델') >= 0 || message.indexOf('설정') >= 0) {
      toast('⚙️ 설정을 열어 확인해 주세요', 2200);
    }
  }

  // ====================================================================== 시트(대화상자) 시스템
  var modalState = { open: false, onClose: null };

  function openSheet(opts) {
    modalState.onClose = opts.onClose || null;
    ui.modalTitle.textContent = opts.title || '';
    if (opts.title) ui.modalTitle.classList.remove('off'); else ui.modalTitle.classList.add('off');
    ui.modalBody.innerHTML = '';
    ui.modalActions.innerHTML = '';
    if (opts.build) opts.build(ui.modalBody);
    (opts.actions || []).forEach(function (a) {
      var b = makeEl('button', 'btn ' + (a.cls || ''), a.label);
      b.type = 'button';
      if (a.id) b.id = a.id;
      on(b, 'click', function () { a.onClick(closeSheet); });
      ui.modalActions.appendChild(b);
    });
    ui.modalBackdrop.classList.remove('off');
    ui.modalBackdrop.setAttribute('aria-hidden', 'false');
    modalState.open = true;
  }

  function closeSheet() {
    if (!modalState.open) return;
    modalState.open = false;
    ui.modalBackdrop.classList.add('off');
    ui.modalBackdrop.setAttribute('aria-hidden', 'true');
    ui.modalBody.innerHTML = '';
    ui.modalActions.innerHTML = '';
    var cb = modalState.onClose;
    modalState.onClose = null;
    if (cb) { try { cb(); } catch (e) {} }
  }

  function optionItem(label, sub, selected, onClick) {
    var b = makeEl('button', 'optItem' + (selected ? ' sel' : ''), '');
    b.type = 'button';
    b.appendChild(document.createTextNode(label));
    if (sub) b.appendChild(makeEl('span', 'sub', sub));
    on(b, 'click', onClick);
    return b;
  }

  // ---------------------------------------------------------- 내 프로필 편집기(공용)
  function buildProfileEditor(container, initial) {
    var stage = initial.stage;
    var nameInput = makeEl('input', 'field');
    nameInput.type = 'text'; nameInput.placeholder = '내 이름 (선택, 예: 지율)';
    nameInput.maxLength = 12; nameInput.setAttribute('autocomplete', 'off'); nameInput.setAttribute('autocapitalize', 'off'); nameInput.setAttribute('spellcheck', 'false');
    nameInput.value = initial.name || '';

    var row = makeEl('div', 'fieldRow');
    var ageInput = makeEl('input', 'field age');
    ageInput.type = 'text'; ageInput.inputMode = 'numeric'; ageInput.placeholder = '나이';
    ageInput.maxLength = 2; ageInput.setAttribute('autocomplete', 'off');
    ageInput.value = (initial.age >= 3) ? String(initial.age) : '';
    row.appendChild(nameInput); row.appendChild(ageInput);
    container.appendChild(row);

    container.appendChild(makeEl('span', 'fieldLabel', '나이·수준'));
    var chipsWrap = makeEl('div', 'chipsWrap');
    container.appendChild(chipsWrap);
    var hint = makeEl('div', 'hintLine', '');
    container.appendChild(hint);

    function getProfile() {
      return Profile.of(nameInput.value, Profile.parseAge(ageInput.value), stage);
    }
    function renderChips() {
      chipsWrap.innerHTML = '';
      STAGES.forEach(function (s) {
        var chip = makeEl('button', 'chip' + (s.code === stage ? ' gold-sel' : ''), s.label);
        chip.type = 'button';
        on(chip, 'click', function () { stage = s.code; renderChips(); renderHint(); });
        chipsWrap.appendChild(chip);
      });
    }
    function renderHint() {
      var p = getProfile();
      if (Profile.isSet(p)) {
        hint.textContent = Profile.display(p) + ' — 선생님이 이 이름과 수준에 맞춰 말해요';
        hint.className = 'hintLine set';
      } else {
        hint.textContent = '비워 두어도 돼요. 이름을 넣으면 선생님이 이름을 불러 주고, 나이·수준에 맞춰 말이 쉬워지거나 깊어져요.';
        hint.className = 'hintLine';
      }
    }
    on(ageInput, 'input', function () {
      var age = Profile.parseAge(ageInput.value);
      if (age > 0) stage = Profile.stageForAge(age);
      renderChips(); renderHint();
    });
    on(nameInput, 'input', renderHint);
    renderChips();
    renderHint();

    return { getProfile: getProfile };
  }

  function saveProfileFields(profile) {
    prefs.profileName = profile.name;
    prefs.profileAge = profile.age;
    prefs.profileStage = profile.stage;
    storage.set('profileName', profile.name);
    storage.set('profileAge', String(profile.age));
    storage.set('profileStage', profile.stage);
    syncProfileChip();
    var saved = currentProfile();
    if (Profile.isSet(saved)) {
      status('👤 내 프로필: ' + Profile.display(saved) + ' — 선생님이 이 이름과 수준에 맞춰 말해요', C.gold);
      toast('프로필을 저장했어요. 다음 통화부터 ' + (Profile.hasName(saved) ? "'" + saved.name + "'이라고 부르고 " : '') +
        Profile.stageLabel(saved.stage) + ' 수준으로 말해요.', 2600);
    } else {
      status('👤 프로필을 지웠어요 — 프로필 칩을 눌러 다시 설정할 수 있어요');
    }
    state.demoKey = '';
  }

  function openProfileSheet() {
    openSheet({
      title: '👤 내 프로필',
      build: function (body) {
        body.appendChild(makeEl('div', 'desc', '이름을 넣으면 선생님이 대화 중에 이름을 불러 주고, 나이·수준에 맞춰 말투와 난이도를 바꿔요.'));
        var editBox = makeEl('div', '');
        var editor = buildProfileEditor(editBox, currentProfile());
        body.appendChild(editBox);
        openProfileSheet._editor = editor;
      },
      actions: [
        { label: '닫기', cls: '', onClick: function (close) { close(); } },
        {
          label: '저장', cls: 'primary', onClick: function (close) {
            var ed = openProfileSheet._editor;
            openProfileSheet._editor = null;
            if (ed) saveProfileFields(ed.getProfile());
            close();
          }
        }
      ]
    });
  }

  // ---------------------------------------------------------- 대화 언어
  function openModeSheet() {
    openSheet({
      title: '대화 언어',
      build: function (body) {
        var list = makeEl('div', 'optList');
        MODE_ORDER.forEach(function (code) {
          var m = LANG_MODES[code];
          list.appendChild(optionItem(m.flag + ' ' + m.label, null, prefs.mode === code, function () {
            prefs.mode = code;
            storage.set('mode', code);
            syncChips();
            avatarCall('setMode', [code]);
            closeSheet();
            if (state.live) {
              state.pendingModeSwitch = true;
              status('말이 끝난 뒤 새 언어로 다시 연결할게요', C.warn);
            } else {
              status(m.flag + ' ' + m.label + ' — 📞 를 누르면 이 언어로 대화해요');
            }
            state.demoKey = '';
          }));
        });
        body.appendChild(list);
      },
      actions: [{ label: '닫기', cls: '', onClick: function (close) { close(); } }]
    });
  }

  // ---------------------------------------------------------- 난이도·주제
  function openLevelTopicSheet() {
    var pickedLevel = prefs.level;
    var pickedTopic = prefs.topic;
    openSheet({
      title: '난이도 · 주제',
      build: function (body) {
        body.appendChild(makeEl('span', 'fieldLabel', '난이도'));
        var lvWrap = makeEl('div', 'chipsWrap');
        var tpWrap = makeEl('div', 'chipsWrap');
        function render() {
          lvWrap.innerHTML = '';
          LEVELS.forEach(function (lv) {
            var c = makeEl('button', 'chip' + (lv === pickedLevel ? ' sel' : ''), lv);
            c.type = 'button';
            on(c, 'click', function () { pickedLevel = lv; render(); });
            lvWrap.appendChild(c);
          });
          tpWrap.innerHTML = '';
          TOPICS.forEach(function (tp) {
            var c = makeEl('button', 'chip' + (tp === pickedTopic ? ' sel' : ''), tp);
            c.type = 'button';
            on(c, 'click', function () { pickedTopic = tp; render(); });
            tpWrap.appendChild(c);
          });
        }
        body.appendChild(lvWrap);
        body.appendChild(makeEl('span', 'fieldLabel', '주제'));
        body.appendChild(tpWrap);
        render();
      },
      actions: [
        { label: '닫기', cls: '', onClick: function (close) { close(); } },
        {
          label: '저장', cls: 'primary', onClick: function (close) {
            prefs.level = pickedLevel; storage.set('level', pickedLevel);
            prefs.topic = pickedTopic; storage.set('topic', pickedTopic);
            syncChips();
            close();
            status(prefs.topic + ' · ' + prefs.level + ' — 📞 를 누르면 이 설정으로 대화해요');
          }
        }
      ]
    });
  }

  // ---------------------------------------------------------- 배경
  function openBackgroundSheet() {
    openSheet({
      title: '배경',
      build: function (body) {
        var list = makeEl('div', 'optList');
        list.appendChild(optionItem('✨ 캐릭터에 맞춤', null, !prefs.background, function () {
          prefs.background = '';
          storage.set('background', '');
          avatarCall('autoBackground');
          syncCharacterChips();
          status('캐릭터에 어울리는 배경으로 맞췄어요');
          closeSheet();
        }));
        BACKDROPS.forEach(function (b) {
          list.appendChild(optionItem(b.name, null, prefs.background === b.id, function () {
            prefs.background = b.id;
            storage.set('background', b.id);
            avatarCall('setBackground', [b.id]);
            syncCharacterChips();
            status('배경: ' + b.name);
            closeSheet();
          }));
        });
        body.appendChild(list);
      },
      actions: [{ label: '닫기', cls: '', onClick: function (close) { close(); } }]
    });
  }

  // ---------------------------------------------------------- API 키 안내
  function promptForApiKey() {
    openSheet({
      title: 'Gemini API 키가 필요해요',
      build: function (body) {
        body.appendChild(makeEl('div', 'introText',
          'Google AI Studio에서 무료 키를 발급해 ⚙️ 설정에 넣으면 실시간 대화를 할 수 있어요.\n\n' +
          '📱 폰에서 키를 보내 왔다면, 폰 화면에 나온 6자리 숫자만 [📱 폰에서 키 가져오기] 키패드로 누르면 바로 저장돼요.\n\n' +
          '키 없이도 ✨ 데모로 캐릭터와 음성을 체험할 수 있습니다.'));
      },
      actions: [
        { label: '닫기', cls: '', onClick: function (close) { close(); } },
        {
          label: '✨ 데모', cls: 'accent', onClick: function (close) {
            close();
            runDemo();
          }
        },
        {
          label: '📱 폰에서 키 가져오기', cls: 'accent', id: 'promptImportKey', onClick: function (close) {
            close();
            openImportKeySheet();
          }
        },
        {
          label: '키 입력', cls: 'primary', onClick: function (close) {
            close();
            openSettingsSheet();
          }
        }
      ]
    });
  }

  function openIntroSheet() {
    openSheet({
      title: '🗣️ 3D AI 회화 튜터',
      build: function (body) {
        body.appendChild(makeEl('div', 'introText',
          '전화처럼 실시간으로 대화해요. 답이 1~2초 안에 돌아옵니다.\n\n' +
          '· 📞 를 누르면 통화가 시작돼요 (끝낼 때 한 번 더)\n' +
          '· 영어·중국어·스페인어를 상단 언어 칩에서 고를 수 있어요\n' +
          '· 👤 프로필 칩에 이름과 나이(초등·중·고등·성인)를 넣으면 선생님이 그 이름을 부르고 수준에 맞춰 말해요\n' +
          '· 캐릭터마다 AI 이름·목소리·말투가 달라요 — 통화 중에 칩을 눌러 바로 바꿀 수 있어요\n' +
          '· 두 사람의 말이 자막으로 쌓이고, 중국어는 병음도 보여 줘요\n' +
          '· 자막 옆 ☆ 를 누르면 내 복습 노트에 담겨요 — 📚 에서 다시 듣고 외울 수 있어요\n' +
          '· 냉장고에서는 2D 가벼운 모드로 열려 3D를 내려받지 않아요 (⚙️ 설정의 [캐릭터 표시 방식]에서 3D로 바꿀 수 있고, 3D가 문제를 일으키면 다음 새로고침 때 자동으로 2D로 돌아와요)\n' +
          '· ⚙️ 설정의 [반이중 에코 차단]이 기본으로 켜져 있어요\n' +
          '· 폰에서 API 키를 보내면 이 화면에서는 6자리 숫자만 터치해서 받을 수 있어요 (📱 폰에서 키 가져오기)\n\n' +
          '먼저 Google AI Studio에서 무료 API 키를 발급해 ⚙️ 설정에 넣어 주세요. 키는 코드에 없고 이 브라우저에만 저장돼요. 키가 없어도 ✨ 데모로 바로 체험할 수 있어요.'));
      },
      actions: [
        { label: '닫기', cls: '', onClick: function (close) { close(); } },
        {
          label: '✨ 데모로 체험', cls: 'accent', onClick: function (close) {
            close();
            runDemo();
          }
        },
        {
          label: '📱 폰에서 키 가져오기', cls: 'accent', id: 'introImportKey', onClick: function (close) {
            close();
            openImportKeySheet();
          }
        },
        {
          label: '키 입력', cls: 'primary', onClick: function (close) {
            close();
            openSettingsSheet();
          }
        }
      ]
    });
  }

  // ---------------------------------------------------------- API 키 붙여넣기·해시(#key=) 가져오기
  // 클립보드 글(여러 줄·따옴표·"API_KEY=" 같은 앞글자가 섞여도)에서 API 키 하나만 뽑아냅니다.
  function extractApiKey(raw) {
    var text = String(raw == null ? '' : raw).replace(/\u00a0/g, ' ')
      .replace(/\r/g, '\n').replace(/^\s+|\s+$/g, '');
    if (!text) return '';
    // 여러 줄이 섞여 있어도 AIza로 시작하는 키 토큰을 먼저 찾습니다.
    var m = text.match(/AIza[0-9A-Za-z_\-]{8,}/);
    if (m) return m[0];
    var first = text.split('\n')[0].replace(/^\s+|\s+$/g, '');
    first = first.replace(/^['"`]+|['"`]+$/g, '');
    if (/\s/.test(first)) first = first.split(/\s+/)[0];
    return first;
  }

  function pasteKeyIntoField(keyInput) {
    function manualHint() {
      // 타이젠 삼성 인터넷처럼 navigator.clipboard.readText()가 없거나 거부될 때
      toast('입력 칸을 누른 뒤 키보드 상단의 클립보드 아이콘을 이용해 주세요', 3600);
      try { keyInput.focus(); } catch (e) {}
    }
    var clip = null;
    try { clip = navigator.clipboard; } catch (e) {}
    if (!clip || typeof clip.readText !== 'function') { manualHint(); return; }
    try {
      clip.readText().then(function (text) {
        var key = extractApiKey(text);
        if (!key) { toast('클립보드에서 API 키를 찾지 못했어요', 2600); return; }
        keyInput.value = key;
        toast('📋 붙여넣었어요. [저장]을 눌러 주세요', 2400);
      }, manualHint);
    } catch (e) { manualHint(); }
  }

  // 주소 끝의 #key=AIza... 를 읽어 저장하고, 주소창·방문 기록에서는 바로 지웁니다.
  // 해시(# 뒤)는 서버 요청·로그로 전송되지 않습니다.
  function consumeApiKeyHash() {
    var h = '';
    try { h = String(window.location.hash || ''); } catch (e) { return false; }
    if (!h || h.length < 2) return false;
    var m = /[#&]key=([^&]*)/.exec(h);
    if (!m) return false;
    var raw = m[1];
    try { raw = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch (e) {}
    try {
      if (window.history && window.history.replaceState) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } else {
        window.location.hash = '';
      }
    } catch (e2) { try { window.location.hash = ''; } catch (e3) {} }
    var key = extractApiKey(raw);
    if (!key) return false;
    prefs.apiKey = key;
    storage.set('apiKey', key);
    return true;
  }

  // ---------------------------------------------------------- 폰→냉장고 API 키 릴레이 (1회용 + 종단간 암호화)
  // 냉장고(타이젠 삼성 인터넷)에는 쓰기 편한 클립보드·붙여넣기가 없어, 폰에서 6자리 숫자 코드로
  // API 키를 넘깁니다. 서버 없는 GitHub Pages라 외부 1회용 파이핑 릴레이(ppng.io)를 쓰고,
  // 키는 6자리 숫자로 유도한 열쇠로 종단간 암호화(AES-GCM, 불가하면 SHA-256 CTR+MAC)합니다.
  //  · 보내는 쪽(폰): POST https://ppng.io/<채널> — 받는 쪽이 GET할 때까지 대기
  //  · 받는 쪽(냉장고): GET https://ppng.io/<채널> — 받는 즉시 릴레이에서 사라짐(서버에 남지 않음)
  //  · 채널 이름은 숫자코드의 SHA-256 해시라 릴레이 서버에도 숫자 원문은 보이지 않습니다.
  var KEY_RELAY = {
    base: 'https://ppng.io/',
    channelPrefix: 'tutor-key-v1-',
    channelTag: 'tutor-key-channel-v1|',
    encSalt: 'avatar-tutor-web-key-relay-v1',
    jsTag: 'tutor-key-relay-js-v1|',
    iterations: 100000,
    sendTimeoutMs: 600000,
    getTimeoutMs: 20000
  };

  function relayError(code, msg) { var e = new Error(msg); e.code = code; return e; }

  // ----- UTF-8·Base64·SHA-256 (ES5, WebCrypto 없이도 동작하는 폴백용) -----
  function utf8Bytes(str) {
    str = String(str == null ? '' : str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
        var c2 = str.charCodeAt(i + 1);
        if (c2 >= 0xDC00 && c2 <= 0xDFFF) {
          var cp = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
          out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
          i++;
        } else {
          out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        }
      } else {
        out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
    }
    return new Uint8Array(out);
  }

  function utf8Decode(bytes) {
    var s = '';
    var i = 0;
    while (i < bytes.length) {
      var c = bytes[i++];
      if (c < 0x80) s += String.fromCharCode(c);
      else if (c >= 0xC0 && c < 0xE0) {
        var c1 = bytes[i++];
        s += String.fromCharCode(((c & 31) << 6) | (c1 & 63));
      } else if (c >= 0xE0 && c < 0xF0) {
        var c2 = bytes[i++], c3 = bytes[i++];
        s += String.fromCharCode(((c & 15) << 12) | ((c2 & 63) << 6) | (c3 & 63));
      } else {
        var c4 = bytes[i++], c5 = bytes[i++], c6 = bytes[i++];
        var cp = (((c & 7) << 18) | ((c4 & 63) << 12) | ((c5 & 63) << 6) | (c6 & 63)) - 0x10000;
        s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 1023));
      }
    }
    return s;
  }

  function concatBytes(a, b, c) {
    var total = (a ? a.length : 0) + (b ? b.length : 0) + (c ? c.length : 0);
    var out = new Uint8Array(total);
    var o = 0;
    if (a) { out.set(a, o); o += a.length; }
    if (b) { out.set(b, o); o += b.length; }
    if (c) { out.set(c, o); }
    return out;
  }

  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256Bytes(bytes) {
    var l = bytes.length;
    var total = ((l + 9 + 63) >> 6) << 6;
    var buf = new Uint8Array(total);
    for (var i0 = 0; i0 < l; i0++) buf[i0] = bytes[i0] & 255;
    buf[l] = 0x80;
    var hi = Math.floor(l / 536870912);
    var lo = (l * 8) >>> 0;
    buf[total - 8] = (hi >>> 24) & 255; buf[total - 7] = (hi >>> 16) & 255;
    buf[total - 6] = (hi >>> 8) & 255; buf[total - 5] = hi & 255;
    buf[total - 4] = (lo >>> 24) & 255; buf[total - 3] = (lo >>> 16) & 255;
    buf[total - 2] = (lo >>> 8) & 255; buf[total - 1] = lo & 255;
    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a,
        h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    var w = new Uint32Array(64);
    for (var off = 0; off < total; off += 64) {
      var i;
      for (i = 0; i < 16; i++) {
        w[i] = ((buf[off + i * 4] << 24) | (buf[off + i * 4 + 1] << 16) | (buf[off + i * 4 + 2] << 8) | buf[off + i * 4 + 3]) >>> 0;
      }
      for (i = 16; i < 64; i++) {
        var x = w[i - 15], y = w[i - 2];
        var s0 = (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) >>> 0;
        var s1 = (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) >>> 0;
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (i = 0; i < 64; i++) {
        var S1 = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) >>> 0;
        var ch = ((e & f) ^ ((~e) & g)) >>> 0;
        var t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        var S0 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) >>> 0;
        var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    var out = new Uint8Array(32);
    var hs = [h0, h1, h2, h3, h4, h5, h6, h7];
    for (var j = 0; j < 8; j++) {
      out[j * 4] = (hs[j] >>> 24) & 255; out[j * 4 + 1] = (hs[j] >>> 16) & 255;
      out[j * 4 + 2] = (hs[j] >>> 8) & 255; out[j * 4 + 3] = hs[j] & 255;
    }
    return out;
  }

  function toHex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) {
      var h = bytes[i].toString(16);
      s += h.length < 2 ? '0' + h : h;
    }
    return s;
  }

  function sha256Hex(str) { return toHex(sha256Bytes(utf8Bytes(str))); }

  function randomBytes(len) {
    var b = new Uint8Array(len);
    try { window.crypto.getRandomValues(b); return b; } catch (e) {
      for (var i = 0; i < len; i++) b[i] = Math.floor(Math.random() * 256);
      return b;
    }
  }

  function randomCode6() {
    var n = 0;
    try {
      var a = new Uint32Array(1);
      window.crypto.getRandomValues(a);
      n = a[0] % 1000000;
    } catch (e) {
      n = Math.floor(Math.random() * 1000000);
    }
    var s = String(n);
    while (s.length < 6) s = '0' + s;
    return s;
  }

  function hasSubtle() {
    try {
      return !!(window.crypto && window.crypto.subtle && window.crypto.subtle.importKey &&
        window.crypto.subtle.deriveKey && window.crypto.subtle.encrypt && window.crypto.subtle.decrypt);
    } catch (e) { return false; }
  }

  function relayChannelFor(code) {
    return KEY_RELAY.channelPrefix + sha256Hex(KEY_RELAY.channelTag + code).slice(0, 32);
  }

  // ----- AES-GCM (WebCrypto, HTTPS 필요) -----
  function subtleDeriveAes(code) {
    var s = window.crypto.subtle;
    return s.importKey('raw', utf8Bytes(code + '|tutor-key-enc-v1'), { name: 'PBKDF2' }, false, ['deriveKey'])
      .then(function (base) {
        return s.deriveKey(
          { name: 'PBKDF2', salt: utf8Bytes(KEY_RELAY.encSalt), iterations: KEY_RELAY.iterations, hash: 'SHA-256' },
          base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      });
  }

  function subtleEncryptEnvelope(code, plainText) {
    var iv = randomBytes(12);
    return subtleDeriveAes(code).then(function (key) {
      return window.crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv, tagLength: 128 }, key, utf8Bytes(plainText));
    }).then(function (ctBuf) {
      return { t: 'tutor-key-relay', v: 1, a: 'A256GCM', iv: bytesToB64(iv), d: bytesToB64(new Uint8Array(ctBuf)) };
    });
  }

  function subtleDecryptEnvelope(code, env) {
    var iv = b64ToBytes(env.iv);
    var ct = b64ToBytes(env.d);
    if (iv.length !== 12 || !ct.length) return Promise.reject(relayError('BAD_DATA', '암호문이 손상됐어요.'));
    return subtleDeriveAes(code).then(function (key) {
      return window.crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv, tagLength: 128 }, key, ct);
    }).then(function (buf) { return utf8Decode(new Uint8Array(buf)); });
  }

  // ----- 폴백: SHA-256 CTR + MAC (WebCrypto가 없는 구형 브라우저용) -----
  function jsKey(code) {
    return sha256Bytes(utf8Bytes(KEY_RELAY.jsTag + code + '|' + KEY_RELAY.encSalt));
  }

  function jsKeystream(key, iv, len) {
    var out = new Uint8Array(len);
    var blocks = Math.ceil(len / 32);
    for (var i = 0; i < blocks; i++) {
      var inp = new Uint8Array(key.length + iv.length + 4);
      inp.set(key, 0); inp.set(iv, key.length);
      var o = key.length + iv.length;
      inp[o] = (i >>> 24) & 255; inp[o + 1] = (i >>> 16) & 255; inp[o + 2] = (i >>> 8) & 255; inp[o + 3] = i & 255;
      var b = sha256Bytes(inp);
      for (var j = 0; j < 32 && i * 32 + j < len; j++) out[i * 32 + j] = b[j];
    }
    return out;
  }

  function jsEncryptEnvelope(code, plainText) {
    var key = jsKey(code);
    var iv = randomBytes(12);
    var pt = utf8Bytes(plainText);
    var ks = jsKeystream(key, iv, pt.length);
    var ct = new Uint8Array(pt.length);
    for (var i = 0; i < pt.length; i++) ct[i] = pt[i] ^ ks[i];
    var mac = sha256Bytes(concatBytes(key, iv, ct)).subarray(0, 16);
    return { t: 'tutor-key-relay', v: 1, a: 'S256CTR', iv: bytesToB64(iv), d: bytesToB64(ct), m: bytesToB64(mac) };
  }

  function jsDecryptEnvelope(code, env) {
    var key = jsKey(code);
    var iv = b64ToBytes(env.iv);
    var ct = b64ToBytes(env.d);
    var mac = b64ToBytes(env.m || '');
    if (iv.length !== 12 || !ct.length || mac.length !== 16) throw relayError('BAD_DATA', '암호문이 손상됐어요.');
    var want = sha256Bytes(concatBytes(key, iv, ct)).subarray(0, 16);
    var diff = 0;
    for (var i = 0; i < 16; i++) diff |= want[i] ^ mac[i];
    if (diff !== 0) throw relayError('BAD_CODE', '숫자가 맞지 않아요.');
    var ks = jsKeystream(key, iv, ct.length);
    var pt = new Uint8Array(ct.length);
    for (var j = 0; j < ct.length; j++) pt[j] = ct[j] ^ ks[j];
    return utf8Decode(pt);
  }

  function encryptKeyEnvelope(code, plainText) {
    if (hasSubtle()) {
      return subtleEncryptEnvelope(code, plainText).then(null, function () {
        return jsEncryptEnvelope(code, plainText);
      });
    }
    return Promise.resolve(jsEncryptEnvelope(code, plainText));
  }

  function decryptKeyEnvelope(code, envelopeText) {
    var env = null;
    try { env = JSON.parse(String(envelopeText || '')); } catch (e) { env = null; }
    if (!env || env.t !== 'tutor-key-relay' || typeof env.d !== 'string' || typeof env.iv !== 'string') {
      return Promise.reject(relayError('BAD_DATA', '릴레이 응답 형식이 달라요.'));
    }
    if (env.a === 'A256GCM') {
      if (!hasSubtle()) return Promise.reject(relayError('NO_CRYPTO', '이 브라우저에서는 이 형식의 암호를 풀 수 없어요.'));
      return subtleDecryptEnvelope(code, env).then(null, function () {
        throw relayError('BAD_CODE', '숫자가 맞지 않아요.');
      });
    }
    if (env.a === 'S256CTR') {
      try { return Promise.resolve(jsDecryptEnvelope(code, env)); }
      catch (err) { return Promise.reject(err && err.code ? err : relayError('BAD_DATA', '암호를 풀지 못했어요.')); }
    }
    return Promise.reject(relayError('BAD_DATA', '알 수 없는 암호 방식이에요.'));
  }

  // ----- 릴레이 전송 (POST=보내는 쪽 대기, GET=받는 쪽 수신) -----
  function relayFetch(method, channel, body, timeoutMs) {
    var ctl = { aborted: false, timedOut: false, cancel: function () {} };
    var timer = 0;
    var ac = null;
    try { if (window.AbortController) ac = new AbortController(); } catch (e) {}
    var opts = { method: method, cache: 'no-store' };
    if (body != null) {
      opts.body = body;
      opts.headers = { 'Content-Type': 'text/plain;charset=UTF-8' };
    }
    if (ac) opts.signal = ac.signal;
    ctl.cancel = function () {
      ctl.aborted = true;
      if (timer) { clearTimeout(timer); timer = 0; }
      try { if (ac) ac.abort(); } catch (e) {}
    };
    ctl.promise = new Promise(function (resolve, reject) {
      if (typeof fetch !== 'function') { reject(relayError('NO_FETCH', '이 브라우저는 네트워크 전송을 지원하지 않아요.')); return; }
      timer = setTimeout(function () {
        timer = 0;
        ctl.timedOut = true;
        try { if (ac) ac.abort(); } catch (e) {}
        reject(relayError('TIMEOUT', '응답이 없어요.'));
      }, timeoutMs);
      var f;
      try { f = fetch(KEY_RELAY.base + channel, opts); }
      catch (e) { clearTimeout(timer); timer = 0; reject(relayError('NETWORK', '릴레이에 연결하지 못했어요.')); return; }
      f.then(function (res) {
        if (timer) { clearTimeout(timer); timer = 0; }
        if (!res.ok) { reject(relayError('HTTP', '릴레이가 응답하지 않아요 (코드 ' + res.status + ').')); return; }
        if (method === 'GET') {
          res.text().then(function (t) { resolve(t); }, function () { reject(relayError('NETWORK', '응답을 읽지 못했어요.')); });
        } else {
          res.text().then(function () { resolve(''); }, function () { resolve(''); });
        }
      }, function () {
        if (timer) { clearTimeout(timer); timer = 0; }
        if (ctl.timedOut) { reject(relayError('TIMEOUT', '응답이 없어요.')); return; }
        if (ctl.aborted) { reject(relayError('ABORTED', '취소됐어요.')); return; }
        reject(relayError('NETWORK', '릴레이에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.'));
      });
    });
    return ctl;
  }

  function applyRelayedApiKey(key) {
    prefs.apiKey = key;
    storage.set('apiKey', key);
    prefs.introShown = true;
    storage.set('introShown', '1');
    try {
      var refs = openSettingsSheet._refs;
      if (refs && refs.keyInput) refs.keyInput.value = key;
    } catch (e) {}
  }

  // ----- 받는 쪽(냉장고): 6자리 숫자 키패드로 폰에서 키 가져오기 -----
  function openImportKeySheet() {
    var digits = '';
    var busy = false;
    var req = null;
    var sheetClosed = false;

    openSheet({
      title: '📱 폰에서 키 가져오기',
      build: function (body) {
        body.appendChild(makeEl('div', 'introText',
          '폰에서 튜터를 열고 ⚙️ 설정 → [📤 다른 기기로 키 보내기]를 누르면 6자리 숫자가 나와요.\n\n' +
          '아래 키패드로 그 6자리를 누르면 폰에서 API 키를 받아와 바로 저장해요.'));

        var slotsWrap = makeEl('div', 'keySlots');
        slotsWrap.id = 'keySlots';
        var slotEls = [];
        for (var i = 0; i < 6; i++) {
          var sl = makeEl('div', 'keySlot', '');
          slotsWrap.appendChild(sl);
          slotEls.push(sl);
        }
        body.appendChild(slotsWrap);

        var stat = makeEl('div', 'keyRelayStatus', '폰 화면의 숫자 6자리를 눌러 주세요');
        stat.id = 'keyImportStatus';

        var pad = makeEl('div', 'keyPad');
        pad.id = 'keyPad';
        var btns = [];
        var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '지우기', '0', '⌫'];
        keys.forEach(function (k) {
          var b = makeEl('button', 'keyBtn' + (k.length > 1 ? ' fn' : ''), k);
          b.type = 'button';
          b.setAttribute('data-key', k);
          b.setAttribute('aria-label', k === '⌫' ? '한 자리 지우기' : (k === '지우기' ? '모두 지우기' : '숫자 ' + k));
          on(b, 'click', function () { onKeyTap(k); });
          pad.appendChild(b);
          btns.push(b);
        });
        body.appendChild(pad);
        body.appendChild(stat);
        renderSlots();

        function setStatus(text, cls) {
          stat.textContent = text;
          stat.className = 'keyRelayStatus' + (cls ? ' ' + cls : '');
        }
        function renderSlots() {
          for (var j = 0; j < 6; j++) {
            slotEls[j].textContent = j < digits.length ? digits.charAt(j) : '';
            slotEls[j].className = 'keySlot' + (j < digits.length ? ' fill' : '') + (j === digits.length && !busy ? ' cur' : '');
          }
        }
        function setBusy(v) {
          busy = v;
          for (var j = 0; j < btns.length; j++) btns[j].disabled = v;
          renderSlots();
        }
        function resetInput(msg, cls) {
          digits = '';
          if (req) { try { req.cancel(); } catch (e) {} req = null; }
          setBusy(false);
          if (msg) setStatus(msg, cls);
          else setStatus('폰 화면의 숫자 6자리를 눌러 주세요', '');
        }
        function onKeyTap(k) {
          if (busy) return;
          if (k === '⌫') digits = digits.slice(0, -1);
          else if (k === '지우기') digits = '';
          else if (k.length === 1 && digits.length < 6) digits += k;
          renderSlots();
          if (digits.length === 6) beginFetch();
        }
        function beginFetch() {
          setBusy(true);
          setStatus('🔄 폰에서 키를 받아오는 중…', 'busy');
          var code = digits;
          var ch = relayChannelFor(code);
          req = relayFetch('GET', ch, null, KEY_RELAY.getTimeoutMs);
          req.promise.then(function (text) {
            req = null;
            if (sheetClosed) return;
            if (!text) { resetInput('📭 빈 응답이 왔어요. 폰에서 [🔄 다시 보내기]를 누른 뒤 숫자를 다시 입력해 주세요.', 'bad'); return; }
            return decryptKeyEnvelope(code, text).then(function (plain) {
              if (sheetClosed) return;
              var m = null;
              try { m = JSON.parse(plain); } catch (e) { m = null; }
              var key = extractApiKey(m && m.k ? String(m.k) : '');
              if (!key) { resetInput('🔐 키를 읽지 못했어요. 폰에서 [🔄 다시 보내기]를 누른 뒤 다시 시도해 주세요.', 'bad'); return; }
              applyRelayedApiKey(key);
              closeSheet();
              toast('🔑 API 키가 저장됐어요!', 3200);
              status('🔑 API 키가 저장됐어요 — 📞 를 눌러 실시간 대화를 시작하세요', C.gold);
            }, function (err) {
              if (sheetClosed) return;
              if (err && err.code === 'BAD_CODE') resetInput('🔐 숫자가 맞지 않아요. 폰 화면의 6자리를 확인하고 다시 눌러 주세요.', 'bad');
              else resetInput('⚠️ ' + ((err && err.message) || '받아오지 못했어요.'), 'bad');
            });
          }, function (err) {
            req = null;
            if (sheetClosed) return;
            if (err && err.code === 'ABORTED') return;
            if (err && err.code === 'TIMEOUT') {
              resetInput('⏱ ' + Math.round(KEY_RELAY.getTimeoutMs / 1000) +
                '초 동안 응답이 없었어요. 폰에서 [📤 다른 기기로 키 보내기]를 누른 상태인지 확인하고, 숫자를 다시 눌러 주세요. (틀린 숫자면 응답이 없어요)', 'bad');
            } else resetInput('⚠️ ' + ((err && err.message) || '받아오지 못했어요.'), 'bad');
          });
        }
      },
      onClose: function () {
        sheetClosed = true;
        if (req) { try { req.cancel(); } catch (e) {} req = null; }
      },
      actions: [
        { label: '닫기', cls: '', onClick: function (close) { close(); } }
      ]
    });
  }

  // ----- 보내는 쪽(폰): 6자리 숫자를 띄우고 냉장고가 받아 갈 때까지 대기 -----
  function openSendKeySheet(rawKey) {
    var key = extractApiKey(rawKey || '');
    if (!key) {
      toast('보낼 API 키가 없어요. 먼저 키를 입력해 주세요', 2600);
      return;
    }
    var code = '';
    var req = null;
    var closed = false;
    var attempt = 0;
    var codeEl = null;
    var statEl = null;

    openSheet({
      title: '📤 다른 기기(냉장고)로 키 보내기',
      build: function (body) {
        body.appendChild(makeEl('div', 'introText',
          '냉장고 튜터에서 [📱 폰에서 키 가져오기]를 누른 뒤 아래 6자리 숫자를 순서대로 누르면 API 키가 자동으로 저장돼요.\n\n' +
          '이 화면을 닫으면 전송이 취소돼요.'));
        var box = makeEl('div', 'keyCodeBox');
        codeEl = makeEl('div', 'keyCodeDigits', '••• •••');
        codeEl.id = 'keySendCode';
        box.appendChild(codeEl);
        body.appendChild(box);
        statEl = makeEl('div', 'keyRelayStatus', '');
        statEl.id = 'keySendStatus';
        body.appendChild(statEl);
        body.appendChild(makeEl('div', 'desc',
          'API 키는 6자리 숫자로 암호화해 1회용 릴레이(ppng.io)로 보내요. 냉장고가 받아 가는 순간 릴레이에서 사라지고 서버에 남지 않아요.'));
      },
      onClose: function () {
        closed = true;
        if (req) { try { req.cancel(); } catch (e) {} req = null; }
      },
      actions: [
        { label: '닫기', cls: '', onClick: function (close) { close(); } },
        { label: '🔄 다시 보내기', cls: 'primary', id: 'keySendResend', onClick: function () { startSend(); } }
      ]
    });

    function startSend() {
      attempt++;
      var myAttempt = attempt;
      if (req) { try { req.cancel(); } catch (e) {} req = null; }
      code = randomCode6();
      codeEl.textContent = code.slice(0, 3) + ' ' + code.slice(3);
      codeEl.style.color = '';
      statEl.className = 'keyRelayStatus busy';
      statEl.textContent = '🔐 암호화하는 중…';
      var plain = JSON.stringify({ k: key, v: 1 });
      encryptKeyEnvelope(code, plain).then(function (env) {
        if (closed || myAttempt !== attempt) return;
        statEl.textContent = '📡 냉장고에서 이 숫자를 입력하길 기다리는 중…';
        var r = relayFetch('POST', relayChannelFor(code), JSON.stringify(env), KEY_RELAY.sendTimeoutMs);
        req = r;
        return r.promise.then(function () {
          if (closed || myAttempt !== attempt) return;
          codeEl.style.color = '#7CFFE4';
          statEl.className = 'keyRelayStatus ok';
          statEl.textContent = '✅ 냉장고로 전달 완료! 냉장고 화면에서 “API 키가 저장됐어요”를 확인하세요.';
          toast('✅ 냉장고로 키를 보냈어요', 2800);
        }, function (err) {
          if (closed || myAttempt !== attempt) return;
          if (err && err.code === 'ABORTED') return;
          statEl.className = 'keyRelayStatus bad';
          if (err && err.code === 'TIMEOUT') statEl.textContent = '⏱ 시간이 지나 취소됐어요. [🔄 다시 보내기]를 눌러 새 숫자를 받으세요.';
          else statEl.textContent = '⚠️ ' + ((err && err.message) || '보내지 못했어요.');
        });
      }, function (err) {
        if (closed || myAttempt !== attempt) return;
        statEl.className = 'keyRelayStatus bad';
        statEl.textContent = '⚠️ 암호화하지 못했어요: ' + ((err && err.message) || err);
      });
    }
    startSend();
  }

  // ---------------------------------------------------------- 설정
  function openSettingsSheet() {
    var saved = false;
    var editorRef = null;
    var initialLow = state.urlLow !== null ? (state.urlLow === '1') : prefs.lowSpec;
    var revertLow = initialLow;
    var modeList = null;
    var pickedRender = state.renderMode === '3d' ? '3d' : '2d';
    openSheet({
      title: '⚙️ 설정',
      build: function (body) {
        // Gemini API 키
        body.appendChild(makeEl('span', 'fieldLabel', 'Gemini API 키 (첫 줄만)'));
        // 냉장고(타이젠 삼성 인터넷)에서는 type="password" 입력란이 가상 키보드의 클립보드/붙여넣기 기능을
        // 막는 경우가 있어 기본은 type="text"로 두고, 가리기는 👁️ 버튼으로만 켭니다. 옆에 📋 붙여넣기 버튼을 둡니다.
        var keyRow = makeEl('div', 'keyRow');
        var keyInput = makeEl('input', 'field');
        keyInput.id = 'setKey';
        keyInput.type = 'text';
        keyInput.placeholder = 'AIza...';
        keyInput.setAttribute('autocomplete', 'off');
        keyInput.setAttribute('autocapitalize', 'off');
        keyInput.setAttribute('autocorrect', 'off');
        keyInput.setAttribute('spellcheck', 'false');
        keyInput.setAttribute('enterkeyhint', 'done');
        keyInput.value = prefs.apiKey || '';
        keyRow.appendChild(keyInput);

        var eyeBtn = makeEl('button', 'keyTool', '👁️');
        eyeBtn.type = 'button';
        eyeBtn.id = 'setKeyEye';
        eyeBtn.setAttribute('aria-label', 'API 키 가리기 또는 보이기');
        eyeBtn.setAttribute('aria-pressed', 'false');
        on(eyeBtn, 'click', function () {
          var maskedNow = keyInput.type === 'password';
          keyInput.type = maskedNow ? 'text' : 'password';
          eyeBtn.textContent = maskedNow ? '👁️' : '🙈';
          eyeBtn.setAttribute('aria-pressed', maskedNow ? 'false' : 'true');
        });
        keyRow.appendChild(eyeBtn);

        var pasteBtn = makeEl('button', 'keyTool', '📋 붙여넣기');
        pasteBtn.type = 'button';
        pasteBtn.id = 'setKeyPaste';
        pasteBtn.setAttribute('aria-label', '클립보드의 API 키 붙여넣기');
        on(pasteBtn, 'click', function () {
          pasteKeyIntoField(keyInput);
        });
        keyRow.appendChild(pasteBtn);
        body.appendChild(keyRow);

        // 폰→냉장고 키 넘기기: 냉장고에서는 6자리 숫자 키패드로, 폰에서는 6자리 코드로 보내기
        var relayRow = makeEl('div', 'keyRelayRow');
        var importBtn = makeEl('button', 'btn pill', '📱 폰에서 키 가져오기');
        importBtn.type = 'button';
        importBtn.id = 'setKeyImport';
        on(importBtn, 'click', function () {
          closeSheet();
          openImportKeySheet();
        });
        relayRow.appendChild(importBtn);
        var sendBtn = makeEl('button', 'btn pill', '📤 다른 기기(냉장고)로 키 보내기');
        sendBtn.type = 'button';
        sendBtn.id = 'setKeySend';
        on(sendBtn, 'click', function () {
          var typed = extractApiKey(keyInput.value);
          if (!typed) { showTest('보낼 API 키가 없어요. 위 입력칸에 키를 먼저 넣어 주세요.', 'bad'); return; }
          prefs.apiKey = typed;
          storage.set('apiKey', typed);
          closeSheet();
          openSendKeySheet(typed);
        });
        relayRow.appendChild(sendBtn);
        body.appendChild(relayRow);

        var link = makeEl('button', 'linkBtn', '🔗 aistudio.google.com/apikey 에서 무료 키 발급');
        link.type = 'button';
        on(link, 'click', function () {
          try { window.open('https://aistudio.google.com/apikey', '_blank'); } catch (e) {}
        });
        body.appendChild(link);

        // 모델
        body.appendChild(makeEl('span', 'fieldLabel', '모델'));
        var sel = makeEl('select', 'field');
        sel.id = 'setModel';
        LIVE_MODELS.forEach(function (m) {
          var o = document.createElement('option');
          o.value = m;
          o.textContent = m === 'gemini-4-live' ? 'gemini-4-live (기본 · 무료 티어)' : m;
          if (m === prefs.model) o.selected = true;
          sel.appendChild(o);
        });
        body.appendChild(sel);

        // 내 프로필
        body.appendChild(makeEl('div', 'sectionTitle', '👤 내 프로필'));
        var profBox = makeEl('div', '');
        editorRef = buildProfileEditor(profBox, currentProfile());
        body.appendChild(profBox);

        // 캐릭터 표시 방식 — 2D 가벼운 모드(냉장고 추천) / 3D 모드
        body.appendChild(makeEl('div', 'sectionTitle', '캐릭터 표시 방식'));
        modeList = makeEl('div', 'optList');
        function renderModeOptions() {
          modeList.innerHTML = '';
          var b2 = optionItem('🪶 2D 가벼운 모드 (냉장고 추천)', '3D 그래픽·WebGL을 쓰지 않아 냉장고에서 가장 안전하고 빨라요. 음성 대화·자막·병음·노트는 모두 그대로예요.', pickedRender === '2d', function () { pickedRender = '2d'; renderModeOptions(); });
          b2.id = 'setRender2d';
          b2.setAttribute('data-mode', '2d');
          var b3 = optionItem('🧊 3D 모드', '입체 캐릭터. 켜는 도중 문제(크래시)가 생기면 다음 새로고침 때 자동으로 2D 가벼운 모드로 돌아와요.', pickedRender === '3d', function () { pickedRender = '3d'; renderModeOptions(); });
          b3.id = 'setRender3d';
          b3.setAttribute('data-mode', '3d');
          modeList.appendChild(b2);
          modeList.appendChild(b3);
        }
        renderModeOptions();
        body.appendChild(modeList);
        body.appendChild(makeEl('span', 'desc', '고른 뒤 [저장]을 누르면 화면을 다시 열어 적용해요. 2D 모드에서는 3D 파일(vrm-bundle·모델)을 내려받지 않아요. 3D 모드를 켜는 중 크래시가 나면 다음 새로고침 때 자동으로 2D로 복귀합니다.'));

        // 냉장고·저사양 토글
        body.appendChild(makeEl('div', 'sectionTitle', '냉장고·저사양 설정'));

        var echoLabel = makeEl('label', 'toggleRow');
        var echoBox = makeEl('input');
        echoBox.id = 'setEcho';
        echoBox.type = 'checkbox';
        echoBox.checked = prefs.echoBlock;
        var echoText = makeEl('span', '');
        echoText.appendChild(makeEl('span', 't', '냉장고 반이중 에코 차단'));
        echoText.appendChild(makeEl('span', 'desc',
          "튜터가 말하는 동안과 말이 끝난 뒤 0.45초 동안 마이크를 무음으로 보내, 냉장고 스피커 소리를 내 말로 잘못 알아듣지 않게 해요. 냉장고 기본값 '켜짐'."));
        echoLabel.appendChild(echoBox);
        echoLabel.appendChild(echoText);
        body.appendChild(echoLabel);

        var lowLabel = makeEl('label', 'toggleRow');
        var lowBox = makeEl('input');
        lowBox.id = 'setLow';
        lowBox.type = 'checkbox';
        lowBox.checked = initialLow;
        var lowText = makeEl('span', '');
        lowText.appendChild(makeEl('span', 't', '저사양 3D 모드'));
        lowText.appendChild(makeEl('span', 'desc',
          "3D 모드에서만 쓰는 설정이에요. 3D 화면을 가볍게(픽셀 1배 · 초당 약 26장 · 효과 끔 · 텍스처 축소) 그려 느린 기기에서도 버티게 해요. 지금 바로 적용되고, 다시 열어도 유지돼요. 기본값 '켜짐'."));
        lowLabel.appendChild(lowBox);
        lowLabel.appendChild(lowText);
        body.appendChild(lowLabel);

        on(lowBox, 'change', function () {
          avatarCall('setLowSpec', [!!lowBox.checked]);
        });

        var testResult = makeEl('div', 'testResult off');
        testResult.id = 'setTestResult';
        body.appendChild(testResult);

        var btnRow = makeEl('div', '');
        btnRow.style.cssText = 'display:flex;flex-wrap:wrap;margin-top:10px;';
        var testBtn = makeEl('button', 'btn pill', '연결 테스트');
        testBtn.type = 'button'; testBtn.id = 'setTestBtn';
        var clearBtn = makeEl('button', 'btn pill muted', '키 지우기');
        clearBtn.type = 'button'; clearBtn.id = 'setClearBtn';
        clearBtn.style.marginLeft = 'calc(8px * var(--s))';
        btnRow.appendChild(testBtn);
        btnRow.appendChild(clearBtn);
        body.appendChild(btnRow);

        body.appendChild(makeEl('div', 'desc',
          '키는 이 브라우저에만 저장되고(localStorage), 음성은 Gemini Live API로만 전송됩니다. 프로필(이름·나이·수준)도 이 브라우저에만 저장되고 통화할 때 선생님 지시에만 쓰입니다. 실시간 대화는 gemini-4-live(무료 티어)를 쓰고, 연결 테스트는 모델 확인 + WebSocket 세션 열기까지 실제로 확인합니다. 키가 없어도 ✨ 데모로 캐릭터와 음성을 먼저 확인할 수 있어요.'));

        function showTest(text, cls) {
          testResult.classList.remove('off', 'ok', 'bad');
          if (cls) testResult.classList.add(cls);
          testResult.textContent = text;
        }

        on(clearBtn, 'click', function () {
          keyInput.value = '';
          prefs.apiKey = '';
          storage.set('apiKey', '');
          showTest('키를 지웠어요. ✨ 데모는 계속 쓸 수 있어요.', '');
        });

        var testing = false;
        on(testBtn, 'click', function () {
          if (testing) return;
          var key = keyInput.value.replace(/^\s+|\s+$/g, '');
          var model = sel.value || DEFAULT_MODEL;
          if (!key) { showTest('API 키를 먼저 넣어 주세요.', 'bad'); return; }
          testing = true;
          AudioIO.ensureCtx(); // 클릭 제스처 안에서 오디오를 깨워 결과 목소리를 들려줍니다
          showTest('실시간 연결 확인 중… (모델 ' + model + ')', '');
          testConnection(key, model, activeCharacter()).then(function (result) {
            testing = false;
            showTest(result, result.indexOf('✅') === 0 ? 'ok' : 'bad');
          }, function (e) {
            testing = false;
            showTest('⚠️ 연결하지 못했어요: ' + ((e && e.message) || e), 'bad');
          });
        });

        openSettingsSheet._refs = { keyInput: keyInput, sel: sel, echoBox: echoBox, lowBox: lowBox };
      },
      onClose: function () {
        if (!saved) avatarCall('setLowSpec', [revertLow]);
        openSettingsSheet._refs = null;
        openSettingsSheet._editor = null;
      },
      actions: [
        { label: '닫기', cls: '', onClick: function (close) { close(); } },
        {
          label: '저장', cls: 'primary', onClick: function (close) {
            var refs = openSettingsSheet._refs;
            if (!refs) { close(); return; }
            prefs.apiKey = refs.keyInput.value.replace(/^\s+|\s+$/g, '');
            prefs.model = normalizeModel(refs.sel.value);
            prefs.echoBlock = !!refs.echoBox.checked;
            prefs.lowSpec = !!refs.lowBox.checked;
            storage.set('apiKey', prefs.apiKey);
            storage.set('model', prefs.model);
            storage.set('echoBlock', prefs.echoBlock ? '1' : '0');
            storage.set('lowSpec', prefs.lowSpec ? '1' : '0');
            // 캐릭터 표시 방식: 바뀐 경우에만 화면을 다시 열어 새 무대를 불러옵니다.
            var picked = pickedRender === '3d' ? '3d' : '2d';
            var modeChanged = picked !== state.renderMode;
            storage.set('renderMode', picked);
            if (picked === '3d') {
              // 크래시 플래그는 다음 페이지가 3D 로딩을 실제로 시작할 때(startStage) 기록합니다.
              if (modeChanged) storage.remove('crashNotice');
            } else {
              clearCrashFlag3d();
              storage.remove('crashNotice');
            }
            saved = true;
            revertLow = prefs.lowSpec;
            if (!modeChanged) avatarCall('setLowSpec', [prefs.lowSpec]);
            if (editorRef) saveProfileFields(editorRef.getProfile());
            close();
            if (modeChanged) {
              stripUrlModeParam(); // ?mode=2d 같은 주소값이 저장값을 덮지 않게
              try { location.reload(); } catch (e) {}
              return;
            }
            if (prefs.apiKey) toast('저장했어요. 📞 를 눌러 실시간 대화를 시작해 보세요.', 2200);
          }
        }
      ]
    });
  }

  // ---------------------------------------------------------- 연결 테스트 (LiveClient.kt)
  function restCheckModel(apiKey, model) {
    return new Promise(function (resolve, reject) {
      if (!window.fetch) { resolve(); return; }
      var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model);
      fetch(url, { method: 'GET', headers: { 'x-goog-api-key': apiKey } }).then(function (res) {
        if (res.ok) { resolve(); return; }
        res.text().then(function (body) {
          var message = '';
          try { var o = JSON.parse(body); if (o && o.error && o.error.message) message = o.error.message; } catch (e) {}
          reject(errorMessage(res.status, message || String(body || '').slice(0, 160)));
        }, function () { reject(errorMessage(res.status, '')); });
      }, function () { resolve(); }); // CORS·네트워크로 못 하면 WebSocket 단계에서 판정
    });
  }

  function testConnection(apiKey, model, character) {
    return new Promise(function (resolve) {
      if (!apiKey) { resolve('⚠️ API 키를 먼저 넣어 주세요.'); return; }
      var name = normalizeModel(model);
      restCheckModel(apiKey, name).then(function () {
        var said = '';
        var done = false;
        var ws = null;
        var timer = setTimeout(function () {
          finish('⚠️ 세션은 열렸지만 인사 응답을 받지 못했어요. 한 번 더 시도해 주세요.');
        }, 25000);
        function finish(err) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          try { if (ws && ws.readyState === 1) ws.close(1000); } catch (e) {}
          if (err) { resolve(err); return; }
          var text = said.replace(/^\s+|\s+$/g, '');
          if (!text) { resolve('⚠️ 세션은 열렸지만 인사 응답을 받지 못했어요. 한 번 더 시도해 주세요.'); return; }
          resolve('✅ 실시간 연결 성공 — 모델: ' + name + '\n응답: ' + text.slice(0, 60));
        }
        try { ws = new WebSocket(liveUrl(apiKey)); } catch (e) { finish('⚠️ ' + describeConnectError(e)); return; }
        try { ws.binaryType = 'arraybuffer'; } catch (e2) {}
        ws.onopen = function () {
          try {
            ws.send(buildSetup(name, "당신은 '" + character.name + "'입니다. 아주 짧게 한 문장으로만 답합니다.", character.voiceName, null, false));
          } catch (e3) { finish('⚠️ 연결하지 못했어요: ' + ((e3 && e3.message) || e3)); }
        };
        ws.onmessage = function (ev) {
          decodeWsData(ev.data, function (raw) {
            var e4 = parseEvent(raw);
            if (e4.errorMessage) { finish('⚠️ ' + e4.errorMessage); return; }
            if (e4.audio.length) {
              for (var i = 0; i < e4.audio.length; i++) AudioIO.playerEnqueueBytes(e4.audio[i]);
            }
            if (e4.outputTranscript) said += e4.outputTranscript;
            if (e4.setupComplete) {
              try { ws.send(buildClientContent("한국어로 '연결 성공'이라고만 짧게 말해 주세요.")); } catch (e5) {}
            }
            if (e4.turnComplete || e4.interrupted) finish(null);
          });
        };
        ws.onclose = function (ev) {
          if (done) return;
          var code = ev ? ev.code : 1006;
          if (code === 1000) { finish(null); return; }
          finish('⚠️ ' + closeMessage(code, (ev && ev.reason) || ''));
        };
        ws.onerror = function () {
          if (!done) finish('⚠️ 네트워크 연결에 문제가 있어요. 연결을 확인해 주세요.');
        };
      }, function (errMsg) {
        resolve('⚠️ ' + errMsg);
      });
    });
  }

  // ====================================================================== 복습 노트 화면
  function formatShortDate(ms) {
    var d = new Date(ms);
    return (d.getMonth() + 1) + '/' + d.getDate();
  }

  function openNotes() {
    state.notesOpen = true;
    ui.notesOverlay.classList.remove('off');
    ui.notesOverlay.setAttribute('aria-hidden', 'false');
    renderNotes();
  }

  function closeNotes() {
    state.notesOpen = false;
    ui.notesOverlay.classList.add('off');
    ui.notesOverlay.setAttribute('aria-hidden', 'true');
    syncNotesBadge();
  }

  var NOTE_FILTERS = [
    { key: 'all', label: '전체' },
    { key: 'en', label: '영어' },
    { key: 'zh', label: '중국어' },
    { key: 'es', label: '스페인어' },
    { key: 'unmastered', label: '미암기' }
  ];

  function renderNotes() {
    if (!state.notesOpen) return;
    var all = Notes.list;
    ui.notesCount.textContent = '저장 ' + all.length + ' · 미암기 ' + Notes.unmastered();

    ui.notesFilters.innerHTML = '';
    NOTE_FILTERS.forEach(function (f) {
      var count = Notes.count(f.key);
      var chip = makeEl('button', 'chip' + (state.notesFilter === f.key ? ' sel' : ''), f.label + ' ' + count);
      chip.type = 'button';
      chip.setAttribute('data-filter', f.key);
      on(chip, 'click', function () { state.notesFilter = f.key; renderNotes(); });
      ui.notesFilters.appendChild(chip);
    });

    ui.notesList.innerHTML = '';
    var shown = Notes.filtered(state.notesFilter, state.notesQuery);
    if (!shown.length) {
      var empty = makeEl('div', 'notesEmpty', all.length === 0
        ? '아직 담은 문장이 없어요.\n대화 자막 옆 ☆ 를 누르거나 ＋ 직접 추가로 담아 보세요.'
        : '이 조건에 맞는 문장이 없어요.');
      empty.style.whiteSpace = 'pre-wrap';
      ui.notesList.appendChild(empty);
      return;
    }
    shown.forEach(function (note) { ui.notesList.appendChild(noteCard(note)); });
  }

  function noteCard(note) {
    var card = makeEl('div', 'ncard');
    card.setAttribute('data-note-id', note.id);
    var lang = normalizeNoteLang(note.lang);
    card.appendChild(makeEl('div', 'ntext ' + lang + (note.mastered ? ' on' : ''), note.text));
    var pinyin = note.pinyin || notePinyinFor(note.text, lang);
    if (lang === 'zh' && pinyin) card.appendChild(makeEl('div', 'pinyin', '🅿 ' + pinyin));
    var meta = [];
    meta.push(note.characterName || '직접 추가');
    meta.push(noteLangLabel(lang));
    if (note.savedAt > 0) meta.push(formatShortDate(note.savedAt));
    if (note.mastered) meta.push('✓ 외움');
    card.appendChild(makeEl('div', 'nmeta', meta.join(' · ')));

    var memo = makeEl('div', 'nmemo' + (note.note ? '' : ' add'), note.note || '＋ 뜻·메모 추가');
    on(memo, 'click', function () { openMemoSheet(note); });
    card.appendChild(memo);

    var actions = makeEl('div', 'nactions');
    var bListen = makeEl('button', 'chip', '🔊 듣기');
    bListen.type = 'button'; bListen.setAttribute('data-act', 'listen');
    on(bListen, 'click', function () {
      var msg = Speech.speakNote(note.lang, note.text);
      toast(msg || '🔊 다시 듣기', msg ? 3400 : 1200);
    });
    var bCopy = makeEl('button', 'chip', '📋 복사');
    bCopy.type = 'button'; bCopy.setAttribute('data-act', 'copy');
    on(bCopy, 'click', function () { copyNote(note); });
    var bMaster = makeEl('button', 'chip' + (note.mastered ? ' sel' : ''), '✓ 외움');
    bMaster.type = 'button'; bMaster.setAttribute('data-act', 'mastered');
    on(bMaster, 'click', function () {
      var mastered = Notes.toggleMastered(note.id);
      renderNotes(); syncNotesBadge(); refreshStars();
      toast(mastered ? '✓ 외운 문장으로 표시했어요' : '다시 외울 목록으로 옮겼어요', 1200);
    });
    var bDel = makeEl('button', 'chip', '🗑 삭제');
    bDel.type = 'button'; bDel.setAttribute('data-act', 'delete');
    bDel.style.color = '#FF8A96';
    on(bDel, 'click', function () { confirmDeleteNote(note); });
    actions.appendChild(bListen); actions.appendChild(bCopy); actions.appendChild(bMaster); actions.appendChild(bDel);
    card.appendChild(actions);
    return card;
  }

  function copyNote(note) {
    var value = note.pinyin ? note.text + '\n' + note.pinyin : note.text;
    function fallback() {
      var ok = false;
      try {
        var ta = document.createElement('textarea');
        ta.value = value; ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
        document.body.appendChild(ta); ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (e) { ok = false; }
      toast(ok ? '📋 복사했어요' : '복사하지 못했어요 — 문장을 길게 눌러 직접 복사해 주세요', 2400);
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).then(function () { toast('📋 복사했어요', 1200); }, fallback);
        return;
      }
    } catch (e) {}
    fallback();
  }

  function confirmDeleteNote(note) {
    openSheet({
      title: '복습 노트에서 지우기',
      build: function (body) {
        body.appendChild(makeEl('div', 'introText', '"' + note.text.slice(0, 40) + '"\n\n복습 노트에서 지울까요?'));
      },
      actions: [
        { label: '취소', cls: '', onClick: function (close) { close(); } },
        {
          label: '지우기', cls: 'danger', onClick: function (close) {
            Notes.remove(note.id);
            close();
            renderNotes(); syncNotesBadge(); refreshStars();
            toast('🗑 지웠어요', 1200);
          }
        }
      ]
    });
  }

  function openMemoSheet(note) {
    var inputRef = null;
    openSheet({
      title: '뜻·메모',
      build: function (body) {
        var ta = makeEl('textarea', 'field');
        ta.rows = 3;
        ta.placeholder = '예: 역에서 표를 예매할 때 쓰는 말';
        ta.value = note.note || '';
        inputRef = ta;
        body.appendChild(ta);
        var wrap = makeEl('div', '');
        wrap.style.paddingTop = 'calc(8px * var(--s))';
        body.appendChild(wrap);
      },
      actions: [
        { label: '취소', cls: '', onClick: function (close) { close(); } },
        {
          label: '저장', cls: 'primary', onClick: function (close) {
            var val = inputRef ? inputRef.value : '';
            Notes.updateNote(note.id, val);
            close();
            renderNotes();
          }
        }
      ]
    });
  }

  function openAddNoteSheet() {
    var textRef = null, memoRef = null;
    var pickedLang = null; // null = 자동
    openSheet({
      title: '복습 노트에 직접 추가',
      build: function (body) {
        var ta = makeEl('textarea', 'field');
        ta.rows = 3;
        ta.placeholder = "문장이나 단어 (예: 我想订一张票 / I'd like a refund / Quisiera un café)";
        textRef = ta;
        body.appendChild(ta);
        var memo = makeEl('input', 'field');
        memo.type = 'text';
        memo.placeholder = '뜻·메모 (선택)';
        memoRef = memo;
        body.appendChild(memo);

        body.appendChild(makeEl('span', 'fieldLabel', '언어'));
        var row = makeEl('div', 'chipsWrap');
        var options = [
          { label: '자동', code: null }, { label: '영어', code: 'en' },
          { label: '중국어', code: 'zh' }, { label: '스페인어', code: 'es' }
        ];
        var chips = [];
        function renderLang() {
          chips.forEach(function (c) {
            var onSel = (c.getAttribute('data-code') === (pickedLang || ''));
            c.className = 'chip' + (onSel ? ' sel' : '');
          });
        }
        options.forEach(function (o) {
          var c = makeEl('button', 'chip', o.label);
          c.type = 'button';
          c.setAttribute('data-code', o.code || '');
          on(c, 'click', function () { pickedLang = o.code; renderLang(); });
          chips.push(c);
          row.appendChild(c);
        });
        renderLang();
        body.appendChild(row);
      },
      actions: [
        { label: '취소', cls: '', onClick: function (close) { close(); } },
        {
          label: '저장', cls: 'primary', onClick: function (close) {
            var text = textRef ? textRef.value.replace(/^\s+|\s+$/g, '') : '';
            if (!text) { toast('문장이나 단어를 먼저 넣어 주세요', 1600); return; }
            Notes.add(text, memoRef ? memoRef.value : '', pickedLang, '');
            state.notesFilter = 'all';
            state.notesQuery = '';
            ui.notesSearch.value = '';
            close();
            renderNotes(); syncNotesBadge();
            ui.notesList.scrollTop = 0;
            toast('복습 노트에 저장했어요', 1400);
          }
        }
      ]
    });
  }

  // ====================================================================== Web Speech (데모·노트 듣기)
  var Speech = {
    synth: window.speechSynthesis || null,
    voices: [],
    init: function () {
      if (!this.synth) return;
      var self = this;
      var load = function () { try { self.voices = self.synth.getVoices() || []; } catch (e) { self.voices = []; } };
      load();
      try {
        if (this.synth.addEventListener) this.synth.addEventListener('voiceschanged', load);
        else this.synth.onvoiceschanged = load;
      } catch (e2) {}
    },
    candidates: function (lang) {
      if (lang === 'es') return ['es-ES', 'es-US', 'es'];
      if (lang === 'zh') return ['zh-CN', 'zh-Hans', 'zh'];
      if (lang === 'en') return ['en-US', 'en-GB', 'en'];
      return ['ko-KR', 'ko'];
    },
    pickVoice: function (lang) {
      var list = this.voices || [];
      var cands = this.candidates(lang);
      for (var c = 0; c < cands.length; c++) {
        for (var i = 0; i < list.length; i++) {
          var vl = String(list[i].lang || '').replace('_', '-');
          if (vl === cands[c] || vl.indexOf(cands[c]) === 0) return list[i];
        }
      }
      return null;
    },
    rate: function (lang) {
      return lang === 'zh' ? 0.92 : (lang === 'es' ? 0.94 : (lang === 'en' ? 0.95 : 1.0));
    },
    missingMessage: function (lang) {
      var name = lang === 'es' ? '스페인어' : (lang === 'zh' ? '중국어' : (lang === 'en' ? '영어' : '한국어'));
      return '이 기기에는 ' + name + ' 음성이 없어 발음을 들려줄 수 없어요. 기기 설정에서 음성 출력(TTS) 언어를 설치하면 🔊 다시 듣기로 들을 수 있어요.';
    },
    hasVoice: function (lang) {
      if (!this.synth) return false;
      if (!this.voices || !this.voices.length) return true; // 목록이 비어 있으면 브라우저 기본 음성으로 시도
      return !!this.pickVoice(lang);
    },
    speakNote: function (lang, text) {
      if (!this.synth) return '이 브라우저는 음성 읽기를 지원하지 않아요.';
      var code = normalizeNoteLang(lang);
      var v = this.pickVoice(code);
      if (this.voices && this.voices.length > 0 && !v) return this.missingMessage(code);
      try {
        this.synth.cancel();
        var u = new SpeechSynthesisUtterance(text);
        u.lang = v ? v.lang : this.candidates(code)[0];
        if (v) u.voice = v;
        u.rate = this.rate(code);
        this.synth.speak(u);
        return '';
      } catch (e) {
        return this.missingMessage(code);
      }
    }
  };

  // ====================================================================== 데모
  function runDemo() {
    if (state.busy) {
      status('잠시만요, 지금은 답을 만드는 중이에요');
      return;
    }
    if (state.live) { stopCallInternal(); resetCallUi(); }
    var character = activeCharacter();
    var profile = currentProfile();
    var key = character.id + '/' + prefs.mode + '/' + profile.name + '/' + profile.age + '/' + profile.stage;
    if (!state.demoQueue.length || state.demoKey !== key) {
      state.demoQueue = demoTurnsFor(prefs.mode, character, profile);
      state.demoKey = key;
    }
    var turn = state.demoQueue.shift();
    if (!state.demoQueue.length) state.demoQueue = demoTurnsFor(prefs.mode, character, profile);
    state.demoPlaying = true;
    state.busy = true;
    renderTurn(turn, true);
    speakDemo(turn);
  }

  function stopDemo() {
    if (state.demoCancel) { try { state.demoCancel(); } catch (e) {} state.demoCancel = null; }
    try { if (Speech.synth) Speech.synth.cancel(); } catch (e2) {}
    if (state.demoPlaying) {
      avatarCall('endSpeak');
      state.demoPlaying = false;
      state.busy = false;
      setPose('idle');
    }
  }

  function speakDemo(turn) {
    if (!turn.segments || !turn.segments.length) { setPose('idle'); state.busy = false; state.demoPlaying = false; return; }
    var idx = 0;
    var cancelled = false;
    var timers = [];
    var progressTimer = 0;
    function clearTimers() {
      for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]);
      timers = [];
      if (progressTimer) { clearInterval(progressTimer); progressTimer = 0; }
    }
    function cancel() {
      cancelled = true;
      clearTimers();
      try { if (Speech.synth) Speech.synth.cancel(); } catch (e) {}
    }
    state.demoCancel = cancel;
    function finishTurn() {
      if (cancelled) return;
      clearTimers();
      state.demoCancel = null;
      avatarCall('endSpeak');
      state.busy = false;
      state.demoPlaying = false;
      setPose('idle');
      status('📞 를 눌러 실시간 대화를 시작하세요');
    }
    function next() {
      if (cancelled) return;
      if (idx >= turn.segments.length) { finishTurn(); return; }
      var seg = turn.segments[idx++];
      var langCode = (seg.lang === 'zh' || seg.lang === 'es' || seg.lang === 'en') ? seg.lang : 'ko';
      avatarCall('speakSegment', [seg.text, langCode]);
      status('🗣 말하는 중…', C.speak);
      speakOne(seg.text, langCode, next);
    }
    function animateOnly(text, done) {
      // 음성 엔진이 없을 때: 글자 수에 맞춰 입 모양·진행만 보여 줍니다.
      var dur = clamp(text.length * 95, 1200, 12000);
      var t0 = Date.now();
      var len = Math.max(1, text.length);
      avatarCall('progress', [0]);
      progressTimer = setInterval(function () {
        if (cancelled) { clearInterval(progressTimer); progressTimer = 0; return; }
        var p = Math.min(1, (Date.now() - t0) / dur);
        avatarCall('progress', [Math.floor(len * p)]);
        if (p >= 1) {
          clearInterval(progressTimer); progressTimer = 0;
          done();
        }
      }, 90);
    }
    function speakOne(text, lang, done) {
      var synth = Speech.synth;
      var voice = synth ? Speech.pickVoice(lang) : null;
      var hasList = !!(Speech.voices && Speech.voices.length);
      if (!synth || window.SpeechSynthesisUtterance == null || (lang !== 'ko' && hasList && !voice)) {
        if (synth && lang !== 'ko' && hasList && !voice) status('🔇 이 기기에는 ' + noteLangLabel(lang) + ' 음성이 없어 발음이 어색할 수 있어요', C.warn);
        animateOnly(text, done);
        return;
      }
      var finished = false;
      var started = false;
      var utter;
      try {
        utter = new SpeechSynthesisUtterance(text);
      } catch (e) { animateOnly(text, done); return; }
      utter.lang = voice ? voice.lang : Speech.candidates(lang)[0];
      if (voice) utter.voice = voice;
      utter.rate = Speech.rate(lang);
      var dur = clamp(text.length * 92 + 600, 1200, 14000);
      var t0 = Date.now();
      var len = Math.max(1, text.length);
      function finish() {
        if (finished || cancelled) return;
        finished = true;
        clearTimers();
        done();
      }
      utter.onstart = function () { started = true; };
      utter.onboundary = function (e) {
        if (e && typeof e.charIndex === 'number') avatarCall('progress', [e.charIndex]);
      };
      utter.onend = function () { finish(); };
      utter.onerror = function () { if (!started) { clearTimers(); animateOnly(text, done); } else finish(); };
      try { synth.cancel(); synth.speak(utter); } catch (e2) { animateOnly(text, done); return; }
      progressTimer = setInterval(function () {
        if (cancelled) { clearInterval(progressTimer); progressTimer = 0; return; }
        var p = Math.min(0.98, (Date.now() - t0) / dur);
        avatarCall('progress', [Math.floor(len * p)]);
      }, 90);
      timers.push(setTimeout(function () {
        if (!started && !finished) {
          clearTimers();
          try { synth.cancel(); } catch (e3) {}
          animateOnly(text, done);
        }
      }, 900));
      timers.push(setTimeout(function () {
        if (!finished) {
          try { synth.cancel(); } catch (e4) {}
          finish();
        }
      }, dur + 6000));
    }
    next();
  }

  // ====================================================================== 실시간 통화
  function callClock() {
    if (!state.callStartedAt) return '0:00';
    var sec = Math.floor((nowMs() - state.callStartedAt) / 1000);
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' + s : String(s));
  }

  function startCallTicker() {
    stopCallTicker();
    state.callTicker = setInterval(function () {
      var live = state.live;
      if (!live) return;
      if (live.state === 'SPEAKING') showRecordHint(true, '🗣 말하는 중 · ' + callClock());
      else if (live.state === 'LISTENING') showRecordHint(true, '🎧 듣고 있어요 · ' + callClock());
    }, 1000);
  }

  function stopCallTicker() {
    if (state.callTicker) { clearInterval(state.callTicker); state.callTicker = 0; }
  }

  function onCallTap() {
    if (state.live) { stopCall('통화를 끝냈어요'); return; }
    if (state.liveStarting) { status('연결하는 중이에요…', C.info); return; }
    if (!prefs.apiKey) { promptForApiKey(); return; }
    if (state.demoPlaying) stopDemo();
    startCall(null, false);
  }

  function startCall(pendingText, keepTalk) {
    if (state.live || state.liveStarting) return;
    state.liveStarting = true;
    state.pendingTyped = pendingText != null ? pendingText : null;
    var character = activeCharacter();
    state.callCharacter = character;
    state.callMode = prefs.mode;
    state.pendingModeSwitch = false;
    if (!keepTalk) state.callTalk = [];
    state.callToken++;
    var token = state.callToken;

    AudioIO.ensureCtx(); // 사용자 탭 안에서 오디오 컨텍스트를 깨워 둡니다(냉장고 브라우저 자동재생 제한 대비)

    ui.callBtn.className = 'callBtn busy';
    ui.callBtn.textContent = '⏳';
    status(keepTalk ? ('🔁 ' + character.name + ' 목소리로 다시 연결 중…') : '📞 연결 중…', C.info);
    showRecordHint(true, keepTalk ? ('🔁 ' + character.name + '로 다시 연결 중…') : '📞 연결 중…');
    setPose('thinking');

    var session = new LiveSession({
      apiKey: prefs.apiKey,
      model: prefs.model,
      mode: prefs.mode,
      level: prefs.level,
      topic: prefs.topic,
      character: character,
      earlierTalk: keepTalk ? carryOverTalk(state.callTalk) : '',
      profile: currentProfile(),
      echoEnabled: function () { return !!prefs.echoBlock; },
      listener: newLiveListener(token)
    });
    state.live = session;
    state.liveStarting = false;
    try {
      session.start();
    } catch (e) {
      if (token !== state.callToken || state.live !== session) return;
      var msg = describeConnectError(e);
      state.live = null;
      try { session.stop(); } catch (e2) {}
      resetCallUi();
      showError(msg);
    }
  }

  function newLiveListener(token) {
    function alive() { return token === state.callToken; }
    return {
      onState: function (s) { if (alive()) renderLiveState(s); },
      onInputTranscript: function (text) { if (alive()) appendLiveUser(text); },
      onOutputTranscript: function (text) { if (alive()) appendLiveTutor(text); },
      onInterrupted: function () {
        if (!alive()) return;
        setPose('listening');
        status('🎧 듣고 있어요', C.listen);
      },
      onTurnComplete: function () {
        if (!alive()) return;
        sealLiveCard();
        if (state.live) {
          if (state.pendingModeSwitch && state.callMode !== prefs.mode) {
            state.pendingModeSwitch = false;
            restartSession('🔁 ' + (LANG_MODES[prefs.mode] || LANG_MODES.en).label + '(으)로 다시 연결하는 중…');
            return;
          }
          // 턴이 끝나도 아직 버퍼에 남은 소리가 재생 중이면 입을 계속 움직입니다(재생이 끝나면 onPlaybackEnd 가 듣기 자세로).
          if (AudioIO.playerIsAudible()) setPose('speaking'); else setPose('listening');
          status('🎧 듣고 있어요 — 이어서 말해 보세요', C.listen);
        }
      },
      onReconnecting: function (attempt) {
        if (!alive()) return;
        status('🔁 다시 연결하는 중… (' + attempt + ')', C.warn);
        showRecordHint(true, '🔁 다시 연결하는 중…');
        setPose('thinking');
      },
      onError: function (message) {
        if (!alive() || !state.live) return;
        showError(message);
        stopCallInternal();
        resetCallUi();
      },
      onClosed: function () {
        if (alive() && !state.live) resetCallUi();
      }
    };
  }

  function renderLiveState(s) {
    if (!state.live) return;
    if (s === 'CONNECTING') {
      status('📞 연결 중…', C.info);
      showRecordHint(true, '📞 연결 중…');
    } else if (s === 'LISTENING') {
      if (state.callStartedAt === 0) { onLiveConnected(); return; }
      showRecordHint(true, '🎧 듣고 있어요 · ' + callClock());
      setPose('listening');
    } else if (s === 'SPEAKING') {
      setPose('speaking');
      status('🗣 ' + tutorName() + '가 말하는 중 — 끼어들어도 돼요', C.speak);
      showRecordHint(true, '🗣 말하는 중 · ' + callClock());
    } else if (s === 'RECONNECTING') {
      showRecordHint(true, '🔁 다시 연결하는 중…');
    } else if (s === 'CLOSED' || s === 'FAILED') {
      resetCallUi();
    }
  }

  function onLiveConnected() {
    if (state.callStartedAt === 0) state.callStartedAt = nowMs();
    ui.callBtn.className = 'callBtn rec';
    ui.callBtn.textContent = '⏹';
    showRecordHint(true, '🎧 듣고 있어요 · ' + callClock());
    setPose('listening');
    startCallTicker();
    status('🎧 ' + tutorName() + '가 듣고 있어요 — 편하게 말해 보세요', C.listen);
    if (state.pendingTyped != null) {
      var t = state.pendingTyped;
      state.pendingTyped = null;
      appendLiveUser(t);
      if (state.live) state.live.sendText(t);
    }
  }

  function stopCall(note) {
    stopCallInternal();
    resetCallUi();
    if (note) status(note);
  }

  function stopCallInternal() {
    var session = state.live;
    state.live = null;
    state.callToken++;
    state.liveStarting = false;
    stopCallTicker();
    if (session) { try { session.stop(); } catch (e) {} }
  }

  function resetCallUi() {
    stopCallTicker();
    state.callStartedAt = 0;
    state.callCharacter = null;
    state.pendingTyped = null;
    state.pendingModeSwitch = false;
    ui.callBtn.className = 'callBtn';
    ui.callBtn.textContent = '📞';
    showRecordHint(false);
    state.liveCard = null;
    state.liveUserLabel = null;
    state.liveUserText = null;
    state.liveTutorLabel = null;
    state.liveTutorText = null;
    state.liveTutorStar = null;
    state.liveTutorRaw = '';
    state.liveUserRaw = '';
    setPose('idle');
    avatarCall('mouth', [0]);
    var txt = ui.statusText.textContent || '';
    if (txt.charAt(0) === '🎧' || txt.charAt(0) === '🗣' || txt.charAt(0) === '📞' || txt.charAt(0) === '🔁') {
      status('📞 를 눌러 실시간 대화를 시작하세요');
    }
  }

  function restartSession(message) {
    var old = state.live;
    state.live = null;
    state.callToken++;
    state.liveStarting = false;
    stopCallTicker();
    if (old) { try { old.stop(); } catch (e) {} }
    state.liveCard = null;
    state.liveUserLabel = null;
    state.liveUserText = null;
    state.liveTutorLabel = null;
    state.liveTutorText = null;
    state.liveTutorStar = null;
    state.liveTutorRaw = '';
    state.liveUserRaw = '';
    ui.callBtn.className = 'callBtn';
    ui.callBtn.textContent = '📞';
    status(message || ('🔁 ' + activeCharacter().name + ' 목소리로 다시 연결하는 중…'), C.warn);
    setPose('thinking');
    startCall(null, true);
  }

  function sendTyped() {
    var text = ui.inputBox.value.replace(/^\s+|\s+$/g, '');
    if (!text) return;
    if (!prefs.apiKey) { promptForApiKey(); return; }
    ui.inputBox.value = '';
    if (state.demoPlaying) stopDemo();
    var session = state.live;
    if (session) {
      appendLiveUser(text);
      if (!session.sendText(text)) {
        status('연결이 잠시 끊겼어요. 📞 를 다시 눌러 주세요', C.warn);
      } else {
        status('🗣 답을 준비하는 중…', C.speak);
      }
      return;
    }
    startCall(text, false);
  }

  // ====================================================================== 캐릭터·배경 선택
  function chooseCharacter(id) {
    var c = charById(id);
    prefs.character = c.id;
    prefs.background = '';
    storage.set('character', c.id);
    storage.set('background', '');
    syncCharacterChips();
    avatarCall('setCharacter', [c.id, c.bg]);
    var who = c.name + ' · ' + c.personaSummary + ' · 목소리 ' + c.voiceName;
    var inCall = !!(state.live || state.liveStarting);
    var currentCallChar = state.callCharacter ? state.callCharacter.id : null;
    var action;
    if (!inCall) action = 'SELECT_ONLY';
    else if (currentCallChar && currentCallChar === c.id) action = 'KEEP_CALL';
    else action = 'RECONNECT';
    if (action === 'KEEP_CALL') {
      status(who + ' — 이미 이 캐릭터로 통화 중이에요', C.info);
      return;
    }
    if (action === 'RECONNECT') {
      restartSession('🔁 ' + c.name + ' 목소리로 다시 연결하는 중…');
      return;
    }
    status(who + ' — 배경: ' + backdropName(c.bg), C.info);
  }

  function clearConversation() {
    if (!ui.transcriptColumn.children.length) return;
    openSheet({
      title: '대화 지우기',
      build: function (body) {
        body.appendChild(makeEl('div', 'introText', '대화를 모두 지울까요? (기억하고 있던 맥락도 함께 지워져요)'));
      },
      actions: [
        { label: '취소', cls: '', onClick: function (close) { close(); } },
        {
          label: '지우기', cls: 'danger', onClick: function (close) {
            close();
            ui.transcriptColumn.innerHTML = '';
            state.callTalk = [];
            stopDemo();
            if (state.live) { try { state.live.sendText('(대화를 새로 시작합니다)'); } catch (e) {} }
            state.liveCard = null;
            state.liveUserText = null;
            state.liveTutorText = null;
            state.liveTutorStar = null;
            state.liveTutorRaw = '';
            state.liveUserRaw = '';
            if (!state.live) setPose('idle');
            status('📞 를 눌러 실시간 대화를 시작하세요');
          }
        }
      ]
    });
  }

  // ====================================================================== 아바타 준비 · 캐릭터 무대 로딩
  function setPose(p) { avatarCall('setPose', [p]); }

  /** 주소의 ?mode=2d / ?mode=3d 를 ?low 값만 남기고 뺍니다(저장한 표시 방식이 적용되게). */
  function stripUrlModeParam() {
    try {
      if (!window.history || !history.replaceState) return;
      var s = location.search ? location.search.substring(1) : '';
      if (!s) return;
      var out = [];
      s.split('&').forEach(function (kv) {
        if (!kv) return;
        var i = kv.indexOf('=');
        var k = decodeURIComponent(i < 0 ? kv : kv.substring(0, i));
        if (k.toLowerCase() === 'mode') return;
        out.push(kv);
      });
      history.replaceState(null, '', location.pathname + (out.length ? '?' + out.join('&') : '') + location.hash);
    } catch (e) {}
  }

  // 크래시 가드: 3D 시작 전에 플래그를 남기고, 3D 모델이 실제로 뜨고 몇 프레임 그려진 뒤에 지웁니다.
  // 3D 로딩 중 렌더러가 죽으면 이 플래그가 남아, 다음 새로고침에 index.html 첫 스크립트가 2D로 복귀시킵니다.
  function setCrashFlag3d() {
    try {
      storage.set('crashFlag3d', '1');
      storage.set('crashFlag3dAt', String(new Date().getTime()));
    } catch (e) {}
  }
  function clearCrashFlag3d() {
    try { storage.remove('crashFlag3d'); storage.remove('crashFlag3dAt'); } catch (e) {}
  }

  /** 3D 스크립트는 3D 모드일 때만 동적으로 불러옵니다(2D 모드에서는 0바이트). */
  function loadStageScript(src, done) {
    try {
      var s = document.createElement('script');
      s.async = false;
      s.src = src;
      var called = false;
      function fin(ok) { if (called) return; called = true; done(!!ok); }
      s.onload = function () { fin(true); };
      s.onerror = function () { fin(false); };
      var head = document.head || document.getElementsByTagName('head')[0] || document.documentElement;
      head.appendChild(s);
    } catch (e) { done(false); }
  }

  function markRenderClass(mode) {
    try {
      var de = document.documentElement;
      var c = String(de.className || '').replace(/\brender-3d\b/g, '').replace(/\brender-2d\b/g, '');
      c = c.replace(/^\s+|\s+$/g, '');
      de.className = (c ? c + ' ' : '') + 'render-' + (mode === '3d' ? '3d' : '2d');
    } catch (e) {}
  }

  function showStageError() {
    var fb = $('fallback');
    if (fb) { fb.style.display = 'flex'; fb.innerHTML = '화면을 불러오지 못했어요.<br>잠시 후 새로고침해 주세요.'; }
  }

  /** 3D 초기화 실패(스크립트 로드 실패·WebGL 없음·시간 초과·모델 오류) → 2D 안전 모드로 즉시 전환 */
  function fallbackToSafe2d(note) {
    if (state.renderMode !== '3d' && state.stage2dLoading) return;
    state.stageFallback = true;
    state.renderMode = '2d';
    state.renderModeReason = 'fallback';
    state.stage2dLoading = true;
    state.avatarReady = false;
    if (state.crashWatchTimer) { clearInterval(state.crashWatchTimer); state.crashWatchTimer = 0; }
    clearCrashFlag3d();
    storage.set('renderMode', '2d');
    markRenderClass('2d');
    var fb = $('fallback'); if (fb) fb.style.display = 'none';
    var st = $('stage'); if (st) st.innerHTML = '';
    toast(note || '3D 화면을 열지 못해 2D 가벼운 모드로 열었어요', 3200);
    loadStageScript('stage2d.js', function (ok) {
      state.stage2dLoading = false;
      if (!ok) { showStageError(); return; }
      waitAvatar();
    });
  }

  function startStage() {
    if (state.renderMode !== '3d') {
      state.renderMode = '2d';
      markRenderClass('2d');
      loadStageScript('stage2d.js', function (ok) {
        if (!ok) { showStageError(); return; }
        waitAvatar();
      });
      return;
    }
    // 3D 모드: 시작 전에 크래시 플래그를 남깁니다(모델이 뜬 뒤 watch3dStage 가 해제).
    markRenderClass('3d');
    setCrashFlag3d();
    loadStageScript('vrm-bundle.js', function (ok1) {
      if (!ok1) { fallbackToSafe2d('3D 스크립트를 불러오지 못해 2D 가벼운 모드로 열었어요'); return; }
      loadStageScript('avatar.js', function (ok2) {
        if (!ok2) { fallbackToSafe2d('3D 스크립트를 불러오지 못해 2D 가벼운 모드로 열었어요'); return; }
        waitAvatar();
        var t0 = new Date().getTime();
        var iv = setInterval(function () {
          if (state.renderMode !== '3d') { clearInterval(iv); return; }
          if (state.avatarReady) { clearInterval(iv); return; }
          var D = window.__avatarDebug;
          var dead = !!(D && D.webgl === false);
          if (dead || (new Date().getTime() - t0) > 15000) {
            clearInterval(iv);
            fallbackToSafe2d();
          }
        }, 250);
      });
    });
  }

  /** 3D 모드가 실제로 준비됐는지 지켜보다가, 모델 로드가 끝나면 크래시 플래그를 해제합니다. */
  function watch3dStage() {
    if (state.crashWatchTimer) { clearInterval(state.crashWatchTimer); state.crashWatchTimer = 0; }
    if (state.renderMode !== '3d') return;
    var t0 = new Date().getTime();
    state.crashWatchTimer = setInterval(function () {
      if (state.renderMode !== '3d') { clearInterval(state.crashWatchTimer); state.crashWatchTimer = 0; return; }
      var D = window.__avatarDebug || {};
      if (D.modelError) {
        clearInterval(state.crashWatchTimer); state.crashWatchTimer = 0;
        fallbackToSafe2d('3D 아바타를 불러오지 못해 2D 가벼운 모드로 열었어요');
        return;
      }
      if (D.modelReady && (D.frames || 0) >= 3) {
        clearInterval(state.crashWatchTimer); state.crashWatchTimer = 0;
        clearCrashFlag3d(); // 3D 로드 완료 — 이제 크래시 플래그를 지웁니다.
        return;
      }
      if (new Date().getTime() - t0 > 120000) {
        // 너무 오래 걸리면 플래그를 남겨 두어 다음 새로고침 때 2D로 안전하게 돌아오게 합니다.
        clearInterval(state.crashWatchTimer); state.crashWatchTimer = 0;
      }
    }, 300);
  }

  function onAvatarReady() {
    if (state.avatarReady) return;
    state.avatarReady = true;
    var c = activeCharacter();
    avatarCall('setMode', [prefs.mode]);
    var startLow = state.urlLow !== null ? (state.urlLow === '1') : prefs.lowSpec;
    avatarCall('setLowSpec', [startLow]);
    avatarCall('setCharacter', [c.id, c.bg]);
    if (prefs.background) avatarCall('setBackground', [prefs.background]);
    avatarCall('setPose', ['idle']);
    if (state.renderMode === '3d') watch3dStage();
  }

  function waitAvatar() {
    if (avReady()) { onAvatarReady(); return; }
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (avReady()) { clearInterval(timer); onAvatarReady(); return; }
      if (tries > 600) clearInterval(timer);
    }, 100);
  }

  // ====================================================================== 시작
  function bindStaticHandlers() {
    on(ui.modeChip, 'click', openModeSheet);
    on(ui.topicChip, 'click', openLevelTopicSheet);
    on(ui.notesBtn, 'click', openNotes);
    on(ui.settingsBtn, 'click', openSettingsSheet);
    on(ui.clearBtn, 'click', clearConversation);
    on(ui.demoBtn, 'click', runDemo);
    on(ui.sendBtn, 'click', sendTyped);
    on(ui.callBtn, 'click', onCallTap);
    on(ui.inputBox, 'keydown', function (e) {
      var key = e.key || e.keyCode;
      if ((key === 'Enter' || key === 13) && !e.isComposing) {
        e.preventDefault();
        sendTyped();
      }
    });
    on(ui.notesCloseBtn, 'click', closeNotes);
    on(ui.notesAddBtn, 'click', openAddNoteSheet);
    on(ui.notesSearch, 'input', function () {
      state.notesQuery = ui.notesSearch.value || '';
      renderNotes();
    });
    on(ui.modalBackdrop, 'click', function (e) {
      if (e && e.target === ui.modalBackdrop) closeSheet();
    });
    on(document, 'keydown', function (e) {
      var key = e.key || e.keyCode;
      if (key === 'Escape' || key === 27) {
        if (modalState.open) closeSheet();
        else if (state.notesOpen) closeNotes();
      }
    });
    on(document, 'visibilitychange', function () {
      if (!document.hidden && state.live) AudioIO.resumeCtx();
    });
    on(window, 'pagehide', function () { try { stopCallInternal(); } catch (e) {} });
    on(window, 'beforeunload', function () { try { stopCallInternal(); } catch (e) {} });
  }

  function boot() {
    bindUi();
    if (consumeApiKeyHash()) {
      // 주소(#key=...)로 받은 키는 첫 방문 안내 대신 바로 저장하고 알려 줍니다.
      prefs.introShown = true;
      storage.set('introShown', '1');
      toast('🔑 API 키가 저장됐어요', 2800);
      status('🔑 API 키가 저장됐어요 — 📞 를 눌러 실시간 대화를 시작하세요', C.gold);
    }
    Speech.init();
    AudioIO.onPlaybackEnd = function () {
      if (state.live && state.live.state === 'LISTENING') setPose('listening');
    };
    buildCharacterRow();
    syncChips();
    syncNotesBadge();
    bindStaticHandlers();
    startStage();

    // 병음 표는 뒤에서 미리 읽어 둡니다(249KB).
    try { ZhPinyin.load(); } catch (e) {}

    if (state.crashRecovered) {
      // 3D 로딩 중 크래시가 남긴 플래그를 소비해 2D로 복귀한 경우 — 한 번만 알려 줍니다.
      storage.remove('crashNotice');
      setTimeout(function () {
        toast('🛡️ 3D 화면을 켜던 중 문제가 생겨 2D 가벼운 모드로 열었어요', 3600);
      }, 900);
      status('🛡️ 3D 로드 문제로 2D 가벼운 모드로 열었어요 — ⚙️ 설정에서 다시 시도할 수 있어요', C.warn);
    }

    if (!prefs.introShown) {
      prefs.introShown = true;
      storage.set('introShown', '1');
      setTimeout(function () { if (!modalState.open && !state.notesOpen) openIntroSheet(); }, 600);
    } else if (!prefs.apiKey) {
      status('⚙️ 설정에서 API 키를 넣거나 📱 폰에서 키 가져오기 · ✨ 데모로 체험해 보세요');
    }
  }

  // ====================================================================== 디버그·검증용 훅
  window.__tutorDebug = {
    version: VERSION,
    EchoGuard: EchoGuard,
    parseEvent: parseEvent,
    buildSystemInstruction: function () { return buildSystemInstruction(prefs.mode, prefs.level, prefs.topic, activeCharacter(), '', currentProfile()); },
    prefs: function () {
      var p = currentProfile();
      return {
        hasApiKey: !!prefs.apiKey, apiKeyLen: (prefs.apiKey || '').length, model: prefs.model, mode: prefs.mode,
        level: prefs.level, topic: prefs.topic, character: prefs.character, background: prefs.background,
        echoBlock: prefs.echoBlock, lowSpec: prefs.lowSpec, profile: p, urlLow: state.urlLow,
        renderMode: state.renderMode, renderModeReason: state.renderModeReason,
        renderModeSaved: storage.get('renderMode') || '', crashRecovered: !!state.crashRecovered,
        crashFlag: storage.get('crashFlag3d') === '1', fridgeLike: !!(MODE_INFO && MODE_INFO.fridgeLike)
      };
    },
    state: function () {
      return {
        avatarReady: state.avatarReady, live: !!state.live, liveState: state.live ? state.live.state : '',
        callToken: state.callToken, callCharacter: state.callCharacter ? state.callCharacter.id : '',
        callMode: state.callMode, callStartedAt: state.callStartedAt, demoPlaying: state.demoPlaying,
        busy: state.busy, notesOpen: state.notesOpen, notesFilter: state.notesFilter,
        pendingModeSwitch: state.pendingModeSwitch, modalOpen: modalState.open,
        renderMode: state.renderMode, stageFallback: !!state.stageFallback
      };
    },
    session: function () {
      var s = state.live;
      if (!s) return null;
      return {
        state: s.state, prompt: s.prompt, resumeHandle: s.resumeHandle, attempt: s.attempt,
        reconnecting: s.reconnecting, setupDone: s.setupDone, wsState: s.ws ? s.ws.readyState : -1,
        stats: s.stats, echoReset: s.echo.reset
      };
    },
    audio: function () { return AudioIO.debugState(); },
    micStartOnly: function () { AudioIO.ensureCtx(); AudioIO.micStart(function () {}, function (msg) { window.__lastMicError = msg; }); },
    micStopOnly: function () { AudioIO.micStop(); },
    feedAudioB64: function (b64) { AudioIO.playerEnqueueBytes(b64ToBytes(b64)); },
    audioTurnComplete: function () { AudioIO.playerTurnComplete(); },
    flushAudio: function () { AudioIO.playerFlush(); },
    notes: function () { return Notes.list.slice(0); },
    zhPinyin: function (t) { return ZhPinyin.toPinyin(t); },
    zhLoaded: function () { return !!ZhPinyin.chars; },
    setPrefs: function (k, v) {
      if (k === 'echoBlock') { prefs.echoBlock = !!v; storage.set('echoBlock', v ? '1' : '0'); }
      if (k === 'lowSpec') { prefs.lowSpec = !!v; storage.set('lowSpec', v ? '1' : '0'); }
      if (k === 'renderMode') { storage.set('renderMode', v === '3d' ? '3d' : '2d'); }
      if (k === 'apiKey') { prefs.apiKey = String(v); storage.set('apiKey', String(v)); }
      if (k === 'mode') { prefs.mode = v; storage.set('mode', v); syncChips(); avatarCall('setMode', [v]); }
    },
    rerender: function () { renderNotes(); syncChips(); },
    keyRelay: {
      channelFor: function (code) { return relayChannelFor(String(code)); },
      randomCode6: function () { return randomCode6(); },
      sha256Hex: function (s) { return sha256Hex(String(s)); },
      hasSubtle: function () { return hasSubtle(); },
      encryptEnvelope: function (code, plain) { return encryptKeyEnvelope(String(code), String(plain)); },
      encryptEnvelopeJs: function (code, plain) { return jsEncryptEnvelope(String(code), String(plain)); },
      decryptEnvelope: function (code, text) { return decryptKeyEnvelope(String(code), String(text)); },
      fetchRaw: function (method, channel, body, timeoutMs) { return relayFetch(method, channel, body == null ? null : String(body), timeoutMs || 20000); },
      setGetTimeout: function (ms) { KEY_RELAY.getTimeoutMs = ms; },
      openImportSheet: function () { openImportKeySheet(); },
      openSendSheet: function (k) { openSendKeySheet(k); }
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, false);
  } else {
    boot();
  }
})();
