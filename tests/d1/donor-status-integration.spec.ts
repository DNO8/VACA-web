import { test, expect } from '@playwright/test';
import { Buffer } from 'buffer';
import { hash, Keypair, Networks } from '@stellar/stellar-sdk';
import { lookupDonorPaymentStatus } from '../../src/lib/d1/donor-status-client';
import { proxyD1 } from '../../src/lib/d1/server-proxy';
import { D1_B, profileBase, type D1Profile } from '../../src/lib/d1/profile';
import type { D1Config } from '../../src/lib/d1/commands';
import type { DonationEvidence } from '../../src/lib/d1/donation-evidence';
import type { DonorPaymentStatusSnapshot } from '../../src/lib/d1/donor-payment-status';

// Synthetic key and gateway token only. All fetch ports stay inside this process.
const donor = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 94));
const pool = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 95)).publicKey();
const namespace = '11111111-2222-3333-4444-555555555555';
const project = 'tgqxxnldwiqisopiclmk';
const publicKey = [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
  Buffer.from(JSON.stringify({ role: 'anon', ref: project })).toString('base64url'), 'A'.repeat(43)].join('.');

for (const profile of ['A', 'B'] as const) test(`real client and proxy ${profile} preserve the signed original and exact historical response`, async () => {
  const config: D1Config = { network: 'TESTNET', namespace: profile === 'A' ? namespace : D1_B.namespace,
    pool_public_key: profile === 'A' ? pool : D1_B.pool, donation_ttl_seconds: 300 };
  const evidence: DonationEvidence = { config, request_id: namespace, incident_id: 'incident:integration',
    payment: { transaction_hash: 'a'.repeat(64), operation_id: '9223372036854775807', donor: donor.publicKey(),
      pool: config.pool_public_key, asset: { type: 'native' }, amount: '2.0000000', confirmedAt: 1800000000 },
    ledger: { sequence: 1, hash: 'e'.repeat(64), closed_at: '2027-01-15T08:00:00Z' } };
  const snapshot: DonorPaymentStatusSnapshot = { version: 1, network: 'TESTNET', namespace: config.namespace, pool: config.pool_public_key,
    payment: { transactionHash: evidence.payment.transaction_hash, operationId: evidence.payment.operation_id, donor: donor.publicKey(),
      asset: evidence.payment.asset, grossAmount: evidence.payment.amount, confirmedAt: 1800000000, deadline: '2027-01-15T08:05:00Z' },
    allocations: [{ requestId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', beneficiary: pool, amount: '1.0000000',
      issuance: { state: 'succeeded_observed', transactionHash: 'b'.repeat(64), claimableBalanceId: '00000000' + 'c'.repeat(64) } }],
    snapshot: { kind: 'stored_allocations', readAt: 1800000010, completeness: 'all_stored_allocations' } };
  const original = JSON.stringify({ config, evidence });
  let signatures = 0, browserCalls = 0, upstreamCalls = 0, signedBody = '';
  const fetcher: typeof fetch = async (path, init) => {
    browserCalls++;
    expect(path).toBe(`${profileBase(profile)}/donor-payment-status`);
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error' });
    expect(typeof init?.body).toBe('string');
    signedBody = init?.body as string;
    return proxyD1(new Request(new URL(String(path), 'https://web.example.test'), init), 'donor-payment-status', {
      profile: profile as D1Profile,
      env: { D1_CUSTODY_SUPABASE_URL: `https://${project}.supabase.co`, D1_CUSTODY_ANON_KEY: publicKey, D1_CUSTODY_NAMESPACE: namespace },
      fetch: async (url, upstream) => {
        upstreamCalls++;
        expect(url).toBe(`https://${project}.supabase.co/functions/v1/d1-custody/${profile === 'B' ? 'video-auto/' : ''}donor-payment-status`);
        expect(upstream).toMatchObject({ method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'manual' });
        expect(new Headers(upstream?.headers).get('apikey')).toBe(publicKey);
        expect(new Headers(upstream?.headers).get('authorization')).toBe(`Bearer ${publicKey}`);
        expect(upstream?.body).toBeInstanceOf(Uint8Array);
        const bytes = new TextDecoder().decode(upstream?.body as Uint8Array);
        expect(bytes).toBe(signedBody);
        const { signature, ...command } = JSON.parse(bytes) as Record<string, unknown> & { signature: string };
        expect(command).toEqual({ version: 1, network: 'TESTNET', namespace: config.namespace, pool: config.pool_public_key,
          action: 'donor_payment_status', payment_transaction_hash: evidence.payment.transaction_hash,
          payment_operation_id: evidence.payment.operation_id, timestamp: 1800000010, payload: {}, wallet: donor.publicKey() });
        const canonical = JSON.stringify(Object.fromEntries(Object.keys(command).sort().map(key => [key, command[key]])));
        expect(donor.verify(hash(Buffer.from('Stellar Signed Message:\n' + canonical)), Buffer.from(signature, 'base64'))).toBe(true);
        return new Response(JSON.stringify(snapshot), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
  };
  const result = await lookupDonorPaymentStatus({ config, evidence, profile, signal: new AbortController().signal,
    clock: () => 1800000010, fetcher,
    signMessage: async (message, options) => {
      signatures++;
      expect(options).toEqual({ address: donor.publicKey(), networkPassphrase: Networks.TESTNET });
      expect(message.startsWith('{')).toBe(true);
      return { signerAddress: donor.publicKey(), signedMessage: donor.sign(hash(Buffer.from('Stellar Signed Message:\n' + message))).toString('base64') };
    } });
  expect(result).toEqual({ status: 'available', snapshot });
  expect({ signatures, browserCalls, upstreamCalls }).toEqual({ signatures: 1, browserCalls: 1, upstreamCalls: 1 });
  expect(JSON.stringify({ config, evidence })).toBe(original);
});
