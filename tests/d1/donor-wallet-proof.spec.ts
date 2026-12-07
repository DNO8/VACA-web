import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { signDonorCommand } from '../../src/lib/d1/donor-wallet-proof';
import type { SignMessage } from '../../src/lib/d1/wallet-proof';

// Public deterministic fixtures; no connected wallet, network or private configuration.
const key = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2));
const config = { network: 'TESTNET', pool_public_key: other.publicKey(),
  namespace: 'abcdef01-2345-6789-abcd-0123456789ab', donation_ttl_seconds: 300 };
const clock = () => 1000;
function command() {
  return { version: 1, network: 'TESTNET', namespace: config.namespace, pool: config.pool_public_key,
    action: 'donor_payment_status', payment_transaction_hash: 'ab'.repeat(32),
    payment_operation_id: '9007199254740993', timestamp: 1000, payload: {}, wallet: key.publicKey() };
}
function canonical(input = command()) {
  return JSON.stringify({ action: input.action, namespace: input.namespace, network: input.network,
    payload: {}, payment_operation_id: input.payment_operation_id,
    payment_transaction_hash: input.payment_transaction_hash, pool: input.pool,
    timestamp: input.timestamp, version: input.version, wallet: input.wallet });
}
const digest = (message: string) => createHash('sha256').update('Stellar Signed Message:\n').update(message).digest();
const proof = (message: string) => key.sign(digest(message));
const reply = (message: string) => ({ signerAddress: key.publicKey(), signedMessage: proof(message) });
function wallet(result: (message: string) => unknown, expected = canonical()) {
  let calls = 0;
  const sign: SignMessage = async (message, options) => {
    calls++;
    expect(message).toBe(expected);
    expect(options).toEqual({ address: key.publicKey(), networkPassphrase: Networks.TESTNET });
    return result(message);
  };
  return { sign, calls: () => calls };
}

for (const [name, encode] of [
  ['Buffer', (b: Buffer) => b], ['Uint8Array', (b: Buffer) => new Uint8Array(b)],
  ['base64', (b: Buffer) => b.toString('base64')],
] as const) {
  test(`${name}: signs raw canonical original identity once and returns frozen signed eleven fields`, async () => {
    const input = command();
    const before = structuredClone(input);
    const port = wallet(message => ({ ...reply(message), signedMessage: encode(proof(message)), error: null }));
    const signed = await signDonorCommand(config, input, port.sign, clock);
    expect(signed).toEqual({ ...before, signature: proof(canonical()).toString('base64') });
    expect(Object.keys(signed)).toHaveLength(11);
    expect(Object.isFrozen(signed)).toBe(true);
    expect(Object.isFrozen(signed.payload)).toBe(true);
    expect(signed.payload).not.toBe(input.payload);
    expect(input).toEqual(before);
    expect(Object.isFrozen(input)).toBe(false);
    expect(port.calls()).toBe(1);
  });
}

const rejected: [string, unknown, unknown, string][] = [
  ['configuration', { ...config, network: 'PUBLIC' }, command(), 'd1_invalid_config'],
  ['signed input', config, { ...command(), signature: Buffer.alloc(64).toString('base64') }, 'd1_invalid_donor_command'],
  ['admin shape', config, { ...command(), action: 'issue', request_id: config.namespace }, 'd1_invalid_donor_command'],
  ['pool scope', config, { ...command(), pool: key.publicKey() }, 'd1_invalid_donor_command'],
  ['namespace scope', config, { ...command(), namespace: '00000000-0000-0000-0000-000000000000' }, 'd1_invalid_donor_command'],
  ['hash encoding', config, { ...command(), payment_transaction_hash: 'AB'.repeat(32) }, 'd1_invalid_donor_command'],
  ['operation overflow', config, { ...command(), payment_operation_id: '9223372036854775808' }, 'd1_invalid_donor_command'],
  ['past window', config, { ...command(), timestamp: 939 }, 'd1_stale_donor_command'],
  ['future window', config, { ...command(), timestamp: 1061 }, 'd1_stale_donor_command'],
];
for (const [name, settings, input, error] of rejected) {
  test(`${name}: rejects before wallet without changing caller data`, async () => {
    const before = structuredClone({ settings, input });
    const port = wallet(reply);
    await expect(signDonorCommand(settings, input, port.sign, clock)).rejects.toThrow(new RegExp(`^${error}$`));
    expect({ settings, input }).toEqual(before);
    expect(port.calls()).toBe(0);
  });
}

