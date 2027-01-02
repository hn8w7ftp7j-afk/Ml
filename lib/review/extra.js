import { SEEN_CAPTURE_LEAGUES, validateSeenCaptureDetail, validateSeenCaptureResponse,
  seenCaptureTaipeiUntil } from '../../app/market-line-history/seen-capture-view.js';

export const leagues = SEEN_CAPTURE_LEAGUES;
const endpoint = '/api/reader/seen-captures';
const pageSize = 4;
const fold = value => value.normalize('NFKC').toLocaleLowerCase('zh-TW');
const format = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23' });
export const time = stamp => format.format(new Date(stamp));

// The authenticated API verifies the immutable evidence and refuses private
// text. Retain only the sports table projection. Never infer a game's identity
// or align packed columns by header position (some columns may be absent).
export function projectFragment(meta, payload) {
  const evidence = validateSeenCaptureDetail(payload, meta);
  if (evidence.tables.length !== meta.tableCount || (evidence.partIndex ?? null) !== meta.partIndex
    || (evidence.partCount ?? null) !== meta.partCount || (evidence.captureBatchId ?? null) !== meta.captureBatchId) {
    throw new Error('FRAGMENT_MISMATCH');
  }
  const observed = time(meta.observedAt);
  const sections = evidence.tables.map((table, index) => {
    const title = table.sectionTitle || '', headers = table.headers || [];
    return { index, title, headers, truncated: table.periodEvidenceTruncated === true,
      text: fold([observed, meta.league, title, ...headers].join(' ')),
      rows: table.rows.map((row, number) => {
        const cells = row.cells.map(cell => cell.pair);
        return { number, cells, locked: row.marketLocked === true,
          text: fold(cells.map(cell => cell.join(' ')).join(' ')) };
      }) };
  });
  if (sections.reduce((n, table) => n + table.rows.length, 0) !== meta.rowCount) throw new Error('ROW_COUNT_MISMATCH');
  return { id: meta.captureId, observed, league: meta.league, persisted: time(meta.persistedAt),
    partIndex: meta.partIndex, partCount: meta.partCount, sections };
}

export function filterRows(fragment, query = '', lockedOnly = false) {
  const words = [...new Set(fold(query).trim().split(/\s+/).filter(Boolean))];
  return fragment.sections.flatMap(section => {
    const remaining = words.filter(word => !section.text.includes(word));
    if (!section.rows.length && !remaining.length && !lockedOnly) return [{ section, row: null }];
    return section.rows.filter(row => (!lockedOnly || row.locked) && remaining.every(word => row.text.includes(word)))
      .map(row => ({ section, row }));
  });
}

export function scope({ league, day, until }) {
  if (league && !leagues.includes(league)) throw new Error('SCOPE');
  return { league, from: day, through: day, until: seenCaptureTaipeiUntil(until) };
}

export async function readFragments(filters, signal, transport = fetch) {
  async function fetchJson(params) {
    const response = await transport(endpoint + '?' + new URLSearchParams(params), {
      signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    });
    if ([401, 403].includes(response.status)) throw new Error('AUTH');
    if (response.status === 429) throw new Error('LIMIT');
    if (!response.ok) throw new Error('UNAVAILABLE');
    return response.json();
  }
  const params = { limit: String(pageSize) };
  for (const name of ['league', 'from', 'through', 'until', 'after']) if (filters[name]) params[name] = filters[name];
  const page = validateSeenCaptureResponse(await fetchJson(params), filters);
  if (page.recent.length > pageSize || typeof page.hasMore !== 'boolean'
    || new Set(page.recent.map(row => row.captureId)).size !== page.recent.length) throw new Error('INVENTORY_MISMATCH');
  const fragments = await Promise.all(page.recent.map(async meta => {
    try {
      return projectFragment(meta, await fetchJson({ captureId: meta.captureId }));
    } catch (error) {
      if (signal?.aborted || error.message === 'AUTH') throw error;
      return { id: meta.captureId, observed: time(meta.observedAt), league: meta.league,
        error: error.message === 'LIMIT' ? 'LIMIT' : 'UNVERIFIED' };
    }
  }));
  return { fragments, until: page.until, next: page.nextAfter };
}
