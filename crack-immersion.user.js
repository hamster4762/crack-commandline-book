// ==UserScript==
// @name         크랙 몰입모드
// @namespace    crack-commandline
// @icon         https://github.com/hamster4762/crack-commandline-book/raw/refs/heads/main/images/crack-commandline.svg
// @version      3.0.0.0
// @description  PC·모바일 지원. !몰입모드로 화면과 대사 테마를 설정하고 F9로 몰입모드를 전환합니다.  (version 관리방식: 데이터구조버전.크랙UI변경.기능추가및수정.버그수정)
// @match        https://crack.wrtn.ai/*
// @run-at       document-start
// @noframes
// @require      https://github.com/hamster4762/crack-commandline-book/raw/refs/heads/main/scripts/crack-commandline-core.js
// @resource     ccCommon https://github.com/hamster4762/crack-commandline-book/raw/refs/heads/main/scripts/crack-commandline-common.css
// @grant        unsafeWindow
// @grant        GM_getResourceText
// @grant        GM_xmlhttpRequest
// @connect      identitytoolkit.googleapis.com
// @connect      securetoken.googleapis.com
// @connect      firebaseio.com
// @connect      firebasedatabase.app
// @connect      api.github.com
// @connect      github.com
// @connect      objects.githubusercontent.com
// @connect      release-assets.githubusercontent.com
// @updateURL    https://raw.githubusercontent.com/hamster4762/crack-commandline-book/refs/heads/main/crack-immersion.user.js
// @downloadURL  https://raw.githubusercontent.com/hamster4762/crack-commandline-book/refs/heads/main/crack-immersion.user.js
// ==/UserScript==

/*
 * 영구 데이터 (core 저장소 crack-immersion, Local·Firebase 공통)
 * ├─ meta
 * │  └─ version: 3
 * └─ v3
 *    ├─ config
 *    │  ├─ hideLeft, hideTop, closeRight, autoGrow, showSlider: boolean
 *    │  ├─ fontSize: number                 // 80~200, 10 단위
 *    │  ├─ fontId: string | null            // fonts[].id, null = 기본 폰트
 *    │  ├─ autoPronunciation: boolean
 *    │  ├─ pronunciationLanguage: 'auto' | 'ja' | 'zh' | 'yue' | 'en' | 'ro' | 'bg' | 'de'
 *    │  ├─ englishPronunciation: 'exclude' | 'mixed' | 'all'  // 자동 감지에서 영어 구간 처리
 *    │  ├─ patterns: [{ id, template }]     // 사용자 대사 형식, 최대 100개. ``` 로 감싼 형식은 코드 블록 안에서 줄마다 인식
 *    │  ├─ themeLinks
 *    │  │  └─ {작품 ID}: { name, slider, dialogues: [{ patternId, theme }] }
 *    │  │     // slider·theme = themes[][0] (기본 'simple'), dialogues 최대 3개, patternId = presets[].id | patterns[].id
 *    │  └─ fonts: [{ id, name, source }]    // source = 웹폰트 CSS
 *    ├─ portraits
 *    │  ├─ revision: number                 // 이미지 캐시 기준값
 *    │  └─ items: [{ name, data }]          // data = 이미지 data URL
 *    └─ bookmarks
 *       └─ {채팅방 ID}: { title, items: [{ turn, name }] }
 */

/* 공유 core가 먼저 실행된 스크립트의 권한을 사용하므로 Firebase 권한도 동일하게 선언한다. */
(() => {
  'use strict';

  const page = unsafeWindow;
  const doc = document;
  let suspended = false;
  const EDITOR = '.__chat_input_textarea[contenteditable="true"],textarea.__chat_input_textarea';
  const MESSAGE_ROOT = '[data-message-group-id] .wrtn-markdown';
  // 생성 중인 답변은 메시지 ID가 없는 임시 영역에 그려지고, 완료되면 정식 메시지로 교체된다.
  const STREAM_ROOT = 'main .flex-col-reverse > :not([data-message-group-id]) .wrtn-markdown';
  const API_ORIGIN = 'https://crack-api.wrtn.ai';
  const own = node => node?.nodeType === 1 && (node.matches('[data-cc-focus-owned]') || !!node.closest('[data-cc-focus-owned]'));

  const make = (tag, className, text) => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };

  const presets = [
    {
      id: 'preset-name',
      name: '이름 + 대사',
      hint: '**이름 |** "대사"',
      sample: '**루엔 |** "별이 사라져도, 이 길의 끝에서 기다리겠습니다."',
      regex: '^\\*\\*(?<name>[^|｜*]+)\\s*[|｜]\\*\\*\\s*["“](?<speech>[^"”\\n]+)["”]$'
    },
    {
      id: 'preset-translation',
      name: '외국어 대사 + 번역',
      hint: '**이름 |** "대사"\n(한국어 번역)',
      sample: '**Aerin |** "Even the longest night gives way to dawn."\n(가장 긴 밤도 결국 새벽에게 길을 내어주지요.)',
      regex: '^\\*\\*(?<name>[^|｜*]+)\\s*[|｜]\\*\\*\\s*["“](?<speech>[^"”]+)["”]\\s*\\((?<translation>[^)]+)\\)$'
    },
    {
      id: 'preset-decorated',
      name: '장식 이름 + 번역명',
      hint: '⧙ **이름** *번역명* ⧙\n❝ 대사 *번역* ❞',
      sample: '⧙ **Aerin** *에린* ⧙\n❝ Follow the silver light. *은빛을 따라오세요.* ❞',
      regex: '^⧙\\s*\\*\\*(?<name>[^*]+)\\*\\*\\s*\\*(?<translatedName>[^*]+)\\*\\s*⧙\\s*❝\\s*(?<speech>[^*]+?)\\s*\\*(?<translation>[^*]+)\\*\\s*❞$'
    },
    {
      id: 'preset-pronunciation',
      name: '원문 + 발음 + 번역',
      hint: '⧙ 이름 번역명 ⧙\n"원문 / 한글 발음 / 번역"',
      sample: '⧙ Aerin 에린 ⧙\n" Lux inter tenebras.\n룩스 인테르 테네브라스.\n어둠 속에서도 빛은 남아 있습니다. "',
      regex: '^⧙\\s*(?<name>\\S+)\\s+(?<translatedName>[^⧙]+?)\\s*⧙\\s*"\\s*(?<speech>[^\\n]+)\\n(?<pronunciation>[^\\n]+)\\n(?<translation>[^"\\n]+?)\\s*"$'
    },
    {
      // 코드 블록 안에서 줄마다 인식하므로 사용자 형식과 같은 template로 둔다.
      id: 'preset-code-name',
      name: '코드 블록 · 이름: 대사',
      hint: '\x60\x60\x60\n이름: 대사\n\x60\x60\x60',
      template: '\x60\x60\x60\n{name}: {speech}\n\x60\x60\x60'
    }
  ];

  const themes = [
    ['simple', '심플', 'Aa'],
    ['initial', '이니셜', 'A'],
    ['log', '기록형', '>'],
    ['quote', '인용선', '│'],
    ['brackets', '낫표', '「」'],
    ['game', '게임 말풍선', '···'],
    ['sf', 'SF 통신', '⌁'],
    ['glass', '글라스', '◌'],
    ['ashen', '고딕 금장', '◆'],
    ['neon', '네온 태그', '//'],
    ['menhera', '분홍 하트', '♡'],
    ['grave', '고딕 초상', '⚜'],
    ['telegram', '황동 액자', '✉'],
    ['aurora', '은빛 방패', '✦'],
    ['peach', '파스텔 구름', '☁'],
    ['kowloon', '붉은 벽지', '❦'],
    ['chuhan', '비단 매화', '❀'],
    ['imessage', 'iMessage', '◖'],
    ['kakao', '카카오톡', 'TALK'],
    ['discord', '디스코드', '◉'],
    ['gamechat', '게임 채팅', '◆']
  ];
  // 메신저 계열은 빈 줄·공백만 사이에 둔 대사를 한 창으로 잇고, 같은 화자가 이어지면 이름을 생략한다.
  const MESSENGER_THEMES = ['imessage', 'kakao', 'discord', 'gamechat'];
  const MAX_STORY_DIALOGUES = 3;

  // 영구 저장 구조 버전. 데이터는 'v' + 버전 경로 아래에 두고 버전은 meta/version에 기록한다.
  const DATA_VERSION = 3;
  const CONFIG_PATH = 'v3/config';
  const PORTRAITS_PATH = 'v3/portraits';
  const BOOKMARKS_PATH = 'v3/bookmarks';

  // 화면 설정, 작품별 테마, 대사 패턴, 폰트를 저장한다. 키 배정은 이 스크립트에서 다루지 않는다.
  // patterns·fonts의 id는 randomUUID, 기본 패턴의 id는 presets[].id라 서로 겹치지 않는다.
  // themeLinks는 작품 ID별 슬라이더 테마와 대사 패턴(패턴마다 테마)이며, 연결이 없는 작품은 대사 패턴을 적용하지 않는다.
  function defaultSettings() {
    return {
      hideLeft: true,
      hideTop: true,
      closeRight: true,
      autoGrow: true,
      showSlider: true,
      fontSize: 100,
      fontId: null,
      autoPronunciation: false,
      pronunciationLanguage: 'auto',
      englishPronunciation: 'exclude',
      patterns: [],
      themeLinks: {},
      fonts: []
    };
  }
  const MAX_CUSTOM_TEMPLATES = 100;
  const newId = () => page.crypto.randomUUID();
  // 줄바꿈과 앞뒤 공백을 맞춰 같은 대사 형식을 하나로 취급한다.
  const cleanTemplate = template => String(template).replace(/\r\n?/g, '\n').trim();
  function isValidTemplate(template) {
    try { templateToRegex(template); return true; } catch { return false; }
  }
  // 저장값 중 이 스크립트가 사용하는 유효한 설정만 받아들인다.
  function normalizeSettings(value) {
    const next = defaultSettings();
    if (!value || typeof value !== 'object') return next;
    for (const key of ['hideLeft', 'hideTop', 'closeRight', 'autoGrow', 'showSlider', 'autoPronunciation']) {
      if (typeof value[key] === 'boolean') next[key] = value[key];
    }
    if (Number.isInteger(value.fontSize) && value.fontSize >= 80 && value.fontSize <= 200 && value.fontSize % 10 === 0) next.fontSize = value.fontSize;
    if (['auto', 'ja', 'zh', 'yue', 'en', 'ro', 'bg', 'de'].includes(value.pronunciationLanguage)) next.pronunciationLanguage = value.pronunciationLanguage;
    if (['exclude', 'mixed', 'all'].includes(value.englishPronunciation)) next.englishPronunciation = value.englishPronunciation;
    const ids = new Set(presets.map(preset => preset.id)), templates = new Set();
    for (const item of Array.isArray(value.patterns) ? value.patterns : []) {
      const template = typeof item?.template === 'string' ? cleanTemplate(item.template) : '';
      if (next.patterns.length >= MAX_CUSTOM_TEMPLATES || typeof item?.id !== 'string' || !item.id || ids.has(item.id) ||
        templates.has(template) || !isValidTemplate(template)) continue;
      ids.add(item.id);
      templates.add(template);
      next.patterns.push({ id: item.id, template });
    }
    const isTheme = id => themes.some(([theme]) => theme === id);
    const links = value.themeLinks && typeof value.themeLinks === 'object' ? value.themeLinks : {};
    for (const [story, link] of Object.entries(links)) {
      const slider = isTheme(link?.slider) ? link.slider : 'simple', dialogues = [];
      for (const item of Array.isArray(link?.dialogues) ? link.dialogues : []) {
        if (dialogues.length < MAX_STORY_DIALOGUES && ids.has(item?.patternId) && isTheme(item.theme) &&
          !dialogues.some(other => other.patternId === item.patternId)) dialogues.push({ patternId: item.patternId, theme: item.theme });
      }
      if (slider === 'simple' && !dialogues.length) continue;
      next.themeLinks[story] = { name: typeof link.name === 'string' && link.name.trim() ? link.name.trim() : story, slider, dialogues };
    }
    for (const font of Array.isArray(value.fonts) ? value.fonts : []) {
      const name = typeof font?.name === 'string' ? font.name.trim() : '';
      const source = typeof font?.source === 'string' ? font.source.trim() : '';
      if (typeof font?.id === 'string' && font.id && name && source && !next.fonts.some(item => item.id === font.id)) next.fonts.push({ id: font.id, name, source });
    }
    if (next.fonts.some(font => font.id === value.fontId)) next.fontId = value.fontId;
    return next;
  }

  // 기본 패턴은 regex(코드 블록 형식은 template), 사용자 패턴은 template을 가진다.
  function findPattern(config, id) {
    return presets.find(preset => preset.id === id) || config.patterns.find(pattern => pattern.id === id) || null;
  }

  // ``` 로 감싼 사용자 형식은 코드 블록 안의 한 줄 형식을 돌려준다.
  function codeTemplate(template) {
    return /^\x60\x60\x60[^\n]*\n([\s\S]+)\n\x60\x60\x60$/.exec(template || '')?.[1] ?? null;
  }

  // 현재 작품의 슬라이더 테마.
  function sliderTheme(config) {
    return config.themeLinks[storyId]?.slider || 'simple';
  }

  // 현재 작품에 연결된 대사 패턴과 테마. 코드 블록 형식은 code에 블록 안 형식을 둔다.
  function storyDialogues(config) {
    return (config.themeLinks[storyId]?.dialogues || []).map(link => {
      const pattern = findPattern(config, link.patternId);
      return { pattern, theme: link.theme, code: codeTemplate(pattern.template) };
    });
  }

  // 선택한 폰트의 웹폰트 CSS. 선택하지 않았으면 빈 문자열이다.
  function fontSource(config) {
    return config.fonts.find(font => font.id === config.fontId)?.source || '';
  }

  // 고정 기호는 이스케이프하고 대사 항목만 이름 있는 정규식 그룹으로 바꾼다.
  function templateToRegex(template) {
    const fields = new Set();
    const source = template.replace(/\r\n?/g, '\n').split(/(\{[a-zA-Z]+\})/).map(part => {
      const token = /^\{([a-zA-Z]+)\}$/.exec(part);
      // 줄바꿈 뒤의 들여쓰기와 인용 기호(>)는 있든 없든 같은 대사로 인식한다.
      if (!token) return part.split('\n').map((line, index) => (index ? line.replace(/^[ \t]*(?:>[ \t]*)?/, '') : line)
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\n(?:[ \\t]*>)?[ \\t]*');
      const field = token[1];
      if (!['name', 'translatedName', 'speech', 'translation', 'pronunciation'].includes(field)) {
        throw new Error('지원하지 않는 항목입니다: {' + field + '}');
      }
      if (fields.has(field)) throw new Error('같은 항목은 한 번만 사용해주세요: {' + field + '}');
      fields.add(field);
      return '(?<' + field + '>[^\\n]+?)';
    }).join('');
    if (!fields.has('speech')) throw new Error('대사 형식에 {speech}를 넣어주세요.');
    if (source.length + 2 > 4096) throw new Error('대사 형식이 너무 깁니다. 내용을 줄여주세요.');
    return '^' + source + '$';
  }
  // 대사를 인식할 때마다 다시 변환하지 않도록 형식별 변환 결과를 보관한다.
  const customRegexCache = new Map();
  function customRegex(template) {
    if (!customRegexCache.has(template)) customRegexCache.set(template, templateToRegex(template));
    return customRegexCache.get(template);
  }
  // 화자 이름을 이미지 검색에 사용할 형태로 정리한다.
  function normalizeName(name) {
    return String(name || '').replace(/\*\*/g, '').trim().normalize('NFKC').replace(/\s+/g, ' ');
  }
  let settings = defaultSettings();
  let portraits = new Map();
  let persistedPortraits = new Map();
  let draft = null;
  let draftPortraits = null;
  let imageEditReady = false;
  const themeFonts = new Map();
  let database;
  let databasePromise;
  let storageError = null;
  let storageReady = Promise.resolve();
  let storageLoading = false;
  let book;
  let portraitRevision = null;
  let alwaysOn = false;
  const bookmarkRooms = new Map();
  let draftBookmarks = null;
  const chatTitles = new Map();
  // 작품 ID → 작품명. 페이지가 조회한 작품 응답에서만 채운다.
  const storyNames = new Map();
  let bookmarkSaving = false;
  let bookmarkRoom = '';
  let bookmarkRevision = 0;

  function bookmarkPath(id) {
    return BOOKMARKS_PATH + '/' + encodeURIComponent(id).replace(/\./g, '%2E');
  }

  function editableBookmarkRoom(id) {
    return draftBookmarks?.get(id) || bookmarkRooms.get(id);
  }

  function roomTitle(id) {
    const savedTitle = editableBookmarkRoom(id)?.title;
    if (savedTitle) return savedTitle;
    if (chatTitles.has(id)) return chatTitles.get(id);
    const link = [...doc.querySelectorAll('a[href*="/episodes/"]')].find(node => {
      try { return new page.URL(node.href).pathname.match(/\/episodes\/([^/]+)/)?.[1] === id; }
      catch { return false; }
    });
    const title = (link?.querySelector('h1,h2,h3')?.textContent || link?.textContent)?.trim();
    if (title) chatTitles.set(id, title);
    return chatTitles.get(id) || id;
  }

  // 페이지가 실제로 조회한 작품 응답에서 작품명만 보관한다.
  function observeStoryName(url, value) {
    const id = /^\/crack-api\/stories\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    const name = value?.data?.name;
    if (id && typeof name === 'string' && name.trim()) storyNames.set(id, name.trim());
  }

  // 페이지가 실제로 조회한 채팅방 응답에서 이름만 보관한다. 별도 API를 추측해 요청하지 않는다.
  function observeChatTitles(url, value) {
    if (!url || !/^\/crack-gen\/v\d+\/chats(?:\/|$)/.test(url.pathname)) return;
    const detailId = /^\/crack-gen\/v\d+\/chats\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    const data = value?.data;
    const records = Array.isArray(data) ? data : data?.chats || (detailId ? [data?.chat || data] : []);
    if (!Array.isArray(records)) return;
    for (const item of records) {
      const id = item?._id || item?.id || detailId;
      const title = item?.title || item?.name;
      if (typeof id === 'string' && typeof title === 'string' && title.trim()) chatTitles.set(id, title.trim());
    }
    if (ui && !bookmarkRoom) renderBookmarkRooms();
  }

  // 설정창에서는 편집 사본에 반영하고, 슬라이더의 등록 버튼은 해당 방만 저장한다.
  async function changeBookmarks(id, change) {
    if (bookmarkSaving || saving) throw new Error('저장 중입니다. 잠시 뒤 다시 시도해주세요.');
    if (draftBookmarks) {
      const items = change(editableBookmarkRoom(id)?.items || []);
      draftBookmarks.set(id, { title: roomTitle(id), items, stored: !!items.length });
      refreshBookmarks();
      return;
    }
    bookmarkSaving = true;
    try {
      await storageReady;
      const revision = bookmarkRevision;
      const items = change(bookmarkRooms.get(id)?.items || []);
      const title = roomTitle(id);
      await book.save(items.length ? { title, items } : null, bookmarkPath(id));
      if (revision === bookmarkRevision) {
        bookmarkRooms.set(id, { title, items, stored: !!items.length });
        closeBookmarkPopover();
        refreshBookmarks();
      }
    } finally {
      bookmarkSaving = false;
    }
  }

  const bookmarkIcons = {
    edit: '<path d="m4 12 9-9 3 3-9 9-4 1Z M11 5l3 3"/>',
    remove: '<path d="M3 5h12M7 5V3h4v2M5 5l1 11h6l1-11M8 8v5M10 8v5"/>',
    save: '<path d="m3 9 4 4 8-9"/>',
    cancel: '<path d="m4 4 10 10M14 4 4 14"/>',
    select: '<rect x="3" y="3" width="12" height="12" rx="2"/><path d="m6 9 2 2 4-4"/>',
    all: '<path d="M3 6V3h3M12 3h3v3M15 12v3h-3M6 15H3v-3m3-3 2 2 4-4"/>',
    link: '<path d="M7.5 10.5a3 3 0 0 0 4.2 0l2.4-2.4a3 3 0 0 0-4.2-4.2l-.9.9M10.5 7.5a3 3 0 0 0-4.2 0l-2.4 2.4a3 3 0 0 0 4.2 4.2l.9-.9"/>'
  };

  function bookmarkIcon(icon, label, action) {
    const button = make('button', 'bookmark-icon');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = '<svg viewBox="0 0 18 18" aria-hidden="true">' + bookmarkIcons[icon] + '</svg>';
    button.addEventListener('click', action);
    return button;
  }

  function renderBookmarkRoomTitle(container, id) {
    container.replaceChildren();
    const title = make('span', 'bookmark-name', roomTitle(id));
    title.title = title.textContent;
    container.append(title, bookmarkIcon('edit', '채팅방명 수정', () => {
      if (!draftBookmarks || saving) return;
      const original = draftBookmarks.get(id);
      const input = make('input', 'text-input');
      input.value = title.textContent;
      input.required = true;
      input.setAttribute('aria-label', '채팅방명');
      input.addEventListener('input', () => {
        const value = input.value.trim();
        if (!value || !draftBookmarks || saving) return;
        const room = editableBookmarkRoom(id);
        draftBookmarks.set(id, { ...room, title: value, items: room?.items || [], stored: true });
      });
      input.addEventListener('blur', () => {
        if (!input.value.trim()) return;
        renderBookmarkRoomTitle(container, id);
      });
      input.addEventListener('keydown', event => {
        if (event.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (original) draftBookmarks.set(id, original);
          else draftBookmarks.delete(id);
          renderBookmarkRoomTitle(container, id);
        }
      });
      container.replaceChildren(input);
      input.focus();
      input.select();
    }));
  }

  function renderBookmarkList(container, id) {
    container.replaceChildren();
    const room = editableBookmarkRoom(id);
    const items = [...(room?.items || [])].sort((a, b) => a.turn - b.turn);
    const tools = make('div', 'bookmark-tools');
    if (id && id === chatId && container === $('bookmark-list')) {
      const title = make('div', 'bookmark-room-title');
      renderBookmarkRoomTitle(title, id);
      tools.append(title);
    }
    container.append(tools);
    if (!items.length) {
      container.append(make('p', 'bookmark-empty', !id ? '채팅방에서 사용할 수 있습니다.' : !room ? '북마크 불러오는 중…' : '등록된 북마크가 없습니다.'));
      return;
    }
    const selected = new Set();
    const toggle = bookmarkIcon('select', '일괄 선택', () => {
      container.classList.add('is-selecting');
      toggle.hidden = true;
      select.hidden = remove.hidden = cancelSelection.hidden = false;
    });
    const cancelSelection = bookmarkIcon('cancel', '일괄 선택 취소', () => {
      container.classList.remove('is-selecting');
      toggle.hidden = false;
      select.hidden = remove.hidden = cancelSelection.hidden = true;
      selected.clear();
      checkboxes.forEach(({ checkbox }) => { checkbox.checked = false; });
      updateSelection();
    });
    const select = bookmarkIcon('all', '전체 선택', () => {
      const all = selected.size !== items.length;
      selected.clear();
      checkboxes.forEach(({ checkbox, turn }) => {
        checkbox.checked = all;
        if (all) selected.add(turn);
      });
      updateSelection();
    });
    const remove = bookmarkIcon('remove', '선택 삭제', () => {
      changeBookmarks(id, values => values.filter(item => !selected.has(item.turn))).catch(showError);
    });
    remove.disabled = true;
    select.hidden = remove.hidden = cancelSelection.hidden = true;
    container.classList.remove('is-selecting');
    tools.append(toggle, select, remove, cancelSelection);
    const checkboxes = [];
    const updateSelection = () => {
      const label = selected.size === items.length ? '전체 선택 해제' : '전체 선택';
      select.title = label;
      select.setAttribute('aria-label', label);
      select.setAttribute('aria-pressed', String(selected.size === items.length));
      remove.disabled = !selected.size;
    };
    for (const item of items) {
      const row = make('div', 'bookmark-row');
      const checkbox = make('input');
      checkbox.type = 'checkbox';
      checkbox.setAttribute('aria-label', item.turn + '턴 ' + item.name + ' 선택');
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.add(item.turn);
        else selected.delete(item.turn);
        updateSelection();
      });
      checkboxes.push({ checkbox, turn: item.turn });
      const name = make('span', 'bookmark-name', item.name);
      name.title = item.name;
      const edit = bookmarkIcon('edit', '이름 편집', () => {
        const input = make('input', 'text-input');
        input.value = item.name;
        input.maxLength = 120;
        input.required = true;
        input.setAttribute('aria-label', '북마크 이름');
        input.addEventListener('input', () => {
          const value = input.value.trim();
          if (!value || !draftBookmarks || saving) return;
          const room = editableBookmarkRoom(id);
          draftBookmarks.set(id, { ...room, items: room.items.map(entry => entry.turn === item.turn ? { turn: entry.turn, name: value } : entry) });
        });
        const save = () => {
          const value = input.value.trim();
          if (!value) { input.focus(); return; }
          changeBookmarks(id, values => values.map(entry => entry.turn === item.turn ? { turn: entry.turn, name: value } : entry)).catch(showError);
        };
        const done = bookmarkIcon('save', '이름 저장', save);
        const cancel = bookmarkIcon('cancel', '이름 수정 취소', () => {
          changeBookmarks(id, values => values.map(entry => entry.turn === item.turn ? { turn: entry.turn, name: item.name } : entry)).catch(showError);
        });
        input.addEventListener('keydown', event => {
          if (event.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); save(); }
          if (event.key === 'Escape') { event.preventDefault(); cancel.click(); }
        });
        name.replaceWith(input);
        edit.replaceWith(done);
        deletion.replaceWith(cancel);
        input.focus();
        input.select();
      });
      const deletion = bookmarkIcon('remove', '북마크 삭제', () => {
        changeBookmarks(id, values => values.filter(entry => entry.turn !== item.turn)).catch(showError);
      });
      row.append(checkbox, make('span', 'bookmark-turn', item.turn + '턴'), name, edit, deletion);
      container.append(row);
    }
  }

  function renderBookmarkRooms() {
    if (!$('bookmark-browser') || $('bookmark-browser').hidden) return;
    const container = $('bookmark-browser-list');
    const room = editableBookmarkRoom(bookmarkRoom);
    if (bookmarkRoom && !room?.stored) bookmarkRoom = '';
    $('bookmark-back').hidden = !bookmarkRoom;
    if (bookmarkRoom) renderBookmarkRoomTitle($('bookmark-browser-title'), bookmarkRoom);
    else $('bookmark-browser-title').textContent = '다른 채팅방 북마크';
    if (bookmarkRoom) { renderBookmarkList(container, bookmarkRoom); return; }
    container.replaceChildren();
    for (const [id, value] of new Map([...bookmarkRooms, ...(draftBookmarks || [])])) {
      if (id === chatId || !value.stored) continue;
      const row = make('div', 'bookmark-room-row');
      const open = make('button', 'bookmark-room-open');
      open.append(make('span', '', roomTitle(id)), make('small', '', value.items.length + '개'));
      open.title = id;
      open.addEventListener('click', () => {
        bookmarkRoom = id;
        renderBookmarkRooms();
      });
      row.append(open, bookmarkIcon('remove', '채팅방 북마크 전체 삭제', () => {
        changeBookmarks(id, () => []).catch(showError);
      }));
      container.append(row);
    }
    if (!container.childElementCount) container.append(make('p', 'bookmark-empty', '다른 채팅방에 등록된 북마크가 없습니다.'));
  }

  async function openBookmarkRooms() {
    bookmarkRoom = '';
    $('bookmark-browser').hidden = false;
    try {
      const revision = bookmarkRevision;
      const values = await book.load(BOOKMARKS_PATH);
      if (revision !== bookmarkRevision) return;
      bookmarkRooms.clear();
      for (const [key, value] of Object.entries(values || {})) {
        bookmarkRooms.set(decodeURIComponent(key), { title: value?.title || '', items: Array.isArray(value?.items) ? value.items : [], stored: true });
      }
      if (chatId && !bookmarkRooms.has(chatId)) bookmarkRooms.set(chatId, { title: '', items: [], stored: false });
      renderBookmarkRooms();
    } catch (error) { showError(error); }
  }

  let bookmarkDisplayRevision = 0;
  function refreshBookmarks() {
    bookmarkDisplayRevision += 1;
    if ($('bookmark-list')) renderBookmarkList($('bookmark-list'), chatId);
    renderBookmarkRooms();
    updateChronicle();
  }

  // 기존 전용 저장소는 이미지 캐시와 기기 전용 토글에 사용한다.
  function openCache() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      const request = page.indexedDB.open('crack-immersion-local', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('settings');
        request.result.createObjectStore('portraits', { keyPath: 'name' });
      };
      request.onerror = () => { databasePromise = null; reject(request.error); };
      request.onsuccess = () => {
        database = request.result;
        database.onversionchange = () => { database.close(); databasePromise = null; };
        resolve(database);
      };
    });
    return databasePromise;
  }

  async function readCache() {
    await openCache();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['settings', 'portraits']);
      const config = transaction.objectStore('settings').get('current');
      const local = transaction.objectStore('settings').get('alwaysOn');
      const images = transaction.objectStore('portraits').getAll();
      transaction.oncomplete = () => resolve({ config: config.result, images: images.result, alwaysOn: local.result === true });
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => {};
    });
  }

  // meta/version이 없으면 v1, 2면 v2 데이터를 v3으로 옮긴다. 더 높은 버전이면 읽거나 저장하지 않는다.
  async function prepareStorage() {
    const version = await book.load('meta/version');
    if (version === DATA_VERSION) return;
    if (version !== null && version !== 2) {
      throw new Error(Number(version) > DATA_VERSION
        ? '최신 버전의 몰입모드로 저장된 데이터입니다. 스크립트를 업데이트해주세요.'
        : '저장 데이터의 버전(' + version + ')을 확인할 수 없습니다.');
    }
    // 최상위 전체를 한 번에 교체해 이전 버전 경로가 남지 않게 한다.
    const value = await book.load() || {};
    await book.save(version === 2 ? migrateV2(value) : await migrateV1(value));
  }

  // v2: 대사 테마(theme) 하나를 모든 작품에 쓰고 작품마다 패턴 하나(patternLinks)를 연결했다.
  // 연결된 작품만 그 테마를 슬라이더와 패턴에 옮긴다. 미설정 테마('none')는 심플 테마로 옮긴다.
  function migrateV2(value) {
    const { theme, patternLinks, ...old } = value.v2?.config || {};
    const themeLinks = {};
    for (const [story, link] of Object.entries(patternLinks && typeof patternLinks === 'object' ? patternLinks : {})) {
      const next = theme === 'none' ? 'simple' : theme;
      themeLinks[story] = { name: link?.name, slider: next, dialogues: [{ patternId: link?.patternId, theme: next }] };
    }
    const v3 = { config: normalizeSettings({ ...old, themeLinks }) };
    if (value.v2?.portraits) v3.portraits = value.v2.portraits;
    if (value.v2?.bookmarks) v3.bookmarks = value.v2.bookmarks;
    return { meta: { version: DATA_VERSION }, v3 };
  }

  // v1: config(version 1)·images·updatedAt·bookmarks가 최상위에 있다. 공용 대사 패턴은 연결할 작품이 없어 옮기지 않는다.
  async function migrateV1(value) {
    const old = value.config || {};
    const config = normalizeSettings({ ...old, fontSize: old.themeFontSize });
    const templates = Array.isArray(old.customTemplates) ? old.customTemplates : [];
    config.patterns = normalizeSettings({ patterns: templates.map(template => ({ id: newId(), template })) }).patterns;
    const css = typeof old.themeFontCSS === 'string' ? old.themeFontCSS.trim() : '';
    if (css) {
      const family = await readFontFamily(css).catch(() => '');
      const name = family.split(',')[0].trim().replace(/^(['"])(.*)\1$/, '$2');
      config.fonts = [{ id: newId(), name: name || '기존 폰트', source: css }];
      config.fontId = config.fonts[0].id;
    }
    const v3 = { config };
    if (Array.isArray(value.images) && value.images.length) v3.portraits = { revision: value.updatedAt ?? Date.now(), items: value.images };
    if (value.bookmarks) v3.bookmarks = value.bookmarks;
    return { meta: { version: DATA_VERSION }, v3 };
  }

  // 채팅방 진입 시 config·북마크·이미지 버전을 함께 읽는다.
  async function loadSettings() {
    const room = chatId;
    await prepareStorage();
    const saved = await readCache();
    alwaysOn = saved.alwaysOn;
    persistedPortraits = new Map(saved.images.map(item => [normalizeName(item.name), item.blob]));
    const config = await book.load(CONFIG_PATH);
    const bookmark = await book.load(bookmarkPath(room));
    const revision = await book.load(PORTRAITS_PATH + '/revision');
    let images;
    if (saved.config?.updatedAt === revision && revision !== null) {
      images = new Map(persistedPortraits);
    } else {
      const items = await book.load(PORTRAITS_PATH + '/items');
      images = new Map((items || []).map(item => [normalizeName(item.name), portraitBlob(item.data)]));
    }
    try { await cacheSettings(images, revision); }
    catch (error) { toast('이미지 캐시를 갱신하지 못했습니다. ' + error.message); }
    portraitRevision = revision;
    settings = normalizeSettings(config);
    syncThemeFonts();
    portraits = images;
    bookmarkRooms.clear();
    bookmarkRooms.set(room, { title: bookmark?.title || '', items: Array.isArray(bookmark?.items) ? bookmark.items : [], stored: bookmark !== null });
    storageError = null;
  }

  function reloadChatSettings() {
    const generation = routeGeneration, wasImmersive = immersive;
    immersive = false;
    storageLoading = true;
    if (draft) closeSettings();
    updateImmersion();
    updateToggleButton();
    storageReady = storageReady.then(async () => {
      if (generation !== routeGeneration) return;
      await loadSettings();
      if (generation !== routeGeneration) return;
      storageLoading = false;
      immersive = alwaysOn || wasImmersive;
      syncPronunciationWorker();
      refreshBookmarks();
      highlightRevision += 1;
      restoreHighlights();
      updateImmersion();
      updateToggleButton();
      scheduleSync();
      releaseUnusedImages();
    }).catch(error => {
      if (generation !== routeGeneration) return;
      storageLoading = false;
      storageError = error;
      showError(error);
    });
  }

  function portraitBlob(data) {
    const [header, encoded] = data.split(',');
    const bytes = Uint8Array.from(page.atob(encoded), character => character.charCodeAt(0));
    return new page.Blob([bytes], { type: header.slice(5, header.indexOf(';')) });
  }

  async function imageRecords(images) {
    const records = [];
    for (const [name, blob] of images) {
      const data = await new Promise((resolve, reject) => {
        const reader = new page.FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      records.push({ name, data });
    }
    return records;
  }

  // 이미지와 그 버전만 캐싱한다. config는 캐시에 저장하지 않는다.
  async function cacheSettings(images, revision) {
    await openCache();
    const nextPortraits = new Map(images);
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['settings', 'portraits'], 'readwrite');
      transaction.objectStore('settings').put({ updatedAt: revision }, 'current');
      const store = transaction.objectStore('portraits');
      for (const name of persistedPortraits.keys()) if (!nextPortraits.has(name)) store.delete(name);
      for (const [name, blob] of nextPortraits) if (persistedPortraits.get(name) !== blob) store.put({ name, blob });
      transaction.oncomplete = () => {
        persistedPortraits = nextPortraits;
        resolve();
      };
      transaction.onerror = () => reject(new Error('설정 저장을 완료하지 못했습니다. 저장 공간을 확인해주세요.'));
      transaction.onabort = () => reject(new Error('설정 저장을 완료하지 못했습니다.'));
    });
  }

  async function saveAlwaysOn(value) {
    await openCache();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction('settings', 'readwrite');
      transaction.objectStore('settings').put(value, 'alwaysOn');
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => {};
    });
  }

  // 인증 헤더와 메시지 순서는 페이지 메모리에서만 사용한다.
  let authorization = '';
  const authWaiters = new Set();
  const nativeFetch = page.fetch.bind(page);
  const xhrRecords = new WeakMap();
  const xhrOpen = page.XMLHttpRequest.prototype.open;
  const xhrHeader = page.XMLHttpRequest.prototype.setRequestHeader;
  const xhrSend = page.XMLHttpRequest.prototype.send;

  // 크랙 API 요청만 관찰 대상으로 분류한다.
  function apiUrl(input) {
    try {
      const url = new page.URL(typeof input === 'string' ? input : input.url, page.location.href);
      return url.origin === API_ORIGIN ? url : null;
    } catch {
      return null;
    }
  }

  // 크랙 요청에서 인증 헤더를 관찰해 메모리에만 보관한다.
  function observeAuthorization(url, headers) {
    if (!url) return;
    const value = new page.Headers(headers).get('authorization');
    if (!value || !/^Bearer\s+\S+/i.test(value)) return;
    authorization = value;
    for (const resolve of authWaiters) resolve();
    authWaiters.clear();
  }

  // 메시지 요청의 채팅방을 구분한다.
  function messageRoute(url) {
    const match = url?.pathname.match(/^\/crack-gen\/v3\/chats\/([^/]+)\/messages(?:\/|$)/);
    return match?.[1] || null;
  }

  page.fetch = function (input, init) {
    const url = apiUrl(input);
    if (url) {
      observeAuthorization(url, init?.headers || (typeof input === 'object' ? input.headers : undefined));
    }
    return nativeFetch(input, init).then(response => {
      if (url && /^\/crack-gen\/v\d+\/chats(?:\/[^/]+)?\/?$/.test(url.pathname) && response.ok &&
          (init?.method || input?.method || 'GET').toUpperCase() === 'GET') {
        response.clone().json().then(value => observeChatTitles(url, value)).catch(() => {});
      }
      if (url && /^\/crack-api\/stories\/[^/]+\/?$/.test(url.pathname) && response.ok &&
          (init?.method || input?.method || 'GET').toUpperCase() === 'GET') {
        response.clone().json().then(value => observeStoryName(url, value)).catch(() => {});
      }
      if (messageRoute(url)) {
        scheduleSync();
        if ((init?.method || input?.method || 'GET').toUpperCase() === 'GET' && response.ok) {
          response.clone().json().then(value => ingestNative(url, value)).catch(() => {});
        } else if (['DELETE', 'PATCH', 'PUT'].includes((init?.method || '').toUpperCase())) invalidateIndex();
      }
      return response;
    });
  };

  page.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    xhrRecords.set(this, { method: String(method).toUpperCase(), url: apiUrl(String(url)), headers: {} });
    return xhrOpen.call(this, method, url, ...rest);
  };

  page.XMLHttpRequest.prototype.setRequestHeader = function (key, value) {
    const record = xhrRecords.get(this);
    if (record?.url && key.toLowerCase() === 'authorization') {
      record.headers.authorization = value;
      observeAuthorization(record.url, record.headers);
    }
    return xhrHeader.call(this, key, value);
  };

  page.XMLHttpRequest.prototype.send = function (...args) {
    const record = xhrRecords.get(this);
    if (record?.method === 'GET' && record.url && /^\/crack-gen\/v\d+\/chats(?:\/[^/]+)?\/?$/.test(record.url.pathname)) {
      this.addEventListener('load', () => {
        if (this.status < 200 || this.status >= 300) return;
        try { observeChatTitles(record.url, this.responseType === 'json' ? this.response : JSON.parse(this.responseText)); }
        catch { /* JSON 이외의 응답은 사용하지 않는다. */ }
      }, { once: true });
    }
    if (record?.method === 'GET' && record.url && /^\/crack-api\/stories\/[^/]+\/?$/.test(record.url.pathname)) {
      this.addEventListener('load', () => {
        if (this.status < 200 || this.status >= 300) return;
        try { observeStoryName(record.url, this.responseType === 'json' ? this.response : JSON.parse(this.responseText)); }
        catch { /* JSON 이외의 응답은 사용하지 않는다. */ }
      }, { once: true });
    }
    if (messageRoute(record?.url)) {
      this.addEventListener('load', () => {
        scheduleSync();
        if (this.status < 200 || this.status >= 300) return;
        if (record.method !== 'GET') {
          if (['DELETE', 'PATCH', 'PUT'].includes(record.method)) invalidateIndex();
          return;
        }
        try {
          ingestNative(record.url, this.responseType === 'json' ? this.response : JSON.parse(this.responseText));
        } catch { /* 스트림과 바이너리는 기록 목록이 아니다. */ }
      }, { once: true });
    }
    return xhrSend.apply(this, args);
  };

  // 크랙의 실제 인증 요청이 관찰될 때까지 기다린다.
  async function requireAuthorization() {
    if (authorization) return;
    await new Promise((resolve, reject) => {
      const done = () => {
        page.clearTimeout(timer);
        resolve();
      };
      const timer = page.setTimeout(() => {
        authWaiters.delete(done);
        reject(new Error('크랙 요청을 기다리고 있습니다. 메시지 검색을 한 번 열거나 페이지를 새로고침해주세요.'));
      }, 8000);
      authWaiters.add(done);
    });
  }

  // 크랙 기록을 GET으로 읽는다.
  async function readMessages(path, signal) {
    await requireAuthorization();
    const response = await nativeFetch(API_ORIGIN + '/crack-gen/v3/chats/' + encodeURIComponent(chatId) + '/messages' + path, {
      method: 'GET', headers: { authorization }, credentials: 'include', signal,
    });
    if (response.status === 401 || response.status === 403) throw new Error('크랙 인증을 갱신한 뒤 다시 시도해주세요.');
    if (!response.ok) throw new Error('기록을 불러오지 못했습니다. 잠시 뒤 다시 시도해주세요.');
    const value = await response.json();
    if (!value.data || !Array.isArray(value.data.messages)) throw new Error('크랙의 기록 응답 형식이 변경되었습니다.');
    return value.data;
  }

  let chatId = '';
  // 대사 패턴은 채팅방이 아닌 작품 단위로 연결한다.
  let storyId = '';
  let immersive = false;
  let routeGeneration = 0;
  // 메시지 ID → { id, role, turnId, parentTurnId, order, older, turn }
  // order는 API 최신순 위치(클수록 오래됨), older는 API 순서상 바로 다음 메시지다.
  // turn은 최신 메시지에서 이어지는 턴 경로에 있을 때만 1 이상이다.
  let metadata = new Map();
  let byTurn = new Map();
  let newest = null;
  let turns = [];
  let indexComplete = false;
  let indexJob = null;
  let indexAbort = null;
  let pendingTurn = null;
  let seeking = false;
  let aroundTimer;
  let latestRefresh = null;
  let lastRefreshAt = 0;

  // 현재 경로에서 채팅방 ID를 읽는다.
  function currentChatId() {
    return suspended ? '' : page.location.pathname.match(/\/episodes\/([^/?#]+)/)?.[1] || '';
  }

  // 현재 경로에서 작품 ID를 읽는다. 채팅방 경로는 /stories/{작품 ID}/episodes/{채팅방 ID}이다.
  function currentStoryId() {
    return suspended ? '' : page.location.pathname.match(/\/stories\/([^/?#]+)\/episodes\//)?.[1] || '';
  }

  function isTurnMessage(item) {
    return item && typeof item._id === 'string' && (item.role === 'user' || item.role === 'assistant');
  }

  // 턴 탐색에 필요한 메시지 메타데이터만 보관한다.
  function addRecord(records, turnIds, item, order) {
    const record = {
      id: item._id,
      role: item.role,
      turnId: item.turnId,
      parentTurnId: item.parentTurnId,
      order,
      older: null,
      turn: 0
    };
    records.set(record.id, record);
    if (record.turnId) turnIds.set(record.turnId, record);
    return record;
  }

  // 부모 턴을 우선하고, 부모가 없거나 삭제되어 찾지 못하면 API 순서상 직전 메시지로 이어간다.
  // 항상 더 오래된 메시지로만 이동하므로 탐색이 반복되지 않는다.
  function previousOf(record) {
    const parent = byTurn.get(record.parentTurnId);
    return parent?.order > record.order ? parent : record.older;
  }

  // AI 응답이 바로 앞 유저 메시지를 부모로 가리킬 때만 한 턴으로 묶는다.
  function isReplyTo(user, reply) {
    return user?.role === 'user' && reply.role === 'assistant' && !!reply.parentTurnId && reply.parentTurnId === user.turnId;
  }

  // 최신 메시지에서 거슬러 올라가 기존 턴 경로와 만나는 곳까지만 턴을 정한다.
  function connectLatest(latest) {
    const added = [];
    let anchor = latest;
    while (anchor && !anchor.turn) {
      added.push(anchor);
      anchor = previousOf(anchor);
    }
    // 리롤처럼 경로가 갈라진 기존 끝부분은 턴에서 뺀다.
    for (let item = newest; item && item !== anchor; item = previousOf(item)) item.turn = 0;
    turns.length = anchor ? anchor.turn + 1 : 0;
    if (anchor) turns[anchor.turn] = { id: anchor.id };
    let turn = anchor ? anchor.turn : 0;
    let previous = anchor;
    for (let index = added.length - 1; index >= 0; index -= 1) {
      const item = added[index];
      if (!isReplyTo(previous, item)) turn += 1;
      item.turn = turn;
      turns[turn] = { id: item.id };
      previous = item;
    }
    if (turns[1]) turns[0] = turns[1];
    newest = latest;
    updateChronicle();
  }

  // 최신 페이지에서 처음 보는 메시지만 앞에 붙이고 턴 경로를 이어간다.
  function mergeLatest(data) {
    const fresh = [];
    let connected = false;
    for (const item of data.messages) {
      if (!isTurnMessage(item)) continue;
      if (metadata.has(item._id)) {
        connected = true;
        break;
      }
      fresh.push(item);
    }
    if (!fresh.length) return;
    // 아는 메시지와 이어지지 않으면 사이에 빠진 기록이 있을 수 있어 전체를 다시 읽는다.
    if (!connected) {
      invalidateIndex();
      return;
    }
    let older = newest;
    for (let index = fresh.length - 1; index >= 0; index -= 1) {
      const record = addRecord(metadata, byTurn, fresh[index], older.order - 1);
      record.older = older;
      older = record;
    }
    connectLatest(older);
  }

  // 크랙이 읽은 최신 페이지로 새 메시지를 반영한다. 과거 페이지는 이미 인덱스에 있다.
  function ingestNative(url, value) {
    if (messageRoute(url) !== chatId || !Array.isArray(value?.data?.messages)) return;
    const isLatestPage = !url.pathname.endsWith('/around') && !url.searchParams.has('cursor') && url.searchParams.get('sortOrder') !== 'asc';
    if (indexComplete && isLatestPage) mergeLatest(value.data);
    scheduleSync();
  }

  // 수정·삭제 이후 턴 순서를 다시 조회한다.
  function invalidateIndex() {
    indexComplete = false;
    indexAbort?.abort();
    indexJob = null;
    if (immersive) startIndex().catch(showError);
  }

  // 새 메시지가 생기면 최신 턴만 갱신한다.
  function refreshLatest() {
    if (!indexComplete || latestRefresh || Date.now() - lastRefreshAt < 1500) return;
    const shownId = doc.querySelector('[data-message-group-id]')?.dataset.messageGroupId.replace(/^search:/, '');
    if (!shownId || metadata.has(shownId)) return;
    const generation = routeGeneration;
    const records = metadata;
    lastRefreshAt = Date.now();
    // 새 메시지만 필요하므로 적게 읽고, 기존 기록과 이어지지 않으면 mergeLatest가 전체를 다시 읽는다.
    latestRefresh = readMessages('?limit=20&sortOrder=desc').then(data => {
      if (generation !== routeGeneration || suspended || !indexComplete || records !== metadata) return;
      mergeLatest(data);
    }).catch(showError).finally(() => {
      latestRefresh = null;
    });
  }

  // 기록을 페이지 단위로 읽어 턴 인덱스를 구성한다.
  async function startIndex() {
    if (indexComplete || !chatId) return;
    if (indexJob) return indexJob;
    const generation = routeGeneration;
    const controller = new page.AbortController();
    indexAbort = controller;
    indexJob = (async () => {
      updateChronicle('기록 연결 중');
      let cursor = '';
      let latest = null;
      let last = null;
      const records = new Map();
      const turnIds = new Map();
      const seen = new Set();
      do {
        const query = new page.URLSearchParams({ limit: '200', sortOrder: 'desc' });
        if (cursor) query.set('cursor', cursor);
        const data = await readMessages('?' + query, controller.signal);
        if (generation !== routeGeneration) return;
        for (const item of data.messages) {
          if (!isTurnMessage(item) || records.has(item._id)) continue;
          const record = addRecord(records, turnIds, item, records.size);
          if (last) last.older = record;
          else latest = record;
          last = record;
        }
        cursor = data.hasNext === false || !data.messages.length ? '' : data.nextCursor || '';
        if (cursor && seen.has(cursor)) throw new Error('기록 커서가 반복되어 조회를 중단했습니다.');
        seen.add(cursor);
        updateChronicle('기록 ' + records.size + '개 확인');
      } while (cursor && !controller.signal.aborted);
      if (generation !== routeGeneration || controller.signal.aborted) return;
      metadata = records;
      byTurn = turnIds;
      newest = null;
      turns = [];
      indexComplete = true;
      connectLatest(latest);
    })().finally(() => {
      if (indexAbort === controller) {
        indexJob = null;
        indexAbort = null;
      }
    });
    return indexJob;
  }

  let uiHost, ui, uiShell;
  let saving = false;
  let toastTimer;
  let previewRevision = 0;
  const imageUrls = new Map();
  const $ = id => ui?.getElementById(id);
  let activeTab = 'screen';

  const SETTINGS_HTML = String.raw`
<div class="settings-scrim" id="settings-scrim" hidden="">
  <section class="cc-ui ui-window focus-window" id="focus-window" role="dialog" aria-modal="true" aria-labelledby="settings-title" tabindex="-1">
    <header class="window-header">
      <div class="identity">
        <div class="brand-mark" aria-hidden="true">&gt;_</div>
        <div>
          <div class="eyebrow">CRACK COMMANDLINE</div>
          <h1 id="settings-title">몰입모드 설정</h1>
        </div>
      </div>
      <div class="header-end">
        <span class="local-label">저장소는 !설정에서 선택</span>
        <button class="icon-button" id="close-settings" aria-label="설정 닫기">×</button>
      </div>
    </header>
    <nav class="settings-tabs" role="tablist" aria-label="몰입모드 설정 분류">
      <button id="screen-tab" role="tab" aria-selected="true" aria-controls="screen-section" data-tab="screen">몰입 화면</button>
      <button id="bookmarks-tab" role="tab" aria-selected="false" aria-controls="bookmarks-panel" data-tab="bookmarks">북마크</button>
      <button id="theme-tab" role="tab" aria-selected="false" aria-controls="theme-panel" data-tab="theme">대사 테마</button>
    </nav>
    <div class="settings-content">
      <div id="screen-panel" class="screen-panel">
        <section class="section" id="screen-section" role="tabpanel" aria-labelledby="screen-tab">
          <div class="section-heading">
            <div class="section-title">
              <span class="section-icon" aria-hidden="true">◆</span>
              <h2>몰입 화면</h2>
            </div>
          </div>
          <label class="setting-line"><span>왼쪽 채팅 목록 숨기기</span><input class="switch" id="hide-left" type="checkbox" checked=""></label>
          <label class="setting-line"><span>사이트 상단 메뉴 숨기기</span><input class="switch" id="hide-top" type="checkbox" checked=""></label>
          <label class="setting-line"><span>진입할 때 오른쪽 메뉴 닫기</span><input class="switch" id="close-right" type="checkbox" checked=""></label>
          <label class="setting-line"><span>입력창 자동 늘리기<small>최대 화면 높이의 50%</small></span><input class="switch" id="auto-grow" type="checkbox" checked=""></label>
          <label class="setting-line"><span>턴 슬라이더 표시</span><input class="switch" id="show-slider" type="checkbox" checked=""></label>
        </section>
        <section class="section" id="bookmarks-panel" role="tabpanel" aria-labelledby="bookmarks-tab">
          <div class="section-heading">
            <div class="section-title"><span class="section-icon" aria-hidden="true">◆</span><h2>북마크</h2></div>
            <button class="bookmark-icon" id="bookmark-rooms" aria-label="다른 채팅방 북마크" title="다른 채팅방 북마크">▤</button>
          </div>
          <div id="bookmark-list"></div>
        </section>
      </div>
      <div id="theme-panel" class="theme-panel" role="tabpanel" aria-labelledby="theme-tab">
        <div class="theme-column">
        <section class="section theme-section">
          <div class="section-heading">
            <div class="section-title">
              <span class="section-icon" aria-hidden="true">◆</span>
              <h2>대사 테마</h2>
            </div>
          </div>
          <div class="theme-targets" id="theme-targets" role="group" aria-label="현재 작품의 슬라이더바와 대사 패턴"></div>
          <div class="theme-popover" id="theme-popover" role="dialog" aria-labelledby="theme-popover-title" hidden="">
            <div class="theme-popover-title" id="theme-popover-title"></div>
            <div class="theme-picker" id="theme-picker" role="group" aria-label="대사 테마"></div>
          </div>
          <div class="theme-font-control">
            <label for="theme-font-size">글자 크기</label>
            <input id="theme-font-size" type="range" min="80" max="200" step="10" value="100">
            <output id="theme-font-size-value" for="theme-font-size">100%</output>
          </div>
          <div class="theme-font-field">
            <span class="field-caption" id="font-list-label">폰트</span>
            <div class="font-list" id="font-list" role="group" aria-labelledby="font-list-label"></div>
          </div>
        </section>
        <section class="section speaker-section">
          <div class="section-heading">
            <div class="section-title">
              <span class="section-icon" aria-hidden="true">◆</span>
              <h2>화자 이미지</h2>
            </div>
          </div>
          <form id="speaker-form" class="speaker-form">
            <input id="speaker-name" class="text-input" placeholder="원문에 나오는 이름" aria-label="이미지를 연결할 화자 이름" value="">
            <button class="button subtle" type="submit">이미지 등록</button>
          </form>
          <input id="speaker-file" type="file" accept="image/png,image/webp,image/jpeg,image/gif" hidden="">
          <small class="speaker-help">이름당 1장 · 정사각형 · PNG / WebP 투명 지원</small>
          <div id="speaker-list" class="speaker-list"></div>
        </section>
        </div>
        <div class="theme-column">
        <section class="sample-section">
          <div class="sample-heading">
            <h2>실시간 미리보기</h2>
            <div class="sample-tools">
              <span id="sample-match">패턴 인식됨</span>
              <div class="scene-mode" role="group" aria-label="채팅 배경 미리보기">
                <button data-scene-mode="dark" aria-pressed="true">☾ 다크</button>
                <button data-scene-mode="light" aria-pressed="false">☀ 라이트</button>
              </div>
            </div>
          </div>
          <div id="dialogue-preview" class="dialogue-preview"></div>
          <label class="field-label" for="sample-input">예시 원문 <span>직접 바꿔볼 수 있습니다</span></label>
          <textarea id="sample-input" class="text-input sample-input" spellcheck="false"></textarea>
        </section>
        <section class="section pronunciation-section">
          <div class="section-heading">
            <div class="section-title">
              <span class="section-icon" aria-hidden="true">◆</span>
              <h2>자동 발음</h2>
            </div>
            <input class="switch" id="auto-pronunciation" type="checkbox" aria-label="발음 자동 생성" title="원문에 발음이 없을 때 대사에서 한글 발음을 생성합니다">
          </div>
          <div class="pronunciation-options">
            <label class="pronunciation-option"><span class="field-caption">대사 언어</span>
            <select class="text-input" id="pronunciation-language" disabled><option value="auto">자동 감지</option><option value="ja">일본어</option><option value="zh">중국어(보통화)</option><option value="yue">중국어(광둥어)</option><option value="en">영어</option><option value="ro">루마니아어</option><option value="bg">불가리아어</option><option value="de">독일어</option></select></label>
            <div class="pronunciation-option"><span class="field-caption" id="english-pronunciation-label">자동 감지 시 영어</span>
            <div class="scene-mode english-mode" role="group" aria-labelledby="english-pronunciation-label"><button type="button" data-english-mode="exclude" aria-pressed="true" title="영어는 원문 그대로 둡니다">제외</button><button type="button" data-english-mode="mixed" aria-pressed="false" title="다른 언어와 섞인 대사에서만 영어 발음을 표시합니다">혼용만</button><button type="button" data-english-mode="all" aria-pressed="false" title="영어로만 된 대사에도 발음을 표시합니다">전체</button></div></div>
          </div>
          <div class="dictionary-list" id="pronunciation-status" role="status"></div>
          <small class="template-help">인명·고유명사의 읽기는 실제 발음과 다를 수 있습니다.</small>
          <small class="template-help">사전 출처: <a href="https://github.com/hexenq/kuroshiro-analyzer-kuromoji" target="_blank" rel="noopener noreferrer">Kuromoji Analyzer (MIT)</a> · <a href="https://github.com/takuyaa/kuromoji.js" target="_blank" rel="noopener noreferrer">Kuromoji (Apache-2.0)</a> · <a href="https://github.com/Doublevil/JmdictFurigana" target="_blank" rel="noopener noreferrer">JMdictFurigana / Doublevil</a> · <a href="https://www.edrdg.org/jmdict/j_jmdict.html" target="_blank" rel="noopener noreferrer">JMdict / EDRDG (CC BY-SA)</a> · <a href="https://github.com/zh-lx/pinyin-pro" target="_blank" rel="noopener noreferrer">pinyin-pro (MIT)</a> · <a href="https://github.com/CanCLID/to-jyutping" target="_blank" rel="noopener noreferrer">to-jyutping (BSD-2-Clause)</a> · <a href="https://github.com/nitotm/efficient-language-detector-js" target="_blank" rel="noopener noreferrer">eld (Apache-2.0)</a> · <a href="https://github.com/hangulize/hangulize" target="_blank" rel="noopener noreferrer">한글라이즈 (MIT)</a> · <a href="https://github.com/siffash/transliterate-any-to-any" target="_blank" rel="noopener noreferrer">transliterate-any-to-any (Apache-2.0)</a></small>
        </section>
        </div>
      </div>
    </div>
    <footer class="window-footer">
      <div class="immersion-actions">
        <button class="button" id="toggle-immersion">몰입모드 켜기</button>
        <label class="always-on-option" title="이 기기에서 채팅방 진입 시 기본으로 켭니다. 설정 저장 후 적용됩니다."><span>상시 켜기</span><input class="switch" id="always-on" type="checkbox"></label>
      </div>
      <div class="footer-actions">
        <button class="button subtle" id="save-preview">설정 저장</button>
        <button class="button subtle" id="cancel-settings">취소</button>
      </div>
    </footer>
    <section class="bookmark-browser" id="bookmark-browser" role="dialog" aria-label="다른 채팅방 북마크" hidden="">
      <header class="bookmark-browser-heading">
        <button class="bookmark-icon" id="bookmark-back" aria-label="채팅방 목록으로" hidden="">←</button>
        <strong class="bookmark-room-title" id="bookmark-browser-title">다른 채팅방 북마크</strong>
        <button class="bookmark-icon" id="bookmark-browser-close" aria-label="북마크 창 닫기">×</button>
      </header>
      <div id="bookmark-browser-list"></div>
    </section>
    <section class="pattern-editor pattern-manager" id="pattern-manager" role="dialog" aria-labelledby="pattern-manager-title" hidden="">
      <header class="pattern-manager-heading">
        <strong id="pattern-manager-title">대사 패턴</strong>
        <button class="icon-button" id="pattern-manager-close" aria-label="대사 패턴 창 닫기">×</button>
      </header>
      <div id="preset-list" class="preset-list" role="group" aria-label="대사 패턴"></div>
      <footer class="pattern-manager-footer">
        <span class="pattern-manager-status" id="pattern-manager-status" role="status"></span>
        <button class="button" id="pattern-manager-apply" type="button">현재 작품에 사용</button>
      </footer>
    </section>
    <section class="pattern-editor" id="pattern-editor" role="dialog" aria-labelledby="pattern-editor-title" hidden="">
      <header class="bookmark-browser-heading">
        <strong id="pattern-editor-title">대사 형식 추가</strong>
        <button class="bookmark-icon" id="pattern-editor-close" aria-label="대사 형식 창 닫기">×</button>
      </header>
      <label class="field-label" for="template-input">대사 형식</label>
      <textarea id="template-input" class="text-input template-input" spellcheck="false" maxlength="4096" placeholder="&gt; {name} ―&#10;&gt; &quot;{speech}&quot;&#10;&gt; ({translation})"></textarea>
      <small class="template-help"><code>{name}</code> 이름 · <code>{translatedName}</code> 번역명 · <code>{speech}</code> 대사(필수) · <code>{translation}</code> 번역 · <code>{pronunciation}</code> 발음<br>형식 전체를 <code>&#96;&#96;&#96;</code> 줄로 감싸면 코드 블록 안에서 줄마다 인식합니다.</small>
      <small class="template-help pattern-editor-error" id="pattern-editor-error" role="alert"></small>
      <div class="pattern-editor-actions">
        <button class="button subtle" id="pattern-editor-cancel">취소</button>
        <button class="button" id="pattern-editor-submit">추가</button>
      </div>
    </section>
    <section class="pattern-editor" id="font-editor" role="dialog" aria-labelledby="font-editor-title" hidden="">
      <header class="bookmark-browser-heading">
        <strong id="font-editor-title">폰트 추가</strong>
        <button class="bookmark-icon" id="font-editor-close" aria-label="폰트 추가 창 닫기">×</button>
      </header>
      <label class="field-label" for="font-name-input">폰트명</label>
      <input id="font-name-input" class="text-input" maxlength="60" spellcheck="false">
      <label class="field-label" for="font-source-input">웹폰트</label>
      <textarea id="font-source-input" class="text-input template-input" spellcheck="false" placeholder="@import url('https://fonts.googleapis.com/css2?family=Noto+Sans+KR&amp;display=swap');&#10;또는 @font-face { font-family: 'MyFont'; src: url('https://example.com/font.woff2'); }"></textarea>
      <small class="template-help pattern-editor-error" id="font-editor-error" role="alert"></small>
      <div class="pattern-editor-actions">
        <button class="button subtle" id="font-editor-cancel">취소</button>
        <button class="button" id="font-editor-submit">추가</button>
      </div>
    </section>
  </section>
</div>
<div class="cc-ui preview-toast" id="toast" role="status" hidden=""></div>
`;


  const extensionCSS = String.raw`
    /* 몰입모드: 설정창, 턴 슬라이더, 대사 테마. */

    /* 턴 슬라이더: 화면 가장자리에서 일정한 길이로 표시한다. */

    .chronicle {
      position: absolute;
      left: 20px;
      top: 95px;
      bottom: 145px;
      width: 40px;
      z-index: 3;
      display: flex;
      flex-direction: column;
      align-items: center;
      color: #cbb485;
    }

    .chronicle-cap {
      width: 32px;
      height: 32px;
      flex-shrink: 0;
      position: relative;
      z-index: 2;
    }

    .chronicle-cap svg {
      width: 100%;
      height: 100%;
    }

    .chronicle-scale {
      flex: 1;
      width: 100%;
      min-height: 100px;
      position: relative;
      z-index: 1;
      margin-top: -1px;
    }

    .chronicle-spine {
      position: absolute;
      left: calc(50% - 1px);
      top: 0;
      bottom: 0;
      width: 2px;
    }

    .chronicle-fill {
      height: 60%;
      width: 100%;
    }

    .chronicle-gem {
      position: absolute;
      left: 50%;
      top: 60%;
      transform: translate(-50%,-50%);
      pointer-events: none;
    }

    #turn-range {
      position: absolute;
      left: -11px;
      top: -8px;
      width: 24px;
      height: calc(100% + 16px);
      margin: 0;
      writing-mode: vertical-lr;
      direction: ltr;
      opacity: 0;
      cursor: pointer;
    }

    #turn-range:focus {
      outline: none;
    }

    .chronicle-position {
      display: grid;
      justify-items: center;
      gap: 2px;
      padding-top: 13px;
      line-height: 1.2;
      font-family: Georgia,serif;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .chronicle-position strong {
      font-size: 19px;
      font-weight: 400;
    }

    .chronicle-position i {
      width: 14px;
      height: 1px;
      font-size: 0;
    }

    .chronicle-position small {
      font-size: 12px;
    }

    /* 북마크 팝오버·툴팁과 기존 두 테마에 사용하는 색상. */
    :host([data-theme=game]) {
      --turn-paper: #28313d;
      --turn-accent: #c9d9ed;
      --turn-edge: #566479;
    }

    :host([data-scene-mode=light][data-theme=game]) {
      --turn-paper: #f6f8fc;
      --turn-accent: #49627f;
      --turn-edge: #b7c4d5;
    }

    :host([data-theme=sf]) {
      --turn-paper: #0a1d29;
      --turn-accent: #80ffe9;
      --turn-edge: #39c2bc;
    }

    :host([data-scene-mode=light][data-theme=sf]) {
      --turn-paper: #ecf7f8;
      --turn-accent: #126a76;
      --turn-edge: #539eaa;
    }

    :host([data-theme=glass]) {
      --turn-paper: #19242dcc;
      --turn-accent: #c7e0ee;
      --turn-edge: #8fb6cc99;
    }

    :host([data-scene-mode=light][data-theme=glass]) {
      --turn-paper: #ffffffc9;
      --turn-accent: #3c657b;
      --turn-edge: #7695a2;
    }

    :host([data-theme=neon]) {
      --turn-paper: #181d26;
      --turn-accent: #b8e870;
      --turn-edge: #667587;
    }

    :host([data-theme=menhera]) {
      --turn-paper: #251c28;
      --turn-accent: #ff9cc7;
      --turn-edge: #83566f;
    }

    :host([data-theme=telegram]) {
      --turn-paper: #29251f;
      --turn-accent: #c5a36f;
      --turn-edge: #8f7146;
    }

    :host([data-theme=aurora]) {
      --turn-paper: #263841;
      --turn-accent: #dbe8b7;
      --turn-edge: #a0b7c1;
    }

    :host([data-theme=peach]) {
      --turn-paper: #f7fbff;
      --turn-accent: #668fa9;
      --turn-edge: #a8cbdc;
    }

    :host([data-theme=kowloon]) {
      --turn-paper: #2a0709;
      --turn-accent: #e9b75a;
      --turn-edge: #8a4a2a;
      --turn-emblem-fill: #4e1c1e;
    }

    :host([data-scene-mode=light][data-theme=kowloon]) {
      --turn-paper: #f3e6dc;
      --turn-accent: #a52a2c;
      --turn-edge: #c9a090;
      --turn-emblem-fill: #f3e6dc;
    }

    :host([data-theme=chuhan]) {
      --turn-paper: #262523;
      --turn-accent: #ddd3bd;
      --turn-edge: #6b5640;
      --turn-emblem-fill: #262523;
    }

    :host([data-scene-mode=light][data-theme=chuhan]) {
      --turn-paper: #ecebe5;
      --turn-accent: #5a4a3c;
      --turn-edge: #a39a8c;
      --turn-emblem-fill: #ecebe5;
    }

    :host([data-slider-themed]) .chronicle-cap svg {
      fill: var(--turn-emblem-fill,var(--turn-paper));
      stroke: var(--turn-accent);
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    :host([data-slider-themed]) .chronicle-cap svg path:first-of-type {
      fill: var(--turn-emblem-fill,none);
      stroke: var(--turn-accent);
    }

    :host([data-slider-themed]) .chronicle-cap .chronicle-ink {
      fill: var(--turn-accent);
      stroke: none;
    }

    :host([data-slider-themed]) .chronicle-cap svg path.chronicle-detail {
      fill: none;
      stroke: var(--turn-edge);
      stroke-width: 2;
    }

    :host([data-slider-themed]) .chronicle-position strong {
      color: var(--turn-accent);
    }

    :host([data-slider-themed]) .chronicle-position i {
      background: var(--turn-edge);
    }

    :host([data-slider-themed]) .chronicle-position small {
      color: var(--turn-edge);
    }

    :host([data-theme=neon]) .chronicle-position {
      font-family: Consolas,'Malgun Gothic',monospace;
    }


    /* 홍콩 벽지 슬라이더: 매화 문양, 꽃눈 달린 가지, 매화 손잡이. */
    :host([data-theme=kowloon]) .chronicle-cap {
      filter: drop-shadow(0 1px 2px #1a0406aa);
    }

    :host([data-theme=kowloon]) .chronicle-cap svg {
      stroke-width: 2.5;
    }

    :host([data-theme=kowloon]) .chronicle-spine,
    :host([data-theme=chuhan]) .chronicle-spine {
      left: calc(50% - 1.5px);
      width: 3px;
      border-radius: 2px;
      box-shadow: none;
    }

    :host([data-theme=kowloon]) .chronicle-spine {
      background: #8a4a2a;
    }

    :host([data-theme=kowloon]) .chronicle-fill,
    :host([data-theme=chuhan]) .chronicle-fill {
      border-radius: 2px;
      box-shadow: none;
    }

    :host([data-theme=kowloon]) .chronicle-fill {
      background: #e9b75a;
    }


    :host([data-theme=kowloon]) .chronicle-gem {
      width: 18px;
      height: 18px;
      border: 0;
      border-radius: 0;
      background: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Ccircle%20cx='10.0'%20cy='4.5'%20r='4.6'%20fill='%23e9b75a'%20stroke='%232a0709'%20stroke-width='.9'/%3E%3Ccircle%20cx='15.2'%20cy='8.3'%20r='4.6'%20fill='%23e9b75a'%20stroke='%232a0709'%20stroke-width='.9'/%3E%3Ccircle%20cx='13.2'%20cy='14.4'%20r='4.6'%20fill='%23e9b75a'%20stroke='%232a0709'%20stroke-width='.9'/%3E%3Ccircle%20cx='6.8'%20cy='14.4'%20r='4.6'%20fill='%23e9b75a'%20stroke='%232a0709'%20stroke-width='.9'/%3E%3Ccircle%20cx='4.8'%20cy='8.3'%20r='4.6'%20fill='%23e9b75a'%20stroke='%232a0709'%20stroke-width='.9'/%3E%3Ccircle%20cx='10'%20cy='10'%20r='2.2'%20fill='%238a2a24'/%3E%3C/svg%3E") center / contain no-repeat;
      box-shadow: none;
      filter: drop-shadow(0 1px 1px #0008);
    }

    :host([data-scene-mode=light][data-theme=kowloon]) .chronicle-spine { background: #c9a090; }
    :host([data-scene-mode=light][data-theme=kowloon]) .chronicle-fill { background: #a52a2c; }

    :host([data-scene-mode=light][data-theme=kowloon]) .chronicle-gem {
      background-image: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Ccircle%20cx='10.0'%20cy='4.5'%20r='4.6'%20fill='%23a52a2c'%20stroke='%23f3e6dc'%20stroke-width='.9'/%3E%3Ccircle%20cx='15.2'%20cy='8.3'%20r='4.6'%20fill='%23a52a2c'%20stroke='%23f3e6dc'%20stroke-width='.9'/%3E%3Ccircle%20cx='13.2'%20cy='14.4'%20r='4.6'%20fill='%23a52a2c'%20stroke='%23f3e6dc'%20stroke-width='.9'/%3E%3Ccircle%20cx='6.8'%20cy='14.4'%20r='4.6'%20fill='%23a52a2c'%20stroke='%23f3e6dc'%20stroke-width='.9'/%3E%3Ccircle%20cx='4.8'%20cy='8.3'%20r='4.6'%20fill='%23a52a2c'%20stroke='%23f3e6dc'%20stroke-width='.9'/%3E%3Ccircle%20cx='10'%20cy='10'%20r='2.2'%20fill='%23e9b75a'/%3E%3C/svg%3E");
      filter: drop-shadow(0 1px 1px #6e141944);
    }

    /* 비단 매화 슬라이더: 접부채와 매듭 장식, 매듭끈, 옥구슬 손잡이. */
    :host([data-theme=chuhan]) .chronicle-cap {
      width: 40px;
      height: 40px;
      filter: drop-shadow(0 1px 2px #0007);
    }

    :host([data-theme=chuhan]) .chronicle-cap svg {
      stroke-width: 2.2;
    }

    :host([data-theme=chuhan]) .chronicle-cap svg path.chronicle-detail {
      stroke-width: 1.2;
    }

    :host([data-theme=chuhan]) .chronicle-cap .chronicle-seal {
      fill: none;
      stroke: #b8433a;
      stroke-width: 2.4;
    }

    :host([data-theme=chuhan]) .chronicle-spine {
      background: #6b5640;
    }

    :host([data-theme=chuhan]) .chronicle-fill {
      background: #b8433a;
    }


    :host([data-theme=chuhan]) .chronicle-gem {
      width: 18px;
      height: 18px;
      border: 0;
      border-radius: 50%;
      background: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Ccircle%20cx='10'%20cy='10'%20r='8'%20fill='%238fb3a0'%20stroke='%23262523'%20stroke-width='1.5'/%3E%3Ccircle%20cx='10'%20cy='10'%20r='5.2'%20fill='none'%20stroke='%235f8a76'%20stroke-width='.8'%20stroke-opacity='.6'/%3E%3Ccircle%20cx='7.5'%20cy='7'%20r='2.2'%20fill='%23eaf4ee'%20fill-opacity='.85'/%3E%3C/svg%3E") center / contain no-repeat;
      box-shadow: none;
      filter: drop-shadow(0 1px 1px #0008);
    }

    :host([data-scene-mode=light][data-theme=chuhan]) .chronicle-cap { filter: drop-shadow(0 1px 1px #5a4a3c44); }
    :host([data-scene-mode=light][data-theme=chuhan]) .chronicle-cap .chronicle-seal { stroke: #a8302a; }
    :host([data-scene-mode=light][data-theme=chuhan]) .chronicle-spine { background: #a39a8c; }
    :host([data-scene-mode=light][data-theme=chuhan]) .chronicle-fill { background: #a8302a; }
    :host([data-scene-mode=light][data-theme=chuhan]) .chronicle-gem {
      background-image: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Ccircle%20cx='10'%20cy='10'%20r='8'%20fill='%238fb3a0'%20stroke='%23ecebe5'%20stroke-width='1.5'/%3E%3Ccircle%20cx='10'%20cy='10'%20r='5.2'%20fill='none'%20stroke='%235f8a76'%20stroke-width='.8'%20stroke-opacity='.6'/%3E%3Ccircle%20cx='7.5'%20cy='7'%20r='2.2'%20fill='%23eaf4ee'%20fill-opacity='.85'/%3E%3C/svg%3E");
      filter: drop-shadow(0 1px 1px #5a4a3c55);
    }

    .chronicle-cap {
      padding: 0;
      border: 0;
      background: none;
      cursor: pointer;
    }

    .chronicle-gem { z-index: 8; }
    #turn-range { z-index: 5; }
    .chronicle-handle {
      position: absolute;
      left: 50%;
      width: 22px;
      height: 22px;
      transform: translate(-50%,-50%);
      z-index: 7;
      cursor: grab;
      touch-action: none;
    }
    .bookmark-markers { position: absolute; inset: 0; pointer-events: none; }
    .bookmark-marker {
      position: absolute;
      left: 50%;
      transform: translate(-50%,-50%);
      width: 14px;
      height: 14px;
      padding: 0;
      border: 0;
      background: none;
      cursor: pointer;
      pointer-events: auto;
      z-index: 6;
    }
    :host .chronicle-gem.bookmark-symbol {
      top: 50%;
    }
    /* 두 테마는 북마크를 가지의 꽃눈·매듭끈의 매듭으로 표시해 손잡이와 구분한다. */
    :host([data-theme=kowloon]) .chronicle-gem.bookmark-symbol,
    :host([data-theme=chuhan]) .chronicle-gem.bookmark-symbol {
      width: 22px;
      height: 22px;
      border: 0;
      border-radius: 0;
      background: center / contain no-repeat;
      box-shadow: none;
    }

    :host([data-theme=kowloon]) .chronicle-gem.bookmark-symbol {
      background-image: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20d='M10%2012L4.5%206.5'%20stroke='%23e9b75a'%20stroke-width='1.6'%20fill='none'%20stroke-linecap='round'/%3E%3Ccircle%20cx='4.5'%20cy='6'%20r='3.6'%20fill='%23e9b75a'%20stroke='%232a0709'%20stroke-width='1.2'/%3E%3C/svg%3E");
      filter: drop-shadow(0 1px 1px #0008);
    }

    :host([data-theme=kowloon]) .bookmark-marker:nth-child(even) .bookmark-symbol {
      transform: translate(-50%,-50%) scaleX(-1);
    }

    :host([data-scene-mode=light][data-theme=kowloon]) .chronicle-gem.bookmark-symbol {
      background-image: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20d='M10%2012L4.5%206.5'%20stroke='%23a52a2c'%20stroke-width='1.6'%20fill='none'%20stroke-linecap='round'/%3E%3Ccircle%20cx='4.5'%20cy='6'%20r='3.6'%20fill='%23a52a2c'%20stroke='%23f3e6dc'%20stroke-width='1.2'/%3E%3C/svg%3E");
      filter: drop-shadow(0 1px 1px #6e141944);
    }

    :host([data-theme=chuhan]) .chronicle-gem.bookmark-symbol {
      width: 16px;
      height: 16px;
      background-image: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20d='M10%203L17%2010L10%2017L3%2010Z'%20fill='%23262523'%20stroke='%23b8433a'%20stroke-width='2'/%3E%3Cpath%20d='M10%207L13%2010L10%2013L7%2010Z'%20fill='%23b8433a'/%3E%3C/svg%3E");
      filter: drop-shadow(0 1px 1px #0008);
    }

    :host([data-scene-mode=light][data-theme=chuhan]) .chronicle-gem.bookmark-symbol {
      background-image: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20d='M10%203L17%2010L10%2017L3%2010Z'%20fill='%23ecebe5'%20stroke='%23a8302a'%20stroke-width='2'/%3E%3Cpath%20d='M10%207L13%2010L10%2013L7%2010Z'%20fill='%23a8302a'/%3E%3C/svg%3E");
      filter: drop-shadow(0 1px 1px #5a4a3c55);
    }

    /* 슬라이더 장식: 이동 입력과 북마크 버튼의 영역은 유지한다. */
    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])) .chronicle-cap {
      background: var(--slider-cap) center / contain no-repeat;
    }

    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])) .chronicle-cap svg {
      visibility: hidden;
    }

    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])) .chronicle-spine::before {
      content: '';
      position: absolute;
      inset: 0 auto 0 50%;
      width: 14px;
      height: 100%;
      transform: translateX(-50%);
      background-image: var(--slider-rail);
      background-position: center top;
      background-size: var(--slider-rail-size,14px 100%);
      background-repeat: var(--slider-rail-repeat,no-repeat);
      pointer-events: none;
      z-index: 0;
    }

    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])) .chronicle-fill {
      position: absolute;
      left: 50%;
      top: 0;
      width: var(--slider-progress-width);
      transform: translateX(-50%);
      background: var(--slider-progress);
      background-position: center top;
      background-size: var(--slider-progress-size,100% 100%);
      background-repeat: var(--slider-progress-repeat,no-repeat);
      pointer-events: none;
      z-index: 1;
    }

    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])) .chronicle-gem {
      width: 22px;
      height: 22px;
      background: var(--slider-grip) center / contain no-repeat;
    }

    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])) .chronicle-gem.bookmark-symbol {
      width: 14px;
      height: 14px;
      background-image: var(--slider-marker);
    }

    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])) .chronicle-position strong { color: var(--slider-accent); }
    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])) .chronicle-position i { background: var(--slider-edge); }
    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])) .chronicle-position small { color: var(--slider-edge); }

    :host(:is([data-theme=simple],[data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets])) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23bcc5c0%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%225.5%22%20fill%3D%22%23bcc5c0%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23bcc5c0%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-3.5%22%20y%3D%22-6%22%20width%3D%227%22%20height%3D%2212%22%20rx%3D%223.5%22%20fill%3D%22%23d7ded9%22%20stroke%3D%22%2365726b%22%20stroke-width%3D%22.8%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23bcc5c0%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-2.5%205%200%200%202.5Z%22%20fill%3D%22%23bcc5c0%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23bcc5c0%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-0.6%22%20y%3D%220%22%20width%3D%221.2%22%20height%3D%22304%22%20rx%3D%220.6%22%20fill%3D%22%2326302a%22%20stroke%3D%22%2365726b%22%20stroke-width%3D%22.65%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #bcc5c0;
      --slider-progress-width: 1.2px;
      --slider-accent: #bcc5c0;
      --slider-edge: #65726b;
    }

    :host([data-theme=game]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c9d9ed%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-10%206%200%200%2010-6%200Z%22%20fill%3D%22%2328394a%22%20stroke%3D%22%23c9d9ed%22%20%2F%3E%3Cpath%20d%3D%22M0-10%203%200%200%2010Z%22%20fill%3D%22%23c9d9ed%22%20stroke%3D%22none%22%20%2F%3E%3Cpath%20d%3D%22M-6%200H6%22%20fill%3D%22none%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M-10-3V-7H-7M7%207H10V3%22%20fill%3D%22none%22%20stroke%3D%22%235e7794%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c9d9ed%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%224.5%22%20fill%3D%22%23b7d2ed%22%20stroke%3D%22%23c9d9ed%22%20%2F%3E%3Ccircle%20cx%3D%22-1.2%22%20cy%3D%22-1.2%22%20r%3D%221.3%22%20fill%3D%22%23f1f8ff%22%20stroke%3D%22none%22%20%2F%3E%3Cpath%20d%3D%22M-7%200H-5.5M5.5%200H7M-2%205.5%200%207%202%205.5%22%20fill%3D%22none%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.9%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c9d9ed%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%220%22%20y1%3D%22-2.5%22%20x2%3D%220%22%20y2%3D%223%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.7%22%2F%3E%3Cpath%20d%3D%22M0-2.5H5L3.5%200H0Z%22%20fill%3D%22%23c9d9ed%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c9d9ed%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-0.9%22%20y%3D%220%22%20width%3D%221.8%22%20height%3D%22304%22%20rx%3D%220.9%22%20fill%3D%22%2328394a%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%227%22%20x2%3D%226%22%20y2%3D%227%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%2229%22%20x2%3D%225%22%20y2%3D%2229%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%2251%22%20x2%3D%225%22%20y2%3D%2251%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%2273%22%20x2%3D%225%22%20y2%3D%2273%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%2295%22%20x2%3D%226%22%20y2%3D%2295%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22117%22%20x2%3D%225%22%20y2%3D%22117%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22139%22%20x2%3D%225%22%20y2%3D%22139%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22161%22%20x2%3D%225%22%20y2%3D%22161%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22183%22%20x2%3D%226%22%20y2%3D%22183%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22205%22%20x2%3D%225%22%20y2%3D%22205%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22227%22%20x2%3D%225%22%20y2%3D%22227%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22249%22%20x2%3D%225%22%20y2%3D%22249%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22271%22%20x2%3D%226%22%20y2%3D%22271%22%20stroke%3D%22%235e7794%22%20stroke-width%3D%22.65%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #c9d9ed;
      --slider-progress-width: 1.8px;
      --slider-accent: #c9d9ed;
      --slider-edge: #5e7794;
    }

    :host([data-theme=sf]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2382ede4%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%227%22%20fill%3D%22%2315303b%22%20stroke%3D%22%233d7f88%22%20%2F%3E%3Cg%20transform%3D%22rotate(0)%22%3E%3Cellipse%20cx%3D%220%22%20cy%3D%220%22%20rx%3D%2211%22%20ry%3D%224%22%20fill%3D%22none%22%20stroke%3D%22%2382ede4%22%2F%3E%3C%2Fg%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%222%22%20fill%3D%22%2382ede4%22%20stroke%3D%22none%22%20%2F%3E%3Cpath%20d%3D%22M-3-7Q4-12%207-5%22%20fill%3D%22none%22%20stroke%3D%22%2382ede4%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2382ede4%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-7%205-1%203%205-1%207-5%201-3-5Z%22%20fill%3D%22%2355b9ba%22%20stroke%3D%22%2382ede4%22%20%2F%3E%3Cpath%20d%3D%22M0-5%202%200-1%204-2-1Z%22%20fill%3D%22%23c5fff3%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2382ede4%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%222%22%20y2%3D%220%22%20stroke%3D%22%233d7f88%22%20%2F%3E%3Cpath%20d%3D%22M2-2H6V2H2Z%22%20fill%3D%22%2315303b%22%20stroke%3D%22%2382ede4%22%20stroke-width%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2382ede4%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%22-1.5%22%20y1%3D%220%22%20x2%3D%22-1.5%22%20y2%3D%22304%22%20stroke%3D%22%233d7f88%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%220%22%20x2%3D%221.5%22%20y2%3D%22304%22%20stroke%3D%22%233d7f88%22%20stroke-width%3D%22.65%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #82ede4;
      --slider-progress-width: 1.2px;
      --slider-accent: #82ede4;
      --slider-edge: #3d7f88;
    }

    :host([data-theme=glass]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c7e0ee%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cg%20transform%3D%22scale(0.375)%22%3E%3Cg%20transform%3D%22translate(-32%20-32)%22%20fill%3D%22%23263e4d%22%20stroke%3D%22%23c7e0ee%22%20stroke-width%3D%223%22%3E%3Ccircle%20cx%3D%2232%22%20cy%3D%2232%22%20r%3D%2223%22%2F%3E%3Ccircle%20cx%3D%2232%22%20cy%3D%2232%22%20r%3D%2214%22%2F%3E%3Cpath%20d%3D%22M18%2020Q23%2012%2034%2013%22%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c7e0ee%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cellipse%20cx%3D%220%22%20cy%3D%220%22%20rx%3D%224.6%22%20ry%3D%225.4%22%20fill%3D%22%23d9f1ff55%22%20stroke%3D%22%23c7e0ee%22%2F%3E%3Cellipse%20cx%3D%22-1.2%22%20cy%3D%22-1.3%22%20rx%3D%221.3%22%20ry%3D%222.2%22%20fill%3D%22%23ffffff66%22%20stroke%3D%22none%22%2F%3E%3Cpath%20d%3D%22M-2.5%202.5Q1%204.5%203%201.8%22%20fill%3D%22none%22%20stroke%3D%22%238fb6cc%22%20stroke-width%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c7e0ee%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%22-2%22%20y2%3D%220%22%20stroke%3D%22%238fb6cc%22%20stroke-width%3D%22.65%22%2F%3E%3Cg%20transform%3D%22translate(-5%200)%22%20%3E%3Cpath%20d%3D%22M0-2%204%200%200%202Z%22%20fill%3D%22%23d8efff88%22%20stroke%3D%22%23c7e0ee%22%20stroke-width%3D%22.65%22%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c7e0ee%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-1.5%22%20y%3D%220%22%20width%3D%223%22%20height%3D%22304%22%20rx%3D%221.5%22%20fill%3D%22%23e4f5ff12%22%20stroke%3D%22%238fb6cc%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #b8dced;
      --slider-progress-width: 1.2px;
      --slider-accent: #c7e0ee;
      --slider-edge: #8fb6cc;
    }

    :host([data-theme=ashen]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23d2b780%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cg%20transform%3D%22scale(0.375)%22%3E%3Cg%20transform%3D%22translate(-32%20-32)%22%20stroke-width%3D%221%22%3E%3Ccircle%20cx%3D%2232%22%20cy%3D%2232%22%20r%3D%2220%22%20fill%3D%22%23263036%22%20stroke%3D%22%23c6ab77%22%2F%3E%3Cpath%20d%3D%22M32%200%2037%2027%2064%2032%2037%2037%2032%2064%2027%2037%200%2032%2027%2027Z%22%20fill%3D%22%23d2b780%22%20stroke%3D%22none%22%2F%3E%3Cpath%20d%3D%22m14%2014%2018%2012%2018-12-12%2018%2012%2018-18-12-18%2012%2012-18Z%22%20fill%3D%22%23263036%22%20stroke%3D%22%23c6ab77%22%2F%3E%3Ccircle%20cx%3D%2232%22%20cy%3D%2232%22%20r%3D%223%22%20fill%3D%22%23263036%22%20stroke%3D%22%23c6ab77%22%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22chronicle-ashen-grip%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20stop-color%3D%22%23d2b780%22%2F%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23f6e6bd%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23806e49%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23d2b780%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-8.5%203.5-3.5%203%204%200%208-3%204-3.5-3.5Z%22%20fill%3D%22url(%23chronicle-ashen-grip)%22%20stroke%3D%22%23806e49%22%20%2F%3E%3Cpath%20d%3D%22M0-5.5%201.5-2V3L0%205-1.5%203V-2Z%22%20fill%3D%22%2328302e%22%20stroke%3D%22%23d2b780%22%20stroke-width%3D%22.7%22%2F%3E%3Cpath%20d%3D%22M-5-2.5Q-9%200-5%202.5M5-2.5Q9%200%205%202.5%22%20fill%3D%22none%22%20stroke%3D%22%23d2b780%22%20stroke-width%3D%22.75%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23d2b780%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%222%22%20y2%3D%220%22%20stroke%3D%22%23806e49%22%20stroke-width%3D%22.6%22%2F%3E%3Cg%20transform%3D%22translate(4%200)%22%20%3E%3Cpath%20d%3D%22M0%20-2.5%200.7%20-0.7%202.5%200%200.7%200.7%200%202.5%20-0.7%200.7%20-2.5%200%20-0.7%20-0.7Z%22%20fill%3D%22%23d2b780%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23d2b780%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%22-2.2%22%20y1%3D%220%22%20x2%3D%22-2.2%22%20y2%3D%22304%22%20stroke%3D%22%23806e49%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%222.2%22%20y1%3D%220%22%20x2%3D%222.2%22%20y2%3D%22304%22%20stroke%3D%22%23806e49%22%20stroke-width%3D%22.65%22%2F%3E%3Cg%20transform%3D%22translate(0%20304)%22%20%3E%3Cpath%20d%3D%22M0%20-2.5%201.2%200%200%202.5%20-1.2%200Z%22%20fill%3D%22%23d2b780%22%20stroke%3D%22%23806e49%22%20%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #d2b780;
      --slider-progress-width: 1.2px;
      --slider-accent: #d2b780;
      --slider-edge: #806e49;
    }

    :host([data-theme=neon]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23b8e870%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cg%20transform%3D%22rotate(-8)%22%3E%3Cg%20transform%3D%22scale(0.94)%22%3E%3Crect%20x%3D%22-11%22%20y%3D%22-7.5%22%20width%3D%2222%22%20height%3D%2215%22%20rx%3D%222.3%22%20fill%3D%22%23252c38%22%20stroke%3D%22%2368748b%22%20%2F%3E%3Crect%20x%3D%22-8%22%20y%3D%22-5%22%20width%3D%2216%22%20height%3D%227%22%20rx%3D%221%22%20fill%3D%22%23151a23%22%20stroke%3D%22%23b8e870%22%20stroke-width%3D%22.75%22%2F%3E%3Ccircle%20cx%3D%22-4%22%20cy%3D%22-1.5%22%20r%3D%222%22%20fill%3D%22none%22%20stroke%3D%22%23b8e870%22%20%2F%3E%3Ccircle%20cx%3D%224%22%20cy%3D%22-1.5%22%20r%3D%222%22%20fill%3D%22none%22%20stroke%3D%22%23b8e870%22%20%2F%3E%3Cline%20x1%3D%22-2%22%20y1%3D%22-1.5%22%20x2%3D%222%22%20y2%3D%22-1.5%22%20stroke%3D%22%2368748b%22%20stroke-width%3D%22.7%22%2F%3E%3Cpath%20d%3D%22M-6%206-4%202.5H4L6%206Z%22%20fill%3D%22%23b8e870%22%20stroke%3D%22none%22%20%2F%3E%3Ccircle%20cx%3D%22-9%22%20cy%3D%225.5%22%20r%3D%220.65%22%20fill%3D%22%23d05ec9%22%20stroke%3D%22none%22%20%2F%3E%3Ccircle%20cx%3D%229%22%20cy%3D%225.5%22%20r%3D%220.65%22%20fill%3D%22%23d05ec9%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23b8e870%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M-9-2-5-4H2L4-2H9V2L5%204H-2L-4%202H-9Z%22%20fill%3D%22%23252c38%22%20stroke%3D%22%2368748b%22%20%2F%3E%3Cpath%20d%3D%22M-7-1H3L1%201.5H-7Z%22%20fill%3D%22%23b8e870%22%20stroke%3D%22none%22%20%2F%3E%3Crect%20x%3D%225%22%20y%3D%22-1.5%22%20width%3D%222%22%20height%3D%223%22%20rx%3D%220.4%22%20fill%3D%22%23d05ec9%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23b8e870%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-3%205%200%200%203Z%22%20fill%3D%22%23252c38%22%20stroke%3D%22%23b8e870%22%20stroke-width%3D%22.9%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%208%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23b8e870%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-1.6%22%20y%3D%220%22%20width%3D%223.2%22%20height%3D%228%22%20fill%3D%22%23252c38%22%20stroke%3D%22none%22%2F%3E%3Cpath%20d%3D%22M-1.6%200V8M1.6%200V8%22%20stroke%3D%22%2368748b%22%20stroke-width%3D%22.6%22%2F%3E%3Cpath%20d%3D%22M3%200V8%22%20stroke%3D%22%23d05ec9%22%20stroke-width%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%208%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23b8e870%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-1.2%22%20y%3D%220%22%20width%3D%222.4%22%20height%3D%228%22%20fill%3D%22%23b8e870%22%20stroke%3D%22none%22%2F%3E%3Cpath%20d%3D%22M-1.6%203l3.2%202v1.6l-3.2-2Z%22%20fill%3D%22%23252c38%22%20stroke%3D%22none%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress-width: 14px;
      --slider-accent: #b8e870;
      --slider-edge: #68748b;
      --slider-rail-size: 14px 8px;
      --slider-rail-repeat: repeat-y;
      --slider-progress-size: 14px 8px;
      --slider-progress-repeat: repeat-y;
    }

    :host([data-theme=menhera]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23ff9cc7%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M-7%200C-12-5-12-12-8-11-5-10-5-6-3-4Q0-6%203-4C5-6%205-10%208-11%2012-12%2012-5%207%200Q11%2010%200%2010-11%2010-7%200Z%22%20fill%3D%22%23191520%22%20stroke%3D%22%23ff9cc7%22%20%2F%3E%3Cpath%20d%3D%22M-5%200-2%203M-2%200-5%203%22%20fill%3D%22none%22%20stroke%3D%22%23ff9cc7%22%20stroke-width%3D%221%22%2F%3E%3Cellipse%20cx%3D%224%22%20cy%3D%221.5%22%20rx%3D%221%22%20ry%3D%221.5%22%20fill%3D%22%23ff9cc7%22%20stroke%3D%22none%22%2F%3E%3Cg%20transform%3D%22translate(0%206)%22%20%3E%3Cg%20transform%3D%22scale(0.3)%22%3E%3Cpath%20d%3D%22M0%204C-3%202-6-1-5-4-4-7-1-7%200-4%201-7%204-7%205-4%206-1%203%202%200%204Z%22%20fill%3D%22%23ff9cc7%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(6%20-3)%22%20%3E%3Cg%20transform%3D%22scale(0.3)%22%3E%3Cg%20transform%3D%22scale(1)%22%3E%3Cpath%20d%3D%22M-1-1Q-10-9-10-3V4Q-7%208-1%201L-4%2011%200%208%204%2011%201%201Q10%209%2010%203V-4Q8-8%201-1Z%22%20fill%3D%22%23191520%22%20stroke%3D%22%23ff9cc7%22%20%2F%3E%3Cellipse%20cx%3D%220%22%20cy%3D%220%22%20rx%3D%222%22%20ry%3D%222.6%22%20fill%3D%22%23ff9cc7%22%20stroke%3D%22%238d5d7b%22%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23ff9cc7%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cg%20transform%3D%22translate(0%201)%22%20%3E%3Cg%20transform%3D%22scale(0.9)%22%3E%3Cpath%20d%3D%22M0%204C-3%202-6-1-5-4-4-7-1-7%200-4%201-7%204-7%205-4%206-1%203%202%200%204Z%22%20fill%3D%22%23e790b6%22%20stroke%3D%22%23ff9cc7%22%20%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3Cpath%20d%3D%22M-2.5-2.5%202%201M-2.5%20.5%201.5-3%22%20fill%3D%22none%22%20stroke%3D%22%23191520%22%20stroke-width%3D%22.8%22%2F%3E%3Crect%20x%3D%22-5.5%22%20y%3D%22-1.5%22%20width%3D%2211%22%20height%3D%223%22%20rx%3D%221%22%20fill%3D%22none%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23ff9cc7%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%222%22%20y2%3D%220%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.7%22%2F%3E%3Cg%20transform%3D%22translate(4%200)%22%20%3E%3Cpath%20d%3D%22M0-2.5%202%200%200%202.5-2%200Z%22%20fill%3D%22%23ff9cc7%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22chronicle-menhera-rail%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20stop-color%3D%22%23ff9cc7%22%2F%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23fff0f5%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%238d5d7b%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23ff9cc7%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-3%22%20y%3D%224%22%20width%3D%226%22%20height%3D%22278%22%20rx%3D%221.3%22%20fill%3D%22%23f7cde514%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.8%22%2F%3E%3Crect%20x%3D%22-6%22%20y%3D%220%22%20width%3D%2212%22%20height%3D%223%22%20rx%3D%221%22%20fill%3D%22url(%23chronicle-menhera-rail)%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%220%22%20y1%3D%2212%22%20x2%3D%222.5%22%20y2%3D%2212%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%2223%22%20x2%3D%222.5%22%20y2%3D%2223%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%2234%22%20x2%3D%222.5%22%20y2%3D%2234%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%2245%22%20x2%3D%222.5%22%20y2%3D%2245%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%220%22%20y1%3D%2256%22%20x2%3D%222.5%22%20y2%3D%2256%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%2267%22%20x2%3D%222.5%22%20y2%3D%2267%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%2278%22%20x2%3D%222.5%22%20y2%3D%2278%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%2289%22%20x2%3D%222.5%22%20y2%3D%2289%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%220%22%20y1%3D%22100%22%20x2%3D%222.5%22%20y2%3D%22100%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22111%22%20x2%3D%222.5%22%20y2%3D%22111%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22122%22%20x2%3D%222.5%22%20y2%3D%22122%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22133%22%20x2%3D%222.5%22%20y2%3D%22133%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%220%22%20y1%3D%22144%22%20x2%3D%222.5%22%20y2%3D%22144%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22155%22%20x2%3D%222.5%22%20y2%3D%22155%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22166%22%20x2%3D%222.5%22%20y2%3D%22166%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22177%22%20x2%3D%222.5%22%20y2%3D%22177%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%220%22%20y1%3D%22188%22%20x2%3D%222.5%22%20y2%3D%22188%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22199%22%20x2%3D%222.5%22%20y2%3D%22199%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22210%22%20x2%3D%222.5%22%20y2%3D%22210%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22221%22%20x2%3D%222.5%22%20y2%3D%22221%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%220%22%20y1%3D%22232%22%20x2%3D%222.5%22%20y2%3D%22232%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22243%22%20x2%3D%222.5%22%20y2%3D%22243%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%22254%22%20x2%3D%222.5%22%20y2%3D%22254%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.65%22%2F%3E%3Crect%20x%3D%22-1.7%22%20y%3D%22282%22%20width%3D%223.4%22%20height%3D%225%22%20rx%3D%220.5%22%20fill%3D%22%23191520%22%20stroke%3D%22%23ff9cc7%22%20stroke-width%3D%22.7%22%2F%3E%3Cpath%20d%3D%22M-1%20287H1L.5%20291H-.5Z%22%20fill%3D%22url(%23chronicle-menhera-rail)%22%20stroke%3D%22%238d5d7b%22%20stroke-width%3D%22.6%22%2F%3E%3Cline%20x1%3D%220%22%20y1%3D%22291%22%20x2%3D%220%22%20y2%3D%22304%22%20stroke%3D%22%23fff0f5%22%20stroke-width%3D%22.7%22%2F%3E%3Cline%20x1%3D%22-2%22%20y1%3D%228%22%20x2%3D%22-2%22%20y2%3D%22279%22%20stroke%3D%22%23ffdaeb77%22%20stroke-width%3D%22.5%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #241c2a;
      --slider-progress-width: 4px;
      --slider-accent: #ff9cc7;
      --slider-edge: #8d5d7b;
    }

    :host([data-theme=grave]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c8af78%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cg%20transform%3D%22rotate(-15)%22%3E%3Cpath%20d%3D%22M6-10C-4-13-12-5-9%204-6%2012%203%2014%209%206C1%2010-7%203-5-4-3-8%201-10%206-10Z%22%20fill%3D%22%23c8af78%22%20stroke%3D%22%23786b4e%22%20stroke-width%3D%22.7%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(4%20-1)%22%20%3E%3Cpath%20d%3D%22M0%20-3.2%200.85%20-0.85%203.2%200%200.85%200.85%200%203.2%20-0.85%200.85%20-3.2%200%20-0.85%20-0.85Z%22%20fill%3D%22%23e7dcc1%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22chronicle-grave-grip%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20stop-color%3D%22%23c8af78%22%2F%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23e7dcc1%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23786b4e%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c8af78%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-8%204-4%204%204%200%208-4%204-4-4Z%22%20fill%3D%22url(%23chronicle-grave-grip)%22%20stroke%3D%22%23786b4e%22%20%2F%3E%3Cpath%20d%3D%22M0-5%202-2V3L0%205-2%203V-2Z%22%20fill%3D%22%23292b26%22%20stroke%3D%22%23c8af78%22%20stroke-width%3D%22.7%22%2F%3E%3Cpath%20d%3D%22M-5.5-1V1M5.5-1V1%22%20fill%3D%22none%22%20stroke%3D%22%23c8af78%22%20stroke-width%3D%22.8%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c8af78%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0%20-4%201.3%20-1.3%204%200%201.3%201.3%200%204%20-1.3%201.3%20-4%200%20-1.3%20-1.3Z%22%20fill%3D%22%23dbc18a%22%20stroke%3D%22none%22%20%2F%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%221%22%20fill%3D%22%23713e35%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c8af78%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%22-2.3%22%20y1%3D%220%22%20x2%3D%22-2.3%22%20y2%3D%22304%22%20stroke%3D%22%23786b4e%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%222.3%22%20y1%3D%220%22%20x2%3D%222.3%22%20y2%3D%22304%22%20stroke%3D%22%23786b4e%22%20stroke-width%3D%22.65%22%2F%3E%3Cg%20transform%3D%22translate(0%20304)%22%20%3E%3Cpath%20d%3D%22M0%20-2.5%201.4%200%200%202.5%20-1.4%200Z%22%20fill%3D%22%23c8af78%22%20stroke%3D%22%23786b4e%22%20%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #c8af78;
      --slider-progress-width: 1.2px;
      --slider-accent: #c8af78;
      --slider-edge: #786b4e;
    }

    :host([data-theme=telegram]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22chronicle-telegram-cap%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20stop-color%3D%22%23c5a36f%22%2F%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23e6d2a9%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23796344%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c5a36f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-12-1.5-9H1.5Z%22%20fill%3D%22url(%23chronicle-telegram-cap)%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.65%22%2F%3E%3Cpath%20d%3D%22M-7-6Q0-12%207-6L5.5-4H-5.5Z%22%20fill%3D%22url(%23chronicle-telegram-cap)%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.7%22%2F%3E%3Cpath%20d%3D%22M-5.5-4H5.5L3.5%207H-3.5Z%22%20fill%3D%22%23302c24%22%20stroke%3D%22%23c5a36f%22%20stroke-width%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M-3-3H3L2.5%205H-2.5Z%22%20fill%3D%22%23d4ac6933%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3Cline%20x1%3D%220%22%20y1%3D%22-4%22%20x2%3D%220%22%20y2%3D%226%22%20stroke%3D%22%23c5a36f%22%20stroke-width%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M-5%206H5L3%209H-3ZM-1%209V12H1V9%22%20fill%3D%22url(%23chronicle-telegram-cap)%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.65%22%2F%3E%3Cpath%20d%3D%22M-7-3Q-10%202-6%205M7-3Q10%202%206%205%22%20fill%3D%22none%22%20stroke%3D%22%23c5a36f%22%20stroke-width%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22chronicle-telegram-grip%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20stop-color%3D%22%23c5a36f%22%2F%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23e6d2a9%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23796344%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c5a36f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cellipse%20cx%3D%220%22%20cy%3D%220%22%20rx%3D%223.5%22%20ry%3D%226.5%22%20fill%3D%22%23443328%22%20stroke%3D%22%23c5a36f%22%2F%3E%3Cpath%20d%3D%22M-1.5-3.5Q-2.4-1-1.8%201%22%20fill%3D%22none%22%20stroke%3D%22%23b8a07a%22%20stroke-width%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M-1-6H1M-1%206H1%22%20fill%3D%22none%22%20stroke%3D%22url(%23chronicle-telegram-grip)%22%20stroke-width%3D%221.2%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c5a36f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M1-1H6M1%201H4.5%22%20fill%3D%22none%22%20stroke%3D%22%23c5a36f%22%20stroke-width%3D%22.9%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23c5a36f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%22-1.5%22%20y1%3D%220%22%20x2%3D%22-1.5%22%20y2%3D%22304%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%220%22%20x2%3D%221.5%22%20y2%3D%22304%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.65%22%2F%3E%3Cg%20transform%3D%22translate(0%208)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%2027)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%2046)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%2065)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%2084)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20103)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20122)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20141)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20160)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20179)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20198)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20217)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20236)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20255)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20274)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3Cg%20transform%3D%22translate(0%20293)%22%20%3E%3Cpath%20d%3D%22M-2-2%200%200%202-2%22%20fill%3D%22none%22%20stroke%3D%22%23796344%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #c5a36f;
      --slider-progress-width: 1.1px;
      --slider-accent: #c5a36f;
      --slider-edge: #796344;
    }

    :host([data-theme=aurora]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22chronicle-aurora-cap%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20stop-color%3D%22%23cedce1%22%2F%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23f2f7ed%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%2378949e%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23cedce1%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-11%208-7%207%202Q5%208%200%2011-5%208-7%202L-8-7Z%22%20fill%3D%22url(%23chronicle-aurora-cap)%22%20stroke%3D%22%2378949e%22%20%2F%3E%3Cpath%20d%3D%22M0-8%205-5%204%202%200%207-4%202-5-5Z%22%20fill%3D%22%23344953%22%20stroke%3D%22%23cedce1%22%20stroke-width%3D%22.75%22%2F%3E%3Cg%20transform%3D%22translate(0%20-0.5)%22%20%3E%3Cpath%20d%3D%22M0%20-4%201%20-1%204%200%201%201%200%204%20-1%201%20-4%200%20-1%20-1Z%22%20fill%3D%22%23c1cf9d%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3Cpath%20d%3D%22M-10%200H-8.5M8.5%200H10%22%20fill%3D%22none%22%20stroke%3D%22%2378949e%22%20stroke-width%3D%22.8%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22chronicle-aurora-grip%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221%22%20y2%3D%221%22%3E%3Cstop%20stop-color%3D%22%23cedce1%22%2F%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23f2f7ed%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%2378949e%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23cedce1%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%225.3%22%20fill%3D%22url(%23chronicle-aurora-grip)%22%20stroke%3D%22%2378949e%22%20%2F%3E%3Ccircle%20cx%3D%22-1.3%22%20cy%3D%22-1.5%22%20r%3D%221.4%22%20fill%3D%22%23f2f7ed%22%20stroke%3D%22none%22%20%2F%3E%3Cline%20x1%3D%220%22%20y1%3D%22-7.3%22%20x2%3D%220%22%20y2%3D%22-5.3%22%20stroke%3D%22%2378949e%22%20stroke-width%3D%22.7%22%2F%3E%3Cline%20x1%3D%220%22%20y1%3D%225.3%22%20x2%3D%220%22%20y2%3D%227.3%22%20stroke%3D%22%2378949e%22%20stroke-width%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23cedce1%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%222%22%20y2%3D%220%22%20stroke%3D%22%2378949e%22%20stroke-width%3D%22.6%22%2F%3E%3Crect%20x%3D%222%22%20y%3D%22-2%22%20width%3D%222%22%20height%3D%224%22%20rx%3D%220.8%22%20fill%3D%22%23cedce1%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23cedce1%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%22-2.4%22%20y1%3D%220%22%20x2%3D%22-2.4%22%20y2%3D%22304%22%20stroke%3D%22%2378949e%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%222.4%22%20y1%3D%220%22%20x2%3D%222.4%22%20y2%3D%22304%22%20stroke%3D%22%2378949e%22%20stroke-width%3D%22.65%22%2F%3E%3Cg%20transform%3D%22translate(0%20304)%22%20%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%221.5%22%20fill%3D%22%23cedce1%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #cedce1;
      --slider-progress-width: 1.2px;
      --slider-accent: #cedce1;
      --slider-edge: #78949e;
    }

    :host([data-theme=peach]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23a8cde8%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cg%20transform%3D%22scale(0.375)%22%3E%3Cg%20transform%3D%22translate(-32%20-32)%22%20fill%3D%22%23fff%22%20stroke%3D%22%238fb2ce%22%20stroke-width%3D%221.7%22%3E%3Cpath%20d%3D%22M17%2025C21%2019%2027%2018%2032%2019C38%2018%2044%2020%2047%2025C51%2027%2056%2026%2060%2028C65%2031%2062%2042%2056%2042C51%2042%2048%2038%2046%2034C48%2043%2042%2047%2032%2046C22%2047%2016%2043%2018%2034C15%2039%2011%2042%207%2042C1%2042-1%2032%203%2028C7%2026%2012%2027%2017%2025Z%22%2F%3E%3Cellipse%20fill%3D%22%23f3c5d6%22%20stroke%3D%22none%22%20cx%3D%2222%22%20cy%3D%2238%22%20rx%3D%223.3%22%20ry%3D%221.8%22%2F%3E%3Cellipse%20fill%3D%22%23f3c5d6%22%20stroke%3D%22none%22%20cx%3D%2242%22%20cy%3D%2238%22%20rx%3D%223.3%22%20ry%3D%221.8%22%2F%3E%3Cellipse%20fill%3D%22%23668fb5%22%20stroke%3D%22none%22%20cx%3D%2225%22%20cy%3D%2232%22%20rx%3D%221.8%22%20ry%3D%222.8%22%2F%3E%3Cellipse%20fill%3D%22%23668fb5%22%20stroke%3D%22none%22%20cx%3D%2239%22%20cy%3D%2232%22%20rx%3D%221.8%22%20ry%3D%222.8%22%2F%3E%3Cpath%20fill%3D%22none%22%20stroke%3D%22%23668fb5%22%20stroke-width%3D%221.8%22%20d%3D%22M29%2037C29%2040%2032%2040%2032%2037C32%2040%2035%2040%2035%2037%22%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23a8cde8%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cellipse%20cx%3D%220%22%20cy%3D%222.5%22%20rx%3D%224.7%22%20ry%3D%223.8%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%237e9dbb%22%2F%3E%3Cellipse%20cx%3D%22-4%22%20cy%3D%22-1.2%22%20rx%3D%221.6%22%20ry%3D%222.1%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%237e9dbb%22%2F%3E%3Cellipse%20cx%3D%22-1.5%22%20cy%3D%22-3.4%22%20rx%3D%221.6%22%20ry%3D%222.1%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%237e9dbb%22%2F%3E%3Cellipse%20cx%3D%221.7%22%20cy%3D%22-3.4%22%20rx%3D%221.6%22%20ry%3D%222.1%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%237e9dbb%22%2F%3E%3Cellipse%20cx%3D%224.2%22%20cy%3D%22-1%22%20rx%3D%221.6%22%20ry%3D%222%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%237e9dbb%22%2F%3E%3Cellipse%20cx%3D%220%22%20cy%3D%223%22%20rx%3D%222%22%20ry%3D%221.5%22%20fill%3D%22%23f1d0df%22%20stroke%3D%22none%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23a8cde8%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%222%22%20y2%3D%220%22%20stroke%3D%22%237e9dbb%22%20stroke-width%3D%22.6%22%2F%3E%3Cg%20transform%3D%22translate(4%200)%22%20%3E%3Cpath%20d%3D%22M0%20-2.5%200.8%20-0.8%202.5%200%200.8%200.8%200%202.5%20-0.8%200.8%20-2.5%200%20-0.8%20-0.8Z%22%20fill%3D%22%23d9efff%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23a8cde8%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-1.8%22%20y%3D%220%22%20width%3D%223.6%22%20height%3D%22304%22%20rx%3D%221.8%22%20fill%3D%22%233e586d%22%20stroke%3D%22%238ba9c1%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #b4def7;
      --slider-progress-width: 3.6px;
      --slider-accent: #a8cde8;
      --slider-edge: #7e9dbb;
    }

    :host([data-scene-mode=light]:is([data-theme=simple],[data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets])) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2359675f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%225.5%22%20fill%3D%22%2359675f%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2359675f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-3.5%22%20y%3D%22-6%22%20width%3D%227%22%20height%3D%2212%22%20rx%3D%223.5%22%20fill%3D%22%23d7ded9%22%20stroke%3D%22%238a978e%22%20stroke-width%3D%22.8%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2359675f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-2.5%205%200%200%202.5Z%22%20fill%3D%22%2359675f%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2359675f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-0.6%22%20y%3D%220%22%20width%3D%221.2%22%20height%3D%22304%22%20rx%3D%220.6%22%20fill%3D%22%23edf2ed%22%20stroke%3D%22%238a978e%22%20stroke-width%3D%22.65%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #59675f;
      --slider-progress-width: 1.2px;
      --slider-accent: #59675f;
      --slider-edge: #8a978e;
    }

    :host([data-scene-mode=light][data-theme=game]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2349627f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-10%206%200%200%2010-6%200Z%22%20fill%3D%22%23f1f6fa%22%20stroke%3D%22%2349627f%22%20%2F%3E%3Cpath%20d%3D%22M0-10%203%200%200%2010Z%22%20fill%3D%22%2349627f%22%20stroke%3D%22none%22%20%2F%3E%3Cpath%20d%3D%22M-6%200H6%22%20fill%3D%22none%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M-10-3V-7H-7M7%207H10V3%22%20fill%3D%22none%22%20stroke%3D%22%239bafc3%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2349627f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%224.5%22%20fill%3D%22%23b7d2ed%22%20stroke%3D%22%2349627f%22%20%2F%3E%3Ccircle%20cx%3D%22-1.2%22%20cy%3D%22-1.2%22%20r%3D%221.3%22%20fill%3D%22%23f8fcff%22%20stroke%3D%22none%22%20%2F%3E%3Cpath%20d%3D%22M-7%200H-5.5M5.5%200H7M-2%205.5%200%207%202%205.5%22%20fill%3D%22none%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.9%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2349627f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%220%22%20y1%3D%22-2.5%22%20x2%3D%220%22%20y2%3D%223%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.7%22%2F%3E%3Cpath%20d%3D%22M0-2.5H5L3.5%200H0Z%22%20fill%3D%22%2349627f%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%2349627f%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-0.9%22%20y%3D%220%22%20width%3D%221.8%22%20height%3D%22304%22%20rx%3D%220.9%22%20fill%3D%22%23f1f6fa%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%227%22%20x2%3D%226%22%20y2%3D%227%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%2229%22%20x2%3D%225%22%20y2%3D%2229%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%2251%22%20x2%3D%225%22%20y2%3D%2251%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%2273%22%20x2%3D%225%22%20y2%3D%2273%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%2295%22%20x2%3D%226%22%20y2%3D%2295%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22117%22%20x2%3D%225%22%20y2%3D%22117%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22139%22%20x2%3D%225%22%20y2%3D%22139%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22161%22%20x2%3D%225%22%20y2%3D%22161%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22183%22%20x2%3D%226%22%20y2%3D%22183%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22205%22%20x2%3D%225%22%20y2%3D%22205%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22227%22%20x2%3D%225%22%20y2%3D%22227%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22249%22%20x2%3D%225%22%20y2%3D%22249%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%223%22%20y1%3D%22271%22%20x2%3D%226%22%20y2%3D%22271%22%20stroke%3D%22%239bafc3%22%20stroke-width%3D%22.65%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #49627f;
      --slider-progress-width: 1.8px;
      --slider-accent: #49627f;
      --slider-edge: #9bafc3;
    }

    :host([data-scene-mode=light][data-theme=sf]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23126a76%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%227%22%20fill%3D%22%23ecf7f8%22%20stroke%3D%22%23539eaa%22%20%2F%3E%3Cg%20transform%3D%22rotate(0)%22%3E%3Cellipse%20cx%3D%220%22%20cy%3D%220%22%20rx%3D%2211%22%20ry%3D%224%22%20fill%3D%22none%22%20stroke%3D%22%23126a76%22%2F%3E%3C%2Fg%3E%3Ccircle%20cx%3D%220%22%20cy%3D%220%22%20r%3D%222%22%20fill%3D%22%23126a76%22%20stroke%3D%22none%22%20%2F%3E%3Cpath%20d%3D%22M-3-7Q4-12%207-5%22%20fill%3D%22none%22%20stroke%3D%22%23126a76%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23126a76%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M0-7%205-1%203%205-1%207-5%201-3-5Z%22%20fill%3D%22%2355b9ba%22%20stroke%3D%22%23126a76%22%20%2F%3E%3Cpath%20d%3D%22M0-5%202%200-1%204-2-1Z%22%20fill%3D%22%23c5fff3%22%20stroke%3D%22none%22%20%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23126a76%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%222%22%20y2%3D%220%22%20stroke%3D%22%23539eaa%22%20%2F%3E%3Cpath%20d%3D%22M2-2H6V2H2Z%22%20fill%3D%22%23ecf7f8%22%20stroke%3D%22%23126a76%22%20stroke-width%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23126a76%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%22-1.5%22%20y1%3D%220%22%20x2%3D%22-1.5%22%20y2%3D%22304%22%20stroke%3D%22%23539eaa%22%20stroke-width%3D%22.65%22%2F%3E%3Cline%20x1%3D%221.5%22%20y1%3D%220%22%20x2%3D%221.5%22%20y2%3D%22304%22%20stroke%3D%22%23539eaa%22%20stroke-width%3D%22.65%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #126a76;
      --slider-progress-width: 1.2px;
      --slider-accent: #126a76;
      --slider-edge: #539eaa;
    }

    :host([data-scene-mode=light][data-theme=glass]) .chronicle {
      --slider-cap: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%233c657b%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cg%20transform%3D%22scale(0.375)%22%3E%3Cg%20transform%3D%22translate(-32%20-32)%22%20fill%3D%22%23ffffffc9%22%20stroke%3D%22%233c657b%22%20stroke-width%3D%223%22%3E%3Ccircle%20cx%3D%2232%22%20cy%3D%2232%22%20r%3D%2223%22%2F%3E%3Ccircle%20cx%3D%2232%22%20cy%3D%2232%22%20r%3D%2214%22%2F%3E%3Cpath%20d%3D%22M18%2020Q23%2012%2034%2013%22%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-grip: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%233c657b%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cellipse%20cx%3D%220%22%20cy%3D%220%22%20rx%3D%224.6%22%20ry%3D%225.4%22%20fill%3D%22%23d9f1ff55%22%20stroke%3D%22%233c657b%22%2F%3E%3Cellipse%20cx%3D%22-1.2%22%20cy%3D%22-1.3%22%20rx%3D%221.3%22%20ry%3D%222.2%22%20fill%3D%22%23ffffff66%22%20stroke%3D%22none%22%2F%3E%3Cpath%20d%3D%22M-2.5%202.5Q1%204.5%203%201.8%22%20fill%3D%22none%22%20stroke%3D%22%237695a2%22%20stroke-width%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-marker: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%233c657b%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cline%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%22-2%22%20y2%3D%220%22%20stroke%3D%22%237695a2%22%20stroke-width%3D%22.65%22%2F%3E%3Cg%20transform%3D%22translate(-5%200)%22%20%3E%3Cpath%20d%3D%22M0-2%204%200%200%202Z%22%20fill%3D%22%23d8efff88%22%20stroke%3D%22%233c657b%22%20stroke-width%3D%22.65%22%2F%3E%3C%2Fg%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-rail: url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%233c657b%22%20stroke-width%3D%221%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20x%3D%22-1.5%22%20y%3D%220%22%20width%3D%223%22%20height%3D%22304%22%20rx%3D%221.5%22%20fill%3D%22%23e4f5ff12%22%20stroke%3D%22%237695a2%22%20stroke-width%3D%22.6%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --slider-progress: #3c657b;
      --slider-progress-width: 1.2px;
      --slider-accent: #3c657b;
      --slider-edge: #7695a2;
    }

    /* 피스톤 아래의 약액을 표시하고, 눈금과 바늘은 그 위에 그린다. */
    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])[data-theme=menhera]) .chronicle-spine::before {
      width: 4px;
      background: linear-gradient(to bottom,transparent 0 1.3%,#e891b7 1.3% 92.8%,transparent 92.8%);
    }

    :host(:not([data-theme=kowloon]):not([data-theme=chuhan])[data-theme=menhera]) .chronicle-spine::after {
      content: '';
      position: absolute;
      inset: 0 auto 0 50%;
      width: 14px;
      height: 100%;
      transform: translateX(-50%);
      background: var(--slider-rail) center / 14px 100% no-repeat;
      pointer-events: none;
      z-index: 2;
    }

    .bookmark-tooltip {
      display: none;
      position: absolute;
      left: calc(100% + 4px);
      top: 50%;
      transform: translateY(-50%);
      max-width: min(180px,calc(100vw - 60px));
      padding: 2px 6px;
      border: 1px solid var(--turn-edge,#96805a);
      border-radius: 3px;
      background: var(--turn-paper,#263036);
      color: var(--turn-accent,#e4cfa4);
      font: 11px/1.35 'Segoe UI','Malgun Gothic',sans-serif;
      text-shadow: none;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .bookmark-marker.is-active .bookmark-tooltip,
    :host([data-bookmark-overview]) .bookmark-tooltip { display: block; }
    :host([data-theme=sf]) .bookmark-tooltip,
    :host([data-theme=neon]) .bookmark-tooltip { border-radius: 0; }
    :host([data-theme=glass]) .bookmark-tooltip { backdrop-filter: blur(12px); }
    :host([data-theme=menhera]) .bookmark-tooltip,
    :host([data-theme=peach]) .bookmark-tooltip { border-radius: 8px; }
    :host([data-theme=kowloon]) .bookmark-tooltip { border-radius: 0; }
    :host([data-theme=chuhan]) .bookmark-tooltip { border-radius: 1px; }
    .bookmark-popover {
      position: fixed;
      box-sizing: border-box;
      width: min(220px,calc(100vw - 64px));
      max-height: min(360px,calc(100dvh - 32px));
      overflow: auto;
      padding: 8px;
      border: 1px solid var(--turn-edge,#96805a);
      border-radius: 4px;
      background: var(--turn-paper,#263036);
      color: var(--turn-accent,#e4cfa4);
      box-shadow: 0 8px 24px #0006,inset 0 0 0 3px #0002;
      z-index: 7;
      font: 12px/1.5 'Segoe UI','Malgun Gothic',sans-serif;
      color-scheme: dark;
    }
    .bookmark-popover button, .bookmark-popover input { font: inherit; }
    .bookmark-popover button { color: inherit; cursor: pointer; }
    .bookmark-popover input {
      box-sizing: border-box;
      width: 100%;
      margin: 4px 0 8px;
      padding: 5px 6px;
      color: inherit;
      background: #8881;
      border: 1px solid var(--turn-edge,#96805a);
      border-radius: 3px;
    }
    .bookmark-popover-actions { display: flex; justify-content: flex-end; gap: 8px; }
    .bookmark-popover-actions button {
      padding: 5px 12px;
      border: 1px solid var(--turn-edge,#96805a);
      border-radius: 3px;
      background: #8882;
    }
    .bookmark-popover :focus-visible { outline: 2px solid var(--turn-accent,#e4cfa4); outline-offset: 2px; }
    :host([data-theme=ashen]), :host([data-theme=grave]) {
      --turn-paper: #232329;
      --turn-accent: #e2c99a;
      --turn-edge: #a58b60;
    }
    :host([data-theme=game]) .bookmark-popover { border-radius: 12px; border-width: 2px; }
    :host([data-theme=sf]) .bookmark-popover { border-radius: 0; box-shadow: inset 3px 0 var(--turn-accent),0 0 12px #39c2bc44; }
    :host([data-theme=glass]) .bookmark-popover { border-radius: 14px; backdrop-filter: blur(16px); }
    :host([data-theme=ashen]) .bookmark-popover,
    :host([data-theme=grave]) .bookmark-popover { border-style: double; border-width: 3px; }
    :host([data-theme=neon]) .bookmark-popover { border-radius: 0; box-shadow: 4px 4px #473b62; font-family: Consolas,'Malgun Gothic',monospace; }
    :host([data-theme=menhera]) .bookmark-popover { border-radius: 12px; outline: 1px dashed var(--turn-edge); outline-offset: -5px; }
    :host([data-theme=telegram]) .bookmark-popover { border-width: 3px; box-shadow: inset 0 0 0 2px #16130f,0 3px 12px #0007; }
    :host([data-theme=aurora]) .bookmark-popover { border-radius: 3px 3px 14px 14px; }
    :host([data-theme=peach]) .bookmark-popover { border-radius: 18px; color-scheme: light; box-shadow: 0 3px #a8bec755,0 8px 24px #0002; }
    :host([data-theme=kowloon]) .bookmark-popover { border-radius: 0; }
    :host([data-theme=chuhan]) .bookmark-popover { border-radius: 1px; border-width: 1px 0; }
    :host([data-scene-mode=light][data-theme=game]) .bookmark-popover,
    :host([data-scene-mode=light][data-theme=sf]) .bookmark-popover,
    :host([data-scene-mode=light][data-theme=glass]) .bookmark-popover,
    :host([data-scene-mode=light][data-theme=chuhan]) .bookmark-popover,
    :host([data-scene-mode=light][data-theme=kowloon]) .bookmark-popover { color-scheme: light; }

    .bookmark-tools { display: flex; justify-content: flex-end; align-items: center; gap: 2px; margin: 0 0 3px; }
    .bookmark-room-title { display: flex; align-items: center; min-width: 0; gap: 2px; }
    .bookmark-tools .bookmark-room-title { flex: 1; margin-right: auto; }
    .bookmark-room-title .text-input { width: 100%; min-width: 0; padding: 4px; }
    .bookmark-row {
      display: grid;
      grid-template-columns: 5ch minmax(0,1fr) 28px 28px;
      align-items: center;
      gap: 5px;
      min-height: 34px;
      border-bottom: 1px solid #81704a44;
    }
    .bookmark-row input[type=checkbox] { display: none; margin: 0; accent-color: #c5a771; }
    .is-selecting .bookmark-row { grid-template-columns: 16px 5ch minmax(0,1fr); }
    .is-selecting .bookmark-row input[type=checkbox] { display: block; }
    .is-selecting .bookmark-row > .bookmark-icon { display: none; }
    .bookmark-turn { font-variant-numeric: tabular-nums; color: #c5a771; white-space: nowrap; }
    .bookmark-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bookmark-row .text-input { width: 100%; min-width: 0; padding: 4px; }
    .bookmark-icon { display: inline-grid; place-items: center; width: 28px; height: 32px; padding: 4px; flex-shrink: 0; }
    .bookmark-icon svg { width: 16px; height: 16px; }
    .bookmark-icon:hover { background: #c5a77122; }
    .bookmark-empty { margin: 12px 0; color: #9ca89e; font-size: 12px; }
    .bookmark-browser,
    .pattern-editor {
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%,-50%);
      width: min(620px,calc(100vw - 40px));
      max-height: calc(100dvh - 80px);
      overflow: auto;
      box-sizing: border-box;
      padding: 14px;
      background: #1b2229;
      border: 1px solid #a58b60;
      border-radius: 5px;
      box-shadow: 0 12px 36px #0009;
      z-index: 5;
    }
    .bookmark-browser-heading { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
    .bookmark-browser-heading strong { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .bookmark-room-row { display: flex; align-items: center; gap: 8px; border-bottom: 1px solid #81704a44; }
    .bookmark-room-open { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12px; text-align: left; padding: 12px 0; }
    .bookmark-room-open span { flex: 1; overflow-wrap: anywhere; }
    .bookmark-room-open small { white-space: nowrap; color: #c5a771; }

    /* 설정창 공용 프레임과 대분류 탭. */
    .settings-scrim {
      position: fixed;
      inset: 52px 0 0;
      background: #060b10a8;
      backdrop-filter: blur(3px);
      display: grid;
      place-items: center;
      z-index: 20;
      padding: 18px 22px;
    }

    .cc-ui.focus-window {
      width: min(1180px,100%);
      height: min(850px,calc(100dvh - 90px));
      display: flex;
      flex-direction: column;
      overflow: hidden;
      --inset: 22px;
    }

    .focus-window .window-header {
      padding-top: 13px;
      padding-bottom: 12px;
      min-height: 72px;
    }

    .focus-window h1 {
      font-size: 22px;
    }

    .header-end {
      display: flex;
      align-items: center;
      gap: 20px;
    }

    .local-label {
      color: #9ca89e;
      font-size: 10px;
    }

    .focus-window .header-end .icon-button {
      border: 1px solid #74674d;
      background: var(--plate);
      font-size: 23px;
      width: 28px;
      height: 28px;
    }

    .settings-tabs {
      display: flex;
      align-items: stretch;
      padding: 0 22px;
      border-bottom: 1px solid #81704a66;
      background: #111a2180;
      min-height: 39px;
      flex-shrink: 0;
    }

    .settings-tabs [role=tab] {
      padding: 9px 22px;
      font-size: 11px;
      color: #8e9a9e;
      border-bottom: 2px solid transparent;
    }

    .settings-tabs [aria-selected=true] {
      color: #efd5a2;
      border-bottom-color: #c5a771;
      background: linear-gradient(0deg,#c5a77119,transparent);
    }

    .settings-tabs > span {
      margin-left: auto;
      color: #78868a;
      font-size: 10px;
      align-self: center;
    }

    .focus-window .window-footer {
      padding-top: 9px;
      padding-bottom: 9px;
      min-height: 52px;
    }

    .footer-actions {
      display: flex;
      gap: 7px;
    }

    .immersion-actions, .always-on-option {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .always-on-option {
      font-size: 11px;
      color: #c5ceca;
      white-space: nowrap;
    }

    .section-icon {
      color: #c1a777;
      font-size: 8px;
    }

    .theme-font-control {
      display: grid;
      grid-template-columns: 52px minmax(0, 1fr) auto;
      align-items: center;
      gap: 12px;
      margin-top: 10px;
    }

    .theme-font-control label,
    .theme-font-field .field-caption {
      color: #c1a777;
      font: 600 10px/1.5 'Malgun Gothic',sans-serif;
      letter-spacing: .04em;
    }

    .theme-font-field {
      display: grid;
      grid-template-columns: 52px minmax(0, 1fr);
      align-items: start;
      gap: 12px;
      margin-top: 10px;
    }

    .theme-font-field .field-caption {
      padding-top: 8px;
    }

    .cc-ui #font-name-input {
      display: block;
      width: 100%;
      box-sizing: border-box;
    }

    .font-list {
      display: grid;
      grid-template-columns: repeat(auto-fill,minmax(78px,1fr));
      gap: 5px;
    }

    .font-item {
      position: relative;
      display: grid;
    }

    .cc-ui .font-choice {
      display: grid;
      place-items: center;
      align-content: center;
      gap: 2px;
      min-height: 62px;
      padding: 6px 4px;
      border: 1px solid #56635f;
      border-radius: 2px;
      background: #131e25a3;
      color: #b9c7c6;
      min-width: 0;
    }

    .cc-ui .font-choice[aria-pressed=true] {
      border-color: #b79b67;
      background: #9e885018;
      color: #e1c89d;
    }

    .cc-ui .font-add {
      border-style: dashed;
      font-size: 18px;
      color: #8c9a99;
    }

    .font-sample {
      font-size: 17px;
      line-height: 1.2;
    }

    .font-name {
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 9px;
    }

    .cc-ui .font-item > .bookmark-icon {
      position: absolute;
      top: 1px;
      right: 1px;
      width: 20px;
      height: 20px;
      padding: 0;
      color: #8c9a99;
      font-size: 13px;
    }

    .cc-ui .font-item > .delete-confirm {
      width: auto;
      padding: 0 4px;
      font-size: 10px;
      color: #e6a08f;
      background: #1b2229;
    }

    .theme-font-control output {
      min-width: 4ch;
      color: #dac69e;
      font: 600 11px/1.5 Consolas,monospace;
      text-align: right;
    }

    #theme-font-size {
      appearance: none;
      width: 100%;
      min-width: 0;
      height: 28px;
      margin: 0;
      background: transparent;
      cursor: pointer;
    }

    #theme-font-size::-webkit-slider-runnable-track {
      height: 3px;
      background: #68715f;
      border-radius: 2px;
    }

    #theme-font-size::-webkit-slider-thumb {
      appearance: none;
      width: 13px;
      height: 13px;
      margin-top: -5px;
      border: 1px solid #e4d0a0;
      border-radius: 2px;
      background: #bba16c;
    }

    #theme-font-size::-moz-range-track {
      height: 3px;
      background: #68715f;
      border-radius: 2px;
    }

    #theme-font-size::-moz-range-thumb {
      width: 11px;
      height: 11px;
      border: 1px solid #e4d0a0;
      border-radius: 2px;
      background: #bba16c;
    }

    /* 몰입 화면 옵션. */
    .setting-line {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 37px;
      font-size: 11px;
      color: #c5ceca;
      border-bottom: 1px solid #63706a1a;
    }

    .setting-line small {
      color: #7d8d91;
      display: block;
      font-size: 9px;
    }

    .switch {
      appearance: none;
      width: 29px;
      height: 15px;
      border: 1px solid #68716b;
      background: #101820;
      border-radius: 9px;
      position: relative;
      flex-shrink: 0;
      cursor: pointer;
      margin: 0;
    }

    .switch::after {
      content: '';
      position: absolute;
      top: 2px;
      left: 2px;
      width: 9px;
      height: 9px;
      background: #718086;
      border-radius: 50%;
      transition: transform .12s;
    }

    .switch:checked {
      background: #b3975c55;
      border-color: #c8ac75;
    }

    .switch:checked::after {
      background: #e5ce9f;
      transform: translateX(14px);
    }

    /* 대사 인식 패턴과 대사 형식 변환기. */
    .preset-list {
      display: grid;
      grid-template-columns: repeat(2,minmax(0,1fr));
      gap: 5px;
    }

    .preset-item {
      position: relative;
      display: grid;
    }

    .cc-ui .preset-item .preset-choice {
      padding-right: 58px;
    }

    .preset-item .preset-choice[aria-pressed=true]::after {
      right: 42px;
    }

    .cc-ui .preset-item.is-editable .preset-choice {
      padding-right: 116px;
    }

    .preset-item.is-editable .preset-choice[aria-pressed=true]::after {
      right: 100px;
    }

    .preset-item:has(.link-count[open]) {
      z-index: 2;
    }

    .cc-ui .link-count {
      position: relative;
      display: grid;
      place-items: center;
      height: 32px;
      margin-right: 2px;
      border: 0;
      background: none;
    }

    .cc-ui .link-badge {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      min-width: 0;
      min-height: 0;
      height: 20px;
      padding: 0 6px 0 5px;
      border: 1px solid #6d755f66;
      border-radius: 10px;
      background: none;
      box-shadow: none;
      color: #c5a771;
      font: 10px/1 Consolas,monospace;
      font-weight: 400;
    }

    .cc-ui .link-badge svg {
      width: 11px;
      height: 11px;
    }

    .cc-ui .link-count.is-empty .link-badge {
      color: #5d6b6c;
      border-color: #56635f40;
    }

    .cc-ui .link-count summary::-webkit-details-marker {
      display: none;
    }

    .cc-ui .link-count summary:hover,
    .cc-ui .link-count[open] summary {
      border-color: #b79b67;
      background: #c5a77118;
      box-shadow: none;
    }

    .link-list {
      position: absolute;
      top: 100%;
      right: 0;
      z-index: 3;
      width: max-content;
      max-width: 240px;
      max-height: 200px;
      overflow: auto;
      margin: 2px 0 0;
      padding: 6px 10px;
      list-style: none;
      background: #1b2229;
      border: 1px solid #a58b60;
      border-radius: 3px;
      box-shadow: 0 6px 18px #0008;
      font: 11px/1.7 'Malgun Gothic',sans-serif;
      color: #c8d3cc;
      overflow-wrap: anywhere;
    }

    .preset-item .preset-choice code {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 3;
      overflow: hidden;
      overflow-wrap: anywhere;
    }

    .preset-tools {
      position: absolute;
      top: 50%;
      right: 4px;
      transform: translateY(-50%);
      display: flex;
      gap: 2px;
    }

    .cc-ui .preset-tools .delete-confirm {
      width: auto;
      padding: 4px 6px;
      font-size: 10px;
      color: #e6a08f;
    }

    .cc-ui .preset-add {
      text-align: center;
      border-style: dashed;
    }

    .pattern-editor-error:empty {
      display: none;
    }

    .pattern-editor-error {
      color: #e6a08f;
    }

    .pattern-editor-actions {
      display: flex;
      justify-content: flex-end;
      gap: 6px;
      margin-top: 8px;
    }

    .cc-ui .preset-choice {
      text-align: left;
      border: 1px solid #56635f;
      padding: 7px 10px;
      background: #131e25a3;
      border-radius: 2px;
      position: relative;
    }

    .preset-choice strong {
      display: block;
      font-size: 10px;
      font-weight: 500;
      color: #b9c7c6;
    }

    .preset-choice code {
      display: block;
      font-size: 9px;
      color: #748b93;
      margin-top: 3px;
      white-space: pre-line;
      line-height: 1.5;
    }

    .preset-choice[aria-pressed=true] {
      border-color: #b79b67;
      background: #9e885018;
    }

    .preset-choice[aria-pressed=true]::after {
      content: '✓';
      position: absolute;
      top: 6px;
      right: 9px;
      color: #d8bb7e;
    }

    .preset-choice[aria-pressed=true] strong {
      color: #e1c89d;
    }

    .pattern-editor {
      width: min(420px,calc(100vw - 40px));
      font-size: 10px;
      color: #a5b4b4;
    }

    .cc-ui .template-input {
      display: block;
      width: 100%;
      box-sizing: border-box;
      min-height: 90px;
      height: 90px;
      resize: vertical;
      font: 10px/1.6 Consolas,monospace;
      overflow-wrap: anywhere;
    }

    .template-help {
      display: block;
      margin: 5px 0;
      font-size: 9px;
      line-height: 1.8;
      overflow-wrap: anywhere;
    }

    .template-help code {
      color: #dcc79c;
    }

    /* 테마 선택, 화자 이미지, 미리보기. */
    .theme-picker {
      display: grid;
      grid-template-columns: repeat(3,minmax(0,1fr));
      gap: 5px;
    }

    .cc-ui .theme-choice {
      min-height: 30px;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 3px 6px;
      border: 1px solid #54605b;
      background: #172129;
      border-radius: 2px;
      font-size: 9px;
      color: #aeb8b5;
      white-space: nowrap;
    }

    .theme-choice[aria-pressed=true] {
      border-color: #d0b27a;
      color: #efdaad;
      background: #b79c5d1c;
    }

    .theme-art {
      flex-shrink: 0;
      display: grid;
      place-items: center;
      width: 23px;
      height: 21px;
      color: #c8b486;
      font: 16px Georgia,serif;
      border-radius: 2px;
      background: #111a22;
    }

    .theme-art:is(.simple,.initial,.log,.quote,.brackets) {
      color: inherit;
      font: inherit;
      background: none;
    }

    .theme-art.game {
      background: #2c3540;
      color: #bfcfe1;
    }

    .theme-art.sf {
      background: repeating-linear-gradient(0deg,#11474d 0 1px,#092d35 1px 3px);
      color: #7ffff2;
    }

    .theme-art.glass {
      background: linear-gradient(135deg,#79adcd44,#d2a4c522);
      color: #c7e8fb;
    }

    .theme-art.ashen {
      background: #20211f;
      color: #bda26c;
    }

    .theme-art.neon {
      background: #222935;
      color: #b8e870;
    }

    .theme-art.menhera {
      background: #3c2439;
      color: #ff9cc7;
    }

    .theme-art.grave {
      background: #20211f;
      color: #c8af78;
    }

    .theme-art.telegram {
      background: #29251f;
      color: #c5a36f;
    }

    .theme-art.aurora {
      background: #354953;
      color: #dbe8b7;
    }

    .theme-art.peach {
      background: #dceaf0;
      color: #557d8f;
    }

    .theme-art.kowloon {
      background: #4e1c1e;
      color: #e9b75a;
      font: 15px Georgia,serif;
    }

    .theme-art.chuhan {
      background: #ecebe5;
      color: #a8302a;
      font: 700 13px 'Batang',serif;
      box-shadow: inset 3px 0 #5a4a3c,inset -3px 0 #5a4a3c;
    }

    /* 테마 대상 행: 슬라이더바·패턴마다 같은 열 너비로 이름 · 패턴 · 테마 버튼 · 해제를 놓는다. */
    .theme-section {
      position: relative;
    }

    .theme-targets {
      display: grid;
      gap: 4px;
    }

    .theme-target {
      display: grid;
      grid-template-columns: 62px minmax(0, 1fr) 140px 28px;
      align-items: center;
      gap: 6px;
      min-height: 32px;
      padding: 2px 2px 2px 10px;
      border: 1px solid #54605b;
      border-radius: 2px;
      background: #172129;
    }

    .theme-target-label {
      color: #c1a777;
      font: 600 10px 'Malgun Gothic',sans-serif;
      white-space: nowrap;
    }

    .cc-ui .theme-target-detail {
      min-width: 0;
      overflow: hidden;
      padding: 4px 0;
      color: #8fa3a8;
      font: 10px Consolas,monospace;
      text-align: left;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    .cc-ui button.theme-target-detail:hover {
      color: #e1c89d;
      text-decoration: underline dotted;
    }

    .cc-ui .theme-target-theme {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      padding: 2px 6px 2px 3px;
      border: 1px solid #54605b;
      border-radius: 2px;
      background: #111a22;
      color: #dce3df;
      font-size: 10px;
    }

    .theme-target-theme[aria-expanded=true] {
      border-color: #d0b27a;
      background: #b79c5d1c;
    }

    .theme-target-name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-align: left;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    .theme-target-caret {
      color: #c5a771;
      font-size: 9px;
    }

    .cc-ui .theme-target-add {
      min-height: 30px;
      border: 1px dashed #56635f;
      border-radius: 2px;
      color: #c5a771;
      font-size: 10px;
    }

    .theme-popover {
      position: absolute;
      left: 0;
      right: 0;
      z-index: 4;
      padding: 8px;
      background: #1b2229;
      border: 1px solid #a58b60;
      border-radius: 3px;
      box-shadow: 0 8px 22px #000a;
    }

    .theme-popover-title {
      margin: 0 0 6px 2px;
      color: #c1a777;
      font: 600 10px 'Malgun Gothic',sans-serif;
    }

    .theme-targets + .theme-popover + .theme-font-control {
      margin-top: 12px;
    }

    /* 대사 패턴 관리 창: 제목줄과 하단 버튼은 고정, 목록만 스크롤한다. */
    .pattern-manager {
      display: flex;
      flex-direction: column;
      width: min(640px, calc(100vw - 40px));
      padding: 0;
      overflow: hidden;
    }

    .pattern-manager-heading,
    .pattern-manager-footer {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
      padding: 8px 10px 8px 16px;
      background: #141b21;
    }

    .pattern-manager-heading {
      justify-content: space-between;
      border-bottom: 1px solid #81704a88;
    }

    .pattern-manager-heading strong {
      color: #e1c89d;
      font-size: 13px;
    }

    .cc-ui .pattern-manager-heading .icon-button {
      width: 30px;
      height: 30px;
      border: 1px solid #74674d;
      background: var(--plate);
      font-size: 22px;
    }

    .pattern-manager-footer {
      border-top: 1px solid #81704a88;
    }

    .pattern-manager-status {
      flex: 1;
      min-width: 0;
      color: #9ca89e;
      font-size: 10px;
    }

    .pattern-manager .preset-list {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: 10px 14px;
      align-content: start;
    }

    /* 도구는 카드 윗줄 오른쪽에 두고 형식 미리보기는 카드 너비를 다 쓴다. 선택은 테두리로 표시한다. */
    .cc-ui .pattern-manager .preset-item .preset-choice {
      padding-right: 10px;
    }

    .pattern-manager .preset-item .preset-choice strong {
      min-height: 24px;
      padding-right: 52px;
    }

    .pattern-manager .preset-item.is-editable .preset-choice strong {
      padding-right: 112px;
    }

    .pattern-manager .preset-tools {
      top: 3px;
      transform: none;
    }

    .pattern-manager .preset-choice[aria-pressed=true] {
      border-color: #d0b27a;
      box-shadow: inset 0 0 0 1px #d0b27a;
    }

    .pattern-manager .preset-choice[aria-pressed=true]::after {
      content: none;
    }

    .preset-in-use {
      margin-left: 6px;
      padding: 0 5px;
      border: 1px solid #b79b6788;
      border-radius: 8px;
      color: #d8bb7e;
      font-size: 9px;
      font-weight: 400;
    }

    .theme-art:is(.imessage,.kakao,.discord,.gamechat) {
      font: 700 12px/1 'Malgun Gothic',sans-serif;
    }

    .theme-art.imessage {
      background: #0a84ff;
      color: #fff;
    }

    .theme-art.kakao {
      background: #fee500;
      color: #3c1e1e;
      font-size: 7px;
    }

    .theme-art.discord {
      background: #5865f2;
      color: #fff;
    }

    .theme-art.gamechat {
      background: #0b0f19;
      color: #d9b878;
      box-shadow: inset 0 0 0 1px #b8975a88;
    }

    .speaker-form {
      display: flex;
      gap: 5px;
    }

    .cc-ui .speaker-form input {
      width: 0;
      flex: 1;
      min-width: 0;
      height: 28px;
      padding: 4px 7px;
      font-size: 10px;
    }

    .speaker-form .button {
      min-height: 28px;
      padding: 3px 7px;
      font-size: 9px;
      white-space: nowrap;
    }

    .speaker-help {
      display: block;
      color: #84979b;
      font-size: 8px;
      margin: 5px 0 8px;
      white-space: nowrap;
    }

    .speaker-list {
      display: grid;
      grid-template-columns: repeat(auto-fill,minmax(64px,1fr));
      gap: 6px;
    }

    .speaker-card {
      position: relative;
      min-width: 0;
    }

    .cc-ui .speaker-edit {
      display: grid;
      gap: 3px;
      width: 100%;
      padding: 3px;
      background: #111c23;
      border: 1px solid #6d755f33;
    }

    .cc-ui .speaker-edit:hover {
      border-color: #b79b6788;
    }

    .speaker-thumb {
      width: 100%;
      aspect-ratio: 1;
      object-fit: cover;
      background: repeating-conic-gradient(#354247 0% 25%,#27333a 0% 50%) 0/8px 8px;
    }

    .speaker-name {
      font-size: 10px;
      color: #c8d3cc;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .cc-ui .speaker-remove {
      position: absolute;
      top: 4px;
      right: 4px;
      width: 18px;
      height: 18px;
      padding: 0;
      border-radius: 2px;
      background: #0d151bcc;
      color: #c8d3cc;
      font-size: 13px;
      line-height: 18px;
    }

    .sample-section {
      margin-top: 8px;
    }

    .sample-heading {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 7px;
    }

    .sample-heading h2 {
      color: #b9c5c3;
      font-size: 11px;
    }

    .sample-heading span {
      color: #acc695;
      font-size: 9px;
    }

    .dialogue-preview {
      min-height: 140px;
      padding: 10px 15px;
      background: radial-gradient(ellipse at 50% 0,#57604a14,transparent),#101a21;
      border: 1px solid #59645b55;
      margin-bottom: 9px;
      display: flex;
      align-items: center;
    }

    .dialogue-preview > * {
      width: 100%;
    }

    .cc-ui .sample-input {
      height: 88px;
      resize: vertical;
      font: 10px/1.7 Consolas,'Malgun Gothic',sans-serif;
      color: #b1c5c5;
    }

    /* 실제 대사 렌더러. 각 테마의 다크·라이트 색상을 이 아래에서 정의한다. */
    .dialogue {
      --paper: #232a32;
      --ink: #e5e9ed;
      --secondary: #c7cfd7;
      --subtle: #adb8c3;
      --edge: #53606c;
      --edge-soft: #53606c66;
      --accent: #c3d2df;
      --wash: #c3d2df0a;
      position: relative;
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 13px 0;
      padding: 9px 12px;
      color: var(--ink);
      font-size: calc(13px * var(--dialogue-font-scale, 1));
      background: var(--paper);
      border: 1px solid var(--edge);
      isolation: isolate;
    }

    [data-scene-mode=light] .dialogue {
      --paper: #f8f9fa;
      --ink: #28343d;
      --secondary: #46535f;
      --subtle: #586671;
      --edge: #a9b4be;
      --edge-soft: #a9b4be66;
      --accent: #455e71;
      --wash: #455e7108;
    }

    .dialogue-body {
      flex: 1;
      min-width: 0;
      position: relative;
      z-index: 1;
    }

    .dialogue-name {
      display: flex;
      align-items: baseline;
      gap: 7px;
      margin-bottom: 2px;
      font: 700 calc(11px * var(--dialogue-font-scale, 1))/1.5 Georgia,'Batang',serif;
      color: var(--accent);
    }

    .dialogue-name small {
      font: calc(9px * var(--dialogue-font-scale, 1)) 'Malgun Gothic',sans-serif;
      color: var(--subtle);
    }

    .dialogue-speech {
      margin: 0;
      font: calc(13px * var(--dialogue-font-scale, 1))/1.7 Georgia,'Batang',serif;
      white-space: pre-line;
      overflow-wrap: anywhere;
    }

    .dialogue-pronunciation {
      margin: 1px 0 0;
      color: var(--subtle);
      font: calc(10px * var(--dialogue-font-scale, 1))/1.5 'Malgun Gothic',sans-serif;
    }

    .dialogue-translation {
      margin: 3px 0 0;
      color: var(--secondary);
      font: calc(12px * var(--dialogue-font-scale, 1))/1.6 'Malgun Gothic',sans-serif;
      white-space: pre-line;
    }

    .speaker-portrait {
      display: block;
      width: 54px;
      height: 54px;
      flex-shrink: 0;
      object-fit: cover;
      align-self: center;
    }

    .dialogue[data-theme=simple] {
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      font-family: inherit;
      line-height: 1.7;
    }

    [data-scene-mode=light] .dialogue[data-theme=simple] .dialogue-body > * {
      color: var(--ink);
    }

    .dialogue[data-theme=simple] .speaker-portrait {
      display: none;
    }

    .dialogue[data-theme=simple] .dialogue-body {
      display: grid;
      grid-template-columns: fit-content(30%) minmax(0,1fr);
      grid-template-rows: repeat(3,auto);
      column-gap: 10px;
      overflow-wrap: anywhere;
    }

    .dialogue[data-theme=simple] .dialogue-body::before {
      content: '';
      grid-area: 1 / 2 / 4 / 3;
      border-left: 1px solid currentColor;
      opacity: .25;
      pointer-events: none;
    }

    [data-scene-mode=light] .dialogue[data-theme=simple] .dialogue-body::before {
      border-left-color: var(--ink);
    }

    .dialogue[data-theme=simple] .dialogue-name {
      display: grid;
      grid-area: 1 / 1 / 4 / 2;
      grid-template-rows: subgrid;
      align-items: start;
      gap: 0;
      margin: 0;
      color: inherit;
      font: inherit;
    }

    .dialogue[data-theme=simple] .dialogue-name small {
      grid-row: 2;
      color: inherit;
      font: inherit;
      font-size: .85em;
      opacity: .65;
    }

    .dialogue[data-theme=simple] .dialogue-speech,
    .dialogue[data-theme=simple] .dialogue-pronunciation,
    .dialogue[data-theme=simple] .dialogue-translation {
      grid-column: 2;
      margin: 0;
      padding-left: 10px;
      color: inherit;
      font: inherit;
      overflow-wrap: anywhere;
    }

    .dialogue[data-theme=simple] .dialogue-speech { grid-row: 1; }
    .dialogue[data-theme=simple] .dialogue-speech::before,
    .dialogue[data-theme=simple] .dialogue-speech::after { content: '"'; }

    .dialogue[data-theme=simple] .dialogue-pronunciation {
      grid-row: 2;
      font-size: .85em;
      opacity: .65;
    }

    .dialogue[data-theme=simple] .dialogue-translation {
      grid-row: 2;
      font-size: .92em;
    }

    .dialogue[data-theme=simple] .dialogue-body:has(.dialogue-pronunciation) .dialogue-translation { grid-row: 3; }
    .dialogue[data-theme=simple] .dialogue-body:not(:has(.dialogue-pronunciation,.dialogue-translation)) .dialogue-name {
      display: flex;
      gap: 6px;
      align-items: baseline;
    }

    .dialogue:is([data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets]) {
      --ink: #f0efea;
      --secondary: #ccd7ce;
      --subtle: #afb4af;
      align-items: flex-start;
      gap: 8px;
      padding: 0;
      border: 0;
      background: none;
      font: calc(13px * var(--dialogue-font-scale, 1))/1.6 'Instrument Sans','Malgun Gothic',sans-serif;
    }

    [data-scene-mode=light] .dialogue:is([data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets]) {
      --ink: #282925;
      --secondary: #415348;
      --subtle: #5d625b;
    }

    .dialogue:is([data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets]) .speaker-portrait {
      align-self: flex-start;
      width: 27px;
      height: 27px;
      border-radius: 50%;
    }

    .dialogue:is([data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets]) .dialogue-body {
      overflow-wrap: anywhere;
    }

    .dialogue:is([data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets])
    :is(.dialogue-name,.dialogue-speech,.dialogue-pronunciation,.dialogue-translation) { font: inherit; }

    .dialogue:is([data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets]) .dialogue-name {
      display: block;
      margin-bottom: 0;
      font-weight: 700;
    }

    .dialogue:is([data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets]) .dialogue-name small {
      margin-inline-start: .45em;
      font: inherit;
      font-size: .85em;
      font-weight: 400;
    }

    .dialogue:is([data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets]) .dialogue-pronunciation {
      margin-top: 0;
      font-size: .82em;
    }

    .dialogue:is([data-theme=initial],[data-theme=log],[data-theme=quote],[data-theme=brackets]) .dialogue-translation {
      margin-top: 0;
      font-size: .93em;
    }

    .dialogue[data-theme=initial] { --accent: #e6d1bb; --secondary: #d8cfc4; }
    [data-scene-mode=light] .dialogue[data-theme=initial] { --accent: #74462d; --secondary: #51483d; }

    .dialogue[data-theme=initial] .speaker-initial {
      display: grid;
      place-items: center;
      color: #efd1b8;
      background: #483a31;
      font: 700 12px/1 'Instrument Sans','Malgun Gothic',sans-serif;
    }

    [data-scene-mode=light] .dialogue[data-theme=initial] .speaker-initial {
      color: #74462d;
      background: #f2e4d9;
    }

    .dialogue[data-theme=log] { --accent: #b5cdb4; }
    [data-scene-mode=light] .dialogue[data-theme=log] { --accent: #3a6141; }
    .dialogue[data-theme=log] .dialogue-name { font-family: 'IBM Plex Mono',Consolas,'Malgun Gothic',monospace; }
    .dialogue[data-theme=log] .dialogue-name::before { content: '[' / ''; }
    .dialogue[data-theme=log] .dialogue-name::after { content: ']' / ''; }

    .dialogue[data-theme=log] :is(.dialogue-speech,.dialogue-pronunciation,.dialogue-translation) { padding-inline-start: 15px; }
    .dialogue[data-theme=log] .dialogue-speech { position: relative; }
    .dialogue[data-theme=log] .dialogue-speech::before {
      content: '>' / '';
      position: absolute;
      inset-inline-start: 0;
      color: var(--accent);
    }

    .dialogue[data-theme=quote] { --accent: #b0c6b8; --edge: #759d89; }
    [data-scene-mode=light] .dialogue[data-theme=quote] { --accent: #386453; --edge: #709280; }
    .dialogue[data-theme=quote] .dialogue-body {
      border-inline-start: 2px solid var(--edge);
      padding-inline-start: 13px;
    }

    .dialogue[data-theme=brackets] {
      --ink: #f4eee3;
      --secondary: #d8c7b1;
      --subtle: #c0b5a6;
      --accent: #e4cba5;
      font-family: 'Nanum Myeongjo',Batang,Georgia,serif;
      line-break: strict;
    }

    [data-scene-mode=light] .dialogue[data-theme=brackets] {
      --ink: #2c2621;
      --secondary: #624c38;
      --subtle: #645a4f;
      --accent: #6f4727;
    }

    .dialogue[data-theme=brackets] :is(.dialogue-name,.dialogue-speech,.dialogue-pronunciation,.dialogue-translation) {
      display: inline;
      margin: 0;
      white-space: normal;
    }

    .dialogue[data-theme=brackets] .dialogue-name { margin-inline-end: .25em; }
    .dialogue[data-theme=brackets] .dialogue-name small { margin-inline-start: 0; }
    .dialogue[data-theme=brackets] .dialogue-speech::before { content: '「'; }
    .dialogue[data-theme=brackets] .dialogue-speech::after { content: '」'; }
    .dialogue[data-theme=brackets] .dialogue-pronunciation { font-size: .79em; }
    .dialogue[data-theme=brackets] .dialogue-pronunciation::before { content: '('; }
    .dialogue[data-theme=brackets] .dialogue-pronunciation::after { content: ')'; }
    .dialogue[data-theme=brackets] .dialogue-translation { font-size: .9em; }

    .dialogue[data-theme=game] {
      --paper: #28313d;
      --accent: #c9d9ed;
      --edge: #566479;
      border-radius: 12px 12px 12px 3px;
      padding: 7px 11px;
      max-width: 95%;
      box-shadow: 0 2px 4px #0001;
    }

    [data-scene-mode=light] .dialogue[data-theme=game] {
      --paper: #f6f8fc;
      --accent: #49627f;
      --edge: #b7c4d5;
    }

    .dialogue[data-theme=game]::after {
      content: '';
      position: absolute;
      left: 13px;
      bottom: -5px;
      width: 8px;
      height: 8px;
      background: var(--paper);
      border-right: 1px solid var(--edge);
      border-bottom: 1px solid var(--edge);
      transform: skewY(-30deg);
    }

    .dialogue[data-theme=game] .speaker-portrait {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      background: var(--wash);
      align-self: flex-start;
    }

    .dialogue[data-theme=game] .dialogue-name {
      font: 600 calc(10px * var(--dialogue-font-scale, 1))/1.5 'Malgun Gothic',sans-serif;
    }

    .dialogue[data-theme=game] .dialogue-speech {
      font-family: 'Malgun Gothic',sans-serif;
    }

    .dialogue[data-theme=sf] {
      --paper: #0a1d29;
      --ink: #d1fff3;
      --secondary: #afe0d8;
      --subtle: #91c4c8;
      --edge: #39c2bc;
      --accent: #80ffe9;
      background: repeating-linear-gradient(0deg,#1bf6e908 0 1px,transparent 1px 3px),linear-gradient(105deg,#07363c,var(--paper) 70%);
      border-left: 4px solid var(--accent);
      clip-path: polygon(0 0,calc(100% - 12px) 0,100% 12px,100% 100%,12px 100%,0 calc(100% - 12px));
      box-shadow: inset 0 0 20px #00e5de18;
    }

    [data-scene-mode=light] .dialogue[data-theme=sf] {
      --paper: #ecf7f8;
      --ink: #173e48;
      --secondary: #315e64;
      --subtle: #426e75;
      --edge: #539eaa;
      --accent: #126a76;
      background: repeating-linear-gradient(0deg,#007d8007 0 1px,transparent 1px 3px),linear-gradient(105deg,#d9f0ef,var(--paper) 70%);
    }

    .dialogue[data-theme=sf]::after {
      content: 'RX ▰▰▰▱ / 07';
      position: absolute;
      right: 10px;
      top: 5px;
      font: calc(8px * var(--dialogue-font-scale, 1)) Consolas,monospace;
      color: var(--subtle);
      letter-spacing: 1px;
    }

    .dialogue[data-theme=sf] .speaker-portrait {
      width: 48px;
      height: 61px;
      border: 1px solid var(--edge);
      filter: grayscale(1) sepia(.7) hue-rotate(110deg);
      opacity: .9;
      clip-path: polygon(12px 0,100% 0,100% calc(100% - 9px),calc(100% - 9px) 100%,0 100%,0 12px);
    }

    .dialogue[data-theme=sf] .dialogue-name {
      text-shadow: 1px 0 #ff4e8544,-1px 0 #19baff66;
      font: 700 calc(10px * var(--dialogue-font-scale, 1)) Consolas,'Malgun Gothic',monospace;
    }

    .dialogue[data-theme=sf] .dialogue-speech {
      text-shadow: .5px 0 #35ffff22;
    }

    .dialogue[data-theme=glass] {
      --paper: #19242dcc;
      --ink: #e5edf2;
      --secondary: #c9d8e0;
      --subtle: #a9bfcc;
      --accent: #c7e0ee;
      --edge: #8fb6cc66;
      background: linear-gradient(120deg,#79adcd20,#d2a4c50b),var(--paper);
      border: 1px solid var(--edge);
      border-radius: 13px;
      box-shadow: inset 0 1px #ffffff12;
      backdrop-filter: blur(8px);
    }

    [data-scene-mode=light] .dialogue[data-theme=glass] {
      --paper: #ffffffc9;
      --ink: #253f4c;
      --secondary: #3c5a6b;
      --subtle: #526d7b;
      --accent: #3c657b;
      --edge: #7695a266;
      box-shadow: inset 0 1px #fff,0 2px 6px #496b7d09;
    }

    .dialogue[data-theme=glass] .speaker-portrait {
      width: 35px;
      height: 35px;
      border: 1px solid var(--edge);
      border-radius: 50%;
      background: var(--wash);
    }

    .dialogue[data-theme=glass] .dialogue-name {
      font: 500 calc(10px * var(--dialogue-font-scale, 1))/1.5 'Malgun Gothic',sans-serif;
    }

    .dialogue:is([data-theme=ashen],[data-theme=neon],[data-theme=menhera],[data-theme=grave],[data-theme=telegram],[data-theme=aurora],[data-theme=peach],[data-theme=kowloon],[data-theme=chuhan]) {
      box-sizing: border-box;
      font: calc(13px * var(--dialogue-font-scale, 1))/1.55 'Malgun Gothic',sans-serif;
    }

    .dialogue:is([data-theme=ashen],[data-theme=neon],[data-theme=menhera],[data-theme=grave],[data-theme=telegram],[data-theme=aurora],[data-theme=peach],[data-theme=kowloon],[data-theme=chuhan]) .dialogue-name {
      flex-wrap: wrap;
      overflow-wrap: anywhere;
    }

    .dialogue:is([data-theme=ashen],[data-theme=neon],[data-theme=menhera],[data-theme=grave],[data-theme=telegram],[data-theme=aurora],[data-theme=peach],[data-theme=kowloon],[data-theme=chuhan]) .dialogue-speech {
      font: inherit;
    }

    .dialogue:is([data-theme=ashen],[data-theme=neon],[data-theme=menhera],[data-theme=grave],[data-theme=telegram],[data-theme=aurora],[data-theme=peach],[data-theme=kowloon],[data-theme=chuhan]) .dialogue-translation {
      font-size: calc(10px * var(--dialogue-font-scale, 1));
      overflow-wrap: anywhere;
    }

    .dialogue[data-theme=ashen] {
      --ink: #ddd9cd;
      --accent: #bda26c;
      --subtle: #787c78;
      --secondary: #a7a59c;
      padding: 7px 12px;
      background: radial-gradient(circle at 70% 0,#8870460c,transparent 45%),linear-gradient(90deg,#20211f,#161716);
      border: 1px solid #55544d;
      border-left: 3px solid #877650;
      box-shadow: inset 0 0 18px #0008,0 2px 7px #0004;
    }

    .dialogue[data-theme=ashen]::before {
      content: '';
      position: absolute;
      inset: 3px;
      pointer-events: none;
      border: 1px solid #8d7e5a22;
      clip-path: polygon(8px 0,calc(100% - 8px) 0,100% 8px,100% calc(100% - 8px),calc(100% - 8px) 100%,8px 100%,0 calc(100% - 8px),0 8px);
    }

    .dialogue[data-theme=ashen] .speaker-portrait {
      width: 42px;
      height: 51px;
      align-self: flex-end;
      margin-bottom: -7px;
      filter: saturate(.45) contrast(1.08);
      border-left: 1px solid #8e7c54;
      border-right: 1px solid #34342f;
      mask-image: linear-gradient(#000 75%,transparent);
    }

    .dialogue[data-theme=ashen] .dialogue-name {
      letter-spacing: .08em;
    }

    .dialogue[data-theme=ashen] .dialogue-name::before {
      content: '◆';
      color: #756645;
      font-size: calc(6px * var(--dialogue-font-scale, 1));
    }

    .dialogue[data-theme=ashen] .dialogue-name small {
      color: #77766e;
    }

    .dialogue[data-theme=ashen] .dialogue-speech {
      font-family: Georgia,'Batang',serif;
    }

    .dialogue[data-theme=ashen] .dialogue-pronunciation {
      font-style: italic;
    }

    .dialogue[data-theme=neon] {
      --ink: #ebeff1;
      --accent: #b8e870;
      --subtle: #698fa5;
      --secondary: #b9bdc5;
      padding: 6px 10px;
      background: linear-gradient(105deg,#222935,#181d26 70%);
      border: 1px solid #454d5d;
      clip-path: polygon(0 0,calc(100% - 10px) 0,100% 10px,100% 100%,10px 100%,0 calc(100% - 10px));
      box-shadow: inset 30px 0 30px #8a73d00c;
    }

    .dialogue[data-theme=neon]::before {
      content: '//';
      position: absolute;
      right: 10px;
      top: 3px;
      color: #d05ec9;
      opacity: .7;
      font: 900 calc(10px * var(--dialogue-font-scale, 1)) Arial,sans-serif;
    }

    .dialogue[data-theme=neon] .speaker-portrait {
      width: 36px;
      height: 36px;
      align-self: flex-start;
      border-radius: 3px;
      border: 1px solid #667587;
      transform: rotate(-2deg);
      box-shadow: 3px 3px 0 #473b62;
    }

    .dialogue[data-theme=neon] .dialogue-name {
      width: fit-content;
      padding: 0 5px;
      color: #14171b;
      background: #b8e870;
      font: 800 calc(11px * var(--dialogue-font-scale, 1))/1.5 Arial,'Malgun Gothic',sans-serif;
      letter-spacing: .04em;
      transform: skew(-8deg);
    }

    .dialogue[data-theme=neon] .dialogue-name small {
      color: #473b62;
      font: calc(8px * var(--dialogue-font-scale, 1)) Consolas,monospace;
    }

    .dialogue[data-theme=neon] .dialogue-speech {
      font-weight: 500;
    }

    .dialogue[data-theme=neon] .dialogue-pronunciation {
      font-family: Consolas,monospace;
    }

    .dialogue[data-theme=neon] .dialogue-translation {
      width: fit-content;
      padding: 0 4px;
      background: #ffffff07;
    }

    .dialogue[data-theme=menhera] {
      --ink: #f5e9f2;
      --accent: #ff9cc7;
      --subtle: #9a82aa;
      --secondary: #c7b1c3;
      padding: 6px 10px;
      background: linear-gradient(110deg,#3c2439,#211d2c 65%);
      border: 1px solid #83566f;
      border-radius: 9px 2px 9px 2px;
      box-shadow: inset 0 0 16px #ff73b50d;
    }

    .dialogue[data-theme=menhera]::before {
      content: '♡×';
      position: absolute;
      right: 7px;
      top: 2px;
      color: #f783ba;
      font: 800 calc(10px * var(--dialogue-font-scale, 1)) Arial,sans-serif;
      transform: rotate(5deg);
    }

    .dialogue[data-theme=menhera] .speaker-portrait {
      box-sizing: border-box;
      width: 35px;
      height: 35px;
      align-self: flex-start;
      border-radius: 50%;
      border: 2px solid #f18cb9;
      box-shadow: 0 0 0 2px #251c28,3px 1px 0 #705282;
    }

    .dialogue[data-theme=menhera] .dialogue-name {
      font: 700 calc(10px * var(--dialogue-font-scale, 1))/1.5 'Malgun Gothic',sans-serif;
    }

    .dialogue[data-theme=menhera] .dialogue-name::before {
      content: '♥';
      color: #d96a9f;
      font-size: calc(7px * var(--dialogue-font-scale, 1));
    }

    .dialogue[data-theme=menhera] .dialogue-name small {
      padding: 0 4px;
      color: #bb9fc0;
      background: #ffffff08;
      border-radius: 8px;
    }

    .dialogue[data-theme=menhera] .dialogue-speech {
      font-weight: 500;
    }

    .dialogue[data-theme=grave] {
      --ink: #dfdbd1;
      --accent: #c8af78;
      --subtle: #717570;
      --secondary: #a4a198;
      padding: 7px 11px;
      background: linear-gradient(90deg,#20211f,#171817);
      border: 0;
      border-top: 1px solid #5a574e;
      border-bottom: 1px solid #31312d;
      box-shadow: inset 0 0 20px #0008;
    }

    .dialogue[data-theme=grave] .speaker-portrait {
      box-sizing: border-box;
      width: 34px;
      height: 34px;
      border-radius: 50%;
      border: 2px double #786b4e;
      filter: grayscale(.35) saturate(.55);
    }

    .dialogue[data-theme=grave] .dialogue-name {
      font: 700 calc(11px * var(--dialogue-font-scale, 1))/1.5 Georgia,'Batang',serif;
      letter-spacing: .07em;
    }

    .dialogue[data-theme=grave] .dialogue-name small {
      color: #6f6d67;
    }

    .dialogue[data-theme=grave] .dialogue-speech {
      font-family: Georgia,'Batang',serif;
    }

    .dialogue[data-theme=grave] .dialogue-pronunciation {
      font: italic calc(9px * var(--dialogue-font-scale, 1))/1.45 Georgia,'Batang',serif;
    }

    .dialogue[data-theme=telegram] {
      --ink: #ded5c6;
      --accent: #c5a36f;
      --subtle: #82796d;
      --secondary: #a9a091;
      padding: 7px 12px;
      background: linear-gradient(90deg,#29251f,#1f1d19);
      border: 0;
      border-left: 5px double #8f7146;
      border-top: 1px solid #5d4e38;
      border-bottom: 1px solid #463b2e;
    }

    .dialogue[data-theme=telegram] .speaker-portrait {
      box-sizing: border-box;
      order: 2;
      width: 34px;
      height: 40px;
      align-self: flex-start;
      padding: 2px;
      border: 2px solid #8b7048;
      filter: sepia(.4) saturate(.55);
    }

    .dialogue[data-theme=telegram] .dialogue-name {
      letter-spacing: .04em;
    }

    .dialogue[data-theme=telegram] .dialogue-name small {
      color: #776b5c;
    }

    .dialogue[data-theme=telegram] .dialogue-speech {
      font-family: Georgia,'Batang',serif;
    }

    .dialogue[data-theme=telegram] .dialogue-pronunciation {
      font: calc(8px * var(--dialogue-font-scale, 1))/1.5 'Courier New',monospace;
    }

    .dialogue[data-theme=telegram] .dialogue-pronunciation::before {
      content: 'PHONOGRAPH / ';
      color: #595249;
    }

    .dialogue[data-theme=telegram] .dialogue-translation {
      padding-top: 2px;
      border-top: 1px dotted #51483b;
    }

    .dialogue[data-theme=aurora] {
      --ink: #edf1f2;
      --accent: #dbe8b7;
      --subtle: #78949e;
      --secondary: #aec0c4;
      padding: 5px 9px;
      overflow: hidden;
      background: linear-gradient(180deg,#354953,#263841);
      border: 1px solid #718b98;
      border-radius: 6px 13px 6px 13px;
      box-shadow: inset 0 1px #ffffff1c;
    }

    .dialogue[data-theme=aurora] .speaker-portrait {
      box-sizing: border-box;
      width: 34px;
      height: 39px;
      border: 1px solid #a0b7c1;
      border-radius: 4px 4px 12px 12px;
    }

    .dialogue[data-theme=aurora] .dialogue-name::before {
      content: '✦';
      color: #b4c68e;
      font-size: calc(7px * var(--dialogue-font-scale, 1));
    }

    .dialogue[data-theme=aurora] .dialogue-name small {
      color: #88a0aa;
    }

    .dialogue[data-theme=aurora] .dialogue-speech {
      font-family: Georgia,'Batang',serif;
    }

    .dialogue[data-theme=aurora] .dialogue-pronunciation {
      font-size: calc(8px * var(--dialogue-font-scale, 1));
    }

    .dialogue[data-theme=aurora] .dialogue-translation {
      margin: 3px -9px -5px;
      padding: 2px 8px;
      background: #16272d77;
      border-top: 1px solid #ffffff0d;
    }

    .dialogue[data-theme=peach] {
      --ink: #46515a;
      --accent: #557d8f;
      --subtle: #80949d;
      --secondary: #726e78;
      padding: 8px 12px;
      background: linear-gradient(115deg,#dceaf0,#f0e8ef);
      border: 1px solid #b8cad2;
      border-radius: 14px;
      box-shadow: inset 0 -3px #a8bec726;
    }

    .dialogue[data-theme=peach] .speaker-portrait {
      box-sizing: border-box;
      width: 34px;
      height: 34px;
      transform: rotate(-3deg);
      border: 2px solid white;
      border-radius: 11px;
      box-shadow: 0 2px 0 #a9bbc4;
    }

    .dialogue[data-theme=peach] .dialogue-name {
      font: 700 calc(10px * var(--dialogue-font-scale, 1))/1.5 'Malgun Gothic',sans-serif;
    }

    .dialogue[data-theme=peach] .dialogue-name::before {
      content: '☁';
      color: #8db8c7;
    }

    .dialogue[data-theme=peach] .dialogue-name small {
      color: #8b8290;
    }

    .dialogue[data-theme=peach] .dialogue-pronunciation {
      font-size: calc(8px * var(--dialogue-font-scale, 1));
    }

    .dialogue[data-theme=peach] .dialogue-translation {
      display: inline-block;
      padding: 1px 7px;
      background: #ffffff70;
      border: 1px solid #cad5da;
      border-radius: 9px;
    }

    /* 붉은 벽지: 진홍 잎사귀 벽지와 아르데코 계단 모서리. */
    .dialogue[data-theme=kowloon] {
      --ink: #fbeee0;
      --accent: #f4c76c;
      --subtle: #c99890;
      --secondary: #e0b4ac;
      padding: 15px 18px;
      overflow: hidden;
      background:
        url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20transform=''%20d='M1%2019V1H19M5%2019V9H9V5H19'%20fill='none'%20stroke='%23e9b75a'%20stroke-width='1.3'/%3E%3C/svg%3E") left 4px top 4px / 20px 20px no-repeat,
        url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20transform='scale%28-1%201%29%20translate%28-20%200%29'%20d='M1%2019V1H19M5%2019V9H9V5H19'%20fill='none'%20stroke='%23e9b75a'%20stroke-width='1.3'/%3E%3C/svg%3E") right 4px top 4px / 20px 20px no-repeat,
        url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20transform='scale%281%20-1%29%20translate%280%20-20%29'%20d='M1%2019V1H19M5%2019V9H9V5H19'%20fill='none'%20stroke='%23e9b75a'%20stroke-width='1.3'/%3E%3C/svg%3E") left 4px bottom 4px / 20px 20px no-repeat,
        url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20transform='scale%28-1%20-1%29%20translate%28-20%20-20%29'%20d='M1%2019V1H19M5%2019V9H9V5H19'%20fill='none'%20stroke='%23e9b75a'%20stroke-width='1.3'/%3E%3C/svg%3E") right 4px bottom 4px / 20px 20px no-repeat,
        url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%20160%20150'%3E%3Cg%20fill='%23e2ad52'%20fill-opacity='.2'%20stroke='%23e2ad52'%20stroke-opacity='.2'%3E%3Cg%20transform='translate%2870%205%29%20scale%28.9%29'%3E%3Cpath%20d='M0%200V200'%20fill='none'%20stroke-width='2.5'/%3E%3Cpath%20transform='translate%280%200%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2046%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2092%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20138%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2023%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2069%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20115%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20161%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3C/g%3E%3Cg%20transform='translate%28150%20-25%29%20scale%28.9%29'%3E%3Cpath%20d='M0%200V200'%20fill='none'%20stroke-width='2.5'/%3E%3Cpath%20transform='translate%280%200%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2046%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2092%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20138%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2023%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2069%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20115%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20161%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E") right -56px top -30px / 200px auto repeat-y,
        #4e1c1e;
      border: 0;
      box-shadow: inset 0 0 26px #1a0406cc;
    }

    [data-scene-mode=light] .dialogue[data-theme=kowloon] {
      --ink: #2e1c1a;
      --accent: #a52a2c;
      --subtle: #9a7a72;
      --secondary: #86625a;
      background:
        url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20transform=''%20d='M1%2019V1H19M5%2019V9H9V5H19'%20fill='none'%20stroke='%23a52a2c'%20stroke-width='1.3'/%3E%3C/svg%3E") left 4px top 4px / 20px 20px no-repeat,
        url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20transform='scale%28-1%201%29%20translate%28-20%200%29'%20d='M1%2019V1H19M5%2019V9H9V5H19'%20fill='none'%20stroke='%23a52a2c'%20stroke-width='1.3'/%3E%3C/svg%3E") right 4px top 4px / 20px 20px no-repeat,
        url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20transform='scale%281%20-1%29%20translate%280%20-20%29'%20d='M1%2019V1H19M5%2019V9H9V5H19'%20fill='none'%20stroke='%23a52a2c'%20stroke-width='1.3'/%3E%3C/svg%3E") left 4px bottom 4px / 20px 20px no-repeat,
        url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2020%2020'%3E%3Cpath%20transform='scale%28-1%20-1%29%20translate%28-20%20-20%29'%20d='M1%2019V1H19M5%2019V9H9V5H19'%20fill='none'%20stroke='%23a52a2c'%20stroke-width='1.3'/%3E%3C/svg%3E") right 4px bottom 4px / 20px 20px no-repeat,
        url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%20160%20150'%3E%3Cg%20fill='%23a52a2c'%20fill-opacity='.1'%20stroke='%23a52a2c'%20stroke-opacity='.1'%3E%3Cg%20transform='translate%2870%205%29%20scale%28.9%29'%3E%3Cpath%20d='M0%200V200'%20fill='none'%20stroke-width='2.5'/%3E%3Cpath%20transform='translate%280%200%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2046%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2092%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20138%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2023%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2069%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20115%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20161%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3C/g%3E%3Cg%20transform='translate%28150%20-25%29%20scale%28.9%29'%3E%3Cpath%20d='M0%200V200'%20fill='none'%20stroke-width='2.5'/%3E%3Cpath%20transform='translate%280%200%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2046%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2092%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20138%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2023%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%2069%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20115%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3Cpath%20transform='translate%280%20161%29%20scale%28-1%201%29'%20d='M0%2018C14%204%2034%202%2050%2012C42%2014%2046%2022%2036%2024C40%2030%2028%2034%2020%2030C14%2034%206%2030%200%2018Z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E") right -56px top -30px / 200px auto repeat-y,
        #f3e6dc;
      box-shadow: 0 1px 3px #6e141922;
    }

    .dialogue[data-theme=kowloon] .speaker-portrait {
      width: 38px;
      height: 46px;
    }

    .dialogue[data-theme=kowloon] .dialogue-name {
      font: 700 calc(11px * var(--dialogue-font-scale, 1))/1.5 'Batang',serif;
      letter-spacing: .16em;
    }

    .dialogue[data-theme=kowloon] .dialogue-name small {
      letter-spacing: 0;
    }

    .dialogue[data-theme=kowloon] .dialogue-speech,
    .dialogue[data-theme=kowloon] .dialogue-translation {
      font-family: 'Batang',serif;
    }

    /* 비단 매화: 양끝 축이 달린 두루마리, 오른쪽에 잘린 매화 가지. */
    .dialogue[data-theme=chuhan] {
      --ink: #e6e2da;
      --accent: #ddd3bd;
      --subtle: #8f8b82;
      --secondary: #a9a59c;
      --seal: #b8433a;
      padding: 10px 16px;
      overflow: hidden;
      background: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%20200%20140'%3E%3Cg%20fill='none'%20stroke='%23d8d3c6'%20stroke-opacity='.10'%20stroke-linecap='round'%3E%3Cpath%20d='M200%2010Q150%2030%20130%2060T70%20120'%20stroke-width='5'/%3E%3Cpath%20d='M150%2032Q120%2020%20100%2026'%20stroke-width='2.5'/%3E%3Cpath%20d='M118%2074Q140%2090%20150%20120'%20stroke-width='2.5'/%3E%3Cpath%20d='M96%2098Q80%2086%2060%2088'%20stroke-width='2'/%3E%3C/g%3E%3Cg%20fill='%23c4554a'%20fill-opacity='.16'%3E%3Ccircle%20cx='100'%20cy='26'%20r='6'/%3E%3Ccircle%20cx='112'%20cy='20'%20r='4'/%3E%3Ccircle%20cx='150'%20cy='118'%20r='6'/%3E%3Ccircle%20cx='60'%20cy='88'%20r='5'/%3E%3Ccircle%20cx='132'%20cy='56'%20r='5'/%3E%3Ccircle%20cx='84'%20cy='108'%20r='4'/%3E%3C/g%3E%3C/svg%3E") right -24px top -22px / 220px auto no-repeat,#262523;
      border: 0;
      border-left: 8px solid #6b5640;
      border-right: 8px solid #6b5640;
      border-radius: 3px;
    }

    [data-scene-mode=light] .dialogue[data-theme=chuhan] {
      --ink: #2a2723;
      --accent: #26231f;
      --subtle: #77736a;
      --secondary: #57534b;
      --seal: #a8302a;
      background: url("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%20200%20140'%3E%3Cg%20fill='none'%20stroke='%234e4a43'%20stroke-opacity='.16'%20stroke-linecap='round'%3E%3Cpath%20d='M200%2010Q150%2030%20130%2060T70%20120'%20stroke-width='5'/%3E%3Cpath%20d='M150%2032Q120%2020%20100%2026'%20stroke-width='2.5'/%3E%3Cpath%20d='M118%2074Q140%2090%20150%20120'%20stroke-width='2.5'/%3E%3Cpath%20d='M96%2098Q80%2086%2060%2088'%20stroke-width='2'/%3E%3C/g%3E%3Cg%20fill='%23a8302a'%20fill-opacity='.14'%3E%3Ccircle%20cx='100'%20cy='26'%20r='6'/%3E%3Ccircle%20cx='112'%20cy='20'%20r='4'/%3E%3Ccircle%20cx='150'%20cy='118'%20r='6'/%3E%3Ccircle%20cx='60'%20cy='88'%20r='5'/%3E%3Ccircle%20cx='132'%20cy='56'%20r='5'/%3E%3Ccircle%20cx='84'%20cy='108'%20r='4'/%3E%3C/g%3E%3C/svg%3E") right -24px top -22px / 220px auto no-repeat,#ecebe5;
      border-color: #5a4a3c;
    }

    .dialogue[data-theme=chuhan] .speaker-portrait {
      width: 38px;
      height: 46px;
    }

    .dialogue[data-theme=chuhan] .dialogue-name {
      align-items: center;
      font: 700 calc(11px * var(--dialogue-font-scale, 1))/1.5 'Batang',serif;
      letter-spacing: .12em;
    }

    .dialogue[data-theme=chuhan] .dialogue-name::before {
      content: '';
      flex-shrink: 0;
      width: calc(6px * var(--dialogue-font-scale, 1));
      height: calc(6px * var(--dialogue-font-scale, 1));
      background: var(--seal);
      border-radius: 1px;
    }

    .dialogue[data-theme=chuhan] .dialogue-name small {
      letter-spacing: 0;
    }

    .dialogue[data-theme=chuhan] .dialogue-speech,
    .dialogue[data-theme=chuhan] .dialogue-translation {
      font-family: 'Batang',serif;
    }

    .sample-tools {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .scene-mode {
      display: flex;
      padding: 2px;
      border: 1px solid #68736d66;
      border-radius: 3px;
    }

    .cc-ui .scene-mode button {
      padding: 2px 8px;
      color: #9baeb4;
      font-size: 9px;
    }

    .scene-mode button[aria-pressed=true] {
      background: #6f848b33;
      color: #e0e8e8;
      border-radius: 2px;
    }

    [data-scene-mode=light] .dialogue-preview {
      background: #eaeef0;
      border-color: #8d9da866;
    }

    [data-scene-mode=light] .chronicle {
      filter: drop-shadow(0 1px 1px #fff);
    }

    [data-scene-mode=light] .chronicle-position strong {
      color: #745e35;
    }

    [data-scene-mode=light] .chronicle-position small {
      color: #746a55;
    }

    .cc-ui.preview-toast {
      position: fixed;
      bottom: 25px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 50;
      max-width: 650px;
      padding: 10px 18px;
      border: 1px solid #a08a5c;
      background: #243039;
      box-shadow: 0 5px 25px #0007;
      font-size: 11px;
    }

    @media (max-height:840px) {
      .cc-ui.focus-window {
        height: calc(100dvh - 78px);
      }

      .settings-scrim {
        padding: 13px 20px;
      }

      .focus-window .window-header {
        min-height: 61px;
        padding-top: 9px;
        padding-bottom: 8px;
      }

      .focus-window h1 {
        font-size: 19px;
      }

      .focus-window .window-footer {
        min-height: 45px;
        padding-top: 6px;
        padding-bottom: 6px;
      }

      .setting-line {
        min-height: 28px;
        font-size: 10px;
      }

      .preset-choice strong {
        font-size: 9px;
      }

      .cc-ui .preset-choice {
        padding: 5px 9px;
      }

      .preset-choice code {
        font-size: 8px;
        line-height: 1.4;
      }

      .dialogue-preview {
        min-height: 133px;
      }

      .cc-ui .sample-input {
        height: 78px;
      }
    }

    @media (max-width:1180px) {
      .cc-ui.focus-window {
        --inset: 16px;
      }

      .theme-picker {
        grid-template-columns: repeat(2,minmax(0,1fr));
      }
    }

    @media (max-width:1000px) {
      .settings-scrim {
        padding-left: 12px;
        padding-right: 12px;
      }

      .dialogue-preview {
        padding-inline: 10px;
      }

      .speaker-help {
        white-space: normal;
      }
    }

    :host {
      font: 13px/1.6 'Segoe UI','Malgun Gothic',sans-serif;
      color: #e4dfd4;
      color-scheme: dark;
    }

    .settings-scrim {
      inset: 0;
      pointer-events: auto;
      z-index: 1;
    }

    .cc-ui.focus-window {
      position: relative;
    }

    .sample-tools #sample-match {
      max-width: 170px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .cc-ui.preview-toast {
      pointer-events: none;
    }

    .chronicle.cc-live-chronicle {
      position: relative;
      top: auto;
      left: auto;
      bottom: auto;
      width: 100%;
      height: 100%;
    }

    .cc-live-chronicle .chronicle-position {
      padding-top: 10px;
    }

    @media (max-width:767px) {
      .cc-live-chronicle .chronicle-cap {
        width: 24px;
        height: 24px;
      }

      .cc-live-chronicle .chronicle-position strong {
        font-size: 16px;
      }

      .cc-live-chronicle .chronicle-position small {
        font-size: 10px;
      }
    }

    .settings-scrim[hidden],
    .cc-ui [hidden],
    [hidden] {
      display: none !important;
    }

    /* PC 설정창: 화면 설정과 대사 설정을 나란히 배치한다. */
    .settings-content {
      display: grid;
      grid-template-columns: 280px minmax(0, 1fr);
      gap: 24px;
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: 4px 22px 18px;
      scrollbar-width: thin;
    }

    .screen-panel,
    .theme-panel {
      min-width: 0;
    }

    .screen-panel .section,
    .theme-panel .section {
      padding: 12px 0;
    }

    .theme-panel {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 20px;
      align-items: start;
    }

    .theme-column {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }

    #pronunciation-language {
      min-width: 0;
      padding: 4px 6px;
      color: #c5ceca;
      background: #101820;
    }

    /* 자동 발음: 대사 언어와 영어 처리를 한 줄에, 사전은 이름과 상태를 다른 색으로 가로 나열한다. */
    .pronunciation-options {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: end;
      gap: 8px;
    }

    #pronunciation-language,
    .pronunciation-options .english-mode {
      box-sizing: border-box;
      height: 28px;
    }

    .pronunciation-option {
      display: grid;
      gap: 3px;
      min-width: 0;
    }

    .pronunciation-options .field-caption {
      color: #c1a777;
      font: 600 10px/1.5 'Malgun Gothic',sans-serif;
      white-space: nowrap;
    }

    .dictionary-list {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 8px;
    }

    .dictionary {
      display: inline-flex;
      gap: 5px;
      padding: 2px 7px;
      border: 1px solid #56635f66;
      border-radius: 10px;
      font: 10px/1.6 'Malgun Gothic',sans-serif;
      color: #7d8b8f;
      overflow-wrap: anywhere;
    }

    .dictionary b {
      font-weight: 500;
      color: #c8d3cc;
    }

    .dictionary[data-state=loading] { color: #d8bb7e; }
    .dictionary[data-state=ready] { color: #8fcf9b; border-color: #6fae7c55; }
    .dictionary[data-state=error] { color: #e6a08f; border-color: #e6a08f66; }

    .cc-ui .english-mode button {
      padding: 0 9px;
      font-size: 10px;
      white-space: nowrap;
    }

    .cc-ui .english-mode button:disabled {
      opacity: .4;
      cursor: default;
    }

    .sample-heading {
      flex-wrap: wrap;
      gap: 8px;
    }

    .sample-tools {
      min-width: 0;
      flex-wrap: wrap;
    }

    @media (min-width: 768px) {
      .settings-tabs {
        display: none;
      }
    }

    /* 모바일 설정창: 대분류를 탭으로 나누고 대사 설정은 문서 순서대로 표시한다. */
    @media (max-width: 767px) {
      .settings-scrim {
        padding: max(48px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(48px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
      }

      .cc-ui.focus-window {
        width: 100%;
        height: 100%;
        max-height: 100dvh;
        min-width: 0;
        --inset: 14px;
      }

      .focus-window .window-header {
        min-height: 64px;
        padding: 12px 14px;
      }

      .focus-window h1 {
        font-size: 20px;
      }

      .local-label {
        display: none;
      }

      .focus-window .header-end .icon-button {
        width: 40px;
        height: 40px;
      }

      .settings-tabs {
        padding: 0 14px;
        flex-shrink: 0;
      }

      .settings-tabs [role="tab"] {
        flex: 1;
        min-height: 44px;
        padding: 10px 6px;
        font-size: 13px;
      }

      .settings-content {
        display: block;
        padding: 4px 14px 16px;
      }

      .theme-panel {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 10px;
      }

      .theme-column {
        display: contents;
      }

      .theme-section { order: 1; }
      .sample-section { order: 2; }
      .speaker-section { order: 3; }
      .pronunciation-section { order: 4; }

      .theme-target {
        grid-template-columns: 50px minmax(0, 1fr) 118px 28px;
      }

      #pronunciation-language,
      .pronunciation-options .english-mode {
        height: 36px;
      }

      .cc-ui .pronunciation-options .english-mode button {
        min-height: 0;
      }

      .cc-ui .theme-target-theme {
        font-size: 11px;
      }

      .setting-line {
        min-height: 48px;
        font-size: 13px;
        gap: 10px;
      }

      .setting-line small {
        font-size: 11px;
      }

      .switch {
        width: 36px;
        height: 22px;
        border-radius: 12px;
      }

      .switch::after {
        width: 14px;
        height: 14px;
        top: 3px;
        left: 3px;
      }

      .theme-picker {
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 3px 5px;
      }

      .cc-ui .theme-choice {
        min-height: 34px;
        padding: 3px 5px;
        font-size: 11px;
        white-space: normal;
      }

      .cc-ui .preset-choice {
        min-height: 54px;
        padding: 9px;
      }

      .preset-choice strong {
        font-size: 12px;
      }

      .preset-choice code {
        font-size: 10px;
        overflow-wrap: anywhere;
      }

      .sample-tools {
        gap: 8px;
      }

      .cc-ui .scene-mode button {
        min-height: 36px;
        font-size: 11px;
      }

      .cc-ui .text-input {
        font-size: 16px;
      }

      .cc-ui .sample-input {
        min-height: 110px;
      }

      .regex-guide dl {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 6px 8px;
      }

      .regex-guide code,
      .guide-example code {
        overflow-wrap: anywhere;
        white-space: pre-wrap;
      }

      .speaker-form {
        gap: 6px;
      }

      .speaker-help {
        font-size: 11px;
      }

      .focus-window .window-footer {
        flex-wrap: wrap;
        gap: 8px;
        padding: 10px 14px;
      }

      .window-footer .button {
        min-height: 42px;
        padding: 8px 10px;
        font-size: 12px;
      }

      .cc-ui.preview-toast {
        width: calc(100vw - 32px);
        bottom: max(16px, env(safe-area-inset-bottom));
        box-sizing: border-box;
      }
    }

    @media (max-width: 380px) {
      .theme-picker {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      .preset-list {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    /* 메신저 계열 대사 테마(iMessage·카카오톡·디스코드·게임 채팅). 연속 대사는 data-run(묶음)·data-group(같은 화자)으로 잇는다. */
    /* ── 메신저 공통 ── */
    .dialogue:is([data-theme=imessage],[data-theme=kakao],[data-theme=discord]){padding:0;border:0;background:none;gap:0;align-items:flex-start}
    .dialogue:is([data-theme=imessage],[data-theme=kakao],[data-theme=discord]) :is(.dialogue-speech,.dialogue-translation,.dialogue-pronunciation,.dialogue-name,.dialogue-name small){font-family:inherit}
    .dialogue:is([data-theme=imessage],[data-theme=kakao],[data-theme=discord]) .dialogue-speech{font-size:1em;line-height:inherit}
    .dialogue-bubble{position:relative;min-width:0}

    /* ── 연속 메시지: 메신저 계열에만 적용 ──
    대사 사이에 빈 줄·공백만 있으면 한 묶음(data-run), 묶음 안에서 같은 화자가 이어지면 is-continued. */
    .dialogue:is([data-theme=imessage],[data-theme=kakao],[data-theme=discord]).is-continued .dialogue-name{display:none}
    .dialogue:is([data-theme=imessage],[data-theme=kakao],[data-theme=discord]).is-continued[data-group] .speaker-portrait{visibility:hidden;height:0}

    /* iMessage */
    .dialogue[data-theme=imessage]{
    --bubble:#2c2c2e;--ink:#f5f5f7;--subtle:#98989f;--rule:#ffffff1f;
    align-items:flex-end;gap:8px;margin:12px 0;
    font:calc(13px * var(--dialogue-font-scale,1))/1.38 -apple-system,BlinkMacSystemFont,"SF Pro Text","Apple SD Gothic Neo","Malgun Gothic",sans-serif;
    }
    [data-scene-mode=light] .dialogue[data-theme=imessage]{--bubble:#e9e9eb;--ink:#0b0b0c;--subtle:#86868b;--rule:#0000001a}
    .dialogue[data-theme=imessage]:is([data-run=middle],[data-run=last]){margin-top:6px}
    .dialogue[data-theme=imessage]:is([data-run=first],[data-run=middle]){margin-bottom:6px}
    .dialogue[data-theme=imessage].is-continued{margin-top:2px}
    .dialogue[data-theme=imessage] .speaker-portrait{width:28px;height:28px;border-radius:50%;align-self:flex-end;margin-bottom:1px}
    .dialogue[data-theme=imessage]:is([data-group=first],[data-group=middle]) .speaker-portrait{visibility:hidden;height:0}
    .dialogue[data-theme=imessage].is-continued[data-group=last] .speaker-portrait{visibility:visible;height:28px}
    .dialogue[data-theme=imessage] .speaker-initial{display:grid;place-items:center;color:#fff;font-size:12px;font-weight:600;background:linear-gradient(#a5abb5,#858a94)}
    .dialogue[data-theme=imessage] .dialogue-body{flex:0 1 auto;max-width:min(80%,540px);display:flex;flex-direction:column;align-items:flex-start}
    .dialogue[data-theme=imessage] .dialogue-name{margin:0 0 2px 12px;font-size:.76em;font-weight:400;color:var(--subtle);gap:5px}
    .dialogue[data-theme=imessage] .dialogue-name small{font-size:1em;color:var(--subtle);opacity:.75}
    .dialogue[data-theme=imessage] .dialogue-bubble{padding:7px 12px 8px;border-radius:18px;background:var(--bubble);color:var(--ink);z-index:0;isolation:isolate}
    .dialogue[data-theme=imessage] .dialogue-pronunciation{margin:1px 0 0;font-size:.74em;color:var(--subtle)}
    .dialogue[data-theme=imessage] .dialogue-translation{margin:5px 0 0;padding-top:5px;border-top:1px solid var(--rule);font-size:.88em;color:var(--ink);opacity:.8}
    .dialogue[data-theme=imessage]:is(:not([data-group]),[data-group=last]) .dialogue-bubble::before{
    content:'';position:absolute;left:-5px;bottom:0;width:17px;height:21px;background:var(--bubble);
    -webkit-mask:var(--imessage-tail) left bottom/100% 100% no-repeat;mask:var(--imessage-tail) left bottom/100% 100% no-repeat;z-index:-1;
    }

    /* 카카오톡: 다크 모드에서도 하늘색 대화방 + 흰 말풍선 유지 */
    .dialogue[data-theme=kakao]{
    --panel:#b2c7d9;--bubble:#ffffff;--ink:#191919;--name:#4a5560;--subtle:#6b7782;--rule:#0000001a;
    display:grid;grid-template-columns:40px minmax(0,1fr);column-gap:9px;
    margin:12px 0;padding:11px 12px;border-radius:10px;background:var(--panel);
    font:calc(13px * var(--dialogue-font-scale,1))/1.45 "Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:var(--ink);
    }
    [data-scene-mode=dark] .dialogue[data-theme=kakao]{box-shadow:0 0 0 1px #ffffff10}
    .dialogue[data-theme=kakao] .speaker-portrait{grid-column:1;width:40px;height:40px;border-radius:15px;align-self:start}
    .dialogue[data-theme=kakao] .speaker-initial{display:grid;place-items:center;color:#fff;font-size:15px;font-weight:600;background:#9db1c3}
    .dialogue[data-theme=kakao] .dialogue-body{grid-column:2;display:flex;flex-direction:column;align-items:flex-start}
    .dialogue[data-theme=kakao] .dialogue-name{margin:0 0 4px;font-size:.88em;font-weight:400;color:var(--name);gap:5px}
    .dialogue[data-theme=kakao] .dialogue-name small{font-size:.9em;color:var(--subtle)}
    .dialogue[data-theme=kakao] .dialogue-bubble{max-width:min(88%,500px);padding:7px 10px 8px;border-radius:11px;background:var(--bubble);box-shadow:0 1px .5px #0000000d}
    .dialogue[data-theme=kakao]:not(.is-continued) .dialogue-bubble{border-top-left-radius:3px}
    .dialogue[data-theme=kakao]:not(.is-continued) .dialogue-bubble::before{
    content:'';position:absolute;left:-6px;top:0;width:8px;height:11px;background:var(--bubble);
    -webkit-mask:var(--kakao-tail) center/100% 100% no-repeat;mask:var(--kakao-tail) center/100% 100% no-repeat;
    }
    .dialogue[data-theme=kakao] .dialogue-pronunciation{margin:1px 0 0;font-size:.78em;color:var(--subtle)}
    .dialogue[data-theme=kakao] .dialogue-translation{margin:5px 0 0;padding-top:5px;border-top:1px solid var(--rule);font-size:.9em;color:var(--ink);opacity:.78}

    /* 디스코드 */
    .dialogue[data-theme=discord]{
    --panel:#313338;--ink:#dbdee1;--name:#f2f3f5;--subtle:#949ba4;--quote:#4e5058;
    display:grid;grid-template-columns:40px minmax(0,1fr);column-gap:14px;
    margin:12px 0;padding:9px 14px;border-radius:8px;background:var(--panel);
    font:calc(13px * var(--dialogue-font-scale,1))/1.375 "gg sans","Noto Sans KR","Malgun Gothic",sans-serif;color:var(--ink);
    }
    [data-scene-mode=light] .dialogue[data-theme=discord]{--panel:#f2f3f5;--ink:#313338;--name:#060607;--subtle:#5c5e66;--quote:#c4c9ce}
    .dialogue[data-theme=discord] .speaker-portrait{grid-column:1;width:40px;height:40px;border-radius:50%;align-self:start;margin-top:2px}
    .dialogue[data-theme=discord] .speaker-initial{display:grid;place-items:center;color:#fff;font-size:16px;font-weight:600;background:#5865f2}
    .dialogue[data-theme=discord] .dialogue-body{grid-column:2}
    .dialogue[data-theme=discord] .dialogue-name{margin:0 0 1px;font-size:1.04em;font-weight:600;color:var(--name);gap:6px;align-items:baseline}
    .dialogue[data-theme=discord] .dialogue-name small{font-size:.74em;font-weight:500;color:var(--subtle)}
    .dialogue[data-theme=discord] .dialogue-pronunciation{margin:1px 0 0;font-size:.8em;color:var(--subtle)}
    .dialogue[data-theme=discord] .dialogue-translation{margin:4px 0 1px;padding:0 0 0 12px;border-left:4px solid var(--quote);border-radius:2px;font-size:1em;color:var(--ink)}
    .dialogue[data-theme=discord]:not([data-run]),.dialogue[data-theme=discord][data-run=last]{padding-bottom:10px}

    /* 카톡·디코·게임 채팅: 한 묶음을 한 창으로 이어 붙인다. */
    .dialogue:is([data-theme=kakao],[data-theme=discord]):is([data-run=middle],[data-run=last]){margin-top:0;border-top-left-radius:0;border-top-right-radius:0}
    .dialogue:is([data-theme=kakao],[data-theme=discord]):is([data-run=first],[data-run=middle]){margin-bottom:0;border-bottom-left-radius:0;border-bottom-right-radius:0;padding-bottom:0}
    .dialogue[data-theme=kakao]:is([data-run=middle],[data-run=last]){padding-top:12px}
    .dialogue[data-theme=kakao].is-continued{padding-top:4px}
    .dialogue[data-theme=discord]:is([data-run=middle],[data-run=last]){padding-top:14px}
    .dialogue[data-theme=discord].is-continued{padding-top:2px}

    /* ── 코드블록 안에서 형식에 맞지 않는 줄: 지우지 않고 같은 창 안에 안내 줄로 표시 ── */
    .dialogue.is-note{display:block}
    .dialogue.is-note .dialogue-note{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
    .dialogue[data-theme=imessage].is-note{margin:10px 0 8px;text-align:center}
    .dialogue[data-theme=imessage].is-note .dialogue-note{font-size:.76em;color:var(--subtle)}
    .dialogue[data-theme=kakao].is-note{padding:10px 12px 2px;text-align:center}
    .dialogue[data-theme=kakao].is-note .dialogue-note{display:inline-block;padding:3px 11px;border-radius:11px;background:#0000002a;color:#fff;font-size:.8em}
    .dialogue[data-theme=discord].is-note{padding:10px 14px 2px 68px}
    .dialogue[data-theme=discord].is-note .dialogue-note{position:relative;color:var(--subtle);font-size:.92em}
    .dialogue[data-theme=discord].is-note .dialogue-note::before{content:'→';position:absolute;left:-36px;color:#23a55a;font-weight:700}

    .dialogue[data-theme=imessage]{--imessage-tail:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2017%2021%22%20preserveAspectRatio%3D%22none%22%3E%3Cpath%20d%3D%22M5%200H17V21H1.2C3.9%2020.6%206.3%2019.3%207.6%2017.2%205.8%2014%205%209.5%205%200Z%22%20fill%3D%22%23000%22%2F%3E%3C%2Fsvg%3E")}
    .dialogue[data-theme=kakao]{--kakao-tail:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%208%2011%22%20preserveAspectRatio%3D%22none%22%3E%3Cpath%20d%3D%22M8%200V11C6.8%207.2%204.2%203.6%200%201.2%202.6.3%205.2%200%208%200Z%22%20fill%3D%22%23000%22%2F%3E%3C%2Fsvg%3E")}

    /* ── 게임 채팅: 남흑색 반투명 창 + 금빛 실선(C) / 툴바·입력칸·스크롤 홈(B) ──
    한 묶음 = 한 채팅창. 배경은 줄 사이 이음매가 없도록 가로 그라데이션만 쓴다.
    한 줄 = 이름 : 원문 (발음) ▸ 번역 — 줄바꿈 없이 이어 쓰고 글자 크기·색으로 구분한다. */
    .dialogue[data-theme=gamechat]{
    --gold:#c9a768;--line:#b8975a66;--ink:#ddd7c9;--speaker:#e8cc8e;--subtle:#8e9aab;--translate:#9fd0bf;--system:#8fbbe6;
    --panel:linear-gradient(90deg,#070a12f0,#0b0f19da 70%,#0b0f19c8);
    display:block;position:relative;margin:12px 0;padding:1px 22px 1px 12px;gap:0;border-radius:0;
    font:calc(13px * var(--dialogue-font-scale,1))/1.6 "Malgun Gothic","Apple SD Gothic Neo",sans-serif;color:var(--ink);
    background:var(--panel);border:0;border-left:1px solid var(--line);border-right:1px solid var(--line);
    box-shadow:inset -12px 0 0 #00000038,inset -13px 0 0 #b8975a22;
    }
    .dialogue[data-theme=gamechat] :is(.dialogue-speech,.dialogue-translation,.dialogue-pronunciation,.dialogue-name,.dialogue-name small,.dialogue-note){font-family:inherit}
    .dialogue[data-theme=gamechat] .speaker-portrait{display:none}
    .dialogue[data-theme=gamechat] .dialogue-body{display:block;overflow-wrap:anywhere}
    .dialogue[data-theme=gamechat] .dialogue-name{display:inline;margin:0;font-size:1em;line-height:inherit;font-weight:600;color:var(--speaker)}
    .dialogue[data-theme=gamechat] .dialogue-name small{font-size:.86em;font-weight:400;opacity:.7;margin-left:.3em;color:inherit}
    .dialogue[data-theme=gamechat] .dialogue-name::after{content:' :';margin-right:.4em;color:#c9a76899}
    .dialogue[data-theme=gamechat] .dialogue-bubble{display:inline}
    .dialogue[data-theme=gamechat] :is(.dialogue-speech,.dialogue-pronunciation,.dialogue-translation){display:inline;margin:0;font-size:1em;line-height:inherit}
    .dialogue[data-theme=gamechat] .dialogue-speech{color:var(--ink)}
    .dialogue[data-theme=gamechat] .dialogue-pronunciation{margin-left:.45em;font-size:.84em;color:var(--subtle)}
    .dialogue[data-theme=gamechat] .dialogue-pronunciation::before{content:'('}
    .dialogue[data-theme=gamechat] .dialogue-pronunciation::after{content:')'}
    .dialogue[data-theme=gamechat] .dialogue-translation{margin-left:.45em;font-size:.94em;color:var(--translate)}
    .dialogue[data-theme=gamechat] .dialogue-translation::before{content:'▸ ';font-size:.8em;color:#c9a768}
    .dialogue[data-theme=gamechat] .dialogue-note{margin:0;color:var(--system);white-space:pre-wrap;overflow-wrap:anywhere}
    .dialogue[data-theme=gamechat]::before,.dialogue[data-theme=gamechat]::after{content:none;position:absolute;pointer-events:none}

    /* 묶음 이어 붙이기 */
    .dialogue[data-theme=gamechat]:is([data-run=middle],[data-run=last]){margin-top:0}
    .dialogue[data-theme=gamechat]:is([data-run=first],[data-run=middle]){margin-bottom:0}

    /* 창 머리: 금선 탭 툴바 + 가운데 문장 + 위 모서리 꺾쇠, 스크롤 손잡이는 첫 줄 배경에 */
    .dialogue[data-theme=gamechat][data-run=first]{
    padding-top:29px;border-top:1px solid var(--line);
    background:linear-gradient(#c9a76899,#c9a76899) right 4px top 30px/3px 34px no-repeat,var(--panel);
    }
    .dialogue[data-theme=gamechat][data-run=first]::before{
    content:'';left:-1px;right:-1px;top:-1px;height:23px;
    background:var(--corner-l) left top/10px 10px no-repeat,var(--corner-r) right top/10px 10px no-repeat,
    var(--tabs) 12px 100%/150px 15px no-repeat,linear-gradient(#18203099,#0c111dcc);
    box-shadow:inset 0 -1px 0 var(--line);
    }
    .dialogue[data-theme=gamechat][data-run=first]::after{content:'';left:50%;top:-6px;width:44px;height:12px;transform:translateX(-50%);background:var(--crest) center/contain no-repeat}

    /* 창 바닥: 금선 입력칸 + 아래 모서리 꺾쇠 + 작은 문장 */
    .dialogue[data-theme=gamechat][data-run=last]{padding-bottom:31px;border-bottom:1px solid var(--line)}
    .dialogue[data-theme=gamechat][data-run=last]::after{
    content:'';left:8px;right:8px;bottom:7px;height:17px;
    background:var(--input-mark) right 6px center/9px 9px no-repeat,linear-gradient(#04060b,#0a0e18);
    box-shadow:0 0 0 1px #b8975a55,inset 0 1px 2px #000;
    }
    .dialogue[data-theme=gamechat][data-run=last]::before{
    content:'';left:-1px;right:-1px;bottom:-1px;height:10px;
    background:var(--corner-l) left top/10px 10px no-repeat,var(--corner-r) right top/10px 10px no-repeat;transform:scaleY(-1);
    }

    /* 한 줄짜리(묶음 아님): 툴바·입력칸 없이 테두리와 모서리 꺾쇠만 */
    .dialogue[data-theme=gamechat]:not([data-run]){padding-top:7px;padding-bottom:7px;padding-right:12px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);box-shadow:none}
    .dialogue[data-theme=gamechat]:not([data-run])::before{content:'';inset:-1px;background:var(--corner-l) left top/10px 10px no-repeat,var(--corner-r) right top/10px 10px no-repeat,var(--corner-bl) left bottom/10px 10px no-repeat,var(--corner-br) right bottom/10px 10px no-repeat}

    .dialogue[data-theme=gamechat]{
    --corner-l:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2010%2010%22%3E%3Cg%20transform%3D%22%22%3E%3Cpath%20d%3D%22M.5%209.5V.5H9.5%22%20fill%3D%22none%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%221%22%2F%3E%3Cpath%20d%3D%22M2.5%206V2.5H6%22%20fill%3D%22none%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.6%22%20opacity%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");--corner-r:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2010%2010%22%3E%3Cg%20transform%3D%22translate(10%200)%20scale(-1%201)%22%3E%3Cpath%20d%3D%22M.5%209.5V.5H9.5%22%20fill%3D%22none%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%221%22%2F%3E%3Cpath%20d%3D%22M2.5%206V2.5H6%22%20fill%3D%22none%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.6%22%20opacity%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
    --corner-bl:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2010%2010%22%3E%3Cg%20transform%3D%22translate(0%2010)%20scale(1%20-1)%22%3E%3Cpath%20d%3D%22M.5%209.5V.5H9.5%22%20fill%3D%22none%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%221%22%2F%3E%3Cpath%20d%3D%22M2.5%206V2.5H6%22%20fill%3D%22none%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.6%22%20opacity%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");--corner-br:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2010%2010%22%3E%3Cg%20transform%3D%22translate(10%2010)%20scale(-1%20-1)%22%3E%3Cpath%20d%3D%22M.5%209.5V.5H9.5%22%20fill%3D%22none%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%221%22%2F%3E%3Cpath%20d%3D%22M2.5%206V2.5H6%22%20fill%3D%22none%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.6%22%20opacity%3D%22.7%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
    --tabs:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20150%2015%22%3E%3Cpath%20d%3D%22M112.5%2015V4L115.5%201H145.5L148.5%204V15%22%20fill%3D%22%230c111d%22%20stroke%3D%22%23b8975a77%22%20stroke-width%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M124.5%208.5H136.5%22%20stroke%3D%22%23b8975a77%22%20stroke-width%3D%221%22%2F%3E%3Cpath%20d%3D%22M75%2015V4L78%201H108L111%204V15%22%20fill%3D%22%230c111d%22%20stroke%3D%22%23b8975a77%22%20stroke-width%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M87%208.5H99%22%20stroke%3D%22%23b8975a77%22%20stroke-width%3D%221%22%2F%3E%3Cpath%20d%3D%22M37.5%2015V4L40.5%201H70.5L73.5%204V15%22%20fill%3D%22%230c111d%22%20stroke%3D%22%23b8975a77%22%20stroke-width%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M49.5%208.5H61.5%22%20stroke%3D%22%23b8975a77%22%20stroke-width%3D%221%22%2F%3E%3Cpath%20d%3D%22M0.5%2015V4L3.5%201H33.5L36.5%204V15%22%20fill%3D%22%23c9a76833%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M13.5%208.5%2018.5%205.5%2023.5%208.5%2018.5%2011.5Z%22%20fill%3D%22%23d9b878%22%2F%3E%3C%2Fsvg%3E");
    --crest:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2044%2012%22%3E%3Cpath%20d%3D%22M0%206H14M30%206H44%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.7%22%20opacity%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M14%206Q18%202.6%2022%201%2026%202.6%2030%206%2026%209.4%2022%2011%2018%209.4%2014%206Z%22%20fill%3D%22%230b0f19%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.8%22%2F%3E%3Cpath%20d%3D%22M22%203.4%2024.6%206%2022%208.6%2019.4%206Z%22%20fill%3D%22%23d9b878%22%2F%3E%3Ccircle%20cx%3D%229%22%20cy%3D%226%22%20r%3D%221%22%20fill%3D%22%23d9b878%22%2F%3E%3Ccircle%20cx%3D%2235%22%20cy%3D%226%22%20r%3D%221%22%20fill%3D%22%23d9b878%22%2F%3E%3C%2Fsvg%3E");
    --input-mark:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2010%2010%22%3E%3Cpath%20d%3D%22M5%201%209%205%205%209%201%205Z%22%20fill%3D%22none%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.9%22%2F%3E%3Cpath%20d%3D%22M5%203.4%206.6%205%205%206.6%203.4%205Z%22%20fill%3D%22%23d9b878%22%2F%3E%3C%2Fsvg%3E");
    }

    /* 메신저 계열 슬라이더. */
    :host([data-theme=imessage]) .chronicle{
    --slider-cap:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Ccircle%20cx%3D%22-8.8%22%20cy%3D%227.4%22%20r%3D%221.7%22%20fill%3D%22%233a3a3c%22%2F%3E%3Ccircle%20cx%3D%22-10.8%22%20cy%3D%229.8%22%20r%3D%22.9%22%20fill%3D%22%233a3a3c%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%20%20%3Crect%20x%3D%22-9.6%22%20y%3D%22-6.4%22%20width%3D%2220%22%20height%3D%2213%22%20rx%3D%226.5%22%20fill%3D%22%233a3a3c%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%20%20%3Ccircle%20cx%3D%22-3.6%22%20cy%3D%22.1%22%20r%3D%221.5%22%20fill%3D%22%238e8e93%22%2F%3E%3Ccircle%20cx%3D%22.4%22%20cy%3D%22.1%22%20r%3D%221.5%22%20fill%3D%22%238e8e93%22%20opacity%3D%22.75%22%2F%3E%3Ccircle%20cx%3D%224.4%22%20cy%3D%22.1%22%20r%3D%221.5%22%20fill%3D%22%238e8e93%22%20opacity%3D%22.5%22%2F%3E%3C%2Fsvg%3E");--slider-grip:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3Cfilter%20id%3D%22s%22%20x%3D%22-1%22%20y%3D%22-1%22%20width%3D%223%22%20height%3D%223%22%3E%3CfeDropShadow%20dy%3D%22.9%22%20stdDeviation%3D%221%22%20flood-opacity%3D%220.5%22%2F%3E%3C%2Ffilter%3E%3C%2Fdefs%3E%3Ccircle%20r%3D%227.2%22%20fill%3D%22%23fff%22%20filter%3D%22url(%23s)%22%2F%3E%3Ccircle%20r%3D%227.2%22%20fill%3D%22none%22%20stroke%3D%22%230000000d%22%20stroke-width%3D%22.4%22%2F%3E%3C%2Fsvg%3E");--slider-marker:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Ccircle%20r%3D%223.4%22%20fill%3D%22%230a84ff%22%20stroke%3D%22%231b1c1e%22%20stroke-width%3D%221.2%22%2F%3E%3C%2Fsvg%3E");
    --slider-rail:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Crect%20x%3D%22-2%22%20y%3D%220%22%20width%3D%224%22%20height%3D%22304%22%20rx%3D%222%22%20fill%3D%22%233a3a3c%22%2F%3E%3C%2Fsvg%3E");--slider-rail-size:14px 100%;--slider-rail-repeat:no-repeat;
    --slider-progress:#0a84ff;--slider-progress-width:4px;--slider-accent:#4aa6ff;--slider-edge:#8e8e93;}
    :host([data-theme=imessage]) .chronicle-position{font-family:-apple-system,"SF Pro Text","Malgun Gothic",sans-serif}
    :host([data-theme=imessage]) .chronicle-position strong{font-weight:600}
    :host([data-scene-mode=light][data-theme=imessage]) .chronicle{
    --slider-cap:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Ccircle%20cx%3D%22-8.8%22%20cy%3D%227.4%22%20r%3D%221.7%22%20fill%3D%22%23e9e9eb%22%2F%3E%3Ccircle%20cx%3D%22-10.8%22%20cy%3D%229.8%22%20r%3D%22.9%22%20fill%3D%22%23e9e9eb%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%20%20%3Crect%20x%3D%22-9.6%22%20y%3D%22-6.4%22%20width%3D%2220%22%20height%3D%2213%22%20rx%3D%226.5%22%20fill%3D%22%23e9e9eb%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%20%20%3Ccircle%20cx%3D%22-3.6%22%20cy%3D%22.1%22%20r%3D%221.5%22%20fill%3D%22%238e8e93%22%2F%3E%3Ccircle%20cx%3D%22.4%22%20cy%3D%22.1%22%20r%3D%221.5%22%20fill%3D%22%238e8e93%22%20opacity%3D%22.75%22%2F%3E%3Ccircle%20cx%3D%224.4%22%20cy%3D%22.1%22%20r%3D%221.5%22%20fill%3D%22%238e8e93%22%20opacity%3D%22.5%22%2F%3E%3C%2Fsvg%3E");--slider-grip:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3Cfilter%20id%3D%22s%22%20x%3D%22-1%22%20y%3D%22-1%22%20width%3D%223%22%20height%3D%223%22%3E%3CfeDropShadow%20dy%3D%22.9%22%20stdDeviation%3D%221%22%20flood-opacity%3D%220.22%22%2F%3E%3C%2Ffilter%3E%3C%2Fdefs%3E%3Ccircle%20r%3D%227.2%22%20fill%3D%22%23fff%22%20filter%3D%22url(%23s)%22%2F%3E%3Ccircle%20r%3D%227.2%22%20fill%3D%22none%22%20stroke%3D%22%230000000d%22%20stroke-width%3D%22.4%22%2F%3E%3C%2Fsvg%3E");--slider-marker:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Ccircle%20r%3D%223.4%22%20fill%3D%22%230a84ff%22%20stroke%3D%22%23ffffff%22%20stroke-width%3D%221.2%22%2F%3E%3C%2Fsvg%3E");
    --slider-rail:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Crect%20x%3D%22-2%22%20y%3D%220%22%20width%3D%224%22%20height%3D%22304%22%20rx%3D%222%22%20fill%3D%22%23e5e5ea%22%2F%3E%3C%2Fsvg%3E");--slider-rail-size:14px 100%;--slider-rail-repeat:no-repeat;
    --slider-progress:#0a84ff;--slider-progress-width:4px;--slider-accent:#0a7cff;--slider-edge:#8e8e93;}
    :host([data-theme=kakao]) .chronicle{
    --slider-cap:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Crect%20x%3D%22-10%22%20y%3D%22-10%22%20width%3D%2220%22%20height%3D%2220%22%20rx%3D%225%22%20fill%3D%22%23fee500%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M0-6.2C4.6-6.2%207.6-3.6%207.6-.4S4.6%205.2%200%205.2C-.7%205.2-1.4%205.1-2%205L-5.2%207.2-4.4%203.9C-6.4%202.9-7.6%201.4-7.6-.4-7.6-3.6-4.6-6.2%200-6.2Z%22%20fill%3D%22%233c1e1e%22%2F%3E%3C%2Fsvg%3E");--slider-grip:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cpath%20d%3D%22M6.6-4.4H-4.6Q-6.6-4.4-6.6-2.4V2.4Q-6.6%204.4-4.6%204.4H4.6Q6.6%204.4%206.6%202.4Z%22%20fill%3D%22%23fee500%22%20stroke%3D%22%2300000066%22%20stroke-width%3D%22.5%22%2F%3E%3Cpath%20d%3D%22M6.6-4.4%209-4.8%206.6-1.6Z%22%20fill%3D%22%23fee500%22%2F%3E%3C%2Fsvg%3E");--slider-marker:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Crect%20x%3D%22-5.6%22%20y%3D%22-2.3%22%20width%3D%2211.2%22%20height%3D%224.6%22%20rx%3D%222.3%22%20fill%3D%22%23ffffff40%22%2F%3E%3Cpath%20d%3D%22M-3%200H3%22%20stroke%3D%22%23fff%22%20stroke-width%3D%22.9%22%20stroke-linecap%3D%22round%22%20opacity%3D%22.9%22%2F%3E%3C%2Fsvg%3E");
    --slider-rail:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Crect%20x%3D%22-.6%22%20y%3D%220%22%20width%3D%221.2%22%20height%3D%22304%22%20fill%3D%22%238a7a5c%22%2F%3E%3C%2Fsvg%3E");--slider-rail-size:14px 100%;--slider-rail-repeat:no-repeat;
    --slider-progress:#fee500;--slider-progress-width:2px;--slider-accent:#fee500;--slider-edge:#8a835f;}
    :host([data-theme=kakao]) .chronicle-position{font-family:"Apple SD Gothic Neo","Malgun Gothic",sans-serif}
    :host([data-theme=kakao]) .chronicle-position strong{font-weight:600}
    :host([data-scene-mode=light][data-theme=kakao]) .chronicle{
    --slider-cap:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Crect%20x%3D%22-10%22%20y%3D%22-10%22%20width%3D%2220%22%20height%3D%2220%22%20rx%3D%225%22%20fill%3D%22%23fee500%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M0-6.2C4.6-6.2%207.6-3.6%207.6-.4S4.6%205.2%200%205.2C-.7%205.2-1.4%205.1-2%205L-5.2%207.2-4.4%203.9C-6.4%202.9-7.6%201.4-7.6-.4-7.6-3.6-4.6-6.2%200-6.2Z%22%20fill%3D%22%233c1e1e%22%2F%3E%3C%2Fsvg%3E");--slider-grip:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cpath%20d%3D%22M6.6-4.4H-4.6Q-6.6-4.4-6.6-2.4V2.4Q-6.6%204.4-4.6%204.4H4.6Q6.6%204.4%206.6%202.4Z%22%20fill%3D%22%23fee500%22%20stroke%3D%22%23d9c200%22%20stroke-width%3D%22.5%22%2F%3E%3Cpath%20d%3D%22M6.6-4.4%209-4.8%206.6-1.6Z%22%20fill%3D%22%23fee500%22%2F%3E%3C%2Fsvg%3E");--slider-marker:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Crect%20x%3D%22-5.6%22%20y%3D%22-2.3%22%20width%3D%2211.2%22%20height%3D%224.6%22%20rx%3D%222.3%22%20fill%3D%22%2300000033%22%2F%3E%3Cpath%20d%3D%22M-3%200H3%22%20stroke%3D%22%23fff%22%20stroke-width%3D%22.9%22%20stroke-linecap%3D%22round%22%20opacity%3D%22.9%22%2F%3E%3C%2Fsvg%3E");
    --slider-rail:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Crect%20x%3D%22-.6%22%20y%3D%220%22%20width%3D%221.2%22%20height%3D%22304%22%20fill%3D%22%233c1e1e55%22%2F%3E%3C%2Fsvg%3E");--slider-rail-size:14px 100%;--slider-rail-repeat:no-repeat;
    --slider-progress:#fee500;--slider-progress-width:2px;--slider-accent:#7a6500;--slider-edge:#9a9172;}
    :host([data-theme=discord]) .chronicle{
    --slider-cap:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Ccircle%20r%3D%2210.8%22%20fill%3D%22none%22%20stroke%3D%22%2323a55a40%22%20stroke-width%3D%221.2%22%2F%3E%3Ccircle%20r%3D%229.4%22%20fill%3D%22none%22%20stroke%3D%22%2323a55a%22%20stroke-width%3D%221.5%22%2F%3E%3Ccircle%20r%3D%227.6%22%20fill%3D%22%235865f2%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M-4%201.4V0A4%204%200%200%201%204%200V1.4%22%20fill%3D%22none%22%20stroke%3D%22%23fff%22%20stroke-width%3D%221.2%22%20stroke-linecap%3D%22round%22%2F%3E%3Crect%20x%3D%22-4.9%22%20y%3D%22.6%22%20width%3D%222.2%22%20height%3D%223.6%22%20rx%3D%22.9%22%20fill%3D%22%23fff%22%2F%3E%3Crect%20x%3D%222.7%22%20y%3D%22.6%22%20width%3D%222.2%22%20height%3D%223.6%22%20rx%3D%22.9%22%20fill%3D%22%23fff%22%2F%3E%3C%2Fsvg%3E");--slider-grip:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22f%22%20x1%3D%220%22%20y1%3D%22-4%22%20x2%3D%220%22%20y2%3D%224%22%20gradientUnits%3D%22userSpaceOnUse%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23f6f7f9%22%2F%3E%3Cstop%20offset%3D%22.5%22%20stop-color%3D%22%23b9bdc4%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23e3e5e8%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Crect%20x%3D%22-7%22%20y%3D%22-4%22%20width%3D%2214%22%20height%3D%228%22%20rx%3D%221.4%22%20fill%3D%22url(%23f)%22%20stroke%3D%22%231e1f22%22%20stroke-width%3D%22.6%22%2F%3E%3Cpath%20d%3D%22M-5.4-2H5.4M-5.4%202H5.4%22%20stroke%3D%22%2380848e%22%20stroke-width%3D%22.4%22%2F%3E%3Cpath%20d%3D%22M-6.2%200H6.2%22%20stroke%3D%22%2323a55a%22%20stroke-width%3D%22.9%22%2F%3E%3C%2Fsvg%3E");--slider-marker:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Crect%20x%3D%22-4.2%22%20y%3D%22-2.4%22%20width%3D%228.4%22%20height%3D%224.8%22%20rx%3D%221.2%22%20fill%3D%22%23f0b232%22%20opacity%3D%22.28%22%2F%3E%3Crect%20x%3D%22-3%22%20y%3D%22-1.4%22%20width%3D%226%22%20height%3D%222.8%22%20rx%3D%22.7%22%20fill%3D%22%23f0b232%22%20stroke%3D%22%231e1f22%22%20stroke-width%3D%22.5%22%2F%3E%3C%2Fsvg%3E");
    --slider-rail:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%2012%22%20preserveAspectRatio%3D%22none%22%3E%3Crect%20x%3D%22-1.7%22%20y%3D%220%22%20width%3D%223.4%22%20height%3D%2212%22%20fill%3D%22%23111214%22%2F%3E%3Cpath%20d%3D%22M-1.7%200V12M1.7%200V12%22%20stroke%3D%22%233f4147%22%20stroke-width%3D%22.45%22%2F%3E%3Cpath%20d%3D%22M-5.2%206H-3.2M3.2%206H5.2%22%20stroke%3D%22%234e5058%22%20stroke-width%3D%22.55%22%20stroke-linecap%3D%22round%22%2F%3E%3C%2Fsvg%3E");--slider-rail-size:14px 12px;--slider-rail-repeat:repeat-y;
    --slider-progress:linear-gradient(#57f287,#23a55a);--slider-progress-width:1.6px;--slider-accent:#57d38c;--slider-edge:#80848e;}
    :host([data-theme=discord]) .chronicle-position{font-family:"gg sans","Noto Sans KR","Malgun Gothic",sans-serif}
    :host([data-theme=discord]) .chronicle-position strong{font-weight:600}
    :host([data-scene-mode=light][data-theme=discord]) .chronicle{
    --slider-cap:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Ccircle%20r%3D%2210.8%22%20fill%3D%22none%22%20stroke%3D%22%2323a55a40%22%20stroke-width%3D%221.2%22%2F%3E%3Ccircle%20r%3D%229.4%22%20fill%3D%22none%22%20stroke%3D%22%2323a55a%22%20stroke-width%3D%221.5%22%2F%3E%3Ccircle%20r%3D%227.6%22%20fill%3D%22%235865f2%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M-4%201.4V0A4%204%200%200%201%204%200V1.4%22%20fill%3D%22none%22%20stroke%3D%22%23fff%22%20stroke-width%3D%221.2%22%20stroke-linecap%3D%22round%22%2F%3E%3Crect%20x%3D%22-4.9%22%20y%3D%22.6%22%20width%3D%222.2%22%20height%3D%223.6%22%20rx%3D%22.9%22%20fill%3D%22%23fff%22%2F%3E%3Crect%20x%3D%222.7%22%20y%3D%22.6%22%20width%3D%222.2%22%20height%3D%223.6%22%20rx%3D%22.9%22%20fill%3D%22%23fff%22%2F%3E%3C%2Fsvg%3E");--slider-grip:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22f%22%20x1%3D%220%22%20y1%3D%22-4%22%20x2%3D%220%22%20y2%3D%224%22%20gradientUnits%3D%22userSpaceOnUse%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23f6f7f9%22%2F%3E%3Cstop%20offset%3D%22.5%22%20stop-color%3D%22%23b9bdc4%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23e3e5e8%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Crect%20x%3D%22-7%22%20y%3D%22-4%22%20width%3D%2214%22%20height%3D%228%22%20rx%3D%221.4%22%20fill%3D%22url(%23f)%22%20stroke%3D%22%2380848e%22%20stroke-width%3D%22.6%22%2F%3E%3Cpath%20d%3D%22M-5.4-2H5.4M-5.4%202H5.4%22%20stroke%3D%22%2380848e%22%20stroke-width%3D%22.4%22%2F%3E%3Cpath%20d%3D%22M-6.2%200H6.2%22%20stroke%3D%22%2323a55a%22%20stroke-width%3D%22.9%22%2F%3E%3C%2Fsvg%3E");--slider-marker:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Crect%20x%3D%22-4.2%22%20y%3D%22-2.4%22%20width%3D%228.4%22%20height%3D%224.8%22%20rx%3D%221.2%22%20fill%3D%22%23f0b232%22%20opacity%3D%22.28%22%2F%3E%3Crect%20x%3D%22-3%22%20y%3D%22-1.4%22%20width%3D%226%22%20height%3D%222.8%22%20rx%3D%22.7%22%20fill%3D%22%23f0b232%22%20stroke%3D%22%23fff%22%20stroke-width%3D%22.5%22%2F%3E%3C%2Fsvg%3E");
    --slider-rail:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%2012%22%20preserveAspectRatio%3D%22none%22%3E%3Crect%20x%3D%22-1.7%22%20y%3D%220%22%20width%3D%223.4%22%20height%3D%2212%22%20fill%3D%22%23d4d7dc%22%2F%3E%3Cpath%20d%3D%22M-1.7%200V12M1.7%200V12%22%20stroke%3D%22%23b5b9bf%22%20stroke-width%3D%22.45%22%2F%3E%3Cpath%20d%3D%22M-5.2%206H-3.2M3.2%206H5.2%22%20stroke%3D%22%23a6abb3%22%20stroke-width%3D%22.55%22%20stroke-linecap%3D%22round%22%2F%3E%3C%2Fsvg%3E");--slider-rail-size:14px 12px;--slider-rail-repeat:repeat-y;
    --slider-progress:linear-gradient(#57f287,#23a55a);--slider-progress-width:1.6px;--slider-accent:#1a8048;--slider-edge:#80848e;}
    :host([data-theme=gamechat]) .chronicle{
    --slider-cap:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cpath%20d%3D%22M-12-2H-6.4M6.4-2H12%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%22-9.4%22%20cy%3D%22-2%22%20r%3D%221%22%20fill%3D%22%23d9b878%22%2F%3E%3Ccircle%20cx%3D%229.4%22%20cy%3D%22-2%22%20r%3D%221%22%20fill%3D%22%23d9b878%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M0%204.4V12%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.8%22%20opacity%3D%220.65%22%2F%3E%3Cpath%20d%3D%22M0%206.6%201.3%208.2%200%209.8-1.3%208.2Z%22%20fill%3D%22%23d9b878%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M-6.4-2Q-3.4-6.2%200-8.6%203.4-6.2%206.4-2%203.4%202.2%200%204.6-3.4%202.2-6.4-2Z%22%20fill%3D%22%230b0f19%22%20stroke%3D%22%23d9b878%22%20stroke-width%3D%22.9%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M0-5.4%203.4-2%200%201.4-3.4-2Z%22%20fill%3D%22%23d9b878%22%2F%3E%3Cpath%20d%3D%22M0-5.4%203.4-2H-3.4Z%22%20fill%3D%22%23ffffff%22%20opacity%3D%22.18%22%2F%3E%3C%2Fsvg%3E");--slider-grip:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3CradialGradient%20id%3D%22g%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23fff3cf%22%20stop-opacity%3D%220.9%22%2F%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23d9b878%22%20stop-opacity%3D%220.45%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23d9b878%22%20stop-opacity%3D%220%22%2F%3E%3C%2FradialGradient%3E%3C%2Fdefs%3E%0A%20%20%20%20%20%20%20%20%3Ccircle%20r%3D%226.6%22%20fill%3D%22url(%23g)%22%3E%3C%2Fcircle%3E%0A%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M-8%200Q0-1%208%200%200%201-8%200Z%22%20fill%3D%22%23fff3cf%22%2F%3E%3Cpath%20d%3D%22M0-5Q.8%200%200%205-.8%200%200-5Z%22%20fill%3D%22%23fff3cf%22%2F%3E%0A%20%20%20%20%20%20%20%20%3Ccircle%20r%3D%221.4%22%20fill%3D%22%23fff%22%20stroke%3D%22none%22%20stroke-width%3D%22.4%22%2F%3E%3C%2Fsvg%3E");--slider-marker:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cpath%20d%3D%22M0-2.6%202.6%200%200%202.6-2.6%200Z%22%20fill%3D%22none%22%20stroke%3D%22%23b8975a%22%20stroke-width%3D%22.9%22%2F%3E%3C%2Fsvg%3E");
    --slider-rail:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Crect%20x%3D%22-.5%22%20y%3D%220%22%20width%3D%221%22%20height%3D%22304%22%20fill%3D%22%23d9b878%22%20opacity%3D%220.4%22%2F%3E%3C%2Fsvg%3E");--slider-rail-size:14px 100%;--slider-rail-repeat:no-repeat;
    --slider-progress:#d9b878;--slider-progress-width:1.4px;--slider-accent:#d9b878;--slider-edge:#8a7448;}
    :host([data-theme=gamechat]) .chronicle-position{font-family:Georgia,"Batang",serif}
    :host([data-scene-mode=light][data-theme=gamechat]) .chronicle{
    --slider-cap:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-12%20-12%2024%2024%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cpath%20d%3D%22M-12-2H-6.4M6.4-2H12%22%20stroke%3D%22%23a8843f%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%22-9.4%22%20cy%3D%22-2%22%20r%3D%221%22%20fill%3D%22%23a8843f%22%2F%3E%3Ccircle%20cx%3D%229.4%22%20cy%3D%22-2%22%20r%3D%221%22%20fill%3D%22%23a8843f%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M0%204.4V12%22%20stroke%3D%22%23a8843f%22%20stroke-width%3D%22.8%22%20opacity%3D%220.7%22%2F%3E%3Cpath%20d%3D%22M0%206.6%201.3%208.2%200%209.8-1.3%208.2Z%22%20fill%3D%22%23a8843f%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M-6.4-2Q-3.4-6.2%200-8.6%203.4-6.2%206.4-2%203.4%202.2%200%204.6-3.4%202.2-6.4-2Z%22%20fill%3D%22%230b0f19%22%20stroke%3D%22%23a8843f%22%20stroke-width%3D%22.9%22%2F%3E%0A%20%20%20%20%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M0-5.4%203.4-2%200%201.4-3.4-2Z%22%20fill%3D%22%23a8843f%22%2F%3E%3Cpath%20d%3D%22M0-5.4%203.4-2H-3.4Z%22%20fill%3D%22%23ffffff%22%20opacity%3D%22.18%22%2F%3E%3C%2Fsvg%3E");--slider-grip:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-11%20-11%2022%2022%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cdefs%3E%3CradialGradient%20id%3D%22g%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23a8843f%22%20stop-opacity%3D%220.55%22%2F%3E%3Cstop%20offset%3D%22.45%22%20stop-color%3D%22%23a8843f%22%20stop-opacity%3D%220.25%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23a8843f%22%20stop-opacity%3D%220%22%2F%3E%3C%2FradialGradient%3E%3C%2Fdefs%3E%0A%20%20%20%20%20%20%20%20%3Ccircle%20r%3D%226.6%22%20fill%3D%22url(%23g)%22%3E%3C%2Fcircle%3E%0A%20%20%20%20%20%20%20%20%3Cpath%20d%3D%22M-8%200Q0-1%208%200%200%201-8%200Z%22%20fill%3D%22%23a8843f%22%2F%3E%3Cpath%20d%3D%22M0-5Q.8%200%200%205-.8%200%200-5Z%22%20fill%3D%22%23a8843f%22%2F%3E%0A%20%20%20%20%20%20%20%20%3Ccircle%20r%3D%221.4%22%20fill%3D%22%23fff%22%20stroke%3D%22%23a8843f%22%20stroke-width%3D%22.4%22%2F%3E%3C%2Fsvg%3E");--slider-marker:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%20-7%2014%2014%22%20preserveAspectRatio%3D%22xMidYMid%20meet%22%3E%3Cpath%20d%3D%22M0-2.6%202.6%200%200%202.6-2.6%200Z%22%20fill%3D%22none%22%20stroke%3D%22%238a6a33%22%20stroke-width%3D%22.9%22%2F%3E%3C%2Fsvg%3E");
    --slider-rail:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%22-7%200%2014%20304%22%20preserveAspectRatio%3D%22none%22%3E%3Crect%20x%3D%22-.5%22%20y%3D%220%22%20width%3D%221%22%20height%3D%22304%22%20fill%3D%22%23a8843f%22%20opacity%3D%220.45%22%2F%3E%3C%2Fsvg%3E");--slider-rail-size:14px 100%;--slider-rail-repeat:no-repeat;
    --slider-progress:#a8843f;--slider-progress-width:1.4px;--slider-accent:#a8843f;--slider-edge:#8a7448;}
  `;
  const pageCSS = String.raw`
    /* 크랙 원본 DOM에 적용하는 몰입 표시 제어. 설정창·대사 스타일은 Shadow DOM 전용 CSS에 둔다. */
    [data-cc-focus-hidden],
    [data-cc-focus-source] {
      display: none !important;
    }

    /* 입력창은 화면 높이의 절반까지만 늘어난다. */
    [data-cc-focus-grow] {
      max-height: 50dvh !important;
      overflow-y: auto !important;
      min-height: 0 !important;
    }

    /* 슬라이더 이동 중 검색 조작 UI만 숨긴다. 명시적으로 검색을 열면 이 상태를 해제한다. */
    [data-cc-focus-navigation] div:has(> section[aria-label="메시지 검색"]),
    [data-cc-focus-navigation] [role="toolbar"][aria-label="검색 결과 이동"] {
      display: none !important;
    }

    /* 1024px 미만에서 크랙은 검색창 아래에 투명한 제목줄을 두므로, 검색창을 숨긴 슬라이더 이동 중에는 그 자리도 접는다. */
    @media (width < 64rem) {
      [data-cc-focus-navigation] div:has(> [role="toolbar"][aria-label="검색 결과 이동"]) .max-lg\:invisible {
        display: none !important;
      }
    }
  `;

  const commonCSS = GM_getResourceText('ccCommon');
  let sharedSheet;
  if (page.CSSStyleSheet?.prototype.replaceSync) {
    sharedSheet = new page.CSSStyleSheet();
    sharedSheet.replaceSync(extensionCSS);
  }

  // 각 Shadow DOM에 이 스크립트의 전용 CSS와 필요한 공용 프레임을 적용한다.
  function addStyle(root, common = false) {
    if (sharedSheet) root.adoptedStyleSheets = [sharedSheet];
    else {
      const style = make('style');
      style.textContent = extensionCSS;
      root.append(style);
    }
    if (common) {
      const style = make('style');
      style.textContent = commonCSS;
      root.prepend(style);
    }
  }

  // @import로 가져온 CSS에서도 폰트명을 찾아 별도 입력 없이 적용한다.
  async function readFontFamily(css, base = page.location.href, visited = new Set()) {
    const family = /\bfont-family\s*:\s*([^;}]+)/i.exec(css)?.[1].trim();
    if (family) return family;
    for (const match of css.matchAll(/@import\s+(?:url\(\s*(['"]?)(.*?)\1\s*\)|(['"])(.*?)\3)[^;]*;/gi)) {
      const url = new page.URL(match[2] || match[4], base).href;
      if (visited.has(url)) continue;
      visited.add(url);
      const response = await nativeFetch(url, { credentials: 'omit' });
      if (!response.ok) throw new Error('웹폰트 CSS를 불러오지 못했습니다.');
      const importedFamily = await readFontFamily(await response.text(), response.url, visited);
      if (importedFamily) return importedFamily;
    }
    return '';
  }

  // 웹폰트 CSS는 선택한 폰트와 설정창의 등록 폰트만 문서에 등록해 대사마다 중복 로드하지 않는다.
  function syncThemeFonts() {
    const parent = doc.head || doc.documentElement;
    if (!parent) return;
    const sources = new Set([fontSource(settings), ...(draft?.fonts.map(font => font.source) || [])].filter(Boolean));
    for (const [css, font] of themeFonts) if (!sources.has(css)) {
      font.style.remove();
      themeFonts.delete(css);
    }
    for (const css of sources) if (!themeFonts.has(css)) {
      const style = make('style');
      style.dataset.ccFocusOwned = '';
      style.textContent = css;
      parent.append(style);
      const family = readFontFamily(css).catch(error => { showError(error); return ''; });
      themeFonts.set(css, { style, family });
    }
  }

  // 화자 이미지 Blob마다 재사용할 URL을 만든다.
  function imageUrl(blob) {
    if (!imageUrls.has(blob)) imageUrls.set(blob, page.URL.createObjectURL(blob));
    return imageUrls.get(blob);
  }

  // 더 이상 쓰지 않는 이미지 URL을 해제한다.
  function releaseUnusedImages() {
    const keep = new Set([...portraits.values(), ...(draftPortraits?.values() || [])]);
    for (const [blob, url] of imageUrls) if (!keep.has(blob)) {
      page.URL.revokeObjectURL(url);
      imageUrls.delete(blob);
    }
  }

  // 설정창을 한 번 만들고 편집 이벤트를 연결한다.
  function ensureUI() {
    if (ui) return;
    uiHost = make('div');
    uiHost.id = 'cc-immersion-host';
    uiHost.dataset.ccFocusOwned = '';
    uiHost.style.cssText = 'position:fixed;inset:0;z-index:2147483600;pointer-events:none;';
    ui = uiHost.attachShadow({ mode: 'open' });
    addStyle(ui, true);
    uiShell = make('div');
    uiShell.innerHTML = SETTINGS_HTML;
    ui.append(uiShell);
    doc.body.append(uiHost);
    ui.addEventListener('keydown', event => event.stopPropagation());
    ui.addEventListener('keyup', event => event.stopPropagation());
    ui.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => selectTab(button.dataset.tab)));
    for (const [id, key] of Object.entries({
      'hide-left': 'hideLeft',
      'hide-top': 'hideTop',
      'close-right': 'closeRight',
      'auto-grow': 'autoGrow',
      'show-slider': 'showSlider'
    })) {
      $(id).addEventListener('change', () => {
        if (draft) draft[key] = $(id).checked;
      });
    }
    themes.forEach(([id, label, symbol]) => {
      const button = make('button', 'theme-choice');
      button.dataset.theme = id;
      button.append(make('span', 'theme-art ' + id, symbol), make('span', 'theme-label', label));
      button.addEventListener('click', () => applyTheme(id));
      $('theme-picker').append(button);
    });
    $('pattern-manager-close').addEventListener('click', closePatternManager);
    $('pattern-manager-apply').addEventListener('click', applyManagerSelection);
    $('theme-font-size').addEventListener('input', () => {
      if (!draft) return;
      draft.fontSize = Number($('theme-font-size').value);
      $('theme-font-size-value').textContent = draft.fontSize + '%';
      updatePreview();
    });
    $('font-name-input').addEventListener('input', () => { $('font-editor-error').textContent = ''; });
    $('font-source-input').addEventListener('input', () => { $('font-editor-error').textContent = ''; });
    $('font-editor-submit').addEventListener('click', submitFontEditor);
    $('font-editor-cancel').addEventListener('click', closeFontEditor);
    $('font-editor-close').addEventListener('click', closeFontEditor);
    ui.querySelectorAll('button[data-scene-mode]').forEach(button => button.addEventListener('click', () => setPreviewMode(button.dataset.sceneMode)));
    $('template-input').addEventListener('input', () => { $('pattern-editor-error').textContent = ''; });
    $('pattern-editor-submit').addEventListener('click', submitPatternEditor);
    $('pattern-editor-cancel').addEventListener('click', closePatternEditor);
    $('pattern-editor-close').addEventListener('click', closePatternEditor);
    $('sample-input').addEventListener('input', updatePreview);
    $('auto-pronunciation').addEventListener('change', () => {
      if (!draft) return;
      draft.autoPronunciation = $('auto-pronunciation').checked;
      if (draft.autoPronunciation && (pronunciationError || pronunciationStatus.jmdict.startsWith('로드 실패'))) stopPronunciationWorker();
      syncPronunciationWorker();
      updatePreview();
    });
    $('pronunciation-language').addEventListener('change', () => {
      if (!draft) return;
      draft.pronunciationLanguage = $('pronunciation-language').value;
      renderPronunciationStatus();
      updatePreview();
    });
    ui.querySelectorAll('button[data-english-mode]').forEach(button => button.addEventListener('click', () => {
      if (!draft) return;
      draft.englishPronunciation = button.dataset.englishMode;
      renderPronunciationStatus();
      updatePreview();
    }));
    $('speaker-form').addEventListener('submit', event => {
      event.preventDefault();
      const name = normalizeName($('speaker-name').value);
      if (!name) {
        toast('대사 원문에 나오는 화자 이름을 입력해주세요.');
        return;
      }
      chooseImage(name);
    });
    $('speaker-file').addEventListener('change', uploadPortrait);
    $('close-settings').addEventListener('click', closeSettings);
    $('cancel-settings').addEventListener('click', closeSettings);
    $('save-preview').addEventListener('click', saveSettings);
    $('toggle-immersion').addEventListener('click', toggleImmersion);
    $('bookmark-rooms').addEventListener('click', openBookmarkRooms);
    $('bookmark-back').addEventListener('click', () => { bookmarkRoom = ''; renderBookmarkRooms(); });
    $('bookmark-browser-close').addEventListener('click', () => { $('bookmark-browser').hidden = true; });
  }

  // 작업 결과를 설정창 위에 잠시 표시한다.
  function toast(message) {
    if (!doc.body) return;
    ensureUI();
    $('toast').textContent = message;
    $('toast').hidden = false;
    page.clearTimeout(toastTimer);
    toastTimer = page.setTimeout(() => {
      $('toast').hidden = true;
    }, 4000);
  }

  // 중단된 요청을 제외한 오류를 사용자에게 표시한다.
  function showError(error) {
    if (!suspended && error?.name !== 'AbortError') toast(error.message || '작업을 완료하지 못했습니다.');
  }

  // 모바일은 한 탭만 표시하고 PC는 두 대분류를 나란히 표시한다.
  function selectTab(tab) {
    activeTab = tab;
    const mobile = page.matchMedia('(max-width: 767px)').matches;
    ui.querySelectorAll('[data-tab]').forEach(button => {
      const selected = button.dataset.tab === tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    $('screen-panel').hidden = mobile && tab === 'theme';
    $('screen-section').hidden = mobile && tab !== 'screen';
    $('bookmarks-panel').hidden = mobile && tab !== 'bookmarks';
    $('theme-panel').hidden = mobile && tab !== 'theme';
  }

  // 화면·대사 설정의 편집 사본을 만들고 미리보기를 준비한다.
  async function openSettings() {
    await storageReady;
    if (storageError) { showError(storageError); return; }
    if (!chatId || storageLoading) { toast('채팅방 설정을 불러온 뒤 다시 시도해주세요.'); return; }
    if (!doc.body) return;
    ensureUI();
    closeBookmarkPopover();
    if (draft) {
      $('focus-window').focus();
      return;
    }
    draft = page.structuredClone(settings);
    draftPortraits = new Map(portraits);
    imageEditReady = false;
    draftBookmarks = new Map();
    for (const [id, key] of Object.entries({
      'hide-left': 'hideLeft',
      'hide-top': 'hideTop',
      'close-right': 'closeRight',
      'auto-grow': 'autoGrow',
      'show-slider': 'showSlider'
    })) $(id).checked = draft[key];
    $('sample-input').value = storySample();
    pendingDelete = null;
    pendingFontDelete = null;
    $('auto-pronunciation').checked = draft.autoPronunciation;
    $('theme-font-size').value = String(draft.fontSize);
    $('theme-font-size-value').textContent = draft.fontSize + '%';
    $('pronunciation-language').value = draft.pronunciationLanguage;
    $('always-on').checked = alwaysOn;
    syncPronunciationWorker();
    $('settings-scrim').hidden = false;
    setPreviewMode(sceneMode());
    selectTab(activeTab);
    renderThemeButtons();
    renderFonts();
    renderSpeakers();
    updatePreview();
    updateToggleButton();
    refreshBookmarks();
    $('close-settings').focus();
  }

  // 취소하면 설정 사본과 미리보기에만 쓰던 이미지 URL을 정리한다.
  function closeSettings() {
    if (saving) return;
    previewRevision += 1;
    $('settings-scrim').hidden = true;
    $('bookmark-browser').hidden = true;
    closeThemePopover();
    closePatternManager();
    closePatternEditor();
    closeFontEditor();
    draft = null;
    draftPortraits = null;
    draftBookmarks = null;
    syncThemeFonts();
    syncPronunciationWorker();
    releaseUnusedImages();
    editor()?.focus();
  }

  // 대사 패턴을 검증한 뒤 저장된 설정을 실제 몰입 화면에도 반영한다.
  async function saveSettings() {
    if (!draft || saving) return;
    if (bookmarkSaving) { toast('북마크 저장 중입니다. 잠시 뒤 다시 시도해주세요.'); return; }
    const emptyName = [...ui.querySelectorAll('.bookmark-row .text-input, .bookmark-room-title .text-input')].find(input => !input.value.trim());
    if (emptyName) { emptyName.focus(); emptyName.reportValidity(); return; }
    saving = true;
    $('save-preview').disabled = true;
    let saved = false;
    let warning = '';
    try {
      if (storageError) throw storageError;
      const next = normalizeSettings(draft);
      const images = new Map(draftPortraits);
      const nextAlwaysOn = $('always-on').checked;
      if (JSON.stringify(next) !== JSON.stringify(settings)) {
        for (const dialogue of storyDialogues(next)) {
          if (!dialogue.pattern.template) continue;
          const result = await findMatches($('sample-input').value, { template: dialogue.code ?? dialogue.pattern.template });
          if (result.error) throw new Error(result.error);
        }
        await book.save(next, CONFIG_PATH);
        settings = next;
        saved = true;
      }
      const imagesChanged = images.size !== portraits.size || [...images].some(([name, blob]) => portraits.get(name) !== blob);
      if (imagesChanged) {
        const revision = Math.max(Date.now(), (portraitRevision ?? 0) + 1);
        const items = await imageRecords(images);
        await book.save(items.length ? { revision, items } : null, PORTRAITS_PATH);
        saved = true;
        portraitRevision = items.length ? revision : null;
        portraits = images;
        try { await cacheSettings(portraits, portraitRevision); }
        catch (error) { warning = '이미지 캐시를 갱신하지 못했습니다. ' + error.message; }
      }
      if (draftBookmarks.size) {
        const otherRoomsChanged = [...draftBookmarks.keys()].some(id => id !== chatId);
        if (otherRoomsChanged) {
          const values = {};
          for (const [id, room] of new Map([...bookmarkRooms, ...draftBookmarks])) {
            if (room.stored) values[bookmarkPath(id).slice(BOOKMARKS_PATH.length + 1)] = { title: room.title, items: room.items };
          }
          await book.save(Object.keys(values).length ? values : null, BOOKMARKS_PATH);
        } else {
          const room = draftBookmarks.get(chatId);
          await book.save(room.stored ? { title: room.title, items: room.items } : null, bookmarkPath(chatId));
        }
        for (const [id, room] of draftBookmarks) bookmarkRooms.set(id, room);
        draftBookmarks.clear();
        saved = true;
        if (otherRoomsChanged) {
          const room = await book.load(bookmarkPath(chatId));
          bookmarkRooms.set(chatId, { title: room?.title || '', items: Array.isArray(room?.items) ? room.items : [], stored: room !== null });
        }
      }
      const enableByDefault = nextAlwaysOn && !alwaysOn;
      try {
        if (nextAlwaysOn !== alwaysOn) await saveAlwaysOn(nextAlwaysOn);
        alwaysOn = nextAlwaysOn;
      } catch (error) {
        warning = '상시 켜기를 저장하지 못했습니다. ' + error.message;
        $('always-on').checked = alwaysOn;
      }
      if (enableByDefault && alwaysOn && currentChatId() && editor()) immersive = true;
      saved = true;
      toast(warning || '몰입모드 설정을 저장했습니다.');
    } catch (error) {
      showError(saved ? new Error('일부 변경사항은 저장됐습니다. ' + error.message) : error);
    } finally {
      if (saved) {
        syncThemeFonts();
        syncPronunciationWorker();
        refreshBookmarks();
        highlightRevision += 1;
        restoreHighlights();
        updateImmersion();
        updateToggleButton();
        syncPage();
      }
      saving = false;
      $('save-preview').disabled = false;
      releaseUnusedImages();
    }
  }

  // 사전 다운로드 이후의 압축 해제·색인·발음 변환은 모두 전용 워커에서 수행한다.
  function pronunciationWorkerMain() {
    const status = (dictionary, text) => self.postMessage({ type: 'status', dictionary, text });
    const hira = text => String(text).normalize('NFKC').replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 96));
    const isHan = text => /\p{Script=Han}/u.test(text);
    const validReading = text => typeof text === 'string' && text.length > 0 && text !== '*' && !isHan(text);
    let analyzerReady, supplementalReady, remoteSequence = 0;
    const remoteJobs = new Map();

    function init() {
      if (!analyzerReady) analyzerReady = (async () => {
        status('kuromoji', '불러오는 중…');
        importScripts('https://cdn.jsdelivr.net/npm/kuroshiro-analyzer-kuromoji@1.1.0/dist/kuroshiro-analyzer-kuromoji.min.js');
        const exported = self.KuromojiAnalyzer;
        const Analyzer = typeof exported === 'function' ? exported : exported.default;
        const analyzer = new Analyzer({ dictPath: 'https://cdn.jsdelivr.net/npm/kuromoji@0.1.2/dict/' });
        await analyzer.init();
        status('kuromoji', '준비됨');
        return analyzer;
      })();
      return analyzerReady;
    }

    function download(url) {
      return new Promise((resolve, reject) => {
        const requestId = ++remoteSequence;
        remoteJobs.set(requestId, { resolve, reject });
        self.postMessage({ type: 'download', requestId, url });
      });
    }

    function supplemental() {
      if (!supplementalReady) supplementalReady = (async () => {
        status('jmdict', '릴리스 확인 중…');
        const metadata = JSON.parse(new TextDecoder().decode(await download('https://api.github.com/repos/Doublevil/JmdictFurigana/releases/latest')));
        const asset = metadata.assets?.find(item => item.name === 'JmdictFurigana.json.gz')
          || metadata.assets?.find(item => item.name === 'JmdictFurigana.json');
        if (!asset) throw new Error('보조 사전 파일을 찾지 못했습니다.');
        status('jmdict', '다운로드 중…');
        const bytes = await download(asset.browser_download_url);
        status('jmdict', '색인 생성 중…');
        const stream = new Blob([bytes]).stream();
        const json = await new Response(asset.name.endsWith('.gz') ? stream.pipeThrough(new DecompressionStream('gzip')) : stream).json();
        const entries = new Map();
        for (const item of json) {
          if (typeof item.text !== 'string' || !isHan(item.text) || item.text.length > 20 || !validReading(item.reading)) continue;
          if (!entries.has(item.text)) entries.set(item.text, hira(item.reading));
        }
        status('jmdict', '준비됨');
        return entries;
      })().catch(error => {
        status('jmdict', '로드 실패: ' + error.message);
        return null;
      });
      return supplementalReady;
    }

    const kana = new Map([
      'あ:아 い:이 う:우 え:에 お:오 か:카 き:키 く:쿠 け:케 こ:코 さ:사 し:시 す:스 せ:세 そ:소 た:타 ち:치 つ:츠 て:테 と:토 な:나 に:니 ぬ:누 ね:네 の:노 は:하 ひ:히 ふ:후 へ:헤 ほ:호 ま:마 み:미 む:무 め:메 も:모 や:야 ゆ:유 よ:요 ら:라 り:리 る:루 れ:레 ろ:로 わ:와 を:오',
      'が:가 ぎ:기 ぐ:구 げ:게 ご:고 ざ:자 じ:지 ず:즈 ぜ:제 ぞ:조 だ:다 ぢ:지 づ:즈 で:데 ど:도 ば:바 び:비 ぶ:부 べ:베 ぼ:보 ぱ:파 ぴ:피 ぷ:푸 ぺ:페 ぽ:포',
      'きゃ:캬 きゅ:큐 きょ:쿄 しゃ:샤 しゅ:슈 しょ:쇼 ちゃ:차 ちゅ:추 ちょ:초 にゃ:냐 にゅ:뉴 にょ:뇨 ひゃ:햐 ひゅ:휴 ひょ:효 みゃ:먀 みゅ:뮤 みょ:묘 りゃ:랴 りゅ:류 りょ:료',
      'ぎゃ:갸 ぎゅ:규 ぎょ:교 じゃ:자 じゅ:주 じょ:조 びゃ:뱌 びゅ:뷰 びょ:뵤 ぴゃ:퍄 ぴゅ:퓨 ぴょ:표',
      'ふぁ:파 ふぃ:피 ふぇ:페 ふぉ:포 てぃ:티 でぃ:디 とぅ:투 どぅ:두 しぇ:셰 じぇ:제 ちぇ:체 うぃ:위 うぇ:웨 うぉ:워 ゔ:브 ゔぁ:바 ゔぃ:비 ゔぇ:베 ゔぉ:보 ぁ:아 ぃ:이 ぅ:우 ぇ:에 ぉ:오 ゃ:야 ゅ:유 ょ:요 ゎ:와'
    ].join(' ').split(/\s+/).map(pair => pair.split(':')));

    function toKorean(value) {
      const text = hira(value).replace(/([おこそとのほもよろをごぞどぼぽょ])う/g, '$1お');
      let output = '';
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i], code = output.charCodeAt(output.length - 1);
        if (ch === 'っ' || ch === 'ん') {
          if (code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 === 0) {
            output = output.slice(0, -1) + String.fromCharCode(code + (ch === 'っ' ? 19 : 4));
          } else output += ch === 'ん' ? '응' : '읏';
        } else if (ch === 'ー') {
          if (code >= 0xac00 && code <= 0xd7a3) {
            output += ['아', '애', '아', '애', '어', '에', '어', '에', '오', '아', '애', '에', '오', '우', '어', '에', '이', '우', '으', '이', '이'][Math.floor((code - 0xac00) / 28) % 21];
          }
        } else {
          const pair = kana.get(text.slice(i, i + 2));
          output += pair || kana.get(ch) || ch;
          if (pair) i += 1;
        }
      }
      return output.replace(/[\u00a0\t\r\n]+/g, ' ').replace(/ {2,}/g, ' ')
        .replace(/([,，、;；:：])(?=\S)/g, '$1 ')
        .replace(/((?:…)+|\.{3,})(?=\S)/g, '$1 ')
        .replace(/([!?。！？]|(?<!\.)\.(?!\.))(?=[^\s!?！？」』”’）)\]])/g, '$1 ').trim();
    }

    async function convert(text) {
      const analyzer = await init();
      const tokens = await analyzer.parse(text.normalize('NFKC'));
      const units = tokens.map(token => ({
        surface: token.surface_form,
        value: validReading(token.pronunciation) ? hira(token.pronunciation)
          : validReading(token.reading) ? hira(token.reading) : isHan(token.surface_form) ? null : hira(token.surface_form),
        pos: token.pos,
        detail: token.pos_detail_1
      }));
      // 미등록 한자어는 주변 토큰까지 포함해 가장 긴 실제 표제어로 다시 찾는다.
      const lexicon = units.some(unit => unit.value === null) ? await supplemental() : null;
      if (lexicon) for (let i = 0; i < units.length; i += 1) {
        if (units[i].value !== null) continue;
        let best;
        for (let start = Math.max(0, i - 3); start <= i; start += 1) {
          let surface = '';
          for (let end = start; end < Math.min(units.length, i + 5); end += 1) {
            surface += units[end].surface;
            if (surface.length > 20) break;
            if (end < i || !lexicon.has(surface)) continue;
            if (!best || surface.length > best.surface.length) best = { start, end, surface, value: lexicon.get(surface), pos: '名詞' };
          }
        }
        if (best) {
          units.splice(best.start, best.end - best.start + 1, best);
          i = best.start - 1;
        }
      }
      let output = '', previous;
      for (const unit of units) {
        if (unit.value === null) unit.value = '〔미확인:' + unit.surface + '〕';
        if (unit.pos === '助詞') unit.value = ({ 'は': 'わ', 'へ': 'え', 'を': 'お' })[unit.surface] || unit.value;
        const punct = /^[、。，．！？!?…・「」『』（）()\s]+$/u.test(unit.surface);
        const opening = /^[「『（(]+$/u.test(unit.surface);
        // 조사·조동사·접미사, て형 뒤의 보조동사(いる·しまう 등), 문말의 ん·の, 이어지는 숫자는 앞 단어에 붙이고, 그 뒤에서 새 어절을 시작한다.
        const attach = !output || punct || opening || unit.pos === '助詞' || unit.pos === '助動詞' || unit.detail === '接尾'
          || unit.detail === '非自立' && (['動詞', '形容詞'].includes(unit.pos) || ['ん', 'の'].includes(unit.surface))
          || previous?.opening || previous?.pos === '接頭詞' || unit.detail === '数' && previous?.detail === '数';
        if (!attach && !/[\s、。！？!?…]$/u.test(output)) output += ' ';
        output += unit.value;
        previous = { pos: unit.pos, detail: unit.detail, opening };
      }
      return toKorean(output);
    }

    const chineseInitials = { '': 11, b: 7, p: 17, m: 6, f: 17, d: 3, t: 16, n: 2, l: 5, g: 0, k: 15, h: 18, j: 12, q: 14, x: 9, zh: 12, ch: 14, sh: 9, r: 5, z: 13, c: 14, s: 10 };
    const chineseFinals = new Map([
      'a:아 o:오 e:어 ê:에 ai:아이 ei:에이 ao:아오 ou:어우 an:안 en:언 ang:앙 eng:엉 ong:웅 er:얼',
      'i:이 ia:야 ie:예 iao:야오 iou:여우 iu:여우 ian:옌 in:인 iang:양 ing:잉 iong:융',
      'u:우 ua:와 uo:워 uai:와이 uei:웨이 ui:웨이 uan:완 uen:원 un:운 uang:왕 ueng:웡',
      'ü:위 üe:웨 üan:위안 ün:윈 m:음 n:은 ng:응'
    ].join(' ').split(/\s+/).map(pair => pair.split(':')));
    let chineseReady = false, cantoneseReady = false;
    const chineseWords = new Intl.Segmenter('zh', { granularity: 'word' });
    const chineseParticle = /^[的地得了着著过過们們吗嗎呢吧啊呀啦嘛么麼里裡儿兒乎哉矣焉兮嘅咗緊喇嘞喎囉吖噃㗎咩哋]$/u;

    // 사전의 문맥별 보통화 병음을 한글로 옮긴다.
    function mandarinReadings(text) {
      if (!chineseReady) {
        status('pinyin', '불러오는 중…');
        importScripts('https://cdn.jsdelivr.net/npm/pinyin-pro@3.28.2/dist/index.js');
        chineseReady = true;
        status('pinyin', '준비됨');
      }
      return self.pinyinPro.pinyin(text, { type: 'all', toneType: 'none', traditional: true }).map(item => {
        if (!item.isZh) return /\p{Script=Han}/u.test(item.origin) ? '〔미확인:' + item.origin + '〕' : item.origin;
        const syllable = item.pinyin.normalize('NFD').replace(/[\u0300\u0301\u0304\u030c]/g, '').normalize('NFC')
          .replace(/^yu/, 'ü').replace(/^yi/, 'i').replace(/^y/, 'i').replace(/^wu/, 'u').replace(/^w/, 'u');
        const initial = /^(m|n|ng)$/.test(syllable) ? '' : /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcs])/.exec(syllable)?.[0] || '';
        let final = syllable.slice(initial.length);
        if (/^[jqx]$/.test(initial)) final = final.replace(/^u/, 'ü');
        const korean = final === 'i' && /^(zh|ch|sh|r|z|c|s)$/.test(initial) ? '으' : chineseFinals.get(final);
        return korean ? String.fromCharCode(korean.charCodeAt(0) + (chineseInitials[initial] - 11) * 588) + korean.slice(1) : '〔미확인:' + item.origin + '〕';
      });
    }

    // 사전의 문맥별 광둥어 월어병음(Jyutping)을 한글로 옮긴다. 모음 색인은 [기본, j 뒤, w 뒤] 순서다.
    const cantoneseInitials = { b: 7, p: 17, m: 6, f: 17, d: 3, t: 16, n: 2, l: 5, g: 0, k: 15, ng: 11, h: 18, gw: 0, kw: 15, w: 11, z: 13, c: 14, s: 10, j: 11 };
    const cantoneseVowels = { aa: [0, 2, 9], a: [0, 2, 9], e: [5, 7, 15], i: [20, 20, 16], o: [8, 12, 14], u: [13, 17, 13], oe: [4, 6, 14], eo: [4, 6, 14], yu: [16, 16, 16] };
    const cantoneseCodas = { m: 16, n: 4, ng: 21, p: 17, t: 19, k: 1 };
    function cantoneseReadings(text) {
      if (!cantoneseReady) {
        status('jyutping', '불러오는 중…');
        importScripts('https://cdn.jsdelivr.net/npm/to-jyutping@3.1.1/dist/index.js');
        cantoneseReady = true;
        status('jyutping', '준비됨');
      }
      return self.ToJyutping.getJyutpingList(text).map(([origin, jyutping]) => {
        if (!jyutping) return /\p{Script=Han}/u.test(origin) ? '〔미확인:' + origin + '〕' : origin;
        const syllable = jyutping.replace(/\d$/, '');
        if (syllable === 'm' || syllable === 'ng') return syllable === 'm' ? '음' : '응';
        const [, initial = '', nucleus, coda = ''] = /^(ng|gw|kw|[bpmfdtnlgkhwzcsj])?(aa|oe|eo|yu|[aeiou])(i|u|m|n|ng|p|t|k)?$/.exec(syllable) || [];
        if (!nucleus) return '〔미확인:' + origin + '〕';
        const vowel = cantoneseVowels[nucleus][initial === 'j' ? 1 : /^(gw|kw|w)$/.test(initial) ? 2 : 0];
        return String.fromCharCode(0xac00 + ((initial ? cantoneseInitials[initial] : 11) * 21 + vowel) * 28 + (cantoneseCodas[coda] || 0))
          + ({ i: '이', u: '우' }[coda] || '');
      });
    }

    // 글자별 한글 발음을 단어 단위로 띄어 쓴다.
    function convertChinese(text, cantonese) {
      const chars = cantonese ? cantoneseReadings(text) : mandarinReadings(text);
      // 사전 결과는 코드 포인트 단위라 단어 길이만큼 차례로 소비한다. 문장부호·허사는 앞에, 不·没·唔·冇 뒤 단어는 붙인다. 광둥어 呢는 주로 지시사(이것)라 허사로 보지 않는다.
      const origins = Array.from(text);
      let output = '', index = 0, previous;
      for (const { segment, isWordLike } of chineseWords.segment(text)) {
        let value = '';
        for (let length = 0; length < segment.length && index < chars.length; index += 1) {
          value += chars[index];
          length += origins[index].length;
        }
        const attach = !output || !isWordLike || chineseParticle.test(segment) && !(cantonese && segment === '呢') || /^[不没沒唔冇]$/u.test(previous);
        if (!attach) output += ' ';
        output += value;
        previous = segment;
      }
      return output.replace(/\s+/g, ' ').trim();
    }

    // 영어·독일어·루마니아어 판별은 eld(n-gram 모델)로 한다. 모델만 내려받고 대사는 워커 밖으로 나가지 않는다.
    let latinReady;
    function latinDetector() {
      latinReady ||= (async () => {
        status('eld', '불러오는 중…');
        const { eld } = await import('https://cdn.jsdelivr.net/npm/eld@2.1.1/src/entries/static.large.js/+esm');
        eld.setLanguageSubset(['en', 'de', 'ro']);
        status('eld', '준비됨');
        return eld;
      })();
      return latinReady;
    }

    // 독일어·루마니아어·불가리아어는 외래어 표기법 규칙을 구현한 한글라이즈(Go WebAssembly)로 옮긴다.
    let hangulizeReady;
    function hangulizer() {
      hangulizeReady ||= (async () => {
        status('hangulize', '불러오는 중…');
        importScripts('https://cdn.jsdelivr.net/gh/hangulize/hangulize@b951421/web/public/wasm_exec.js');
        const response = await fetch('https://cdn.jsdelivr.net/gh/hamster4762/crack-commandline-book@main/scripts/hangulize/hangulize.wasm');
        if (!response.ok) throw new Error('한글라이즈 다운로드 실패: HTTP ' + response.status);
        const go = new self.Go();
        const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), go.importObject);
        go.run(instance);
        // 불가리아어 규칙은 키릴 문자를 직접 다룬다. 라틴 문자를 키릴로 바꾸는 전처리는 키릴 구간만 넘기므로 필요 없다.
        self.hangulize.useTranslit('cyrillic[bg]', async word => word);
        status('hangulize', '준비됨');
        return self.hangulize;
      })();
      return hangulizeReady;
    }

    let englishReady;
    function englishTransliterator() {
      englishReady ||= (async () => {
        status('english', '불러오는 중…');
        const { transliterate } = await import('https://cdn.jsdelivr.net/npm/transliterate-any-to-any@1.4.64/+esm');
        status('english', '준비됨');
        return transliterate;
      })();
      return englishReady;
    }

    const converters = {
      ja: convert,
      zh: text => convertChinese(text, false),
      yue: text => convertChinese(text, true),
      de: async text => (await hangulizer())('deu', text),
      ro: async text => (await hangulizer())('ron', text),
      bg: async text => (await hangulizer())('bul', text),
      en: englishText
    };

    // 영어 외 글자(café의 é 등)가 섞이면 구간 전체를 거부하므로, 그때만 단어별로 다시 옮기고 거부된 단어는 원문을 둔다.
    async function englishText(text) {
      const transliterate = await englishTransliterator();
      const toKorean = value => transliterate(value, { from: 'en', to: 'ko' });
      return toKorean(text).catch(async () => (await Promise.all(text.split(/(\s+)/).map(word => toKorean(word).catch(() => word)))).join(''));
    }

    // 문자 체계가 같은 글자와 그 사이의 문장부호·공백을 한 구간으로 묶는다.
    const scriptRun = /(?<cjk>[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー](?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]|\P{L})*)|(?<cyr>\p{Script=Cyrillic}(?:\p{Script=Cyrillic}|\P{L})*)|(?<lat>\p{Script=Latin}(?:\p{Script=Latin}|\P{L})*)|[\s\S]/gu;
    const latinClause = /[^,;:.!?…~"“”„«»()[\]–—]+[,;:.!?…~"“”„«»()[\]–—\s]*|[,;:.!?…~"“”„«»()[\]–—\s]+/g;
    const cantoneseOnly = /[嘅咗唔冇佢哋喺嘢啲乜嚟噉咁嗰睇搵揾]/u;

    // 구간마다 언어를 정한다. 라틴 문자는 절마다 감지하되, 감지기가 확신하지 못한 짧은 절은 구간 전체의 판정을 따른다.
    async function tagLanguages(text, language) {
      const pieces = [];
      const add = (target, value) => {
        if (pieces.at(-1)?.language === target) pieces.at(-1).text += value;
        else pieces.push({ language: target, text: value });
      };
      for (const { 0: value, groups } of text.matchAll(scriptRun)) {
        if (groups.cjk && language === 'auto') add(/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 'ja' : cantoneseOnly.test(text) ? 'yue' : 'zh', value);
        else if (groups.cyr && ['auto', 'bg'].includes(language)) add('bg', value);
        else if (groups.lat && ['en', 'de', 'ro'].includes(language)) add(language, value);
        else if (groups.lat && language === 'auto') {
          const detector = await latinDetector();
          const whole = detector.detect(value).language || 'en';
          for (const clause of value.match(latinClause)) {
            const result = detector.detect(clause);
            add(/\p{L}/u.test(clause) ? (result.isReliable() ? result.language : whole) : pieces.at(-1)?.language ?? '', clause);
          }
        } else add('', value);
      }
      return pieces;
    }

    // english(자동 감지 전용): exclude 영어는 원문 유지 · mixed 다른 언어와 섞인 대사에서만 변환 · all 항상 변환.
    // 변환할 구간이 없으면 null을 돌려 발음 줄을 만들지 않는다.
    async function convertMixed(text, language, english) {
      const pieces = await tagLanguages(text, language);
      if (language === 'auto' && english !== 'all') {
        if (!pieces.some(piece => piece.language && piece.language !== 'en')) return null;
        if (english === 'exclude') for (const piece of pieces) if (piece.language === 'en') piece.language = '';
      }
      let output = '';
      for (const piece of pieces) output += piece.language ? await converters[piece.language](piece.text) : piece.text;
      return output.replace(/\s+/g, ' ').trim();
    }

    self.onmessage = async ({ data }) => {
      if (data.type === 'download-result') {
        const job = remoteJobs.get(data.requestId);
        if (!job) return;
        remoteJobs.delete(data.requestId);
        if (data.error) job.reject(new Error(data.error));
        else job.resolve(data.bytes);
        return;
      }
      try {
        const text = ['ja', 'zh', 'yue'].includes(data.language) ? await converters[data.language](data.text)
          : await convertMixed(data.text, data.language, data.english);
        self.postMessage({ id: data.id, text });
      } catch (error) {
        self.postMessage({ id: data.id, error: error.message });
      }
    };
  }

  let pronunciationWorker = null, pronunciationSequence = 0, pronunciationError = '';
  const pronunciationJobs = new Map(), pronunciationCache = new Map(), pronunciationDownloads = new Set();
  // 사전마다 이름과 상태(미로드·불러오는 중·준비됨·로드 실패)를 따로 표시한다.
  const pronunciationIdle = { kuromoji: '미로드', jmdict: '필요할 때 로드', pinyin: '미로드', jyutping: '미로드', eld: '미로드', hangulize: '미로드', english: '미로드' };
  const pronunciationNames = { kuromoji: '일본어 기본', jmdict: '일본어 보조', pinyin: '보통화', jyutping: '광둥어', eld: '언어 감지', hangulize: '한글라이즈', english: '영어' };
  const pronunciationDictionaries = { auto: Object.keys(pronunciationNames), ja: ['kuromoji', 'jmdict'], zh: ['pinyin'], yue: ['jyutping'], en: ['english'] };
  const pronunciationStatus = { ...pronunciationIdle };

  function renderPronunciationStatus() {
    if (!ui) return;
    const config = draft || settings;
    $('pronunciation-language').disabled = !config.autoPronunciation;
    ui.querySelectorAll('button[data-english-mode]').forEach(button => {
      button.disabled = !config.autoPronunciation || config.pronunciationLanguage !== 'auto';
      button.setAttribute('aria-pressed', String(button.dataset.englishMode === config.englishPronunciation));
    });
    const list = $('pronunciation-status');
    if (!config.autoPronunciation || pronunciationError) {
      const message = pronunciationError && config.autoPronunciation ? pronunciationError
        : '자동 발음 꺼짐' + (settings.autoPronunciation && draft ? ' · 저장 전까지 채팅에는 기존 설정 적용' : '');
      const item = make('span', 'dictionary', message);
      item.dataset.state = pronunciationError && config.autoPronunciation ? 'error' : 'idle';
      list.replaceChildren(item);
      return;
    }
    list.replaceChildren(...(pronunciationDictionaries[config.pronunciationLanguage] || ['hangulize']).map(key => {
      const state = pronunciationStatus[key], item = make('span', 'dictionary');
      item.dataset.state = state === '준비됨' ? 'ready' : state.startsWith('로드 실패') ? 'error' : state.endsWith('중…') ? 'loading' : 'idle';
      item.append(make('b', '', pronunciationNames[key]), make('span', '', state));
      return item;
    }));
  }

  function stopPronunciationWorker(error = '') {
    pronunciationWorker?.terminate();
    pronunciationWorker = null;
    pronunciationError = error;
    for (const request of pronunciationDownloads) request.abort();
    pronunciationDownloads.clear();
    for (const job of pronunciationJobs.values()) {
      page.clearTimeout(job.timer);
      job.resolve('');
    }
    pronunciationJobs.clear();
    pronunciationCache.clear();
    Object.assign(pronunciationStatus, pronunciationIdle);
    renderPronunciationStatus();
  }

  function syncPronunciationWorker() {
    if (!settings.autoPronunciation && !draft?.autoPronunciation) stopPronunciationWorker();
    renderPronunciationStatus();
  }

  // GM은 CORS가 필요한 사전 다운로드만 중계하고 바이너리를 그대로 워커에 넘긴다.
  function downloadPronunciationDictionary(worker, data) {
    const reply = result => {
      if (pronunciationWorker !== worker) return;
      worker.postMessage({ type: 'download-result', requestId: data.requestId, ...result }, result.bytes ? [result.bytes] : []);
    };
    const release = 'https://api.github.com/repos/Doublevil/JmdictFurigana/releases/latest';
    let request;
    const finish = result => {
      pronunciationDownloads.delete(request);
      reply(result);
    };
    try {
      const url = new page.URL(data.url);
      if (data.url !== release && !(url.protocol === 'https:' && ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'].includes(url.hostname))) {
        throw new Error('허용되지 않은 사전 주소입니다.');
      }
      request = GM_xmlhttpRequest({
        method: 'GET', url: data.url, anonymous: true, responseType: 'arraybuffer', timeout: 60000,
        headers: data.url === release ? { Accept: 'application/vnd.github+json' } : {},
        onload: response => finish(response.status >= 200 && response.status < 300
          ? { bytes: response.response } : { error: '사전 다운로드 실패: HTTP ' + response.status }),
        onerror: () => finish({ error: '사전 다운로드에 실패했습니다. 연결 및 스크립트 권한을 확인해주세요.' }),
        ontimeout: () => finish({ error: '사전 다운로드 제한 시간을 초과했습니다.' }),
        onabort: () => finish({ error: '사전 다운로드가 취소되었습니다.' })
      });
      pronunciationDownloads.add(request);
    } catch (error) {
      finish({ error: error.message });
    }
  }

  function getPronunciation(text, language, english) {
    if (suspended || pronunciationError || !settings.autoPronunciation && !draft?.autoPronunciation) return Promise.resolve('');
    const key = language + ':' + english + ':' + text;
    if (pronunciationCache.has(key)) return pronunciationCache.get(key);
    if (!pronunciationWorker) {
      try {
        const url = page.URL.createObjectURL(new page.Blob(['(' + pronunciationWorkerMain.toString() + ')();'], { type: 'text/javascript' }));
        try {
          pronunciationWorker = new page.Worker(url);
        } finally {
          page.URL.revokeObjectURL(url);
        }
        const worker = pronunciationWorker;
        worker.onmessage = ({ data }) => {
          if (worker !== pronunciationWorker) return;
          if (data.type === 'download') {
            downloadPronunciationDictionary(worker, data);
            return;
          }
          if (data.type === 'status') {
            pronunciationStatus[data.dictionary] = data.text;
            renderPronunciationStatus();
            return;
          }
          const job = pronunciationJobs.get(data.id);
          if (!job) return;
          if (data.error) {
            stopPronunciationWorker('발음 생성 실패: ' + data.error + ' 자동 발음을 껐다 켜면 다시 시도합니다.');
            return;
          }
          page.clearTimeout(job.timer);
          pronunciationJobs.delete(data.id);
          job.resolve(data.text);
        };
        worker.onerror = () => stopPronunciationWorker('발음 사전 Worker를 실행하지 못했습니다. 자동 발음을 껐다 켜면 다시 시도합니다.');
        worker.onmessageerror = worker.onerror;
      } catch {
        stopPronunciationWorker('이 브라우저에서는 발음 사전 Worker를 실행할 수 없습니다.');
        return Promise.resolve('');
      }
    }
    const promise = new Promise(resolve => {
      const id = ++pronunciationSequence;
      const timer = page.setTimeout(() => stopPronunciationWorker('사전 처리 제한 시간을 초과했습니다. 자동 발음을 껐다 켜면 다시 시도합니다.'), 180000);
      pronunciationJobs.set(id, { resolve, timer });
      try {
        pronunciationWorker.postMessage({ id, text, language, english });
      } catch {
        stopPronunciationWorker('발음 변환 요청을 전달하지 못했습니다. 자동 발음을 껐다 켜면 다시 시도합니다.');
      }
    });
    pronunciationCache.set(key, promise);
    if (pronunciationCache.size > 300) pronunciationCache.delete(pronunciationCache.keys().next().value);
    return promise;
  }

  // 정규식 실행, 미리보기, 화자 이미지 관리.
  let regexWorker = null;
  let regexSequence = 0;
  const regexJobs = new Map();

  // 정규식의 이름 있는 그룹에서 대사 필드를 추출한다.
  function scanText(text, source) {
    const expression = new RegExp(source, 'gmu');
    const matches = [];
    for (const match of text.matchAll(expression)) {
      if (!match[0] || !match.groups?.speech) continue;
      const fields = {};
      for (const key of ['name', 'translatedName', 'speech', 'translation', 'pronunciation']) {
        if (match.groups[key]?.trim()) fields[key] = match.groups[key].trim();
      }
      matches.push({ start: match.index, end: match.index + match[0].length, fields });
      if (matches.length >= 200) break;
    }
    return matches;
  }

  // 사용자 정규식 워커와 대기 작업을 정리한다.
  function stopRegexWorker(message) {
    regexWorker?.terminate();
    regexWorker = null;
    for (const job of regexJobs.values()) {
      page.clearTimeout(job.timer);
      job.resolve({ matches: [], error: message });
    }
    regexJobs.clear();
  }

  // 기본 패턴은 직접, 사용자 패턴은 제한시간이 있는 워커에서 실행한다. 패턴이 없으면 인식하지 않는다.
  async function findMatches(text, pattern) {
    if (!pattern) return { matches: [] };
    if (text.length > 1000000) return { matches: [], error: '대사가 너무 길어 원문으로 표시합니다.' };
    let source;
    try {
      source = pattern.template ? customRegex(pattern.template) : pattern.regex;
    } catch (error) {
      return { matches: [], error: error.message };
    }
    if (!pattern.template) {
      try {
        return { matches: scanText(text, source) };
      } catch {
        return { matches: [], error: '정규식의 괄호와 기호를 확인해주세요.' };
      }
    }
    // 사용자가 입력한 식은 별도 워커에서 실행해 페이지가 멈추지 않게 한다.
    if (!regexWorker) {
      try {
        const code = `
          const scanText = ${scanText.toString()};
          self.onmessage = ({ data }) => {
            try {
              self.postMessage({ id: data.id, matches: scanText(data.text, data.source) });
            } catch {
              self.postMessage({ id: data.id, matches: [], error: '정규식의 괄호와 기호를 확인해주세요.' });
            }
          };
        `;
        const url = page.URL.createObjectURL(new page.Blob([code], { type: 'text/javascript' }));
        try {
          regexWorker = new page.Worker(url);
        } finally {
          page.URL.revokeObjectURL(url);
        }
        regexWorker.onmessage = event => {
          const job = regexJobs.get(event.data.id);
          if (!job) return;
          page.clearTimeout(job.timer);
          regexJobs.delete(event.data.id);
          job.resolve(event.data);
        };
        regexWorker.onerror = () => stopRegexWorker('커스텀 정규식 실행을 시작하지 못했습니다.');
      } catch {
        return { matches: [], error: '이 브라우저에서는 커스텀 정규식 실행을 시작할 수 없습니다.' };
      }
    }
    return new Promise(resolve => {
      const id = ++regexSequence;
      const timer = page.setTimeout(() => stopRegexWorker('정규식 처리 제한 시간(2초)을 초과했습니다.'), 2000);
      regexJobs.set(id, { resolve, timer });
      regexWorker.postMessage({ id, text, source });
    });
  }

  // 작품에 연결된 패턴을 모두 적용한다. 일반 구간은 일반 형식, 코드 블록은 ``` 로 감싼 형식만 쓴다.
  // 겹치면 더 긴 구간, 채워진 항목이 많은 쪽, 패턴 순서대로 하나만 남긴다.
  async function matchDialogues(text, dialogues, code) {
    const found = [];
    for (const [index, dialogue] of dialogues.entries()) {
      if ((dialogue.code !== null) !== code) continue;
      const result = await findMatches(text, code ? { template: dialogue.code } : dialogue.pattern);
      if (result.error) return { items: [], error: result.error };
      for (const match of result.matches) found.push({ ...match, index, theme: dialogue.theme });
    }
    found.sort((a, b) => b.end - b.start - (a.end - a.start) || Object.keys(b.fields).length - Object.keys(a.fields).length || a.index - b.index);
    const items = [];
    for (const match of found) if (items.every(other => match.end <= other.start || match.start >= other.end)) items.push(match);
    items.sort((a, b) => a.start - b.start);
    // 코드 블록에서 형식에 맞지 않는 줄은 지우지 않고 첫 대사의 테마로 안내 줄을 만든다.
    if (code && items.length) {
      const theme = items[0].theme;
      for (const line of text.matchAll(/[^\n]+/g)) {
        const start = line.index, end = start + line[0].length;
        if (line[0].trim() && items.every(item => end <= item.start || start >= item.end)) items.push({ start, end, theme, note: line[0].trim() });
      }
      items.sort((a, b) => a.start - b.start);
    }
    linkRuns(text, items);
    return { items };
  }

  // 공백만 사이에 둔 메신저 계열 대사를 한 묶음(run)으로, 묶음 안 같은 화자를 연속(group)으로 표시한다.
  function linkRuns(text, items) {
    const position = (index, length) => index === 0 ? 'first' : index === length - 1 ? 'last' : 'middle';
    const speaker = item => item.fields?.name || item.fields?.translatedName || '';
    for (let first = 0; first < items.length;) {
      let last = first;
      if (MESSENGER_THEMES.includes(items[first].theme)) {
        while (last + 1 < items.length && items[last + 1].theme === items[first].theme && !text.slice(items[last].end, items[last + 1].start).trim()) last += 1;
      }
      const run = items.slice(first, last + 1);
      if (run.length > 1) run.forEach((item, index) => { item.run = position(index, run.length); });
      for (let start = 0; start < run.length;) {
        let end = start;
        while (speaker(run[start]) && end + 1 < run.length && speaker(run[end + 1]) === speaker(run[start])) end += 1;
        if (end > start) for (let index = start; index <= end; index += 1) run[index].group = position(index - start, end - start + 1);
        start = end + 1;
      }
      first = last + 1;
    }
  }

  // 크랙 화면의 밝기를 읽어 대사 테마 색상을 선택한다.
  function sceneMode() {
    for (let node = doc.querySelector('main'); node; node = node.parentElement) {
      const values = page.getComputedStyle(node).backgroundColor.match(/[\d.]+/g)?.map(Number);
      if (values && (values.length < 4 || values[3] > .5)) return values[0] * .2126 + values[1] * .7152 + values[2] * .0722 > 150 ? 'light' : 'dark';
    }
    const root = doc.documentElement;
    if (root.classList.contains('dark') || root.dataset.theme === 'dark') return 'dark';
    if (root.classList.contains('light') || root.dataset.theme === 'light') return 'light';
    return page.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  // 미리보기의 밝기 모드를 변경한다.
  function setPreviewMode(mode) {
    uiShell.dataset.sceneMode = mode;
    ui.querySelectorAll('button[data-scene-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.sceneMode === mode)));
    updatePreview();
  }

  // 대사 패턴 관리 창: 패턴을 하나 고른 뒤 아래 버튼으로 현재 작품에 추가하거나, 열었던 패턴 자리를 교체한다.
  let pendingDelete = null;
  let editingPatternId = null;
  let managerSlot = null; // null이면 추가, 숫자면 교체할 패턴 순번(0부터)
  let managerSelection = null;
  function renderPatternButtons() {
    const list = $('preset-list');
    const used = (draft.themeLinks[storyId]?.dialogues || []).map(item => item.patternId);
    const linkedNames = new Map();
    for (const link of Object.values(draft.themeLinks)) {
      for (const { patternId } of link.dialogues) linkedNames.set(patternId, [...(linkedNames.get(patternId) || []), link.name]);
    }
    const item = (id, title, hint, editable) => {
      const element = make('div', 'preset-item' + (editable ? ' is-editable' : ''));
      const button = make('button', 'preset-choice');
      button.type = 'button';
      button.title = hint;
      button.setAttribute('aria-pressed', String(managerSelection === id));
      const heading = make('strong', '', title);
      if (used.includes(id)) heading.append(make('span', 'preset-in-use', '패턴 ' + (used.indexOf(id) + 1)));
      button.append(heading, make('code', '', hint));
      button.addEventListener('click', () => {
        managerSelection = id;
        list.querySelectorAll('.preset-choice[aria-pressed]').forEach(choice => choice.setAttribute('aria-pressed', String(choice === button)));
        renderManagerFooter();
      });
      const tools = make('div', 'preset-tools');
      tools.append(linkCount(linkedNames.get(id) || []));
      element.append(button, tools);
      return { element, tools };
    };
    list.replaceChildren(...presets.map(preset => item(preset.id, preset.name, preset.hint, false).element));
    for (const pattern of draft.patterns) {
      const { element, tools } = item(pattern.id, codeTemplate(pattern.template) === null ? '직접 작성' : '직접 작성 · 코드 블록', pattern.template, true);
      const remove = pendingDelete === pattern.id ? make('button', 'bookmark-icon delete-confirm', '삭제?') : bookmarkIcon('remove', '대사 형식 삭제', null);
      remove.type = 'button';
      if (pendingDelete === pattern.id) remove.setAttribute('aria-label', '한 번 더 누르면 삭제');
      remove.addEventListener('click', () => {
        if (pendingDelete !== pattern.id) pendingDelete = pattern.id;
        else removeCustomTemplate(pattern.id);
        renderPatternButtons();
        list.querySelector('.delete-confirm')?.focus();
      });
      tools.append(bookmarkIcon('edit', '대사 형식 수정', () => openPatternEditor(pattern.id)), remove);
      list.append(element);
    }
    if (draft.patterns.length < MAX_CUSTOM_TEMPLATES) {
      const add = make('button', 'preset-choice preset-add');
      add.type = 'button';
      add.append(make('strong', '', '+ 대사 형식 추가'), make('code', '', '직접 작성 (' + draft.patterns.length + '/' + MAX_CUSTOM_TEMPLATES + ')'));
      add.addEventListener('click', () => openPatternEditor(null));
      list.append(add);
    }
    renderManagerFooter();
  }

  // 선택한 패턴이 이미 현재 작품에 쓰이면 버튼을 막고 이유를 알린다.
  function renderManagerFooter() {
    const usedAt = (draft.themeLinks[storyId]?.dialogues || []).findIndex(item => item.patternId === managerSelection);
    $('pattern-manager-apply').textContent = managerSlot === null ? '현재 작품에 사용' : '패턴 ' + (managerSlot + 1) + ' 교체';
    $('pattern-manager-apply').disabled = !managerSelection || usedAt >= 0;
    $('pattern-manager-status').textContent = !managerSelection ? '패턴을 선택하세요'
      : usedAt === managerSlot ? '지금 패턴 ' + (usedAt + 1) + '에 쓰는 패턴입니다'
        : usedAt >= 0 ? '이미 패턴 ' + (usedAt + 1) + '에 쓰는 패턴입니다' : '';
  }

  // slot을 주면 그 패턴 자리를 교체하는 창으로 연다.
  function openPatternManager(slot = null) {
    if (!storyId) { toast('작품 정보를 찾지 못해 패턴을 연결할 수 없습니다. 작품의 채팅방에서 다시 시도해주세요.'); return; }
    closeThemePopover();
    pendingDelete = null;
    managerSlot = slot;
    managerSelection = slot === null ? null : draft.themeLinks[storyId].dialogues[slot].patternId;
    renderPatternButtons();
    $('pattern-manager').hidden = false;
    ($('preset-list').querySelector('[aria-pressed=true]') || $('pattern-manager-close')).focus();
  }

  function closePatternManager() {
    if (!$('pattern-manager') || $('pattern-manager').hidden) return;
    closePatternEditor();
    closeLinkLists();
    $('pattern-manager').hidden = true;
  }

  // 새로 추가한 패턴은 슬라이더 테마로 시작한다. 교체는 테마를 유지한다.
  function applyManagerSelection() {
    const id = managerSelection, slot = managerSlot;
    editStory(link => {
      if (slot !== null) link.dialogues[slot].patternId = id;
      else if (link.dialogues.length < MAX_STORY_DIALOGUES) link.dialogues.push({ patternId: id, theme: link.slider });
    });
    $('sample-input').value = storySample();
    updatePreview();
    closePatternManager();
  }

  // 패턴에 연결된 작품 수. 누르면 작품명 목록을 펼친다.
  function linkCount(names) {
    const badge = tag => {
      const element = make(tag, 'link-badge');
      element.innerHTML = '<svg viewBox="0 0 18 18" aria-hidden="true">' + bookmarkIcons.link + '</svg>';
      element.append(String(names.length));
      element.title = names.length ? '연결된 작품 ' + names.length + '개' : '연결된 작품 없음';
      return element;
    };
    if (!names.length) {
      const empty = make('span', 'link-count is-empty');
      empty.append(badge('span'));
      return empty;
    }
    const details = make('details', 'link-count');
    const summary = badge('summary');
    const list = make('ul', 'link-list');
    list.append(...[...names].sort((a, b) => a.localeCompare(b)).map(name => make('li', '', name)));
    details.append(summary, list);
    details.addEventListener('toggle', () => {
      if (details.open) closeLinkLists([details]);
    });
    return details;
  }

  // 열린 연결 작품 목록 중 path에 없는 것을 닫는다.
  function closeLinkLists(path = []) {
    let closed = false;
    ui?.querySelectorAll('.link-count[open]').forEach(details => {
      if (path.includes(details)) return;
      details.open = false;
      closed = true;
    });
    return closed;
  }

  // 편집 사본에서만 지운다. 설정 저장을 눌러야 반영되며, 연결된 작품도 함께 해제한다.
  function removeCustomTemplate(id) {
    pendingDelete = null;
    if (editingPatternId === id) closePatternEditor();
    if (managerSelection === id) managerSelection = null;
    draft.patterns = draft.patterns.filter(pattern => pattern.id !== id);
    for (const [story, link] of Object.entries(draft.themeLinks)) {
      link.dialogues = link.dialogues.filter(item => item.patternId !== id);
      if (link.slider === 'simple' && !link.dialogues.length) delete draft.themeLinks[story];
    }
    $('sample-input').value = storySample();
    renderThemeButtons();
    updatePreview();
  }

  // 대사 형식 입력 팝업. id가 null이면 새 형식을 추가한다.
  function openPatternEditor(id) {
    editingPatternId = id;
    pendingDelete = null;
    renderPatternButtons();
    $('pattern-editor-title').textContent = id === null ? '대사 형식 추가' : '대사 형식 수정';
    $('pattern-editor-submit').textContent = id === null ? '추가' : '수정';
    $('template-input').value = draft.patterns.find(pattern => pattern.id === id)?.template ?? '';
    $('pattern-editor-error').textContent = '';
    $('pattern-editor').hidden = false;
    $('template-input').focus();
  }

  function closePatternEditor() {
    if (!$('pattern-editor') || $('pattern-editor').hidden) return;
    $('pattern-editor').hidden = true;
    editingPatternId = null;
  }

  // 형식을 검증하고 중복을 막은 뒤 편집 사본에 넣는다. 수정해도 id가 같아 작품 연결은 유지된다.
  function submitPatternEditor() {
    const template = cleanTemplate($('template-input').value);
    try {
      templateToRegex(template);
    } catch (error) {
      $('pattern-editor-error').textContent = error.message;
      return;
    }
    if (draft.patterns.some(pattern => pattern.template === template && pattern.id !== editingPatternId)) {
      $('pattern-editor-error').textContent = '이미 저장된 대사 형식입니다.';
      return;
    }
    const editing = draft.patterns.find(pattern => pattern.id === editingPatternId);
    if (editing) editing.template = template;
    else if (draft.patterns.length >= MAX_CUSTOM_TEMPLATES) {
      $('pattern-editor-error').textContent = '대사 형식은 ' + MAX_CUSTOM_TEMPLATES + '개까지 저장할 수 있습니다.';
      return;
    } else {
      managerSelection = newId();
      draft.patterns.push({ id: managerSelection, template });
    }
    closePatternEditor();
    if (editing && storyDialogues(draft).some(({ pattern }) => pattern === editing)) $('sample-input').value = storySample();
    renderPatternButtons();
    renderThemeButtons();
    updatePreview();
  }

  // 대사 형식의 항목을 예시 값으로 채운다.
  function patternSample(pattern) {
    if (!pattern) return null;
    if (!pattern.template) return pattern.sample;
    const fields = {
      name: 'Aerin',
      translatedName: '에린',
      speech: 'Lux inter tenebras.',
      pronunciation: '룩스 인테르 테네브라스.',
      translation: '어둠 속에서도 빛은 남아 있습니다.'
    };
    if (!pattern.template.includes('{translation}')) fields.speech = fields.translation;
    return pattern.template.replace(/\{(name|translatedName|speech|pronunciation|translation)\}/g, (_, field) => fields[field]);
  }

  // 현재 작품의 패턴 예시를 이어 붙인다. 패턴이 없으면 첫 기본 패턴 예시를 쓴다.
  function storySample() {
    const samples = storyDialogues(draft).map(({ pattern }) => patternSample(pattern));
    return samples.length ? samples.join('\n\n') : presets[0].sample;
  }

  // 현재 작품의 테마 연결을 바꾼다. 기본값(슬라이더 심플, 패턴 없음)이면 연결을 지운다.
  function editStory(change) {
    if (!storyId) { toast('작품 정보를 찾지 못해 테마를 연결할 수 없습니다. 작품의 채팅방에서 다시 시도해주세요.'); return; }
    const link = draft.themeLinks[storyId] ||= { name: storyId, slider: 'simple', dialogues: [] };
    link.name = storyNames.get(storyId) || link.name;
    change(link);
    if (link.slider === 'simple' && !link.dialogues.length) delete draft.themeLinks[storyId];
    renderThemeButtons();
    updatePreview();
  }

  // 슬라이더바·패턴 행의 테마 버튼을 누르면 그 대상의 테마 목록을 연다. 고른 뒤에도 열어 두어 미리보기를 보며 바꿔볼 수 있다.
  let themeTarget = null; // 'slider' 또는 패턴 순번
  function targetTheme(target) {
    return target === 'slider' ? sliderTheme(draft) : draft.themeLinks[storyId]?.dialogues[target]?.theme;
  }

  function openThemePopover(target) {
    if (!storyId) { toast('작품 정보를 찾지 못해 테마를 연결할 수 없습니다. 작품의 채팅방에서 다시 시도해주세요.'); return; }
    if (!$('theme-popover').hidden && themeTarget === target) { closeThemePopover(); return; }
    themeTarget = target;
    $('theme-popover').hidden = false;
    renderThemeButtons();
    $('theme-picker').querySelector('[aria-pressed=true]')?.focus();
  }

  // 닫을 때 행을 다시 그리지 않는다. 바깥 누름으로 닫히는 동안 누른 버튼이 사라지면 클릭이 전달되지 않는다.
  function closeThemePopover() {
    if (!$('theme-popover') || $('theme-popover').hidden) return;
    $('theme-popover').hidden = true;
    themeTarget = null;
    ui.querySelectorAll('.theme-target-theme[aria-expanded=true]').forEach(button => button.setAttribute('aria-expanded', 'false'));
  }

  function applyTheme(theme) {
    const target = themeTarget;
    editStory(link => {
      if (target === 'slider') link.slider = theme;
      else link.dialogues[target].theme = theme;
    });
  }

  // 패턴을 짧게 부른다. 직접 작성한 형식은 코드 블록 울타리를 뺀 첫 줄을 쓴다.
  function patternLabel(pattern) {
    return pattern.name || (codeTemplate(pattern.template) ?? pattern.template).split('\n')[0];
  }

  // 현재 작품의 슬라이더바와 패턴(최대 3개)을 행으로 놓고, 행마다 오른쪽 테마 버튼으로 테마를 고른다.
  function renderThemeButtons() {
    const dialogues = draft.themeLinks[storyId]?.dialogues || [];
    const open = !$('theme-popover').hidden;
    const row = (target, label, detail, remove) => {
      const element = make('div', 'theme-target');
      const theme = targetTheme(target);
      const [, name, symbol] = themes.find(([id]) => id === theme);
      const pick = make('button', 'theme-target-theme');
      pick.type = 'button';
      pick.title = label + ' 테마 선택';
      pick.setAttribute('aria-haspopup', 'dialog');
      pick.setAttribute('aria-expanded', String(open && themeTarget === target));
      pick.append(make('span', 'theme-art ' + theme, symbol), make('span', 'theme-target-name', name), make('span', 'theme-target-caret', '▾'));
      pick.addEventListener('click', () => openThemePopover(target));
      element.append(make('span', 'theme-target-label', label), detail, pick, remove);
      return element;
    };
    const rows = [row('slider', '슬라이더바', make('span', 'theme-target-detail'), make('span'))];
    dialogues.forEach((dialogue, index) => {
      const pattern = findPattern(draft, dialogue.patternId);
      const change = make('button', 'theme-target-detail', patternLabel(pattern));
      change.type = 'button';
      change.title = (pattern.hint || pattern.template) + '\n\n누르면 다른 패턴으로 교체';
      change.addEventListener('click', () => openPatternManager(index));
      const unlink = make('button', 'bookmark-icon theme-target-remove', '×');
      unlink.type = 'button';
      unlink.setAttribute('aria-label', '패턴 ' + (index + 1) + ' 연결 해제');
      unlink.addEventListener('click', () => {
        editStory(link => { link.dialogues.splice(index, 1); });
        $('sample-input').value = storySample();
        updatePreview();
      });
      rows.push(row(index, '패턴 ' + (index + 1), change, unlink));
    });
    if (dialogues.length < MAX_STORY_DIALOGUES) {
      const add = make('button', 'theme-target-add', '+ 패턴 추가 (' + dialogues.length + '/' + MAX_STORY_DIALOGUES + ')');
      add.type = 'button';
      add.addEventListener('click', () => openPatternManager());
      rows.push(add);
    }
    $('theme-targets').replaceChildren(...rows);
    if (!open) return;
    const anchor = ui.querySelector('.theme-target-theme[aria-expanded=true]');
    if (!anchor) { closeThemePopover(); return; }
    const theme = targetTheme(themeTarget);
    $('theme-popover-title').textContent = (themeTarget === 'slider' ? '슬라이더바' : '패턴 ' + (themeTarget + 1)) + ' 테마';
    ui.querySelectorAll('.theme-choice').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.theme === theme)));
    const popover = $('theme-popover');
    popover.style.top = anchor.getBoundingClientRect().bottom - popover.offsetParent.getBoundingClientRect().top + 4 + 'px';
  }

  // 등록한 폰트를 미리보기 글자와 이름으로 표시한다. 선택한 폰트를 다시 누르면 기본 폰트로 돌아간다.
  let pendingFontDelete = null;
  function renderFonts() {
    syncThemeFonts();
    const list = $('font-list');
    const add = make('button', 'font-choice font-add', '+');
    add.type = 'button';
    add.title = '폰트 추가';
    add.setAttribute('aria-label', '폰트 추가');
    add.addEventListener('click', openFontEditor);
    list.replaceChildren(add);
    for (const font of draft.fonts) {
      const item = make('div', 'font-item');
      const button = make('button', 'font-choice');
      button.type = 'button';
      button.title = font.name;
      button.setAttribute('aria-pressed', String(draft.fontId === font.id));
      const sample = make('span', 'font-sample', '가 Aa');
      button.append(sample, make('span', 'font-name', font.name));
      button.addEventListener('click', () => {
        pendingFontDelete = null;
        draft.fontId = draft.fontId === font.id ? null : font.id;
        renderFonts();
        updatePreview();
      });
      themeFonts.get(font.source)?.family.then(family => { if (family) sample.style.fontFamily = family; });
      const remove = pendingFontDelete === font.id ? make('button', 'bookmark-icon delete-confirm', '삭제?') : make('button', 'bookmark-icon font-remove', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', pendingFontDelete === font.id ? '한 번 더 누르면 삭제' : font.name + ' 폰트 삭제');
      remove.addEventListener('click', () => {
        if (pendingFontDelete !== font.id) pendingFontDelete = font.id;
        else {
          pendingFontDelete = null;
          draft.fonts = draft.fonts.filter(item => item.id !== font.id);
          if (draft.fontId === font.id) draft.fontId = null;
          updatePreview();
        }
        renderFonts();
        list.querySelector('.delete-confirm')?.focus();
      });
      item.append(button, remove);
      list.append(item);
    }
  }

  function openFontEditor() {
    pendingFontDelete = null;
    renderFonts();
    $('font-name-input').value = '';
    $('font-source-input').value = '';
    $('font-editor-error').textContent = '';
    $('font-editor').hidden = false;
    $('font-name-input').focus();
  }

  function closeFontEditor() {
    if (!$('font-editor') || $('font-editor').hidden) return;
    $('font-editor').hidden = true;
  }

  // 폰트명과 웹폰트 CSS를 확인한 뒤 편집 사본에 등록한다.
  function submitFontEditor() {
    const name = $('font-name-input').value.trim();
    const source = $('font-source-input').value.trim();
    if (!name) {
      $('font-editor-error').textContent = '폰트명을 입력해주세요.';
      $('font-name-input').focus();
      return;
    }
    if (!source) {
      $('font-editor-error').textContent = '웹폰트 CSS를 입력해주세요.';
      $('font-source-input').focus();
      return;
    }
    if (draft.fonts.some(font => font.source === source)) {
      $('font-editor-error').textContent = '이미 등록된 웹폰트입니다.';
      return;
    }
    draft.fonts.push({ id: newId(), name, source });
    closeFontEditor();
    renderFonts();
  }

  // 감지된 대사를 전용 Shadow DOM 테마로 그린다. item = matchDialogues의 대사 또는 안내 줄.
  function makeDialogue(item, config, images, mode = sceneMode()) {
    const { fields, theme } = item;
    const host = make('cc-focus-dialogue');
    host.dataset.ccFocusOwned = '';
    host.style.display = 'block';
    const shadow = host.attachShadow({ mode: 'open' });
    addStyle(shadow);
    const wrapper = make('div');
    wrapper.dataset.sceneMode = mode;
    const bubble = make('article', 'dialogue');
    bubble.dataset.theme = theme;
    bubble.style.setProperty('--dialogue-font-scale', String(config.fontSize / 100));
    if (item.run) bubble.dataset.run = item.run;
    if (item.group) {
      bubble.dataset.group = item.group;
      bubble.classList.toggle('is-continued', item.group !== 'first');
    }
    const applyFont = target => themeFonts.get(fontSource(config))?.family.then(family => {
      if (!family || !host.isConnected || suspended) return;
      target.style.fontFamily = family;
      target.querySelectorAll('*').forEach(element => { element.style.fontFamily = family; });
    });
    wrapper.append(bubble);
    shadow.append(wrapper);
    if (item.note !== undefined) {
      bubble.classList.add('is-note');
      bubble.append(make('p', 'dialogue-note', item.note));
      applyFont(bubble);
      return host;
    }
    const speakerName = fields.name || fields.translatedName;
    const blob = images.get(normalizeName(fields.name)) || images.get(normalizeName(fields.translatedName));
    if (blob) {
      const image = make('img', 'speaker-portrait');
      image.src = imageUrl(blob);
      image.alt = '';
      bubble.append(image);
      bubble.classList.add('has-portrait');
    } else if (['initial', 'imessage', 'kakao', 'discord'].includes(theme) && speakerName) {
      // [길드] 같은 앞머리 꼬리표를 건너뛰고 첫 글자·숫자를 쓴다.
      const initial = speakerName.replace(/^(\s*[[(【<][^\])】>]*[\])】>])+/u, '').match(/[\p{L}\p{N}]/u)?.[0] || [...speakerName][0];
      const badge = make('span', 'speaker-portrait speaker-initial', initial);
      badge.setAttribute('aria-hidden', 'true');
      bubble.append(badge);
    }
    const body = make('div', 'dialogue-body');
    if (speakerName) {
      const name = make('div', 'dialogue-name', speakerName);
      if (fields.name && fields.translatedName) name.append(make('small', '', fields.translatedName));
      body.append(name);
    }
    // 메신저 계열은 대사·발음·번역을 말풍선 하나에 담는다.
    const box = MESSENGER_THEMES.includes(theme) ? make('div', 'dialogue-bubble') : body;
    if (box !== body) body.append(box);
    box.append(make('p', 'dialogue-speech', fields.speech));
    if (fields.pronunciation) box.append(make('p', 'dialogue-pronunciation', fields.pronunciation));
    else if (config.autoPronunciation && ({
      auto: /[\u3040-\u30ff\uff66-\uff9d\p{Script=Han}\p{Script=Latin}\p{Script=Cyrillic}]/u,
      ja: /[\u3040-\u30ff\uff66-\uff9d\p{Script=Han}]/u,
      zh: /\p{Script=Han}/u,
      yue: /\p{Script=Han}/u,
      bg: /\p{Script=Cyrillic}/u
    }[config.pronunciationLanguage] || /\p{Script=Latin}/u).test(fields.speech)) {
      const pronunciation = make('p', 'dialogue-pronunciation', '발음 생성 중…');
      box.append(pronunciation);
      getPronunciation(fields.speech, config.pronunciationLanguage, config.englishPronunciation).then(value => {
        if (!host.isConnected || suspended) return;
        // 자동 감지에서 영어를 제외해 발음할 구간이 없으면 발음 줄을 두지 않는다.
        if (value === null) { pronunciation.remove(); return; }
        pronunciation.textContent = value || '발음을 생성하지 못했습니다.';
        pronunciation.title = value ? '' : pronunciationError || pronunciationStatus[({ ja: 'jmdict', zh: 'pinyin', yue: 'jyutping', en: 'english', de: 'hangulize', ro: 'hangulize', bg: 'hangulize' })[config.pronunciationLanguage]] || '';
      });
    }
    if (fields.translation) box.append(make('p', 'dialogue-translation', fields.translation));
    if (theme === 'brackets') {
      body.querySelector('.dialogue-name small')?.before(' ');
      for (const field of Array.from(body.children).slice(1)) field.before(' ');
    }
    applyFont(body);
    bubble.append(body);
    return host;
  }

  // 원문 text의 [from, to) 구간을 그린다. 대사·안내 줄은 테마로, 테마가 없는 안내 줄과 나머지는 원문 형태로 둔다.
  function appendItems(parent, text, from, to, items, config, images, mode) {
    let position = from;
    for (const item of items) {
      if (item.start < from || item.end > to) continue;
      appendMarkdown(parent, text.slice(position, item.start));
      if (item.note !== undefined && !MESSENGER_THEMES.includes(item.theme)) appendMarkdown(parent, item.note);
      else parent.append(makeDialogue(item, config, images, mode));
      position = item.end;
    }
    appendMarkdown(parent, text.slice(position, to));
  }

  // 미리보기에 필요한 기본 인라인 마크다운을 그린다.
  function renderInline(text, parent) {
    const tokens = /(!?\[[^\]\n]*\]\(https?:\/\/[^)\s]+\)|\x60[^\x60]+\x60|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;
    let offset = 0;
    for (const match of text.matchAll(tokens)) {
      parent.append(doc.createTextNode(text.slice(offset, match.index)));
      const token = match[0];
      if (token.startsWith('\x60')) parent.append(make('code', '', token.slice(1, -1)));
      else if (token.startsWith('**')) parent.append(make('strong', '', token.slice(2, -2)));
      else if (token.startsWith('*')) parent.append(make('em', '', token.slice(1, -1)));
      else {
        const link = token.match(/^(!?)\[([^\]]*)\]\((https?:\/\/[^)]+)\)$/);
        const node = make(link[1] ? 'img' : 'a');
        if (link[1]) {
          node.src = link[3];
          node.alt = link[2];
          node.loading = 'lazy';
          node.style.maxWidth = '100%';
        } else {
          node.href = link[3];
          node.target = '_blank';
          node.rel = 'noopener noreferrer';
          node.textContent = link[2];
        }
        parent.append(node);
      }
      offset = match.index + token.length;
    }
    parent.append(doc.createTextNode(text.slice(offset)));
  }

  // 매칭되지 않은 텍스트를 원문에 가까운 형태로 표시한다.
  function appendMarkdown(parent, text) {
    if (!text.trim()) return;
    const parts = text.split(/(\x60\x60\x60[\s\S]*?\x60\x60\x60)/g);
    for (const part of parts) {
      if (!part.trim()) continue;
      if (part.startsWith('\x60\x60\x60')) {
        const pre = make('pre');
        pre.append(make('code', '', part.slice(3, -3).replace(/^[^\n]*\n/, '')));
        parent.append(pre);
        continue;
      }
      for (const paragraph of part.trim().split(/\n{2,}/)) {
        const p = make('p');
        p.style.cssText = 'white-space:pre-wrap;margin:8px 0;overflow-wrap:anywhere;';
        renderInline(paragraph, p);
        parent.append(p);
      }
    }
  }

  // 편집 중인 설정으로 대사 인식 결과를 미리 보여준다.
  async function updatePreview() {
    if (!draft || !ui || !$('sample-input')) return;
    syncThemeFonts();
    const revision = ++previewRevision, config = page.structuredClone(draft);
    const raw = $('sample-input').value, dialogues = storyDialogues(config), output = make('div');
    let error = '', count = 0;
    // 코드 블록은 블록 안의 줄을, 나머지는 일반 형식으로 인식한다.
    for (const part of raw.split(/(\x60\x60\x60[^\n]*\n[\s\S]*?\n\x60\x60\x60)/)) {
      const code = part.startsWith('\x60\x60\x60');
      const text = code ? part.replace(/^[^\n]*\n/, '').replace(/\n\x60\x60\x60$/, '') : part;
      const result = await matchDialogues(text, dialogues, code);
      if (revision !== previewRevision || !draft) return;
      error ||= result.error || '';
      count += result.items.filter(item => item.note === undefined).length;
      if (result.items.length) appendItems(output, text, 0, text.length, result.items, config, draftPortraits, uiShell.dataset.sceneMode);
      else appendMarkdown(output, part);
    }
    $('dialogue-preview').replaceChildren(output);
    $('sample-match').textContent = error ? '정규식 확인 필요' : !dialogues.length ? '패턴 미설정 · 원문 표시'
      : count ? '패턴 인식됨' : '인식 안 됨 · 원문 표시';
    $('sample-match').title = error;
  }

  let uploadName = '';

  // 캐시에서 표시한 이미지는 편집 시작 시 저장 기준 원본을 확인한다.
  async function prepareImageEdit() {
    if (imageEditReady) return;
    const session = draft, original = portraits;
    const current = (await book.load(PORTRAITS_PATH))?.items || [];
    const records = await imageRecords(original);
    const byName = new Map(current.map(item => [normalizeName(item.name), item.data]));
    if (current.length !== records.length || records.some(item => byName.get(item.name) !== item.data)) {
      throw new Error('저장된 이미지가 변경되었습니다. 페이지를 새로고침한 뒤 확인해주세요.');
    }
    if (draft === session) imageEditReady = true;
  }

  // 지정한 화자의 이미지 파일 선택창을 연다.
  function chooseImage(name) {
    uploadName = name;
    $('speaker-file').value = '';
    $('speaker-file').click();
  }

  // 화자별 이미지를 썸네일로 표시한다. 썸네일을 누르면 이미지를 바꾸고 ×로 삭제한다.
  function renderSpeakers() {
    $('speaker-list').replaceChildren();
    for (const [name, blob] of draftPortraits) {
      const row = make('div', 'speaker-card'), image = make('img', 'speaker-thumb');
      image.src = imageUrl(blob);
      image.alt = '';
      const edit = make('button', 'speaker-edit');
      edit.type = 'button';
      edit.title = name + ' · 이미지 바꾸기';
      edit.append(image, make('span', 'speaker-name', name));
      edit.addEventListener('click', () => chooseImage(name));
      const remove = make('button', 'speaker-remove', '×');
      remove.setAttribute('aria-label', name + ' 이미지 삭제');
      remove.addEventListener('click', async () => {
        const session = draft;
        try {
          await prepareImageEdit();
          if (draft !== session) return;
          draftPortraits.delete(name);
          renderSpeakers();
          updatePreview();
          releaseUnusedImages();
        } catch (error) { showError(error); }
      });
      row.append(edit, remove);
      $('speaker-list').append(row);
    }
  }

  // 선택한 이미지를 정사각형으로 맞춰 편집 사본에 보관한다.
  async function uploadPortrait() {
    const file = $('speaker-file').files[0], name = uploadName, session = draft;
    if (!file || !session) return;
    if (!['image/png', 'image/webp', 'image/jpeg', 'image/gif'].includes(file.type)) {
      toast('PNG·WebP·JPEG·GIF 이미지를 선택해주세요.');
      return;
    }
    try { await prepareImageEdit(); }
    catch (error) { showError(error); return; }
    if (draft !== session) return;
    try {
      const image = await page.createImageBitmap(file);
      const canvas = make('canvas');
      canvas.width = 512;
      canvas.height = 512;
      const size = Math.min(image.width, image.height);
      canvas.getContext('2d').drawImage(image, (image.width - size) / 2, (image.height - size) / 2, size, size, 0, 0, 512, 512);
      image.close();
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('이미지를 변환하지 못했습니다.');
      if (draft !== session) return;
      draftPortraits.set(name, blob);
      renderSpeakers();
      updatePreview();
      releaseUnusedImages();
    } catch {
      toast('이미지를 읽지 못했습니다. 다른 파일을 선택해주세요.');
    }
  }

  let highlightRevision = 0;
  let lastThemeErrorAt = 0;
  const highlighted = new Map();
  const hiddenSourceText = new WeakMap();
  const changedMessages = new Set();
  let messageFrame = 0;
  let messageScroller = null;
  let observedBody = null;
  const messageObserver = new page.MutationObserver(observeMessages);
  const streamRoots = new WeakSet();

  // 글자가 흘러들어오는 중(.animate)인 임시 답변 본문인지 확인한다.
  function isStreamRoot(root) {
    if (streamRoots.has(root)) return true;
    if (!root.matches(STREAM_ROOT) || root.closest('button') || !root.querySelector('.animate')) return false;
    streamRoots.add(root);
    return true;
  }

  // 생성 중인 답변은 마지막 문단만 계속 바뀐다. 새 문단이 시작되거나 완성된 문단이 바뀔 때만 다시 그린다.
  function touchStream(root, target) {
    let block = target;
    while (block !== root && block.parentElement !== root) block = block.parentElement;
    if (block !== root.lastElementChild) queueMessage(root);
  }

  // 변경된 본문만 모으고, 같은 프레임의 중복 변경은 한 번만 처리한다.
  function queueMessage(root) {
    if (!immersive || !storyDialogues(settings).length) return;
    changedMessages.add(root);
    if (!messageFrame) messageFrame = page.requestAnimationFrame(() => {
      messageFrame = 0;
      const roots = [...changedMessages];
      changedMessages.clear();
      for (const root of roots) {
        if (root.isConnected && (root.matches(MESSAGE_ROOT) || streamRoots.has(root))) emphasizeRoot(root).catch(showError);
        else {
          const record = highlighted.get(root);
          if (record) clearHighlight(record);
          highlighted.delete(root);
        }
      }
    });
  }

  // 기존 목록 전체가 아니라 이번에 추가·제거된 하위 트리만 확인한다.
  function collectMessages(node) {
    if (node.nodeType !== 1 || own(node)) return false;
    let found = false;
    const collect = root => {
      if (!root.matches(MESSAGE_ROOT) && !highlighted.has(root)) {
        if (root.isConnected && isStreamRoot(root)) queueMessage(root);
        return;
      }
      // 임시 답변이 정식 메시지로 교체될 때 원문이 한 프레임 보이지 않도록 그리기 전에 바로 적용한다.
      if (root.isConnected && !highlighted.has(root)) emphasizeRoot(root).catch(showError);
      else queueMessage(root);
      found = true;
    };
    if (node.matches('.wrtn-markdown')) collect(node);
    node.querySelectorAll('.wrtn-markdown').forEach(collect);
    return found;
  }

  function observeMessages(records) {
    if (suspended) return;
    if (currentChatId() !== chatId) scheduleSync();
    for (const record of records) {
      if (record.type === 'characterData') hiddenSourceText.delete(record.target);
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (!target || own(target)) continue;
      const root = target.closest(MESSAGE_ROOT);
      if (root) queueMessage(root);
      else {
        const stream = target.closest('.wrtn-markdown');
        if (stream && isStreamRoot(stream)) touchStream(stream, target);
      }
      if (record.type !== 'childList') continue;
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (collectMessages(node)) scheduleSync();
        if (node.nodeType === 1 && !own(node) &&
          (node.matches('main,' + EDITOR) || node.querySelector(EDITOR))) scheduleSync();
      }
    }
  }

  // 대기 중인 변경은 회수하고, 테마 DOM을 조작하는 동안만 관찰을 멈춘다.
  function changeHighlights(change) {
    observeMessages(messageObserver.takeRecords());
    messageObserver.disconnect();
    try {
      change();
    } finally {
      if (observedBody && !suspended) messageObserver.observe(observedBody, { childList: true, subtree: true, characterData: true });
    }
  }

  // 인라인 서식을 유지하며 텍스트를 직렬화한다.
  function serializeInline(node) {
    if (own(node)) return '';
    if (node.nodeType === page.Node.TEXT_NODE) return node.data || hiddenSourceText.get(node) || '';
    if (node.nodeType !== page.Node.ELEMENT_NODE) return '';
    if (node.tagName === 'BR') return '\n';
    const text = [...node.childNodes].map(serializeInline).join('');
    if (['STRONG', 'B'].includes(node.tagName)) return '**' + text + '**';
    if (['EM', 'I'].includes(node.tagName)) return '*' + text + '*';
    if (node.tagName === 'CODE') return '\x60' + text + '\x60';
    return text;
  }

  // 텍스트가 아닌 요소를 경계로 대사를 읽을 구간을 모은다. 코드 블록은 code 표시를 단 한 구간으로 따로 읽는다.
  function paragraphRuns(root) {
    const runs = [];
    let run = [];
    const flush = () => {
      if (run.length) runs.push(run);
      run = [];
    };
    // 텍스트가 아닌 요소는 경계로 두고, 연속된 텍스트와 인라인 서식만 대사 패턴에 전달한다.
    // 생성 중인 답변에는 글자 없는 빈 span이 끼어 있으므로 경계로 보지 않는다.
    const textOnly = node => node.nodeType === page.Node.TEXT_NODE || node.nodeType === 1 &&
      (node.tagName === 'BR' || node.tagName === 'SPAN' && !node.childNodes.length ||
        node.tagName !== 'PRE' && node.childNodes.length > 0 && [...node.childNodes].every(textOnly));
    function collect(container) {
      let nodes = [];
      const block = () => {
        const text = nodes.map(serializeInline).join('');
        if (text.trim()) run.push({ node: nodes[0], nodes, text });
        nodes = [];
      };
      for (const node of container.childNodes) {
        if (own(node)) continue;
        if (textOnly(node)) nodes.push(node);
        else {
          block();
          flush();
          if (node.nodeType === 1 && node.tagName !== 'PRE') collect(node);
          flush();
        }
      }
      block();
    }
    // 생성 중인 답변의 마지막 문단은 아직 완성되지 않았으므로 읽지 않는다.
    const unfinished = streamRoots.has(root) ? root.lastElementChild : null;
    for (const node of root.children) {
      if (node === unfinished) break;
      if (own(node)) continue;
      if (node.tagName === 'BLOCKQUOTE') {
        flush();
        const paragraphs = [...node.children];
        if (paragraphs.length && paragraphs.every(child => child.tagName === 'P' && textOnly(child))) {
          // 렌더링으로 사라진 인용 기호를 줄마다 복원해 붙어 있는 대사도 각각 인식되게 한다.
          const text = paragraphs.map(child => serializeInline(child).split('\n').map(line => '> ' + line).join('\n')).join('\n');
          runs.push([{ node, nodes: [node], text }]);
        }
        continue;
      }
      // 크랙의 코드 블록: div.wrtn-codeblock > [언어·복사 버튼 머리줄, div > pre > code]. 머리줄까지 블록째 가린다.
      if (node.classList.contains('wrtn-codeblock')) {
        flush();
        const text = (node.querySelector('pre code') || node.querySelector('pre'))?.textContent.replace(/\n$/, '') || '';
        if (text.trim()) runs.push([{ node, nodes: [node], text, code: true }]);
        continue;
      }
      if (node.tagName !== 'P') {
        flush();
        continue;
      }
      if (textOnly(node)) run.push({ node, nodes: [node], text: serializeInline(node) });
      else {
        flush();
        collect(node);
        flush();
      }
    }
    flush();
    return runs;
  }

  // 테마 표시를 제거하고 원래 텍스트 노드를 복원한다.
  function clearHighlight(record) {
    changeHighlights(() => {
      record.overlays.forEach(({ overlay }) => overlay.remove());
      record.sources.forEach(node => node.removeAttribute('data-cc-focus-source'));
      for (const node of record.textSources) {
        const text = hiddenSourceText.get(node);
        if (text !== undefined && !node.data) node.data = text;
        hiddenSourceText.delete(node);
      }
    });
    record.overlays = [];
    record.sources = [];
    record.textSources = [];
  }

  // 모드·설정·채팅방이 바뀔 때 테마 표시를 모두 복원한다.
  function restoreHighlights() {
    for (const record of highlighted.values()) clearHighlight(record);
    highlighted.clear();
    changedMessages.clear();
    messageScroller = null;
  }

  // 대사 패턴에 맞는 텍스트 구간을 테마로 표시한다.
  async function emphasizeRoot(root) {
    const dialogues = storyDialogues(settings);
    if (!immersive || !dialogues.length || !root.isConnected) return;
    let runs = paragraphRuns(root);
    const signature = highlightRevision + ':' + runs.map(run => run.map(block => block.text).join('\n')).join('\uFFFF');
    const previous = highlighted.get(root);
    if (previous?.signature === signature &&
      previous.nodes.every(node => root.contains(node)) &&
      previous.sources.every(node => root.contains(node) && node.hasAttribute('data-cc-focus-source')) &&
      previous.textSources.every(node => hiddenSourceText.has(node) && !node.data) &&
      previous.overlays.every(({ overlay, anchor }) => root.contains(overlay) && overlay.nextSibling === anchor)) return;
    if (previous) {
      clearHighlight(previous);
      runs = paragraphRuns(root);
    }
    const record = { signature, nodes: runs.flatMap(run => run.flatMap(block => block.nodes)), overlays: [], sources: [], textSources: [] };
    highlighted.set(root, record);
    for (const run of runs) {
      let offset = 0;
      const chunks = run.map(block => {
        const chunk = { ...block, start: offset, end: offset + block.text.length };
        offset = chunk.end + 1;
        return chunk;
      });
      const text = run.map(block => block.text).join('\n');
      const result = await matchDialogues(text, dialogues, !!run[0].code);
      if (highlighted.get(root) !== record || !immersive || !root.isConnected) return;
      if (result.error) {
        if (!suspended && Date.now() - lastThemeErrorAt >= 4000) {
          lastThemeErrorAt = Date.now();
          toast('대사 테마 적용에 실패했습니다. 페이지를 새로고침해주세요. ' + result.error);
        }
        continue;
      }
      const groups = [];
      for (const match of result.items) {
        const first = chunks.findIndex(chunk => chunk.end > match.start);
        let last = chunks.findLastIndex(chunk => chunk.start < match.end);
        if (first < 0 || last < first) continue;
        last = Math.max(first, last);
        const previousGroup = groups.at(-1);
        if (previousGroup && first <= previousGroup.last) {
          previousGroup.last = last;
          previousGroup.matches.push(match);
        } else groups.push({ first, last, matches: [match] });
      }
      changeHighlights(() => {
        for (const group of groups) {
          const anchor = chunks[group.first].node;
          if (!anchor.isConnected) continue;
          const overlay = make('div');
          overlay.dataset.ccFocusOwned = '';
          appendItems(overlay, text, chunks[group.first].start, chunks[group.last].end, group.matches, settings, portraits);
          anchor.before(overlay);
          for (let i = group.first; i <= group.last; i += 1) {
            for (const node of chunks[i].nodes) {
              if (node.nodeType === page.Node.TEXT_NODE) {
                if (!node.data) continue;
                // 크랙이 이미지를 다시 그릴 때 참조하는 원본 텍스트 노드는 제자리에 둔다.
                hiddenSourceText.set(node, node.data);
                node.data = '';
                record.textSources.push(node);
              } else {
                node.dataset.ccFocusSource = '';
                record.sources.push(node);
              }
            }
          }
          record.overlays.push({ overlay, anchor });
        }
      });
    }
  }

  // 기존 크랙 렌더러를 사용하는 턴 탐색과 몰입 레이아웃.
  function editor() {
    return doc.querySelector(EDITOR);
  }

  // 현재 크랙 기록 화면의 스크롤 영역을 찾는다.
  function nativeScroller() {
    return crackNavigation.scroller();
  }

  const crackNavigation = {
    sessionLabel: 'character-web/feature-chat-search/searchSession',
    sessionAtom: null,
    serial: 0,
    stopWaiting: null,
    scrollLock: null,
    showSearch() {
      this.releaseScroll();
      doc.documentElement.removeAttribute('data-cc-focus-navigation');
    },
    scroller() {
      const roots = [...doc.querySelectorAll('.stick-to-bottom > div')];
      return doc.querySelector('button[aria-label="검색 닫기"]')
        ? roots.find(root => root.querySelector('[data-message-group-id^="search:"]')) || roots[0]
        : roots[0];
    },
    async session() {
      // 기존 검색 렌더러를 사용하되 슬라이더 이동 중에는 검색 조작 UI만 CSS로 숨긴다.
      doc.documentElement.dataset.ccFocusNavigation = '';
      let input = doc.querySelector('input[aria-label="메시지 검색어"]');
      if (!input) {
        doc.querySelector('button[aria-label="메시지 검색"]')?.click();
        await this.waitFor(() => doc.querySelector('input[aria-label="메시지 검색어"]'));
        input = doc.querySelector('input[aria-label="메시지 검색어"]');
      }
      if (!this.sessionAtom) {
        const chunks = page.webpackChunk_N_E;
        if (!Array.isArray(chunks)) throw new Error('크랙의 기록 이동 기능에 연결하지 못했습니다.');
        const entry = chunks.flatMap(chunk => Object.entries(chunk[1] || {}))
          .find(([, factory]) => String(factory).includes(this.sessionLabel));
        if (!entry) throw new Error('크랙의 기록 이동 기능이 변경되었습니다.');
        let require;
        const marker = [['cc-key-focus-' + Date.now()], {}, runtime => {
          require = runtime;
        }];
        chunks.push(marker);
        if (chunks.at(-1) === marker) chunks.pop();
        this.sessionAtom = Object.values(require?.(entry[0]) || {}).find(value => value?.debugLabel === this.sessionLabel);
      }
      let fiber = input?.[Object.keys(input).find(key => key.startsWith('__reactFiber$'))];
      for (let depth = 0; fiber && depth < 35; depth += 1, fiber = fiber.return) {
        if (typeof fiber.type !== 'function') continue;
        for (let hook = fiber.memoizedState; hook; hook = hook.next) {
          for (const value of hook.memoizedState?.deps || []) {
            if (value && typeof value.get === 'function' && typeof value.set === 'function' && typeof value.sub === 'function' && this.sessionAtom) {
              return { store: value, atom: this.sessionAtom };
            }
          }
        }
      }
      throw new Error('크랙의 기록 이동 기능에 연결하지 못했습니다.');
    },
    waitFor(find) {
      this.stopWaiting?.();
      const ready = find();
      if (ready) return Promise.resolve(ready);
      // 이동 요청 중에만 감시하고 성공·실패 즉시 해제한다. 유휴 상태에서는 실행하지 않는다.
      return new Promise((resolve, reject) => {
        const finish = (value, error) => {
          observer.disconnect();
          page.clearTimeout(timer);
          if (this.stopWaiting === cancel) this.stopWaiting = null;
          if (error) reject(error); else resolve(value);
        };
        const cancel = () => finish(null);
        const observer = new page.MutationObserver(() => {
          const value = find();
          if (value) finish(value);
        });
        const timer = page.setTimeout(() => finish(null, new Error('크랙의 기록 이동을 완료하지 못했습니다.')), 8000);
        this.stopWaiting = cancel;
        observer.observe(doc.body, { childList: true, subtree: true });
      });
    },
    groups() {
      return [...(this.scroller()?.querySelectorAll('[data-message-group-id]') || [])];
    },
    releaseScroll() {
      const lock = this.scrollLock;
      this.scrollLock = null;
      lock?.release();
    },
    stopScroll(scroll, hold = false) {
      let fiber = scroll?.[Object.keys(scroll).find(key => key.startsWith('__reactFiber$'))];
      for (let depth = 0; fiber && depth < 6; depth += 1, fiber = fiber.return) {
        const value = fiber.memoizedProps?.value;
        if (typeof value?.stopScroll === 'function' && typeof value.scrollToBottom === 'function') {
          if (hold && this.scrollLock?.scrollRef !== value.scrollRef) {
            this.releaseScroll();
            const previous = value.targetScrollTop;
            const keepPosition = (_, { scrollElement }) => scrollElement.scrollTop;
            value.targetScrollTop = keepPosition;
            this.scrollLock = {
              scrollRef: value.scrollRef,
              scrollToBottom: value.scrollToBottom,
              release() {
                if (value.targetScrollTop === keepPosition) value.targetScrollTop = previous;
              }
            };
          }
          value.stopScroll();
          return true;
        }
        if (fiber.memoizedProps?.scrollRef?.current !== scroll) continue;
        // 크랙의 채팅 렌더러가 하단 고정 훅을 직접 사용할 때는 스크롤 ref를 넘긴 렌더러에서 찾는다.
        for (let hook = fiber.return?.memoizedState; hook; hook = hook.next) {
          const state = hook.memoizedState?.[0];
          const position = state && Object.getOwnPropertyDescriptor(state, 'scrollTop');
          const bottomHook = hook.next?.memoizedState;
          const stop = hook.next?.next?.memoizedState?.[0];
          if (!position?.get || !position.set || !position.configurable || typeof bottomHook?.[0] !== 'function' ||
            !Array.isArray(bottomHook[1]) || !bottomHook[1].includes(state) || typeof stop !== 'function') continue;
          if (hold && this.scrollLock?.state !== state) {
            this.releaseScroll();
            const keepPosition = top => {
              // 새 기록을 붙일 때 하단으로 따라가는 애니메이션만 멈춘다.
              if (state.animation && top > position.get.call(state)) stop();
              else position.set.call(state, top);
            };
            Object.defineProperty(state, 'scrollTop', { ...position, set: keepPosition });
            this.scrollLock = {
              state,
              release() {
                if (Object.getOwnPropertyDescriptor(state, 'scrollTop')?.set === keepPosition) {
                  Object.defineProperty(state, 'scrollTop', position);
                }
              }
            };
          }
          stop();
          return true;
        }
      }
      return false;
    },
    recheckPaging(scroll) {
      if (!doc.documentElement.hasAttribute('data-cc-focus-navigation')) return;
      const atTop = scroll.scrollTop <= 20;
      const atBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 50;
      if (!atTop && !atBottom) return;
      const groups = this.groups();
      for (const [group, direction] of [[groups[0], 'upper'], [groups.at(-1), 'lower']]) {
        if (!group || !(direction === 'upper' ? atTop : atBottom)) continue;
        let fiber = group[Object.keys(group).find(key => key.startsWith('__reactFiber$'))];
        let paging = null;
        for (let depth = 0; fiber && depth < 35; depth += 1, fiber = fiber.return) {
          paging ||= fiber.memoizedProps?.paging?.[direction];
          if (!paging?.hasMore || paging.isValidating || !paging.observerRef?.current) continue;
          let check = null;
          for (let hook = fiber.memoizedState; hook; hook = hook.next) {
            const deps = hook.memoizedState?.deps;
            // 크랙 감지 훅의 [ref, options, callback]을 찾아 기존 방향·로딩 중 검사를 그대로 사용한다.
            if (deps?.[0] === paging.observerRef && typeof deps[2] === 'function') {
              check = deps[2];
            }
            // 같은 메시지 수로 앵커만 바뀌면 생략되는 크랙의 기록 스크롤 초기화를 보충한다.
            if (this.scrollLock?.scrollToBottom && deps?.length === 5 && deps[0] > 0 && deps[1] === false &&
              deps[2] === this.scrollLock.scrollToBottom && deps[4] === 'none' &&
              typeof hook.memoizedState.create === 'function') {
              hook.memoizedState.create();
            }
          }
          if (check) {
            check([{ isIntersecting: true, target: paging.observerRef.current }]);
            break;
          }
        }
      }
    },
    async jump(message) {
      const serial = ++this.serial;
      const { store, atom } = await this.session();
      if (serial !== this.serial || !immersive) return false;
      // 검색의 원래 앵커 경로만 전달한다. around 요청·본문·페이징·DOM은 전부 크랙이 처리한다.
      // 검색 결과의 기존 항목은 보존한다. 본문 텍스트는 복제하거나 검색어로 보내지 않는다.
      store.set(atom, { type: 'setSpeakerFilter', filter: 'all' });
      store.set(atom, {
        type: 'receiveSearchPage',
        page: {
          results: [{
            messageId: message.id,
            role: message.role,
            createdAt: message.createdAt,
            highlights: [],
            snippets: [{ text: '', matches: [], highlightIndex: 0 }]
          }],
          nextCursor: store.get(atom).cursors.search,
          ...store.get(atom).flags,
          totalScannedMessageCount: store.get(atom).totalScannedMessageCount,
        }
      });
      store.set(atom, { type: 'landAt', key: message.id + ':0' });
      await this.waitFor(() => this.groups().find(group => group.dataset.messageGroupId === 'search:' + message.id));
      if (serial !== this.serial || !immersive) return false;
      await new Promise(resolve => page.requestAnimationFrame(() => page.requestAnimationFrame(resolve)));
      if (serial !== this.serial || !immersive) return false;
      // 기록 페이지의 임시 하단에 도달해도 다음 페이지를 자동으로 따라가지 않는다.
      this.stopScroll(this.scroller(), true);
      return true;
    },
    latest() {
      this.serial += 1;
      this.stopWaiting?.();
      doc.querySelector('button[aria-label="검색 닫기"]')?.click();
      this.showSearch();
    },
  };

  const hiddenLayout = new Set();
  const grownEditors = new Map();
  let immersiveChat = '';
  let chronicleHost = null, chronicleUI = null;
  let bookmarkPopover = null, bookmarkAnchor = null;
  let bookmarkPopoverKey = '', bookmarkMarkerKey = '';
  let bookmarkHideTimer;
  let sliderDragging = false;
  let scrollFrame = 0;
  let runtimeStyle;

  function closeBookmarkPopover() {
    page.clearTimeout(bookmarkHideTimer);
    bookmarkAnchor?.setAttribute('aria-expanded', 'false');
    bookmarkPopover?.remove();
    bookmarkPopover = null;
    bookmarkAnchor = null;
    bookmarkPopoverKey = '';
    chronicleHost?.removeAttribute('data-bookmark-overview');
    chronicleUI?.querySelectorAll('.bookmark-marker.is-active').forEach(marker => {
      marker.classList.remove('is-active');
      marker.setAttribute('aria-expanded', 'false');
    });
  }

  function positionBookmarkPopover() {
    if (!bookmarkPopover || !bookmarkAnchor?.isConnected) return;
    const viewportTop = page.visualViewport?.offsetTop || 0;
    const viewportHeight = page.visualViewport?.height || page.innerHeight;
    bookmarkPopover.style.maxHeight = Math.max(80, Math.min(360, viewportHeight - 16)) + 'px';
    const anchor = bookmarkAnchor.getBoundingClientRect();
    const bounds = bookmarkPopover.getBoundingClientRect();
    bookmarkPopover.style.left = Math.max(8, Math.min(anchor.right + 8, page.innerWidth - bounds.width - 8)) + 'px';
    bookmarkPopover.style.top = Math.max(viewportTop + 8, Math.min(anchor.top, viewportTop + viewportHeight - bounds.height - 8)) + 'px';
  }

  function deferBookmarkClose() {
    page.clearTimeout(bookmarkHideTimer);
    if (bookmarkPopoverKey === 'add' || bookmarkPopoverKey === 'overview') return;
    bookmarkHideTimer = page.setTimeout(closeBookmarkPopover, 220);
  }

  async function jumpToBookmark(turn) {
    closeBookmarkPopover();
    const generation = routeGeneration;
    await startIndex();
    if (generation !== routeGeneration || !immersive) return;
    if (!turns[turn]) throw new Error('이 북마크의 턴이 현재 대화에 없습니다. 설정에서 삭제할 수 있습니다.');
    await jumpToTurn(turn);
  }

  function showBookmarkOverview(anchor) {
    if (sliderDragging || bookmarkPopoverKey === 'add') return;
    closeBookmarkPopover();
    bookmarkAnchor = anchor;
    bookmarkPopoverKey = 'overview';
    anchor.setAttribute('aria-expanded', 'true');
    chronicleHost.setAttribute('data-bookmark-overview', '');
  }

  function showBookmarkName(anchor, item) {
    if (sliderDragging || bookmarkPopoverKey === 'add') return;
    page.clearTimeout(bookmarkHideTimer);
    if (bookmarkPopoverKey === 'overview') return;
    closeBookmarkPopover();
    bookmarkAnchor = anchor;
    bookmarkPopoverKey = 'turn:' + item.turn;
    anchor.classList.add('is-active');
    anchor.setAttribute('aria-expanded', 'true');
  }

  function showBookmarkAdd(anchor) {
    if (!indexComplete || !turns.length) { toast('턴 기록을 불러온 뒤 등록해주세요.'); return; }
    const id = chatId;
    const turn = Math.min(turns.length - 1, pendingTurn ?? turns.length - 1);
    const existing = bookmarkRooms.get(id)?.items.find(item => item.turn === turn);
    closeBookmarkPopover();
    bookmarkAnchor = anchor;
    bookmarkPopoverKey = 'add';
    anchor.setAttribute('aria-expanded', 'true');
    const popup = make('section', 'bookmark-popover');
    popup.setAttribute('aria-label', '북마크 등록');
    bookmarkPopover = popup;
    chronicleUI.append(popup);
    const form = make('form');
    const turnLabel = make('label', '', '턴수');
    const turnInput = make('input');
    turnInput.type = 'number';
    turnInput.min = '0';
    turnInput.max = String(turns.length - 1);
    turnInput.step = '1';
    turnInput.required = true;
    turnInput.value = String(turn);
    turnLabel.append(turnInput);
    const label = make('label', '', '북마크 이름');
    const input = make('input');
    input.type = 'text';
    input.required = true;
    input.maxLength = 120;
    input.value = existing?.name || '';
    input.placeholder = '북마크 이름';
    label.append(input);
    const actions = make('div', 'bookmark-popover-actions');
    const save = make('button', '', existing ? '수정' : '등록');
    save.type = 'submit';
    const cancel = make('button', '', '취소');
    cancel.type = 'button';
    cancel.addEventListener('click', closeBookmarkPopover);
    actions.append(save, cancel);
    form.append(turnLabel, label, actions);
    turnInput.addEventListener('change', () => {
      const item = bookmarkRooms.get(id)?.items.find(entry => entry.turn === Number(turnInput.value));
      input.value = item?.name || '';
      save.textContent = item ? '수정' : '등록';
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      const selectedTurn = Number(turnInput.value);
      save.disabled = true;
      try {
        await changeBookmarks(id, items => [...items.filter(item => item.turn !== selectedTurn), { turn: selectedTurn, name }].sort((a, b) => a.turn - b.turn));
      } catch (error) { showError(error); }
      finally { save.disabled = false; }
    });
    popup.append(form);
    positionBookmarkPopover();
    input.focus();
    input.select();
  }

  // 북마크 변경·테마 변경·턴 수 변경 때만 표시를 다시 만든다. 드래그 값에는 관여하지 않는다.
  function renderBookmarkMarkers(maximum) {
    const key = [chatId, bookmarkDisplayRevision, maximum, indexComplete, sliderTheme(settings)].join(':');
    if (key === bookmarkMarkerKey) return;
    bookmarkMarkerKey = key;
    closeBookmarkPopover();
    const container = chronicleUI.querySelector('.bookmark-markers');
    container.replaceChildren();
    if (!indexComplete) return;
    for (const item of bookmarkRooms.get(chatId)?.items || []) {
      if (item.turn < 0 || item.turn > maximum) continue;
      const marker = make('button', 'bookmark-marker');
      marker.append(make('span', 'chronicle-gem bookmark-symbol'), make('span', 'bookmark-tooltip', item.name));
      marker.type = 'button';
      marker.style.top = (maximum ? item.turn / maximum * 100 : 0) + '%';
      marker.setAttribute('aria-label', item.turn + '턴 북마크: ' + item.name);
      marker.setAttribute('aria-expanded', 'false');
      marker.addEventListener('pointerenter', event => {
        if (event.pointerType === 'mouse') showBookmarkName(marker, item);
      });
      marker.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') deferBookmarkClose(); });
      marker.addEventListener('click', () => {
        if (bookmarkPopoverKey === 'overview' || bookmarkPopoverKey === 'turn:' + item.turn) jumpToBookmark(item.turn).catch(showError);
        else showBookmarkName(marker, item);
      });
      container.append(marker);
    }
  }

  // 몰입 설정에 따라 기존 화면 요소의 표시만 전환한다.
  function hideLayout(node, hide) {
    if (!node) return;
    if (hide) {
      node.dataset.ccFocusHidden = '';
      hiddenLayout.add(node);
    } else if (hiddenLayout.has(node)) {
      node.removeAttribute('data-cc-focus-hidden');
      hiddenLayout.delete(node);
    }
  }

  // 몰입모드가 숨긴 화면 요소를 복원한다.
  function restoreLayout() {
    for (const node of hiddenLayout) node.removeAttribute('data-cc-focus-hidden');
    hiddenLayout.clear();
  }

  // 현재 설정을 크랙 레이아웃과 입력창에 반영한다.
  function updateImmersion() {
    restoreLayout();
    const main = doc.querySelector('main'), input = editor();
    if (!immersive || !main || !input || !chatId) {
      if (!immersive) immersiveChat = '';
      closeBookmarkPopover();
      chronicleHost?.remove();
      chronicleHost = null;
      chronicleUI = null;
      restoreHighlights();
      cancelSeek();
      for (const [node, height] of grownEditors) {
        node.removeAttribute('data-cc-focus-grow');
        node.style.height = height;
      }
      grownEditors.clear();
      return;
    }
    const column = main.parentElement, layout = column?.parentElement;
    const left = [...(layout?.children || [])].find(node => node !== column && node.querySelector?.('button[aria-label="사이드바 접기"],button[aria-label="사이드바 펼치기"]'));
    hideLayout(left, settings.hideLeft);
    hideLayout(main.previousElementSibling, settings.hideTop);
    if (immersiveChat !== chatId && settings.closeRight) doc.querySelector('button[aria-label="사이드 패널 닫기"]')?.click();
    immersiveChat = chatId;
    if (settings.autoGrow) {
      if (!grownEditors.has(input)) grownEditors.set(input, input.style.height);
      input.dataset.ccFocusGrow = '';
      resizeInput();
    } else {
      for (const [node, height] of grownEditors) {
        node.removeAttribute('data-cc-focus-grow');
        node.style.height = height;
      }
      grownEditors.clear();
    }
    if (settings.showSlider) {
      ensureChronicle();
      updateChronicle();
      positionOverlays();
      startIndex().catch(showError);
    } else {
      closeBookmarkPopover();
      chronicleHost?.remove();
      chronicleHost = null;
      chronicleUI = null;
    }
  }

  // 현재 채팅방의 몰입모드를 켜거나 끈다.
  function toggleImmersion() {
    if (storageError) { showError(storageError); return; }
    if (storageLoading) { return; }
    if (!immersive && (!currentChatId() || !editor())) {
      toast('크랙 채팅방에서 사용할 수 있습니다.');
      return;
    }
    immersive = !immersive;
    updateImmersion();
    updateToggleButton();
    scheduleSync();
  }

  // 입력창 자동 높이와 오버레이 위치를 갱신한다.
  function resizeInput() {
    const input = editor();
    if (!input || !immersive || !settings.autoGrow) return;
    if (input.tagName === 'TEXTAREA') {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, page.innerHeight * .5) + 'px';
    }
    positionOverlays();
  }

  const chronicleEmblems = {
    none: '<circle cx="32" cy="32" r="20"></circle><path d="M32 0 37 27 64 32 37 37 32 64 27 37 0 32 27 27Z"></path><path d="m14 14 18 12 18-12-12 18 12 18-18-12-18 12 12-18Z"></path><circle cx="32" cy="32" r="3"></circle>',
    game: '<path d="M32 7L49 30L32 53L15 30Z"></path><path class="chronicle-ink" d="M32 15L42 30H32Z"/><path class="chronicle-detail" d="M32 15V45M22 30H42M14 14H8V24M50 14H56V24M25 59H39"/>',
    sf: '<path d="M12 8H44L56 20V56H20L8 44V12ZM17 33H23L28 21L35 43L41 29H48"></path>',
    glass: '<circle cx="32" cy="32" r="23"></circle><circle cx="32" cy="32" r="14"></circle><path d="M18 20Q23 12 34 13"></path>',
    neon: '<path d="M13 12H43L53 22V51H23L11 39V14Z"/><path class="chronicle-ink" d="M18 23H46V33H18Z"/><path class="chronicle-detail" d="M21 39H34M21 44H29M47 37V44"/><circle class="chronicle-ink" cx="20" cy="17" r="1.5"/>',
    menhera: '<path d="M28 28L18 53L27 48L33 56L37 30M36 28L47 52L39 48L34 55L28 30"/><path d="M29 22C19 10 5 8 6 20L7 33C8 42 24 33 29 29ZM35 22C45 10 59 8 58 20L57 33C56 42 40 33 35 29Z"/><path class="chronicle-detail" d="M13 20L26 26L13 32M51 20L38 26L51 32"/><path class="chronicle-ink" d="M32 35L24 27C18 20 27 15 32 22C37 15 46 20 40 27Z"/>',
    telegram: '<circle cx="32" cy="30" r="21"/><circle cx="32" cy="30" r="16"/><path class="chronicle-detail" d="M18 13Q8 19 10 31M46 13Q56 19 54 31M20 48Q32 57 44 48M26 8Q32 3 38 8"/><path d="M32 18C39 18 35 25 40 26C47 29 39 35 35 33C37 43 27 43 29 33C20 37 16 27 25 26C29 26 25 18 32 18Z"/><circle class="chronicle-ink" cx="32" cy="30" r="3"/>',
    aurora: '<path d="M32 5L54 13V31Q54 47 32 59Q10 47 10 31V13ZM32 16L35 27L46 30L35 33L32 44L29 33L18 30L29 27Z"></path>',
    peach: '<path d="M17 25C21 19 27 18 32 19C38 18 44 20 47 25C51 27 56 26 60 28C65 31 62 42 56 42C51 42 48 38 46 34C48 43 42 47 32 46C22 47 16 43 18 34C15 39 11 42 7 42C1 42-1 32 3 28C7 26 12 27 17 25Z"/><ellipse class="chronicle-blush" cx="22" cy="38" rx="3.3" ry="1.8"/><ellipse class="chronicle-blush" cx="42" cy="38" rx="3.3" ry="1.8"/><ellipse class="chronicle-ink" cx="25" cy="32" rx="1.8" ry="2.8"/><ellipse class="chronicle-ink" cx="39" cy="32" rx="1.8" ry="2.8"/><path class="chronicle-detail" d="M29 37C29 40 32 40 32 37C32 40 35 40 35 37"/>',
    kowloon: '<circle cx="32.0" cy="18.0" r="11"/><circle cx="45.3" cy="27.7" r="11"/><circle cx="40.2" cy="43.3" r="11"/><circle cx="23.8" cy="43.3" r="11"/><circle cx="18.7" cy="27.7" r="11"/><path class="chronicle-detail" d="M32 32L37.3 24.7M32 32L40.6 34.8M32 32L32.0 41.0M32 32L23.4 34.8M32 32L26.7 24.7"/><circle class="chronicle-ink" cx="32" cy="32" r="5"/>',
    chuhan: '<path d="M2.6 33A34 34 0 0 1 61.4 33L42.4 44A12 12 0 0 0 21.6 44Z"/><path class="chronicle-detail" d="M32 50L10.1 24.0M32 50L20.4 18.1M32 50L32.0 16.0M32 50L43.6 18.1M32 50L53.9 24.0"/><circle class="chronicle-ink" cx="32" cy="50" r="2.5"/><path class="chronicle-seal" d="M32 52V55M32 55L35.5 58.5L32 62L28.5 58.5Z"/>'
  };

  // 턴 슬라이더를 한 번 만들고 이동 이벤트를 연결한다.
  function ensureChronicle() {
    if (chronicleHost) return;
    chronicleHost = make('cc-focus-chronicle');
    chronicleHost.dataset.ccFocusOwned = '';
    chronicleHost.style.cssText = 'position:fixed;z-index:900;width:40px;pointer-events:auto;';
    chronicleUI = chronicleHost.attachShadow({ mode: 'open' });
    bookmarkMarkerKey = '';
    addStyle(chronicleUI);
    chronicleUI.addEventListener('keydown', event => event.stopPropagation());
    chronicleUI.addEventListener('keyup', event => event.stopPropagation());
    const wrap = make('aside', 'chronicle cc-live-chronicle');
    wrap.setAttribute('aria-label', '턴 탐색');
    wrap.innerHTML = String.raw`
<button class="chronicle-cap" type="button" aria-label="북마크 목록 및 등록" aria-expanded="false">
  <svg viewBox="0 0 64 64" aria-hidden="true">
    ${chronicleEmblems.none}
  </svg>
</button>
<div class="chronicle-scale">
  <div class="chronicle-spine">
    <div class="chronicle-fill"></div>
    <div class="chronicle-gem"></div>
    <div class="chronicle-handle" aria-hidden="true"></div>
    <input id="turn-range" type="range" min="0" max="0" value="0" step="1" aria-label="대화 턴 이동" disabled="">
  </div>
  <div class="bookmark-markers"></div>
</div>
<div class="chronicle-position">
  <strong>…</strong>
  <i>/</i>
  <small>…</small>
</div>
`;
    chronicleUI.append(wrap);
    doc.body.append(chronicleHost);
    const cap = chronicleUI.querySelector('.chronicle-cap');
    cap.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse') showBookmarkOverview(cap);
    });
    cap.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') deferBookmarkClose(); });
    cap.addEventListener('click', () => {
      if (bookmarkPopoverKey === 'overview') showBookmarkAdd(cap);
      else if (bookmarkPopoverKey !== 'add') showBookmarkOverview(cap);
    });
    const slider = chronicleUI.getElementById('turn-range');
    const handle = chronicleUI.querySelector('.chronicle-handle');
    let handleOffset = 0;
    const dragHandle = event => {
      const rect = chronicleUI.querySelector('.chronicle-scale').getBoundingClientRect();
      slider.value = String(Math.round(Math.max(0, Math.min(1, (event.clientY - handleOffset - rect.top) / rect.height)) * Number(slider.max)));
      slider.dispatchEvent(new page.Event('input'));
    };
    handle.addEventListener('pointerdown', event => {
      if (slider.disabled || event.button !== 0) return;
      event.preventDefault();
      const rect = handle.getBoundingClientRect();
      handleOffset = event.clientY - (rect.top + rect.height / 2);
      sliderDragging = true;
      closeBookmarkPopover();
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', event => {
      if (handle.hasPointerCapture(event.pointerId)) dragHandle(event);
    });
    handle.addEventListener('pointerup', event => {
      if (!handle.hasPointerCapture(event.pointerId)) return;
      handle.releasePointerCapture(event.pointerId);
      slider.dispatchEvent(new page.Event('change'));
    });
    slider.addEventListener('pointerdown', () => { sliderDragging = true; closeBookmarkPopover(); });
    slider.addEventListener('input', () => {
      seeking = true;
      pendingTurn = Number(slider.value);
      updateChronicle();
      page.clearTimeout(aroundTimer);
      aroundTimer = page.setTimeout(() => jumpToTurn(pendingTurn).catch(showError), 100);
    });
    slider.addEventListener('change', () => {
      page.clearTimeout(aroundTimer);
      jumpToTurn(Number(slider.value)).catch(showError);
    });
  }

  // 화면 너비에 맞춰 슬라이더 위치와 길이를 계산한다.
  function positionOverlays() {
    if (!immersive) return;
    const main = doc.querySelector('main'), input = editor();
    if (!main || !input) return;
    const rect = main.getBoundingClientRect();
    if (chronicleHost) {
      const mobile = page.matchMedia('(max-width: 767px)').matches;
      chronicleHost.style.width = mobile ? '28px' : '40px';
      chronicleHost.style.left = Math.max(0, rect.left + (mobile ? 0 : 4)) + 'px';
      chronicleHost.style.top = rect.top + 76 + 'px';
      chronicleHost.style.height = Math.max(140, Math.min(rect.bottom, page.innerHeight) - rect.top - 76 - 110) + 'px';
    }
    positionBookmarkPopover();
  }

  // 현재 턴과 전체 턴을 슬라이더에 반영한다.
  function updateChronicle(status = '') {
    if (!chronicleUI) return;
    const theme = sliderTheme(settings);
    if (chronicleHost.dataset.theme !== theme) {
      chronicleHost.dataset.theme = theme;
      const themed = !['ashen', 'grave'].includes(theme);
      chronicleHost.toggleAttribute('data-slider-themed', themed);
      chronicleUI.querySelector('.chronicle-cap svg').innerHTML = chronicleEmblems[theme] || chronicleEmblems.none;
    }
    const slider = chronicleUI.getElementById('turn-range');
    const maximum = Math.max(0, turns.length - 1), current = Math.min(maximum, pendingTurn ?? maximum);
    slider.disabled = !indexComplete || !turns.length;
    slider.max = String(maximum);
    slider.value = String(current);
    slider.title = status || (indexComplete ? '' : '기록 연결 중');
    chronicleUI.querySelector('.chronicle-position strong').textContent = indexComplete ? current : '…';
    chronicleUI.querySelector('.chronicle-position small').textContent = indexComplete ? maximum : '…';
    const percent = maximum ? current / maximum * 100 : 0;
    chronicleUI.querySelector('.chronicle-fill').style.height = percent + '%';
    chronicleUI.querySelector('.chronicle-gem').style.top = percent + '%';
    chronicleUI.querySelector('.chronicle-handle').style.top = percent + '%';
    chronicleHost.dataset.sceneMode = sceneMode();
    renderBookmarkMarkers(maximum);
  }

  // 진행 중인 기록 이동을 취소한다.
  function cancelSeek() {
    const navigating = doc.documentElement.hasAttribute('data-cc-focus-navigation');
    crackNavigation.serial += 1;
    crackNavigation.stopWaiting?.();
    if (navigating) doc.querySelector('button[aria-label="검색 닫기"]')?.click();
    crackNavigation.showSearch();
    page.clearTimeout(aroundTimer);
    pendingTurn = null;
    seeking = false;
  }

  // 크랙의 기존 기록 화면을 사용해 선택한 턴으로 이동한다.
  async function jumpToTurn(turn) {
    if (!immersive || !indexComplete || !turns[turn]) return;
    const generation = routeGeneration;
    seeking = true;
    pendingTurn = turn;
    updateChronicle();
    try {
      if (turn === turns.length - 1) {
        crackNavigation.latest();
        await new Promise(resolve => page.requestAnimationFrame(resolve));
        const scroll = nativeScroller();
        if (scroll) scroll.scrollTop = scroll.scrollHeight;
      } else {
        const id = turns[turn].id;
        const existing = crackNavigation.groups().find(group => group.dataset.messageGroupId.replace(/^search:/, '') === id);
        if (existing) {
          const scroll = existing.closest('.stick-to-bottom')?.firstElementChild || nativeScroller();
          // 하단 고정을 먼저 풀어야 대사 테마·이미지 높이가 바뀌어도 마지막 턴으로 되돌아가지 않는다.
          if (crackNavigation.stopScroll(scroll)) {
            scroll.scrollTop += existing.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
          } else if (!await crackNavigation.jump(turns[turn])) return;
        } else if (!await crackNavigation.jump(turns[turn])) return;
      }
      if (generation === routeGeneration && immersive && pendingTurn === turn) syncPage();
    } catch (error) {
      crackNavigation.showSearch();
      throw error;
    } finally {
      if (generation === routeGeneration && pendingTurn === turn) {
        seeking = false;
        updateChronicle();
      }
    }
  }

  // 모바일에서도 설정창의 버튼으로 몰입모드를 전환한다.
  function updateToggleButton() {
    if ($('toggle-immersion')) $('toggle-immersion').textContent = immersive ? '몰입모드 끄기' : '몰입모드 켜기';
  }

  // 다른 스크립트와는 토글 요청만 주고받고 키 배정 코드는 공유하지 않는다.
  doc.addEventListener('cc:immersion-toggle', toggleImmersion);
  doc.addEventListener('cc:message-search', () => crackNavigation.showSearch());

  // 외부에서 토글 키를 관리하지 않는 경우에만 고정된 기본 F9를 실행한다.
  doc.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    if (event.code === 'Escape') {
      if (bookmarkPopoverKey || $('bookmark-browser') && !$('bookmark-browser').hidden) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (bookmarkPopoverKey) closeBookmarkPopover();
        else $('bookmark-browser').hidden = true;
        return;
      }
      if (event.composedPath().some(node => node.matches?.('.bookmark-row input'))) return;
      if (closeLinkLists()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if ($('pattern-editor') && !$('pattern-editor').hidden) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closePatternEditor();
        return;
      }
      if ($('font-editor') && !$('font-editor').hidden) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeFontEditor();
        return;
      }
      if ($('pattern-manager') && !$('pattern-manager').hidden || $('theme-popover') && !$('theme-popover').hidden) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!$('theme-popover').hidden) closeThemePopover();
        else closePatternManager();
        return;
      }
    }
    if (draft) {
      if (event.code === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeSettings();
        return;
      }
      if (event.key === 'Tab') {
        const focusable = [...ui.querySelectorAll('#focus-window button:not(:disabled),#focus-window input,#focus-window textarea,#focus-window summary')]
          .filter(node => node.getClientRects().length && node.tabIndex !== -1 && !node.hidden);
        if (event.shiftKey && ui.activeElement === focusable[0]) {
          event.preventDefault();
          focusable.at(-1)?.focus();
        } else if (!event.shiftKey && ui.activeElement === focusable.at(-1)) {
          event.preventDefault();
          focusable[0]?.focus();
        }
      }
      return;
    }
    const modal = event.composedPath().some(node => node.getAttribute?.('aria-modal') === 'true');
    const shortcutManaged = doc.documentElement.hasAttribute('data-cc-immersion-shortcut-managed');
    if (!shortcutManaged && event.code === 'F9' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && !modal && currentChatId()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      toggleImmersion();
    }
  }, true);
  doc.addEventListener('pointerdown', event => {
    const path = event.composedPath();
    const bookmarkTarget = path.some(node => node.matches?.('.bookmark-marker,.chronicle-cap'));
    if (bookmarkPopoverKey && !path.includes(bookmarkPopover) && !path.includes(bookmarkAnchor) && !bookmarkTarget) closeBookmarkPopover();
    if ($('bookmark-browser') && !$('bookmark-browser').hidden && !path.includes($('bookmark-browser')) && !path.includes($('bookmark-rooms'))) $('bookmark-browser').hidden = true;
    closeLinkLists(path);
    if ($('theme-popover') && !$('theme-popover').hidden && !path.some(node => node.matches?.('#theme-popover,.theme-target-theme'))) closeThemePopover();
    if (event.target.closest?.('button[aria-label="메시지 검색"]')) crackNavigation.showSearch();
  }, true);
  doc.addEventListener('pointerup', () => { sliderDragging = false; }, true);
  doc.addEventListener('pointercancel', () => { sliderDragging = false; }, true);
  doc.addEventListener('input', event => {
    if (event.target.matches?.(EDITOR) || event.target.closest?.(EDITOR)) resizeInput();
  }, true);
  function scheduleScrollSync() {
    if (!immersive || scrollFrame) return;
    scrollFrame = page.requestAnimationFrame(() => {
      scrollFrame = 0;
      if (seeking || !indexComplete) return;
      const scroll = nativeScroller(), rect = scroll?.getBoundingClientRect();
      if (!rect) return;
      crackNavigation.recheckPaging(scroll);
      let nearest = null, distance = Infinity;
      for (const group of crackNavigation.groups()) {
        const id = group.dataset.messageGroupId.replace(/^search:/, ''), turn = metadata.get(id)?.turn;
        if (!turn) continue;
        const bounds = group.getBoundingClientRect(), delta = Math.abs(bounds.top - (rect.top + rect.height * .35));
        if (bounds.bottom >= rect.top && bounds.top <= rect.bottom && delta < distance) {
          distance = delta;
          nearest = turn;
        }
      }
      if (nearest !== null) {
        pendingTurn = nearest;
        updateChronicle();
      }
    });
  }
  doc.addEventListener('scroll', event => {
    if (event.target === nativeScroller()) scheduleScrollSync();
  }, true);
  for (const type of ['wheel', 'touchmove']) doc.addEventListener(type, event => {
    if (!immersive || !doc.documentElement.hasAttribute('data-cc-focus-navigation')) return;
    if (nativeScroller()?.contains(event.target)) scheduleScrollSync();
  }, { capture: true, passive: true });
  page.addEventListener('resize', () => {
    if (ui) selectTab(activeTab);
    resizeInput();
    positionOverlays();
  });
  page.visualViewport?.addEventListener('resize', positionOverlays);
  if (page.navigation) page.navigation.addEventListener('navigatesuccess', scheduleSync);
  else page.addEventListener('popstate', scheduleSync);
  let syncFrame = 0;
  // 같은 프레임의 화면 갱신 요청을 하나로 합친다.
  function scheduleSync() {
    if (suspended) return;
    if (!syncFrame) syncFrame = page.requestAnimationFrame(() => {
      syncFrame = 0;
      syncPage();
    });
  }
  // 채팅방 변경과 몰입 화면의 현재 상태를 동기화한다.
  function syncPage() {
    if (!runtimeStyle) return;
    const nextChat = currentChatId();
    if (nextChat !== chatId) {
      routeGeneration += 1;
      indexAbort?.abort();
      metadata = new Map();
      byTurn = new Map();
      newest = null;
      turns = [];
      indexComplete = false;
      indexJob = null;
      restoreHighlights();
      cancelSeek();
      closeBookmarkPopover();
      chatId = nextChat;
      storyId = currentStoryId();
      bookmarkRoom = '';
      refreshBookmarks();
      if (chatId) reloadChatSettings();
      else {
        immersive = false;
        storageLoading = false;
        updateImmersion();
        updateToggleButton();
      }
    }
    if (!chatId || storageLoading || storageError) return;
    if (immersive) {
      updateImmersion();
      refreshLatest();
      const scroll = nativeScroller();
      if (scroll !== messageScroller) {
        messageScroller = scroll;
        scroll?.querySelectorAll(MESSAGE_ROOT).forEach(queueMessage);
      }
    }
  }
  // 문서와 저장소가 준비되면 화면을 초기화한다.
  async function boot() {
    syncThemeFonts();
    runtimeStyle?.remove();
    runtimeStyle = make('style');
    runtimeStyle.id = 'cc-immersion-runtime-style';
    runtimeStyle.dataset.ccFocusOwned = '';
    runtimeStyle.textContent = pageCSS;
    (doc.head || doc.documentElement).append(runtimeStyle);
    ensureUI();
    observedBody = doc.body;
    messageObserver.observe(observedBody, { childList: true, subtree: true, characterData: true });
    syncPage();
  }
  book = page.CrackCommandline.register({ id: 'crack-immersion', label: '몰입모드', useDatabse: true,
    lambda: openSettings });
  doc.addEventListener('cc-content-data-changed', event => {
    if (event.detail.id !== 'crack-immersion') return;
    bookmarkRevision += 1;
    bookmarkRooms.clear();
    closeBookmarkPopover();
    if (chatId) reloadChatSettings();
  });
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', () => boot().catch(showError), { once: true });
  else boot().catch(showError);
  page.addEventListener('pagehide', () => {
    suspended = true;
    routeGeneration += 1;
    chatId = '';
    storyId = '';
    messageObserver.disconnect();
    observedBody = null;
    page.cancelAnimationFrame(syncFrame);
    page.cancelAnimationFrame(scrollFrame);
    page.cancelAnimationFrame(messageFrame);
    messageFrame = 0;
    syncFrame = 0;
    scrollFrame = 0;
    closeBookmarkPopover();
    sliderDragging = false;
    cancelSeek();
    restoreHighlights();
    indexAbort?.abort();
    stopRegexWorker('페이지를 닫았습니다.');
    stopPronunciationWorker();
  });
  page.addEventListener('pageshow', event => {
    if (event.persisted && suspended) {
      suspended = false;
      boot().catch(showError);
    }
  });
})();
