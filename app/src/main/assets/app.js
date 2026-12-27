/* 番剧盒 - 核心逻辑 (纯原生 JavaScript，单页应用)
 * 兼容性规范：严禁 ES2020+ 语法（无 ?. / ?? / BigInt / Promise.allSettled / replaceAll）
 * 使用 var / let 与 function，兼容 Android 7.0 WebView (Chrome 119 内核)
 */
(function () {
  'use strict';

  /* ==================== 常量与存储键 ==================== */
  var STORAGE_KEYS = {
    SOURCES: 'bangumi_sources_v1',
    FOLLOWING: 'bangumi_following_v1',
    PROGRESS: 'bangumi_progress_v1',
    DOWNLOADS: 'bangumi_downloads_v1',
    HISTORY: 'bangumi_history_v1'
  };

  var REQUEST_TIMEOUT_MS = 8000;
  var SPEEDS = [1.0, 1.25, 1.5, 2.0];

  /* 内置 3 个示例源字段结构（使用 RFC 示例保留域名，不含真实商业站点） */
  var DEFAULT_SOURCES = [
    {
      id: 'example_json_primary',
      name: '示例源 A · JSON 接口',
      apiUrl: 'https://example.invalid/api/v1',
      type: 'json',
      enabled: true,
      isExample: true,
      headers: {},
      fieldMap: {
        searchPath: '/search?q={keyword}',
        listField: 'results',
        detailPath: '/detail/{id}',
        episodesField: 'episodes',
        playField: 'playUrl'
      }
    },
    {
      id: 'example_static_rules',
      name: '示例源 B · 静态规则',
      apiUrl: 'https://example.invalid/rules/catalog.json',
      type: 'static',
      enabled: true,
      isExample: true,
      headers: {},
      fieldMap: {
        listField: 'results',
        episodesField: 'episodes',
        playField: 'playUrl'
      }
    },
    {
      id: 'example_json_backup',
      name: '示例源 C · 备用 JSON 源',
      apiUrl: 'https://demo.example.org/bangumi',
      type: 'json',
      enabled: true,
      isExample: true,
      headers: {},
      fieldMap: {
        searchPath: '/search?q={keyword}',
        listField: 'data',
        detailPath: '/detail/{id}',
        episodesField: 'episodes',
        playField: 'url'
      }
    }
  ];

  /* ==================== 全局应用状态 ==================== */
  var state = {
    currentTab: 'search',
    sources: [],
    following: [],
    progressMap: {},
    downloads: [],
    searchHistory: [],
    searchResults: [],
    skippedSources: [],
    lastQuery: '',
    downloadFilter: 'all',

    /* 详情页状态 */
    currentAnime: null,
    currentEpisodes: [],
    episodeSortAsc: true,
    episodeActionMode: 'play',

    /* 播放器状态 */
    playerOpen: false,
    playerAnimeKey: '',
    playerEpisodes: [],
    playerEpIndex: -1,
    playerCurrentUrl: '',
    playerCurrentHeaders: {},
    playerCurrentTitle: '',
    playerSpeedIndex: 0,
    playerIsFullscreen: false,
    playerBrightness: 1.0,
    playerUsingNative: false,
    playerLastSaveTs: 0,
    hlsInstance: null,
    controlsHideTimer: null,
    hudHideTimer: null,
    resumeBannerTimer: null,

    /* 导入导出模式 */
    importModalMode: 'import'
  };

  /* ==================== 工具函数 ==================== */
  function el(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) {
      return '';
    }
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeUrl(url) {
    if (!url || typeof url !== 'string') {
      return '';
    }
    var trimmed = url.trim();
    if (/^(https?:\/\/|\/)/i.test(trimmed)) {
      return trimmed;
    }
    return '';
  }

  function loadStorage(key, fallback) {
    try {
      var raw = window.localStorage.getItem(key);
      if (!raw) {
        return fallback;
      }
      var parsed = JSON.parse(raw);
      return parsed !== null && parsed !== undefined ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function saveStorage(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  function cloneSimple(obj) {
    try {
      return JSON.parse(JSON.stringify(obj));
    } catch (e) {
      return obj;
    }
  }

  function parseJsonObject(text) {
    if (!text || !text.trim()) {
      return {};
    }
    var parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('需要合法的 JSON 对象');
    }
    return parsed;
  }

  function generateId(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 10000);
  }

  function formatTime(sec) {
    var s = Math.floor(Number(sec) || 0);
    if (s < 0) {
      s = 0;
    }
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var rem = s % 60;
    var mm = m < 10 ? '0' + m : '' + m;
    var rr = rem < 10 ? '0' + rem : '' + rem;
    if (h > 0) {
      return h + ':' + mm + ':' + rr;
    }
    return mm + ':' + rr;
  }

  function safeFilename(name, url) {
    var ext = '.mp4';
    if (url && /\.m3u8(\?|$)/i.test(url)) {
      ext = '.m3u8';
    } else if (url && /\.webm(\?|$)/i.test(url)) {
      ext = '.webm';
    }
    var cleaned = String(name || 'bangumi_episode')
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, '_')
      .slice(0, 80);
    if (!/\.(mp4|m3u8|webm|mkv)$/i.test(cleaned)) {
      cleaned = cleaned + ext;
    }
    return cleaned;
  }

  function getNestedField(obj, path) {
    if (!obj || typeof obj !== 'object') {
      return undefined;
    }
    if (!path) {
      return obj;
    }
    var parts = String(path).split('.');
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur === null || cur === undefined) {
        return undefined;
      }
      cur = cur[parts[i]];
    }
    return cur;
  }

  function showToast(msg, level) {
    var container = el('toast-container');
    if (!container) {
      return;
    }
    var node = document.createElement('div');
    node.className = 'toast' + (level ? ' ' + level : '');
    node.textContent = msg;
    container.appendChild(node);
    window.setTimeout(function () {
      if (node.parentNode) {
        node.parentNode.removeChild(node);
      }
    }, 2800);
  }

  function setHtmlCover(imgEl, fallbackEl, coverUrl, title) {
    var safe = sanitizeUrl(coverUrl);
    if (fallbackEl) {
      fallbackEl.textContent = String(title || '番剧').slice(0, 8);
    }
    if (!imgEl) {
      return;
    }
    if (!safe) {
      imgEl.classList.add('hidden');
      if (fallbackEl) {
        fallbackEl.classList.remove('hidden');
      }
      return;
    }
    imgEl.onload = function () {
      imgEl.classList.remove('hidden');
      if (fallbackEl) {
        fallbackEl.classList.add('hidden');
      }
    };
    imgEl.onerror = function () {
      imgEl.classList.add('hidden');
      if (fallbackEl) {
        fallbackEl.classList.remove('hidden');
      }
    };
    imgEl.src = safe;
  }

  /* ==================== 原生桥接层 window.NativeBridge ==================== */
  var nativeBridgeDetected = false;

  function detectNativeBridge() {
    var existing = window.NativeBridge;
    if (existing && typeof existing === 'object' && !existing.__isWebFallback) {
      if (typeof existing.play === 'function' || typeof existing.download === 'function') {
        nativeBridgeDetected = true;
        return existing;
      }
    }
    nativeBridgeDetected = false;
    return null;
  }

  function initNativeBridge() {
    var existing = detectNativeBridge();
    if (!existing) {
      /* 浏览器 / 无原生层环境：暴露标准契约对象并安全退化为网页播放/下载 */
      window.NativeBridge = {
        __isWebFallback: true,
        play: function (url, title, headers) {
          return false;
        },
        pause: function () {
          var v = el('video-element');
          if (v) {
            try { v.pause(); } catch (e) {}
          }
        },
        seek: function (sec) {
          var v = el('video-element');
          if (v && !isNaN(sec)) {
            try { v.currentTime = Math.max(0, Number(sec)); } catch (e) {}
          }
        },
        onProgress: function (sec) {
          handleBridgeProgress(sec);
        },
        onEnded: function () {
          handleBridgeEnded();
        },
        download: function (url, filename, headers) {
          return false;
        }
      };
    }

    /* 供原生 Kotlin evaluateJavascript 回调（避免向冻结的 JavaBridge 对象写入属性） */
    window.onNativeProgress = function (sec) {
      handleBridgeProgress(sec);
    };
    window.onNativeEnded = function () {
      handleBridgeEnded();
    };
    window.onNativeDownloadUpdate = function (idOrUrl, progress, status, errorMsg) {
      handleNativeDownloadUpdate(idOrUrl, progress, status, errorMsg);
    };
    window.handleAndroidBack = function () {
      return handleBackPress();
    };

    updateBridgeStatusUI();
  }

  function isRealNativeBridge() {
    return nativeBridgeDetected && window.NativeBridge && !window.NativeBridge.__isWebFallback;
  }

  function callNativePlay(url, title, headers) {
    if (!isRealNativeBridge() || typeof window.NativeBridge.play !== 'function') {
      return false;
    }
    try {
      var headersJson = JSON.stringify(headers || {});
      var result = window.NativeBridge.play(String(url || ''), String(title || ''), headersJson);
      return result === true;
    } catch (e) {
      return false;
    }
  }

  function callNativePause() {
    if (!isRealNativeBridge() || typeof window.NativeBridge.pause !== 'function') {
      return;
    }
    try {
      window.NativeBridge.pause();
    } catch (e) {}
  }

  function callNativeSeek(sec) {
    if (!isRealNativeBridge() || typeof window.NativeBridge.seek !== 'function') {
      return;
    }
    try {
      window.NativeBridge.seek(Number(sec) || 0);
    } catch (e) {}
  }

  function callNativeDownload(url, filename, headers) {
    if (!isRealNativeBridge() || typeof window.NativeBridge.download !== 'function') {
      return false;
    }
    try {
      var headersJson = JSON.stringify(headers || {});
      var result = window.NativeBridge.download(String(url || ''), String(filename || ''), headersJson);
      return result !== false;
    } catch (e) {
      return false;
    }
  }

  function callNativeFullscreen(enabled) {
    if (!isRealNativeBridge() || typeof window.NativeBridge.setFullscreen !== 'function') {
      return;
    }
    try {
      window.NativeBridge.setFullscreen(!!enabled);
    } catch (e) {}
  }

  function callNativeBrightness(value) {
    if (!isRealNativeBridge() || typeof window.NativeBridge.setBrightness !== 'function') {
      return;
    }
    try {
      window.NativeBridge.setBrightness(Number(value));
    } catch (e) {}
  }

  function callNativeKeepScreenOn(enabled) {
    if (!isRealNativeBridge() || typeof window.NativeBridge.setKeepScreenOn !== 'function') {
      return;
    }
    try {
      window.NativeBridge.setKeepScreenOn(!!enabled);
    } catch (e) {}
  }

  function notifyBridgeProgress(sec) {
    if (isRealNativeBridge() && typeof window.NativeBridge.onProgress === 'function') {
      try {
        window.NativeBridge.onProgress(Number(sec) || 0);
      } catch (e) {}
    }
  }

  function notifyBridgeEnded() {
    if (isRealNativeBridge() && typeof window.NativeBridge.onEnded === 'function') {
      try {
        window.NativeBridge.onEnded();
      } catch (e) {}
    }
  }

  function updateBridgeStatusUI() {
    var banner = el('bridge-status-banner');
    var text = el('bridge-status-text');
    var mini = el('player-bridge-pill');
    if (isRealNativeBridge()) {
      if (banner) {
        banner.className = 'bridge-status-banner native-ok';
      }
      if (text) {
        text.textContent = '已连接原生桥接 window.NativeBridge · 下载将交由 App 原生调度';
      }
      if (mini) {
        mini.textContent = 'NativeBridge 已连接';
      }
    } else {
      if (banner) {
        banner.className = 'bridge-status-banner web-fallback';
      }
      if (text) {
        text.textContent = '未检测到原生桥接，当前为网页降级模式 · 建议使用 App 内下载';
      }
      if (mini) {
        mini.textContent = 'WebView 网页播放';
      }
    }
  }

  /* ==================== 带 8 秒超时的网络请求封装 ==================== */
  function fetchJsonWithTimeout(url, headers, timeoutMs) {
    var limit = timeoutMs || REQUEST_TIMEOUT_MS;
    var safeUrl = sanitizeUrl(url);
    if (!safeUrl) {
      return Promise.reject(new Error('无效的 URL'));
    }

    return new Promise(function (resolve, reject) {
      var settled = false;
      var controller = null;
      var timer = null;

      function finishError(err) {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        reject(err || new Error('请求失败'));
      }

      function finishSuccess(data) {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        resolve(data);
      }

      try {
        if (typeof window.AbortController === 'function') {
          controller = new window.AbortController();
        }
      } catch (e) {
        controller = null;
      }

      timer = window.setTimeout(function () {
        if (controller && typeof controller.abort === 'function') {
          try { controller.abort(); } catch (e) {}
        }
        finishError(new Error('请求超时 (8s)'));
      }, limit);

      try {
        var opts = {
          method: 'GET',
          headers: headers && typeof headers === 'object' ? headers : {}
        };
        if (controller) {
          opts.signal = controller.signal;
        }
        window.fetch(safeUrl, opts)
          .then(function (resp) {
            if (!resp || !resp.ok) {
              throw new Error('HTTP ' + (resp ? resp.status : 'ERROR'));
            }
            return resp.text();
          })
          .then(function (rawText) {
            try {
              var parsed = JSON.parse(rawText);
              finishSuccess(parsed);
            } catch (parseErr) {
              finishError(new Error('JSON 解析失败'));
            }
          })
          .catch(function (err) {
            var msg = err && err.message ? err.message : '网络失败';
            if (err && err.name === 'AbortError') {
              msg = '请求超时 (8s)';
            }
            finishError(new Error(msg));
          });
      } catch (syncErr) {
        finishError(syncErr);
      }
    });
  }

  /* ES6 兼容的并发 allSettled 实现（不依赖 ES2020 Promise.allSettled） */
  function allSettledCompat(promises) {
    return new Promise(function (resolve) {
      if (!promises || promises.length === 0) {
        resolve([]);
        return;
      }
      var results = new Array(promises.length);
      var remaining = promises.length;
      for (var i = 0; i < promises.length; i++) {
        (function (index) {
          Promise.resolve(promises[index])
            .then(function (val) {
              results[index] = { status: 'fulfilled', value: val };
              remaining -= 1;
              if (remaining === 0) {
                resolve(results);
              }
            })
            .catch(function (err) {
              results[index] = { status: 'rejected', reason: err };
              remaining -= 1;
              if (remaining === 0) {
                resolve(results);
              }
            });
        })(i);
      }
    });
  }

  /* ==================== 标题相似度计算 ==================== */
  function normalizeTitle(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[\s\-_:：·•.,，。!?！？()（）\[\]【】]/g, '');
  }

  function makeBigrams(text) {
    var map = {};
    if (text.length < 2) {
      map[text] = 1;
      return map;
    }
    for (var i = 0; i < text.length - 1; i++) {
      var bg = text.slice(i, i + 2);
      map[bg] = (map[bg] || 0) + 1;
    }
    return map;
  }

  function computeTitleSimilarity(query, title) {
    var q = normalizeTitle(query);
    var t = normalizeTitle(title);
    if (!q || !t) {
      return 0;
    }
    if (q === t) {
      return 100;
    }
    var score = 0;
    if (t.indexOf(q) === 0) {
      score = 88;
    } else if (t.indexOf(q) >= 0) {
      score = 72 + Math.round((q.length / t.length) * 14);
    }

    var bgQ = makeBigrams(q);
    var bgT = makeBigrams(t);
    var totalQ = 0;
    var totalT = 0;
    var inter = 0;
    var key;
    for (key in bgQ) {
      if (Object.prototype.hasOwnProperty.call(bgQ, key)) {
        totalQ += bgQ[key];
      }
    }
    for (key in bgT) {
      if (Object.prototype.hasOwnProperty.call(bgT, key)) {
        totalT += bgT[key];
      }
    }
    for (key in bgQ) {
      if (Object.prototype.hasOwnProperty.call(bgQ, key) && bgT[key]) {
        inter += Math.min(bgQ[key], bgT[key]);
      }
    }
    var dice = totalQ + totalT > 0 ? Math.round((2 * inter / (totalQ + totalT)) * 100) : 0;
    return Math.max(score, dice);
  }

  /* ==================== 虚拟滚动组件 VirtualScroller ==================== */
  function VirtualScroller(opts) {
    this.container = opts.container;
    this.inner = opts.inner;
    this.rowHeight = opts.rowHeight || 120;
    this.gap = opts.gap || 10;
    this.overscan = opts.overscan || 4;
    this.getColumns = opts.getColumns || function () { return 1; };
    this.renderRow = opts.renderRow;
    this.items = [];
    this.rafId = null;
    this.pool = {};
    var self = this;

    this.onScrollBound = function () {
      self.scheduleRender();
    };
    this.onResizeBound = function () {
      self.clearPool();
      self.scheduleRender();
    };

    if (this.container) {
      this.container.addEventListener('scroll', this.onScrollBound, { passive: true });
    }
    window.addEventListener('resize', this.onResizeBound, { passive: true });
  }

  VirtualScroller.prototype.setItems = function (items) {
    this.items = Array.isArray(items) ? items : [];
    this.clearPool();
    this.renderNow();
  };

  VirtualScroller.prototype.clearPool = function () {
    this.pool = {};
    if (this.inner) {
      this.inner.innerHTML = '';
    }
  };

  VirtualScroller.prototype.refresh = function () {
    this.clearPool();
    this.renderNow();
  };

  VirtualScroller.prototype.scheduleRender = function () {
    if (this.rafId !== null) {
      return;
    }
    var self = this;
    this.rafId = window.requestAnimationFrame(function () {
      self.rafId = null;
      self.renderNow();
    });
  };

  VirtualScroller.prototype.renderNow = function () {
    if (!this.container || !this.inner) {
      return;
    }
    var total = this.items.length;
    if (total === 0) {
      this.inner.style.height = '0px';
      this.clearPool();
      return;
    }

    var width = this.container.clientWidth || 320;
    var cols = Math.max(1, this.getColumns(width));
    var totalRows = Math.ceil(total / cols);
    var stride = this.rowHeight + this.gap;
    var totalHeight = totalRows * stride - this.gap;
    if (totalHeight < 0) {
      totalHeight = 0;
    }
    this.inner.style.height = totalHeight + 'px';

    var scrollTop = this.container.scrollTop || 0;
    var viewHeight = this.container.clientHeight || 500;
    var startRow = Math.max(0, Math.floor(scrollTop / stride) - this.overscan);
    var endRow = Math.min(totalRows - 1, Math.ceil((scrollTop + viewHeight) / stride) + this.overscan);

    var nextActive = {};
    var r;
    for (r = startRow; r <= endRow; r++) {
      nextActive[r] = true;
      if (!this.pool[r]) {
        var rowEl = document.createElement('div');
        rowEl.className = 'vscroll-row';
        rowEl.style.transform = 'translateY(' + (r * stride) + 'px)';
        rowEl.style.height = this.rowHeight + 'px';
        var startIdx = r * cols;
        var slice = this.items.slice(startIdx, startIdx + cols);
        this.renderRow(rowEl, slice, startIdx, cols);
        this.inner.appendChild(rowEl);
        this.pool[r] = rowEl;
      }
    }

    var existingKey;
    for (existingKey in this.pool) {
      if (Object.prototype.hasOwnProperty.call(this.pool, existingKey) && !nextActive[existingKey]) {
        var deadEl = this.pool[existingKey];
        if (deadEl && deadEl.parentNode) {
          deadEl.parentNode.removeChild(deadEl);
        }
        delete this.pool[existingKey];
      }
    }
  };

  var searchScroller;
  var followingScroller;
  var episodeScroller;
  var downloadsScroller;

  /* ==================== 进度与追番助手 ==================== */
  function getAnimeKey(anime) {
    if (!anime) {
      return '';
    }
    return String(anime.sourceId || 'direct') + '::' + String(anime.id || anime.title || 'unknown');
  }

  function getEpKey(animeKey, ep, index) {
    var epToken = ep && (ep.id !== undefined ? ep.id : ep.ep !== undefined ? ep.ep : ep.title);
    if (epToken === undefined || epToken === null || epToken === '') {
      epToken = index;
    }
    return String(animeKey || 'direct') + '::ep::' + String(epToken);
  }

  function getEpProgress(epKey) {
    return state.progressMap[epKey] || null;
  }

  function saveEpProgress(epKey, animeKey, epIndex, sec, duration, completed) {
    var safeSec = Math.max(0, Number(sec) || 0);
    var safeDur = Math.max(0, Number(duration) || 0);
    var done = !!completed;
    if (!done && safeDur > 30 && safeSec / safeDur >= 0.92) {
      done = true;
    }
    state.progressMap[epKey] = {
      sec: safeSec,
      duration: safeDur,
      completed: done,
      updatedAt: Date.now()
    };
    if (animeKey) {
      state.progressMap['__last__' + animeKey] = {
        epIndex: epIndex,
        epKey: epKey,
        sec: safeSec,
        duration: safeDur,
        updatedAt: Date.now()
      };
    }
    saveStorage(STORAGE_KEYS.PROGRESS, state.progressMap);
  }

  function countWatchedEpisodes(animeKey, episodes) {
    var watched = 0;
    for (var i = 0; i < episodes.length; i++) {
      var k = getEpKey(animeKey, episodes[i], i);
      var p = getEpProgress(k);
      if (p && (p.completed || p.sec > 15)) {
        watched += 1;
      }
    }
    return watched;
  }

  function isAnimeFollowed(animeKey) {
    for (var i = 0; i < state.following.length; i++) {
      if (state.following[i].animeKey === animeKey) {
        return true;
      }
    }
    return false;
  }

  function toggleFollowCurrentAnime() {
    var anime = state.currentAnime;
    if (!anime) {
      return;
    }
    var key = getAnimeKey(anime);
    var foundIdx = -1;
    for (var i = 0; i < state.following.length; i++) {
      if (state.following[i].animeKey === key) {
        foundIdx = i;
        break;
      }
    }
    if (foundIdx >= 0) {
      state.following.splice(foundIdx, 1);
      showToast('已取消追番');
    } else {
      state.following.unshift({
        animeKey: key,
        id: anime.id,
        title: anime.title,
        cover: anime.cover || '',
        year: anime.year || '',
        status: anime.status || '',
        summary: anime.description || anime.summary || '',
        sourceId: anime.sourceId || '',
        sourceName: anime.sourceName || '自定义源',
        detailUrl: anime.detailUrl || '',
        episodeCount: state.currentEpisodes.length,
        followedAt: Date.now()
      });
      showToast('已加入我的追番', 'success');
    }
    saveStorage(STORAGE_KEYS.FOLLOWING, state.following);
    updateDetailFollowButtons();
    renderFollowing();
  }

  /* ==================== 源管理 ==================== */
  function getEnabledSources() {
    var list = [];
    for (var i = 0; i < state.sources.length; i++) {
      if (state.sources[i].enabled) {
        list.push(state.sources[i]);
      }
    }
    return list;
  }

  function getSourceById(sourceId) {
    for (var i = 0; i < state.sources.length; i++) {
      if (state.sources[i].id === sourceId) {
        return state.sources[i];
      }
    }
    return null;
  }

  function updateSourceBadge() {
    var count = getEnabledSources().length;
    var badge = el('enabled-source-badge');
    if (badge) {
      badge.textContent = String(count);
    }
    var chip = el('search-status-chip');
    var chipText = el('search-status-text');
    if (chipText && !state.lastQuery) {
      chipText.textContent = count > 0 ? ('已启用 ' + count + ' 个源') : '未启用任何源';
    }
    if (chip) {
      if (count === 0) {
        chip.classList.add('warn');
      } else {
        chip.classList.remove('warn');
      }
    }
  }

  function renderSourcesList() {
    var listEl = el('sources-list');
    if (!listEl) {
      return;
    }
    if (state.sources.length === 0) {
      listEl.innerHTML = '<p class="hint-note">当前没有任何源，请点击「手动添加」或「批量导入 JSON」。</p>';
      return;
    }
    var html = '';
    for (var i = 0; i < state.sources.length; i++) {
      var s = state.sources[i];
      var typeClass = s.type === 'static' ? ' static' : '';
      var typeLabel = s.type === 'static' ? '静态规则' : 'JSON 接口';
      var exTag = s.isExample ? '<span class="source-example-tag">示例结构</span>' : '';
      html +=
        '<div class="source-card" data-source-id="' + escapeHtml(s.id) + '">' +
          '<div class="source-card-top">' +
            '<div class="source-card-info">' +
              '<div class="source-name-row">' +
                '<span class="source-name">' + escapeHtml(s.name) + '</span>' +
                '<span class="source-type-tag' + typeClass + '">' + typeLabel + '</span>' +
                exTag +
              '</div>' +
              '<div class="source-url">' + escapeHtml(s.apiUrl) + '</div>' +
            '</div>' +
            '<label class="toggle-switch" aria-label="启用或禁用 ' + escapeHtml(s.name) + '">' +
              '<input type="checkbox" class="js-source-toggle" data-id="' + escapeHtml(s.id) + '"' + (s.enabled ? ' checked' : '') + '>' +
              '<span class="toggle-slider"></span>' +
            '</label>' +
          '</div>' +
          '<div class="source-card-actions">' +
            '<button type="button" class="btn btn-secondary btn-sm js-source-edit" data-id="' + escapeHtml(s.id) + '">编辑</button>' +
            '<button type="button" class="btn btn-danger-soft btn-sm js-source-del" data-id="' + escapeHtml(s.id) + '">删除</button>' +
          '</div>' +
        '</div>';
    }
    listEl.innerHTML = html;

    var toggles = listEl.querySelectorAll('.js-source-toggle');
    for (var t = 0; t < toggles.length; t++) {
      toggles[t].addEventListener('change', function (evt) {
        var id = evt.currentTarget.getAttribute('data-id');
        var checked = evt.currentTarget.checked;
        var src = getSourceById(id);
        if (src) {
          src.enabled = checked;
          saveStorage(STORAGE_KEYS.SOURCES, state.sources);
          updateSourceBadge();
        }
      });
    }

    var edits = listEl.querySelectorAll('.js-source-edit');
    for (var eIdx = 0; eIdx < edits.length; eIdx++) {
      edits[eIdx].addEventListener('click', function (evt) {
        var id = evt.currentTarget.getAttribute('data-id');
        openSourceEditor(getSourceById(id));
      });
    }

    var dels = listEl.querySelectorAll('.js-source-del');
    for (var dIdx = 0; dIdx < dels.length; dIdx++) {
      dels[dIdx].addEventListener('click', function (evt) {
        var id = evt.currentTarget.getAttribute('data-id');
        state.sources = state.sources.filter(function (item) {
          return item.id !== id;
        });
        saveStorage(STORAGE_KEYS.SOURCES, state.sources);
        updateSourceBadge();
        renderSourcesList();
        showToast('已删除源');
      });
    }
  }

  function openSourceEditor(src) {
    var titleEl = el('source-editor-title');
    if (src) {
      titleEl.textContent = '编辑源';
      el('src-field-id').value = src.id;
      el('src-field-name').value = src.name || '';
      el('src-field-url').value = src.apiUrl || '';
      el('src-field-type').value = src.type === 'static' ? 'static' : 'json';
      el('src-field-map').value = src.fieldMap ? JSON.stringify(src.fieldMap, null, 2) : '';
      el('src-field-headers').value = src.headers ? JSON.stringify(src.headers, null, 2) : '';
      el('src-field-enabled').checked = !!src.enabled;
    } else {
      titleEl.textContent = '添加源';
      el('src-field-id').value = '';
      el('src-field-name').value = '';
      el('src-field-url').value = '';
      el('src-field-type').value = 'json';
      el('src-field-map').value = '';
      el('src-field-headers').value = '';
      el('src-field-enabled').checked = true;
    }
    el('source-editor-modal').classList.remove('hidden');
  }

  function handleSaveSource(evt) {
    evt.preventDefault();
    var id = el('src-field-id').value.trim();
    var name = el('src-field-name').value.trim();
    var apiUrl = el('src-field-url').value.trim();
    var type = el('src-field-type').value === 'static' ? 'static' : 'json';
    var enabled = el('src-field-enabled').checked;

    if (!name || !sanitizeUrl(apiUrl)) {
      showToast('请填写名称和合法的 http(s) 地址', 'error');
      return;
    }

    var fieldMap = {};
    var headers = {};
    try {
      fieldMap = parseJsonObject(el('src-field-map').value);
    } catch (err1) {
      showToast('字段映射 JSON 格式错误', 'error');
      return;
    }
    try {
      headers = parseJsonObject(el('src-field-headers').value);
    } catch (err2) {
      showToast('请求头 JSON 格式错误', 'error');
      return;
    }

    if (id) {
      var existing = getSourceById(id);
      if (existing) {
        existing.name = name;
        existing.apiUrl = apiUrl;
        existing.type = type;
        existing.enabled = enabled;
        existing.fieldMap = fieldMap;
        existing.headers = headers;
        existing.isExample = false;
      }
    } else {
      state.sources.push({
        id: generateId('src'),
        name: name,
        apiUrl: apiUrl,
        type: type,
        enabled: enabled,
        isExample: false,
        fieldMap: fieldMap,
        headers: headers
      });
    }

    saveStorage(STORAGE_KEYS.SOURCES, state.sources);
    el('source-editor-modal').classList.add('hidden');
    updateSourceBadge();
    renderSourcesList();
    showToast('源配置已保存', 'success');
  }

  function openBatchImportModal(mode) {
    state.importModalMode = mode || 'import';
    var titleEl = el('import-modal-title');
    var hintEl = el('import-modal-hint');
    var confirmBtn = el('confirm-import-json-btn');
    var textarea = el('import-json-textarea');
    var fillBtn = el('fill-example-json-btn');

    if (state.importModalMode === 'export') {
      titleEl.textContent = '导出源配置 JSON';
      hintEl.textContent = '复制下方 JSON 即可备份或导入到其他设备。';
      confirmBtn.textContent = '复制全部';
      fillBtn.classList.add('hidden');
      textarea.value = JSON.stringify(state.sources, null, 2);
    } else {
      titleEl.textContent = '批量导入源 JSON';
      hintEl.textContent = '支持粘贴 JSON 数组或单个源对象。重复 ID 会自动跳过。';
      confirmBtn.textContent = '确认导入';
      fillBtn.classList.remove('hidden');
      textarea.value = '';
    }
    el('import-modal').classList.remove('hidden');
  }

  function handleImportExportConfirm() {
    var textarea = el('import-json-textarea');
    if (state.importModalMode === 'export') {
      textarea.select();
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(textarea.value);
        } else {
          document.execCommand('copy');
        }
        showToast('已复制到剪贴板', 'success');
      } catch (e) {
        showToast('请长按文本框手动复制', 'warn');
      }
      return;
    }

    var raw = textarea.value.trim();
    if (!raw) {
      showToast('请先粘贴 JSON 内容', 'warn');
      return;
    }
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      showToast('JSON 语法解析失败，请检查格式', 'error');
      return;
    }
    var items = Array.isArray(parsed) ? parsed : [parsed];
    var added = 0;
    for (var i = 0; i < items.length; i++) {
      var obj = items[i];
      if (!obj || typeof obj !== 'object') {
        continue;
      }
      var name = String(obj.name || '').trim();
      var apiUrl = String(obj.apiUrl || obj.url || '').trim();
      if (!name || !sanitizeUrl(apiUrl)) {
        continue;
      }
      var id = obj.id ? String(obj.id) : generateId('src');
      if (getSourceById(id)) {
        continue;
      }
      state.sources.push({
        id: id,
        name: name,
        apiUrl: apiUrl,
        type: obj.type === 'static' ? 'static' : 'json',
        enabled: obj.enabled !== false,
        isExample: !!obj.isExample,
        headers: obj.headers && typeof obj.headers === 'object' ? obj.headers : {},
        fieldMap: obj.fieldMap && typeof obj.fieldMap === 'object' ? obj.fieldMap : {}
      });
      added += 1;
    }

    if (added > 0) {
      saveStorage(STORAGE_KEYS.SOURCES, state.sources);
      updateSourceBadge();
      renderSourcesList();
      el('import-modal').classList.add('hidden');
      showToast('成功导入 ' + added + ' 个源', 'success');
    } else {
      showToast('未导入任何有效新源（需含 name 与 apiUrl）', 'warn');
    }
  }

  /* ==================== 并发搜索与排序 ==================== */
  function buildSearchUrl(source, keyword) {
    var base = String(source.apiUrl || '').replace(/\/+$/, '');
    if (source.type === 'static') {
      return source.apiUrl;
    }
    var map = source.fieldMap || {};
    var path = map.searchPath || '/search?q={keyword}';
    var encoded = encodeURIComponent(keyword);
    if (path.indexOf('{keyword}') >= 0) {
      path = path.replace(/\{keyword\}/g, encoded);
    }
    if (/^https?:\/\//i.test(path)) {
      return path;
    }
    return base + (path.charAt(0) === '/' ? path : '/' + path);
  }

  function extractResultList(data, source) {
    if (Array.isArray(data)) {
      return data;
    }
    if (!data || typeof data !== 'object') {
      return [];
    }
    var listField = source.fieldMap && source.fieldMap.listField;
    if (listField) {
      var mapped = getNestedField(data, listField);
      if (Array.isArray(mapped)) {
        return mapped;
      }
    }
    if (Array.isArray(data.results)) {
      return data.results;
    }
    if (Array.isArray(data.data)) {
      return data.data;
    }
    if (Array.isArray(data.list)) {
      return data.list;
    }
    if (Array.isArray(data.items)) {
      return data.items;
    }
    return [];
  }

  function normalizeSearchItem(raw, source, query) {
    var title = String(raw.title || raw.name || '').trim();
    if (!title) {
      return null;
    }
    return {
      id: raw.id !== undefined ? String(raw.id) : title,
      title: title,
      cover: sanitizeUrl(raw.cover || raw.poster || raw.image || ''),
      year: raw.year ? String(raw.year) : '',
      status: raw.status ? String(raw.status) : '',
      summary: raw.summary || raw.description || '',
      detailUrl: sanitizeUrl(raw.detailUrl || ''),
      episodes: Array.isArray(raw.episodes) ? raw.episodes : null,
      sourceId: source.id,
      sourceName: source.name,
      score: computeTitleSimilarity(query, title)
    };
  }

  function pushSearchHistory(keyword) {
    var cleaned = String(keyword || '').trim();
    if (!cleaned) {
      return;
    }
    state.searchHistory = state.searchHistory.filter(function (k) {
      return k !== cleaned;
    });
    state.searchHistory.unshift(cleaned);
    if (state.searchHistory.length > 10) {
      state.searchHistory = state.searchHistory.slice(0, 10);
    }
    saveStorage(STORAGE_KEYS.HISTORY, state.searchHistory);
    renderSearchHistory();
  }

  function renderSearchHistory() {
    var box = el('search-history-box');
    var chips = el('search-history-chips');
    if (!box || !chips) {
      return;
    }
    if (state.searchHistory.length === 0) {
      box.classList.add('hidden');
      chips.innerHTML = '';
      return;
    }
    box.classList.remove('hidden');
    var html = '';
    for (var i = 0; i < state.searchHistory.length; i++) {
      var kw = state.searchHistory[i];
      html += '<button type="button" class="history-chip js-history-kw" data-kw="' + escapeHtml(kw) + '">' + escapeHtml(kw) + '</button>';
    }
    chips.innerHTML = html;
    var nodes = chips.querySelectorAll('.js-history-kw');
    for (var n = 0; n < nodes.length; n++) {
      nodes[n].addEventListener('click', function (evt) {
        var kw = evt.currentTarget.getAttribute('data-kw');
        el('search-input').value = kw;
        el('search-clear-btn').classList.remove('hidden');
        performSearch(kw);
      });
    }
  }

  function performSearch(rawKeyword) {
    var keyword = String(rawKeyword || '').trim();
    if (!keyword) {
      showToast('请输入番剧名称', 'warn');
      return;
    }
    var enabledSources = getEnabledSources();
    if (enabledSources.length === 0) {
      showToast('请先在源管理中启用至少一个源', 'warn');
      el('sources-modal').classList.remove('hidden');
      renderSourcesList();
      return;
    }

    state.lastQuery = keyword;
    pushSearchHistory(keyword);

    el('search-empty-state').classList.add('hidden');
    el('search-loading-state').classList.remove('hidden');
    el('search-loading-text').textContent = '正在并发请求 ' + enabledSources.length + ' 个源（超时 8s）...';
    el('skipped-sources-bar').classList.add('hidden');

    var tasks = enabledSources.map(function (source) {
      var reqUrl = buildSearchUrl(source, keyword);
      return fetchJsonWithTimeout(reqUrl, source.headers, REQUEST_TIMEOUT_MS)
        .then(function (data) {
          var rawList = extractResultList(data, source);
          var normalized = [];
          for (var i = 0; i < rawList.length; i++) {
            var item = normalizeSearchItem(rawList[i], source, keyword);
            if (!item) {
              continue;
            }
            if (source.type === 'static' && item.score < 20) {
              continue;
            }
            normalized.push(item);
          }
          return { source: source, items: normalized };
        })
        .catch(function (err) {
          throw { sourceName: source.name, reason: err && err.message ? err.message : '失败' };
        });
    });

    allSettledCompat(tasks).then(function (settled) {
      var merged = [];
      var skipped = [];
      for (var i = 0; i < settled.length; i++) {
        var r = settled[i];
        if (r.status === 'fulfilled' && r.value) {
          merged = merged.concat(r.value.items);
        } else {
          var info = r.reason || {};
          skipped.push((info.sourceName || '未知源') + '（' + (info.reason || '异常') + '）');
        }
      }

      /* 按标题相似度降序排序 */
      merged.sort(function (a, b) {
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        return a.title.localeCompare(b.title);
      });

      state.searchResults = merged;
      state.skippedSources = skipped;

      el('search-loading-state').classList.add('hidden');
      renderSearchResults();
    });
  }

  function renderSearchResults() {
    var skippedBar = el('skipped-sources-bar');
    var skippedText = el('skipped-sources-text');
    var statusText = el('search-status-text');
    var emptyState = el('search-empty-state');

    if (state.skippedSources.length > 0) {
      skippedBar.classList.remove('hidden');
      skippedText.textContent = '已静默跳过 ' + state.skippedSources.length + ' 个失败源：' + state.skippedSources.join('、');
    } else {
      skippedBar.classList.add('hidden');
    }

    if (statusText) {
      if (state.lastQuery) {
        statusText.textContent = '共找到 ' + state.searchResults.length + ' 条结果';
      } else {
        updateSourceBadge();
      }
    }

    if (state.searchResults.length === 0) {
      searchScroller.setItems([]);
      emptyState.classList.remove('hidden');
      if (state.lastQuery) {
        el('search-empty-title').textContent = '未检索到匹配番剧';
        el('search-empty-desc').textContent = state.skippedSources.length > 0
          ? '所有启用的源均未返回结果或已超时。请检查源地址是否为可访问的 JSON 接口，或点击右上角「源管理」更换配置。'
          : '换个关键词试试，或添加更多番剧源。';
      }
      return;
    }

    emptyState.classList.add('hidden');
    searchScroller.setItems(state.searchResults);
  }

  /* ==================== 详情页与虚拟滚动剧集网格 ==================== */
  function normalizeEpisodes(rawList, playField) {
    if (!Array.isArray(rawList)) {
      return [];
    }
    var out = [];
    for (var i = 0; i < rawList.length; i++) {
      var ep = rawList[i];
      if (!ep || typeof ep !== 'object') {
        continue;
      }
      var playUrl = '';
      if (playField && ep[playField]) {
        playUrl = ep[playField];
      } else {
        playUrl = ep.playUrl || ep.url || ep.src || ep.streamUrl || '';
      }
      out.push({
        id: ep.id !== undefined ? ep.id : (ep.ep !== undefined ? ep.ep : i + 1),
        ep: ep.ep !== undefined ? ep.ep : i + 1,
        title: ep.title ? String(ep.title) : ('第 ' + (ep.ep !== undefined ? ep.ep : i + 1) + ' 话'),
        playUrl: sanitizeUrl(playUrl),
        headers: ep.headers && typeof ep.headers === 'object' ? ep.headers : {}
      });
    }
    return out;
  }

  function openDetailPage(anime) {
    state.currentAnime = cloneSimple(anime);
    state.currentEpisodes = Array.isArray(anime.episodes) ? normalizeEpisodes(anime.episodes) : [];
    state.episodeSortAsc = true;

    el('detail-header-title').textContent = anime.title || '番剧详情';
    el('detail-title').textContent = anime.title || '--';
    setHtmlCover(el('detail-cover-img'), el('detail-cover-fallback'), anime.cover, anime.title);

    var tagsHtml = '';
    if (anime.sourceName) {
      tagsHtml += '<span class="meta-tag source-tag">' + escapeHtml(anime.sourceName) + '</span>';
    }
    if (anime.year) {
      tagsHtml += '<span class="meta-tag">' + escapeHtml(anime.year) + '</span>';
    }
    if (anime.status) {
      tagsHtml += '<span class="meta-tag">' + escapeHtml(anime.status) + '</span>';
    }
    el('detail-tags').innerHTML = tagsHtml;

    var synText = anime.description || anime.summary || '暂无简介';
    var synEl = el('detail-synopsis');
    synEl.textContent = synText;
    synEl.classList.add('collapsed');
    var synToggle = el('detail-synopsis-toggle');
    if (synText.length > 60) {
      synToggle.classList.remove('hidden');
      synToggle.textContent = '展开全部';
    } else {
      synToggle.classList.add('hidden');
    }

    el('detail-error').classList.add('hidden');
    updateDetailFollowButtons();
    renderDetailEpisodes();
    el('detail-page').classList.remove('hidden');

    /* 如果已有静态剧集则直接渲染，否则向源请求详情 */
    if (state.currentEpisodes.length > 0 && !anime.detailUrl) {
      return;
    }

    var source = getSourceById(anime.sourceId);
    var detailUrl = anime.detailUrl || '';
    if (!detailUrl && source && source.type === 'json') {
      var base = String(source.apiUrl || '').replace(/\/+$/, '');
      var path = (source.fieldMap && source.fieldMap.detailPath) || '/detail/{id}';
      path = path.replace(/\{id\}/g, encodeURIComponent(anime.id));
      detailUrl = /^https?:\/\//i.test(path) ? path : base + (path.charAt(0) === '/' ? path : '/' + path);
    }
    if (!detailUrl) {
      return;
    }

    el('detail-loading').classList.remove('hidden');
    fetchJsonWithTimeout(detailUrl, source ? source.headers : {}, REQUEST_TIMEOUT_MS)
      .then(function (data) {
        el('detail-loading').classList.add('hidden');
        if (!state.currentAnime || getAnimeKey(state.currentAnime) !== getAnimeKey(anime)) {
          return;
        }
        var d = (data && data.data && !Array.isArray(data.data) && typeof data.data === 'object') ? data.data : data;
        if (d.description || d.summary) {
          synEl.textContent = d.description || d.summary;
          state.currentAnime.description = synEl.textContent;
          if (synEl.textContent.length > 60) {
            synToggle.classList.remove('hidden');
          }
        }
        if (d.cover) {
          state.currentAnime.cover = d.cover;
          setHtmlCover(el('detail-cover-img'), el('detail-cover-fallback'), d.cover, state.currentAnime.title);
        }
        var epField = source && source.fieldMap && source.fieldMap.episodesField;
        var playField = source && source.fieldMap && source.fieldMap.playField;
        var rawEps = (epField && getNestedField(d, epField)) || d.episodes || d.list || [];
        state.currentEpisodes = normalizeEpisodes(rawEps, playField);
        renderDetailEpisodes();
      })
      .catch(function (err) {
        el('detail-loading').classList.add('hidden');
        if (state.currentEpisodes.length === 0) {
          el('detail-error').classList.remove('hidden');
          el('detail-error').textContent = '详情加载失败：' + (err && err.message ? err.message : '网络异常');
        }
      });
  }

  function updateDetailFollowButtons() {
    var anime = state.currentAnime;
    if (!anime) {
      return;
    }
    var followed = isAnimeFollowed(getAnimeKey(anime));
    el('detail-follow-btn').textContent = followed ? '已追番' : '追番';
    var svg = el('detail-follow-svg');
    if (svg) {
      svg.setAttribute('fill', followed ? 'currentColor' : 'none');
      svg.style.color = followed ? '#FF5C4D' : '';
    }
  }

  function getOrderedEpisodes() {
    var list = state.currentEpisodes.slice();
    if (!state.episodeSortAsc) {
      list.reverse();
    }
    return list;
  }

  function renderDetailEpisodes() {
    var anime = state.currentAnime;
    if (!anime) {
      return;
    }
    var animeKey = getAnimeKey(anime);
    var total = state.currentEpisodes.length;
    var watched = countWatchedEpisodes(animeKey, state.currentEpisodes);
    el('detail-episode-count').textContent = total + ' 集';
    el('detail-progress-summary').textContent = '已观看 ' + watched + ' / ' + total + ' 集';

    var last = state.progressMap['__last__' + animeKey];
    var continueBtn = el('detail-continue-btn');
    if (total === 0) {
      continueBtn.textContent = '暂无剧集';
      continueBtn.disabled = true;
    } else if (last && state.currentEpisodes[last.epIndex]) {
      continueBtn.disabled = false;
      continueBtn.textContent = '续播第 ' + (last.epIndex + 1) + ' 集';
    } else {
      continueBtn.disabled = false;
      continueBtn.textContent = '开始观看';
    }

    el('detail-sort-label').textContent = state.episodeSortAsc ? '正序' : '倒序';
    episodeScroller.setItems(getOrderedEpisodes());
  }

  function handleEpisodeClick(ep) {
    if (!ep) {
      return;
    }
    var anime = state.currentAnime;
    var realIndex = -1;
    for (var i = 0; i < state.currentEpisodes.length; i++) {
      if (state.currentEpisodes[i] === ep) {
        realIndex = i;
        break;
      }
    }
    if (realIndex < 0) {
      realIndex = 0;
    }

    if (!ep.playUrl) {
      showToast('该剧集未提供播放地址 playUrl', 'warn');
      return;
    }

    if (state.episodeActionMode === 'download') {
      var fn = safeFilename((anime ? anime.title + '_' : '') + ep.title, ep.playUrl);
      enqueueDownload(ep.playUrl, fn, ep.headers || {}, anime ? anime.title : '', ep.title);
      return;
    }

    openPlayer({
      animeKey: anime ? getAnimeKey(anime) : 'direct',
      animeTitle: anime ? anime.title : '直链视频',
      episodes: state.currentEpisodes,
      epIndex: realIndex
    });
  }

  /* ==================== 我的追番渲染 ==================== */
  function renderFollowing() {
    el('following-count-label').textContent = state.following.length + ' 部';
    if (state.following.length === 0) {
      followingScroller.setItems([]);
      el('following-empty-state').classList.remove('hidden');
      return;
    }
    el('following-empty-state').classList.add('hidden');
    followingScroller.setItems(state.following);
  }

  /* ==================== 播放器（hls.js + 降级 + 手势 + 续播） ==================== */
  function destroyHls() {
    if (state.hlsInstance) {
      try {
        state.hlsInstance.destroy();
      } catch (e) {}
      state.hlsInstance = null;
    }
  }

  function openPlayer(opts) {
    state.playerOpen = true;
    state.playerAnimeKey = opts.animeKey || 'direct';
    state.playerEpisodes = Array.isArray(opts.episodes) ? opts.episodes : [];
    state.playerEpIndex = opts.epIndex >= 0 ? opts.epIndex : 0;

    var ep = state.playerEpisodes[state.playerEpIndex];
    if (!ep || !ep.playUrl) {
      showToast('播放地址为空', 'error');
      return;
    }

    state.playerCurrentUrl = ep.playUrl;
    state.playerCurrentHeaders = ep.headers || {};
    state.playerCurrentTitle = (opts.animeTitle ? opts.animeTitle + ' · ' : '') + ep.title;

    el('player-title').textContent = state.playerCurrentTitle;
    el('player-info-ep').textContent = ep.title;
    el('player-error-box').classList.add('hidden');
    el('resume-banner').classList.add('hidden');
    el('player-overlay').classList.remove('hidden');
    el('player-stage').classList.remove('controls-hidden');

    renderPlayerEpisodeStrip();
    callNativeKeepScreenOn(true);

    /* 优先询问原生桥接层是否接管播放 */
    var handledByNative = callNativePlay(state.playerCurrentUrl, state.playerCurrentTitle, state.playerCurrentHeaders);
    if (handledByNative) {
      state.playerUsingNative = true;
      el('player-engine-tag').textContent = 'NATIVE';
      el('player-info-sub').textContent = '由原生播放器接管渲染 · 进度自动同步';
      showToast('已切换至原生播放器');
      return;
    }

    state.playerUsingNative = false;
    loadVideoInWebView(ep);
    scheduleControlsHide();
  }

  function loadVideoInWebView(ep) {
    var video = el('video-element');
    var url = ep.playUrl;
    destroyHls();
    el('player-buffering').classList.remove('hidden');
    el('player-error-box').classList.add('hidden');

    var isHls = /\.m3u8(\?|$)/i.test(url);
    var canUseHlsJs = isHls && window.Hls && typeof window.Hls.isSupported === 'function' && window.Hls.isSupported();

    if (canUseHlsJs) {
      el('player-engine-tag').textContent = 'HLS.JS';
      el('player-info-sub').textContent = 'hls.js 自适应流 · 手势已启用';
      try {
        var hls = new window.Hls({
          enableWorker: true,
          lowLatencyMode: false,
          maxBufferLength: 30
        });
        state.hlsInstance = hls;
        hls.on(window.Hls.Events.ERROR, function (evt, data) {
          if (data && data.fatal) {
            if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
              try { hls.recoverMediaError(); } catch (e) {}
            } else {
              /* 致命网络错误时尝试降级到原生 <video> src */
              destroyHls();
              fallbackNativeVideoSrc(video, url);
            }
          }
        });
        hls.on(window.Hls.Events.MANIFEST_PARSED, function () {
          applyAutoResume(video);
          safePlayVideo(video);
        });
        hls.loadSource(url);
        hls.attachMedia(video);
        return;
      } catch (e) {
        destroyHls();
      }
    }

    /* 本地降级：hls.js 加载失败或为 MP4/原生 HLS 时直接赋 src */
    fallbackNativeVideoSrc(video, url);
  }

  function fallbackNativeVideoSrc(video, url) {
    var isHls = /\.m3u8(\?|$)/i.test(url);
    el('player-engine-tag').textContent = isHls ? 'NATIVE HLS' : 'HTML5';
    el('player-info-sub').textContent = isHls
      ? 'hls.js 未就绪，已自动降级为原生 <video> 播放'
      : '直链视频播放 · 进度自动保存';
    video.src = url;
    video.load();
    applyAutoResume(video);
    safePlayVideo(video);
  }

  function safePlayVideo(video) {
    try {
      var p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch(function () {
          updatePlayIcon(false);
        });
      }
    } catch (e) {}
  }

  function applyAutoResume(video) {
    var ep = state.playerEpisodes[state.playerEpIndex];
    if (!ep) {
      return;
    }
    var epKey = getEpKey(state.playerAnimeKey, ep, state.playerEpIndex);
    var saved = getEpProgress(epKey);
    if (!saved || saved.sec < 5) {
      return;
    }
    if (saved.duration > 0 && saved.sec / saved.duration >= 0.95) {
      return;
    }

    var applySeek = function () {
      if (!state.playerOpen) {
        return;
      }
      try {
        video.currentTime = saved.sec;
      } catch (e) {}
      showResumeBanner(saved.sec);
    };

    if (video.readyState >= 1) {
      applySeek();
    } else {
      var onMeta = function () {
        video.removeEventListener('loadedmetadata', onMeta);
        applySeek();
      };
      video.addEventListener('loadedmetadata', onMeta);
    }
  }

  function showResumeBanner(sec) {
    var banner = el('resume-banner');
    el('resume-banner-text').textContent = '已从 ' + formatTime(sec) + ' 自动续播';
    banner.classList.remove('hidden');
    if (state.resumeBannerTimer) {
      clearTimeout(state.resumeBannerTimer);
    }
    state.resumeBannerTimer = window.setTimeout(function () {
      banner.classList.add('hidden');
    }, 5500);
  }

  function closePlayer() {
    persistCurrentPlayerProgress(true);
    var video = el('video-element');
    if (state.playerUsingNative) {
      callNativePause();
    }
    destroyHls();
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch (e) {}
    if (state.playerIsFullscreen) {
      toggleFullscreen(false);
    }
    callNativeKeepScreenOn(false);
    state.playerOpen = false;
    state.playerUsingNative = false;
    el('player-overlay').classList.add('hidden');
    el('resume-banner').classList.add('hidden');
    if (state.currentAnime) {
      renderDetailEpisodes();
    }
  }

  function persistCurrentPlayerProgress(force) {
    if (!state.playerOpen || state.playerEpIndex < 0) {
      return;
    }
    var now = Date.now();
    if (!force && now - state.playerLastSaveTs < 2800) {
      return;
    }
    var ep = state.playerEpisodes[state.playerEpIndex];
    if (!ep) {
      return;
    }
    var video = el('video-element');
    var sec = Number(video.currentTime) || 0;
    var dur = Number(video.duration) || 0;
    if (sec <= 0 && !force) {
      return;
    }
    state.playerLastSaveTs = now;
    var epKey = getEpKey(state.playerAnimeKey, ep, state.playerEpIndex);
    saveEpProgress(epKey, state.playerAnimeKey, state.playerEpIndex, sec, dur, false);
  }

  function handleBridgeProgress(sec) {
    var s = Number(sec) || 0;
    var ep = state.playerEpisodes[state.playerEpIndex];
    if (ep) {
      var epKey = getEpKey(state.playerAnimeKey, ep, state.playerEpIndex);
      var prev = getEpProgress(epKey);
      var dur = prev ? prev.duration : 0;
      saveEpProgress(epKey, state.playerAnimeKey, state.playerEpIndex, s, dur, false);
    }
    el('player-current-time').textContent = formatTime(s);
  }

  function handleBridgeEnded() {
    var ep = state.playerEpisodes[state.playerEpIndex];
    if (ep) {
      var epKey = getEpKey(state.playerAnimeKey, ep, state.playerEpIndex);
      var prev = getEpProgress(epKey);
      saveEpProgress(epKey, state.playerAnimeKey, state.playerEpIndex, prev ? prev.duration : 0, prev ? prev.duration : 0, true);
    }
    if (state.playerEpIndex < state.playerEpisodes.length - 1) {
      showToast('本集已播完，即将播放下一集', 'success');
      switchPlayerEpisode(state.playerEpIndex + 1);
    } else {
      showToast('已是最后一集');
      updatePlayIcon(false);
    }
  }

  function switchPlayerEpisode(newIdx) {
    if (newIdx < 0 || newIdx >= state.playerEpisodes.length) {
      showToast(newIdx < 0 ? '已是第一集' : '已是最后一集');
      return;
    }
    persistCurrentPlayerProgress(true);
    state.playerEpIndex = newIdx;
    var ep = state.playerEpisodes[newIdx];
    var animeTitle = state.currentAnime ? state.currentAnime.title : '';
    openPlayer({
      animeKey: state.playerAnimeKey,
      animeTitle: animeTitle,
      episodes: state.playerEpisodes,
      epIndex: newIdx
    });
  }

  function renderPlayerEpisodeStrip() {
    var wrap = el('player-ep-strip-wrap');
    var strip = el('player-ep-strip');
    if (state.playerEpisodes.length <= 1) {
      wrap.classList.add('hidden');
      strip.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    var limit = Math.min(state.playerEpisodes.length, 60);
    var start = Math.max(0, state.playerEpIndex - 10);
    var end = Math.min(state.playerEpisodes.length, start + limit);
    var html = '';
    for (var i = start; i < end; i++) {
      var ep = state.playerEpisodes[i];
      var cls = 'player-ep-pill' + (i === state.playerEpIndex ? ' active' : '');
      html += '<button type="button" class="' + cls + ' js-player-ep" data-idx="' + i + '">' + escapeHtml(ep.ep || (i + 1)) + '</button>';
    }
    strip.innerHTML = html;
    var btns = strip.querySelectorAll('.js-player-ep');
    for (var b = 0; b < btns.length; b++) {
      btns[b].addEventListener('click', function (evt) {
        var idx = parseInt(evt.currentTarget.getAttribute('data-idx'), 10);
        switchPlayerEpisode(idx);
      });
    }
  }

  function updatePlayIcon(playing) {
    var svg = el('player-play-svg');
    if (!svg) {
      return;
    }
    if (playing) {
      svg.innerHTML = '<rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect>';
    } else {
      svg.innerHTML = '<path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86a1 1 0 0 0-1.5.86z"></path>';
    }
  }

  function togglePlayPause() {
    var video = el('video-element');
    if (state.playerUsingNative) {
      callNativePause();
      showPlayerHud('pause', '已通知原生播放器', null);
      return;
    }
    if (video.paused) {
      safePlayVideo(video);
      showPlayerHud('play', '继续播放', null);
    } else {
      video.pause();
      callNativePause();
      persistCurrentPlayerProgress(true);
      showPlayerHud('pause', '已暂停', null);
    }
    revealControls();
  }

  function toggleFullscreen(forceValue) {
    var overlay = el('player-overlay');
    var next = typeof forceValue === 'boolean' ? forceValue : !state.playerIsFullscreen;
    state.playerIsFullscreen = next;
    if (next) {
      overlay.classList.add('is-fullscreen');
      try {
        if (overlay.requestFullscreen) {
          overlay.requestFullscreen();
        } else if (overlay.webkitRequestFullscreen) {
          overlay.webkitRequestFullscreen();
        }
      } catch (e) {}
      callNativeFullscreen(true);
    } else {
      overlay.classList.remove('is-fullscreen');
      try {
        if (document.fullscreenElement && document.exitFullscreen) {
          document.exitFullscreen();
        } else if (document.webkitFullscreenElement && document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        }
      } catch (e) {}
      callNativeFullscreen(false);
    }
    showPlayerHud('fullscreen', next ? '已进入全屏' : '已退出全屏', null);
  }

  function showPlayerHud(iconType, text, percent) {
    var hud = el('player-hud');
    var iconEl = el('player-hud-icon');
    var textEl = el('player-hud-text');
    var bar = el('player-hud-bar');
    var fill = el('player-hud-bar-fill');

    var svg = '';
    if (iconType === 'play') {
      svg = '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86a1 1 0 0 0-1.5.86z"></path></svg>';
    } else if (iconType === 'pause') {
      svg = '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect></svg>';
    } else if (iconType === 'brightness') {
      svg = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"></circle><line x1="12" y1="2" x2="12" y2="5"></line><line x1="12" y1="19" x2="12" y2="22"></line><line x1="4.9" y1="4.9" x2="7.1" y2="7.1"></line><line x1="16.9" y1="16.9" x2="19.1" y2="19.1"></line><line x1="2" y1="12" x2="5" y2="12"></line><line x1="19" y1="12" x2="22" y2="12"></line></svg>';
    } else if (iconType === 'volume') {
      svg = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.5 8.5a5 5 0 0 1 0 7"></path></svg>';
    } else if (iconType === 'seek') {
      svg = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><polygon points="13 19 22 12 13 5 13 19"></polygon><polygon points="2 19 11 12 2 5 2 19"></polygon></svg>';
    } else {
      svg = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline></svg>';
    }
    iconEl.innerHTML = svg;
    textEl.textContent = text;
    if (percent !== null && percent !== undefined) {
      bar.classList.remove('hidden');
      fill.style.width = Math.max(0, Math.min(100, percent)) + '%';
    } else {
      bar.classList.add('hidden');
    }
    hud.classList.remove('hidden');

    if (state.hudHideTimer) {
      clearTimeout(state.hudHideTimer);
    }
    state.hudHideTimer = window.setTimeout(function () {
      hud.classList.add('hidden');
    }, 950);
  }

  function revealControls() {
    el('player-stage').classList.remove('controls-hidden');
    scheduleControlsHide();
  }

  function scheduleControlsHide() {
    if (state.controlsHideTimer) {
      clearTimeout(state.controlsHideTimer);
    }
    state.controlsHideTimer = window.setTimeout(function () {
      var video = el('video-element');
      if (state.playerOpen && video && !video.paused) {
        el('player-stage').classList.add('controls-hidden');
      }
    }, 3600);
  }

  /* 播放器触摸手势：单击暂停、双击全屏、左右滑进度、左侧上下滑亮度、右侧上下滑音量 */
  function bindPlayerGestures() {
    var layer = el('gesture-layer');
    var video = el('video-element');
    var brightnessMask = el('brightness-mask');

    var startX = 0;
    var startY = 0;
    var startTime = 0;
    var startBrightness = 1.0;
    var startVolume = 1.0;
    var mode = 'none'; /* 'none' | 'seek' | 'brightness' | 'volume' */
    var targetSeek = 0;
    var lastTapTs = 0;
    var singleTapTimer = null;

    layer.addEventListener('touchstart', function (evt) {
      if (!evt.touches || evt.touches.length !== 1) {
        return;
      }
      var touch = evt.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Number(video.currentTime) || 0;
      startBrightness = state.playerBrightness;
      startVolume = Number(video.volume);
      if (isNaN(startVolume)) {
        startVolume = 1.0;
      }
      targetSeek = startTime;
      mode = 'none';
    }, { passive: true });

    layer.addEventListener('touchmove', function (evt) {
      if (!evt.touches || evt.touches.length !== 1) {
        return;
      }
      var touch = evt.touches[0];
      var dx = touch.clientX - startX;
      var dy = touch.clientY - startY;
      var absX = Math.abs(dx);
      var absY = Math.abs(dy);

      if (mode === 'none') {
        if (absX < 10 && absY < 10) {
          return;
        }
        if (absX >= absY) {
          mode = 'seek';
        } else {
          var rect = layer.getBoundingClientRect();
          mode = (startX - rect.left) < rect.width / 2 ? 'brightness' : 'volume';
        }
      }

      evt.preventDefault();
      var rect2 = layer.getBoundingClientRect();

      if (mode === 'seek') {
        var dur = Number(video.duration) || 0;
        var deltaSec = (dx / Math.max(rect2.width, 1)) * 120;
        targetSeek = Math.max(0, dur > 0 ? Math.min(dur, startTime + deltaSec) : startTime + deltaSec);
        var sign = deltaSec >= 0 ? '+' : '';
        showPlayerHud(
          'seek',
          formatTime(targetSeek) + ' / ' + formatTime(dur) + ' (' + sign + Math.round(deltaSec) + 's)',
          dur > 0 ? (targetSeek / dur) * 100 : 0
        );
      } else if (mode === 'brightness') {
        var bDelta = -dy / Math.max(rect2.height * 0.85, 1);
        var nextB = Math.max(0.2, Math.min(1.0, startBrightness + bDelta));
        state.playerBrightness = nextB;
        brightnessMask.style.opacity = String((1.0 - nextB) * 0.78);
        callNativeBrightness(nextB);
        showPlayerHud('brightness', '亮度 ' + Math.round(nextB * 100) + '%', nextB * 100);
      } else if (mode === 'volume') {
        var vDelta = -dy / Math.max(rect2.height * 0.85, 1);
        var nextV = Math.max(0, Math.min(1, startVolume + vDelta));
        try {
          video.volume = nextV;
        } catch (e) {}
        showPlayerHud('volume', '音量 ' + Math.round(nextV * 100) + '%', nextV * 100);
      }
    }, { passive: false });

    function finishTouch() {
      if (mode === 'seek') {
        try {
          video.currentTime = targetSeek;
        } catch (e) {}
        callNativeSeek(targetSeek);
        persistCurrentPlayerProgress(true);
        mode = 'none';
        return;
      }
      if (mode === 'brightness' || mode === 'volume') {
        mode = 'none';
        return;
      }

      /* 识别单击 / 双击 */
      var now = Date.now();
      if (now - lastTapTs < 260) {
        if (singleTapTimer) {
          clearTimeout(singleTapTimer);
          singleTapTimer = null;
        }
        lastTapTs = 0;
        toggleFullscreen();
      } else {
        lastTapTs = now;
        singleTapTimer = window.setTimeout(function () {
          singleTapTimer = null;
          togglePlayPause();
        }, 240);
      }
    }

    layer.addEventListener('touchend', finishTouch, { passive: true });
    layer.addEventListener('touchcancel', function () {
      mode = 'none';
    }, { passive: true });

    /* 桌面浏览器鼠标单击/双击兼容 */
    layer.addEventListener('click', function () {
      if ('ontouchstart' in window && Date.now() - lastTapTs < 500) {
        return;
      }
      togglePlayPause();
    });
    layer.addEventListener('dblclick', function () {
      toggleFullscreen();
    });
  }

  /* ==================== 下载调度（通过 NativeBridge 或 <a> 降级） ==================== */
  function enqueueDownload(url, filename, headers, animeTitle, epTitle) {
    var safeUrl = sanitizeUrl(url);
    if (!safeUrl) {
      showToast('无效的下载地址', 'error');
      return;
    }
    var finalName = safeFilename(filename, safeUrl);
    var task = {
      id: generateId('dl'),
      url: safeUrl,
      filename: finalName,
      title: (animeTitle ? animeTitle + ' · ' : '') + (epTitle || finalName),
      headers: headers || {},
      status: 'queued', /* queued | downloading | completed | failed */
      progress: 0,
      error: '',
      viaNative: isRealNativeBridge(),
      createdAt: Date.now()
    };

    var dispatched = callNativeDownload(safeUrl, finalName, task.headers);
    if (dispatched) {
      task.viaNative = true;
      task.status = 'downloading';
      showToast('已提交给 App 原生下载器', 'success');
    } else {
      task.viaNative = false;
      task.status = 'queued';
      triggerWebDownloadFallback(safeUrl, finalName);
      showToast('建议使用 App 内下载', 'warn');
    }

    state.downloads.unshift(task);
    saveStorage(STORAGE_KEYS.DOWNLOADS, state.downloads);
    renderDownloads();
  }

  function triggerWebDownloadFallback(url, filename) {
    try {
      var a = document.createElement('a');
      a.href = url;
      a.download = filename || 'video';
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (e) {}
  }

  function handleNativeDownloadUpdate(idOrUrl, progress, status, errorMsg) {
    var changed = false;
    for (var i = 0; i < state.downloads.length; i++) {
      var d = state.downloads[i];
      if (d.id === idOrUrl || d.url === idOrUrl || d.filename === idOrUrl) {
        if (typeof progress === 'number' && !isNaN(progress)) {
          d.progress = Math.max(0, Math.min(100, Math.round(progress)));
        }
        if (status === 'queued' || status === 'downloading' || status === 'completed' || status === 'failed') {
          d.status = status;
        }
        if (d.status === 'completed') {
          d.progress = 100;
        }
        if (errorMsg) {
          d.error = String(errorMsg);
        }
        changed = true;
        break;
      }
    }
    if (changed) {
      saveStorage(STORAGE_KEYS.DOWNLOADS, state.downloads);
      renderDownloads();
    }
  }

  function getFilteredDownloads() {
    if (state.downloadFilter === 'all') {
      return state.downloads;
    }
    return state.downloads.filter(function (d) {
      if (state.downloadFilter === 'active') {
        return d.status === 'queued' || d.status === 'downloading';
      }
      return d.status === state.downloadFilter;
    });
  }

  function updateDownloadNavBadge() {
    var activeCount = 0;
    for (var i = 0; i < state.downloads.length; i++) {
      if (state.downloads[i].status === 'queued' || state.downloads[i].status === 'downloading') {
        activeCount += 1;
      }
    }
    var badge = el('nav-download-badge');
    if (activeCount > 0) {
      badge.classList.remove('hidden');
      badge.textContent = String(activeCount > 99 ? '99+' : activeCount);
    } else {
      badge.classList.add('hidden');
    }
  }

  function renderDownloads() {
    el('downloads-count-label').textContent = state.downloads.length + ' 项任务';
    updateDownloadNavBadge();
    var filtered = getFilteredDownloads();
    if (filtered.length === 0) {
      downloadsScroller.setItems([]);
      el('downloads-empty-state').classList.remove('hidden');
      return;
    }
    el('downloads-empty-state').classList.add('hidden');
    downloadsScroller.setItems(filtered);
  }

  function dlStatusText(status) {
    if (status === 'downloading') { return '进行中'; }
    if (status === 'completed') { return '完成'; }
    if (status === 'failed') { return '失败'; }
    return '等待中';
  }

  /* ==================== Tab 切换与返回处理 ==================== */
  function switchTab(tabName) {
    state.currentTab = tabName;
    var tabs = ['search', 'following', 'downloads'];
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      var panel = el('tab-' + t);
      var header = el('header-' + t);
      if (t === tabName) {
        panel.classList.add('active');
        header.classList.remove('hidden');
      } else {
        panel.classList.remove('active');
        header.classList.add('hidden');
      }
    }
    var navBtns = document.querySelectorAll('.nav-tab');
    for (var n = 0; n < navBtns.length; n++) {
      var btn = navBtns[n];
      if (btn.getAttribute('data-tab') === tabName) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    }

    if (tabName === 'search') {
      searchScroller.refresh();
    } else if (tabName === 'following') {
      renderFollowing();
    } else if (tabName === 'downloads') {
      updateBridgeStatusUI();
      renderDownloads();
    }
  }

  function handleBackPress() {
    var modals = ['direct-play-modal', 'spec-modal', 'import-modal', 'source-editor-modal', 'sources-modal'];
    for (var i = 0; i < modals.length; i++) {
      var m = el(modals[i]);
      if (m && !m.classList.contains('hidden')) {
        m.classList.add('hidden');
        return true;
      }
    }
    if (state.playerOpen) {
      if (state.playerIsFullscreen) {
        toggleFullscreen(false);
      } else {
        closePlayer();
      }
      return true;
    }
    if (!el('detail-page').classList.contains('hidden')) {
      el('detail-page').classList.add('hidden');
      state.currentAnime = null;
      return true;
    }
    if (state.currentTab !== 'search') {
      switchTab('search');
      return true;
    }
    return false;
  }

  /* ==================== 初始化虚拟滚动实例 ==================== */
  function initVirtualScrollers() {
    searchScroller = new VirtualScroller({
      container: el('search-results-scroller'),
      inner: el('search-results-inner'),
      rowHeight: 112,
      gap: 10,
      renderRow: function (rowEl, items) {
        var item = items[0];
        if (!item) {
          return;
        }
        var card = document.createElement('div');
        card.className = 'anime-card';
        card.innerHTML =
          '<div class="card-cover-wrap">' +
            '<img class="card-cover-img hidden" alt="">' +
            '<div class="cover-fallback"></div>' +
          '</div>' +
          '<div class="card-body">' +
            '<div class="card-title-row">' +
              '<h3 class="card-title">' + escapeHtml(item.title) + '</h3>' +
              '<span class="score-pill">匹配 ' + item.score + '%</span>' +
            '</div>' +
            '<p class="card-summary">' + escapeHtml(item.summary || '点击查看详情与剧集列表') + '</p>' +
            '<div class="card-meta-row">' +
              '<span class="meta-tag source-tag">' + escapeHtml(item.sourceName) + '</span>' +
              (item.year ? '<span class="meta-tag">' + escapeHtml(item.year) + '</span>' : '') +
              (item.status ? '<span class="meta-tag">' + escapeHtml(item.status) + '</span>' : '') +
            '</div>' +
          '</div>';
        setHtmlCover(
          card.querySelector('.card-cover-img'),
          card.querySelector('.cover-fallback'),
          item.cover,
          item.title
        );
        card.addEventListener('click', function () {
          openDetailPage(item);
        });
        rowEl.appendChild(card);
      }
    });

    followingScroller = new VirtualScroller({
      container: el('following-scroller'),
      inner: el('following-inner'),
      rowHeight: 112,
      gap: 10,
      renderRow: function (rowEl, items) {
        var item = items[0];
        if (!item) {
          return;
        }
        var last = state.progressMap['__last__' + item.animeKey];
        var progressHint = last ? ('上次看到第 ' + (last.epIndex + 1) + ' 集 · ' + formatTime(last.sec)) : '尚未开始观看';
        var card = document.createElement('div');
        card.className = 'anime-card';
        card.innerHTML =
          '<div class="card-cover-wrap">' +
            '<img class="card-cover-img hidden" alt="">' +
            '<div class="cover-fallback"></div>' +
          '</div>' +
          '<div class="card-body">' +
            '<div class="card-title-row">' +
              '<h3 class="card-title">' + escapeHtml(item.title) + '</h3>' +
            '</div>' +
            '<p class="card-summary">' + escapeHtml(progressHint) + '</p>' +
            '<div class="card-meta-row">' +
              '<span class="meta-tag source-tag">' + escapeHtml(item.sourceName) + '</span>' +
              '<span class="meta-tag watched-tag">' + (item.episodeCount ? item.episodeCount + ' 集' : '追番中') + '</span>' +
            '</div>' +
          '</div>';
        setHtmlCover(
          card.querySelector('.card-cover-img'),
          card.querySelector('.cover-fallback'),
          item.cover,
          item.title
        );
        card.addEventListener('click', function () {
          openDetailPage(item);
        });
        rowEl.appendChild(card);
      }
    });

    episodeScroller = new VirtualScroller({
      container: el('episode-grid-scroller'),
      inner: el('episode-grid-inner'),
      rowHeight: 52,
      gap: 8,
      overscan: 6,
      getColumns: function (w) {
        var usable = w - 28;
        if (usable >= 620) { return 6; }
        if (usable >= 460) { return 5; }
        if (usable >= 340) { return 4; }
        return 3;
      },
      renderRow: function (rowEl, items, startIdx, cols) {
        var grid = document.createElement('div');
        grid.className = 'ep-grid-row';
        grid.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
        var animeKey = state.currentAnime ? getAnimeKey(state.currentAnime) : '';
        var last = state.progressMap['__last__' + animeKey];

        for (var i = 0; i < items.length; i++) {
          (function (ep) {
            var realIdx = state.currentEpisodes.indexOf(ep);
            if (realIdx < 0) {
              realIdx = startIdx + i;
            }
            var epKey = getEpKey(animeKey, ep, realIdx);
            var prog = getEpProgress(epKey);
            var isWatched = prog && (prog.completed || prog.sec > 15);
            var isCurrent = last && last.epIndex === realIdx;
            var pct = (prog && prog.duration > 0) ? Math.min(100, Math.round((prog.sec / prog.duration) * 100)) : (isWatched ? 100 : 0);

            var cell = document.createElement('button');
            cell.type = 'button';
            cell.className = 'ep-cell' + (isWatched ? ' watched' : '') + (isCurrent ? ' current' : '');

            var subText = '';
            if (state.episodeActionMode === 'download') {
              subText = '点击下载';
            } else if (prog && prog.completed) {
              subText = '已看完';
            } else if (prog && prog.sec > 5) {
              subText = formatTime(prog.sec);
            }

            cell.innerHTML =
              '<span class="ep-cell-label">' + escapeHtml(ep.title || ('第' + (ep.ep || (realIdx + 1)) + '集')) + '</span>' +
              (subText ? '<span class="ep-cell-sub">' + escapeHtml(subText) + '</span>' : '') +
              (pct > 0 ? '<div class="ep-cell-progress"><div class="ep-cell-progress-fill" style="width:' + pct + '%"></div></div>' : '');

            cell.addEventListener('click', function () {
              handleEpisodeClick(ep);
            });
            grid.appendChild(cell);
          })(items[i]);
        }
        rowEl.appendChild(grid);
      }
    });

    downloadsScroller = new VirtualScroller({
      container: el('downloads-scroller'),
      inner: el('downloads-inner'),
      rowHeight: 98,
      gap: 10,
      renderRow: function (rowEl, items) {
        var d = items[0];
        if (!d) {
          return;
        }
        var card = document.createElement('div');
        card.className = 'download-card';
        var metaText = (d.viaNative ? 'NativeBridge' : '网页降级') + ' · ' + d.progress + '%';
        if (d.status === 'failed' && d.error) {
          metaText = d.error;
        }
        card.innerHTML =
          '<div class="dl-top-row">' +
            '<span class="dl-title">' + escapeHtml(d.title || d.filename) + '</span>' +
            '<span class="dl-status-badge ' + escapeHtml(d.status) + '">' + dlStatusText(d.status) + '</span>' +
          '</div>' +
          '<div class="dl-progress-track">' +
            '<div class="dl-progress-fill ' + escapeHtml(d.status) + '" style="width:' + (d.progress || 0) + '%"></div>' +
          '</div>' +
          '<div class="dl-bottom-row">' +
            '<span class="dl-meta">' + escapeHtml(metaText) + '</span>' +
            '<div class="dl-actions">' +
              (d.status === 'failed' || !d.viaNative ? '<button type="button" class="dl-action-btn js-dl-retry">重试</button>' : '') +
              '<button type="button" class="dl-action-btn js-dl-del">移除</button>' +
            '</div>' +
          '</div>';

        var retryBtn = card.querySelector('.js-dl-retry');
        if (retryBtn) {
          retryBtn.addEventListener('click', function () {
            var ok = callNativeDownload(d.url, d.filename, d.headers);
            if (ok) {
              d.viaNative = true;
              d.status = 'downloading';
              d.error = '';
              showToast('已重新提交原生下载', 'success');
            } else {
              triggerWebDownloadFallback(d.url, d.filename);
              showToast('建议使用 App 内下载', 'warn');
            }
            saveStorage(STORAGE_KEYS.DOWNLOADS, state.downloads);
            renderDownloads();
          });
        }

        card.querySelector('.js-dl-del').addEventListener('click', function () {
          state.downloads = state.downloads.filter(function (item) {
            return item.id !== d.id;
          });
          saveStorage(STORAGE_KEYS.DOWNLOADS, state.downloads);
          renderDownloads();
        });

        rowEl.appendChild(card);
      }
    });
  }

  /* ==================== 事件绑定 ==================== */
  function bindEvents() {
    /* 底部导航 Tab */
    var navBtns = document.querySelectorAll('.nav-tab');
    for (var i = 0; i < navBtns.length; i++) {
      navBtns[i].addEventListener('click', function (evt) {
        switchTab(evt.currentTarget.getAttribute('data-tab'));
      });
    }

    /* 搜索 */
    var searchInput = el('search-input');
    var clearBtn = el('search-clear-btn');
    searchInput.addEventListener('input', function () {
      if (searchInput.value.length > 0) {
        clearBtn.classList.remove('hidden');
      } else {
        clearBtn.classList.add('hidden');
      }
    });
    searchInput.addEventListener('keydown', function (evt) {
      if (evt.key === 'Enter' || evt.keyCode === 13) {
        performSearch(searchInput.value);
      }
    });
    clearBtn.addEventListener('click', function () {
      searchInput.value = '';
      clearBtn.classList.add('hidden');
      searchInput.focus();
    });
    el('search-submit-btn').addEventListener('click', function () {
      performSearch(searchInput.value);
    });
    el('clear-history-btn').addEventListener('click', function () {
      state.searchHistory = [];
      saveStorage(STORAGE_KEYS.HISTORY, []);
      renderSearchHistory();
    });

    /* 源管理与接口约定 */
    el('open-sources-btn').addEventListener('click', function () {
      renderSourcesList();
      el('sources-modal').classList.remove('hidden');
    });
    el('empty-open-sources-btn').addEventListener('click', function () {
      renderSourcesList();
      el('sources-modal').classList.remove('hidden');
    });
    el('close-sources-modal-btn').addEventListener('click', function () {
      el('sources-modal').classList.add('hidden');
    });
    el('add-source-btn').addEventListener('click', function () {
      openSourceEditor(null);
    });
    el('close-source-editor-btn').addEventListener('click', function () {
      el('source-editor-modal').classList.add('hidden');
    });
    el('cancel-source-editor-btn').addEventListener('click', function () {
      el('source-editor-modal').classList.add('hidden');
    });
    el('source-editor-form').addEventListener('submit', handleSaveSource);

    el('batch-import-btn').addEventListener('click', function () {
      openBatchImportModal('import');
    });
    el('export-sources-btn').addEventListener('click', function () {
      openBatchImportModal('export');
    });
    el('close-import-modal-btn').addEventListener('click', function () {
      el('import-modal').classList.add('hidden');
    });
    el('fill-example-json-btn').addEventListener('click', function () {
      el('import-json-textarea').value = JSON.stringify(DEFAULT_SOURCES, null, 2);
    });
    el('confirm-import-json-btn').addEventListener('click', handleImportExportConfirm);

    el('empty-open-spec-btn').addEventListener('click', function () {
      el('spec-modal').classList.remove('hidden');
    });
    el('open-spec-from-sources-btn').addEventListener('click', function () {
      el('spec-modal').classList.remove('hidden');
    });
    el('close-spec-modal-btn').addEventListener('click', function () {
      el('spec-modal').classList.add('hidden');
    });

    /* 直链播放 / 下载弹窗 */
    el('quick-direct-play-btn').addEventListener('click', function () {
      el('direct-play-modal').classList.remove('hidden');
    });
    el('open-direct-play-btn').addEventListener('click', function () {
      el('direct-play-modal').classList.remove('hidden');
    });
    el('close-direct-play-btn').addEventListener('click', function () {
      el('direct-play-modal').classList.add('hidden');
    });
    el('direct-play-action-btn').addEventListener('click', function () {
      var url = el('direct-url-input').value.trim();
      var title = el('direct-title-input').value.trim() || '直链视频';
      if (!sanitizeUrl(url)) {
        showToast('请输入合法的 http(s) 视频地址', 'error');
        return;
      }
      var headers = {};
      try {
        headers = parseJsonObject(el('direct-headers-input').value);
      } catch (e) {
        showToast('请求头 JSON 格式错误', 'error');
        return;
      }
      el('direct-play-modal').classList.add('hidden');
      openPlayer({
        animeKey: 'direct_' + url.slice(0, 64),
        animeTitle: '',
        episodes: [{ id: 1, ep: 1, title: title, playUrl: url, headers: headers }],
        epIndex: 0
      });
    });
    el('direct-download-action-btn').addEventListener('click', function () {
      var url = el('direct-url-input').value.trim();
      var title = el('direct-title-input').value.trim() || '直链视频';
      if (!sanitizeUrl(url)) {
        showToast('请输入合法的 http(s) 视频地址', 'error');
        return;
      }
      var headers = {};
      try {
        headers = parseJsonObject(el('direct-headers-input').value);
      } catch (e) {
        showToast('请求头 JSON 格式错误', 'error');
        return;
      }
      el('direct-play-modal').classList.add('hidden');
      enqueueDownload(url, safeFilename(title, url), headers, '', title);
      switchTab('downloads');
    });

    /* 我的追番空态 */
    el('following-go-search-btn').addEventListener('click', function () {
      switchTab('search');
    });

    /* 下载筛选与清理 */
    var dlFilters = document.querySelectorAll('#download-filter-strip .filter-chip');
    for (var f = 0; f < dlFilters.length; f++) {
      dlFilters[f].addEventListener('click', function (evt) {
        var btn = evt.currentTarget;
        for (var j = 0; j < dlFilters.length; j++) {
          dlFilters[j].classList.remove('active');
        }
        btn.classList.add('active');
        state.downloadFilter = btn.getAttribute('data-filter');
        renderDownloads();
      });
    }
    el('clear-completed-dl-btn').addEventListener('click', function () {
      var before = state.downloads.length;
      state.downloads = state.downloads.filter(function (d) {
        return d.status !== 'completed';
      });
      saveStorage(STORAGE_KEYS.DOWNLOADS, state.downloads);
      renderDownloads();
      showToast('已清理 ' + (before - state.downloads.length) + ' 项已完成任务');
    });

    /* 详情页事件 */
    el('detail-back-btn').addEventListener('click', function () {
      el('detail-page').classList.add('hidden');
      state.currentAnime = null;
    });
    el('detail-follow-btn').addEventListener('click', toggleFollowCurrentAnime);
    el('detail-follow-icon-btn').addEventListener('click', toggleFollowCurrentAnime);
    el('detail-synopsis-toggle').addEventListener('click', function () {
      var syn = el('detail-synopsis');
      var collapsed = syn.classList.toggle('collapsed');
      el('detail-synopsis-toggle').textContent = collapsed ? '展开全部' : '收起';
    });
    el('detail-continue-btn').addEventListener('click', function () {
      if (!state.currentAnime || state.currentEpisodes.length === 0) {
        return;
      }
      var last = state.progressMap['__last__' + getAnimeKey(state.currentAnime)];
      var idx = (last && state.currentEpisodes[last.epIndex]) ? last.epIndex : 0;
      handleEpisodeClick(state.currentEpisodes[idx]);
    });
    el('detail-sort-btn').addEventListener('click', function () {
      state.episodeSortAsc = !state.episodeSortAsc;
      renderDetailEpisodes();
    });
    var modeBtns = document.querySelectorAll('#episode-action-mode .seg-btn');
    for (var m = 0; m < modeBtns.length; m++) {
      modeBtns[m].addEventListener('click', function (evt) {
        var btn = evt.currentTarget;
        for (var j = 0; j < modeBtns.length; j++) {
          modeBtns[j].classList.remove('active');
        }
        btn.classList.add('active');
        state.episodeActionMode = btn.getAttribute('data-mode');
        episodeScroller.refresh();
      });
    }

    /* 播放器事件 */
    var video = el('video-element');
    var seekBar = el('player-seek-bar');

    el('player-close-btn').addEventListener('click', closePlayer);
    el('player-play-btn').addEventListener('click', togglePlayPause);
    el('player-prev-btn').addEventListener('click', function () {
      switchPlayerEpisode(state.playerEpIndex - 1);
    });
    el('player-next-btn').addEventListener('click', function () {
      switchPlayerEpisode(state.playerEpIndex + 1);
    });
    el('player-fullscreen-btn').addEventListener('click', function () {
      toggleFullscreen();
    });
    el('player-speed-btn').addEventListener('click', function () {
      state.playerSpeedIndex = (state.playerSpeedIndex + 1) % SPEEDS.length;
      var spd = SPEEDS[state.playerSpeedIndex];
      try { video.playbackRate = spd; } catch (e) {}
      el('player-speed-btn').textContent = spd + 'x';
      showPlayerHud('play', '倍速 ' + spd + 'x', null);
    });
    el('player-download-btn').addEventListener('click', function () {
      var ep = state.playerEpisodes[state.playerEpIndex];
      if (!ep || !ep.playUrl) {
        showToast('当前视频无有效下载地址', 'warn');
        return;
      }
      enqueueDownload(
        ep.playUrl,
        safeFilename(state.playerCurrentTitle, ep.playUrl),
        ep.headers || {},
        state.currentAnime ? state.currentAnime.title : '',
        ep.title
      );
    });
    el('resume-restart-btn').addEventListener('click', function () {
      try { video.currentTime = 0; } catch (e) {}
      callNativeSeek(0);
      el('resume-banner').classList.add('hidden');
      showToast('已从头播放');
    });
    el('player-retry-btn').addEventListener('click', function () {
      var ep = state.playerEpisodes[state.playerEpIndex];
      if (ep) {
        loadVideoInWebView(ep);
      }
    });

    seekBar.addEventListener('input', function () {
      var dur = Number(video.duration) || 0;
      if (dur > 0) {
        var target = (Number(seekBar.value) / 100) * dur;
        el('player-current-time').textContent = formatTime(target);
      }
    });
    seekBar.addEventListener('change', function () {
      var dur = Number(video.duration) || 0;
      if (dur > 0) {
        var target = (Number(seekBar.value) / 100) * dur;
        try { video.currentTime = target; } catch (e) {}
        callNativeSeek(target);
        persistCurrentPlayerProgress(true);
      }
    });

    video.addEventListener('play', function () {
      updatePlayIcon(true);
      el('player-buffering').classList.add('hidden');
      scheduleControlsHide();
    });
    video.addEventListener('pause', function () {
      updatePlayIcon(false);
      el('player-stage').classList.remove('controls-hidden');
      persistCurrentPlayerProgress(true);
    });
    video.addEventListener('waiting', function () {
      el('player-buffering').classList.remove('hidden');
    });
    video.addEventListener('playing', function () {
      el('player-buffering').classList.add('hidden');
    });
    video.addEventListener('timeupdate', function () {
      var cur = Number(video.currentTime) || 0;
      var dur = Number(video.duration) || 0;
      el('player-current-time').textContent = formatTime(cur);
      el('player-duration-time').textContent = formatTime(dur);
      if (dur > 0) {
        seekBar.value = String((cur / dur) * 100);
      }
      persistCurrentPlayerProgress(false);
      notifyBridgeProgress(cur);
    });
    video.addEventListener('ended', function () {
      notifyBridgeEnded();
      handleBridgeEnded();
    });
    video.addEventListener('error', function () {
      if (!state.playerOpen || state.playerUsingNative) {
        return;
      }
      el('player-buffering').classList.add('hidden');
      el('player-error-box').classList.remove('hidden');
      el('player-error-msg').textContent = '视频加载失败，请检查地址、网络或跨域策略';
    });

    bindPlayerGestures();

    /* 弹窗点击背景关闭 */
    var backdrops = document.querySelectorAll('.sheet-backdrop');
    for (var b = 0; b < backdrops.length; b++) {
      backdrops[b].addEventListener('click', function (evt) {
        if (evt.target === evt.currentTarget) {
          evt.currentTarget.classList.add('hidden');
        }
      });
    }

    /* 离开页面前强制保存播放进度 */
    window.addEventListener('beforeunload', function () {
      persistCurrentPlayerProgress(true);
    });

    /* 横竖屏切换刷新虚拟列表与播放器 */
    window.addEventListener('orientationchange', function () {
      window.setTimeout(function () {
        if (searchScroller) { searchScroller.refresh(); }
        if (followingScroller) { followingScroller.refresh(); }
        if (episodeScroller) { episodeScroller.refresh(); }
        if (downloadsScroller) { downloadsScroller.refresh(); }
      }, 220);
    });
  }

  /* ==================== 异步加载 hls.js CDN（失败自动降级原生 <video>） ==================== */
  function loadHlsScriptAsync() {
    if (window.Hls || document.getElementById('hls-js-cdn')) {
      return;
    }
    try {
      var script = document.createElement('script');
      script.id = 'hls-js-cdn';
      script.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
      script.async = true;
      script.onerror = function () {
        /* 静默降级：播放器将直接把 src 赋给 <video> */
      };
      document.head.appendChild(script);
    } catch (e) {}
  }

  /* ==================== 应用启动 ==================== */
  function bootstrap() {
    var storedSources = loadStorage(STORAGE_KEYS.SOURCES, null);
    if (Array.isArray(storedSources) && storedSources.length > 0) {
      state.sources = storedSources;
    } else {
      state.sources = cloneSimple(DEFAULT_SOURCES);
      saveStorage(STORAGE_KEYS.SOURCES, state.sources);
    }

    state.following = loadStorage(STORAGE_KEYS.FOLLOWING, []);
    state.progressMap = loadStorage(STORAGE_KEYS.PROGRESS, {});
    state.downloads = loadStorage(STORAGE_KEYS.DOWNLOADS, []);
    state.searchHistory = loadStorage(STORAGE_KEYS.HISTORY, []);

    initNativeBridge();
    initVirtualScrollers();
    bindEvents();
    updateSourceBadge();
    renderSearchHistory();
    renderFollowing();
    renderDownloads();
    loadHlsScriptAsync();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
