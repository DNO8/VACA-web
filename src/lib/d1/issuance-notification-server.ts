import { Buffer } from 'node:buffer';
import { Networks, Transaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { assertHorizonUnmuxed, horizonLedgerSequence, horizonRecord, readHorizonPayment,
  readHorizonPaymentLedger, successfulResult } from './donation-evidence';
import { donationMemoHash } from './donation-transaction';
import { D1_B } from './profile';
import { receiptAccount, receiptAmount, receiptAssert, receiptIncident, receiptRecord, receiptString } from './receipt-context';
import { BodyLimitError, custodyProxyConfiguration, isCustodyPublicConfig, isJson, readBounded, type ProxyEnvironment } from './server-proxy';

const horizon = 'https://horizon-testnet.stellar.org';
const custodyPath = '/functions/v1/d1-custody';
const hintKeys = ['transaction_hash', 'operation_id', 'incident_id'];
const wireLimit = 1024;
const timeoutMs = 5000;
const windowMs = 10_000;
const maxAdmissions = 24;
const maxConcurrent = 4;
const admissions: number[] = [];
const inFlight = new Set<string>();
const attempted = new Map<string, number>();
let activeRequests = 0;

type NotificationEnvironment = ProxyEnvironment & { D1_ISSUANCE_NOTIFICATION_TOKEN?: string };

function error(status: number, code: string): Response {
  return Response.json({ error: code }, { status, headers: { 'cache-control': 'no-store' } });
}

function decode(bytes: Uint8Array, members?: number): unknown {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const json: unknown = JSON.parse(text);
  if (members !== undefined) {
    // Only used with exact flat-object schemas. JSON.parse drops duplicate names
    // (including escaped aliases), but every named member still counts on the wire.
    const names = [...text.matchAll(/"(?:[^"\\]|\\[\s\S])*"([ \t\r\n]*:)?/g)].filter(match => match[1]);
    receiptAssert(names.length === members);
  }
  return json;
}

function parseHint(bytes: Uint8Array) {
  const { transaction_hash, operation_id, incident_id } = receiptRecord(decode(bytes, hintKeys.length), hintKeys);
  return { transaction_hash: receiptString(transaction_hash, /^[0-9a-f]{64}$/),
    operation_id: receiptString(operation_id, /^[1-9][0-9]{0,18}$/), incident_id: receiptIncident(incident_id) };
}

function readSettings(env: NotificationEnvironment) {
  const token = env.D1_ISSUANCE_NOTIFICATION_TOKEN;
  if (token?.length !== 43 || Buffer.from(token, 'base64url').toString('base64url') !== token) return null;
  const settings = custodyProxyConfiguration(env);
  if (!settings || settings.origin === D1_B.origin || settings.namespace === D1_B.namespace ||
      settings.namespace.length !== 36 || ![settings.origin, `${settings.origin}/`].includes(env.D1_CUSTODY_SUPABASE_URL ?? '')) return null;
  const headers = { authorization: `Bearer ${settings.key}`, apikey: settings.key,
    accept: 'application/json', 'content-type': 'application/json' };
  return { target: settings.origin + custodyPath, headers, token };
}

async function verifyPayment(hint: ReturnType<typeof parseHint>, pool: string, read: (url: string) => Promise<unknown>) {
  const base = `${horizon}/transactions/${hint.transaction_hash}`;
  const tx = horizonRecord(await read(base), ['hash', 'successful', 'operation_count', 'source_account',
    'source_account_sequence', 'ledger', 'envelope_xdr', 'result_xdr', 'created_at']);
  receiptAssert(tx.hash === hint.transaction_hash && tx.successful === true && tx.operation_count === 1);
  const sequence = horizonLedgerSequence(tx.ledger);
  const donor = receiptAccount(tx.source_account);
  assertHorizonUnmuxed(tx, ['source_account']);
  receiptAssert(typeof tx.envelope_xdr === 'string');
  const envelope = TransactionBuilder.fromXDR(tx.envelope_xdr, Networks.TESTNET);
  receiptAssert(envelope instanceof Transaction && envelope.toEnvelope().switch().value === xdr.EnvelopeType.envelopeTypeTx().value &&
    envelope.toXDR() === tx.envelope_xdr && envelope.hash().toString('hex') === hint.transaction_hash);
  receiptAssert(envelope.source === donor && envelope.sequence === tx.source_account_sequence && envelope.operations.length === 1);
  const [payment] = envelope.operations;
  receiptAssert(payment.type === 'payment' && payment.asset.isNative() && payment.destination === pool && (payment.source ?? donor) === donor);
  receiptAssert(envelope.memo.type === 'hash' && Buffer.isBuffer(envelope.memo.value) &&
    envelope.memo.value.equals(donationMemoHash(hint.incident_id)));
  successfulResult(tx.result_xdr);
  const { operationId, createdAt } = readHorizonPayment(await read(`${base}/operations?limit=2&order=asc`), {
    transaction_hash: hint.transaction_hash, donor, pool, amount: receiptAmount(payment.amount), asset: { type: 'native' },
  });
  receiptAssert(operationId === hint.operation_id);
  readHorizonPaymentLedger(await read(`${horizon}/ledgers/${sequence}`), sequence, tx.created_at, createdAt);
}

/** Independently validate a public hint; the private receiver alone resolves the incident. */
export async function confirmPayment(request: Request, env: NotificationEnvironment, fetcher: typeof fetch): Promise<Response> {
  const requestUrl: string = Reflect.get(Request.prototype, 'url', request);
  if (new URL(requestUrl).pathname !== '/api/d1/confirm-payment' || requestUrl.includes('?') || requestUrl.includes('#')) {
    return error(400, 'invalid_request');
  }
  if (!isJson(request.headers)) return error(415, 'unsupported_media_type');
  const now = Date.now();
  while (admissions.length && admissions[0] <= now - windowMs) admissions.shift();
  if (activeRequests >= maxConcurrent || admissions.length >= maxAdmissions) return error(429, 'confirmation_limited');
  admissions.push(now);
  activeRequests++;
  for (const [hash, expires] of attempted) if (expires <= now) attempted.delete(hash);

  const controller = new AbortController();
  const { signal } = controller;
  const end = performance.now() + timeoutMs;
  const timeout = () => error(504, 'confirmation_timeout');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ownedHash: string | undefined;
  const checkBudget = () => {
    if (performance.now() >= end) controller.abort();
    receiptAssert(!signal.aborted);
  };
  const deadline = new Promise<Response>(resolve => {
    timer = setTimeout(() => { resolve(timeout()); controller.abort(); }, timeoutMs);
  });
  const upstream = async (url: string, init: RequestInit, limit: number, kind: 'horizon' | 'config' | 'ack') => {
    checkBudget();
    const response = await fetcher(url, { ...init, signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    const media = isJson(response.headers) || (kind === 'horizon' &&
      response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'application/hal+json');
    if (signal.aborted || response.status !== 200 || response.redirected || (response.url && response.url !== url) || !media ||
        (kind === 'ack' && response.headers.get('cache-control')?.toLowerCase() !== 'no-store')) {
      void response.body?.cancel().catch(() => {});
      throw new Error('invalid upstream');
    }
    const bytes = await readBounded(response.body, limit, signal);
    checkBudget();
    return decode(bytes, kind === 'ack' ? 1 : kind === 'config' ? 3 : undefined);
  };
  const work = async () => {
    let hint: ReturnType<typeof parseHint>;
    try {
      hint = parseHint(await readBounded(request.body, wireLimit, signal));
      checkBudget();
    } catch (cause) {
      if (signal.aborted) return timeout();
      return cause instanceof BodyLimitError ? error(413, 'body_too_large') : error(400, 'invalid_request');
    }
    const settings = readSettings(env);
    if (!settings) return error(503, 'configuration_error');
    const { transaction_hash, operation_id } = hint;
    if (inFlight.has(transaction_hash) || attempted.has(transaction_hash)) return error(429, 'confirmation_limited');
    inFlight.add(transaction_hash);
    ownedHash = transaction_hash;

    let pool: string;
    try {
      const config = await upstream(`${settings.target}/config`, { method: 'GET', headers: settings.headers }, 4096, 'config');
      receiptAssert(isCustodyPublicConfig(config) && config.pool_public_key !== D1_B.pool);
      pool = config.pool_public_key;
    } catch { return signal.aborted ? timeout() : error(503, 'configuration_error'); }
    try {
      await verifyPayment(hint, pool, url => upstream(url, { method: 'GET', headers: { accept: 'application/json' } }, 65536, 'horizon'));
      checkBudget();
    } catch { return signal.aborted ? timeout() : error(422, 'payment_unverified'); }

    // Reserve the attempt synchronously before the POST. An error may hide a
    // delivered request, so it remains suppressed, but never represented as an ACK.
    if (attempted.size >= 2 * maxAdmissions) return error(429, 'confirmation_limited');
    attempted.set(transaction_hash, Date.now() + windowMs);
    try {
      const ack = await upstream(`${settings.target}/internal-issuance-notify`, {
        method: 'POST', headers: { ...settings.headers, 'x-d1-notification-token': settings.token },
        body: JSON.stringify({ transaction_hash, operation_id }),
      }, wireLimit, 'ack');
      receiptAssert(receiptRecord(ack, ['ok']).ok === true);
      return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
    } catch { return signal.aborted ? timeout() : error(502, 'notification_unavailable'); }
  };
  try {
    return await Promise.race([deadline, work()]);
  } finally {
    clearTimeout(timer);
    if (ownedHash !== undefined) inFlight.delete(ownedHash);
    activeRequests--;
  }
}
