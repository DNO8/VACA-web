import { expect, test } from '@playwright/test';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { StrKey } from '@stellar/stellar-sdk';
import type { D1Config } from '../../src/lib/d1/commands';
import type { DonationEvidence } from '../../src/lib/d1/donation-evidence';
import { D1_B, type D1Profile } from '../../src/lib/d1/profile';
import { lookupDonorPaymentStatus } from '../../src/lib/d1/donor-status-client';

// Public deterministic signing material; Node crypto supplies the independent SEP-53 oracle.
const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 37)]),
  format: 'der', type: 'pkcs8' });
const donor = StrKey.encodeEd25519PublicKey(createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32));
const pool = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const hash = '98'.repeat(32), op = '9007199254740993';
const now = 1700000000;
const signReply = (message: string) => ({ signerAddress: donor,
  signedMessage: sign(null, createHash('sha256').update('Stellar Signed Message:\n').update(message).digest(), key).toString('base64') });

type Input = Parameters<typeof lookupDonorPaymentStatus>[0];
const noResult = { status: 'unavailable' };
const cancelled = { status: 'cancelled' };
const json = (input: unknown, status = 200) => new Response(JSON.stringify(input), { headers: { 'Content-Type': 'application/json; charset=utf-8' }, status });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function awaitPort<T>(port: Promise<T>, result: Promise<unknown>): Promise<T> {
  return Promise.race([port, result.then(value => { throw new Error(`Lookup settled before the expected port: ${JSON.stringify(value)}`); })]);
}

function fixture(profile: D1Profile = 'A') {
  const config: D1Config = { network: 'TESTNET', donation_ttl_seconds: 300,
    namespace: profile === 'B' ? D1_B.namespace : '01234567-89ab-cdef-0123-456789abcdef',
    pool_public_key: profile === 'B' ? D1_B.pool : pool };
  const asset = profile === 'A' ? { type: 'native' } as const : { type: 'issued', code: 'USD', issuer: pool } as const;
  const evidence: DonationEvidence = { config, request_id: '01234567-0000-0000-0000-0123456789ab', incident_id: 'incident',
    payment: { transaction_hash: hash, operation_id: op, donor, pool: config.pool_public_key, asset,
      amount: '5.0000001', confirmedAt: now },
    ledger: { sequence: 1, hash: '11'.repeat(32), closed_at: '2023-11-14T22:13:20Z' } };
  const snapshot = { version: 1, network: 'TESTNET', namespace: config.namespace, pool: config.pool_public_key,
    payment: { transactionHash: hash, operationId: op, donor, asset, grossAmount: '5.0000001',
      confirmedAt: now, deadline: '2023-11-14T22:18:20Z' }, allocations: [],
    snapshot: { kind: 'stored_allocations', readAt: now, completeness: 'all_stored_allocations' } };
  const canonical = JSON.stringify({ action: 'donor_payment_status', namespace: config.namespace, network: 'TESTNET', payload: {},
    payment_operation_id: op, payment_transaction_hash: hash, pool: config.pool_public_key, timestamp: now, version: 1, wallet: donor });
  const baseline = structuredClone({ evidence, config });
  const controller = new AbortController();
  const observations = { messages: [] as string[], requests: [] as { endpoint: string; init?: RequestInit }[] };
  function call(ports: Partial<Input> = {}) {
    const signMessage = ports.signMessage ?? (async (message: string) => signReply(message));
    const fetcher = ports.fetcher ?? (async () => json(snapshot));
    return lookupDonorPaymentStatus({ config, evidence, profile, signal: controller.signal, clock: () => now, ...ports,
      signMessage: (message, options) => { observations.messages.push(message); return signMessage(message, options); },
      fetcher: (input, init) => { observations.requests.push({ endpoint: String(input), init }); return fetcher(input, init); } });
  }
  return { evidence, config, snapshot, canonical, controller, observations, call,
    unchanged: () => expect({ evidence, config }).toEqual(baseline) };
}

