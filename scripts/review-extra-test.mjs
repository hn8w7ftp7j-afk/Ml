import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { filterRows, leagues, projectFragment, readFragments, scope, time } from '../lib/review/extra.js';

const parts = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/nba/nba-seen-pregame-20261108.json.gz', import.meta.url))));
const flags = { ok: true, archiveOnly: true, currentBoardUpdated: false, executable: false,
  coverageComplete: false, historicalAvailabilityVerified: false };
const detail = capture => ({ ...flags, schema: 'READER-SEEN-CAPTURE-v1', capture });
const filters = scope({ league: 'NBA', day: '2026-11-08', until: '' });
const recent = parts.map(({ evidence, ...receipt }) => receipt);
const inventory = { ...flags, status: 'PASS', schema: 'reader-seen-capture-inventory-v1',
  sourceTable: 'sports_reader_seen_captures_v1', countUnit: 'RAW_CAPTURE_OBSERVATIONS',
  leagues: [{ league: 'NBA', captureCount: 3, tableCount: 228,
    rowCount: parts.reduce((n, part) => n + part.rowCount, 0),
    lockedRowCount: parts.reduce((n, part) => n + part.lockedRowCount, 0), firstObservedAt: parts[0].observedAt,
    lastObservedAt: parts[2].observedAt, lastPersistedAt: parts[2].persistedAt, lastReceivedAt: parts[2].receivedAt }],
  filters, recent, hasMore: true, nextAfter: 'cursor', until: '2026-11-09T00:00:00.000Z',
  dateBasis: 'SOURCE_OBSERVATION_TAIPEI_DATE' };
const fetchMock = async (url, options) => {
  assert.equal(options.cache, 'no-store');
  assert.equal(options.credentials, 'same-origin');
  assert(url.startsWith('/api/reader/seen-captures?'));
  const params = new URL(url, 'https://example.test').searchParams;
  if (params.has('captureId')) return Response.json(detail(parts.find(p => p.captureId === params.get('captureId'))));
  assert.equal(params.get('limit'), '4');
  assert.equal(params.get('from'), filters.from);
  assert.equal(params.get('league'), 'NBA');
  return Response.json(inventory);
};
const out = await readFragments(filters, null, fetchMock);
assert.equal(out.next, 'cursor');
assert.equal(out.fragments.length, 3);
assert(out.fragments.every(f => !f.error));
assert.equal(out.fragments.reduce((n, page) => n + page.sections.length, 0), 228);
const find = keyword => out.fragments.flatMap(f => filterRows(f, keyword));
assert(find('上半單雙').length > 0);
assert(find('was 09:05 0.930').some(({ row }) => row.cells.some(values => values.includes('單'))));
assert(find('第三節').length > 0);
assert(find('主隊總得分').length > 0);
assert.equal(find('不存在的測試資料').length, 0);
assert(!JSON.stringify(out).includes('pageUrl'));
assert(!JSON.stringify(out).includes('tai888.in'));
assert(time(parts[0].observedAt).includes('08:58:16.127'));
assert.equal(scope({ league: 'MLB', until: '2024-01-01T07:30' }).until, '2023-12-31T23:30:00.000Z');
assert.throws(() => scope({ league: 'OTHER' }));
for (const league of leagues) {
  const p = structuredClone(parts[0]);
  p.league = p.evidence.league = league;
  p.tableCount = 1; p.rowCount = 2;
  const row = { marketLocked: true, cells: [{ pair: ['0.905', '0.935'] }, { pair: [] }] };
  p.evidence.tables = [{ headers: ['單雙', '獨贏', '上半'], rows: [row, structuredClone(row)] }];
  const fragment = projectFragment(p, detail(p));
  assert.equal(filterRows(fragment, '獨贏', true).length, 2);
  assert.deepEqual(fragment.sections[0].rows[0].cells, [['0.905', '0.935'], []]);
  assert.throws(() => projectFragment({ ...p, league: 'OTHER' }, detail(p)));
  assert.throws(() => projectFragment({ ...p, evidenceHash: '0'.repeat(64) }, detail(p)));
  assert.throws(() => projectFragment({ ...p, partCount: 99 }, detail(p)));
}
const failed = await readFragments(filters, null, (url, options) => url.includes(parts[2].captureId)
  ? new Response(null, { status: 503 }) : fetchMock(url, options));
assert.equal(failed.fragments[2].error, 'UNVERIFIED');
assert(!failed.fragments[0].error);
await assert.rejects(readFragments(filters, null, async () => new Response(null, { status: 401 })), /AUTH/);
await assert.rejects(readFragments(filters, null, async () => new Response(null, { status: 429 })), /LIMIT/);
console.log('Reader extra quote gallery PASS: 8 league scopes, 228 archived NBA tables, original cells, filters, locks, repeats, missing detail, authentication');
