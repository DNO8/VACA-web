import { test, expect } from '@playwright/test';
import { StrKey } from '@stellar/stellar-sdk';
import { NextRequest } from 'next/server';
import * as manual from '../../src/app/api/d1/[action]/route';
import * as videoAuto from '../../src/app/api/d1/video-auto/[action]/route';
import { D1_B } from '../../src/lib/d1/profile';
import { proxyD1, type ProxyEnvironment } from '../../src/lib/d1/server-proxy';

const action = 'donor-payment-status';
const account = (byte: number) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, byte));
const namespaceA = '01234567-89ab-cdef-0123-456789abcdef';
const poolA = account(1);
const profiles = [
  { profile: 'A', base: '/api/d1', upstream: '/functions/v1/d1-custody', origin: 'https://abcdefghijklmnopqrst.supabase.co',
    namespace: namespaceA, pool: poolA, adapter: manual },
  { profile: 'B', base: '/api/d1/video-auto', upstream: '/functions/v1/d1-custody/video-auto',
    ...D1_B, adapter: videoAuto },
] as const;
type Profile = typeof profiles[number];

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function environment(profile: Profile) {
  const ref = new URL(profile.origin).hostname.split('.')[0];
  return {
    D1_CUSTODY_SUPABASE_URL: `${profile.origin}/`,
    D1_CUSTODY_ANON_KEY: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role: 'anon', ref })}.${Buffer.alloc(32).toString('base64url')}`,
    D1_CUSTODY_NAMESPACE: namespaceA,
  };
}

function command(profile: Profile, patch: Record<string, unknown> = {}) {
  // Deliberately stale synthetic proof: authentication and freshness belong to custody.
  return ` \n${JSON.stringify({ version: 1, network: 'TESTNET', namespace: profile.namespace, pool: profile.pool,
    action: 'donor_payment_status', payment_transaction_hash: 'a'.repeat(64), payment_operation_id: '9223372036854775807',
    timestamp: 1, payload: {}, wallet: account(2), signature: Buffer.alloc(64, 3).toString('base64'), ...patch })}\t\n`;
}

function request(path: string, body?: BodyInit, init: RequestInit = {}) {
  return new Request(`https://web.example${path}`, { method: 'POST', body, headers: { 'content-type': 'application/json' }, ...init });
}

function probe(profile: Profile, upstream: () => Response | Promise<Response> = () => Response.json({ ok: true }), env: ProxyEnvironment = environment(profile)) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return upstream();
  };
  return { calls, fetcher, run: (req: Request, route = action) => proxyD1(req, route, { env, profile: profile.profile, fetch: fetcher }) };
}

async function result(response: Response, status: number, wire: string) {
  expect(response.status).toBe(status);
  expect([...response.headers.entries()]).toEqual([['cache-control', 'no-store'], ['content-type', 'application/json']]);
  expect(await response.text()).toBe(wire);
}

const invalidPath = '{"error":"invalid_path"}';
const invalidRequest = '{"error":"invalid_request"}';
const invalidUpstream = '{"error":"invalid_upstream_response"}';
const jsonHeaders = { 'content-type': 'application/json' };