for (const [profile, path] of [['A', '/api/d1/donor-payment-status'], ['B', '/api/d1/video-auto/donor-payment-status']] as const) {
  test(`${profile} posts one verified proof of the original payment and returns the exact snapshot`, async () => {
    const f = fixture(profile);
    expect(await f.call({ signMessage: async (message, options) => {
      expect(message).toBe(f.canonical);
      expect(options).toEqual({ address: donor, networkPassphrase: 'Test SDF Network ; September 2015' });
      return signReply(message);
    } })).toEqual({ status: 'available', snapshot: f.snapshot });
    expect(f.observations.messages).toEqual([f.canonical]);
    expect(f.observations.requests).toHaveLength(1);
    const [{ endpoint, init }] = f.observations.requests;
    expect(endpoint).toBe(path);
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error' });
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({ ...JSON.parse(f.canonical), signature: signReply(f.canonical).signedMessage });
    f.unchanged();
  });
}

test('invalid scope, evidence, initial clock, and a pre-cancelled context never open a wallet or fetch', async () => {
  const f = fixture();
  const original = f.evidence;
  for (const override of [{ profile: 'B' as const }, { evidence: { ...original, config: fixture('B').config } },
    { evidence: { ...original, payment: { ...original.payment, operation_id: '9223372036854775808' } } },
    { evidence: { ...original, payment: { ...original.payment, amount: '0.0000000' } } },
    { clock: () => NaN }]) expect(await f.call(override)).toEqual(noResult);
  f.controller.abort();
  expect(await f.call()).toEqual(cancelled);
  expect(f.observations).toEqual({ messages: [], requests: [] });
  f.unchanged();
});

test('invalid proof, declined wallet and expired proof never fetch or retry', async () => {
  for (const reply of [async () => ({ error: 'wallet declined' }), async () => { throw new Error('wallet blocked'); },
    async () => ({ signerAddress: pool, signedMessage: 'bad' }), async () => ({ signerAddress: donor, signedMessage: 'bad' })]) {
    const f = fixture();
    expect(await f.call({ signMessage: reply })).toEqual(noResult);
    expect(f.observations).toEqual({ messages: [f.canonical], requests: [] });
    f.unchanged();
  }
  const f = fixture();
  let time = now;
  expect(await f.call({ clock: () => time, signMessage: async message => {
    time = now + 61;
    return signReply(message);
  } })).toEqual(noResult);
  expect(f.observations).toEqual({ messages: [f.canonical], requests: [] });
  f.unchanged();
});

test('the network budget does not start while the human wallet is pending; inclusive proof age still works', async () => {
  const f = fixture();
  const entered = deferred<string>(), approved = deferred<unknown>();
  let settled = false, time = now;
  const result = f.call({ timeoutMs: 50, clock: () => time, signMessage: message => {
    entered.resolve(message);
    return approved.promise;
  } }).then(value => { settled = true; return value; });
  const message = await awaitPort(entered.promise, result);
  await new Promise(resolve => setTimeout(resolve, 75));
  expect(settled).toBe(false);
  expect(f.observations.requests).toEqual([]);
  time += 60;
  approved.resolve(signReply(message));
  expect(await result).toEqual({ status: 'available', snapshot: f.snapshot });
  expect(f.observations.messages).toEqual([f.canonical]);
  expect(f.observations.requests).toHaveLength(1);
  f.unchanged();
});

test('context cancellation settles even if the wallet blocks; late success cannot post', async () => {
  const f = fixture();
  const entered = deferred<string>(), approved = deferred<unknown>();
  const result = f.call({ signMessage: message => { entered.resolve(message); return approved.promise; } });
  await awaitPort(entered.promise, result);
  f.controller.abort();
  expect(await result).toEqual(cancelled);
  approved.resolve(signReply(f.canonical));
  await new Promise(resolve => setImmediate(resolve));
  expect(f.observations).toEqual({ messages: [f.canonical], requests: [] });
  f.unchanged();
});

