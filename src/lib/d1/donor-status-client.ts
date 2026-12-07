import { validateD1Config, type D1Clock, type D1Config } from './commands';
import type { DonationEvidence } from './donation-evidence';
import { bindDonorPaymentStatus, type DonorPaymentStatusSnapshot } from './donor-payment-status';
import { signDonorCommand } from './donor-wallet-proof';
import { assertProfileConfig, profileBase, type D1Profile } from './profile';
import type { SignMessage } from './wallet-proof';

export interface DonorStatusLookupInput {
  config: D1Config;
  evidence: DonationEvidence;
  profile: D1Profile;
  signMessage: SignMessage;
  signal: AbortSignal;
  clock?: D1Clock;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

const HTTP_ERRORS = {
  invalid_request: 400, invalid_signature: 401, stale_request: 401,
  method_not_allowed: 405, donor_payment_unavailable: 503, not_found: 404, custody_unavailable: 503,
} as const;
const STATUS = { AVAILABLE: 'available', CANCELLED: 'cancelled', UNAVAILABLE: 'unavailable' } as const;
export type DonorStatusErrorCode = keyof typeof HTTP_ERRORS;
export type DonorStatusLookupResult =
  | { status: typeof STATUS.AVAILABLE; snapshot: DonorPaymentStatusSnapshot }
  | { status: typeof STATUS.CANCELLED }
  | { status: typeof STATUS.UNAVAILABLE; code?: DonorStatusErrorCode };

const maximumBytes = 65536;
const maximumBudgetMs = 5000;
const systemClock: D1Clock = () => Math.floor(Date.now() / 1000);

function failure(): never { throw new Error('d1_donor_status_unavailable'); }

/** The caller must settle on abort even if an injected port never settles. */
async function untilAbort<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  let onAbort!: () => void;
  try {
    return await new Promise<T>((resolve, reject) => {
      onAbort = () => reject(new Error('d1_donor_status_aborted'));
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
      work().then(resolve, reject); // Consume late rejection without starting another operation.
    });
  } finally { signal.removeEventListener('abort', onAbort); }
}

function exactJson(text: string): unknown {
  const body: unknown = JSON.parse(text);
  // JSON.parse discards duplicate keys. On valid JSON, a quoted token followed by a
  // colon is a member name; compare decoded names in each object (including escapes).
  const objects: Set<string>[] = [];
  for (const [token, colon] of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"([ \t\r\n]*:)?|[{}]/g)) {
    if (token === '{') objects.push(new Set());
    else if (token === '}') objects.pop();
    else if (colon) {
      const key: string = JSON.parse(token.slice(0, -colon.length));
      const names = objects[objects.length - 1];
      if (names.has(key)) failure();
      names.add(key);
    }
  }
  return body;
}

function unavailable(status: number, body: unknown): DonorStatusLookupResult {
  if (body && typeof body === 'object' && Object.keys(body).length === 1 && 'error' in body) {
    const code = body.error;
    if (typeof code === 'string' && Object.hasOwn(HTTP_ERRORS, code) && HTTP_ERRORS[code as DonorStatusErrorCode] === status) {
      return { status: STATUS.UNAVAILABLE, code: code as DonorStatusErrorCode };
    }
  }
  return { status: STATUS.UNAVAILABLE };
}

async function postStatus(path: string, body: string, fetcher: typeof fetch, signal: AbortSignal, assertBudget: () => void) {
  let stream: ReadableStream<Uint8Array> | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let cancelled = false;
  const cancel = () => {
    if (!stream || cancelled) return;
    cancelled = true;
    try { void (reader ? reader.cancel() : stream.cancel()).catch(() => {}); } catch { /* Best effort. */ }
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    assertBudget();
    const response = await fetcher(path, { method: 'POST', body, signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
    stream = response.body;
    assertBudget();
    if (signal.aborted || response.redirected || !stream ||
      response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') failure();
    reader = stream.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let size = 0, text = '';
    while (true) {
      const chunk = await reader.read();
      assertBudget();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maximumBytes) failure();
      text += decoder.decode(chunk.value, { stream: true });
    }
    return { status: response.status, body: exactJson(text + decoder.decode()) };
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader?.releaseLock();
  }
}

/** Explicit personal-message proof and one read-only lookup. No journal or financial effects. */
export async function lookupDonorPaymentStatus({ config, evidence, profile, signMessage, signal,
  clock = systemClock, fetcher = fetch, timeoutMs = maximumBudgetMs }: DonorStatusLookupInput): Promise<DonorStatusLookupResult> {
  if (signal.aborted) return { status: STATUS.CANCELLED };
  try {
    const settings = validateD1Config(config);
    assertProfileConfig(profile, settings);
    const path = `${profileBase(profile)}/donor-payment-status`;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) failure();
    const { payment, parse } = bindDonorPaymentStatus(settings, evidence);
    const timestamp = clock();
    const command = { version: 1, network: settings.network, namespace: settings.namespace, pool: settings.pool_public_key,
      action: 'donor_payment_status', payment_transaction_hash: payment.transactionHash, payment_operation_id: payment.operationId,
      timestamp, payload: {}, wallet: payment.donor };
    const proof = await untilAbort(signal, () => signDonorCommand(settings, command, (message, options) => {
      if (signal.aborted) failure();
      return signMessage(message, options);
    }, clock));
    if (signal.aborted) return { status: STATUS.CANCELLED };

    // A human wallet prompt does not consume the network/body budget.
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const budgetMs = Math.min(maximumBudgetMs, timeoutMs);
    const deadline = performance.now() + budgetMs;
    const assertBudget = () => {
      if (performance.now() >= deadline) controller.abort();
      if (controller.signal.aborted) failure();
    };
    const timer = setTimeout(abort, budgetMs);
    try {
      const response = await untilAbort(controller.signal, () => postStatus(path, JSON.stringify(proof), fetcher, controller.signal, assertBudget));
      if (signal.aborted) return { status: STATUS.CANCELLED };
      assertBudget();
      const result: DonorStatusLookupResult = response.status === 200
        ? { status: STATUS.AVAILABLE, snapshot: parse(response.body) } : unavailable(response.status, response.body);
      assertBudget();
      return result;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  } catch {
    return { status: signal.aborted ? STATUS.CANCELLED : STATUS.UNAVAILABLE };
  }
}
