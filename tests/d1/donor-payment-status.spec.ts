import { expect, test } from '@playwright/test';
import { StrKey } from '@stellar/stellar-sdk';
import type { D1Config } from '../../src/lib/d1/commands';
import type { DonationEvidence } from '../../src/lib/d1/donation-evidence';
import { parseDonorPaymentStatus } from '../../src/lib/d1/donor-payment-status';

const account = (byte: number) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, byte));
const config: D1Config = {
  network: 'TESTNET', pool_public_key: account(1),
  namespace: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', donation_ttl_seconds: 300,
};
const requestId = (index: number) => `bbbbbbbb-bbbb-bbbb-bbbb-${String(index).padStart(12, '0')}`;
const hash = 'ab'.repeat(32), issuanceHash = 'cd'.repeat(32);
const maxAmount = '922337203685.4775807';
const confirmedAt = 1700000000;
const deadline = '2023-11-14T22:18:20Z';
const ledger = { sequence: 1, hash: '11'.repeat(32), closed_at: '2023-11-14T22:13:20Z' };
const evidence = (asset: DonationEvidence['payment']['asset'] = { type: 'native' }): DonationEvidence => ({
  config, incident_id: 'original-incident', request_id: requestId(0), ledger,
  payment: { transaction_hash: hash, operation_id: '9223372036854775807', donor: account(2),
    pool: config.pool_public_key, asset, amount: maxAmount, confirmedAt },
});
const allocation = (index: number) => ({ requestId: requestId(index), beneficiary: account(3), amount: '0.0000001',
  issuance: { state: 'not_recorded', transactionHash: null, claimableBalanceId: null } });
const snapshot = (asset: DonationEvidence['payment']['asset'] = { type: 'native' }) => ({
  version: 1, network: 'TESTNET', namespace: config.namespace, pool: config.pool_public_key,
  payment: { transactionHash: hash, operationId: '9223372036854775807', donor: account(2), asset,
    grossAmount: maxAmount, confirmedAt, deadline },
  allocations: [allocation(1),
    { ...allocation(2), issuance: { state: 'failed_observed', transactionHash: issuanceHash, claimableBalanceId: null } },
    { ...allocation(3), amount: '922337203685.4775805', issuance: { state: 'succeeded_observed',
      transactionHash: 'ef'.repeat(32), claimableBalanceId: '00000000' + '12'.repeat(32) } }],
  snapshot: { kind: 'stored_allocations', readAt: confirmedAt, completeness: 'all_stored_allocations' },
});

function reject(input: unknown, original = evidence(), settings = config) {
  const before = structuredClone({ input, original, settings });
  expect(() => parseDonorPaymentStatus(input, settings, original)).toThrow(/^d1_invalid_donor_payment_status$/);
  expect({ input, original, settings }).toEqual(before);
}

test('exact native and issued snapshots preserve original precision, all issuance variants and distinct allocation IDs', () => {
  for (const asset of [{ type: 'native' }, { type: 'issued', code: 'LongCode12', issuer: account(4) }] as const) {
    const input = snapshot(asset), original = evidence(asset);
    const before = structuredClone({ input, original, config });
    const parsed = parseDonorPaymentStatus(input, config, original);
    expect(parsed).toEqual(input);
    expect(parsed).not.toBe(input);
    expect(parsed.payment.asset).not.toBe(input.payment.asset);
    expect(parsed.allocations[0].issuance).not.toBe(input.allocations[0].issuance);
    expect(parsed.allocations.map(row => row.requestId)).not.toContain(original.request_id);
    expect({ input, original, config }).toEqual(before);
  }
});

test('rejects any foreign original payment and config, without borrowing request or incident identifiers', () => {
  const input = snapshot();
  for (const scope of [{ version: '1' }, { network: 'PUBLIC' }, { namespace: requestId(9) }, { pool: account(5) }]) {
    reject({ ...input, ...scope });
  }
  for (const fields of [{ transactionHash: issuanceHash }, { operationId: '9223372036854775806' }, { donor: account(5) },
    { asset: { type: 'issued', code: 'USD', issuer: account(4) } }, { grossAmount: '922337203685.4775806' },
    { confirmedAt: confirmedAt - 1, deadline: '2023-11-14T22:18:19Z' }]) reject({ ...input, payment: { ...input.payment, ...fields } });
  const asset = { type: 'issued', code: 'USD', issuer: account(4) } as const;
  for (const change of [{ code: 'usd' }, { issuer: account(5) }]) {
    reject(snapshot({ ...asset, ...change }), evidence(asset));
  }
  const original = evidence();
  reject(input, { ...original, config: { ...config, namespace: requestId(9) } });
  reject(input, { ...original, payment: { ...original.payment, pool: account(5) } });
});