test('response identity is bound to the original inputs captured before signing', async () => {
  const f = fixture();
  const original = structuredClone(f.snapshot);
  const result = await f.call({ signMessage: async message => {
    Object.assign(f.evidence.payment, { operation_id: '1', amount: '1.0000000' });
    Object.assign(f.config, { namespace: '99999999-9999-9999-9999-999999999999' });
    return signReply(message);
  } });
  expect(result).toEqual({ status: 'available', snapshot: original });
  expect(f.evidence.payment.operation_id).toBe('1');
  expect(f.evidence.payment.amount).toBe('1.0000000');
  expect(f.config.namespace).toBe('99999999-9999-9999-9999-999999999999');
  expect(f.observations.messages).toEqual([f.canonical]);
  expect(f.observations.requests).toHaveLength(1);
});

test('only a nonredirected 200 with exact JSON of the same original is available', async () => {
  const cases: ((f: ReturnType<typeof fixture>) => Response)[] = [
    f => json(f.snapshot, 201), f => json({ ...f.snapshot, payment: { ...f.snapshot.payment, operationId: '1' } }),
    f => json({ snapshot: f.snapshot }), f => new Response(JSON.stringify(f.snapshot), { headers: { 'Content-Type': 'application/jsonp' } }),
    () => new Response(null, { status: 200, headers: { 'Content-Type': 'application/json' } }),
    f => Object.defineProperty(json(f.snapshot), 'redirected', { value: true }),
    () => new Response('{"version":', { headers: { 'Content-Type': 'application/json' } }),
    f => new Response(JSON.stringify(f.snapshot).replace('"version":1', '"version":2,"\\u0076ersion":1'),
      { headers: { 'Content-Type': 'application/json' } }),
    f => new Response(Buffer.concat([Buffer.from(JSON.stringify(f.snapshot)), Uint8Array.of(0xc0)]),
      { headers: { 'Content-Type': 'application/json' } }),
  ];
  for (const response of cases) {
    const f = fixture();
    expect(await f.call({ fetcher: async () => response(f) })).toEqual(noResult);
    expect(f.observations.messages).toEqual([f.canonical]);
    expect(f.observations.requests).toHaveLength(1);
    f.unchanged();
  }
});

test('HTTP errors stay unavailable and cannot pass through arbitrary upstream text or code', async () => {
  for (const [status, code] of [[400, 'invalid_request'], [401, 'invalid_signature'], [401, 'stale_request'], [405, 'method_not_allowed'],
    [503, 'donor_payment_unavailable'], [404, 'not_found'], [503, 'custody_unavailable']] as const) {
    const f = fixture();
    expect(await f.call({ fetcher: async () => json({ error: code }, status) })).toEqual({ ...noResult, code });
    expect(f.observations.messages).toEqual([f.canonical]);
    expect(f.observations.requests).toHaveLength(1);
    f.unchanged();
  }
  for (const [status, code] of [[502, 'stale_request'], [503, 'hidden_detail'], [503, 'arbitrary private message']] as const) {
    const f = fixture();
    expect(await f.call({ fetcher: async () => json({ error: code }, status) })).toEqual(noResult);
    expect(f.observations.messages).toEqual([f.canonical]);
    expect(f.observations.requests).toHaveLength(1);
    f.unchanged();
  }
});

test('byte limit is inclusive and cancels overflow without waiting for the stream to finish', async () => {
  const exact = fixture();
  const body = JSON.stringify(exact.snapshot).padEnd(65536, ' ');
  expect(await exact.call({ fetcher: async () => new Response(body, { headers: { 'Content-Type': 'application/json' } }) }))
    .toEqual({ status: 'available', snapshot: exact.snapshot });
  expect(exact.observations.messages).toEqual([exact.canonical]);
  expect(exact.observations.requests).toHaveLength(1);
  exact.unchanged();
  const overflow = fixture();
  let cancelledReads = 0;
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    // 32,769 two-byte characters fit the UTF-16 count, not the UTF-8 budget.
    controller.enqueue(new TextEncoder().encode('é'.repeat(32769)));
  }, cancel() { cancelledReads++; } });
  expect(await overflow.call({ fetcher: async () => new Response(stream, { headers: { 'Content-Type': 'application/json' } }) })).toEqual(noResult);
  expect(cancelledReads).toBe(1);
  expect(overflow.observations.messages).toEqual([overflow.canonical]);
  expect(overflow.observations.requests).toHaveLength(1);
  overflow.unchanged();
});

