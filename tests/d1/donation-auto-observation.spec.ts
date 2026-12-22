import { expect, test } from '@playwright/test';
import { Keypair, Networks, Transaction } from '@stellar/stellar-sdk';
import { observeSubmittedDonation } from '../../src/lib/d1/donation-auto-observation';
import type { DonationJournal } from '../../src/lib/d1/donation-journal';
import { observeDonation } from '../../src/lib/d1/donation-observation';
import { scopeKey } from '../../src/lib/d1/donation-recovery';
import { readDonation } from '../../src/lib/d1/donation-session';
import { buildDonationTransaction, validateSignedDonation } from '../../src/lib/d1/donation-transaction';

test('scope close cancels the real Horizon batch even when its first transport returns late', async () => {
  const wallet = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 17));
  const donor = wallet.publicKey(), requestId = 'abcdef01-2345-6789-abcd-0123456789ab', incidentId = 'synthetic';
  const config = { network: 'TESTNET', namespace: requestId, donation_ttl_seconds: 300,
    pool_public_key: Keypair.fromRawEd25519Seed(Buffer.alloc(32, 18)).publicKey() } as const;
  const built = buildDonationTransaction({ config, donor, request_id: requestId, incident_id: incidentId, asset: { type: 'native' }, amount: '1.0000000' },
    { sequence: '1', fee: '100', timebounds: { minTime: 0, maxTime: 1800000000 } });
  const tx = new Transaction(built.unsignedXdr, Networks.TESTNET);
  tx.sign(wallet);
  const signed = validateSignedDonation(built, { signedTxXdr: tx.toXDR(), signerAddress: donor });
  const { intent, transactionHash } = signed;
  const stored = Object.freeze({ scope: scopeKey({ config, donor, incidentId }), requestId, state: 'submission_claimed' as const,
    intent: JSON.stringify(built), signed: JSON.stringify(signed) });
  let writes = 0;
  const forbidden = (): never => { writes++; throw Error('read-only fixture'); };
  const journal: DonationJournal = { read: async () => stored, close: forbidden, acquire: forbidden, saveSigned: forbidden, claimSubmission: forbidden };
  const session = await readDonation(journal, intent);
  if (!session) throw Error('fixture missing original');

  const scope = new AbortController();
  const base = `https://horizon-testnet.stellar.org/transactions/${transactionHash}`;
  const calls: { url: string; signal?: AbortSignal | null }[] = [];
  let started!: () => void, release!: (response: Response) => void;
  const startedRead = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise<Response>(resolve => { release = resolve; });
  const fetcher: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), signal: init?.signal });
    if (String(url) !== base || init?.method !== 'GET' || calls.length !== 1) throw Error('fixture denied outbound');
    started(); return held;
  };
  const work = observeSubmittedDonation({ state: 'unknown', requestId, transactionHash }, session,
    budget => observeDonation(journal, intent, fetcher, budget), scope.signal, fetcher);
  await startedRead;
  scope.abort();
  await work;
  expect(calls[0].signal?.aborted).toBe(true);
  let cancelled = false;
  release(new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'Content-Type': 'application/json' } }));
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(cancelled).toBe(true);
  expect(calls.map(call => call.url)).toEqual([base]);
  expect(await journal.read(requestId)).toBe(stored);
  expect(writes).toBe(0);
});
