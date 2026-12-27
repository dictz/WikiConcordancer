(() => {
  'use strict';

  const FIRST_CHUNK_SIZE = 256 * 1024; // 256 KB for instant initial hits
  const CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB
  const MAX_SINGLE_READ = 4 * 1024 * 1024; // 4 MB per readChunk call (safe under 8 MB bridge cap)
  const PAGE_SIZE = 20;
  const MAX_HISTORY_ITEMS = 1000;
  const STORAGE_ACTIVE_LANG = 'wc_active_lang';

  const state = {
    databases: [],
    activeLangId: localStorage.getItem(STORAGE_ACTIVE_LANG) || '',
    currentView: 'search',
    previousView: 'search',
    searchScrollY: 0,

    // Active search session state
    search: {
      query: '',
      mode: 'text',
      onePerArticle: true,
      caseSensitive: false,
      regex: null,
      langId: '',
      nextByteOffset: 0,
      totalBytes: 0,
      eof: false,
      isRunning: false,
      abortController: null,
      resultsCount: 0,
      pendingMatches: []
    },

    // Current article match navigation
    article: {
      marks: [],
      activeIndex: -1
    },

    // History state
    historyItems: [],
    selectedHistoryIds: new Set()
  };

  // --- DOM REFERENCES ---
  const dom = {
    menuBackdrop: document.getElementById('menuBackdrop'),
    topDrawer: document.getElementById('topDrawer'),
    btnOpenMenu: document.getElementById('btnOpenMenu'),
    btnCloseMenu: document.getElementById('btnCloseMenu'),
    drawerDbSummary: document.getElementById('drawerDbSummary'),
    navDatabases: document.getElementById('navDatabases'),
    drawerDbBadge: document.getElementById('drawerDbBadge'),
    navHistory: document.getElementById('navHistory'),
    drawerHistoryBadge: document.getElementById('drawerHistoryBadge'),

    viewSearch: document.getElementById('viewSearch'),
    btnActiveDbPill: document.getElementById('btnActiveDbPill'),
    searchForm: document.getElementById('searchForm'),
    searchInput: document.getElementById('searchInput'),
    btnClearInput: document.getElementById('btnClearInput'),
    btnSearchAction: document.getElementById('btnSearchAction'),
    chkOnePerArticle: document.getElementById('chkOnePerArticle'),
    chkCaseSensitive: document.getElementById('chkCaseSensitive'),
    searchStatusBar: document.getElementById('searchStatusBar'),
    searchResultsList: document.getElementById('searchResultsList'),
    searchFooter: document.getElementById('searchFooter'),
    btnSearchFurther: document.getElementById('btnSearchFurther'),

    viewArticle: document.getElementById('viewArticle'),
    btnArticleBack: document.getElementById('btnArticleBack'),
    articleLangBadge: document.getElementById('articleLangBadge'),
    articleHeaderTitle: document.getElementById('articleHeaderTitle'),
    btnOpenOnline: document.getElementById('btnOpenOnline'),
    articleBodyTitle: document.getElementById('articleBodyTitle'),
    articleMetaInfo: document.getElementById('articleMetaInfo'),
    articleBodyText: document.getElementById('articleBodyText'),
    matchNavigator: document.getElementById('matchNavigator'),
    matchCounter: document.getElementById('matchCounter'),
    btnPrevMatch: document.getElementById('btnPrevMatch'),
    btnNextMatch: document.getElementById('btnNextMatch'),

    viewHistory: document.getElementById('viewHistory'),
    btnHistoryBack: document.getElementById('btnHistoryBack'),
    historyHeaderTitle: document.getElementById('historyHeaderTitle'),
    btnHistoryAction: document.getElementById('btnHistoryAction'),
    historyList: document.getElementById('historyList'),

    viewDatabases: document.getElementById('viewDatabases'),
    btnDatabasesBack: document.getElementById('btnDatabasesBack'),
    btnOpenDumpManager: document.getElementById('btnOpenDumpManager'),
    databasesList: document.getElementById('databasesList')
  };

  // --- INDEXEDDB HISTORY STORE ---
  const HistoryDB = {
    dbPromise: null,

    open() {
      if (this.dbPromise) return this.dbPromise;
      this.dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open('wiki_concordancer_db', 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('history')) {
            const store = db.createObjectStore('history', { keyPath: 'id' });
            store.createIndex('viewedAt', 'viewedAt', { unique: false });
            store.createIndex('langId', 'langId', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
      });
      return this.dbPromise;
    },

    async getAll() {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('history', 'readonly');
        const store = tx.objectStore('history');
        const req = store.getAll();
        req.onsuccess = () => {
          const list = Array.isArray(req.result) ? req.result : [];
          list.sort((a, b) => (b.viewedAt || 0) - (a.viewedAt || 0));
          resolve(list);
        };
        req.onerror = () => reject(req.error);
      });
    },

    async add(entry) {
      const db = await this.open();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('history', 'readwrite');
        tx.objectStore('history').put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });

      const all = await this.getAll();
      if (all.length > MAX_HISTORY_ITEMS) {
        const toDelete = all.slice(MAX_HISTORY_ITEMS).map((item) => item.id);
        await this.deleteMany(toDelete);
        return all.slice(0, MAX_HISTORY_ITEMS);
      }
      return all;
    },

    async deleteMany(ids) {
      if (!ids || !ids.length) return;
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('history', 'readwrite');
        const store = tx.objectStore('history');
        for (const id of ids) {
          store.delete(id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },

    async clear() {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('history', 'readwrite');
        tx.objectStore('history').clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },

    async syncWithDatabases(databases) {
      const validMap = new Map();
      for (const d of databases) {
        if (d.ready) {
          validMap.set(d.langId, Number(d.updatedAtMillis || d.articlesLastModified || 0));
        }
      }
      const all = await this.getAll();
      const staleIds = [];
      for (const item of all) {
        if (!validMap.has(item.langId)) {
          staleIds.push(item.id);
          continue;
        }
        const currentStamp = validMap.get(item.langId);
        if (currentStamp > 0 && item.dbUpdatedAt > 0 && item.dbUpdatedAt !== currentStamp) {
          staleIds.push(item.id);
        }
      }
      if (staleIds.length > 0) {
        await this.deleteMany(staleIds);
        return this.getAll();
      }
      return all;
    }
  };

  // --- PATTERN COMPILATION & TEXT MATCHING ---
  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildSearchRegex(query, mode, caseSensitive) {
    const flags = caseSensitive ? 'gu' : 'giu';
    if (mode === 'regex') {
      const rx = new RegExp(query, flags);
      if (rx.test('')) {
        throw new Error('Regular expression matches empty string.');
      }
      rx.lastIndex = 0;
      return rx;
    }
    const escaped = escapeRegex(query);
    if (mode === 'startsWith') {
      return new RegExp(`(?:^|(?<=[\\s\\p{P}]))(?:${escaped})`, flags);
    }
    if (mode === 'word') {
      return new RegExp(`(?:^|(?<=[\\s\\p{P}]))(?:${escaped})(?:$|(?=[\\s\\p{P}]))`, flags);
    }
    return new RegExp(escaped, flags);
  }

  function findAllMatches(text, baseRegex, maxCount) {
    if (!text) return [];
    const rx = new RegExp(baseRegex.source, baseRegex.flags);
    const matches = [];
    let m;
    while ((m = rx.exec(text)) !== null) {
      if (m[0].length === 0) {
        rx.lastIndex += 1;
        continue;
      }
      matches.push({ start: m.index, end: m.index + m[0].length, value: m[0] });
      if (maxCount && matches.length >= maxCount) break;
    }
    return matches;
  }

  function createSnippetFragment(text, matchStart, matchEnd, radius = 85) {
    const start = Math.max(0, matchStart - radius);
    const end = Math.min(text.length, matchEnd + radius);
    const frag = document.createDocumentFragment();

    const prefix = (start > 0 ? '…' : '') + text.slice(start, matchStart).replace(/\s+/g, ' ');
    const matched = text.slice(matchStart, matchEnd);
    const suffix = text.slice(matchEnd, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '');

    if (prefix) frag.appendChild(document.createTextNode(prefix));
    const mark = document.createElement('mark');
    mark.textContent = matched;
    frag.appendChild(mark);
    if (suffix) frag.appendChild(document.createTextNode(suffix));

    return frag;
  }

  // --- STREAMING SEARCH ENGINE (BYTE-EXACT CHUNKS & INSTANT RENDERING) ---
  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let idx = 0;
    let val = bytes;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  function formatPercent(offset, total) {
    if (!total || total <= 0) return '0.0%';
    const pct = Math.min(100, (offset / total) * 100);
    return `${pct.toFixed(1)}%`;
  }

  function setSearchStatus(msg, isError = false) {
    if (!msg) {
      dom.searchStatusBar.classList.add('hidden');
      dom.searchStatusBar.textContent = '';
      dom.searchStatusBar.classList.remove('error');
      return;
    }
    dom.searchStatusBar.textContent = msg;
    dom.searchStatusBar.classList.toggle('error', isError);
    dom.searchStatusBar.classList.remove('hidden');
  }

  function updateSearchControlsUI() {
    const running = state.search.isRunning;
    dom.btnSearchAction.textContent = running ? 'Stop' : 'Search';
    dom.btnSearchAction.classList.toggle('danger-btn', running);
    dom.btnSearchAction.classList.toggle('primary-btn', !running);

    if (state.search.resultsCount > 0 || state.search.pendingMatches.length > 0 || state.search.nextByteOffset > 0) {
      dom.searchFooter.classList.remove('hidden');
      const pctText = formatPercent(state.search.nextByteOffset, state.search.totalBytes);
      if (running) {
        dom.btnSearchFurther.disabled = true;
        dom.btnSearchFurther.textContent = `Searching… (${pctText})`;
      } else if (state.search.eof && state.search.pendingMatches.length === 0) {
        dom.btnSearchFurther.disabled = true;
        dom.btnSearchFurther.textContent = `End of database (100%)`;
      } else {
        dom.btnSearchFurther.disabled = false;
        dom.btnSearchFurther.textContent = `Search further (${pctText})`;
      }
    } else {
      dom.searchFooter.classList.add('hidden');
    }
  }

  function renderResultCards(items) {
    const frag = document.createDocumentFragment();
    for (const item of items) {
      state.search.resultsCount += 1;
      const card = document.createElement('article');
      card.className = 'card';

      const header = document.createElement('div');
      header.className = 'result-card-header';

      const titleEl = document.createElement('h3');
      titleEl.className = 'result-title';
      titleEl.textContent = item.title;

      const idxEl = document.createElement('span');
      idxEl.className = 'result-index';
      idxEl.textContent = `#${state.search.resultsCount}`;

      header.appendChild(titleEl);
      header.appendChild(idxEl);

      const snippetEl = document.createElement('p');
      snippetEl.className = 'result-snippet';
      snippetEl.appendChild(createSnippetFragment(item.sourceText, item.matchStart, item.matchEnd));

      const actions = document.createElement('div');
      actions.className = 'result-actions';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'open-article-link';
      openBtn.textContent = 'Open full article →';
      openBtn.addEventListener('click', () => {
        openArticleFromSearch(item);
      });

      actions.appendChild(openBtn);
      card.appendChild(header);
      card.appendChild(snippetEl);
      card.appendChild(actions);
      frag.appendChild(card);
    }
    dom.searchResultsList.appendChild(frag);
  }

  function stopActiveSearch() {
    if (state.search.abortController) {
      state.search.abortController.abort();
      state.search.abortController = null;
    }
    state.search.isRunning = false;
    updateSearchControlsUI();
  }

  function resetSearchSession() {
    stopActiveSearch();
    state.search.nextByteOffset = 0;
    state.search.totalBytes = 0;
    state.search.eof = false;
    state.search.resultsCount = 0;
    state.search.pendingMatches = [];
    state.search.regex = null;
    dom.searchResultsList.innerHTML = '';
    dom.searchFooter.classList.add('hidden');
    setSearchStatus('');
  }

  async function startNewSearch() {
    resetSearchSession();

    const activeDb = getActiveDatabase();
    if (!activeDb || !activeDb.ready) {
      setSearchStatus('No ready database selected. Open Databases to select or download one.', true);
      return;
    }

    const rawQuery = dom.searchInput.value;
    if (!rawQuery || !rawQuery.trim()) {
      setSearchStatus('Enter a search query.', true);
      return;
    }

    const mode = document.querySelector('input[name="searchMode"]:checked')?.value || 'text';
    const onePerArticle = dom.chkOnePerArticle.checked;
    const caseSensitive = dom.chkCaseSensitive.checked;

    let compiledRegex;
    try {
      compiledRegex = buildSearchRegex(rawQuery, mode, caseSensitive);
    } catch (err) {
      setSearchStatus(`Invalid pattern: ${err.message}`, true);
      return;
    }

    state.search = {
      query: rawQuery,
      mode,
      onePerArticle,
      caseSensitive,
      regex: compiledRegex,
      langId: activeDb.langId,
      nextByteOffset: 0,
      totalBytes: Number(activeDb.articlesSize || 0),
      eof: false,
      isRunning: false,
      abortController: null,
      resultsCount: 0,
      pendingMatches: []
    };

    await runSearchBatch();
  }

  async function runSearchBatch() {
    if (state.search.isRunning) return;

    if (state.search.pendingMatches.length >= PAGE_SIZE) {
      const batch = state.search.pendingMatches.splice(0, PAGE_SIZE);
      renderResultCards(batch);
      const pctText = formatPercent(state.search.nextByteOffset, state.search.totalBytes);
      if (state.search.eof && state.search.pendingMatches.length === 0) {
        setSearchStatus(`Search complete: ${state.search.resultsCount} matches found (100%)`);
      } else {
        setSearchStatus(`Showing ${state.search.resultsCount} matches (${pctText} scanned)`);
      }
      updateSearchControlsUI();
      return;
    }

    if (state.search.eof) {
      if (state.search.pendingMatches.length > 0) {
        const rest = state.search.pendingMatches.splice(0, PAGE_SIZE);
        renderResultCards(rest);
      }
      setSearchStatus(
        state.search.resultsCount > 0
          ? `Search complete: ${state.search.resultsCount} matches found (100%)`
          : 'No matches found in the entire database.'
      );
      updateSearchControlsUI();
      return;
    }

    const ctrl = new AbortController();
    state.search.abortController = ctrl;
    state.search.isRunning = true;
    updateSearchControlsUI();

    let shownInThisBatch = 0;

    if (state.search.pendingMatches.length > 0) {
      const initialFlush = state.search.pendingMatches.splice(0, PAGE_SIZE);
      shownInThisBatch += initialFlush.length;
      renderResultCards(initialFlush);
    }

    const lineDecoder = new TextDecoder('utf-8');
    let cursorByteOffset = state.search.nextByteOffset;
    let carryBytes = new Uint8Array(0);

    const canFastPrefilter =
      (state.search.mode === 'text' || state.search.mode === 'startsWith' || state.search.mode === 'word') &&
      !state.search.caseSensitive &&
      /^[\x20-\x7E]+$/.test(state.search.query);
    const lowerQuery = canFastPrefilter ? state.search.query.toLowerCase() : '';

    try {
      while (!state.search.eof && shownInThisBatch < PAGE_SIZE) {
        if (ctrl.signal.aborted) break;

        const pctNow = formatPercent(cursorByteOffset, state.search.totalBytes);
        setSearchStatus(
          `Searching ${state.search.langId.toUpperCase()}… ${pctNow} (${state.search.resultsCount} found)`
        );
        updateSearchControlsUI();

        const readLen = cursorByteOffset === 0 ? FIRST_CHUNK_SIZE : CHUNK_SIZE;
        const chunk = await WorkspaceAPI.wikiDump.readChunk(
          state.search.langId,
          'articles',
          cursorByteOffset,
          readLen,
          'bytes'
        );

        if (ctrl.signal.aborted) break;

        if (!chunk || chunk.bytesRead <= 0) {
          state.search.eof = true;
          state.search.nextByteOffset = cursorByteOffset;
          break;
        }

        state.search.totalBytes = Number(chunk.totalSize || state.search.totalBytes);
        const rawBytes = chunk.data;

        let buffer;
        const bufferBaseOffset = cursorByteOffset - carryBytes.length;
        if (carryBytes.length > 0) {
          buffer = new Uint8Array(carryBytes.length + rawBytes.length);
          buffer.set(carryBytes, 0);
          buffer.set(rawBytes, carryBytes.length);
          carryBytes = new Uint8Array(0);
        } else {
          buffer = rawBytes;
        }

        const chunkHitsToRender = [];
        let lineStart = 0;

        while (lineStart < buffer.length) {
          const nlIndex = buffer.indexOf(0x0A, lineStart);
          if (nlIndex === -1 && !chunk.eof) {
            carryBytes = buffer.slice(lineStart);
            break;
          }

          const lineEnd = nlIndex === -1 ? buffer.length : nlIndex;
          const recordStartOffset = bufferBaseOffset + lineStart;
          const recordByteLength = lineEnd - lineStart;
          lineStart = nlIndex === -1 ? buffer.length : nlIndex + 1;

          if (recordByteLength <= 0) continue;

          const lineBytes = buffer.subarray(
            recordStartOffset - bufferBaseOffset,
            recordStartOffset - bufferBaseOffset + recordByteLength
          );
          const line = lineDecoder.decode(lineBytes);

          if (!line.trim()) continue;
          if (canFastPrefilter && !line.toLowerCase().includes(lowerQuery)) continue;

          let row;
          try {
            row = JSON.parse(line);
          } catch (_) {
            continue;
          }

          const title = typeof row.ti === 'string' ? row.ti : '';
          const text = typeof row.te === 'string' ? row.te : '';
          if (!text) continue;

          const maxPerArticle = state.search.onePerArticle ? 1 : 0;
          const bodyMatches = findAllMatches(text, state.search.regex, maxPerArticle);
          for (const m of bodyMatches) {
            const hit = {
              langId: state.search.langId,
              title: title || '(Untitled)',
              offset: recordStartOffset,
              length: recordByteLength,
              sourceText: text,
              matchStart: m.start,
              matchEnd: m.end
            };
            if (shownInThisBatch + chunkHitsToRender.length < PAGE_SIZE) {
              chunkHitsToRender.push(hit);
            } else {
              state.search.pendingMatches.push(hit);
            }
          }
        }

        cursorByteOffset += chunk.bytesRead;
        state.search.nextByteOffset = cursorByteOffset - carryBytes.length;
        if (chunk.eof) {
          state.search.eof = true;
        }

        if (chunkHitsToRender.length > 0) {
          shownInThisBatch += chunkHitsToRender.length;
          renderResultCards(chunkHitsToRender);
        }
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setSearchStatus(`Search error: ${err.message}`, true);
      }
    } finally {
      state.search.isRunning = false;
      state.search.abortController = null;
    }

    const totalShown = state.search.resultsCount;
    const pctText = formatPercent(state.search.nextByteOffset, state.search.totalBytes);
    if (state.search.eof && state.search.pendingMatches.length === 0) {
      setSearchStatus(
        totalShown > 0
          ? `Search complete: ${totalShown} matches found (100%)`
          : 'No matches found in the entire database.'
      );
    } else {
      setSearchStatus(`Showing ${totalShown} matches (${pctText} scanned)`);
    }

    updateSearchControlsUI();
  }

  // --- FULL ARTICLE VIEW & MATCH NAVIGATOR ---
  async function readExactArticleText(langId, offset, totalLength) {
    if (totalLength <= MAX_SINGLE_READ) {
      const chunk = await WorkspaceAPI.wikiDump.readChunk(langId, 'articles', offset, totalLength, 'text');
      return (chunk && typeof chunk.data === 'string') ? chunk.data.trim() : '';
    }

    const fullBuffer = new Uint8Array(totalLength);
    let received = 0;
    while (received < totalLength) {
      const toRead = Math.min(MAX_SINGLE_READ, totalLength - received);
      const chunk = await WorkspaceAPI.wikiDump.readChunk(
        langId,
        'articles',
        offset + received,
        toRead,
        'bytes'
      );
      if (!chunk || chunk.bytesRead <= 0) break;
      fullBuffer.set(chunk.data.subarray(0, chunk.bytesRead), received);
      received += chunk.bytesRead;
    }
    return new TextDecoder('utf-8').decode(fullBuffer.subarray(0, received)).trim();
  }

  function renderHighlightedParagraphs(container, text, regex) {
    container.innerHTML = '';
    const paragraphs = text.split(/\n+/);
    const frag = document.createDocumentFragment();

    for (const para of paragraphs) {
      const trimmed = para.trim();
      if (!trimmed) continue;
      const p = document.createElement('p');

      if (!regex) {
        p.textContent = trimmed;
        frag.appendChild(p);
        continue;
      }

      const matches = findAllMatches(trimmed, regex, 0);
      if (matches.length === 0) {
        p.textContent = trimmed;
        frag.appendChild(p);
        continue;
      }

      let lastIdx = 0;
      for (const m of matches) {
        if (m.start > lastIdx) {
          p.appendChild(document.createTextNode(trimmed.slice(lastIdx, m.start)));
        }
        const mark = document.createElement('mark');
        mark.textContent = trimmed.slice(m.start, m.end);
        p.appendChild(mark);
        lastIdx = m.end;
      }
      if (lastIdx < trimmed.length) {
        p.appendChild(document.createTextNode(trimmed.slice(lastIdx)));
      }
      frag.appendChild(p);
    }

    container.appendChild(frag);
  }

  function updateMatchNavigatorUI() {
    const marks = state.article.marks;
    if (!marks || marks.length === 0) {
      dom.matchNavigator.classList.add('hidden');
      return;
    }
    dom.matchNavigator.classList.remove('hidden');
    dom.matchCounter.textContent = `${state.article.activeIndex + 1} / ${marks.length}`;
  }

  function focusMatchAt(index) {
    const marks = state.article.marks;
    if (!marks || marks.length === 0) return;

    if (state.article.activeIndex >= 0 && marks[state.article.activeIndex]) {
      marks[state.article.activeIndex].classList.remove('active-match');
    }

    const wrapped = ((index % marks.length) + marks.length) % marks.length;
    state.article.activeIndex = wrapped;
    const currentMark = marks[wrapped];
    currentMark.classList.add('active-match');
    currentMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateMatchNavigatorUI();
  }

  async function openArticleView({ langId, title, offset, length, query, mode, caseSensitive, fromView }) {
    if (fromView === 'search') {
      state.searchScrollY = window.scrollY || 0;
    }

    showView('article', fromView);

    dom.articleLangBadge.textContent = langId.toUpperCase();
    dom.articleHeaderTitle.textContent = title || 'Loading…';
    dom.articleBodyTitle.textContent = title || 'Loading…';
    dom.articleMetaInfo.textContent = 'Loading article…';
    dom.articleBodyText.innerHTML = '';
    dom.matchNavigator.classList.add('hidden');

    const wikiSlug = encodeURIComponent((title || '').replace(/ /g, '_'));
    dom.btnOpenOnline.href = `https://${encodeURIComponent(langId)}.wikipedia.org/wiki/${wikiSlug}`;

    try {
      const rawLine = await readExactArticleText(langId, offset, length);
      if (!rawLine) {
        throw new Error('Article record could not be read at the stored offset.');
      }

      const record = JSON.parse(rawLine);
      const fullTitle = typeof record.ti === 'string' && record.ti ? record.ti : title;
      const fullText = typeof record.te === 'string' ? record.te : '';
      const qid = typeof record.iq === 'string' && record.iq ? ` • Wikidata: ${record.iq}` : '';

      dom.articleHeaderTitle.textContent = fullTitle;
      dom.articleBodyTitle.textContent = fullTitle;
      dom.articleMetaInfo.textContent = `Page ID: ${record.id ?? 'n/a'}${qid} • ${fullText.length.toLocaleString()} chars`;

      const updatedSlug = encodeURIComponent(fullTitle.replace(/ /g, '_'));
      dom.btnOpenOnline.href = `https://${encodeURIComponent(langId)}.wikipedia.org/wiki/${updatedSlug}`;

      let rx = null;
      if (query && query.trim()) {
        try {
          rx = buildSearchRegex(query, mode || 'text', !!caseSensitive);
        } catch (_) {
          rx = null;
        }
      }

      renderHighlightedParagraphs(dom.articleBodyText, fullText, rx);

      const marks = Array.from(dom.articleBodyText.querySelectorAll('mark'));
      state.article.marks = marks;
      state.article.activeIndex = -1;

      if (marks.length > 0) {
        focusMatchAt(0);
      } else {
        updateMatchNavigatorUI();
        window.scrollTo(0, 0);
      }

      const dbMeta = state.databases.find((d) => d.langId === langId);
      const dbStamp = Number(dbMeta?.updatedAtMillis || dbMeta?.articlesLastModified || 0);

      state.historyItems = await HistoryDB.add({
        id: `${langId}:${offset}`,
        langId,
        dbUpdatedAt: dbStamp,
        title: fullTitle,
        offset,
        length,
        viewedAt: Date.now(),
        query: query || '',
        searchMode: mode || 'text',
        caseSensitive: !!caseSensitive
      });
      updateMenuUI();
    } catch (err) {
      dom.articleMetaInfo.textContent = 'Error';
      dom.articleBodyText.textContent = `Failed to load article: ${err.message}`;
    }
  }

  function openArticleFromSearch(hit) {
    openArticleView({
      langId: hit.langId,
      title: hit.title,
      offset: hit.offset,
      length: hit.length,
      query: state.search.query,
      mode: state.search.mode,
      caseSensitive: state.search.caseSensitive,
      fromView: 'search'
    });
  }

  // --- HISTORY VIEW ---
  function formatDateTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (_) {
      return '';
    }
  }

  function updateHistoryActionButton() {
    const selectedCount = state.selectedHistoryIds.size;
    dom.historyHeaderTitle.textContent = `History (${state.historyItems.length} / ${MAX_HISTORY_ITEMS})`;
    if (selectedCount > 0) {
      dom.btnHistoryAction.textContent = `Delete selected (${selectedCount})`;
    } else {
      dom.btnHistoryAction.textContent = 'Clear all';
    }
    dom.btnHistoryAction.disabled = state.historyItems.length === 0;
  }

  function renderHistoryList() {
    state.selectedHistoryIds.clear();
    updateHistoryActionButton();
    dom.historyList.innerHTML = '';

    if (state.historyItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = '<h3>History is empty</h3><p>Opened articles from search results will appear here.</p>';
      dom.historyList.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of state.historyItems) {
      const card = document.createElement('div');
      card.className = 'card history-card';

      const checkWrap = document.createElement('label');
      checkWrap.className = 'history-check-wrap';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('aria-label', `Select ${item.title}`);
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedHistoryIds.add(item.id);
        else state.selectedHistoryIds.delete(item.id);
        updateHistoryActionButton();
      });
      checkWrap.appendChild(cb);

      const body = document.createElement('div');
      body.className = 'history-body';

      const titleBtn = document.createElement('button');
      titleBtn.type = 'button';
      titleBtn.className = 'history-title-btn';
      titleBtn.textContent = item.title;
      titleBtn.addEventListener('click', () => {
        openArticleView({
          langId: item.langId,
          title: item.title,
          offset: item.offset,
          length: item.length,
          query: item.query,
          mode: item.searchMode,
          caseSensitive: item.caseSensitive,
          fromView: 'history'
        });
      });

      const meta = document.createElement('div');
      meta.className = 'history-meta';

      const langSpan = document.createElement('span');
      langSpan.className = 'lang-tag';
      langSpan.textContent = item.langId.toUpperCase();

      const dateSpan = document.createElement('span');
      dateSpan.textContent = formatDateTime(item.viewedAt);

      meta.appendChild(langSpan);
      meta.appendChild(dateSpan);

      if (item.query) {
        const qBadge = document.createElement('span');
        qBadge.className = 'query-badge';
        const modeLabel =
          item.searchMode === 'regex' ? 'regex: ' :
          item.searchMode === 'startsWith' ? 'starts: ' :
          item.searchMode === 'word' ? 'word: ' : '';
        qBadge.textContent = `${modeLabel}${item.query}`;
        meta.appendChild(qBadge);
      }

      body.appendChild(titleBtn);
      body.appendChild(meta);
      card.appendChild(checkWrap);
      card.appendChild(body);
      frag.appendChild(card);
    }

    dom.historyList.appendChild(frag);
  }

  async function handleHistoryActionClick() {
    const selectedCount = state.selectedHistoryIds.size;
    if (selectedCount > 0) {
      const ids = Array.from(state.selectedHistoryIds);
      await HistoryDB.deleteMany(ids);
      state.historyItems = await HistoryDB.getAll();
      updateMenuUI();
      renderHistoryList();
      return;
    }

    if (state.historyItems.length === 0) return;
    if (!confirm('Clear all reading history?')) return;

    await HistoryDB.clear();
    state.historyItems = [];
    updateMenuUI();
    renderHistoryList();
  }

  // --- DATABASES VIEW & MENU ---
  function getActiveDatabase() {
    if (!state.databases.length) return null;
    const found = state.databases.find((d) => d.langId === state.activeLangId && d.ready);
    if (found) return found;
    return state.databases.find((d) => d.ready) || null;
  }

  function setActiveLanguage(langId) {
    state.activeLangId = langId;
    localStorage.setItem(STORAGE_ACTIVE_LANG, langId);
    updateMenuUI();
  }

  function updateMenuUI() {
    const readyDbs = state.databases.filter((d) => d.ready);
    const active = getActiveDatabase();

    dom.drawerDbBadge.textContent = String(readyDbs.length);
    if (active) {
      dom.btnActiveDbPill.textContent = active.langId.toUpperCase();
      const countStr = active.articleCount ? `${Number(active.articleCount).toLocaleString()} articles` : formatBytes(active.articlesSize);
      const dateStr = active.dumpServerDate ? ` • ${active.dumpServerDate}` : '';
      dom.drawerDbSummary.textContent = `Active: ${active.langId.toUpperCase()} (${countStr}${dateStr})`;
    } else {
      dom.btnActiveDbPill.textContent = 'NONE';
      dom.drawerDbSummary.textContent = 'No database selected';
    }

    if (state.historyItems.length > 0) {
      dom.navHistory.classList.remove('hidden');
      dom.drawerHistoryBadge.textContent = String(state.historyItems.length);
    } else {
      dom.navHistory.classList.add('hidden');
    }
  }

  function renderDatabasesList() {
    const readyDbs = state.databases.filter((d) => d.ready);
    dom.btnDatabasesBack.classList.toggle('hidden', readyDbs.length === 0);
    dom.databasesList.innerHTML = '';

    if (state.databases.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML =
        '<h3>No Wikipedia databases installed</h3>' +
        '<p>Download a language dump via WikiDumpManager to start searching offline.</p>';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'primary-btn';
      btn.textContent = 'Open WikiDumpManager';
      btn.addEventListener('click', openNativeDumpManager);
      empty.appendChild(btn);
      dom.databasesList.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const db of state.databases) {
      const isSelected = db.ready && db.langId === state.activeLangId;
      const card = document.createElement('div');
      card.className = 'card db-card' + (isSelected ? ' active-db' : '') + (!db.ready ? ' not-ready' : '');

      const top = document.createElement('div');
      top.className = 'db-card-top';

      const title = document.createElement('span');
      title.className = 'db-lang-title';
      title.textContent = db.langId;

      const status = document.createElement('span');
      status.className = 'db-status-badge' + (db.ready ? ' ready' : '');
      status.textContent = !db.ready
        ? 'Not built'
        : db.isPartial
          ? 'Partial build'
          : isSelected
            ? 'Active'
            : 'Ready';

      top.appendChild(title);
      top.appendChild(status);

      const details = document.createElement('div');
      details.className = 'db-details';
      const lines = [];
      if (db.articleCount > 0) {
        lines.push(`Articles: ${Number(db.articleCount).toLocaleString()}`);
      }
      if (db.dumpServerDate) {
        lines.push(`Dump date: ${db.dumpServerDate}`);
      }
      lines.push(`Articles size: ${formatBytes(db.articlesSize)} (Total dir: ${formatBytes(db.dirSizeBytes)})`);
      details.textContent = lines.join(' • ');

      card.appendChild(top);
      card.appendChild(details);

      if (db.ready) {
        card.addEventListener('click', () => {
          const changed = state.activeLangId !== db.langId;
          setActiveLanguage(db.langId);
          if (changed) {
            resetSearchSession();
          }
          showView('search');
        });
      }

      frag.appendChild(card);
    }

    dom.databasesList.appendChild(frag);
  }

  async function refreshDatabasesAndHistory() {
    if (!window.WorkspaceAPI || !WorkspaceAPI.wikiDump) {
      setSearchStatus('WorkspaceAPI.wikiDump is unavailable in this environment.', true);
      return;
    }

    state.databases = await WorkspaceAPI.wikiDump.list();
    state.historyItems = await HistoryDB.syncWithDatabases(state.databases);

    const active = getActiveDatabase();
    if (active) {
      setActiveLanguage(active.langId);
    } else {
      state.activeLangId = '';
      updateMenuUI();
    }
  }

  async function openNativeDumpManager() {
    closeMenu();
    try {
      const updated = await WorkspaceAPI.wikiDump.openManager(['en', 'ru', 'simple']);
      state.databases = Array.isArray(updated) ? updated : await WorkspaceAPI.wikiDump.list();
      state.historyItems = await HistoryDB.syncWithDatabases(state.databases);

      const active = getActiveDatabase();
      if (active) {
        setActiveLanguage(active.langId);
      } else {
        state.activeLangId = '';
        updateMenuUI();
      }

      if (state.currentView === 'databases') {
        renderDatabasesList();
      } else if (state.currentView === 'history') {
        renderHistoryList();
      }
    } catch (err) {
      alert(`Failed to open WikiDumpManager: ${err.message}`);
    }
  }

  // --- NAVIGATION & DRAWER ---
  function openMenu() {
    updateMenuUI();
    dom.menuBackdrop.classList.remove('hidden');
    dom.topDrawer.classList.remove('hidden');
  }

  function closeMenu() {
    dom.menuBackdrop.classList.add('hidden');
    dom.topDrawer.classList.add('hidden');
  }

  function showView(viewName, fromView = null, pushHistory = true) {
    closeMenu();
    if (fromView) {
      state.previousView = fromView;
    } else if (state.currentView !== viewName) {
      state.previousView = state.currentView;
    }

    state.currentView = viewName;
    dom.viewSearch.classList.toggle('hidden', viewName !== 'search');
    dom.viewArticle.classList.toggle('hidden', viewName !== 'article');
    dom.viewHistory.classList.toggle('hidden', viewName !== 'history');
    dom.viewDatabases.classList.toggle('hidden', viewName !== 'databases');

    if (viewName === 'history') {
      renderHistoryList();
      window.scrollTo(0, 0);
    } else if (viewName === 'databases') {
      renderDatabasesList();
      window.scrollTo(0, 0);
    } else if (viewName === 'search') {
      window.scrollTo(0, state.searchScrollY || 0);
    }

    if (pushHistory && history.state?.view !== viewName) {
      history.pushState({ view: viewName }, '');
    }
  }

  function applyBackNavigation() {
    const readyDbs = state.databases.filter((d) => d.ready);
    if (readyDbs.length === 0) {
      showView('databases', null, false);
      return;
    }

    if (state.currentView === 'article') {
      const target = state.previousView === 'history' && state.historyItems.length > 0 ? 'history' : 'search';
      showView(target, null, false);
    } else {
      showView('search', null, false);
    }
  }

  function goBackFromSubpage() {
    if (history.state?.view && history.state.view !== 'search') {
      history.back();
      return;
    }
    applyBackNavigation();
  }

  // --- EVENT BINDINGS & INIT ---
  function bindEvents() {
    dom.btnOpenMenu.addEventListener('click', openMenu);
    dom.btnCloseMenu.addEventListener('click', closeMenu);
    dom.menuBackdrop.addEventListener('click', closeMenu);

    dom.navDatabases.addEventListener('click', () => showView('databases', 'search'));
    dom.navHistory.addEventListener('click', () => showView('history', 'search'));
    dom.btnActiveDbPill.addEventListener('click', () => showView('databases', 'search'));

    dom.searchInput.addEventListener('input', () => {
      const val = dom.searchInput.value;
      dom.btnClearInput.classList.toggle('hidden', val.length === 0);
      if (state.search.query && val !== state.search.query) {
        resetSearchSession();
      }
    });

    document.querySelectorAll('input[name="searchMode"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        if (state.search.resultsCount > 0 || state.search.pendingMatches.length > 0 || state.search.isRunning) {
          resetSearchSession();
        }
      });
    });

    dom.chkOnePerArticle.addEventListener('change', () => {
      if (state.search.resultsCount > 0 || state.search.pendingMatches.length > 0 || state.search.isRunning) {
        resetSearchSession();
      }
    });

    dom.chkCaseSensitive.addEventListener('change', () => {
      if (state.search.resultsCount > 0 || state.search.pendingMatches.length > 0 || state.search.isRunning) {
        resetSearchSession();
      }
    });

    dom.btnClearInput.addEventListener('click', () => {
      resetSearchSession();
      dom.searchInput.value = '';
      dom.btnClearInput.classList.add('hidden');
      dom.searchInput.focus();
    });

    dom.searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (state.search.isRunning) {
        stopActiveSearch();
      } else {
        startNewSearch();
      }
    });

    dom.btnSearchFurther.addEventListener('click', () => {
      runSearchBatch();
    });

    dom.btnArticleBack.addEventListener('click', goBackFromSubpage);
    dom.btnHistoryBack.addEventListener('click', goBackFromSubpage);
    dom.btnDatabasesBack.addEventListener('click', goBackFromSubpage);

    dom.btnPrevMatch.addEventListener('click', () => focusMatchAt(state.article.activeIndex - 1));
    dom.btnNextMatch.addEventListener('click', () => focusMatchAt(state.article.activeIndex + 1));

    dom.btnHistoryAction.addEventListener('click', handleHistoryActionClick);
    dom.btnOpenDumpManager.addEventListener('click', openNativeDumpManager);

    window.addEventListener('popstate', () => {
      if (!dom.topDrawer.classList.contains('hidden')) {
        closeMenu();
        return;
      }
      if (state.currentView !== 'search') {
        applyBackNavigation();
      }
    });
  }

  async function init() {
    bindEvents();
    history.replaceState({ view: 'search' }, '');

    try {
      await refreshDatabasesAndHistory();
      const readyDbs = state.databases.filter((d) => d.ready);
      if (readyDbs.length === 0) {
        showView('databases', null, false);
      } else {
        showView('search', null, false);
      }
    } catch (err) {
      setSearchStatus(`Initialization error: ${err.message}`, true);
    }
  }

  init();
})();
