(() => {
  'use strict';

  const DATA_ENDPOINT = 'data/news.json';
  const READ_KEY = 'chenhun.read.v1';
  const SETTINGS_KEY = 'chenhun.settings.v1';
  const MAX_READ_ENTRIES = 3000;
  const RENDER_BATCH = 60;
  const CATEGORIES = ['全部', '科技', '商业', '社会', '健康', '文化', '热搜', '娱乐'];
  const FORCE_TAB_SOURCES = new Set(['ithome', 'weibo_hot', 'baidu_hot', 'bilibili_hot', 'baidu_movie', 'baidu_tv', 'maoyan_hot']);
  const FORCE_TAB_HOSTS = ['ithome.com'];
  const CATEGORY_CLASS = {
    科技: 'tech',
    商业: 'business',
    社会: 'society',
    健康: 'health',
    文化: 'culture',
    热搜: 'hot',
    娱乐: 'ent',
  };

  const dom = {
    today: document.getElementById('today'),
    tabs: document.getElementById('tabs'),
    search: document.getElementById('search'),
    unreadToggle: document.getElementById('unread-toggle'),
    unreadCount: document.getElementById('unread-count'),
    refresh: document.getElementById('refresh'),
    ledgerLeft: document.getElementById('ledger-left'),
    ledgerRight: document.getElementById('ledger-right'),
    skeleton: document.getElementById('skeleton'),
    feed: document.getElementById('feed'),
    empty: document.getElementById('empty'),
    emptyKicker: document.getElementById('empty-kicker'),
    emptyTitle: document.getElementById('empty-title'),
    emptyText: document.getElementById('empty-text'),
    emptyAction: document.getElementById('empty-action'),
    settings: document.getElementById('settings'),
    settingsDialog: document.getElementById('settings-dialog'),
    settingsClose: document.getElementById('settings-close'),
    reader: document.getElementById('reader'),
    readerSource: document.getElementById('reader-source'),
    readerTitle: document.getElementById('reader-title'),
    readerExternal: document.getElementById('reader-external'),
    readerFrame: document.getElementById('reader-frame'),
    readerClose: document.getElementById('reader-close'),
    nextRun: document.getElementById('next-run'),
    toast: document.getElementById('toast'),
    year: document.getElementById('year'),
  };

  const state = {
    data: null,
    category: '全部',
    query: '',
    unreadOnly: false,
    read: loadRead(),
    settings: loadSettings(),
    itemsById: new Map(),
    loading: false,
    lastLoaded: 0,
    displayLimit: RENDER_BATCH,
    toastTimer: null,
    searchTimer: null,
  };

  /* ---------- localStorage 已读记录 ---------- */

  function loadRead() {
    try {
      const parsed = JSON.parse(localStorage.getItem(READ_KEY) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveRead() {
    try {
      localStorage.setItem(READ_KEY, JSON.stringify(state.read));
    } catch {
      /* 隐私模式下写入失败时静默降级 */
    }
  }

  function pruneRead() {
    const entries = Object.entries(state.read).filter(([, value]) => value && typeof value === 'object');
    if (entries.length <= MAX_READ_ENTRIES) return;
    entries.sort((a, b) => (Date.parse(b[1].t) || 0) - (Date.parse(a[1].t) || 0));
    state.read = Object.fromEntries(entries.slice(0, MAX_READ_ENTRIES));
    saveRead();
  }

  function readRecord(item) {
    return item ? state.read[item.id] : null;
  }

  function isRead(item) {
    const record = readRecord(item);
    return Boolean(record && item.contentHash && record.h === item.contentHash);
  }

  /* ---------- 阅读设置 ---------- */

  function loadSettings() {
    const systemDark = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const fallback = {
      readingMode: 'iframe',
      theme: systemDark ? 'dark' : 'light',
    };
    try {
      const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      return {
        readingMode: parsed.readingMode === 'tab' ? 'tab' : 'iframe',
        theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : fallback.theme,
      };
    } catch {
      return fallback;
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    } catch {
      /* 隐私模式下写入失败时静默降级 */
    }
  }

  function applyTheme() {
    document.documentElement.dataset.theme = state.settings.theme;
    const color = state.settings.theme === 'dark' ? '#161513' : '#f4f1ea';
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      meta.setAttribute('content', color);
      meta.removeAttribute('media');
    }
  }

  function syncSettingsUI() {
    if (!dom.settingsDialog) return;
    for (const input of dom.settingsDialog.querySelectorAll('input[name="reading-mode"]')) {
      input.checked = input.value === state.settings.readingMode;
    }
    for (const input of dom.settingsDialog.querySelectorAll('input[name="theme"]')) {
      input.checked = input.value === state.settings.theme;
    }
  }

  /* ---------- 时间格式 ---------- */

  const DAY_MS = 86_400_000;

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function itemDate(item) {
    const parsed = new Date(item.publishedAt || item.firstSeenAt || Date.now());
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }

  function weekday(date) {
    try {
      return new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(date);
    } catch {
      return '';
    }
  }

  function formatMonthDay(date) {
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  }

  function relativeTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const diff = Date.now() - date.getTime();
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < DAY_MS) return `${Math.floor(diff / 3_600_000)} 小时前`;
    if (diff < 7 * DAY_MS) return `${Math.floor(diff / DAY_MS)} 天前`;
    return formatMonthDay(date);
  }

  function fullTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function timeOfDay(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function dayRelation(date) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(date);
    target.setHours(0, 0, 0, 0);
    const diff = Math.round((today.getTime() - target.getTime()) / DAY_MS);
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    return `${diff} 天前`;
  }

  function computeNextRun() {
    const now = new Date();
    const candidate = new Date(now.getTime());
    candidate.setSeconds(0, 0);
    candidate.setMinutes(candidate.getMinutes() + 1);

    for (let step = 0; step < 48 * 60; step += 1) {
      const day = candidate.getDay();
      const hour = candidate.getHours();
      const minute = candidate.getMinutes();
      const workday = day >= 1 && day <= 5;
      const workTime = workday && hour >= 9 && hour < 18;
      const baseSlot = hour % 2 === 0 && minute === 12;
      const workSlot = workTime && (minute === 12 || minute === 42);
      if (baseSlot || workSlot) return candidate;
      candidate.setMinutes(candidate.getMinutes() + 1);
    }

    return new Date(now.getTime() + 2 * 3_600_000);
  }

  function renderNextRun() {
    const next = computeNextRun();
    dom.nextRun.textContent = `下一次更新约 ${pad(next.getHours())}:${pad(next.getMinutes())}`;
  }

  /* ---------- 数据与筛选 ---------- */

  function visibleItems() {
    if (!state.data?.items) return [];
    return state.data.items.filter((item) => item && item.id && item.title && !item.deleted);
  }

  function filteredItems() {
    const query = state.query.trim().toLowerCase();
    return visibleItems()
      .filter((item) => {
        if (state.category !== '全部' && item.category !== state.category) return false;
        if (state.unreadOnly && isRead(item)) return false;
        if (query) {
          const haystack = `${item.title} ${item.summary || ''} ${item.source || ''}`.toLowerCase();
          if (!haystack.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) => itemDate(b) - itemDate(a));
  }

  function safeUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : '#';
    } catch {
      return '#';
    }
  }

  /* 部分站点会在 iframe 内做顶层跳转（framebusting），统一改为新标签页打开 */
  function shouldOpenInTab(item) {
    if (!item) return false;
    if (FORCE_TAB_SOURCES.has(item.sourceId)) return true;
    try {
      const host = new URL(item.url).hostname.toLowerCase();
      return FORCE_TAB_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
    } catch {
      return false;
    }
  }

  /* ---------- 渲染 ---------- */

  function renderTabs() {
    const items = visibleItems();
    const counts = new Map(CATEGORIES.map((category) => [category, 0]));
    counts.set('全部', items.length);
    for (const item of items) {
      if (counts.has(item.category)) counts.set(item.category, counts.get(item.category) + 1);
    }

    const fragment = document.createDocumentFragment();
    for (const category of CATEGORIES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `tab${category === state.category ? ' is-active' : ''}`;
      button.dataset.cat = category;
      button.setAttribute('aria-pressed', String(category === state.category));
      button.append(document.createTextNode(category));

      const count = document.createElement('span');
      count.textContent = counts.get(category) || 0;
      button.append(count);
      fragment.append(button);
    }

    dom.tabs.replaceChildren(fragment);
  }

  function setActiveTab() {
    for (const button of dom.tabs.querySelectorAll('.tab')) {
      const active = button.dataset.cat === state.category;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  function updateUnreadCount() {
    dom.unreadCount.textContent = visibleItems().filter((item) => !isRead(item)).length;
  }

  function renderLedger() {
    const all = visibleItems();
    const unread = all.filter((item) => !isRead(item)).length;
    const showing = filteredItems().length;
    const filtering = state.category !== '全部' || state.unreadOnly || Boolean(state.query.trim());

    dom.ledgerLeft.textContent = filtering
      ? `显示 ${showing} / ${all.length} 条 · 未读 ${unread}`
      : `共 ${all.length} 条 · 未读 ${unread}`;

    const feeds = state.data?.feeds || {};
    const parts = [];
    if (feeds.total) parts.push(`${feeds.ok} / ${feeds.total} 源正常`);
    if (state.data?.generatedAt) parts.push(`同步于 ${timeOfDay(state.data.generatedAt)}`);
    dom.ledgerRight.textContent = parts.join(' · ');

    const failed = (feeds.failed || []).map((feed) => feed.name).filter(Boolean);
    const counts = state.data?.counts || {};
    const details = [
      `本轮：新增 ${counts.added || 0} · 更新 ${counts.updated || 0} · 失效 ${counts.deleted || 0} · 清理 ${counts.pruned || 0}`,
    ];
    if (failed.length) details.push(`未取到：${failed.join('、')}`);
    dom.ledgerRight.title = details.join('；');
  }

  function setEmptyState(kicker, title, text, actionLabel, action) {
    dom.emptyKicker.textContent = kicker;
    dom.emptyTitle.textContent = title;
    dom.emptyText.textContent = text;
    dom.emptyAction.textContent = actionLabel;
    dom.emptyAction.onclick = action;
    dom.empty.hidden = false;
  }

  function createCard(item, index) {
    const read = isRead(item);
    const categoryClass = CATEGORY_CLASS[item.category];
    const article = document.createElement('article');
    article.className = `story ${read ? 'is-read' : 'is-unread'}${categoryClass ? ` cat-${categoryClass}` : ''}`;
    article.dataset.id = item.id;
    article.style.setProperty('--i', String(Math.min(index, 11)));

    const link = document.createElement('a');
    link.className = 'story-link';
    link.href = safeUrl(item.url);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', `${item.title}，${item.source || '来源未知'}，在新窗口打开`);

    const top = document.createElement('div');
    top.className = 'story-top';
    const source = document.createElement('span');
    source.className = 'story-source';
    source.textContent = item.source || '未知来源';
    const category = document.createElement('span');
    category.className = 'story-cat';
    category.textContent = item.category || '未分类';
    top.append(source, category);

    const title = document.createElement('h3');
    title.className = 'story-title';
    title.textContent = item.title;

    const summaryText = item.summary && item.summary.trim() && item.summary.trim() !== item.title.trim()
      ? item.summary.trim()
      : '';
    const summary = document.createElement('p');
    summary.className = 'story-summary';
    if (summaryText) summary.textContent = summaryText;

    const foot = document.createElement('div');
    foot.className = 'story-foot';

    const time = document.createElement('time');
    const publishedAt = item.publishedAt || item.firstSeenAt;
    time.dateTime = publishedAt || '';
    time.textContent = relativeTime(publishedAt);
    time.title = fullTime(publishedAt);
    foot.append(time);

    if (Number(item.revisions) > 0 && !read) {
      const badge = document.createElement('span');
      badge.className = 'badge-updated';
      badge.textContent = '有更新';
      foot.append(badge);
    }

    const status = document.createElement('span');
    status.className = 'story-state';
    status.textContent = read ? '已读' : '未读';
    foot.append(status);

    if (!read) {
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.className = 'story-dismiss';
      dismiss.textContent = '弃读';
      dismiss.title = '标记为已读，从待读里舍弃';
      dismiss.setAttribute('aria-label', `弃读：${item.title}`);
      foot.append(dismiss);
    }

    link.append(top, title);
    if (summaryText) link.append(summary);
    article.append(link, foot);
    return article;
  }

  function renderFeed() {
    if (!state.data) return;
    dom.skeleton.hidden = true;
    dom.feed.replaceChildren();

    const all = visibleItems();
    if (all.length === 0) {
      dom.empty.hidden = false;
      setEmptyState(
        'WAITING FOR THE FIRST RUN',
        '简报还在路上',
        '数据文件目前是空的。等 GitHub Actions 完成第一次采集后，这里就会有了。',
        '重新载入',
        () => loadData({ manual: true }),
      );
      return;
    }

    const items = filteredItems();
    if (items.length === 0) {
      const conditions = [];
      if (state.category !== '全部') conditions.push(`「${state.category}」`);
      if (state.unreadOnly) conditions.push('只看未读');
      if (state.query.trim()) conditions.push(`「${state.query.trim()}」`);

      dom.empty.hidden = false;
      setEmptyState(
        'NO MATCH',
        '这一页暂时空着',
        conditions.length
          ? `没有找到 ${conditions.join(' + ')} 的报道。换个条件，或者清除筛选再试试。`
          : '暂时没有可以显示的内容。',
        '清除筛选',
        resetFilters,
      );
      return;
    }

    dom.empty.hidden = true;

    const groups = new Map();
    for (const item of items) {
      const date = itemDate(item);
      const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
      if (!groups.has(key)) groups.set(key, { date, items: [] });
      groups.get(key).items.push(item);
    }

    const fragment = document.createDocumentFragment();
    let index = 0;
    let shown = 0;
    for (const group of groups.values()) {
      if (shown >= state.displayLimit) break;

      const visibleGroupItems = group.items.slice(0, state.displayLimit - shown);
      shown += visibleGroupItems.length;

      const section = document.createElement('section');
      section.className = 'day';

      const head = document.createElement('div');
      head.className = 'day-head';
      const heading = document.createElement('h2');
      heading.textContent = formatMonthDay(group.date);
      const sub = document.createElement('span');
      sub.className = 'day-sub';
      sub.textContent = `${dayRelation(group.date)} · ${weekday(group.date)}`;
      const count = document.createElement('span');
      count.className = 'day-count';
      count.textContent = `${group.items.length} 条`;
      head.append(heading, sub, count);

      const grid = document.createElement('div');
      grid.className = 'grid';
      for (const item of visibleGroupItems) {
        grid.append(createCard(item, index));
        index += 1;
      }

      section.append(head, grid);
      fragment.append(section);
    }

    if (shown < items.length) {
      const wrap = document.createElement('div');
      wrap.className = 'load-more-wrap';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tool-btn load-more';
      button.textContent = `加载更多（还有 ${items.length - shown} 条）`;
      wrap.append(button);
      fragment.append(wrap);
    }

    dom.feed.append(fragment);
  }

  function renderAll() {
    renderTabs();
    updateUnreadCount();
    renderLedger();
    renderFeed();
  }

  function resetFilters() {
    state.category = '全部';
    state.query = '';
    state.unreadOnly = false;
    state.displayLimit = RENDER_BATCH;
    dom.search.value = '';
    dom.unreadToggle.setAttribute('aria-pressed', 'false');
    setActiveTab();
    renderLedger();
    renderFeed();
  }

  /* ---------- 已读 ---------- */

  function markRead(id) {
    const item = state.itemsById.get(id);
    if (!item || isRead(item)) return;

    state.read[id] = { h: item.contentHash, t: new Date().toISOString() };
    saveRead();

    updateUnreadCount();
    if (state.unreadOnly) {
      renderLedger();
      renderFeed();
      return;
    }

    const card = dom.feed.querySelector(`.story[data-id="${id}"]`);
    if (card) {
      card.classList.remove('is-unread');
      card.classList.add('is-read');
      const status = card.querySelector('.story-state');
      if (status) status.textContent = '已读';
      const badge = card.querySelector('.badge-updated');
      if (badge) badge.remove();
      const dismiss = card.querySelector('.story-dismiss');
      if (dismiss) dismiss.remove();
    }
    renderLedger();
  }

  function discardItem(id) {
    const item = state.itemsById.get(id);
    if (!item || isRead(item)) return;
    markRead(id);
    toast('已弃读');
  }

  /* ---------- 站内阅读窗 ---------- */

  function openReader(id) {
    const item = state.itemsById.get(id);
    if (!item) return;
    const url = safeUrl(item.url);
    if (url === '#') {
      toast('这条内容的原文链接不可用');
      return;
    }

    dom.readerSource.textContent = item.source || '未知来源';
    dom.readerTitle.textContent = item.title;
    dom.readerFrame.title = item.title;
    dom.readerExternal.href = url;
    dom.readerFrame.src = url;
    if (!dom.reader.open) dom.reader.showModal();
  }

  function closeReader() {
    if (dom.reader.open) dom.reader.close();
  }

  function closeOnBackdrop(dialog) {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  }

  /* ---------- 加载 ---------- */

  function setLoading(loading) {
    state.loading = loading;
    dom.refresh.classList.toggle('is-spinning', loading);
    dom.refresh.disabled = loading;
    if (loading && !state.data) {
      dom.skeleton.hidden = false;
      dom.empty.hidden = true;
    }
  }

  async function loadData({ manual = false, silent = false } = {}) {
    if (state.loading) return;
    setLoading(true);
    const previousGenerated = state.data?.generatedAt;

    try {
      const response = await fetch(`${DATA_ENDPOINT}?t=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!data || !Array.isArray(data.items)) throw new Error('数据格式不正确');

      state.data = data;
      state.itemsById = new Map(data.items.filter((item) => item?.id).map((item) => [item.id, item]));
      state.lastLoaded = Date.now();
      state.displayLimit = RENDER_BATCH;

      if (state.category !== '全部' && !data.items.some((item) => item.category === state.category)) {
        state.category = '全部';
      }

      renderAll();

      const changed = previousGenerated && previousGenerated !== data.generatedAt;
      if (manual) toast(changed ? '简报已更新' : '已经是最新内容');
      else if (silent && changed) toast('简报已更新');
    } catch (error) {
      console.error('[晨昏线] 数据读取失败', error);
      dom.skeleton.hidden = true;
      if (!state.data) {
        dom.feed.replaceChildren();
        setEmptyState(
          'CONNECTION LOST',
          '暂时没有连上编辑部',
          '新闻数据读取失败，请检查网络后重试。已读记录保存在本地，不会受到影响。',
          '重新载入',
          () => loadData({ manual: true }),
        );
        dom.ledgerLeft.textContent = '数据暂不可用';
        dom.ledgerRight.textContent = '';
      } else if (manual) {
        toast('刷新失败，请稍后再试');
      }
    } finally {
      setLoading(false);
    }
  }

  function toast(message) {
    dom.toast.textContent = message;
    dom.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      dom.toast.hidden = true;
    }, 2600);
  }

  /* ---------- 事件 ---------- */

  dom.tabs.addEventListener('click', (event) => {
    const button = event.target.closest('.tab');
    if (!button) return;
    state.category = button.dataset.cat || '全部';
    state.displayLimit = RENDER_BATCH;
    setActiveTab();
    renderLedger();
    renderFeed();
  });

  dom.search.addEventListener('input', () => {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      state.query = dom.search.value;
      state.displayLimit = RENDER_BATCH;
      renderLedger();
      renderFeed();
    }, 120);
  });

  dom.unreadToggle.addEventListener('click', () => {
    state.unreadOnly = !state.unreadOnly;
    state.displayLimit = RENDER_BATCH;
    dom.unreadToggle.setAttribute('aria-pressed', String(state.unreadOnly));
    renderLedger();
    renderFeed();
  });

  dom.refresh.addEventListener('click', () => loadData({ manual: true }));

  dom.settings.addEventListener('click', () => {
    syncSettingsUI();
    if (!dom.settingsDialog.open) dom.settingsDialog.showModal();
  });

  dom.settingsClose.addEventListener('click', () => dom.settingsDialog.close());

  dom.settingsDialog.addEventListener('change', (event) => {
    const input = event.target.closest('input');
    if (!input) return;
    if (input.name === 'reading-mode') {
      state.settings.readingMode = input.value === 'tab' ? 'tab' : 'iframe';
    } else if (input.name === 'theme') {
      state.settings.theme = input.value === 'dark' ? 'dark' : 'light';
      applyTheme();
    }
    saveSettings();
  });

  dom.readerClose.addEventListener('click', closeReader);
  dom.reader.addEventListener('close', () => {
    dom.readerFrame.src = 'about:blank';
  });
  closeOnBackdrop(dom.reader);
  closeOnBackdrop(dom.settingsDialog);

  dom.feed.addEventListener('click', (event) => {
    const loadMore = event.target.closest('.load-more');
    if (loadMore) {
      state.displayLimit += RENDER_BATCH;
      renderFeed();
      return;
    }

    const dismiss = event.target.closest('.story-dismiss');
    if (dismiss) {
      const article = dismiss.closest('.story');
      if (article?.dataset.id) discardItem(article.dataset.id);
      return;
    }

    const link = event.target.closest('a.story-link');
    if (!link) return;
    const article = link.closest('.story');
    const id = article?.dataset.id;
    if (!id) return;

    markRead(id);

    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    const item = state.itemsById.get(id);
    if (state.settings.readingMode === 'iframe' && !shouldOpenInTab(item)) {
      event.preventDefault();
      openReader(id);
    }
  });

  dom.feed.addEventListener('auxclick', (event) => {
    if (event.button !== 1) return;
    const link = event.target.closest('a.story-link');
    if (!link) return;
    const article = link.closest('.story');
    if (article?.dataset.id) markRead(article.dataset.id);
  });

  document.addEventListener('keydown', (event) => {
    if (document.querySelector('dialog[open]')) return;

    const target = event.target;
    const typing = target && (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable
    );

    if (event.key === '/' && !typing) {
      event.preventDefault();
      dom.search.focus();
      return;
    }

    if (event.key === 'Escape' && document.activeElement === dom.search) {
      if (dom.search.value) {
        dom.search.value = '';
        state.query = '';
        renderLedger();
        renderFeed();
      } else {
        dom.search.blur();
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.lastLoaded && Date.now() - state.lastLoaded > 10 * 60_000) {
      loadData({ silent: true });
    }
  });

  setInterval(() => {
    if (!document.hidden && state.lastLoaded && Date.now() - state.lastLoaded > 30 * 60_000) {
      loadData({ silent: true });
    }
  }, 5 * 60_000);

  /* ---------- 启动 ---------- */

  const now = new Date();
  dom.today.textContent = `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 · ${weekday(now)}`;
  dom.year.textContent = now.getFullYear();
  renderNextRun();
  setInterval(renderNextRun, 60_000);

  pruneRead();
  applyTheme();
  syncSettingsUI();
  loadData();
})();
