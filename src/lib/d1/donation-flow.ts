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
  let reading: { requestId: string; transactionHash: string; result: Promise<DonationObservation>; expired: () => boolean } | undefined;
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
  function currentRead(session: DonationSession) {
    return reading?.requestId === session.requestId && reading.transactionHash === session.snapshot.transactionHash ? reading : undefined;
  }
  function startRead(session: DonationSession, window?: DonationObservationWindow) {
    const { requestId, snapshot: { transactionHash, intent } } = session;
    const budget = window && { ...window, signal: AbortSignal.any([window.signal, controller.signal]) };
    let attemptSignal: RequestInit['signal'];
    let expired = false, cancelledEarly = false;
    const cancel = () => { cancelledEarly = !!window && performance.now() < window.expiresAt; };
    window?.signal.addEventListener('abort', cancel, { once: true });
    const readTransport: typeof fetch = window ? (url, init) => {
      attemptSignal = init?.signal;
      return fetcher(url, init);
    } : fetcher;
    const result: Promise<DonationObservation> = observeDonation(journal, intent, readTransport, budget).then(value => {
      // The observer aborts its transport on either deadline, but not for negative evidence.
      // If storage outlasted the window, there may not have been a transport yet.
      expired = !!window && value.state === 'unresolved' && !cancelledEarly &&
        (attemptSignal?.aborted ?? performance.now() >= window.expiresAt);
      return value;
    }).finally(() => {
      window?.signal.removeEventListener('abort', cancel);
      if (reading?.result === result) reading = undefined;
    });
    reading = { requestId, transactionHash, result, expired: () => expired };
    return result;
  }
  async function observeOriginal(session: DonationSession, window?: DonationObservationWindow) {
    const startedAt = performance.now();
    const retained = await original(session);
    if (window && (window.signal.aborted || retained.state !== 'submission_claimed' ||
      session.requestId !== retained.requestId || session.snapshot.transactionHash !== retained.snapshot.transactionHash)) {
      throw new Error('d1_flow_original_mismatch');
    }
    const shared = currentRead(retained);
    if (!shared) return startRead(retained, window);
    if (window) {
      // End this caller's wait independently; the shared batch may still serve another caller.
      const signal = AbortSignal.any([window.signal, controller.signal]);
      const unresolved = Object.freeze({ requestId: shared.requestId, transactionHash: shared.transactionHash, state: 'unresolved' as const });
      const remaining = window.expiresAt - performance.now();
      if (signal.aborted || remaining <= 0) return unresolved;
      let stop!: () => void;
      const stopped = new Promise<DonationObservation>(resolve => { stop = () => resolve(unresolved); });
      const timer = setTimeout(stop, remaining);
      signal.addEventListener('abort', stop, { once: true });
      try {
        const result = await Promise.race([shared.result, stopped]);
        return signal.aborted || performance.now() >= window.expiresAt ? unresolved : result;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
      }
    }
    const manualDeadline = startedAt + 10_000;
    const result = await shared.result;
    if (!shared.expired() || controller.signal.aborted || performance.now() >= manualDeadline) return result;
    // Replace only the expired batch, not its automatic result or the manual deadline.
    return currentRead(retained)?.result ?? startRead(retained, { signal: controller.signal, expiresAt: manualDeadline });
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
