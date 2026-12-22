import type { DonationJournalV3 } from './donation-journal';
import { readDonationAccount } from './donation-account';
import { recoverDonation, scopeKey, validateDonationScope, type DonationScope } from './donation-recovery';
import { acquireDonation, signDonation, type DonationSession, type SignDonationTransaction } from './donation-session';
import { createDonationIntent } from './donation-transaction';
import { submitDonation } from './donation-submission';
import { observeDonation, type DonationObservation, type DonationObservationWindow } from './donation-observation';

export type DonationFlowOptions = DonationScope & Readonly<{
  journal: DonationJournalV3;
  signTransaction: SignDonationTransaction;
  fetcher?: typeof fetch;
  uuid?: () => string;
  now?: () => number;
}>;
/** Decimal text only: no float conversion, rounding, truncation or silent locale substitution. */
function nativeAmount(input: string): string {
  if (typeof input !== 'string' || !/^(0|[1-9][0-9]{0,11})(\.[0-9]{1,7})?$/.test(input)) throw new Error('d1_flow_invalid_amount');
  const [whole, fraction = ''] = input.split('.');
  const amount = `${whole}.${fraction.padEnd(7, '0')}`;
  if (BigInt(amount.replace('.', '')) <= BigInt(0) || BigInt(amount.replace('.', '')) > BigInt('9223372036854775807')) throw new Error('d1_flow_invalid_amount');
  return amount;
}

/** Explicit mutations and read-only observation. Durable journal arbitration owns send exclusion. */
export function createDonationFlow(options: DonationFlowOptions) {
  const context = validateDonationScope(options), { journal, signTransaction } = options;
  const fetcher = options.fetcher ?? globalThis.fetch;
  const uuid = options.uuid ?? (() => globalThis.crypto.randomUUID());
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const controller = new AbortController();
  let busy = false;
  let reading: { requestId: string; transactionHash: string; result: Promise<DonationObservation> } | undefined;
  const active = () => { if (controller.signal.aborted) throw new Error('d1_flow_inactive'); };
  async function exclusive<T>(action: () => Promise<T>): Promise<T> {
    active();
    if (busy) throw new Error('d1_flow_busy');
    busy = true;
    try { return await action(); } finally { busy = false; }
  }
  async function original(session: DonationSession) {
    const recovery = await recoverDonation(journal, context); active();
    if (!recovery || JSON.stringify(recovery.session.snapshot.intent) !== JSON.stringify(session.snapshot.intent)) throw new Error('d1_flow_original_mismatch');
    return recovery.session;
  }
  async function observeOriginal(session: DonationSession, window?: DonationObservationWindow) {
    const retained = await original(session);
    const { requestId, snapshot: { transactionHash, intent } } = retained;
    if (window && (window.signal.aborted || retained.state !== 'submission_claimed' ||
      session.requestId !== requestId || session.snapshot.transactionHash !== transactionHash)) throw new Error('d1_flow_original_mismatch');
    if (reading?.requestId === requestId && reading.transactionHash === transactionHash) return reading.result;
    const budget = window && { ...window, signal: AbortSignal.any([window.signal, controller.signal]) };
    const result = observeDonation(journal, intent, fetcher, budget);
    reading = { requestId, transactionHash, result };
    try { return await result; }
    finally { if (reading?.result === result) reading = undefined; }
  }
  return Object.freeze({
    dispose() { controller.abort(); },
    async recover() { active(); const result = await recoverDonation(journal, context); active(); return result; },
    prepare(input: string) {
      return exclusive(async () => {
        const retained = await recoverDonation(journal, context); active();
        if (retained) return retained;
        const amount = nativeAmount(input);
        const sequence = await readDonationAccount(context.donor, controller.signal, fetcher); active();
        // A scope may have won while the read was pending; don't even propose another UUID then.
        const winner = await recoverDonation(journal, context); active();
        if (winner) return winner;
        const time = now();
        if (!Number.isSafeInteger(time) || time < 0 || !Number.isSafeInteger(time + 180)) throw new Error('d1_flow_invalid_clock');
        const intent = createDonationIntent(context.config, {
          request_id: uuid(), donor: context.donor, incident_id: context.incidentId, asset: { type: 'native' }, amount,
        });
        active();
        const acquired = await acquireDonation(journal, intent, { sequence, fee: '100', timebounds: { minTime: 0, maxTime: time + 180 } });
        const recovery = await recoverDonation(journal, context); active();
        if (!recovery || recovery.session.requestId !== acquired.record.requestId) throw new Error('d1_flow_original_mismatch');
        return recovery;
      });
    },
    discard(session: DonationSession) {
      return exclusive(async () => {
        if (session.state !== 'intent' || session.scope !== scopeKey(context)) throw new Error('d1_journal_not_discardable');
        await journal.discardDraft(session.scope, session.requestId, JSON.stringify(session.snapshot));
      });
    },
    sign(session: DonationSession) {
      return exclusive(async () => {
        const retained = await original(session);
        return signDonation(journal, retained.snapshot.intent, async (wire, settings) => { active(); return signTransaction(wire, settings); });
      });
    },
    send(session: DonationSession) {
      return exclusive(async () => {
        const retained = await original(session);
        return submitDonation(journal, retained.snapshot.intent, fetcher);
      });
    },
    observe(session: DonationSession, window: DonationObservationWindow) {
      active();
      return observeOriginal(session, window);
    },
    check(session: DonationSession) {
      return exclusive(() => observeOriginal(session));
    },
  });
}
export type DonationFlow = ReturnType<typeof createDonationFlow>;
