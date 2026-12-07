import { test, expect } from '@playwright/test';
import { StrKey } from '@stellar/stellar-sdk';
import { canonicalDonorUnsignedJson, validateDonorCommand, type SignedDonorCommand } from '../../src/lib/d1/donor-commands';

// Public account bytes only; neither seeds nor signing fixtures.
const account = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const other = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const namespace = 'abcdef01-2345-6789-abcd-0123456789ab';
const config = { network: 'TESTNET', pool_public_key: account, namespace, donation_ttl_seconds: 300 };
const clock = () => 1000;
const wire = () => ({ version: 1, network: 'TESTNET', namespace, pool: account,
  action: 'donor_payment_status', payment_transaction_hash: 'ab'.repeat(32),
  payment_operation_id: '9007199254740993', timestamp: 1000, payload: {}, wallet: account });
const signature = 'A'.repeat(86) + '=='; // 64 zero bytes: encoding only, not a valid proof.
const expected = '{"action":"donor_payment_status","namespace":"abcdef01-2345-6789-abcd-0123456789ab","network":"TESTNET","payload":{},"payment_operation_id":"9007199254740993","payment_transaction_hash":"abababababababababababababababababababababababababababababababab","pool":"GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF","timestamp":1000,"version":1,"wallet":"GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"}';
const apis = [validateDonorCommand, canonicalDonorUnsignedJson];
const invalid = 'd1_invalid_donor_command';

// Descriptor snapshots do not invoke getters, including in deliberately hostile inputs.
function state(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  return [Object.getPrototypeOf(value), Object.getOwnPropertyDescriptors(value), Object.isFrozen(value)];
}
function reject(command: unknown, error = invalid, now = clock, settings: unknown = config, signedOnly = false) {
  const payload = command && typeof command === 'object'
    ? Object.getOwnPropertyDescriptor(command, 'payload')?.value : undefined;
  const before = [state(command), state(payload), state(settings)];
  for (const api of signedOnly ? [canonicalDonorUnsignedJson] : apis) {
    expect(() => api(settings, command, now)).toThrow(new RegExp(`^${error}$`));
    expect([state(command), state(payload), state(settings)]).toEqual(before);
  }
}

test('exact unsigned snapshot is detached, frozen and leaves callers mutable', () => {
  const command = wire();
  const before = JSON.stringify(command);
  const result = validateDonorCommand(config, command, clock);
  expect(result).toEqual(command);
  expect(Object.keys(result)).toHaveLength(10);
  expect(result).not.toBe(command);
  expect(result.payload).not.toBe(command.payload);
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.payload)).toBe(true);
  expect(Object.isFrozen(command)).toBe(false);
  expect(Object.isFrozen(command.payload)).toBe(false);
  expect(Object.isFrozen(config)).toBe(false);
  expect(JSON.stringify(command)).toBe(before);
  expect(canonicalDonorUnsignedJson(config, result, clock)).toBe(expected);
});

test('exact ten/eleven fields: no omissions, additions or signed validation', () => {
  for (const signed of [false, true]) {
    const command: Record<string, unknown> = { ...wire(), ...(signed ? { signature } : {}) };
    for (const key of Object.keys(wire())) {
      const missing = { ...command };
      delete missing[key];
      reject(missing, invalid, clock, config, signed);
    }
    reject({ ...command, extra: true }, invalid, clock, config, signed);
  }
  expect(() => validateDonorCommand(config, { ...wire(), signature }, clock)).toThrow(/^d1_invalid_donor_command$/);
  for (const value of [null, undefined, [], 'command', 1, Object.assign([], wire()), Object.assign(Object.create({}), wire())]) reject(value);
});

