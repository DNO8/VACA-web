import { expect, test } from '@playwright/test';
import { Keypair, Networks, Transaction, xdr } from '@stellar/stellar-sdk';
import { NextRequest } from 'next/server';
import { POST } from '../../src/app/api/d1/confirm-payment/route';
import { buildDonationTransaction } from '../../src/lib/d1/donation-transaction';
import { D1_B } from '../../src/lib/d1/profile';

const path = '/api/d1/confirm-payment';
const custody = 'https://abcdefghijklmnopqrst.supabase.co/functions/v1/d1-custody';
const horizon = 'https://horizon-testnet.stellar.org';
const donor = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11));
const pool = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 12)).publicKey();
const namespace = 'abcdef01-2345-6789-abcd-0123456789ab';
const incident = 'fixture incident: "not a UUID"';
const operationId = '9007199254740993';
const token = Buffer.alloc(32, 42).toString('base64url');
const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const gatewayKey = (ref: string) => `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url({ role: 'anon', ref })}.${Buffer.alloc(32).toString('base64url')}`;
const env = { D1_CUSTODY_SUPABASE_URL: new URL(custody).origin, D1_CUSTODY_NAMESPACE: namespace,
  D1_CUSTODY_ANON_KEY: gatewayKey('abcdefghijklmnopqrst'), D1_ISSUANCE_NOTIFICATION_TOKEN: token };
const config = { network: 'TESTNET', pool_public_key: pool, donation_ttl_seconds: 300 };
const closed = '2023-11-14T22:13:25Z';
let sequence = 0;
function fixture(destination = pool, network = Networks.TESTNET, native = true) {
  const asset = native ? { type: 'native' } : { type: 'issued', code: 'USD', issuer: pool };
  const built = buildDonationTransaction({ config: { ...config, namespace, pool_public_key: destination }, request_id: namespace,
    donor: donor.publicKey(), incident_id: incident, asset, amount: '12.0000001' },
  { sequence: String(++sequence), fee: '100', timebounds: { minTime: 1700000000, maxTime: 1700000060 } });
  const tx = new Transaction(built.unsignedXdr, network);
  tx.sign(donor);
  const hash = tx.hash().toString('hex');
  const ok = xdr.OperationResult.opInner(xdr.OperationResultTr.payment(xdr.PaymentResult.paymentSuccess()));
  const result = new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString('100'), result: xdr.TransactionResultResult.txSuccess([ok]),
    ext: xdr.TransactionResultExt.fromXDR('00000000', 'hex') });
  return { hint: { transaction_hash: hash, operation_id: operationId, incident_id: incident },
    transaction: { hash, successful: true, operation_count: 1, source_account: donor.publicKey(), source_account_sequence: tx.sequence,
      ledger: 42, envelope_xdr: tx.toXDR(), result_xdr: result.toXDR('base64'), created_at: closed },
    op: { id: operationId, type: 'payment', type_i: 1, transaction_successful: true, transaction_hash: hash, source_account: donor.publicKey(),
      from: donor.publicKey(), to: destination, amount: '12.0000001', asset_type: native ? 'native' : 'credit_alphanum4', created_at: closed },
    ledger: { sequence: 42, hash: 'ab'.repeat(32), closed_at: closed } };
}
const notify = `${custody}/internal-issuance-notify`;
const ack = () => Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });

function probe(f = fixture(), options: { config?: object; ack?: (init: RequestInit) => Response | Promise<Response>;
  blockedConfig?: Promise<void>; blockedLedger?: Promise<void>; missingHashes?: string[] } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const denied: string[] = [];
  const txUrl = `${horizon}/transactions/${f.hint.transaction_hash}`;
  const urls = [`${custody}/config`, txUrl, `${txUrl}/operations?limit=2&order=asc`, `${horizon}/ledgers/42`, notify];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === urls[0] && init.method === 'GET') { await options.blockedConfig; return Response.json(options.config ?? config); }
    if (url === urls[1] && init.method === 'GET') return Response.json(f.transaction);
    if (url === urls[2] && init.method === 'GET') return Response.json({ _embedded: { records: [f.op] } });
    if (url === urls[3] && init.method === 'GET') { await options.blockedLedger; return Response.json(f.ledger); }
    if (options.missingHashes?.some(hash => url === `${horizon}/transactions/${hash}`) && init.method === 'GET') return new Response(null, { status: 404 });
    if (url === notify && init.method === 'POST') return options.ack?.(init) ?? ack();
    denied.push(url);
    throw new Error('fixture denied outbound');
  };
  const run = (body: BodyInit = JSON.stringify(f.hint), suffix = '') => POST(new NextRequest(`https://web.example${path}${suffix}`, {
    method: 'POST', body, headers: { 'content-type': 'application/json', 'content-length': '1',
      authorization: 'Bearer browser', apikey: 'browser', cookie: 'browser=1', 'x-d1-notification-token': 'browser', 'x-forwarded-for': 'browser' },
    ...(typeof body === 'string' ? {} : { duplex: 'half' }),
  }));
  return { f, calls, denied, urls, run, posts: () => calls.filter(call => call.init.method === 'POST') };
}