for (const profile of profiles) {
  const path = `${profile.base}/${action}`;
  test(`${profile.profile}: mounted donor POST forwards exact bytes once with server gateway headers`, async () => {
    const bytes = command(profile);
    const snapshot = ` \n${JSON.stringify({
      version: 1, network: 'TESTNET', namespace: profile.namespace, pool: profile.pool,
      payment: { transactionHash: 'a'.repeat(64), operationId: '9223372036854775807', donor: account(2),
        asset: { type: 'native' }, grossAmount: '1.0000000', confirmedAt: 1, deadline: '1970-01-01T00:05:01Z' },
      allocations: [], snapshot: { kind: 'stored_allocations', readAt: 2, completeness: 'all_stored_allocations' },
    }, null, 2)}\n`;
    const env = environment(profile);
    const p = probe(profile, () => new Response(snapshot, { headers: {
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'public', 'set-cookie': 'upstream=1', 'x-upstream': 'private',
    } }));
    const prior = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
    const originalFetch = globalThis.fetch;
    Object.assign(process.env, env);
    globalThis.fetch = p.fetcher;
    try {
      await result(await profile.adapter.POST(request(path, bytes, { headers: {
        'content-type': 'application/json; charset=utf-8', authorization: 'Bearer browser', apikey: 'browser',
        cookie: 'browser=1', 'x-target': 'https://not-an-upstream.example',
      } }), { params: Promise.resolve({ action }) }), 200, snapshot);
      expect(p.calls).toHaveLength(1);
      const [{ url, init }] = p.calls;
      expect(url).toBe(`${profile.origin}${profile.upstream}/${action}`);
      expect(init).toMatchObject({ method: 'POST', redirect: 'manual', credentials: 'omit', cache: 'no-store' });
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(Buffer.from(init.body as Uint8Array)).toEqual(Buffer.from(bytes));
      expect(Object.fromEntries(new Headers(init.headers))).toEqual({
        accept: 'application/json', 'content-type': 'application/json', apikey: env.D1_CUSTODY_ANON_KEY,
        authorization: `Bearer ${env.D1_CUSTODY_ANON_KEY}`,
      });
    } finally {
      for (const [name, value] of Object.entries(prior)) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
      globalThis.fetch = originalFetch;
    }
  });

  test(`${profile.profile}: only the exact POST path without any query or fragment is admitted`, async () => {
    const p = probe(profile);
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']) {
      await result(await p.run(request(path, undefined, { method })), 405, '{"error":"method_not_allowed"}');
    }
    for (const invalid of [`${path}?`, `${path}?target=x`, `${path}#`, `${path}/`, `${profile.base}/%64onor-payment-status`,
      `${profiles[profile.profile === 'A' ? 1 : 0].base}/${action}`]) {
      await result(await p.run(request(invalid, command(profile))), 400, invalidPath);
    }
    const nextRequest = new NextRequest(`https://web.example${path}?`, {
      method: 'POST', body: command(profile), headers: jsonHeaders,
    });
    await result(await p.run(nextRequest), 400, invalidPath);
    await result(await p.run(request(`${profile.base}/donor_payment_status`, command(profile)), 'donor_payment_status'),
      404, '{"error":"unsupported_action"}');
    expect(p.calls).toHaveLength(0);
  });

  test(`${profile.profile}: wrong scope or invalid gateway configuration never attempts upstream`, async () => {
    const p = probe(profile);
    const other = profiles[profile.profile === 'A' ? 1 : 0];
    for (const patch of [{ network: 'PUBLIC' }, { pool: other.pool }, { namespace: other.namespace }, { namespace: undefined }]) {
      await result(await p.run(request(path, command(profile, patch))), 400, invalidRequest);
    }
    expect(p.calls).toHaveLength(0);
    const mismatchedKey = { ...environment(profile), D1_CUSTODY_ANON_KEY: environment(other).D1_CUSTODY_ANON_KEY };
    for (const env of [mismatchedKey, environment(profiles[0])].slice(0, profile.profile === 'B' ? 2 : 1)) {
      const bad = probe(profile, undefined, env);
      await result(await bad.run(request(path, command(profile))), 503, '{"error":"configuration_error"}');
      expect(bad.calls).toHaveLength(0);
    }
  });
}

const a = profiles[0];
const b = profiles[1];
const pathA = `${a.base}/${action}`;
const bodyA = command(a);

test('donor status preserves backend and gateway JSON/status without retries', async () => {
  for (const profile of profiles) {
    for (const [status, body] of [
      [400, '{"error":"invalid_request"}'], [401, '{ "error": "invalid_signature" }\n'],
      [401, '{"error":"stale_request"}'], [404, '{"error":"not_found"}'], [405, '{"error":"method_not_allowed"}'],
      [503, '{ "error": "donor_payment_unavailable" }'], [503, '{"error":"custody_unavailable"}'],
      [401, ' { "code": 401, "message": "Invalid JWT" }\n'],
    ] as const) {
      const p = probe(profile, () => new Response(body, { status, headers: jsonHeaders }));
      await result(await p.run(request(`${profile.base}/${action}`, command(profile))), status, body);
      expect(p.calls).toHaveLength(1);
    }
  }
});

test('donor status enforces JSON and the inclusive 8192-byte request limit', async () => {
  const exact = bodyA.padEnd(8192, ' ');
  const p = probe(a);
  await result(await p.run(request(pathA, exact)), 200, '{"ok":true}');
  expect(p.calls).toHaveLength(1);
  expect(Buffer.from(p.calls[0].init.body as Uint8Array)).toEqual(Buffer.from(exact));
  const rejected = probe(a);
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from(exact)); controller.enqueue(Buffer.from(' ')); },
    cancel() { cancelled = true; },
  });
  await result(await rejected.run(request(pathA, stream, { duplex: 'half', headers: {
    ...jsonHeaders, 'content-length': '1',
  } } as RequestInit)), 413, '{"error":"body_too_large"}');
  expect(cancelled).toBe(true);
  await result(await rejected.run(request(pathA, bodyA, { headers: { 'content-type': 'text/plain' } })), 415,
    '{"error":"unsupported_media_type"}');
  await result(await rejected.run(request(pathA, '{')), 400, '{"error":"invalid_json"}');
  expect(rejected.calls).toHaveLength(0);
});

