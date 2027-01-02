(() => {
  if (globalThis.__TAI888_READER_CAPTURE_V209__) return;
  globalThis.__TAI888_READER_CAPTURE_V209__ = true;

  const policy = globalThis.Tai888CapturePolicy;
  const normalizer = globalThis.Tai888RowNormalizer;
  const liveNormalizerAvailable = Boolean(policy?.shouldKeepRecord && normalizer?.normalizeRowRecords);
  const clean = policy?.clean || (value => String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim());
  const READER_VERSION = '2.1.96';
  const pendingSeenCaptures = new Map();
  const lastSeenFingerprint = new Map();
  let seenSequence = 0;
  let seenCaptureReason = 'SCAN';
  function seenAckConfirmed(receipt) {
    return receipt?.queued === true && receipt.durable === true
      && Array.isArray(receipt.captureIds) && receipt.captureIds.length > 0
      && receipt.captureIds.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
  }
  async function persistSeenCapture(item) {
    if (item.saving || !pendingSeenCaptures.has(item.sequence)) return;
    item.saving = true;
    try {
      const local = (async () => globalThis.Tai888SeenStorage?.persist(item.evidence, { storage: chrome.storage?.local }))();
      // Send the full immutable evidence before awaiting local hashing/storage.
      // The worker now owns it even if this source frame closes during a write.
      const remote = (async () => chrome.runtime?.sendMessage({ type: 'TAI888_SEEN_CAPTURE', evidence: item.evidence }))();
      const receipts = await Promise.allSettled([local, remote]);
      const confirmed = receipts.some(result => result.status === 'fulfilled' && seenAckConfirmed(result.value));
      if (confirmed) pendingSeenCaptures.delete(item.sequence);
      else {
        item.nextAttemptAt = Date.now() + 5000;
        notifyBackground({ type: 'SEEN_CAPTURE_FAILURE', code: 'SEEN_LOCAL_SAVE_FAILED', pendingCount: pendingSeenCaptures.size, evidence: item.evidence });
      }
    } finally { item.saving = false; }
  }
  function publishSeenCapture(evidence, path) {
    if (!evidence) return;
    const fingerprint = JSON.stringify([evidence.sourceHost, evidence.pageUrl, evidence.league, evidence.tables]);
    const key = `${path}:${evidence.league}`;
    // Repeated DOM notifications without a sport-text change are noise. An
    // explicit SCAN is a new observation even when every price is unchanged.
    // A -> B -> A still enqueues three states, including on persistence failure.
    const mutationOnly = evidence.captureReasons?.includes('MUTATION') && !evidence.captureReasons.includes('SCAN');
    if (mutationOnly && lastSeenFingerprint.get(key) === fingerprint) return;
    lastSeenFingerprint.set(key, fingerprint);
    const item = { sequence: ++seenSequence, evidence, saving: false, nextAttemptAt: 0 };
    pendingSeenCaptures.set(item.sequence, item);
    void persistSeenCapture(item);
  }
  function seenMetadata(reason = seenCaptureReason) {
    const frameUrl = currentTai888PageUrl();
    let pageUrl = frameUrl;
    if (!pageUrl) {
      // about:blank/srcdoc descendants may inherit an actual Tai888 document.
      // Retain only a URL the browser exposes as its observed owner/referrer;
      // never construct an invented board path from an ancestor hostname.
      const candidates = [document.referrer];
      try {
        if (globalThis.parent && globalThis.parent !== globalThis) {
          const owner = globalThis.parent.location;
          const hint = /^#\/(?:BS|BB|FT)(?:$|[/?&])/i.test(owner.hash || '') ? owner.hash.match(/^#\/(?:BS|BB|FT)/i)[0] : '';
          candidates.push(`${owner.origin}${owner.pathname}${hint}`);
        }
      } catch {}
      for (const candidate of candidates) try {
        const observed = new URL(candidate);
        if (observed.protocol !== 'https:' || observed.username || observed.password || observed.port
          || observed.hostname !== 'tai888.in' && !observed.hostname.endsWith('.tai888.in')) continue;
        const hint = /^#\/(?:BS|BB|FT)(?:$|[/?&])/i.test(observed.hash) ? observed.hash.match(/^#\/(?:BS|BB|FT)/i)[0] : '';
        pageUrl = `${observed.origin}${observed.pathname}${hint}`; break;
      } catch {}
    }
    let sourceHost = tai888SourceHost();
    try { sourceHost = new URL(pageUrl).hostname; } catch {}
    return { sourceHost, pageUrl, ...(frameUrl ? { frameUrl } : {}), readerVersion: READER_VERSION,
      observedAt: new Date().toISOString(), captureReasons: [reason, 'PRE_NORMALIZATION'], completeCapture: false };
  }
  function publishSeenRecords(records, reason = seenCaptureReason) {
    try {
      const observed = globalThis.Tai888SeenEvidence?.collect(records, seenMetadata(reason), carrySoccerPaint) || [];
      for (const evidence of observed) publishSeenCapture(evidence, 'ROWS');
      return observed;
    } catch (error) { notifyBackground({ type: 'SEEN_CAPTURE_FAILURE', code: error?.code === 'SEEN_SOURCE_INVALID' ? 'SEEN_SOURCE_INVALID' : 'SEEN_CAPTURE_FAILED', pendingCount: pendingSeenCaptures.size }); }
  }
  function publishSeenSections(sections, league) {
    try {
      publishSeenCapture(globalThis.Tai888SeenEvidence?.collectSections(sections, league, seenMetadata()), 'CARDS');
    } catch (error) { notifyBackground({ type: 'SEEN_CAPTURE_FAILURE', code: error?.code === 'SEEN_SOURCE_INVALID' ? 'SEEN_SOURCE_INVALID' : 'SEEN_CAPTURE_FAILED', pendingCount: pendingSeenCaptures.size }); }
  }
  function notifyBackground(message) {
    // An extension update can invalidate this context and throw synchronously.
    try {
      if (!chrome.runtime?.id) return;
      Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => {});
    } catch {}
  }
  // This timestamp is deliberately independent from capture().observedAt.
  // A capture request must not make a frozen page look newly active.
  const activityByLeague = Object.fromEntries((globalThis.Tai888LeagueRegistry?.ids || []).map(league => [league, 0]));
  const fingerprintByLeague = {};
  // Use browser time for the original navigation, never the time this script
  // was injected (e.g. recovery of a long-open suspended tab).
  const loadedAt = Math.floor(Number(globalThis.performance?.timeOrigin) || 0);
  // Carry only the event time of a rendered quote through the in-memory
  // normalization path. Do not put DOM identities or metadata on raw cells.
  const soccerPaints = new WeakMap();
  function carrySoccerPaint(value, inputs) {
    let newest = 0;
    for (const item of inputs) newest = Math.max(newest, soccerPaints.get(item) || 0);
    if (newest) soccerPaints.set(value, newest);
    return value;
  }
  function soccerSourceEvidence(normalized) {
    // A label, clock, moneyline, neighbouring league or unrelated network
    // request proves nothing about this source's goal-market prices. A new
    // paint of the same values does count, even in a background tab.
    const scopes = new Map();
    const navigation = loadedAt > 0 && loadedAt <= Date.now() ? loadedAt : 0;
    for (const table of normalized.tables) for (const row of table.rows) {
      const day = row.cells[0].pair[0].split(/[/-]/).map(value => value.padStart(2, '0')).join('-');
      for (const index of [2, 3, 4]) {
        const cell = row.cells[index];
        if (!cell?.pair?.some(Boolean)) continue;
        const proof = globalThis.Tai888LeagueRegistry.soccerPeriodEvidence({ sectionTitle: table.sectionTitle,
          headers: table.headers, marketHeader: table.headers?.[index], truncated: table.periodEvidenceTruncated });
        if (proof.status === 'EXCLUDED') continue;
        const key = day + '|' + proof.period;
        const scope = scopes.get(key) || { day, period: proof.period, oldest: Infinity, closedAt: 0 };
        scopes.set(key, scope);
        if (index === 4) continue;
        const event = Math.max(navigation, soccerPaints.get(cell) || 0);
        if (cell.pair.some(value => /\d/.test(value))) scope.oldest = Math.min(scope.oldest, event);
        else scope.closedAt = Math.max(scope.closedAt, event);
      }
    }
    // The storage unit is one date+period. Every open quote in that unit
    // must have its own evidence, including alternatives and other fixtures.
    const kind = at => !at ? null : at === navigation ? 'DOCUMENT_LOAD' : 'SOCCER_QUOTE_RENDER';
    const soccerScopeTimes = [...scopes.values()].map(({day, period, oldest, closedAt}) => {
      const at = Number.isFinite(oldest) ? oldest : closedAt || navigation;
      return { day, period, at, kind: kind(at) };
    });
    const at = soccerScopeTimes.length ? Math.min(...soccerScopeTimes.map(scope => scope.at)) : 0;
    return { soccerScopeTimes, soccerSourceUpdatedAt: at ? new Date(at).toISOString() : null,
      soccerSourceUpdateKind: kind(at) };
  }
  const nbaPaintedChanges = new WeakMap();
  const nbaPendingQuotes = new Map();
  let nbaSourceAt = loadedAt > 0 && loadedAt <= Date.now() ? loadedAt : 0;
  let nbaSourceKind = nbaSourceAt ? 'DOCUMENT_LOAD' : null;
  let nbaPreviousQuotes;
  let sectionDiagnostics = [];
  let soccerLayouts = [];
  let frameEvidence = null;

  // Never read or forward the full document URL.  The Reader only needs a
  // route hint, so retain the Tai888 origin/pathname and one fixed board marker.
  // Query strings and every other hash fragment are deliberately discarded.
  function currentTai888PageUrl() {
    try {
      const host = String(document.location.hostname || '').toLowerCase();
      if (document.location.protocol !== 'https:'
        || (host !== 'tai888.in' && !host.endsWith('.tai888.in'))) return '';
      const marker = /^#\/BS(?:$|[/?&])/i.test(document.location.hash || '') ? '#/BS' : '';
      return `${document.location.origin}${document.location.pathname || '/'}${marker}`.slice(0, 500);
    } catch {
      return '';
    }
  }

  // Only an accessible same-origin parent can establish the live source of
  // an inherited soccer document. Never promote a referrer or an opaque URL.
  function inheritedSoccerUrl() {
    try {
      if (location.protocol !== 'about:' || !['blank', 'srcdoc'].includes(location.pathname)
        || globalThis.parent === globalThis) return '';
      const owner = globalThis.parent.location;
      if (!globalThis.origin || globalThis.origin !== owner.origin || owner.protocol !== 'https:'
        || owner.username || owner.password || owner.port
        || (owner.hostname !== 'tai888.in' && !owner.hostname.endsWith('.tai888.in'))) return '';
      return (owner.origin + owner.pathname).slice(0, 500);
    } catch { return ''; }
  }

  function tai888SourceHost() {
    const candidates = [location.hostname];
    try {
      candidates.push(...Array.from(document.location.ancestorOrigins || []).map(origin => new URL(origin).hostname));
    } catch {}
    try { candidates.push(new URL(document.referrer || '').hostname); } catch {}
    return candidates.find(host => host === 'tai888.in' || host?.endsWith('.tai888.in')) || '';
  }

  // A raw observation, the live parser and nested row/cell paths can all
  // visit the same node. Share only synchronous layout reads. Discard the
  // entire memo on return, even on error or re-entry. Never cache a quote.
  let layout = null;
  function withLayout(read) {
    const previous = layout;
    layout = { lanes: new WeakMap(), visible: new WeakMap(), unlocked: new WeakSet(), cells: new WeakMap(), rects: new WeakMap() };
    try { return read(); }
    finally { layout = previous; }
  }

  function visible(element) {
    if (!layout || !element || !(element instanceof Element)) return measureVisibility(element);
    if (!layout.visible.has(element)) layout.visible.set(element, measureVisibility(element));
    return layout.visible.get(element);
  }
  function measureVisibility(element) {
    if (!element || !(element instanceof Element)) return false;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rectangle = element.getBoundingClientRect();
    return rectangle.width > 1 && rectangle.height > 1;
  }

  function paintedTextParent(element) {
    // An opacity:0 ancestor can leave a descendant with ordinary size and
    // computed opacity 1. A Range over that stale price still has a rectangle.
    // display:contents has no box of its own; its text is painted by an ancestor.
    while (element && getComputedStyle(element).display === 'contents') {
      if (getComputedStyle(element).visibility === 'hidden') return false;
      element = element.parentElement;
    }
    return element?.checkVisibility
      ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      : visible(element);
  }

  function openRoots() {
    const roots = [document];
    const queued = [document];
    const seen = new Set(roots);
    while (queued.length && roots.length < 32) {
      const root = queued.shift();
      let elements = [];
      try { elements = [...root.querySelectorAll('*')]; } catch {}
      for (const element of elements) {
        const shadow = element.shadowRoot;
        if (!shadow || seen.has(shadow)) continue;
        seen.add(shadow);
        roots.push(shadow);
        queued.push(shadow);
        if (roots.length >= 32) break;
      }
    }
    return roots;
  }

  function queryAcrossRoots(roots, selector) {
    const result = [];
    const seen = new Set();
    for (const root of roots) {
      let rows = [];
      try { rows = [...root.querySelectorAll(selector)]; } catch {}
      for (const row of rows) {
        if (seen.has(row)) continue;
        seen.add(row);
        result.push(row);
      }
    }
    return result;
  }

  function textRows(element, { fragmentsOnly = false, limit = 24, preserveText = false, includeNode, checkRect } = {}) {
    const fragments = [];
    const owner = element.ownerDocument || document;
    const walker = owner.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        const value = clean(node.nodeValue || '');
        if (!parent || !value || includeNode && !includeNode(node) || !paintedTextParent(parent)) return NodeFilter.FILTER_REJECT;
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/i.test(parent.tagName)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const value = preserveText && typeof node.nodeValue === 'string' ? node.nodeValue : clean(node.nodeValue || '');
      if (!value.trim()) continue;
      let rectangles = layout?.rects.get(node);
      if (!rectangles) {
        const range = owner.createRange();
        range.selectNodeContents(node);
        rectangles = [...range.getClientRects()].filter(rectangle => rectangle.width > 0 && rectangle.height > 0);
        layout?.rects.set(node, rectangles);
      }
      if (checkRect && rectangles.some(rectangle => !checkRect(rectangle, node.parentElement, node))) return [];
      if (!rectangles.length) continue;
      let painted = soccerPaints.get(node);
      if (painted === undefined && /\d|^[-－—]$/.test(value)) {
        // A sort can remove and reinsert the same row. Only a new text
        // node may inherit its parent's insertion, once. Remember zero too.
        painted = 0;
        for (let current = node.parentElement; current; current = current.parentElement)
          painted = Math.max(painted, soccerPaints.get(current) || 0);
        soccerPaints.set(node, painted);
      }
      for (const rectangle of rectangles.slice(0, 4)) {
        const fragment = { text: value, top: rectangle.top, left: rectangle.left };
        if (painted) soccerPaints.set(fragment, painted);
        fragments.push(fragment);
      }
    }

    // innerText includes transparent descendants and textContent includes
    // hidden descendants. Neither is safe evidence of an unpainted quote.
    if (!fragments.length) return [];

    fragments.sort((left, right) => left.top - right.top || left.left - right.left);
    if (fragmentsOnly) return fragments.slice(0, limit);
    const rows = [];
    for (const fragment of fragments) {
      let row = rows.find(item => Math.abs(item.top - fragment.top) <= 6);
      if (!row) {
        row = { top: fragment.top, parts: [] };
        rows.push(row);
      }
      const duplicate = row.parts.some(part => part.text === fragment.text && Math.abs(part.left - fragment.left) <= 2);
      if (!duplicate) row.parts.push(fragment);
    }
    return rows
      .sort((left, right) => left.top - right.top)
      .map(row => carrySoccerPaint({
        top: row.top,
        left: Math.min(...row.parts.map(part => part.left)),
        text: clean(row.parts.sort((left, right) => left.left - right.left).map(part => part.text).join(' ')),
      }, row.parts))
      .filter(row => row.text)
      .slice(0, 24);
  }

  function rowCellElements(row) {
    if (layout?.cells.has(row)) return layout.cells.get(row);
    const cells = readRowCells(row);
    layout?.cells.set(row, cells);
    return cells;
  }
  function readRowCells(row) {
    let cells = [...row.children].filter(cell => /^(TD|TH)$/i.test(cell.tagName) && visible(cell));
    if (cells.length < 1 && row.getAttribute?.('role') === 'row') {
      cells = [...row.children].filter(cell => /^(cell|columnheader|rowheader)$/i.test(cell.getAttribute?.('role') || '') && visible(cell));
    }
    if (cells.length < 1 && /^(TR)$/i.test(row.tagName)) {
      cells = [...row.querySelectorAll('th,td')]
        .filter(cell => cell.closest('tr') === row && visible(cell));
    }
    if (cells.length < 1 && !/^(TR)$/i.test(row.tagName)) {
      cells = [...row.children]
        .filter(cell => visible(cell) && clean(cell.innerText || cell.textContent || ''));
    }
    return cells;
  }

  function cellRecord(cell, rectangle = cell.getBoundingClientRect()) {
    const rows = textRows(cell);
    return {
      text: clean(rows.map(row => row.text).join(' ')),
      lines: rows.map(row => row.text),
      rows,
      left: rectangle.left,
      right: rectangle.right,
      top: rectangle.top,
      bottom: rectangle.bottom,
    };
  }

  // A display:contents cell has no box, even when its children paint the
  // entire price. Do not generally relax visible(): hidden measurement rows
  // and zero-height/clipped controls are not evidence of an available market.
  function nbaPaintedMarkets(row, cells, nbaEvidence) {
    const count = row.children?.length;
    if (![6, 7, 8, 9].includes(count)) return null;
    const boxed = cells.length === count;
    if (!boxed && (count < 8 || cells.length !== count - 2)) return null;
    const all = [...row.children];
    if (row.closest?.('form,[contenteditable="true"]') || row.querySelector?.('form,input,textarea,select,[contenteditable="true"]')) return null;
    const label = cell => textRows(cell).map(line => line.text).join(' ');
    const oddEven = /^(?:單 \d\.\d{3} 雙|雙 \d\.\d{3} 單) \d\.\d{3}$/;
    // Match the parser's one- or two-digit dates and hours, also when
    // checking earlier game rows between this quote and its heading.
    const gameTime = /^(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01]) (?:[01]?\d|2[0-3]):[0-5]\d\b/;
    const start = label(cells[0]).match(gameTime)?.[0];
    if (!start) return null;

    // Require the actual heading and header in this physical table. Stop at
    // any intervening non-event row, including a new period or league.
    // Looking back from every row in a long football grid used to perform
    // quadratic text/range reads before identifying a non-NBA heading.
    // Jump only over contiguous, visible, time-stamped event rows. Recheck
    // every boundary normally, including hidden rows and malformed headers.
    const table = row.closest?.('table');
    const owner = table?.rows ? table : row.parentElement;
    if (!owner) return null;
    let lane = layout?.lanes.get(owner);
    if (!lane) {
      const siblings = [...(table?.rows || owner.children || [])];
      lane = { siblings, indices: new Map(siblings.map((node, index) => [node, index])), skip: new Map() };
      layout?.lanes.set(owner, lane);
    }
    const { siblings, indices, skip } = lane;
    let header = null, nba = false;
    for (let i = (indices.get(row) ?? -1) - 1; i >= 0 && (!header || !nba); i--) {
      const end = i;
      while (i >= 0) {
        if (skip.has(i)) { i = skip.get(i); break; }
        const prior = siblings[i];
        if (!visible(prior)) return null;
        const cellsAbove = rowCellElements(prior);
        if (cellsAbove.length < 6 || !gameTime.test(label(cellsAbove[0]))) break;
        i--;
      }
      if (end !== i) skip.set(end, i);
      if (i < 0) return null;
      const prior = siblings[i];
      const columns = rowCellElements(prior);
      if (!header && [6, 8, 9].includes(columns.length) && normalizer?.isNbaQuoteHeader?.(columns.map(cell => ({ text: label(cell) })))) {
        header = columns;
      } else if (!nba && columns.length <= 1 && globalThis.Tai888LeagueRegistry?.standardMarker(label(prior), 'NBA')) {
        nba = true;
      } else return null;
    }
    if (!header || !nba) return null;
    // Under a nine-column heading a packed row may omit the moneyline,
    // half spread and trailing parity. Only a marked total proves slot 5.
    if (header.length !== 9 && count !== header.length) return null;
    const compact = header.length === 6;
    const packed = header.length === 9 && count <= 7 && oddEven.test(label(cells[4]))
      && (count === 6 || !label(cells[6]) || oddEven.test(label(cells[6])))
      && markedHalfTotal(textRows(cells[5])) && !hasExplicitMarketLock(row);
    const half = compact ? all.slice(4) : packed ? [cells[5]] : count >= 8 ? all.slice(-3, -1) : [];
    if (!boxed && all.filter(cell => !half.includes(cell)).some((cell, i) => cell !== cells[i])) return null;
    let vacantParity = false;
    if (compact) {
      if (half.some(cell => oddEven.test(label(cell)))) return null;
    } else if (!packed) {
      if (cells.length === 7 && !/^\d\.\d{3} \d\.\d{3}$/.test(label(cells[5]))
        || cells.length === 8 && /^\d\.\d{3} \d\.\d{3}$/.test(label(cells[5]))) return null;
      // Parity prices can be absent while spread and total cells update.
      // Only a complete, fixed grid proves their positions without both
      // anchors. Keep the original guards for packed and boxless layouts.
      for (const cell of [cells[4], cells.at(-1)]) {
        if (oddEven.test(label(cell))) continue;
        if (clean(cell.textContent || '')) return null;
        vacantParity = true;
      }
      if (vacantParity && (!boxed || count !== header.length || hasExplicitMarketLock(row)
        || all.some((cell, i) => {
          const box = cell.getBoundingClientRect(), column = header[i].getBoundingClientRect();
          return cell !== cells[i] || box.left !== column.left || box.right !== column.right;
        }))) return null;
    }
    const rowBox = row.getBoundingClientRect(), boxes = new Map();
    const teamRows = normalizer?.nbaTeamRows?.(textRows(cells[1]));
    if (teamRows?.length !== 2 || teamRows.filter(team => team.homeMarked).length !== 1) return null;
    // A Range still has coordinates when its ink is transparent or a parent
    // clips the text. Check the actual text color and each clipping box.
    const transparent = /^(?:transparent|rgba\([^)]+,\s*0(?:\.0+)?\)|[^()]+\([^)]*\/\s*0(?:\.0+)?%?\))$/i;
    const painted = (rect, parent) => {
      const ink = getComputedStyle(parent);
      if (transparent.test(ink.color) || transparent.test(ink.webkitTextFillColor)) return false;
      for (let node = parent; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0
          || style.contentVisibility === 'hidden' || (style.clipPath && style.clipPath !== 'none')) return false;
        if (style.display === 'contents' || style.display === 'inline') continue;
        const clipX = /^(hidden|clip)$/.test(style.overflowX);
        const clipY = /^(hidden|clip)$/.test(style.overflowY);
        if (!clipX && !clipY) continue;
        const box = node.getBoundingClientRect();
        const left = box.left + (node.clientLeft || 0), top = box.top + (node.clientTop || 0);
        if (clipX && (rect.left < left || rect.left + rect.width > left + (node.clientWidth ?? box.width))) return false;
        if (clipY && (rect.top < top || rect.top + rect.height > top + (node.clientHeight ?? box.height))) return false;
      }
      return true;
    };
    // Only a visible quote text mutation or its newly inserted subtree is
    // evidence. A timer elsewhere in the same row or a new sibling is not.
    const changedNodes = [];
    function quoteRows(cell, inColumn) {
      const changed = [];
      const slot = vacantParity && cell.getBoundingClientRect();
      const rows = textRows(cell, { checkRect: (rect, parent, node) => {
        if ((inColumn && !inColumn(rect)) || !painted(rect, parent)) return false;
        if (slot && (rect.left < slot.left || rect.left + rect.width > slot.right
          || rect.top < slot.top || rect.top + rect.height > slot.bottom)) return true;
        if (nbaEvidence && /\d/.test(node.nodeValue)) {
          if (nbaEvidence.targets) {
            for (let current = node; current; current = current.parentElement) {
              if (nbaEvidence.targets.has(current)) { changed.push(node); break; }
            }
          } else if (nbaPaintedChanges.has(node)) {
            changed.push(node);
          }
        }
        return true;
      } });
      if (packed && cell === cells[5] && !markedHalfTotal(rows)) return [];
      if (rows.length && changed.length) {
        const market = cell === all[2] ? 2 : cell === all[3] ? 3 : cell === half.at(-1) ? 7 : 6;
        const pair = rows.map(line => line.text), teams = teamRows.map(team => team.code);
        if (teamRows[0].homeMarked) { teams.reverse(); pair.reverse(); }
        const quote = nbaQuoteKey(start, teams, market, pair);
        for (const node of changed) changedNodes.push({ node, quote });
      }
      return rows;
    }
    function confirmChanges() {
      // A node has to be painted both at mutation time and at the live read.
      // An invisible backup price subsequently unhidden by CSS cannot renew it.
      for (const { node, quote } of changedNodes) {
        if (nbaEvidence.targets) {
          if (nbaPreviousQuotes?.has(quote)) continue;
          // A repeated render before the debounce fires, even on a new node,
          // must keep the first timestamp for this quote.
          if (!nbaPendingQuotes.has(quote)) nbaPendingQuotes.set(quote, nbaEvidence.at);
          nbaPaintedChanges.set(node, { at: nbaPendingQuotes.get(quote), quote });
        } else {
          const event = nbaPaintedChanges.get(node);
          if (event.quote === quote) nbaEvidence.changes.set(quote, Math.max(nbaEvidence.changes.get(quote) || 0, event.at));
        }
      }
      changedNodes.length = 0;
    }
    // Preserve each boxed slot so losing one quote cannot shift any other
    // market. Even when boxless halves are rejected, check the full game.
    const blank = new Set([...all.slice(2, 4), ...(boxed ? half : [])].filter(cell => !quoteRows(cell).length));
    confirmChanges();
    const ordinary = blank.size ? { all: cells, boxes: new Map(), blank } : null;
    if (boxed || !half.every(cell => cell.tagName === cells[4].tagName && getComputedStyle(cell).display === 'contents')
      || hasExplicitMarketLock(row)) return ordinary;
    for (const [i, cell] of half.entries()) {
      const span = header[header.length - 3 + i].getBoundingClientRect();
      const rows = quoteRows(cell, rect => rect.left >= span.left && rect.left + rect.width <= span.right
        && rect.top >= rowBox.top && rect.top + rect.height <= rowBox.bottom);
      if (rows.length !== 2 || rows.some((line, index) => Math.abs(line.top - teamRows[index].top) > 6)) return ordinary;
      // Exclude the two adjacent non-markets. The existing parser alone
      // decides quote grammar, direction, waters and line validity.
      const value = rows.map(line => line.text).join(' ');
      if (oddEven.test(value) || /^\d\.\d{3} \d\.\d{3}$/.test(value)
        || (i === 1 && !(value.includes('大') && value.includes('小')))) return ordinary;
      boxes.set(cell, { left: span.left, right: span.right, top: rowBox.top, bottom: rowBox.bottom });
    }
    confirmChanges();
    return { all, boxes, blank };
  }

  // A divider is one rendered label even when the SPA mixes inline elements
  // and bare text. Reading its children as independent market cells can drop
  // text or introduce spaces inside a competition name.
  let dividerLabels = new WeakMap();
  let cardBoundaries = new WeakMap();
  function paintedDividerText(element) {
    // Walk the actual text nodes. A hidden copy of a count or title may have
    // exactly the same spelling as the displayed one. innerText also includes
    // transparent descendants, even though the user cannot see them.
    if (!element.childNodes) return element.innerText || '';
    function read(node) {
      if (node.nodeType === 3) return node.nodeValue || '';
      if (node.nodeType !== 1 || /^(SCRIPT|STYLE|NOSCRIPT|INPUT|SELECT|TEXTAREA|FORM)$/i.test(node.tagName)) return '';
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.contentVisibility === 'hidden' || Number(style.opacity) === 0) return '';
      if (node.tagName === 'BR') return '\n';
      const body = [...node.childNodes].map(child =>
        child.nodeType === 3 && style.visibility !== 'visible' ? '' : read(child)).join('');
      return body && !/^(?:inline.*|contents|ruby.*)$/.test(style.display) ? '\n' + body + '\n' : body;
    }
    return read(element);
  }
  function readSoccerDivider(element) {
    if (/^(BODY|HTML|TABLE|THEAD|TBODY|TFOOT|FORM|INPUT|TEXTAREA|SELECT)$/i.test(element.tagName)) return '';
    const source = element.textContent || '';
    if (source.length > 320 || !/(?:英|歐|欧|EPL|UCL|Premier|Champions)/i.test(source)) return '';
    const visibleLabel = element.checkVisibility
      ? element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) : visible(element);
    const rendered = visibleLabel ? paintedDividerText(element).trim() : '';
    if (!rendered) return ['EPL', 'UCL'].includes(globalThis.Tai888SeenEvidence?.headingLeague({ text: source.trim() })) ? null : '';
    if (rendered.length > 240 || /\d{1,2}[/-]\d{1,2}|\d{1,2}:\d{2}|\d+\.\d/.test(rendered)) return '';
    const lines = rendered.split(/[\r\n\t]+/).map(value => value.trim()).filter(Boolean);
    // A small wrapper can contain multiple sections or the market column
    // headings. It must not claim those rows as a single league divider.
    const registry = globalThis.Tai888LeagueRegistry;
    if (lines.slice(1).some(line => /^(?:聯盟|联盟)\s*[:：]/.test(line)
      || /^(?:時間|时间|主客隊伍|主客队伍|全場讓球|全场让球|全場大小盤|全场大小盘)$/.test(line))) return '';
    const label = clean(lines.join(' ')).replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '');
    const league = globalThis.Tai888SeenEvidence?.headingLeague({ text: label });
    return league === 'EPL' || league === 'UCL' || registry?.excludedSoccerCompetition(label) ? label : '';
  }
  function soccerDividerText(element) {
    if (!dividerLabels.has(element)) dividerLabels.set(element, readSoccerDivider(element));
    return dividerLabels.get(element);
  }

  // undefined means an ordinary row. null suppresses an invisible divider
  // or a nested fragment of a full label such as "英超" followed by "角球".
  function scopedSoccerDivider(element) {
    const label = soccerDividerText(element);
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const owner = soccerDividerText(parent);
      if (owner && owner !== label) return null;
      if (!owner && !/^(SPAN|STRONG|B|I|EM|SMALL|FONT)$/i.test(parent.tagName)) break;
    }
    if (!label) return label === null ? null : undefined;
    if (element.closest?.('form,input,textarea,select,[contenteditable="true"]')) return null;
    return label;
  }

  // A card layout may put several competitions or markets under one parent.
  // Only take fragments from this heading up to the next heading in DOM order.
  function soccerCardSlice(section, heading) {
    if (!cardBoundaries.has(section)) {
      const boundaries = [];
      for (const node of section.querySelectorAll('div,li,span,p,strong,b,button,h1,h2,h3,h4,h5,h6,tr,td,th,[role="row"]')) {
        if (boundaries.at(-1)?.contains(node) || !visible(node)) continue;
        const label = soccerDividerText(node);
        const unclassified = !label && clean(node.innerText || '').trim();
        if (label || label !== null && unclassified?.length <= 240 && /^(?:聯盟|联盟)\s*[:：]/.test(unclassified)
          && !/[\r\n\t]/.test(node.innerText) && !/\d{1,2}:\d{2}|\d+\.\d/.test(unclassified)) boundaries.push(node);
      }
      cardBoundaries.set(section, boundaries);
    }
    const boundaries = cardBoundaries.get(section);
    const index = boundaries.findIndex(node => node === heading || node.contains(heading) || heading.contains(node));
    if (boundaries.length <= 1) return { owner: section };
    if (index === -1) return null;
    const owner = boundaries[index], next = boundaries[index + 1];
    return { owner, includeNode(node) {
      const parent = node.parentElement;
      if (owner.contains(parent)) return true;
      return Boolean(owner.compareDocumentPosition(parent) & Node.DOCUMENT_POSITION_FOLLOWING)
        && (!next || Boolean(next.compareDocumentPosition(parent) & Node.DOCUMENT_POSITION_PRECEDING));
    } };
  }

  function hasExplicitMarketLock(element) {
    const text = clean(element?.innerText || element?.textContent || '');
    if (/(?:未開盤|未开盘|封盤|封盘|鎖盤|锁盘|暫停受注|暂停受注|🔒)/u.test(text)) return true;
    // Match a lock's meaning, never a substring: ordinary clock/block layout
    // classes and lock-open/unlocked icons are not a closed betting market.
    const closedToken = /(?:^|[\s_\-])(?:lock|locked|padlock|closed|suspend|suspended|seal|sealed)(?=$|[\s_\-])/i;
    const openToken = /(?:^|[\s_\-])(?:unlock|unlocked|lock[\s_\-]+open)(?=$|[\s_\-])/i;
    const attribute = (node, name) => String(node?.getAttribute?.(name) || '');
    const semanticLock = value => !openToken.test(value) && closedToken.test(value);
    const lockImage = value => /\.(?:png|gif|svg|webp)(?:[?#"')\s]|$)/i.test(value)
      && /(?:^|[/_.\s\-])(?:lock|locked|padlock|closed|suspend|suspended|seal|sealed)(?=$|[/_.\s\-])/i.test(value)
      && !/(?:^|[/_.\s\-])(?:unlock|unlocked|lock[_.\s\-]+open)(?=$|[/_.\s\-])/i.test(value);
    const knownLockFont = value => String(value || '').split(',').some(font =>
      /^(?:FontAwesome|Font Awesome [56] (?:Free|Pro))$/i.test(font.trim().replace(/^['"]|['"]$/g, '')));
    try {
      // A disabled row is direct evidence. A disabled favourite/control inside
      // an otherwise unknown row is not evidence that its odds are locked.
      if (attribute(element, 'aria-disabled') === 'true' || attribute(element, 'data-disabled') === 'true') return true;

      // Tai888 sometimes draws its padlock from an icon-font pseudo element or
      // a shared CSS sprite.  Neither form contributes textContent, title or
      // an image URL, so inspect rendered styles without reading page secrets.
      const nodes = [element, ...(element?.querySelectorAll?.('*') || [])].slice(0, 160);
      for (const node of nodes) {
        if (layout?.unlocked.has(node)) continue;
        const labels = ['class', 'id', 'title', 'aria-label', 'alt'].map(name => attribute(node, name));
        if (labels.some(value => openToken.test(value))) continue;
        if (labels.some(value => semanticLock(value) || /(?:鎖盤|锁盘|封盤|封盘)/u.test(value))
          || lockImage(attribute(node, 'src'))) return true;
        const styles = [getComputedStyle(node), getComputedStyle(node, '::before'), getComputedStyle(node, '::after')];
        for (const style of styles) {
          const content = String(style?.content || '').replace(/^['"]|['"]$/g, '');
          const image = `${style?.backgroundImage || ''} ${style?.maskImage || ''}`;
          if (/[🔒🔐]/u.test(content)) return true;
          // Private-use glyphs have no universal meaning. Only the closed-lock
          // codepoint of a known font profile establishes this evidence.
          if (/^(?:\uf023|\\f023\s*)$/i.test(content) && knownLockFont(style?.fontFamily)) return true;
          if (lockImage(image)) return true;
        }
        layout?.unlocked.add(node);
      }
      return false;
    } catch {
      return false;
    }
  }

  function rowRecord(element, order, { preserveSoccerCells = false, nbaEvidence } = {}) {
    if (!visible(element)) return null;
    const divider = scopedSoccerDivider(element);
    if (divider === null) return null;
    if (divider) {
      const { top, bottom, left, right } = element.getBoundingClientRect();
      const cell = { text: divider, lines: [divider], rows: [{ text: divider, top, left }], top, bottom, left, right };
      return { order, text: divider, cells: [cell], top, bottom, left, right, tag: element.tagName };
    }
    const source = rowCellElements(element), markets = nbaPaintedMarkets(element, source, nbaEvidence);
    let cells = (markets?.all || source).flatMap(cell => {
      if (markets?.blank?.has(cell)) {
        const { left, right, top, bottom } = cell.getBoundingClientRect();
        return [{ left, right, top, bottom, text: '', lines: [], rows: [] }];
      }
      const value = cellRecord(cell, markets?.boxes.get(cell));
      return value.text && value.right > value.left ? [value] : [];
    });
    let text = clean(cells.map(cell => cell.text).join(' '));
    if (!text) text = clean(element.innerText || element.textContent || '');
    if (!policy.shouldKeepRecord(cells.length, text) && !(preserveSoccerCells && cells.length && text)
      && !normalizer?.isNbaCreditHeader?.(cells)) return null;

    // League markers and some SPA headers are rendered as one colspan cell or a text-only div.
    // Preserve them because they delimit standard MLB markets from team-total/special sections.
    if (!cells.length) cells = [cellRecord(element)];
    const rectangle = element.getBoundingClientRect();
    return {
      order,
      text,
      cells,
      top: rectangle.top,
      bottom: rectangle.bottom,
      left: rectangle.left,
      right: rectangle.right,
      tag: element.tagName,
      marketLocked: hasExplicitMarketLock(element),
    };
  }

  // A synchronous read can visit the same document for six card paths and
  // several grids. Keep this index local to that call. A new message, timer
  // or mutation must see the new DOM, even if the page reused the same nodes.
  // The raw evidence collector still walks its own unbounded set of roots.
  function captureDom() {
    let roots;
    const matches = new Map();
    return {
      query(selector) {
        if (!matches.has(selector)) matches.set(selector, queryAcrossRoots(roots ||= openRoots(), selector));
        return matches.get(selector);
      },
      rootCount() { return (roots ||= openRoots()).length; },
    };
  }

  function collectCandidateElements(dom = captureDom()) {
    const primary = dom.query('tr,[role="row"]').filter(visible);
    const candidates = new Set(primary);

    // Always inspect div/li grids. The Tai888 SPA can contain unrelated table rows while
    // the actual odds board itself is rendered as a div grid, so a primary-row count gate is unsafe.
    // A global DOM ordinal is not a board boundary. Football competitions can
    // appear after thousands of unrelated nodes while the raw archive still
    // sees their headings. Apply the existing row/visibility policy to every
    // candidate instead of silently dropping the end of the page.
    const fallback = dom.query('div,li');
    for (const element of fallback) {
      if (!visible(element) || candidates.has(element)) continue;
      const hasRowDescendant = Boolean(element.querySelector?.('tr,[role="row"]'));
      const text = clean(element.innerText || element.textContent || '');
      if (!text || text.length > 3000) continue;
      const childCount = [...element.children].filter(child => visible(child) && clean(child.innerText || child.textContent || '')).length;
      if (!policy.shouldInspectFallback({ text, childCount, hasRowDescendant })
        && (hasRowDescendant || childCount !== 9
          || !normalizer?.isNbaCreditHeader?.(rowCellElements(element).map(cell => cellRecord(cell))))) continue;
      candidates.add(element);
    }

    // Some desktop boards put the entire divider in a bare heading or span
    // next to a table. Only read leaf labels that satisfy the standalone
    // league policy. A captured parent already owns the same nested label.
    for (const element of dom.query('span,h1,h2,h3,h4,h5,h6,p,strong')) {
      if (element.children.length || !policy.shouldKeepRecord(0, element.textContent) || !visible(element)) continue;
      const label = clean(element.textContent);
      let parent = element.parentElement;
      while (parent && !(candidates.has(parent) && clean(parent.innerText || parent.textContent) === label)) {
        parent = parent.parentElement;
      }
      if (!parent) candidates.add(element);
    }

    // A board can render its competition divider as a collapsible button.
    // Require an explicit league label and a nearby sports table in the
    // same container so toolbar controls cannot introduce a competition.
    for (const element of dom.query('button')) {
      if (!visible(element) || element.closest?.('nav,header,form,[role="navigation"],[role="tablist"],[role="menu"]')) continue;
      const label = clean(element.innerText || element.textContent || '');
      if (!policy.shouldKeepRecord(0, label)) continue;
      const container = element.parentElement;
      if (!container || /^(BODY|HTML)$/i.test(container.tagName)) continue;
      const siblings = [...container.children];
      const index = siblings.indexOf(element);
      if (siblings.slice(0, index).some(peer => visible(peer) && policy.isHeaderText(peer.innerText))
        && siblings.slice(index + 1).some(peer => visible(peer) && policy.isDataRowText(peer.innerText))) candidates.add(element);
    }

    return [...candidates].sort((left, right) => {
      const leftBox = left.getBoundingClientRect();
      const rightBox = right.getBoundingClientRect();
      if (Math.abs(leftBox.top - rightBox.top) > 1) return leftBox.top - rightBox.top;
      if (Math.abs(leftBox.left - rightBox.left) > 1) return leftBox.left - rightBox.left;
      try {
        const position = left.compareDocumentPosition(right);
        if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
        if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      } catch {}
      return 0;
    });
  }

  function collectRecords(dom) {
    const elements = collectCandidateElements(dom);
    const nbaEvidence = { changes: new Map() };
    const records = [];
    const seen = new Set();
    // Reuse painted cells by node, never by text or position. A generic
    // rejection is not a soccer rejection: continuation and partial rows
    // still get the more permissive soccer read before either layout uses it.
    const soccerRows = new WeakMap();
    function soccerRow(element) {
      if (!soccerRows.has(element)) soccerRows.set(element, rowRecord(element, 0, { preserveSoccerCells: true }));
      return soccerRows.get(element);
    }
    for (const element of elements) {
      const record = rowRecord(element, records.length, { nbaEvidence });
      if (!record) continue;
      soccerRows.set(element, { ...record, order: 0 });
      const signature = `${Math.round(record.top)}|${Math.round(record.left)}|${record.text}`;
      if (seen.has(signature)) continue;
      seen.add(signature);
      records.push({ ...record, order: records.length });
    }

    return { elements, records, soccerRow, nbaEvidence };
  }

  // The archive source has its own unfiltered record pass. A malformed price,
  // unknown team, duplicate row or missing date must survive the live parser's
  // row policy and normalization. Only explicitly observed sports column spans
  // and league headings admit DIV continuations; forms/body text are excluded.
  function collectSeenRecords(elements = [], nbaEvidence) {
    const adapter = globalThis.Tai888SeenEvidence;
    if (!adapter) return [];
    const roots = [document], queued = [document], seenRoots = new Set(roots);
    while (queued.length) {
      const root = queued.shift();
      let descendants = [];
      try { descendants = root.querySelectorAll('*'); } catch {}
      for (const element of descendants) if (element.shadowRoot && !seenRoots.has(element.shadowRoot)) {
        seenRoots.add(element.shadowRoot); roots.push(element.shadowRoot); queued.push(element.shadowRoot);
      }
    }
    function rawRecord(element) {
      if (!visible(element) || /^(BODY|HTML|FORM|INPUT|TEXTAREA|SELECT|SCRIPT|STYLE)$/i.test(element.tagName)
        || element.closest?.('form,input,textarea,select,[contenteditable="true"]')) return null;
      const divider = scopedSoccerDivider(element);
      if (divider === null) return null;
      if (divider) {
        const { top, left, right } = element.getBoundingClientRect();
        return { text: divider, cells: [{ pair: [divider], left, right }], top, left, right };
      }
      let cells = [...element.children].filter(cell => visible(cell) && (/^(TD|TH)$/i.test(cell.tagName)
        || /^(cell|columnheader|rowheader)$/i.test(cell.getAttribute?.('role') || '')));
      if (!cells.length) cells = rowCellElements(element);
      const markets = nbaPaintedMarkets(element, cells, nbaEvidence);
      if (markets) cells = markets.all;
      const box = element.getBoundingClientRect();
      if (!cells.length) {
        const text = clean(paintedDividerText(element));
        if (!adapter.headingLeague({ text }) && !globalThis.Tai888LeagueRegistry?.soccerBoundary?.(text)) return null;
        return { text, cells: [{ pair: [text], left: box.left, right: box.right }], top: box.top, left: box.left, right: box.right };
      }
      const values = cells.map(cell => {
        const cellBox = markets?.boxes.get(cell) || cell.getBoundingClientRect();
        const excluded = markets?.blank?.has(cell) || /^(FORM|INPUT|TEXTAREA|SELECT)$/i.test(cell.tagName)
          || Boolean(cell.querySelector?.('form,input,textarea,select,[contenteditable="true"]'));
        const fragments = excluded ? [] : textRows(cell, { fragmentsOnly: true, limit: Number.POSITIVE_INFINITY, preserveText: true });
        return carrySoccerPaint({ pair: fragments.map(fragment => fragment.text), left: cellBox.left, right: cellBox.right }, fragments);
      });
      return { text: values.map(cell => cell.pair.join(' ')).join(' '), cells: values,
        top: box.top, left: box.left, right: box.right, marketLocked: hasExplicitMarketLock(element) };
    }
    const nodes = new Set([...queryAcrossRoots(roots, 'tr,[role="row"]'), ...elements]);
    const records = [], rawByNode = new Map();
    function add(element) {
      if (rawByNode.has(element)) return;
      const record = rawRecord(element);
      if (record) { rawByNode.set(element, record); records.push(record); }
    }
    for (const node of nodes) add(node);
    const extras = queryAcrossRoots(roots, 'div,li,span,h1,h2,h3,h4,p,strong,button');
    // DIV-only layouts may have no TR/ARIA rows at all. Discover their observed
    // headers before using the header spans to collect malformed continuations.
    for (const element of extras) {
      if (rawByNode.has(element) || !visible(element)) continue;
      const cells = rowCellElements(element).map(cell => ({ text: clean(cell.innerText || cell.textContent || '') }));
      const probe = { text: clean(element.innerText || element.textContent || ''), cells };
      if (adapter.headingLeague(probe) || adapter.sportsHeader(probe)
        || globalThis.Tai888LeagueRegistry?.soccerBoundary?.(probe.text)) add(element);
    }
    const headers = records.filter(adapter.sportsHeader);
    for (const element of extras) {
      if (rawByNode.has(element) || !visible(element)) continue;
      const box = element.getBoundingClientRect();
      const inSportSpan = headers.some(header => box.top >= header.top
        && box.left >= header.left - 2 && box.right <= header.right + 2);
      if (!inSportSpan) {
        const label = clean(element.innerText || element.textContent || '');
        if (!adapter.headingLeague({ text: label })) continue;
      }
      if (element.querySelector?.('tr,[role="row"]')) continue;
      add(element);
    }
    return records;
  }

  function captureSeenMutation(reason = 'MUTATION', dom = captureDom(), nbaEvidence) {
    dividerLabels = new WeakMap();
    cardBoundaries = new WeakMap();
    if (!globalThis.Tai888SeenEvidence) return;
    try {
      seenCaptureReason = reason;
      const observed = publishSeenRecords(collectSeenRecords([], nbaEvidence), reason);
      for (const league of ['NHL', 'EPL', 'UCL']) publishSeenSections(collectSeenCardSections(league, dom), league);
      return observed;
    }
    catch { notifyBackground({ type: 'SEEN_CAPTURE_FAILURE', code: 'SEEN_CAPTURE_FAILED', pendingCount: pendingSeenCaptures.size }); }
  }

  function collectSeenCardSections(league, dom) {
    const adapter = globalThis.Tai888SeenEvidence;
    if (!adapter) return [];
    const sections = [], owners = new Set();
    for (const heading of dom.query('div,span,h1,h2,h3,h4,p,strong,button')) {
      if (!visible(heading) || heading.closest?.('form,input,textarea,select,[contenteditable="true"]')) continue;
      const label = league === 'EPL' || league === 'UCL' ? scopedSoccerDivider(heading)
        : clean(heading.innerText || heading.textContent || '');
      if (!label || adapter.headingLeague({ text: label }) !== league) continue;
      for (let section = heading.parentElement; section && !/^(BODY|HTML|FORM)$/i.test(section.tagName); section = section.parentElement) {
        const value = clean(section.innerText || section.textContent || '');
        if (!/(?:讓分|让分|讓球|让球|大小|獨贏|独赢)/.test(value)
          || !/\d{1,2}[/-]\d{1,2}|\d{1,2}:\d{2}|\d+\.\d|\d+(?:平|[+-]\d+)/.test(value)) continue;
        const slice = league === 'NHL' ? { owner: section } : soccerCardSlice(section, heading);
        if (slice && !owners.has(slice.owner)) {
          owners.add(slice.owner);
          sections.push({ label, fragments: textRows(section, { fragmentsOnly: true, limit: Number.POSITIVE_INFINITY, preserveText: true, includeNode: slice.includeNode }) });
        }
        break;
      }
    }
    return sections;
  }

  function stableMarketFingerprint(normalized, { soccer = false } = {}) {
    return JSON.stringify((normalized?.tables || []).map(table => {
      const rows=(table.rows || []).map(row => (row.cells || []).map(cell => Array.isArray(cell?.pair) ? cell.pair : cell?.lines || []));
      return soccer?{sectionTitle:table.sectionTitle||null,headers:table.headers||[],periodEvidenceTruncated:table.periodEvidenceTruncated===true,rows}:rows;
    }));
  }

  function markedHalfTotal(rows) {
    if (rows.length !== 2) return false;
    const sides = new Set(), lines = new Set();
    for (const row of rows) {
      const text = row.text.replace(/＋/g, '+').replace(/[－–—−]/g, '-');
      const match = text.match(/^([大小平\d\s.+/-]+)\s(\d\.\d{3})$/);
      if (!match || +match[2] < 0.01 || +match[2] > 3) return false;
      const side = match[1].replace(/[^大小]/g, '');
      if (side.length !== 1) return false;
      sides.add(side);
      const line = match[1].replace(side, '').trim().replace(/\s*([+-]|平)\s*/g, '$1');
      if (!line) continue;
      if (!/^\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?(?:平|[+-]\d{1,3})?$/.test(line)) return false;
      lines.add(line);
    }
    return sides.size === 2 && lines.size === 1;
  }

  // Match an actual painted quote to the same teams and normalized market.
  // A clock tick, board reorder or redraw of an unchanged price proves nothing.
  function nbaQuoteKey(start, teams, market, pair) {
    const values = pair.map(value => value.replace(/\s/g, '').replace(/＋/g, '+').replace(/[－–—−]/g, '-'));
    if (market === 3 || market === 7) values.sort();
    return JSON.stringify([start, teams, market, values]);
  }

  function nbaSourceEvidence(normalized, changes) {
    if (normalized.tables.length) {
      const quotes = new Set();
      let changedAt = 0;
      for (const table of normalized.tables) for (const row of table.rows) {
        // Normalization puts the away side first, including in the time cell.
        const time = row.cells[0].pair.join(' ');
        const start = [time.match(/\d{1,2}-\d{1,2}/)?.[0], time.match(/\d{1,2}:\d{2}/)?.[0]].join(' ');
        const teams = row.cells[1].pair.map(value => value.split('-')[0].trim());
        for (const i of [2, 3, 6, 7]) {
          const quote = nbaQuoteKey(start, teams, i, row.cells[i].pair);
          quotes.add(quote);
          if (!row.marketLocked && !nbaPreviousQuotes?.has(quote)) changedAt = Math.max(changedAt, changes.get(quote) || 0);
        }
      }
      if (changedAt > nbaSourceAt) {
        nbaSourceAt = changedAt;
        nbaSourceKind = nbaPreviousQuotes ? 'NBA_MARKET_CHANGE' : 'NBA_QUOTE_RENDER';
      }
      nbaPreviousQuotes = quotes;
    }
    return { nbaSourceUpdatedAt: nbaSourceAt ? new Date(nbaSourceAt).toISOString() : null, nbaSourceUpdateKind: nbaSourceKind };
  }

  function captureNhlCards(dom) {
    const sections = []; const seen = new Set();
    const headings = dom.query('div,span,h1,h2,h3,h4,p,strong,button').slice(0, 7000);
    for (const heading of headings) {
      if (!visible(heading)) continue;
      const label = clean(heading.innerText || heading.textContent || '');
      if (label.length > 140 || !globalThis.Tai888LeagueRegistry.standardMarker(label, 'NHL')) continue;
      let section = heading;
      for (let depth = 0; section && depth < 8; depth += 1, section = section.parentElement) {
        if (/^(BODY|HTML)$/i.test(section.tagName)) break;
        const text = clean(section.innerText || section.textContent || '');
        if (text.length > 14000) break;
        if (!/\d{1,2}[/-]\d{1,2}\s+\d{1,2}:[0-5]\d/.test(text) || !/(?:讓分|让分|讓球|让球)/.test(text) || !/大小/.test(text)) continue;
        if (!seen.has(section)) {
          seen.add(section);
          sections.push({ label, fragments: textRows(section, { fragmentsOnly: true, limit: 1201 }) });
        }
        break;
      }
    }
    return globalThis.Tai888NhlCardNormalizer?.normalize(sections) || { tables: [], diagnostics: {} };
  }

  function latestTai888NetworkRefreshAt() {
    const now = Date.now();
    const timeOrigin = Number(performance.timeOrigin || (now - performance.now()));
    let latest = 0;
    for (const entry of performance.getEntriesByType('resource')) {
      if (!['fetch', 'xmlhttprequest'].includes(String(entry.initiatorType || '').toLowerCase())) continue;
      try {
        const url = new URL(entry.name, location.origin);
        if (url.origin !== location.origin || (url.hostname !== 'tai888.in' && !url.hostname.endsWith('.tai888.in'))) continue;
        const completedAt = Math.round(timeOrigin + Number(entry.responseEnd || entry.startTime || 0));
        if (completedAt <= now + 5000 && now - completedAt <= 120000) latest = Math.max(latest, completedAt);
      } catch {}
    }
    return latest;
  }

  function captureSoccerCards(league, dom) {
    const sections=[], seen=new Set();
    for (const heading of dom.query('div,span,h1,h2,h3,h4,p,strong,button')) {
      if (!visible(heading)) continue;
      const label=scopedSoccerDivider(heading);
      if(!label||label.length>140||!globalThis.Tai888LeagueRegistry.standardMarker(label,league))continue;
      let section=heading;
      for(let depth=0;section&&depth<8;depth++,section=section.parentElement){
        if(/^(BODY|HTML)$/i.test(section.tagName))break;
        const value=clean(section.innerText||section.textContent||'');
        if(value.length>24000)break;
        if(!/\d{1,2}[/-]\d{1,2}\s+\d{1,2}:[0-5]\d/.test(value)||!/(?:讓分|让分|讓球|让球)/.test(value)||!/大小/.test(value))continue;
        const slice = soccerCardSlice(section, heading);
        if(slice&&!seen.has(slice.owner)){seen.add(slice.owner);sections.push({label,fragments:textRows(section,{fragmentsOnly:true,limit:2401,includeNode:slice.includeNode})});}break;
      }
    }
    return globalThis.Tai888SoccerCardNormalizer?.normalize(sections,league,carrySoccerPaint)||{tables:[],diagnostics:{}};
  }

  function collectSoccerTableRecords(elements, soccerRow) {
    const groups = new Map();
    for (const element of elements) {
      if (element.tagName !== 'TR' && element.getAttribute?.('role') !== 'row') continue;
      const record = soccerRow(element);
      if (!record) continue;
      const table = element.closest?.('table') || element.closest?.('[role="table"]') || element.parentElement;
      if (!groups.has(table)) groups.set(table, []);
      groups.get(table).push(record);
    }
    return [...groups.values()];
  }

  function collectSoccerGeometryRecords(elements, soccerRow, dom) {
    const adapter = globalThis.Tai888SoccerTableNormalizer;
    if (!adapter?.columns || !adapter?.geometryGroups) return [];
    const records = [], seen = new Set(), owners = new Map();
    function add(element) {
      const record = soccerRow(element);
      if (!record) return;
      const signature = `${record.top}|${record.left}|${record.right}|${JSON.stringify(record.cells.map(cell => [cell.left, cell.right, cell.lines]))}`;
      if (!seen.has(signature)) { seen.add(signature); records.push(record); owners.set(record, element); }
    }
    for (const element of elements) add(element);
    const headers = records.map(record => adapter.columns(record)).filter(Boolean);
    if (!headers.length) return records;
    // Collect continuation/draw rows only inside an observed sports header's
    // horizontal span. Generic baseball record policy is deliberately unchanged.
    for (const element of dom.query('div,li')) {
      if (!visible(element)) continue;
      const box = element.getBoundingClientRect();
      const cells = rowCellElements(element);
      const boxes = cells.map(cell => cell.getBoundingClientRect());
      const left = boxes.length ? Math.min(...boxes.map(box => box.left)) : box.left;
      const right = boxes.length ? Math.max(...boxes.map(box => box.right)) : box.right;
      const text = clean(element.innerText || element.textContent || '');
      if (!text || text.length > 1600 || element.children.length > 24) continue;
      const plainHeading = cells.length === 1 && text.length <= 240
        && !/[\[［【(（]\s*主\s*[\]］】)）]|\d{1,2}[/-]\d{1,2}|\d{1,2}:\d{2}|\d+\.\d/.test(text);
      if (!headers.some(header => left >= header[0].left - 2 && right <= header.at(-1).right + 2
        || plainHeading && Math.abs(left - header[0].left) <= 8 && right - left >= (header.at(-1).right - header[0].left) * 0.7)) continue;
      if (element.querySelector?.('tr,[role="row"]')) continue;
      add(element);
    }
    // A desktop event owns its nested date/team fragments even when its
    // prices are empty. Ownership requires exactly one date, time and pair
    // of distinct team labels with one home marker; a multi-event wrapper cannot
    // suppress its child events. This does not validate or create a market.
    const completeRows = records.filter(record => headers.some(header => {
      const inColumn = key => record.cells.filter(cell => header.some(column => column.key === key
        && cell.left >= column.left - 2 && cell.right <= column.right + 2));
      const times = inColumn('time').flatMap(cell => cell.lines || []);
      const names = inColumn('teams').flatMap(cell => cell.lines || [])
        .filter(text => !/^(?:[★☆*\s]+|grade(?:\s+lock)?|lock(?:\s+grade)?)$/i.test(text));
      // Keep prop-labelled rows intact too: the normalizer excludes those
      // whole rows. Splitting their date children would manufacture errors.
      const teamLabels = names.map(text => text.replace(/[\[［【(（]\s*主\s*[\]］】)）]/gu, '').trim());
      return times.filter(text => /^\d{1,2}[/-]\d{1,2}$/.test(text)).length === 1
        && times.filter(text => /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(text)).length === 1
        && teamLabels.length === 2 && teamLabels.every(Boolean) && teamLabels[0] !== teamLabels[1]
        && names.filter(text => /[\[［【(（]\s*主\s*[\]］】)）]/u.test(text)).length === 1;
    }));
    const completeOwners = new Set(completeRows.map(row => owners.get(row)));
    return records.filter(record => {
      for (let parent = owners.get(record)?.parentElement; parent; parent = parent.parentElement) {
        if (completeOwners.has(parent)) return false;
      }
      return true;
    })
      .sort((a, b) => a.top - b.top || a.left - b.left || b.right - a.right);
  }

  function captureAll(options) {
    return withLayout(() => readAll(options));
  }
  function readAll({ updateActivity = true, verifiedBoardRefreshAt = 0, captureReason = 'SCAN' } = {}) {
    sectionDiagnostics = [];
    soccerLayouts = [];
    frameEvidence = {
      rowModule: liveNormalizerAvailable,
      tableModule: Boolean(globalThis.Tai888SoccerTableNormalizer),
      cardModule: Boolean(globalThis.Tai888SoccerCardNormalizer),
    };
    seenCaptureReason = captureReason;
    const dom = captureDom();
    const currentObservations = captureSeenMutation(captureReason, dom);
    if (!liveNormalizerAvailable) return [];
    const { elements, records, soccerRow, nbaEvidence } = collectRecords(dom);
    const nhlCards = captureNhlCards(dom);
    const soccerTableRecords = collectSoccerTableRecords(elements, soccerRow);
    const soccerGeometryRecords = collectSoccerGeometryRecords(elements, soccerRow, dom);
    const geometryGroups = globalThis.Tai888SoccerTableNormalizer?.geometryGroups(soccerGeometryRecords) || [];
    Object.assign(frameEvidence, {
      recordCount: records.length, physicalGroups: soccerTableRecords.length, geometryGroups: geometryGroups.length,
    });
    // Only bounded league-heading evidence, never document/body/account text.
    sectionDiagnostics = records.filter(record => {
      const text = clean(record.text);
      return text.length <= 100 && /^(?:聯盟|联盟)\s*[:：]?/.test(text)
        && !/\d{1,2}[/-]\d{1,2}|\d{1,2}:\d{2}|\d+\.\d/.test(text);
    })
      .map(record => {
        const label = clean(record.text).slice(0, 100);
        const league = globalThis.Tai888LeagueRegistry.identify(label);
        return { league, label, accepted: Boolean(league && globalThis.Tai888LeagueRegistry.standardMarker(label, league)) };
      }).filter(item => item.league).slice(0, 24);
    const verifiedNetworkRefreshAt = latestTai888NetworkRefreshAt();
    const verifiedRefreshAt = Math.max(Number(verifiedBoardRefreshAt) || 0, verifiedNetworkRefreshAt);
    const captures = [];
    for (const league of globalThis.Tai888LeagueRegistry.ids) {
      let normalized;
      if (['EPL', 'UCL'].includes(league)) {
        const desktop = globalThis.Tai888SoccerTableNormalizer?.normalize(soccerTableRecords, league, carrySoccerPaint) || { tables: [], diagnostics: {} };
        const geometry = globalThis.Tai888SoccerTableNormalizer?.normalize(geometryGroups, league, carrySoccerPaint) || { tables: [], diagnostics: {} };
        const cards = captureSoccerCards(league, dom);
        normalized = geometry.tables.length || geometry.diagnostics.sawLeagueMarker && geometry.diagnostics.headerCount
          ? geometry : desktop.tables.length ? desktop : cards.tables.length ? cards : desktop.diagnostics.sawLeagueMarker ? desktop : cards;
        if (!normalized.tables.length) {
          // Only use cells just read from this document in this scan, before
          // archival delivery. Never load an outbox item or historical receipt.
          const cells = currentObservations?.find(item => item.league === league);
          const credit = globalThis.Tai888SoccerTableNormalizer?.normalizeCreditTables?.(cells?.tables, league, carrySoccerPaint);
          if (credit) normalized = credit;
        }
        const marker = sectionDiagnostics.find(item => item.league === league && item.accepted);
        if (!normalized.diagnostics.sawLeagueMarker && marker) {
          normalized = { tables: [], diagnostics: { ...normalized.diagnostics, league, pageLeagueLabel: marker.label,
            sawLeagueMarker: true, tableIssues: ['SOCCER_HEADING_FOUND_NO_LAYOUT'] } };
        }
        if (marker || normalized.diagnostics.sawLeagueMarker) {
          const path = value => ({ tableCount: value.tables.length, sawLeagueMarker: value.diagnostics.sawLeagueMarker === true,
            issues: value.diagnostics.tableIssues || value.diagnostics.cardIssues || [] });
          soccerLayouts.push({ league, label: marker?.label || normalized.diagnostics.pageLeagueLabel || '',
            modules: { registry: Boolean(globalThis.Tai888LeagueRegistry), table: Boolean(globalThis.Tai888SoccerTableNormalizer), card: Boolean(globalThis.Tai888SoccerCardNormalizer) },
            counts: { records: soccerGeometryRecords.length, headers: geometry.diagnostics.headerCount || 0, markers: geometry.diagnostics.markerCount || 0,
              physicalGroups: soccerTableRecords.length, geometryGroups: geometryGroups.length },
            paths: { physical: path(desktop), geometry: path(geometry), cards: path(cards) }, samples: geometry.diagnostics.samples || [] });
        }
      } else normalized = league === 'NHL' && nhlCards.tables.length ? nhlCards
        : normalizer.normalizeRowRecords(records, { expectedLeague: league });
      if (!normalized.tables.length && !normalized.diagnostics?.sawLeagueMarker) continue;
      const fingerprint = stableMarketFingerprint(normalized, { soccer: ['EPL','UCL'].includes(league) });
      const nbaSource = league === 'NBA' ? nbaSourceEvidence(normalized, nbaEvidence.changes) : null;
      const soccerSource = ['EPL','UCL'].includes(league) ? soccerSourceEvidence(normalized) : null;
      if (soccerSource) {
        if (updateActivity) fingerprintByLeague[league] = fingerprint;
        activityByLeague[league] = Date.parse(soccerSource.soccerSourceUpdatedAt || '') || 0;
      } else if (nbaSource) {
        if (updateActivity) fingerprintByLeague[league] = fingerprint;
        activityByLeague[league] = nbaSourceAt;
      } else {
        if (updateActivity && fingerprint && fingerprint !== fingerprintByLeague[league]) {
          fingerprintByLeague[league] = fingerprint;
          activityByLeague[league] = Date.now();
        }
        if (fingerprint && verifiedRefreshAt > 0) {
          activityByLeague[league] = Math.max(activityByLeague[league] || 0, verifiedRefreshAt);
        }
        if (!activityByLeague[league]) activityByLeague[league] = Date.now();
      }
      const activityAt = activityByLeague[league];
      captures.push({
        version: 'TAI888-DOM-CAPTURE-v2.2.0',
        league,
        ...(['NHL','EPL','UCL'].includes(league) ? { pageLeagueLabel: normalized.diagnostics.pageLeagueLabel } : {}),
        sourceHost: tai888SourceHost(),
        pageUrl: currentTai888PageUrl() || (['EPL','UCL'].includes(league) ? inheritedSoccerUrl() : ''),
        observedAt: new Date().toISOString(),
        frameUrl: currentTai888PageUrl(),
        ...nbaSource,
        ...soccerSource,
        activityAt: activityAt ? new Date(activityAt).toISOString() : null,
        marketHash: fingerprint,
        tables: normalized.tables,
        diagnostics: {
          ...normalized.diagnostics,
          rootCount: dom.rootCount(),
          candidateElementCount: elements.length,
          acceptedRecordCount: records.length,
          league,
          frameHost: location.hostname,
          sourceHost: tai888SourceHost(),
          ...nbaSource,
          ...(activityAt ? {
            lastMutationAt: new Date(activityAt).toISOString(),
            activityAt: new Date(activityAt).toISOString(),
            mutationAgeSeconds: Math.max(0, Math.floor((Date.now() - activityAt) / 1000)),
          } : { lastMutationAt: null, activityAt: null, mutationAgeSeconds: null }),
        },
      });
    }
    return captures;
  }

  function capture() {
    const captures = captureAll();
    return {
      version: 'TAI888-MULTI-LEAGUE-CAPTURE-v2.2.0',
      readerVersion: READER_VERSION,
      ...(globalThis.Tai888SeenEvidence ? { seenCaptureVersion: 'READER-SEEN-CAPTURE-v1' } : {}),
      captures,
      sectionDiagnostics,
      soccerLayouts, frameEvidence,
    };
  }

  let observerRoot = null;
  let observer = null;

  function attachObserver() {
    const root = document.documentElement;
    if (!root || (observerRoot === root && observerRoot.isConnected)) return false;
    observer?.disconnect();
    observerRoot = root;
    observer = new MutationObserver(handleMutations);
    observer.observe(root, { childList: true, subtree: true, characterData: true, characterDataOldValue: true });
    return true;
  }

  function announceFrameReady(reason) {
    attachObserver();
    notifyBackground({ type: 'TAI888_FRAME_READY', reason });
  }

  // Chrome also reports the selected tab of an unattended window as active.
  // Keep only an in-memory idle clock. Never inspect keys or form contents.
  let lastInteraction = Date.now();
  let interacted = false;
  let edited = false;
  for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'focus', 'touchstart',
    'click', 'beforeinput', 'input', 'change', 'submit']) {
    addEventListener(type, event => {
      if (!event.isTrusted) return;
      lastInteraction = Date.now();
      interacted = true;
      if (['beforeinput', 'input', 'change', 'submit'].includes(type)) {
        // Standalone display filters (period, sort, refresh interval) count
        // as activity, not a permanent block. Never inspect a control value.
        const filter = event.target?.matches?.('select,input[type="checkbox"],input[type="radio"]')
          && !event.target.form && !event.target.closest('form,[role="form"],dialog,[role="dialog"]');
        if (!filter || type === 'submit' || type === 'beforeinput') edited = true;
      }
    }, { capture: true, passive: true });
  }

  function nbaIdleCheck() {
    // Visible, responding children can report their own idle state. An
    // unanswered child, however, cannot be treated as a hidden blank merely
    // because its parent is idle. Check focus even on a hidden frame.
    const roots = openRoots();
    const displayed = el => visible(el) && paintedTextParent(el);
    const children = queryAcrossRoots(roots, 'iframe,frame');
    const noVisibleChild = !roots.some(root => root.activeElement?.matches?.('iframe,frame'))
      && !children.some(displayed)
      && (!globalThis.frames || globalThis.frames.length <= children.length);
    const fields = 'textarea,input:not([type="hidden"]):not([type="button"]):not([type="reset"]):not([type="submit"]):not([type="radio"]):not([type="checkbox"]),[contenteditable="true"],[role="textbox"]';
    const protectedPage = edited || document.readyState !== 'complete'
      || document.fullscreenElement || document.pictureInPictureElement
      || roots.some(root => root.activeElement?.matches?.('input,textarea,select,[contenteditable],[role="textbox"]'))
      || queryAcrossRoots(roots, 'dialog[open],[aria-modal="true"],[role="dialog"],[role="alertdialog"],' + fields).some(displayed);
    const idle = Date.now() - lastInteraction >= 180_000;
    return { unattended: !protectedPage && idle,
      canRenewBackground: !protectedPage && document.visibilityState === 'hidden' && (!interacted || idle),
      noVisibleChild };
  }

  // Opening the page and interacting with its controls are different. An
  // unattended display gets a new document on each automatic renewal. Do
  // not restart a full three-minute user interaction guard on every load.
  const soccerUntouchedMs = 105_000;
  let soccerShownAt = 0;
  addEventListener('visibilitychange', event => {
    if (event.isTrusted && document.visibilityState === 'visible') soccerShownAt = Date.now();
  }, { capture: true, passive: true });

  function soccerIdleCheck() {
    const blocked = protectedReason => ({ unattended: false, canRenewBackground: false, protectedReason });
    if (edited) return blocked('EDITED');
    if (document.readyState !== 'complete' || document.fullscreenElement || document.pictureInPictureElement)
      return blocked('BUSY');
    const now = Date.now();
    const recent = interacted || soccerShownAt
      ? now - Math.max(lastInteraction, soccerShownAt) < 180_000
      : !loadedAt || now - loadedAt < soccerUntouchedMs;
    const hidden = document.visibilityState === 'hidden';
    if (recent && (interacted || soccerShownAt || !hidden)) return blocked('RECENT');
    const roots = openRoots();
    const displayed = el => visible(el) && paintedTextParent(el);
    const focused = selector => roots.some(root => root.activeElement?.matches?.(selector));
    const children = queryAcrossRoots(roots, 'iframe,frame');
    if (focused('iframe,frame') || children.some(displayed)
      || (globalThis.frames && globalThis.frames.length > children.length)) return blocked('FRAME');
    if (queryAcrossRoots(roots, 'dialog[open],[aria-modal="true"],[role="dialog"],[role="alertdialog"]').some(displayed)) return blocked('DIALOG');
    // Equivalent button markup must behave identically. A visible input
    // submit/reset button is no more editable than a regular button.
    const fields = 'textarea:not(:disabled):not([readonly]),input:not(:disabled):not([readonly]):not([type="hidden"]):not([type="button"]):not([type="reset"]):not([type="submit"]):not([type="image"]):not([type="radio"]):not([type="checkbox"]),[contenteditable="true"],[role="textbox"]';
    if (queryAcrossRoots(roots, fields).some(displayed) || focused(fields + ',form select,form input[type="radio"],form input[type="checkbox"]'))
      return blocked('FIELD');
    return { unattended: !recent, canRenewBackground: hidden };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'TAI888_SOCCER_IDLE_CHECK') {
      // Only the top-level page can attest that its silent child frames are
      // not being used. A focused child or an uncommitted edit forbids reload.
      sendResponse({ ok: true, readerVersion: READER_VERSION, ...soccerIdleCheck() });
      return;
    }
    if (message?.type === 'TAI888_NBA_IDLE_CHECK') {
      sendResponse({ ok: true, readerVersion: READER_VERSION, ...nbaIdleCheck() });
      return;
    }
    if (message?.type === 'TAI888_READER_PING') {
      sendResponse({ ok: true, readerVersion: READER_VERSION, readyState: document.readyState, visible: document.visibilityState === 'visible', frameUrl: currentTai888PageUrl() });
      return;
    }
    if (message?.type === 'TAI888_READER_RECOVER') {
      const reattached = attachObserver();
      try { sendResponse({ ok: true, reattached, capture: capture() }); }
      catch { sendResponse({ ok: false, error: 'recovery-capture-failed' }); }
      return;
    }
    if (!['TAI888_CAPTURE_BASEBALL_TABLE', 'TAI888_CAPTURE_MLB_TABLE'].includes(message?.type)) return;
    try { sendResponse({ ok: true, capture: capture() }); }
    catch {
      sendResponse({
        ok: false,
        error: 'capture-failed',
        frameUrl: currentTai888PageUrl(),
      });
    }
  });

  function mutationTouchesMarketBoard(mutation, marketElements) {
    const target = mutation?.target?.nodeType === Node.ELEMENT_NODE
      ? mutation.target
      : mutation?.target?.parentElement;
    if (!target) return false;
    return marketElements.some(element => element === target
      || element.contains?.(target)
      || target.contains?.(element));
  }

  function mutationTouchesRefreshIndicator(mutation) {
    const target = mutation?.target?.nodeType === Node.ELEMENT_NODE
      ? mutation.target
      : mutation?.target?.parentElement;
    if (!target) return false;
    const text = String(target.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    return /(?:每\s*60\s*秒更新|60\s*秒更新|更新倒數|更新倒计时)/i.test(text);
  }

  function marketMutationElements() {
    const waterToken = /(?:^|\s)[0-3]\.\d{3}(?:\s|$)/;
    return collectCandidateElements().filter((element, index) => {
      const record = rowRecord(element, index);
      if (!record || record.cells.length < 4 || record.cells.length > 16) return false;
      return record.cells.filter(cell => waterToken.test(cell.text)).length >= 2;
    });
  }

  let mutationTimer = null;
  // The delayed checks inspect only the target. Never hold on to an entire
  // mutation record (old text, detached rows) or spread a browser-sized batch
  // into push(), which can throw before the first quote timer is installed.
  let pendingTargets = new Set();
  // Tai888's desktop toolbar also appears as a row of independent cells.
  // Inspect only the two adjacent labels, never the containing board.
  function adjacentLabel(element, direction) {
    let part = element[direction];
    if (part?.nodeType === 3 && !part.nodeValue.trim()) part = part[direction];
    for (let depth = 0; depth < 3 && part?.childNodes?.length === 1; depth++) part = part.firstChild;
    return part?.nodeType === 3 && part.nodeValue.length < 40 ? part.nodeValue.trim() : '';
  }
  function refreshCountdown(parent, before, after) {
    const full = /^更新(?:時間|时间)\s*[:：]?\s*(?:[0-5]?\d|60)\s*秒?\s*每\s*60\s*秒更新$/;
    if (full.test(before) && full.test(after)) return true;
    const seconds = /^(?:[0-5]?\d|60)$/;
    if (!seconds.test(before) || !seconds.test(after)) return false;
    let cell = parent;
    for (let depth = 0; depth < 3 && cell; depth++) {
      if (/^更新(?:時間|时间)\s*[:：]?$/.test(adjacentLabel(cell, 'previousSibling'))
        && /^(?:秒\s*)?每\s*60\s*秒更新$/.test(adjacentLabel(cell, 'nextSibling'))) return true;
      const wrapper = cell.parentElement;
      if (wrapper?.childElementCount !== 1 || wrapper.textContent.trim() !== after) break;
      cell = wrapper;
    }
    return false;
  }
  // Do not let a one-second toolbar clock continuously queue whole-page
  // captures ahead of a real read. Require both the previous and current
  // text to be clock values, with an isolated, unambiguous label. No
  // mutation content is persisted here. Mixed batches take the full path.
  function clockOnly(change) {
    const textChange = change.type === 'characterData';
    if (!textChange && (change.type !== 'childList' || change.addedNodes?.length !== 1
      || change.removedNodes?.length !== 1 || change.removedNodes[0].nodeType !== 3)) return false;
    const node = textChange ? change.target : change.addedNodes[0];
    const parent = node?.parentElement;
    if (node?.nodeType !== 3 || !parent || parent.childNodes?.length !== 1
      || parent.closest?.('form,button,select,textarea,[contenteditable]')) return false;
    const before = (textChange ? change.oldValue : change.removedNodes[0].nodeValue)?.trim();
    const after = node.nodeValue?.trim();
    if (!before || !after || before.length > 60 || after.length > 60) return false;
    if (refreshCountdown(parent, before, after)) return true;
    if (parent.closest?.('table,[role="table"],[role="grid"],[role="row"]')) return false;
    const clock = /^\d{4}[-/]\d{2}[-/]\d{2}\s+\d{1,2}:\d{2}:\d{2}\s*(?:[ap]m)?\s*\+0800$/i;
    if (clock.test(before) && clock.test(after)) return true;
    const label = /^(?:更新倒數|更新倒计时|更新倒計時)\s*[:：]?\s*\d{1,3}\s*(?:秒)?(?:\s*每\s*60\s*秒更新)?$/;
    if (label.test(before) && label.test(after)) return true;
    const wrapper = parent.parentElement;
    return /^\d{1,3}$/.test(before) && /^\d{1,3}$/.test(after)
      && wrapper?.childElementCount === 1 && label.test(wrapper.textContent.trim());
  }
  function handleMutations(mutations) {
    if (mutations.length && mutations.every(clockOnly)) return;
    // Record the real event time before persistence or debounce. Use weak
    // keys so detached nodes and their text are never retained by this map.
    const nbaEvidence = { at: Date.now(), targets: new WeakSet() };
    for (const mutation of mutations) {
      if (liveNormalizerAvailable && mutation.target) pendingTargets.add(mutation.target);
      const targets = mutation.type === 'characterData' ? [mutation.target] : mutation.type === 'childList' ? mutation.addedNodes || [] : [];
      for (const node of targets) {
        nbaEvidence.targets.add(node);
        if (mutation.type === 'characterData' || !soccerPaints.has(node)) soccerPaints.set(node, nbaEvidence.at);
      }
    }
    // Persist this observed state now. The existing live-analysis debounce can
    // rescan later without erasing a transient/invalid/conflicting quote here.
    const nbaQuotePending = nbaPendingQuotes.size > 0;
    withLayout(() => captureSeenMutation('MUTATION', captureDom(), nbaEvidence));
    if (!liveNormalizerAvailable) return;
    // Pin the first candidate's deadline. Later updates are still archived
    // and checked together, but a one-second countdown cannot starve it.
    if (nbaQuotePending && mutationTimer !== null) return;
    clearTimeout(mutationTimer);
    mutationTimer = setTimeout(() => {
      mutationTimer = null;
      nbaPendingQuotes.clear();
      const targets = pendingTargets;
      pendingTargets = new Set();
      const marketElements = withLayout(marketMutationElements);
      const verifiedBoardRefreshAt = Array.from(targets).some(target => mutationTouchesMarketBoard({ target }, marketElements)
        || mutationTouchesRefreshIndicator({ target }))
        ? Date.now()
        : 0;
      const before = { ...fingerprintByLeague };
      const beforeNba = nbaSourceAt;
      const captures = captureAll({ verifiedBoardRefreshAt, captureReason: 'MUTATION' });
      const nbaQuoteChanged = nbaSourceAt > beforeNba && nbaSourceKind === 'NBA_MARKET_CHANGE';
      const activeLeagues = captures
        .map(item => item.league)
        .filter(league => league === 'NBA'
          ? nbaSourceAt > beforeNba || before[league] !== fingerprintByLeague[league]
          : verifiedBoardRefreshAt > 0 || before[league] !== fingerprintByLeague[league]);
      if (activeLeagues.length) notifyBackground({ type: 'TAI888_BOARD_MUTATED', leagues: activeLeagues,
        ...(nbaQuoteChanged ? { nbaQuoteChanged: true } : {}) });
    }, 2500);
  }

  attachObserver();
  addEventListener('pageshow', () => announceFrameReady('pageshow'));
  addEventListener('focus', () => announceFrameReady('focus'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') announceFrameReady('visible');
  });
  setInterval(() => {
    if (attachObserver()) announceFrameReady('root-replaced');
  }, 15000);
  setInterval(() => {
    for (const item of pendingSeenCaptures.values()) if (Date.now() >= item.nextAttemptAt) void persistSeenCapture(item);
  }, 5000);
  addEventListener('pagehide', () => {
    for (const item of pendingSeenCaptures.values()) void persistSeenCapture(item);
  });
  withLayout(() => captureSeenMutation('SCAN'));
  announceFrameReady('content-ready');
})();