test('rejects malformed schema and scalars, including foreign receipt shapes', () => {
  const input = snapshot();
  const { payment, snapshot: meta } = input;
  for (const invalid of [null, [], { status: 'available', presence: [] }, { kind: 'issuance', receipt: {} },
    { ...input, incident: 'original-incident' }, { ...input, allocations: {} },
    { ...input, snapshot: { ...meta, kind: 'live' } }, { ...input, snapshot: { ...meta, completeness: true } },
    { ...input, snapshot: { ...meta, readAt: '1700000000' } },
    { ...input, payment: { ...payment, requestId: requestId(0) } },
    { ...input, payment: { ...payment, asset: { type: 'native', code: '' } } },
    { ...input, payment: { ...payment, asset: { type: 'issued', code: 'USD!', issuer: account(4) } } },
    { ...input, payment: { ...payment, donor: 'G'.repeat(56) } }]) reject(invalid);
  for (const [key, values] of Object.entries({ transactionHash: [hash.toUpperCase(), hash + '\n'],
    operationId: [1, '0', '01', '9223372036854775808'],
    grossAmount: [1, '01.0000000', '1.0', '0.0000000', '922337203685.4775808'],
    confirmedAt: [1.2, -1, 253402300500], deadline: [deadline.replace('Z', '.000Z'), payment.deadline + '\n'] })) {
    for (const value of values) reject({ ...input, payment: { ...payment, [key]: value } });
  }
  for (const [key, value] of Object.entries(input)) {
    const copy = { ...input } as Record<string, unknown>;
    delete copy[key];
    reject(copy);
    let reads = 0;
    Object.defineProperty(copy, key, { enumerable: true, get() { reads++; return value; } });
    expect(() => parseDonorPaymentStatus(copy, config, evidence())).toThrow(/^d1_invalid_donor_payment_status$/);
    expect(reads).toBe(0);
  }
});

test('bounds rows, requires ascending unique UUIDs, and checks issuance and sums in stroops', () => {
  const input = snapshot(), [first, failed, succeeded] = input.allocations;
  const hundred = Array.from({ length: 100 }, (_, i) => allocation(i + 1));
  expect(parseDonorPaymentStatus({ ...input, allocations: hundred }, config, evidence()).allocations).toEqual(hundred);
  expect(parseDonorPaymentStatus({ ...input, allocations: [] }, config, evidence()).allocations).toEqual([]);
  for (const rows of [[...hundred, allocation(101)], [failed, first], [first, first], new Array(1),
    [first, failed, { ...succeeded, amount: '922337203685.4775806' }],
    [{ ...first, amount: '0.0000000' }], [{ ...first, requestId: config.namespace.toUpperCase() }],
    [{ ...first, beneficiary: 'G'.repeat(56) }], [{ ...first, extra: true }],
    [{ ...first, issuance: { ...first.issuance, transactionHash: hash } }],
    [{ ...first, issuance: { ...first.issuance, state: 'pending' } }],
    [{ ...first, issuance: { state: 'not_recorded', transactionHash: null } }],
    [{ ...failed, issuance: { ...failed.issuance, transactionHash: null } }],
    [{ ...failed, issuance: { ...failed.issuance, claimableBalanceId: succeeded.issuance.claimableBalanceId } }],
    [{ ...succeeded, issuance: { ...succeeded.issuance, claimableBalanceId: '00000001' + '12'.repeat(32) } }],
    [{ ...succeeded, issuance: { ...succeeded.issuance, transactionHash: issuanceHash.toUpperCase() } }],
    [{ ...succeeded, issuance: { ...succeeded.issuance, claimableBalanceId: null } }]]) reject({ ...input, allocations: rows });
});

test('snapshot and confirmation have independent bounds and a canonical five-minute deadline', () => {
  const input = snapshot();
  const withTime = (time: number, due: string, readAt: number, rows = input.allocations) => ({
    ...input, payment: { ...input.payment, confirmedAt: time, deadline: due },
    snapshot: { ...input.snapshot, readAt }, allocations: rows,
  });
  const original = (time: number) => ({ ...evidence(), payment: { ...evidence().payment, confirmedAt: time } });
  for (const value of [withTime(0, '1970-01-01T00:05:00Z', 0, []),
    withTime(1, '1970-01-01T00:05:01Z', 1),
    withTime(99999999999, '5138-11-16T09:51:39Z', 99999999999),
    withTime(253402300499, '9999-12-31T23:59:59Z', 253402300799, []),
    withTime(confirmedAt, deadline, 0, [])]) {
    expect(parseDonorPaymentStatus(value, config, original(value.payment.confirmedAt))).toEqual(value);
  }
  for (const value of [withTime(0, '1970-01-01T00:05:00Z', 0),
    withTime(100000000000, '5138-11-16T09:51:40Z', 100000000000),
    withTime(confirmedAt, deadline, confirmedAt - 1), withTime(confirmedAt, deadline, -1, []),
    withTime(confirmedAt, deadline, 253402300800, []), withTime(confirmedAt, deadline, 1.5, []),
    withTime(confirmedAt, '2023-11-14T22:18:21Z', confirmedAt),
    withTime(253402300500, '+010000-01-01T00:00:00Z', 253402300799, [])]) reject(value, original(value.payment.confirmedAt));
});
