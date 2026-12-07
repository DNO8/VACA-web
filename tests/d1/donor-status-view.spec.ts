import { test, expect } from '@playwright/test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import ts from 'typescript';
import type DonorStatusView from '../../src/components/D1DonorStatusView';
import type { DonorPaymentStatusSnapshot } from '../../src/lib/d1/donor-payment-status';

type Props = ComponentProps<typeof DonorStatusView>;
const t = (key: string) => key;
function snapshot(): DonorPaymentStatusSnapshot {
  return { version: 1, network: 'TESTNET', namespace: '11111111-2222-3333-4444-555555555555', pool: 'render-only-pool',
    payment: { transactionHash: 'a'.repeat(64), operationId: '9223372036854775807', donor: 'render-only-donor',
      asset: { type: 'native' }, grossAmount: '1.0000000', confirmedAt: 1700000000, deadline: '2023-11-14T22:18:20Z' },
    allocations: [], snapshot: { kind: 'stored_allocations', readAt: 1700000010, completeness: 'all_stored_allocations' } };
}
async function render(overrides: Partial<Props> = {}) {
  // Match the existing offline view harness: TSX uses the automatic JSX runtime.
  const file = resolve(__dirname, '../../src/components/D1DonorStatusView.tsx');
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } });
  const exports: { default?: typeof DonorStatusView } = {};
  new Function('require', 'exports', compiled.outputText)(createRequire(file), exports);
  const View = exports.default;
  if (!View) throw new Error('Missing donor status view export');
  let calls = 0;
  const html = renderToStaticMarkup(createElement(View, { available: false, busy: false, result: null,
    onLookup: () => { calls++; }, t, ...overrides }));
  expect(calls).toBe(0);
  return html;
}

test('status lookup is explicit, unavailable without live observation, and locked during other work', async () => {
  const absent = await render();
  expect(absent).toContain('d1_donor_status_lookup');
  expect(absent).toMatch(/<button[^>]*type="button"[^>]*\sdisabled(?:=|[\s>])/);
  expect(absent).toContain('d1_donor_status_requires_observation');
  expect(absent).toContain('d1_donor_status_proof_notice');
  expect(absent).toContain('d1_donor_status_history_notice');
  expect(absent).not.toContain('role="status"');
  const available = await render({ available: true });
  expect(available).not.toMatch(/<button[^>]*\sdisabled(?:=|[\s>])/);
  expect(available).not.toContain('d1_donor_status_requires_observation');
  expect(await render({ available: true, busy: true })).toMatch(/<button[^>]*\sdisabled(?:=|[\s>])/);
});

test('empty historical snapshot preserves operation ID and labels database time without proving absence', async () => {
  const html = await render({ available: true, result: { status: 'available', snapshot: snapshot() } });
  expect(html).toContain('9223372036854775807');
  expect(html).toContain('d1_donor_status_snapshot');
  expect(html).toContain('dateTime="2023-11-14T22:13:30.000Z"');
  expect(html).toContain('d1_donor_status_no_allocations');
  expect(html).toContain('role="status"');
  expect(html).toContain('d1_donor_status_history_notice');
  expect(html).not.toContain('type="submit"');
});

test('all issuance variants render as history with distinct allocation and issuance identifiers', async () => {
  const value = snapshot();
  const variants = [
    { state: 'not_recorded', transactionHash: null, claimableBalanceId: null },
    { state: 'failed_observed', transactionHash: 'b'.repeat(64), claimableBalanceId: null },
    { state: 'succeeded_observed', transactionHash: 'c'.repeat(64), claimableBalanceId: '00000000' + 'd'.repeat(64) },
  ] as const;
  for (const issuance of variants) {
    const html = await render({ available: true, result: { status: 'available', snapshot: { ...value,
      allocations: [{ requestId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', beneficiary: '<script>untrusted</script>', amount: '0.5000000', issuance }] } } });
    expect(html).toContain(`d1_donor_status_${issuance.state}`);
    expect(html).toContain('d1_donor_status_allocation');
    expect(html).toContain('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(html).toContain('0.5000000 XLM');
    expect(html).toContain('&lt;script&gt;untrusted&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html.includes('d1_donor_status_issuance_hash')).toBe(issuance.transactionHash !== null);
    expect(html.includes('d1_donor_status_balance')).toBe(issuance.claimableBalanceId !== null);
    expect(html).toContain('d1_donor_status_history_notice');
  }
});

test('unavailable lookup displays a focused alert without fabricating a snapshot or clearing the original', async () => {
  const html = await render({ available: true, result: { status: 'unavailable', code: 'stale_request' } });
  expect(html).toContain('role="alert"');
  expect(html).toContain('tabindex="-1"');
  expect(html).toContain('d1_donor_status_unavailable');
  expect(html).not.toContain('d1_donor_status_snapshot');
  expect(html).not.toContain('type="submit"');
  expect(html).not.toContain('stale_request');
});
