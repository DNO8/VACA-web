import { validateD1Config, type D1Config } from './commands';
import type { DonationEvidence } from './donation-evidence';
import {
  originalDeadline, receiptAccount, receiptAmount, receiptAssert, receiptAsset, receiptId,
  receiptRecord, receiptString, receiptStroops, type D1Asset,
} from './receipt-context';

const ISSUANCE = { NOT_RECORDED: 'not_recorded', FAILED: 'failed_observed', SUCCEEDED: 'succeeded_observed' } as const;
export type DonorPaymentIssuance = Readonly<
  | { state: typeof ISSUANCE.NOT_RECORDED; transactionHash: null; claimableBalanceId: null }
  | { state: typeof ISSUANCE.FAILED; transactionHash: string; claimableBalanceId: null }
  | { state: typeof ISSUANCE.SUCCEEDED; transactionHash: string; claimableBalanceId: string }
>;
export interface DonorPaymentStatusPayment {
  readonly transactionHash: string;
  readonly operationId: string;
  readonly donor: string;
  readonly asset: D1Asset;
  readonly grossAmount: string;
  readonly confirmedAt: number;
  readonly deadline: string;
}
export interface DonorPaymentAllocation {
  readonly requestId: string;
  readonly beneficiary: string;
  readonly amount: string;
  readonly issuance: DonorPaymentIssuance;
}
export interface DonorPaymentSnapshotMetadata {
  readonly kind: 'stored_allocations';
  readonly readAt: number;
  readonly completeness: 'all_stored_allocations';
}
export interface DonorPaymentStatusSnapshot {
  readonly version: 1;
  readonly network: 'TESTNET';
  readonly namespace: string;
  readonly pool: string;
  readonly payment: DonorPaymentStatusPayment;
  readonly allocations: readonly DonorPaymentAllocation[];
  readonly snapshot: DonorPaymentSnapshotMetadata;
}

const maxInt64 = BigInt('9223372036854775807');
const maxConfirmedAt = 253402300499;
const maxReadAt = 253402300799;
const hash = (value: unknown) => receiptString(value, /^[a-f0-9]{64}$/);
const account = (value: unknown) => receiptAccount(receiptString(value, /^G[A-Z2-7]{55}$/));
function operation(value: unknown): string {
  const id = receiptString(value, /^[1-9][0-9]{0,18}$/);
  receiptAssert(BigInt(id) <= maxInt64);
  return id;
}
function amount(value: unknown): string {
  const canonical = receiptAmount(value);
  receiptAssert(receiptStroops(canonical) <= maxInt64);
  return canonical;
}
function asset(value: unknown): D1Asset {
  const result = receiptAsset(value);
  if (result.type === 'issued') account(result.issuer);
  return result;
}
function seconds(value: unknown, max: number): number {
  receiptAssert(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max);
  return value;
}
function issuance(value: unknown): DonorPaymentIssuance {
  const { state, transactionHash, claimableBalanceId } = receiptRecord(value, ['state', 'transactionHash', 'claimableBalanceId']);
  if (state === ISSUANCE.NOT_RECORDED) {
    receiptAssert(transactionHash === null && claimableBalanceId === null);
    return Object.freeze({ state, transactionHash, claimableBalanceId });
  }
  if (state === ISSUANCE.FAILED) {
    receiptAssert(claimableBalanceId === null);
    return Object.freeze({ state, transactionHash: hash(transactionHash), claimableBalanceId });
  }
  receiptAssert(state === ISSUANCE.SUCCEEDED);
  return Object.freeze({ state, transactionHash: hash(transactionHash), claimableBalanceId: receiptString(claimableBalanceId, /^00000000[a-f0-9]{64}$/) });
}
function allocations(value: unknown, payment: DonorPaymentStatusPayment, readAt: number): readonly DonorPaymentAllocation[] {
  receiptAssert(Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype && value.length <= 100);
  receiptAssert(Reflect.ownKeys(value).length === value.length + 1);
  if (value.length) receiptAssert(payment.confirmedAt >= 1 && payment.confirmedAt <= 99999999999 && payment.confirmedAt <= readAt);
  let previous = '', total = BigInt(0);
  const gross = receiptStroops(payment.grossAmount);
  const result: DonorPaymentAllocation[] = [];
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, i);
    receiptAssert(descriptor?.enumerable && 'value' in descriptor);
    const row = receiptRecord(descriptor.value, ['requestId', 'beneficiary', 'amount', 'issuance']);
    const requestId = receiptId(row.requestId), share = amount(row.amount);
    total += receiptStroops(share);
    receiptAssert(requestId > previous && total <= gross);
    previous = requestId;
    result.push(Object.freeze({ requestId, beneficiary: account(row.beneficiary), amount: share, issuance: issuance(row.issuance) }));
  }
  return Object.freeze(result);
}
function withStatusError<T>(work: () => T): T {
  try { return work(); } catch { throw new Error('d1_invalid_donor_payment_status'); }
}