test('donor status bounds upstream JSON to 65536 bytes and never follows redirects', async () => {
  const exact = '{"ok":true}'.padEnd(65536, ' ');
  const p = probe(a, () => new Response(exact, { headers: jsonHeaders }));
  await result(await p.run(request(pathA, bodyA)), 200, exact);
  expect(p.calls).toHaveLength(1);
  let cancelled = false;
  const overflow = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from(exact)); controller.enqueue(Buffer.from(' ')); },
    cancel() { cancelled = true; },
  }), { headers: jsonHeaders });
  for (const upstream of [overflow, () => new Response('{', { headers: jsonHeaders }),
    () => new Response('{}', { headers: { 'content-type': 'text/html' } }),
    () => new Response('{}', { status: 307, headers: { ...jsonHeaders, location: `${a.base}/refund` } })]) {
    const bad = probe(a, upstream);
    await result(await bad.run(request(pathA, bodyA)), 502, invalidUpstream);
    expect(bad.calls).toHaveLength(1);
    expect(bad.calls[0].init.redirect).toBe('manual');
  }
  expect(cancelled).toBe(true);
  const failed = probe(a, () => { throw new Error('upstream private error'); });
  await result(await failed.run(request(pathA, bodyA)), 502, '{"error":"upstream_unavailable"}');
  expect(failed.calls).toHaveLength(1);
});

test('donor fetch and stalled upstream body share a 10-second deadline without retries', async () => {
  const signals: AbortSignal[] = [];
  let cancelled = false;
  const run = (reading: boolean) => proxyD1(request(pathA, bodyA), action, { env: environment(a), fetch: async (_url, init) => {
    const signal = init!.signal!;
    signals.push(signal);
    if (reading) return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: jsonHeaders });
    return new Promise<Response>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  } });
  for (const response of await Promise.all([run(false), run(true)])) await result(response, 504, '{"error":"upstream_timeout"}');
  expect(signals.map(signal => signal.aborted)).toEqual([true, true]);
  expect(cancelled).toBe(true);
});

test('legacy config retains namespace injection and rejects a bare query', async () => {
  const config = { network: 'TESTNET', pool_public_key: poolA, donation_ttl_seconds: 300 };
  const p = probe(a, () => Response.json(config));
  await result(await p.run(request(`${a.base}/config?`, undefined, { method: 'GET' }), 'config'), 400, invalidPath);
  expect(p.calls).toHaveLength(0);
  await result(await p.run(request(`${a.base}/config`, undefined, { method: 'GET' }), 'config'), 200,
    JSON.stringify({ ...config, namespace: namespaceA }));
  expect(p.calls.map(call => call.url)).toEqual([`${a.origin}${a.upstream}/config`]);
});

test('legacy prepare, issue and reconcile retain body scope and normalize successful JSON', async () => {
  for (const route of ['prepare', 'issue', 'reconcile']) {
    const proof = JSON.stringify({ network: 'TESTNET', pool: b.pool, ...(route === 'prepare' ? {} : { namespace: b.namespace }), signature: 'opaque' });
    const p = probe(b, () => new Response(' { "state": "unknown" }\n', { status: 202, headers: jsonHeaders }));
    await result(await p.run(request(`${b.base}/${route}`, proof), route), 202, '{"state":"unknown"}');
    expect(p.calls.map(call => call.url)).toEqual([`${b.origin}${b.upstream}/${route}`]);
    expect(Buffer.from(p.calls[0].init.body as Uint8Array)).toEqual(Buffer.from(proof));
  }
});

test('legacy refund variants retain narrow error filtering', async () => {
  for (const route of ['refund-status', 'refund', 'refund-reconcile', 'refund-remainder-status', 'refund-remainder', 'refund-remainder-reconcile']) {
    const body = JSON.stringify({ version: route.includes('remainder') ? 2 : 1, action: route.replaceAll('-', '_'),
      network: 'TESTNET', namespace: a.namespace, pool: a.pool, request_id: namespaceA });
    const p = probe(a, () => new Response('{"error":"invalid_signature","details":"private"}', { status: 401, headers: jsonHeaders }));
    await result(await p.run(request(`${a.base}/${route}`, body), route), 502, invalidUpstream);
    expect(p.calls.map(call => call.url)).toEqual([`${a.origin}${a.upstream}/${route}`]);
  }
});