test('ordinary/null prototypes accepted; accessors, symbols and hidden fields never read', () => {
  const command = Object.assign(Object.create(null), wire(), { payload: Object.create(null) });
  expect(validateDonorCommand(config, command, clock)).toEqual(wire());
  expect(canonicalDonorUnsignedJson(config, command, clock)).toBe(expected);
  let reads = 0;
  for (const signed of [false, true]) {
    for (const key of [...Object.keys(wire()), ...(signed ? ['signature'] : [])]) {
      const value = { ...wire(), ...(signed ? { signature } : {}) };
      Object.defineProperty(value, key, { enumerable: true, get() { reads++; return undefined; } });
      reject(value, invalid, clock, config, signed);
    }
    for (const key of [Symbol('extra'), 'hidden']) {
      const value = { ...wire(), ...(signed ? { signature } : {}) };
      Object.defineProperty(value, key, { value: 1, enumerable: typeof key === 'symbol' });
      reject(value, invalid, clock, config, signed);
    }
  }
  const hidden = wire();
  Object.defineProperty(hidden, 'version', { value: 1, enumerable: false });
  reject(hidden);
  const payload = Object.defineProperty({}, 'x', { get() { reads++; return 1; }, enumerable: true });
  reject({ ...wire(), payload });
  expect(reads).toBe(0);
});

test('scope, constants and config errors retain their exact meanings', () => {
  for (const change of [{ version: 2 }, { version: '1' }, { network: 'PUBLIC' }, { action: 'prepare' },
    { action: 'donor_payment_status\n' }, { pool: other }, { namespace: '00000000-0000-0000-0000-000000000000' }]) reject({ ...wire(), ...change });
  for (const change of [{ network: 'PUBLIC' }, { pool_public_key: 'G'.repeat(56) }, { namespace: namespace.toUpperCase() },
    { namespace: namespace + '\n' }, { donation_ttl_seconds: 301 }, { extra: true }]) {
    reject(wire(), 'd1_invalid_config', clock, { ...config, ...change });
  }
  reject(null, 'd1_invalid_config', clock, null);
});

test('canonical checksummed G accounts, lowercase UUID/hash and no coercion', () => {
  const bad: Record<string, unknown[]> = {
    wallet: [other.toLowerCase(), 'G'.repeat(56), account + '\n', ' ' + account, 1, null, account.slice(0, -1) + 'A'],
    pool: [account.toLowerCase(), 'G'.repeat(56), account + '\n', ' ' + account, 1],
    namespace: [namespace.toUpperCase(), namespace + '\n', ' ' + namespace, namespace.replaceAll('-', ''), 1],
    payment_transaction_hash: ['AB'.repeat(32), 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), 'ab'.repeat(32) + '\n', 1],
  };
  for (const [key, values] of Object.entries(bad)) for (const value of values) reject({ ...wire(), [key]: value });
  expect(validateDonorCommand(config, { ...wire(), wallet: other }, clock).wallet).toBe(other);
});

test('operation IDs retain exact int64 precision, including values above JS safe integers', () => {
  for (const id of ['1', '9007199254740993', '9223372036854775807']) {
    const value = { ...wire(), payment_operation_id: id };
    expect(validateDonorCommand(config, value, clock).payment_operation_id).toBe(id);
    expect(JSON.parse(canonicalDonorUnsignedJson(config, value, clock)).payment_operation_id).toBe(id);
  }
  for (const id of ['9223372036854775808', '9999999999999999999', '1'.repeat(20), '0', '01', '-1', '+1', '1.0', '1e2', ' 1', '1 ', '1\n', '', 1, BigInt(1), null]) {
    reject({ ...wire(), payment_operation_id: id });
  }
});