/** Capture the validated original before any wallet or network port can change caller state. */
export function bindDonorPaymentStatus(config: D1Config, evidence: DonationEvidence) {
  return withStatusError(() => {
    const settings = validateD1Config(config), observed = validateD1Config(evidence.config);
    const { network, namespace, pool_public_key: pool } = settings;
    receiptAssert(network === observed.network && namespace === observed.namespace && pool === observed.pool_public_key);
    account(pool);
    const original = receiptRecord(evidence.payment, ['transaction_hash', 'operation_id', 'donor', 'pool', 'asset', 'amount', 'confirmedAt']);
    receiptAssert(original.pool === pool);
    const confirmedAt = seconds(original.confirmedAt, maxConfirmedAt);
    const payment: DonorPaymentStatusPayment = Object.freeze({ transactionHash: hash(original.transaction_hash),
      operationId: operation(original.operation_id), donor: account(original.donor), asset: asset(original.asset),
      grossAmount: amount(original.amount), confirmedAt, deadline: originalDeadline(confirmedAt) });

    function parse(value: unknown): DonorPaymentStatusSnapshot {
      return withStatusError(() => {
        const root = receiptRecord(value, ['version', 'network', 'namespace', 'pool', 'payment', 'allocations', 'snapshot']);
        receiptAssert(root.version === 1 && root.network === network && root.namespace === namespace && root.pool === pool);
        const details = receiptRecord(root.payment, ['transactionHash', 'operationId', 'donor', 'asset', 'grossAmount', 'confirmedAt', 'deadline']);
        const actualAsset = asset(details.asset);
        receiptAssert(actualAsset.type === payment.asset.type && (actualAsset.type === 'native' ||
          (payment.asset.type === 'issued' && actualAsset.code === payment.asset.code && actualAsset.issuer === payment.asset.issuer)));
        receiptAssert(details.transactionHash === payment.transactionHash && details.operationId === payment.operationId &&
          details.donor === payment.donor && details.grossAmount === payment.grossAmount &&
          details.confirmedAt === confirmedAt && details.deadline === payment.deadline);
        const meta = receiptRecord(root.snapshot, ['kind', 'readAt', 'completeness']);
        receiptAssert(meta.kind === 'stored_allocations' && meta.completeness === 'all_stored_allocations');
        const readAt = seconds(meta.readAt, maxReadAt);
        return Object.freeze({ version: 1, network, namespace, pool, payment, allocations: allocations(root.allocations, payment, readAt),
          snapshot: Object.freeze({ kind: meta.kind, readAt, completeness: meta.completeness }) });
      });
    }
    return Object.freeze({ payment, parse });
  });
}

/** Validate the exact stored snapshot against an accepted original, not against its allocation IDs. */
export function parseDonorPaymentStatus(value: unknown, config: D1Config, evidence: DonationEvidence): DonorPaymentStatusSnapshot {
  return bindDonorPaymentStatus(config, evidence).parse(value);
}