async function result(response: Response, status: number, error?: string) {
  expect.soft(response.status).toBe(status);
  expect.soft(Object.fromEntries(response.headers)).toEqual({ 'cache-control': 'no-store', 'content-type': 'application/json' });
  expect.soft(await response.text()).toBe(JSON.stringify(error ? { error } : { ok: true }));
}

// Keep the changed rules in independently reported steps so config maxFailures:1
// still executes every assertion on RED (without a collect/import failure).
test('static Pool A confirmation only sends an independently verified, bounded private hint', async () => {
  const prior = process.env;
  const originalFetch = globalThis.fetch;
  const clock = Date.now;
  let now = clock();
  Date.now = () => now;
  // Replace the isolated worker's environment without reading inherited credentials.
  process.env = { NODE_ENV: 'test', ...env };
  try {
    await test.step('fixed URLs, trusted headers, exact private body and ack', async () => {
      const p = probe();
      const json = JSON.stringify(p.f.hint).padEnd(1024, ' ');
      await result(await p.run(json), 200);
      expect.soft(p.denied).toEqual([]);
      expect.soft(p.calls.map(call => call.url)).toEqual(p.urls);
      const [post] = p.posts();
      expect.soft(post?.init).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal) });
      expect.soft(Object.fromEntries(new Headers(post?.init.headers))).toEqual({ authorization: `Bearer ${env.D1_CUSTODY_ANON_KEY}`,
        apikey: env.D1_CUSTODY_ANON_KEY, accept: 'application/json', 'content-type': 'application/json', 'x-d1-notification-token': token });
      expect.soft(post?.init.body).toBe(JSON.stringify({ transaction_hash: p.f.hint.transaction_hash, operation_id: operationId }));
      for (const { init } of p.calls.slice(1, -1)) expect.soft(Object.fromEntries(new Headers(init.headers))).toEqual({ accept: 'application/json' });
      await result(await p.run(), 429, 'confirmation_limited');
      expect.soft(p.calls.map(call => call.url)).toEqual(p.urls);
    });
    now += 10_001;
    await test.step('malformed, duplicate (including escaped), unexpected and oversized hints never go outbound', async () => {
      const p = probe();
      const json = JSON.stringify(p.f.hint);
      for (const body of ['{', json.replace('{', '{"operation_id":"1",'), json.replace('{', '{"operation_\\u0069d":"1",'),
        JSON.stringify({ ...p.f.hint, envelope_xdr: 'untrusted' }), JSON.stringify({ ...p.f.hint, operation_id: '01' })]) {
        await result(await p.run(body), 400, 'invalid_request');
      }
      let cancelled = false;
      const overflow = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(Buffer.from(json.padEnd(1024, ' '))); c.enqueue(Buffer.from(' ')); },
        cancel() { cancelled = true; } });
      await result(await p.run(overflow), 413, 'body_too_large');
      expect.soft(cancelled).toBe(true);
      for (const suffix of ['?', '?target=other', '#']) await result(await p.run(json, suffix), 400, 'invalid_request');
      expect.soft(p.calls).toEqual([]);
      // A rejected hint did not consume the legitimate hash's notification attempt.
      await result(await p.run(), 200);
      expect.soft(p.calls.map(call => call.url)).toEqual(p.urls);
    });
    now += 10_001;
    await test.step('missing/noncanonical token and Pool B project fail before any outbound read', async () => {
      const p = probe();
      for (const invalid of [undefined, token + '=', token.slice(0, -1) + 'p']) {
        if (invalid === undefined) delete process.env.D1_ISSUANCE_NOTIFICATION_TOKEN; else process.env.D1_ISSUANCE_NOTIFICATION_TOKEN = invalid;
        await result(await p.run(), 503, 'configuration_error');
      }
      Object.assign(process.env, env, { D1_CUSTODY_SUPABASE_URL: D1_B.origin, D1_CUSTODY_ANON_KEY: gatewayKey(new URL(D1_B.origin).hostname.split('.')[0]) });
      await result(await p.run(), 503, 'configuration_error');
      Object.assign(process.env, env);
      expect.soft(p.calls).toEqual([]);
    });
    await test.step('negative config or canonical evidence never posts; correct memo candidate is still usable', async () => {
      for (const badConfig of [{ ...config, pool_public_key: D1_B.pool }, { ...config, network: 'PUBLIC' }]) {
        const p = probe(fixture(), { config: badConfig });
        await result(await p.run(), 503, 'configuration_error');
        expect.soft(p.calls.map(call => call.url)).toEqual(p.urls.slice(0, 1));
      }
      const cases = [fixture(D1_B.pool), fixture(pool, Networks.PUBLIC), fixture(pool, Networks.TESTNET, false)];
      for (const change of [{ hash: 'b'.repeat(64) }, { successful: false }, { operation_count: 2 }, { source_account: pool }, { envelope_xdr: 'bad' },
        { result_xdr: 'bad' }, { ledger: 0 }]) {
        const f = fixture(); Object.assign(f.transaction, change); cases.push(f);
      }
      for (const change of [{ id: '2' }, { amount: '12.0000002' }, { from: pool }, { transaction_successful: false }]) {
        const f = fixture(); Object.assign(f.op, change); cases.push(f);
      }
      const badLedger = fixture(); badLedger.ledger.sequence++; cases.push(badLedger);
      for (const f of cases) {
        const p = probe(f);
        await result(await p.run(), 422, 'payment_unverified');
        expect.soft(p.posts()).toEqual([]);
        expect.soft(p.denied).toEqual([]);
      }
      const p = probe();
      await result(await p.run(JSON.stringify({ ...p.f.hint, incident_id: 'wrong memo candidate' })), 422, 'payment_unverified');
      expect.soft(p.posts()).toEqual([]);
      await result(await p.run(), 200);
      expect.soft(p.posts()).toHaveLength(1);
    });
    now += 10_001;
    await test.step('verification completing after the deadline never dispatches a private POST', async () => {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const p = probe(fixture(), { blockedLedger: gate });
      try {
        await result(await p.run(), 504, 'confirmation_timeout');
        expect.soft(p.calls.map(call => call.url)).toEqual(p.urls.slice(0, -1));
        expect.soft(p.posts()).toHaveLength(0);
        expect.soft(p.calls.at(-1)?.init.signal?.aborted).toBe(true);
      } finally {
        release();
      }
      // The mock deliberately ignores abort: release valid evidence and drain its continuation.
      await new Promise<void>(resolve => setImmediate(resolve));
      expect.soft(p.posts()).toHaveLength(0);
      expect.soft(p.calls.map(call => call.url)).toEqual(p.urls.slice(0, -1));
      expect.soft(p.denied).toEqual([]);
    });
    now += 10_001;
    await test.step('bad ack, redirect, failure and stalled fetch produce only one private attempt and no error leakage', async () => {
      for (const [receiver, status, code] of [
        [() => Response.json({ ok: true }), 502, 'notification_unavailable'],
        [() => new Response(`{"ok":true,"ok":true}`, { headers: { 'cache-control': 'no-store', 'content-type': 'application/json' } }), 502, 'notification_unavailable'],
        [() => new Response(token, { status: 503 }), 502, 'notification_unavailable'],
        [() => new Response(null, { status: 307, headers: { location: 'https://not-allowed.example' } }), 502, 'notification_unavailable'],
        [() => { throw new Error(token); }, 502, 'notification_unavailable'],
        [() => new Promise<Response>(() => {}), 504, 'confirmation_timeout'],
      ] as const) {
        const p = probe(fixture(), { ack: receiver });
        await result(await p.run(), status, code);
        await result(await p.run(), 429, 'confirmation_limited');
        expect.soft(p.posts()).toHaveLength(1);
        expect.soft(p.denied).toEqual([]);
        if (status === 504) expect.soft(p.posts()[0]?.init.signal?.aborted).toBe(true);
      }
    });
    now += 10_001;
    await test.step('in-flight duplicates and per-process concurrency and admission limits do not amplify reads or POSTs', async () => {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const missingHashes = ['1', '2', '3'].map(digit => digit.repeat(64));
      const p = probe(fixture(), { blockedConfig: gate, missingHashes });
      const hold = JSON.stringify(p.f.hint);
      const pending = [p.run()];
      // A Fetch turn allows the first request to acquire both admission and its hash guard.
      await new Promise<void>(resolve => setImmediate(resolve));
      await result(await p.run(hold), 429, 'confirmation_limited');
      for (const hash of missingHashes) pending.push(p.run(JSON.stringify({ ...p.f.hint, transaction_hash: hash })));
      await new Promise<void>(resolve => setImmediate(resolve));
      await result(await p.run(JSON.stringify({ ...p.f.hint, transaction_hash: '4'.repeat(64) })), 429, 'confirmation_limited');
      expect.soft(p.calls.map(call => call.url)).toEqual(Array(4).fill(p.urls[0]));
      expect.soft(p.posts()).toEqual([]);
      release();
      const [verified, ...missing] = await Promise.all(pending);
      await result(verified, 200);
      for (const response of missing) await result(response, 422, 'payment_unverified');
      expect.soft(p.denied).toEqual([]);
      expect.soft(p.posts()).toHaveLength(1);
      now += 10_001;
      const bounded = probe(fixture(), { config: { ...config, network: 'PUBLIC' } });
      for (let i = 0; i < 24; i++) await result(await bounded.run(), 503, 'configuration_error');
      await result(await bounded.run(), 429, 'confirmation_limited');
      expect.soft(bounded.calls.map(call => call.url)).toEqual(Array(24).fill(bounded.urls[0]));
      expect.soft(bounded.posts()).toEqual([]);
    });
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = clock;
    process.env = prior;
  }
});
