'use client';

import { useId } from 'react';
import type { StrKey } from '../lib/i18n';
import type { DonorStatusLookupResult } from '../lib/d1/donor-status-client';

interface DonorStatusViewProps {
  available: boolean;
  busy: boolean;
  result: DonorStatusLookupResult | null;
  onLookup: () => void;
  t: (key: StrKey, vars?: Record<string, string | number>) => string;
}
const issuanceLabels = {
  not_recorded: 'd1_donor_status_not_recorded',
  failed_observed: 'd1_donor_status_failed_observed',
  succeeded_observed: 'd1_donor_status_succeeded_observed',
} as const;

/** Historical database projection only; never current claimability or permission for a new payment. */
export default function D1DonorStatusView({ available, busy, result, onLookup, t }: DonorStatusViewProps) {
  const id = useId();
  const snapshot = result?.status === 'available' ? result.snapshot : null;
  const capturedAt = snapshot ? new Date(snapshot.snapshot.readAt * 1000).toISOString() : null;
  return <section aria-labelledby={`${id}-title`} className="space-y-2 border-t border-[var(--border-primary)] pt-2">
    <h4 id={`${id}-title`} className="font-semibold">{t('d1_donor_status_title')}</h4>
    <p id={`${id}-proof`}>{t('d1_donor_status_proof_notice')}</p>
    {!available && <p id={`${id}-required`}>{t('d1_donor_status_requires_observation')}</p>}
    <button type="button" disabled={busy || !available} onClick={onLookup}
      aria-describedby={`${id}-proof${available ? '' : ` ${id}-required`}`}
      className="min-h-12 w-full rounded border border-[var(--gold-primary)] px-2 py-2 text-xs font-semibold text-[var(--gold-primary)] disabled:opacity-40">
      {t('d1_donor_status_lookup')}
    </button>
    <p className="text-[var(--text-muted)]">{t('d1_donor_status_history_notice')}</p>
    {result?.status === 'unavailable' && <p role="alert" tabIndex={-1} className="text-red-400">{t('d1_donor_status_unavailable')}</p>}
    {snapshot && capturedAt && <>
      <p role="status" aria-live="polite" aria-labelledby={`${id}-title`}>
        {t('d1_donor_status_snapshot')} <time dateTime={capturedAt}>{capturedAt}</time>
      </p>
      <p>{t('d1_donor_status_operation')}: <code>{snapshot.payment.operationId}</code></p>
      {snapshot.allocations.length === 0 ? <p>{t('d1_donor_status_no_allocations')}</p> :
        <ul className="space-y-3">
          {snapshot.allocations.map(allocation => <li key={allocation.requestId} className="space-y-1 break-all">
            <p>{t('d1_donor_status_allocation')}: <code>{allocation.requestId}</code></p>
            <p>{t('d1_donor_status_beneficiary')}: <code>{allocation.beneficiary}</code></p>
            <p>{t('d1_donor_status_amount')}: {`${allocation.amount} ${snapshot.payment.asset.type === 'native' ? 'XLM' : snapshot.payment.asset.code}`}</p>
            <p>{t(issuanceLabels[allocation.issuance.state])}</p>
            {allocation.issuance.transactionHash !== null && <p>{t('d1_donor_status_issuance_hash')}: <code>{allocation.issuance.transactionHash}</code></p>}
            {allocation.issuance.claimableBalanceId !== null && <p>{t('d1_donor_status_balance')}: <code>{allocation.issuance.claimableBalanceId}</code></p>}
          </li>)}
        </ul>}
    </>}
  </section>;
}
