import { StrKey } from '@stellar/stellar-sdk';
import type { D1Config } from './commands';
import { D1_B, assertProfileConfig, matchesBCommand, profileBase, type D1Profile } from './profile';
import { receiptAccount, receiptId } from './receipt-context';
import { parseRefundReceipt, type RefundReceiptContext } from './refund-receipt';

export type ProxyEnvironment = {
  D1_CUSTODY_SUPABASE_URL?: string;
  D1_CUSTODY_ANON_KEY?: string;
  D1_CUSTODY_NAMESPACE?: string;
};

const REQUEST_LIMIT = 8192;
const RESPONSE_LIMIT = 65536;
const TIMEOUT_MS = 10_000;

function jsonResponse(body: BodyInit, status: number): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function json(body: unknown, status: number): Response {
  return jsonResponse(JSON.stringify(body), status);
}

function error(code: string, status: number): Response {
  return json({ error: code }, status);
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function decodePart(part: string): unknown {
  const bytes = Buffer.from(part, 'base64url');
  if (bytes.toString('base64url') !== part) throw new Error('invalid encoding');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

function configuration(env: ProxyEnvironment) {
  const match = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(env.D1_CUSTODY_SUPABASE_URL ?? '');
  const key = env.D1_CUSTODY_ANON_KEY ?? '';
  const namespace = env.D1_CUSTODY_NAMESPACE ?? '';
  if (!match || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(namespace)) return null;
  if (key.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(key)) return null;
  try {
    const [headerPart, payloadPart, signature] = key.split('.');
    const header = decodePart(headerPart);
    const payload = decodePart(payloadPart);
    // Configuration guard only: the deployed gateway verifies the actual JWT signature.
    if (!object(header) || header.alg !== 'HS256' || header.typ !== 'JWT' ||
        !object(payload) || payload.role !== 'anon' || payload.ref !== match[1] ||
        Buffer.from(signature, 'base64url').toString('base64url') !== signature) return null;
    return { origin: `https://${match[1]}.supabase.co`, key, namespace };
  } catch {
    return null;
  }
}

class BodyLimitError extends Error {}

async function readBounded(body: ReadableStream<Uint8Array> | null, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        cancel();
        throw new BodyLimitError();
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

function isJson(headers: Headers): boolean {
  return headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json';
}

function validConfig(value: unknown): value is Omit<D1Config, 'namespace'> {
  return object(value) && Object.keys(value).sort().join(',') === 'donation_ttl_seconds,network,pool_public_key' &&
    value.network === 'TESTNET' && value.donation_ttl_seconds === 300 &&
    typeof value.pool_public_key === 'string' && StrKey.isValidEd25519PublicKey(value.pool_public_key);
}

export { configuration as custodyProxyConfiguration, BodyLimitError, readBounded, isJson, validConfig as isCustodyPublicConfig };

const refundRoutes = [
  { path: 'refund-status', version: 1, action: 'refund_status' },
  { path: 'refund', version: 1, action: 'refund' },
  { path: 'refund-reconcile', version: 1, action: 'refund_reconcile' },
  { path: 'refund-remainder-status', version: 2, action: 'refund_remainder_status' },
  { path: 'refund-remainder', version: 2, action: 'refund_remainder' },
  { path: 'refund-remainder-reconcile', version: 2, action: 'refund_remainder_reconcile' },
] as const;

function refundContext(value: Record<string, unknown>, route: typeof refundRoutes[number], namespace: string): RefundReceiptContext | null {
  if (value.version !== route.version || value.action !== route.action || value.network !== 'TESTNET' || value.namespace !== namespace) return null;
  try {
    // Correlation only: the backend authenticates the pool, administrator and personal proof.
    return Object.freeze({ version: route.version, action: route.action, network: 'TESTNET', namespace: receiptId(value.namespace),
      pool: receiptAccount(value.pool), request_id: receiptId(value.request_id) }) as RefundReceiptContext;
  } catch { return null; }
}

function matchesManualDonorScope(value: Record<string, unknown>, namespace: string): boolean {
  const { network, pool } = value;
  if (network !== 'TESTNET' || value.namespace !== namespace ||
      typeof pool !== 'string' || !StrKey.isValidEd25519PublicKey(pool)) return false;
  try {
    // The proxy has no configured manual pool; custody binds the actual pool and authenticates the proof.
    assertProfileConfig('A', { network, namespace, pool_public_key: pool, donation_ttl_seconds: 300 });
    return true;
  } catch { return false; }
}

export async function proxyD1(
  request: Request,
  action: string,
  dependencies: { env: ProxyEnvironment; fetch: typeof fetch; profile?: D1Profile },
): Promise<Response> {
  const profile = dependencies.profile === undefined ? 'A' : dependencies.profile;
  let base: string;
  try { base = profileBase(profile); } catch { return error('configuration_error', 503); }
  const donorStatus = action === 'donor-payment-status';
  const refundRoute = refundRoutes.find(route => route.path === action);
  if (!donorStatus && !refundRoute && !['config', 'prepare', 'issue', 'reconcile'].includes(action)) return error('unsupported_action', 404);
  const method = action === 'config' ? 'GET' : 'POST';
  if (request.method !== method) return error('method_not_allowed', 405);
  // NextRequest.url normalizes away a bare `?`. Read the underlying Fetch URL for this action only.
  const requestUrl: string = donorStatus ? Reflect.get(Request.prototype, 'url', request) : request.url;
  const url = new URL(requestUrl);
  if (url.pathname !== `${base}/${action}` || url.search || url.hash || requestUrl.includes('?') || requestUrl.includes('#')) {
    return error('invalid_path', 400);
  }
  const settings = configuration(profile === 'B' ? { ...dependencies.env, D1_CUSTODY_NAMESPACE: D1_B.namespace } : dependencies.env);
  if (!settings || (profile === 'B' && settings.origin !== D1_B.origin)) return error('configuration_error', 503);

  let body: Uint8Array | undefined;
  let expectedRefund: RefundReceiptContext | null = null;
  if (method === 'POST') {
    if (!isJson(request.headers)) return error('unsupported_media_type', 415);
    try {
      body = await readBounded(request.body, REQUEST_LIMIT);
      const value = parseJson(body);
      if (!object(value)) return error('invalid_json', 400);
      if (profile === 'B' && !matchesBCommand(value, action)) return error('invalid_request', 400);
      if (donorStatus && profile === 'A' && !matchesManualDonorScope(value, settings.namespace)) return error('invalid_request', 400);
      if (refundRoute) {
        expectedRefund = refundContext(value, refundRoute, settings.namespace);
        if (!expectedRefund) return error('invalid_request', 400);
      }
    } catch (cause) {
      return cause instanceof BodyLimitError ? error('body_too_large', 413) : error('invalid_json', 400);
    }
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<Response>(resolve => {
    timer = setTimeout(() => {
      resolve(error('upstream_timeout', 504));
      controller.abort();
    }, TIMEOUT_MS);
  });
  const forward = async (): Promise<Response> => {
    let upstream: Response;
    try {
      upstream = await dependencies.fetch(`${settings.origin}/functions/v1/d1-custody/${profile === 'B' ? 'video-auto/' : ''}${action}`, {
        method,
        headers: {
          authorization: `Bearer ${settings.key}`, apikey: settings.key,
          accept: 'application/json', 'content-type': 'application/json',
        },
        body: body as BodyInit | undefined,
        redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: controller.signal,
      });
    } catch {
      return error('upstream_unavailable', 502);
    }
    try {
      // Redirects are never followed; neither Location nor any upstream headers escape.
      if ((upstream.status >= 300 && upstream.status < 400) || !isJson(upstream.headers)) {
        void upstream.body?.cancel().catch(() => {});
        return error('invalid_upstream_response', 502);
      }
      const bytes = await readBounded(upstream.body, RESPONSE_LIMIT, controller.signal);
      const value = parseJson(bytes);
      // Leave donor DTO validation to the caller, without normalizing the upstream JSON.
      if (donorStatus) return jsonResponse(bytes as BodyInit, upstream.status);
      const refundConflict = refundRoute && ['refund', 'refund_remainder'].includes(refundRoute.action) && upstream.status === 409 &&
        !(object(value) && Object.prototype.hasOwnProperty.call(value, 'error'));
      if (refundRoute && (upstream.ok || refundConflict)) {
        return json(parseRefundReceipt(upstream.status, value, expectedRefund), upstream.status);
      }
      if (!upstream.ok) {
        if (!object(value) || Object.keys(value).length !== 1 || typeof value.error !== 'string' ||
            !/^[a-z][a-z0-9_]{0,63}$/.test(value.error)) return error('invalid_upstream_response', 502);
        return json(value, upstream.status);
      }
      if (action === 'config') {
        if (upstream.status !== 200 || !validConfig(value) ||
            (profile === 'B' ? value.pool_public_key !== D1_B.pool : value.pool_public_key === D1_B.pool)) return error('invalid_upstream_response', 502);
        return json({ ...value, namespace: settings.namespace }, 200);
      }
      return json(value, upstream.status);
    } catch {
      return error('invalid_upstream_response', 502);
    }
  };
  try {
    return await Promise.race([timeout, forward()]);
  } finally {
    clearTimeout(timer!);
  }
}
