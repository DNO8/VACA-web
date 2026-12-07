import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { canonicalDonorUnsignedJson as encode, validateDonorCommand as validate } from '../../src/lib/d1/donor-commands';
const G = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ns = '01234567-89ab-cdef-0123-456789abcdef';
const cfg = { network: 'TESTNET', pool_public_key: G, namespace: ns, donation_ttl_seconds: 300 };
const wire = () => ({ wallet: G, payload: {}, timestamp: 60, payment_operation_id: '9223372036854775807',
  payment_transaction_hash: '0'.repeat(64), action: 'donor_payment_status', pool: G, namespace: ns, network: 'TESTNET', version: 1 });
const literal = '{"action":"donor_payment_status","namespace":"01234567-89ab-cdef-0123-456789abcdef","network":"TESTNET","payload":{},"payment_operation_id":"9223372036854775807","payment_transaction_hash":"0000000000000000000000000000000000000000000000000000000000000000","pool":"GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF","timestamp":60,"version":1,"wallet":"GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"}';
const digest = (v: unknown) => createHash('sha256').update(inspect(v, { depth: 20, getters: false, showHidden: true })).digest('hex');
function reject(v: unknown, error = 'd1_invalid_donor_command', clock = () => 60, config: unknown = cfg, signed = false) {
  const before = digest([v, config]);
  for (const api of signed ? [encode] : [validate, encode]) {
    let message: unknown;
    try { api(config, v, clock); } catch (e) { message = (e as Error).message; }
    expect(message).toBe(error);
    expect(digest([v, config])).toBe(before);
  }
}
test('S1-S3/S19: exact canonical bytes, precision and materialized-data boundary', () => {
  expect(encode(cfg, wire(), () => 0)).toBe(literal);
  for (const id of ['1', '9007199254740992', '9007199254740993', '9223372036854775806', '9223372036854775807']) {
    const v = { ...wire(), payment_operation_id: id };
    expect(encode(cfg, v, () => 120)).toBe(literal.replace('9223372036854775807', id));
  }
  for (const id of ['9223372036854775808', '9999999999999999999', '', '0', '01', '+1', '1e1', '1\n', 1, BigInt(1)]) reject({ ...wire(), payment_operation_id: id });
  const parsed = JSON.parse(literal.replace('"wallet"', '"\\u0077allet"'));
  expect(encode(cfg, parsed, () => 60)).toBe(literal);
  // Duplicate keys and raw size have already been lost: this is deliberately not a decoder.
  const lost = JSON.parse(' '.repeat(8193) + literal.replace('"version":1', '"version":2,"version":1'));
  expect(encode(cfg, lost, () => 60)).toBe(literal);
  for (const timestamp of [0, 60, 120]) expect(validate(cfg, { ...wire(), timestamp }, () => 60).timestamp).toBe(timestamp);
  for (const timestamp of [121, 0]) reject({ ...wire(), timestamp }, 'd1_stale_donor_command', () => timestamp === 0 ? 61 : 60);
  for (const n of [-1, NaN, Infinity, 0.1, Number.MAX_SAFE_INTEGER + 1]) {
    reject({ ...wire(), timestamp: n }); reject(wire(), undefined, () => n);
  }
  reject(wire(), undefined, () => { throw Error('external'); });
});
test('S19: strict shape, scope and pre-clock detached snapshot', () => {
  let reads = 0;
  for (const key of Object.keys(wire())) {
    const missing: Record<string, unknown> = { ...wire() }; delete missing[key]; reject(missing);
    const getter = { ...wire() }; Object.defineProperty(getter, key, { get() { reads++; return 1; } }); reject(getter);
    const hidden = { ...wire() }; Object.defineProperty(hidden, key, { enumerable: false }); reject(hidden);
  }
  for (const extra of ['request_id', 'donation_ttl_seconds', Symbol('extra')]) reject({ ...wire(), [extra]: 'ignored?' });
  for (const payload of [[], Object.create({}), { x: 1 }, Object.defineProperty({}, 'x', { value: 1 }), { [Symbol()]: 1 }]) reject({ ...wire(), payload });
  for (const change of [{ namespace: ns.toUpperCase() }, { pool: G.toLowerCase() }, { wallet: G.slice(0, -1) + 'A' }, { network: 'PUBLIC' }, { action: 'status' }, { payment_transaction_hash: 'A'.repeat(64) }]) reject({ ...wire(), ...change });
  reject(wire(), 'd1_invalid_config', () => 60, { ...cfg, donation_ttl_seconds: 301 });
  reject(null); reject([]); reject(Object.assign(Object.create({}), wire()));
  const v = Object.assign(Object.create(null), wire(), { payload: Object.create(null) });
  const out = validate(cfg, v, () => { v.wallet = 'changed'; v.payload.x = 1; return 60; });
  expect(out.wallet).toBe(G); expect(out.payload).toEqual({}); expect(out).not.toBe(v); expect(out.payload).not.toBe(v.payload);
  expect(Object.isFrozen(out) && Object.isFrozen(out.payload)).toBe(true);
  expect(Object.isFrozen(v) || Object.isFrozen(v.payload) || Object.isFrozen(cfg)).toBe(false);
  const signed = { ...wire(), signature: Buffer.alloc(64).toString('base64') };
  let calls = 0;
  expect(encode(cfg, signed, () => { calls++; signed.signature = 'bad'; signed.payload = { injected: true }; signed.timestamp = 999; return 60; })).toBe(literal);
  expect(calls).toBe(1); expect(reads).toBe(0);
});
test('S19: all final base64 sextets enforce pad bits, not authentication', () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < 64; i++) {
    const signature = 'A'.repeat(85) + alphabet[i] + '==';
    const v = { ...wire(), signature };
    if (i % 16 === 0) expect(encode(cfg, v, () => 60)).toBe(literal);
    else reject(v, 'd1_invalid_signature', () => 60, cfg, true);
  }
  const good = Buffer.alloc(64, 255).toString('base64');
  expect(encode(cfg, { ...wire(), signature: good }, () => 60)).toBe(literal);
  for (const signature of [good.replace(/\//g, '_'), good + '\n', good.slice(0, -1), good + '=', Buffer.alloc(63).toString('base64'), Buffer.alloc(65).toString('base64'), null, 1]) reject({ ...wire(), signature }, 'd1_invalid_signature', () => 60, cfg, true);
});