const badResults: [string, string, (message: string) => unknown][] = [
  ['throw', 'd1_wallet_error', () => { throw new Error('denied'); }],
  ['rejection', 'd1_wallet_error', () => Promise.reject(new Error('denied'))],
  ...[null, undefined, false, 'reply', 7].map(value => [`nonobject ${String(value)}`, 'd1_wallet_error', () => value] as [string, string, () => unknown]),
  ...[false, 0, '', { message: 'denied' }].map(error => [`error ${JSON.stringify(error)}`, 'd1_wallet_error', (m: string) => ({ ...reply(m), error })] as [string, string, (m: string) => unknown]),
  ['missing signer', 'd1_signer_mismatch', m => ({ signedMessage: proof(m) })],
  ['other signer', 'd1_signer_mismatch', m => ({ ...reply(m), signerAddress: other.publicKey() })],
  ...[undefined, null, {}, [], new Uint8Array(63), new Uint8Array(65), Buffer.alloc(64), 'arbitrary'].map((value, i) =>
    [`invalid bytes ${i}`, 'd1_invalid_signature', () => ({ signerAddress: key.publicKey(), signedMessage: value })] as [string, string, () => unknown]),
  ...[
    ['hex', (b: Buffer) => b.toString('hex')], ['url', (b: Buffer) => b.toString('base64url')],
    ['newline', (b: Buffer) => b.toString('base64') + '\n'],
    ['padding bits', (b: Buffer) => b.toString('base64').slice(0, 85) + 'B=='],
    ['JSON bytes', (b: Buffer) => b.toJSON()],
  ].map(([name, encode]) => [name, 'd1_invalid_signature', (m: string) => ({ ...reply(m), signedMessage: (encode as (b: Buffer) => unknown)(proof(m)) })] as [string, string, (m: string) => unknown]),
  ['wrong key', 'd1_invalid_signature', m => ({ ...reply(m), signedMessage: other.sign(digest(m)) })],
  ['different body', 'd1_invalid_signature', m => ({ ...reply(m), signedMessage: proof(m + ' ') })],
  ['raw body', 'd1_invalid_signature', m => ({ ...reply(m), signedMessage: key.sign(Buffer.from(m)) })],
  ['double prefix/hash', 'd1_invalid_signature', m => ({ ...reply(m), signedMessage: key.sign(digest(digest(m).toString('hex'))) })],
];
for (const [name, error, result] of badResults) {
  test(`${name}: exact error, one wallet call, unchanged input`, async () => {
    const input = command();
    const before = structuredClone(input);
    const port = wallet(result);
    await expect(signDonorCommand(config, input, port.sign, clock)).rejects.toThrow(new RegExp(`^${error}$`));
    expect(input).toEqual(before);
    expect(port.calls()).toBe(1);
  });
}

for (const timestamp of [940, 1060]) {
  test(`inclusive timestamp ${timestamp} and maximum int64 operation remain exact`, async () => {
    const input = { ...command(), timestamp, payment_operation_id: '9223372036854775807' };
    const port = wallet(reply, canonical(input));
    expect(await signDonorCommand(config, input, port.sign, clock)).toEqual({ ...input, signature: proof(canonical(input)).toString('base64') });
    expect(port.calls()).toBe(1);
  });
}

for (const phase of ['clock', 'await'] as const) {
  test(`${phase}: caller mutation cannot replace original configuration or payment identity`, async () => {
    const input = command();
    const settings = { ...config };
    const before = structuredClone(input);
    const mutate = () => {
      input.wallet = other.publicKey(); input.timestamp = 1061;
      input.payment_transaction_hash = 'cd'.repeat(32); input.payment_operation_id = '1';
      Object.assign(input.payload, { unwanted: 'data' });
      settings.pool_public_key = key.publicKey(); settings.namespace = 'changed';
    };
    let release!: (value: unknown) => void;
    const port = wallet(() => new Promise(resolve => { release = resolve; }));
    const pending = signDonorCommand(settings, input, port.sign, () => { if (phase === 'clock') mutate(); return 1000; });
    if (phase === 'await') mutate();
    release(reply(canonical(before)));
    expect(await pending).toEqual({ ...before, signature: proof(canonical(before)).toString('base64') });
    expect(port.calls()).toBe(1);
    expect(Object.isFrozen(settings)).toBe(false);
  });
}

for (const now of [939, 940, 1060, 1061, NaN, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, 'throw'] as const) {
  test(`post-await clock ${now}: revalidates without renewal or retry`, async () => {
    let after = false;
    const input = command();
    const before = structuredClone(input);
    const port = wallet(m => { after = true; return reply(m); });
    const pending = signDonorCommand(config, input, port.sign, () => {
      if (!after) return 1000;
      if (now === 'throw') throw new Error('clock failed');
      return now;
    });
    if (now === 940 || now === 1060) expect(await pending).toEqual({ ...before, signature: proof(canonical()).toString('base64') });
    else await expect(pending).rejects.toThrow(now === 939 || now === 1061 ? /^d1_stale_donor_command$/ : /^d1_invalid_donor_command$/);
    expect(port.calls()).toBe(1);
    expect(input).toEqual(before);
  });
}

test('invalid initial clock rejects before the wallet', async () => {
  const port = wallet(reply);
  const input = command();
  const before = structuredClone(input);
  await expect(signDonorCommand(config, input, port.sign, () => NaN)).rejects.toThrow(/^d1_invalid_donor_command$/);
  expect(port.calls()).toBe(0);
  expect(input).toEqual(before);
});