for (const phase of ['fetch', 'stream'] as const) for (const abort of [true, false]) {
  test(`${abort ? 'context abort' : 'deadline'} settles during stalled ${phase} and cancels the body`, async () => {
    const f = fixture();
    const entered = deferred<AbortSignal>(), release = deferred<Response>();
    const streamEntered = deferred<void>();
    let cancelledReads = 0;
    const stream = new ReadableStream<Uint8Array>({ pull() { streamEntered.resolve(); return new Promise(() => {}); },
      cancel() { cancelledReads++; return new Promise(() => {}); } }, { highWaterMark: 0 });
    const response = new Response(stream, { headers: { 'Content-Type': 'application/json' } });
    const result = f.call({ timeoutMs: 75, fetcher: (_input, init) => {
      entered.resolve(init!.signal!);
      return phase === 'fetch' ? release.promise : Promise.resolve(response);
    } });
    const transportSignal = await awaitPort(entered.promise, result);
    if (phase === 'stream') await awaitPort(streamEntered.promise, result);
    if (abort) f.controller.abort();
    expect(await result).toEqual(abort ? cancelled : noResult);
    expect(transportSignal.aborted).toBe(true);
    if (phase === 'fetch') release.resolve(response);
    await new Promise(resolve => setImmediate(resolve));
    expect(cancelledReads).toBe(1);
    expect(f.observations.messages).toEqual([f.canonical]);
    expect(f.observations.requests).toHaveLength(1);
    f.unchanged();
  });
}

for (const phase of ['fetch', 'body'] as const) test(`monotonic deadline rejects ready ${phase} completions before a timer task runs`, async () => {
  const saved = Object.getOwnPropertyDescriptor(performance, 'now');
  let elapsed = 0;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => elapsed });
  try {
    for (const duration of [49, 50, 51]) {
      elapsed = 0;
      const f = fixture();
      let reads = 0, cancellations = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          reads++;
          if (phase === 'body') elapsed = duration;
          controller.enqueue(new TextEncoder().encode(JSON.stringify(f.snapshot)));
          controller.close();
        },
        cancel() { cancellations++; },
      }, { highWaterMark: 0 });
      // Ready promises drain as microtasks; elapsed time advances without dispatching the timer.
      const result = await f.call({ timeoutMs: 50, fetcher: async () => {
        if (phase === 'fetch') elapsed = duration;
        return new Response(stream, { headers: { 'Content-Type': 'application/json' } });
      } });
      const expired = duration >= 50;
      expect(result).toEqual(expired ? noResult : { status: 'available', snapshot: f.snapshot });
      expect(f.observations.messages).toEqual([f.canonical]);
      expect(f.observations.requests).toHaveLength(1);
      expect(f.observations.requests[0].init?.signal?.aborted).toBe(expired);
      expect(f.controller.signal.aborted).toBe(false);
      expect(reads).toBe(expired && phase === 'fetch' ? 0 : 1);
      expect(cancellations).toBe(expired && phase === 'fetch' ? 1 : 0);
      f.unchanged();
    }
  } finally {
    if (saved) Object.defineProperty(performance, 'now', saved);
    else Reflect.deleteProperty(performance, 'now');
  }
});

test('rejected transport and interrupted body are unavailable without retry', async () => {
  const fetchers: typeof fetch[] = [async () => { throw new Error('network'); }, async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{')); },
    pull(controller) { controller.error(new Error('truncated transport')); },
  }), { headers: { 'Content-Type': 'application/json' } })];
  for (const fetcher of fetchers) {
    const f = fixture();
    expect(await f.call({ fetcher })).toEqual(noResult);
    expect(f.observations.messages).toEqual([f.canonical]);
    expect(f.observations.requests).toHaveLength(1);
    f.unchanged();
  }
});
