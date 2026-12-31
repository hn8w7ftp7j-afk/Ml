import assert from 'node:assert/strict';
import { register } from 'node:module';

// Exercise the real cron → collector → protocol → journal path. All other
// stages run in memory. The sole database transport never receives a reply.
const stages = {
  'manual-bet-settlement-service.js': ['settleOpenNbaManualRecords', 'NBA', { settled: 0 }],
  'manual-settlement-service.js': ['settleOpenSoccerManualRecords', 'SOCCER', { settled: 0 }],
  'reader-auto-analysis.js': ['drainSoccerReaderAnalysis', 'READER_ANALYSIS', { captured: 1, executable: false }],
  'cloud-bet-store.js': ['settleOpenCloudBets', 'CLOUD', [{ status: 'OPEN' }]],
};
const moduleUrl = source => 'data:text/javascript,' + encodeURIComponent(source);
const stubs = Object.fromEntries(Object.entries(stages).map(([file, [name, stage, result]]) => [
  file, moduleUrl(`export async function ${name}() {
    globalThis.__forwardDeadlineTest.events.push(${JSON.stringify(stage)});
    return ${JSON.stringify(result)};
  }`),
]));
const transport = moduleUrl('export const neon = globalThis.__forwardDeadlineTest.neon;');
register(moduleUrl(`
  const stubs = ${JSON.stringify(stubs)};
  export async function resolve(specifier, context, next) {
    if (specifier === 'next/server') return next('next/server.js', context);
    if (specifier === '@neondatabase/serverless') return { url: ${JSON.stringify(transport)}, shortCircuit: true };
    if (context.parentURL?.endsWith('/app/api/cron/bet-settlements/route.js')) {
      const url = stubs[specifier.split('/').at(-1)];
      if (url) return { url, shortCircuit: true };
    }
    return next(specifier, context);
  }
`), import.meta.url);

const events = [], transactions = [];
function neon() {
  return {
    query(text, params = []) {
      return { text, params, then() { throw Error('Unbounded standalone journal query'); } };
    },
    async transaction(queries, options) {
      const signal = options?.fetchOptions?.signal;
      transactions.push({ queries, signal });
      events.push('FORWARD');
      // Fail fast for the old unbounded code. The handler catches stage
      // failures, so independently verify actual signal delivery below.
      if (!(signal instanceof AbortSignal) || signal.aborted) throw Error('Missing live Neon abort signal');
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          events.push('ABORT');
          reject(signal.reason);
        }, { once: true });
      });
    },
  };
}

const originals = Object.fromEntries(['CRON_SECRET', 'DATABASE_V2_URL', 'DATABASE_URL'].map(key => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
let watchdog;
try {
  process.env.CRON_SECRET = 'synthetic-deadline-cron';
  process.env.DATABASE_V2_URL = process.env.DATABASE_URL = 'postgres://fixture:fixture@db.invalid/isolated';
  globalThis.__forwardDeadlineTest = { events, neon };
  globalThis.fetch = async () => { events.push('EXTERNAL_FETCH'); throw Error('Network forbidden'); };
  const { GET } = await import('../app/api/cron/bet-settlements/route.js');
  const url = 'https://fixture.invalid/api/cron/bet-settlements';
  assert.equal((await GET(new Request(url))).status, 401);
  assert.deepEqual(events, []);
  const response = await Promise.race([
    GET(new Request(url, { headers: { authorization: 'Bearer ' + process.env.CRON_SECRET } })),
    // Keep the process alive even when AbortSignal.timeout uses an unref'd timer.
    new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(Error('FORWARD blocked later stages past the 8 s budget')), 12000);
    }),
  ]);
  assert.equal(transactions.length, 1);
  const [{ queries, signal }] = transactions;
  assert.ok(signal instanceof AbortSignal, 'Neon must receive fetchOptions.signal');
  assert.equal(signal.aborted, true);
  assert.deepEqual(events, ['NBA', 'SOCCER', 'FORWARD', 'ABORT', 'READER_ANALYSIS', 'CLOUD']);
  assert.equal(queries.length, 2);
  const [setup] = queries;
  assert.match(setup.text, /set_config\s*\(\s*'statement_timeout'\s*,\s*\$1\s*,\s*true\s*\)/i);
  assert.match(setup.text, /set_config\s*\(\s*'lock_timeout'\s*,\s*\$1\s*,\s*true\s*\)/i);
  const timeoutMs = Number(setup.params[0]);
  assert.ok(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 8000, 'both timeouts must fit the original cron budget');
  assert.match(queries.at(-1).text, /^\s*SELECT\s+[^;]*FROM\s+sports_soccer_forward_protocol_v1\b/i);
  for (const { text } of queries) assert.doesNotMatch(text, /\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|pg_advisory_xact_lock)\b/i);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.soccerForward, { status: 'unavailable', checkedCaptureReceipts: 0, formalEligible: false });
  assert.equal(body.soccerReaderCapture.captured, 1);
  assert.deepEqual(body.summary, { OPEN: 1 });
  assert.equal(body.settlementDeferred, false);
  console.log('PASS real settlement cron and journal abort a stalled mock Neon protocol read before Reader and cloud settlement');
} finally {
  clearTimeout(watchdog);
  globalThis.fetch = originalFetch;
  delete globalThis.__forwardDeadlineTest;
  for (const [key, value] of Object.entries(originals)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
