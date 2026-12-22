import type { DonationObservation, DonationObservationWindow } from './donation-observation';
import type { DonationSession } from './donation-session';
import type { DonationSubmission } from './donation-submission';

/** Best effort for the winning original only. No payment or UI effects. */
export async function observeSubmittedDonation(
  submission: DonationSubmission, session: DonationSession, observe: (window: DonationObservationWindow) => Promise<DonationObservation>,
  lifetime: AbortSignal, fetcher: typeof fetch = fetch,
): Promise<void> {
  const { requestId, snapshot: { transactionHash, intent } } = session;
  if (lifetime.aborted || session.state !== 'submission_claimed' ||
    (submission.state !== 'response_unverified' && submission.state !== 'unknown') ||
    submission.requestId !== requestId || submission.transactionHash !== transactionHash) return;

  const controller = new AbortController();
  const { signal } = controller;
  const budgetMs = 15_000;
  const end = performance.now() + budgetMs;
  const active = () => !signal.aborted && performance.now() < end;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let pause: ReturnType<typeof setTimeout> | undefined;
  let stop!: () => void;
  const stopped = new Promise<undefined>(resolve => {
    stop = () => { resolve(undefined); controller.abort(); };
    lifetime.addEventListener('abort', stop, { once: true });
    deadline = setTimeout(stop, budgetMs);
  });
  try {
    for (const delay of [0, 2000, 4000]) {
      if (delay) await Promise.race([new Promise<void>(resolve => { pause = setTimeout(resolve, delay); }), stopped]);
      if (!active()) return;
      const result = await Promise.race([observe({ signal, expiresAt: end }), stopped]);
      if (!active() || !result || result.requestId !== requestId || result.transactionHash !== transactionHash) return;
      if (result.state !== 'observed') continue;
      const { evidence } = result;
      if (evidence.request_id !== requestId || evidence.incident_id !== intent.incident_id ||
        evidence.payment.transaction_hash !== transactionHash) return;

      // A timeout, error or even a lost acknowledgment cannot safely authorize another dispatch.
      const notice = fetcher('/api/d1/confirm-payment', {
        method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction_hash: transactionHash, operation_id: evidence.payment.operation_id, incident_id: intent.incident_id }),
      }).then(response => { void response.body?.cancel().catch(() => {}); });
      await Promise.race([notice, stopped]);
      return;
    }
  } catch { /* Recovery and cron are independent; never retry the POST nor change payment state. */ }
  finally {
    clearTimeout(deadline);
    clearTimeout(pause);
    lifetime.removeEventListener('abort', stop);
  }
}
