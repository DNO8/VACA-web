import { test, expect } from '@playwright/test';
import { createPrivateKey, createPublicKey, createHash, sign, verify } from 'node:crypto';
import { StrKey } from '@stellar/stellar-sdk';
import { signDonorCommand } from '../../src/lib/d1/donor-wallet-proof';

// Deterministic PUBLIC test seeds; signing/digest oracle is Node crypto, not SDK.
function identity(n: number) {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, n)]), format: 'der', type: 'pkcs8' });
  const pub = createPublicKey(key);
  return { key, pub, address: StrKey.encodeEd25519PublicKey(pub.export({ format: 'der', type: 'spki' }).subarray(-32)) };
}
const donor = identity(37), other = identity(38);
const config = () => ({ network: 'TESTNET', namespace: '12345678-1234-5678-1234-567812345678', pool_public_key: other.address, donation_ttl_seconds: 300 });
const command = () => ({ wallet: donor.address, version: 1, timestamp: 1700000000, pool: other.address,
  payment_transaction_hash: 'c1'.repeat(32), payment_operation_id: '9223372036854775807', payload: {},
  network: 'TESTNET', namespace: config().namespace, action: 'donor_payment_status' });
const canonical = (c = command()) => JSON.stringify({ action: c.action, namespace: c.namespace, network: c.network,
  payload: {}, payment_operation_id: c.payment_operation_id, payment_transaction_hash: c.payment_transaction_hash,
  pool: c.pool, timestamp: c.timestamp, version: c.version, wallet: c.wallet });
const digest = (m: string) => createHash('sha256').update('Stellar Signed Message:\n').update(m).digest();
const proof = (m: string) => sign(null, digest(m), donor.key);
const reply = (m: string) => ({ signerAddress: donor.address, signedMessage: proof(m) });
const now = () => 1700000000;
async function exactError(p: Promise<unknown>, error: string) {
  let caught: unknown;
  try { await p; } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toBe(error);
}

test('S1/S19: one raw canonical proof, independent Ed25519 oracle, detached immutable original identity', async () => {
  for (const encoding of ['bytes', 'base64']) {
    const c = command(), cfg = config(), before = structuredClone({ c, cfg }); let calls = 0;
    const result = await signDonorCommand(cfg, c, async (m, options) => {
      calls++; expect(m).toBe(canonical());
      expect(options).toEqual({ address: donor.address, networkPassphrase: 'Test SDF Network ; September 2015' });
      return { signerAddress: donor.address, signedMessage: encoding === 'bytes' ? new Uint8Array(proof(m)) : proof(m).toString('base64') };
    }, now);
    expect(calls).toBe(1); expect(result).toEqual({ ...before.c, signature: proof(canonical()).toString('base64') });
    expect(verify(null, digest(canonical()), donor.pub, Buffer.from(result.signature, 'base64'))).toBe(true);
    expect(Object.isFrozen(result) && Object.isFrozen(result.payload)).toBe(true);
    expect(result.payload).not.toBe(c.payload); expect({ c, cfg }).toEqual(before);
    expect(Object.isFrozen(c) || Object.isFrozen(cfg)).toBe(false);
  }
});

test('S19: rejects wrong identity, alternate signing domains, noncanonical encoding and preserves errors', async () => {
  const bad: [string, (m: string) => unknown][] = [
    ['d1_signer_mismatch', m => ({ ...reply(m), signerAddress: other.address })],
    ['d1_invalid_signature', m => ({ ...reply(m), signedMessage: sign(null, digest(m), other.key) })],
    ['d1_invalid_signature', m => ({ ...reply(m), signedMessage: sign(null, Buffer.from(m), donor.key) })],
    ['d1_invalid_signature', m => ({ ...reply(m), signedMessage: proof('Stellar Signed Message:\n' + m) })],
    ['d1_invalid_signature', m => ({ ...reply(m), signedMessage: proof(m.replace('9223372036854775807', '1')) })],
    ['d1_invalid_signature', m => ({ ...reply(m), signedMessage: proof(m).toString('base64') + '\n' })],
    ['d1_invalid_signature', m => ({ ...reply(m), signedMessage: proof(m).subarray(1) })],
    ['d1_wallet_error', m => ({ ...reply(m), error: false })],
    ['d1_wallet_error', () => { throw new Error('wallet denied'); }],
    ['d1_wallet_error', () => null],
  ];
  for (const [error, response] of bad) {
    const c = command(), cfg = config(), before = structuredClone({ c, cfg }); let calls = 0;
    await exactError(signDonorCommand(cfg, c, async m => { calls++; return response(m); }, now), error);
    expect(calls).toBe(1); expect({ c, cfg }).toEqual(before);
  }
  let calls = 0;
  for (const [cfg, c, error] of [
    [{ ...config(), network: 'PUBLIC' }, command(), 'd1_invalid_config'],
    [config(), { ...command(), payment_operation_id: '0' }, 'd1_invalid_donor_command'],
    [config(), { ...command(), timestamp: now() - 61 }, 'd1_stale_donor_command'],
  ] as const) await exactError(signDonorCommand(cfg, c, async m => { calls++; return reply(m); }, now), error);
  expect(calls).toBe(0);
});

test('S19/S20: awaiting wallet never renews or replaces snapshot; inclusive freshness, no retries', async () => {
  for (const delta of [-61, -60, 60, 61]) {
    const cfg = config(), c = command(), original = structuredClone(c); let time = now(), calls = 0;
    let release!: (r: unknown) => void;
    const pending = signDonorCommand(cfg, c, async m => {
      calls++; expect(m).toBe(canonical(original)); return new Promise(resolve => { release = resolve; });
    }, () => time);
    c.wallet = other.address; c.payment_transaction_hash = 'de'.repeat(32); c.payment_operation_id = '1';
    c.timestamp += delta; Object.assign(c.payload, { injected: true }); cfg.namespace = 'changed'; cfg.pool_public_key = donor.address;
    const mutated = structuredClone({ cfg, c }); time += delta; release(reply(canonical(original)));
    if (Math.abs(delta) === 60) expect(await pending).toEqual({ ...original, signature: proof(canonical(original)).toString('base64') });
    else await exactError(pending, 'd1_stale_donor_command');
    expect(calls).toBe(1); expect({ cfg, c }).toEqual(mutated);
  }
});