test('timestamp zero, inclusive ±60, ±61 stale and safe nonnegative seconds', () => {
  for (const [timestamp, now] of [[0, 0], [0, 60], [940, 1000], [1000, 1000], [1060, 1000], [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]]) {
    const value = { ...wire(), timestamp };
    expect(validateDonorCommand(config, value, () => now).timestamp).toBe(timestamp);
    expect(JSON.parse(canonicalDonorUnsignedJson(config, value, () => now)).timestamp).toBe(timestamp);
  }
  for (const timestamp of [939, 1061]) reject({ ...wire(), timestamp }, 'd1_stale_donor_command');
  for (const timestamp of [-1, NaN, Infinity, -Infinity, 1000.5, Number.MAX_SAFE_INTEGER + 1, '1000', null]) reject({ ...wire(), timestamp });
  for (const now of [-1, NaN, Infinity, 1000.5, Number.MAX_SAFE_INTEGER + 1, '1000', null]) reject(wire(), invalid, () => now as number);
  reject(wire(), invalid, () => { throw new Error('clock unavailable'); });
  const timestamp = Math.floor(Date.now() / 1000);
  expect(validateDonorCommand(config, { ...wire(), timestamp }).timestamp).toBe(timestamp);
  expect(JSON.parse(canonicalDonorUnsignedJson(config, { ...wire(), timestamp })).timestamp).toBe(timestamp);
});

test('payload is exactly an empty plain data object', () => {
  for (const payload of [null, [], '', 0, { x: 1 }, Object.create({ x: 1 }), new Date(0),
    Object.defineProperty({}, 'x', { value: 1 }), { [Symbol('x')]: 1 }]) reject({ ...wire(), payload });
});

test('all unsigned and signed data is snapshotted before the single injected clock call', () => {
  for (const api of apis) {
    const command = wire();
    const originalPayload = command.payload;
    const settings = { ...config };
    let calls = 0;
    const result = api(settings, command, () => {
      calls++;
      Object.assign(command, { timestamp: 5000, wallet: other, payment_operation_id: '2', extra: true });
      Object.assign(originalPayload, { injected: true });
      settings.namespace = 'changed';
      return 1000;
    });
    expect(calls).toBe(1);
    expect(typeof result === 'string' ? result : JSON.stringify(result.payload)).toBe(typeof result === 'string' ? expected : '{}');
    if (typeof result !== 'string') expect(result).toEqual(wire());
  }
  const signed = { ...wire(), signature };
  expect(canonicalDonorUnsignedJson(config, signed, () => {
    signed.signature = 'broken'; signed.payment_operation_id = '2'; return 1000;
  })).toBe(expected);
});

test('literal canonical JSON: shuffled keys, parsed escapes, only signature removed, no LF', () => {
  const shuffled = Object.fromEntries(Object.entries(wire()).reverse());
  const parsed = JSON.parse(expected.replace('"action"', '"\\u0061ction"').replace('donor_payment_status', '\\u0064onor_payment_status'));
  const signed: SignedDonorCommand = { ...validateDonorCommand(config, wire(), clock), signature };
  for (const value of [wire(), shuffled, parsed, signed, Object.assign(Object.create(null), signed)]) {
    expect(canonicalDonorUnsignedJson(config, value, clock)).toBe(expected);
  }
  expect(expected.endsWith('\n')).toBe(false);
  reject({ ...signed, request_id: namespace }, invalid, clock, config, true);
});

test('signed encoding accepts 64 bytes without authenticating and rejects all noncanonical forms', () => {
  // Includes + and / to distinguish standard base64 from base64url.
  const varied = btoa(String.fromCharCode(...new Uint8Array(64).fill(251)));
  for (const value of [signature, varied]) expect(canonicalDonorUnsignedJson(config, { ...wire(), signature: value }, clock)).toBe(expected);
  for (const value of [undefined, null, 1, '', signature + '\n', ' ' + signature, signature.slice(0, -1),
    signature + '=', 'A'.repeat(84), 'A'.repeat(87) + '=', 'A'.repeat(85) + 'B==',
    varied.replaceAll('+', '-').replaceAll('/', '_'), '!'.repeat(86) + '==']) {
    reject({ ...wire(), signature: value }, 'd1_invalid_signature', clock, config, true);
  }
});
