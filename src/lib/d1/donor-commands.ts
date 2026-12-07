import { StrKey } from '@stellar/stellar-sdk';
import { validateD1Config, type D1Clock } from './commands';

export type DonorCommand = Readonly<{
  version: 1;
  network: 'TESTNET';
  namespace: string;
  pool: string;
  action: 'donor_payment_status';
  payment_transaction_hash: string;
  payment_operation_id: string;
  timestamp: number;
  payload: Readonly<Record<string, never>>;
  wallet: string;
}>;
export type SignedDonorCommand = DonorCommand & Readonly<{ signature: string }>;

const keys = ['version', 'network', 'namespace', 'pool', 'action', 'payment_transaction_hash',
  'payment_operation_id', 'timestamp', 'payload', 'wallet'];
const systemClock: D1Clock = () => Math.floor(Date.now() / 1000);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function invalid(): never { throw new Error('d1_invalid_donor_command'); }

// Inspect descriptors rather than reading properties: no getter invocation or caller freezing.
function snapshot(value: unknown, fields: string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return;
  if (Reflect.ownKeys(value).length !== fields.length) return;
  const entries: [string, unknown][] = [];
  for (const key of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !('value' in descriptor)) return;
    entries.push([key, descriptor.value]);
  }
  return Object.fromEntries(entries);
}
function matches(value: unknown, pattern: RegExp): value is string {
  // `$` alone also matches before a final newline.
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}
function account(value: unknown): value is string {
  return matches(value, /^G[A-Z2-7]{55}$/) && StrKey.isValidEd25519PublicKey(value);
}
function seconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function signatureEncoding(value: unknown): boolean {
  if (!matches(value, /^[A-Za-z0-9+/]{86}==$/)) return false;
  // Web APIs are also available in Node 22; do not depend on a global Buffer.
  const decoded = atob(value);
  return decoded.length === 64 && btoa(decoded) === value;
}

function validatedSnapshot(config: unknown, command: unknown, clock: D1Clock, allowSigned: boolean): DonorCommand {
  const settings = validateD1Config(config);
  const unsigned = snapshot(command, keys);
  const value = unsigned ?? (allowSigned ? snapshot(command, [...keys, 'signature']) : undefined);
  if (!value) invalid();
  const { version, network, namespace, pool, action, payment_transaction_hash,
    payment_operation_id, timestamp, payload, wallet } = value;
  if (version !== 1 || network !== settings.network || action !== 'donor_payment_status' ||
      !matches(namespace, uuid) || namespace !== settings.namespace ||
      !account(pool) || pool !== settings.pool_public_key || !account(wallet) ||
      !matches(payment_transaction_hash, /^[a-f0-9]{64}$/) ||
      !matches(payment_operation_id, /^[1-9][0-9]{0,18}$/) ||
      BigInt(payment_operation_id) > BigInt('9223372036854775807') ||
      !seconds(timestamp) || !snapshot(payload, [])) invalid();
  if (!unsigned && !signatureEncoding(value.signature)) throw new Error('d1_invalid_signature');
  // All command data, including the empty payload, is detached before external clock code runs.
  const result: DonorCommand = Object.freeze({ version, network, namespace, pool, action,
    payment_transaction_hash, payment_operation_id, timestamp, payload: Object.freeze({}), wallet });
  let now: number;
  try { now = clock(); } catch { invalid(); }
  if (!seconds(now)) invalid();
  if (Math.abs(result.timestamp - now) > 60) throw new Error('d1_stale_donor_command');
  return result;
}

/** Accept only the exact unsigned ten-field shape; return an immutable detached snapshot. */
export function validateDonorCommand(config: unknown, command: unknown, clock: D1Clock = systemClock): DonorCommand {
  return validatedSnapshot(config, command, clock, false);
}

/** Validate unsigned/signed object data; signature encoding acceptance is not authentication. */
export function canonicalDonorUnsignedJson(config: unknown, command: unknown, clock: D1Clock = systemClock): string {
  const unsigned = validatedSnapshot(config, command, clock, true);
  const fields: Readonly<Record<string, unknown>> = unsigned;
  return JSON.stringify(Object.fromEntries(Object.keys(fields).sort().map(key => [key, fields[key]])));
}
