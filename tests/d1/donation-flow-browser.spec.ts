import { test as base, expect, chromium, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';
import type { DonationJournalV2 } from '../../src/lib/d1/donation-journal';

// New S4/S7 regressions, not copies of the disposable independent probes.
// The exact production Aside/Panel run in React DOM with fake financial ports.
// The final case separately exercises the production journal in real IndexedDB.
let bundle: string;
const ports = `
import React from 'react';
export const donor = 'synthetic-donor';
export const config = { network: 'TESTNET', pool_public_key: 'synthetic-pool', namespace: 'synthetic-namespace', donation_ttl_seconds: 300 };
export const probe = { calls: { prepare: 0, sign: 0, send: 0, check: 0, wallet: 0, vote: 0 },
  hold: '', pending: 0, completed: 0, disposed: [], voteResults: [], configProfiles: [],
  statusCalls: [], statusMode: 'available', cached: false, mutations: 0, recoveries: 0, layouts: [],
  legacy: false, discards: [],
  sendMode: 'unknown', autoMode: 'unresolved', financialPosts: 0, manualReads: 0, autoReads: [], notices: [], noticeStatus: 200, noticeAborts: 0,
  release() {}, render() {}, renderPanel() {}, renderSection() {}, unmount() {} };
const sessions = new Map();
probe.retained = () => [...sessions.values()].at(-1);
const realFetch = window.fetch;
window.fetch = async (url, init) => {
  if (url !== '/api/d1/confirm-payment') return realFetch(url, init);
  probe.notices.push({ url, ...init, signal: init.signal?.aborted, headers: Object.fromEntries(new Headers(init.headers)) });
  const status = probe.noticeStatus;
  if (status === 0) throw Error('synthetic network failure');
  if (status === -1) {
    init.signal.addEventListener('abort', () => probe.noticeAborts++, { once: true });
    await gate('notice'); // Ignore abort and deliver the late acknowledgment on explicit release.
  }
  return Response.json({ ok: status === 200 || status === -1 }, { status: status === -1 ? 200 : status, headers: { 'cache-control': 'no-store' } });
};
probe.installClock = () => {
  const timers = new Map(), set = window.setTimeout, clear = window.clearTimeout;
  let id = -1, elapsed = 0;
  window.setTimeout = (fn, ms, ...args) => {
    if (ms < 1000 || !Number.isFinite(ms)) return set(fn, ms, ...args);
    timers.set(--id, { ms, due: elapsed + ms, run: () => fn(...args) });
    return id;
  };
  window.clearTimeout = handle => { if (handle < 0) timers.delete(handle); else clear(handle); };
  probe.fireTimer = ms => {
    const timer = [...timers].find(([, value]) => value.ms === ms);
    if (!timer) return false;
    timers.delete(timer[0]); timer[1].run(); return true;
  };
  probe.advanceClock = async ms => {
    const end = elapsed + ms;
    while (true) {
      const next = [...timers].filter(([, timer]) => timer.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      elapsed = next[1].due; timers.delete(next[0]); next[1].run();
      await new Promise(resolve => set(resolve, 0));
    }
    elapsed = end;
  };
};
async function gate(action) {
  if (probe.hold === action) {
    probe.hold = ''; probe.pending++;
    await new Promise(resolve => { probe.release = resolve; });
    probe.pending--;
  }
}
export const useLang = () => ({ lang: 'en', t: (key, vars) => key + (vars ? ':' + Object.values(vars).join('|') : '') });
export const readD1PublicConfig = async (_signal, _fetcher, _timeout, profile = 'A') => {
  probe.configProfiles.push(profile); await gate('config');
  return { status: 'available', config: profile === 'A' ? config : { ...config, namespace: 'synthetic-B', pool_public_key: 'separate-B-pool' } };
};
export const openDonationJournal = async () => ({ close() {} });
export function donationRecovery(session, evidence = null) {
  return { session, evidence, repeatBlocked: true, discardable: session.state === 'intent' && session.isNewDraft,
    deadline: evidence ? '2027-01-15T08:05:00Z' : null };
}
function evidenceFor(session) {
  const { intent, transactionHash } = session.snapshot;
  return { config: intent.config, request_id: intent.request_id, incident_id: intent.incident_id,
    payment: { transaction_hash: transactionHash, operation_id: '9223372036854775807', donor: intent.donor,
      pool: intent.config.pool_public_key, asset: intent.asset, amount: intent.amount, confirmedAt: 1800000000 },
    ledger: { sequence: 1, hash: 'e'.repeat(64), closed_at: '2027-01-15T08:00:00Z' } };
}
export async function lookupDonorPaymentStatus({ config, evidence, profile, signal }) {
  const record = { profile, operationId: evidence.payment.operation_id, transactionHash: evidence.payment.transaction_hash,
    donor: evidence.payment.donor, aborted: signal.aborted };
  probe.statusCalls.push(record);
  signal.addEventListener('abort', () => { record.aborted = true; }, { once: true });
  await gate('status'); // Deliberately ignore abort here: production panel must discard late ports.
  if (probe.statusMode === 'unavailable') return { status: 'unavailable', code: 'donor_payment_unavailable' };
  return { status: 'available', snapshot: { version: 1, network: 'TESTNET', namespace: config.namespace, pool: config.pool_public_key,
    payment: { transactionHash: evidence.payment.transaction_hash, operationId: evidence.payment.operation_id,
      donor: evidence.payment.donor, asset: evidence.payment.asset, grossAmount: evidence.payment.amount,
      confirmedAt: evidence.payment.confirmedAt, deadline: '2027-01-15T08:05:00Z' },
    allocations: [{ requestId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', beneficiary: 'render-only-beneficiary',
      amount: evidence.payment.amount, issuance: { state: 'succeeded_observed', transactionHash: 'b'.repeat(64), claimableBalanceId: '00000000' + 'c'.repeat(64) } }],
    snapshot: { kind: 'stored_allocations', readAt: 1800000010, completeness: 'all_stored_allocations' } } };
}
export function createDonationFlow({ incidentId, config, donor: currentDonor }) {
  const scope = JSON.stringify([config.namespace, currentDonor, incidentId]);
  const read = session => ({ requestId: session.requestId, transactionHash: session.snapshot.transactionHash });
  let autoRead;
  return {
    dispose() { probe.disposed.push(incidentId); },
    async recover() {
      probe.recoveries++;
      return sessions.has(scope) ? donationRecovery(sessions.get(scope), probe.cached ? evidenceFor(sessions.get(scope)) : null) : null;
    },
    async prepare(amount) {
      probe.calls.prepare++; await gate('prepare'); probe.mutations++;
      const session = { state: 'intent', isNewDraft: !probe.legacy, scope: incidentId, requestId: 'render-only-id', snapshot: {
        intent: { config, donor: currentDonor, incident_id: incidentId, request_id: 'render-only-id', asset: { type: 'native' }, amount },
        transactionHash: 'a'.repeat(64), unsignedXdr: 'render-only-unsigned' } };
      sessions.set(scope, session); probe.completed++; return donationRecovery(session);
    },
    async discard(session) {
      if (sessions.get(scope) !== session || !session.isNewDraft || session.state !== 'intent') throw Error('d1_journal_not_discardable');
      probe.discards.push(config.namespace); await gate('discard'); probe.mutations++;
      sessions.delete(scope);
    },
    async sign(session) {
      probe.calls.sign++; await gate('sign'); probe.mutations++;
      const signed = { ...session, state: 'signed', snapshot: { ...session.snapshot, signedTxXdr: 'render-only-signed' } };
      sessions.set(scope, signed); return signed;
    },
    async send(session) {
      probe.calls.send++; await gate('send'); probe.mutations++;
      sessions.set(scope, { ...session, state: 'submission_claimed' });
      if (probe.sendMode === 'claim_failure') throw Error('d1_submission_invalid_claim');
      if (probe.sendMode !== 'already_claimed') probe.financialPosts++;
      return probe.sendMode === 'mismatched_original' ? { ...read(session), state: 'unknown', transactionHash: '0'.repeat(64) }
        : { ...read(session), state: probe.sendMode, httpStatus: 200 };
    },
    async observe(session, { signal }) {
      const record = { incident: incidentId, ...read(session), aborted: signal.aborted };
      probe.autoReads.push(record);
      signal.addEventListener('abort', () => { record.aborted = true; }, { once: true });
      autoRead = (async () => {
        await gate('auto'); // Deliberately ignore abort; a late positive result must never notify.
        return probe.autoMode === 'observed' ? { ...read(session), state: 'observed', evidence: evidenceFor(session) }
          : { ...read(session), state: 'unresolved' };
      })();
      try { return await autoRead; } finally { autoRead = undefined; }
    },
    async check(session) {
      probe.calls.check++;
      if (autoRead) return autoRead;
      probe.manualReads++; await gate('check');
      return { ...read(session), state: 'observed', evidence: evidenceFor(session) };
    }
  };
}
export const isConnected = async () => ({ isConnected: true });
export const requestAccess = async () => { probe.calls.wallet++; return { address: donor }; };
export const signTransaction = async () => { throw Error('No real wallet port is allowed'); };
export const signMessage = async () => { throw Error('No real wallet message port is allowed'); };
export const getBalance = async () => '10.00';
export const getVoteCooldown = async () => 0;
export class VoteError extends Error {}
export async function castVote() {
  probe.calls.vote++; await gate('vote');
  return { votes: 4, donationStatus: 'community', cooldownS: 300, explorerUrl: 'https://example.invalid/vote' };
}
export const CATEGORY_COLOR = { sos: '#fff' }, VAQUITA_GOLD = '#fc0';
export const X = () => null, Vote = X, HeartHandshake = X, MapPin = X, Users = X, Wallet = X, Loader2 = X, ExternalLink = X;
export default () => null;
`;

base.beforeAll(async () => {
  const root = resolve(__dirname, '../..');
  const scratch = mkdtempSync(join(tmpdir(), 'vaca-donor-browser-'));
  try {
    const portFile = join(scratch, 'ports.js');
    const loader = join(scratch, 'loader.cjs');
    const entry = join(scratch, 'entry.tsx');
    writeFileSync(portFile, ports);
    writeFileSync(loader, `const ts = require(${JSON.stringify(require.resolve('typescript'))});
      module.exports = source => ts.transpileModule(source, { compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX
      } }).outputText;`);
    writeFileSync(entry, `import React, { useLayoutEffect } from 'react';
      import { createRoot } from 'react-dom/client';
      import Aside from ${JSON.stringify(join(root, 'src/components/VaquitaAside.tsx'))};
      import DonationPanel from ${JSON.stringify(join(root, 'src/components/D1DonationPanel.tsx'))};
      import DonationSection from ${JSON.stringify(join(root, 'src/components/D1DonationSection.tsx'))};
      import { probe } from './ports';
      const root = createRoot(document.getElementById('root'));
      window.donorProbe = probe;
      probe.render = incidentId => root.render(<Aside incident={{ id: incidentId, category: 'sos', donationStatus: 'community', votes: 3 }}
        regionName="Synthetic region" supabaseUrl="https://example.invalid" voteThreshold={5}
        onVote={(id, result) => probe.voteResults.push({ id, result })} onClose={() => {}} />);
      probe.renderPanel = (wallet, incidentId, profile) => root.render(<DonationPanel key={wallet + incidentId + profile}
        wallet={wallet} incidentId={incidentId} profile={profile} />);
      function ObservedSection({ wallet, incidentId }) {
        useLayoutEffect(() => {
          probe.layouts.push({ wallet, incidentId, aborted: probe.statusCalls.map(call => call.aborted),
            snapshotVisible: document.body.textContent.includes('d1_donor_status_snapshot'),
            originalVisible: document.body.textContent.includes('a'.repeat(64)) });
        }, [wallet, incidentId]);
        return <DonationSection wallet={wallet} incidentId={incidentId} enabled externalBusy={false} onBusyChange={() => {}} />;
      }
      probe.renderSection = (wallet, incidentId) => root.render(<ObservedSection wallet={wallet} incidentId={incidentId} />);
      probe.unmount = () => root.unmount();
      probe.render('incident:original');`);
    const aliases = Object.fromEntries([
      '../lib/i18n', '../lib/d1/public-config', '../lib/d1/donation-journal', '../lib/d1/donation-flow', '../lib/d1/donation-recovery', '../lib/d1/donor-status-client',
      '@/lib/i18n', '@/lib/vaquitas', '@/lib/donate', '@/lib/vote', './D1Readiness', '@stellar/freighter-api', 'lucide-react',
    ].map(name => [name + '$', portFile]));
    // Only the installed compiled webpack API is loaded: no Next config, server or env loader.
    const { webpack } = require('next/dist/compiled/webpack/bundle5')();
    await new Promise<void>((done, reject) => {
      const compiler = webpack({ mode: 'development', target: 'web', devtool: false, cache: false, entry,
        output: { path: scratch, filename: 'browser.js' },
        resolve: { modules: [join(root, 'node_modules'), 'node_modules'], extensions: ['.tsx', '.ts', '.js'], alias: aliases },
        module: { rules: [{ test: /\.tsx?$/, use: loader }] },
      });
      compiler.run((error: Error | null, stats: { hasErrors(): boolean; toString(): string } | undefined) => {
        compiler.close((closeError: Error | null) => {
          if (error || closeError) reject(error ?? closeError);
          else if (!stats || stats.hasErrors()) reject(new Error(stats?.toString() ?? 'Missing webpack result'));
          else done();
        });
      });
    });
    bundle = readFileSync(join(scratch, 'browser.js'), 'utf8');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

type Probe = {
  calls: Record<'prepare' | 'sign' | 'send' | 'check' | 'wallet' | 'vote', number>;
  hold: string; pending: number; completed: number; disposed: string[]; configProfiles: string[];
  voteResults: unknown[]; release(): void; render(incidentId: string): void; unmount(): void;
  statusCalls: { profile: string; operationId: string; transactionHash: string; donor: string; aborted: boolean }[];
  statusMode: string; cached: boolean; mutations: number; recoveries: number; legacy: boolean; discards: string[];
  renderPanel(wallet: string, incidentId: string, profile: string): void;
  renderSection(wallet: string, incidentId: string): void;
  sendMode: string; autoMode: string; financialPosts: number; manualReads: number; noticeStatus: number;
  autoReads: { incident: string; requestId: string; transactionHash: string; aborted: boolean }[];
  notices: unknown[]; noticeAborts: number; retained(): unknown;
  installClock(): void; fireTimer(ms: number): boolean; advanceClock(ms: number): Promise<void>;
  layouts: { wallet: string; incidentId: string; aborted: boolean[]; snapshotVisible: boolean; originalVisible: boolean }[];
};
type BrowserWindow = typeof window & { donorProbe: Probe; journalModule: typeof import('../../src/lib/d1/donation-journal'); journal: DonationJournalV2 };
const test = base.extend<{ pages: [Page, Page] }>({
  pages: async ({}, use, info) => {
    console.log(`Donor browser regression output: ${info.project.outputDir}`);
    const browser = await chromium.launch({ executablePath: process.env.D1_TEST_BROWSER || chromium.executablePath(), headless: true, chromiumSandbox: true });
    try {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      const origin = `http://donor-${randomUUID()}.test/`;
      const blocked: string[] = [], errors: string[] = [];
      await context.route('**/*', route => {
        if (route.request().url() === origin && route.request().isNavigationRequest()) return route.fulfill({
          contentType: 'text/html', body: '<!doctype html><html lang="en"><title>Offline donor regression</title><div id="root"></div></html>',
        });
        blocked.push(route.request().url()); return route.abort();
      });
      const pages: [Page, Page] = [await context.newPage(), await context.newPage()];
      for (const page of pages) { page.on('pageerror', error => errors.push(error.message)); await page.goto(origin); }
      // Activate the UI tab: rendered background pages can throttle stability frames to 1 Hz.
      await pages[0].bringToFront();
      await use(pages);
      expect(blocked).toEqual([]); expect(errors).toEqual([]);
    } finally { await browser.close(); }
  },
});
async function connect(page: Page) {
  await page.addScriptTag({ content: bundle });
  await page.getByRole('button', { name: 'connect_wallet', exact: true }).click();
  await expect(page.getByLabel('amount_aria', { exact: false })).toBeVisible();
}
async function hold(page: Page, action: string) {
  await page.evaluate(action => { (window as BrowserWindow).donorProbe.hold = action; }, action);
}
async function release(page: Page) { await page.evaluate(() => (window as BrowserWindow).donorProbe.release()); }
async function calls(page: Page) { return page.evaluate(() => (window as BrowserWindow).donorProbe.calls); }
function donationStatus(page: Page) {
  // Voting now has its own live region; assert the original donation status, not an unrelated status.
  return page.locator('section').filter({ has: page.getByRole('heading', { name: 'd1_donation_title', exact: true }) })
    .getByRole('status', { name: '', exact: true });
}
async function retainedOnly(page: Page) {
  await expect(page.locator('input[name="amount"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^d1_(prepare|send|sign)/ })).toHaveCount(0);
  await expect(page.getByText('d1_repeat_limit', { exact: true })).toBeVisible();
  await expect(page.getByText('d1_delivery_unknown', { exact: true })).toBeVisible();
  await expect(page.getByText('d1_settlement_unknown', { exact: true })).toBeVisible();
}

test('winning Pool A sends observe independently, once per batch and within the panel lifetime', async ({ pages: [page] }) => {
  test.setTimeout(45_000);
  await page.addScriptTag({ content: bundle });
  await page.evaluate(() => (window as BrowserWindow).donorProbe.installClock());
  const snapshot = () => page.evaluate(() => {
    const p = (window as BrowserWindow).donorProbe;
    return { reads: p.autoReads.slice(), notices: p.notices.slice(), retained: p.retained(), pending: p.pending, noticeAborts: p.noticeAborts,
      signatures: p.calls.sign, financialPosts: p.financialPosts, manualReads: p.manualReads, statusCalls: p.statusCalls.slice() };
  });
  const check = page.getByRole('button', { name: 'd1_check_original', exact: true });
  const lookup = page.getByRole('button', { name: 'd1_donor_status_lookup', exact: true });
  const select = (incident: string, profile = 'A') => page.evaluate(({ incident, profile }) =>
    (window as BrowserWindow).donorProbe.renderPanel('synthetic-donor', incident, profile), { incident, profile });
  const fire = (ms: number) => page.evaluate(ms => (window as BrowserWindow).donorProbe.fireTimer(ms), ms);
  async function send(incident: string, { profile = 'A', sendMode = 'unknown', autoMode = 'observed', held = false, noticeStatus = 200 } = {}) {
    await select(incident, profile);
    await page.evaluate(({ sendMode, autoMode, held, noticeStatus }) => {
      const p = (window as BrowserWindow).donorProbe;
      Object.assign(p, { sendMode, autoMode, noticeStatus, hold: held ? 'auto' : noticeStatus === -1 ? 'notice' : '' });
    }, { sendMode, autoMode, held, noticeStatus });
    await page.getByRole('button', { name: 'd1_prepare', exact: true }).click();
    await page.getByRole('button', { name: 'd1_sign:5', exact: true }).click();
    await page.getByRole('button', { name: 'd1_send:5', exact: true }).click();
    await expect(check).toBeEnabled();
  }
  await test.step('successful response and unknown transport both observe; only an observed original sends the exact hint', async () => {
    for (const sendMode of ['response_unverified', 'unknown']) {
      const before = await snapshot();
      await send(sendMode, { sendMode, held: true });
      await expect(donationStatus(page)).toHaveText('d1_submitted_unverified');
      const during = await snapshot();
      expect.soft(during.reads.slice(before.reads.length)).toEqual([{ incident: sendMode, requestId: 'render-only-id', transactionHash: 'a'.repeat(64), aborted: false }]);
      expect.soft(during.pending).toBe(1);
      expect.soft(during.notices).toEqual(before.notices);
      await expect(lookup).toBeDisabled();
      // Joining the held batch must not start a second read or enable proof until positive.
      if (sendMode === 'unknown') await check.click();
      await release(page);
      if (sendMode === 'unknown') await expect(lookup).toBeEnabled(); else await expect(lookup).toBeDisabled();
      const after = await snapshot();
      expect.soft(after.notices.slice(before.notices.length)).toEqual([{ url: '/api/d1/confirm-payment', method: 'POST', credentials: 'omit',
        redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: false, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ transaction_hash: 'a'.repeat(64), operation_id: '9223372036854775807', incident_id: sendMode }) }]);
      expect.soft(after.manualReads).toBe(before.manualReads);
      expect.soft(after.signatures - before.signatures).toBe(1);
      expect.soft(after.financialPosts - before.financialPosts).toBe(1);
      expect.soft(after.retained).toEqual(during.retained);
      expect.soft(after.statusCalls).toEqual([]);
      expect.soft(await fire(2000)).toBe(false);
      await retainedOnly(page);
    }
  });
  await test.step('mount, recovery, Pool B, a lost claim and a thrown acknowledgement cannot start unsolicited reads', async () => {
    const before = await snapshot();
    await send('B', { profile: 'B' });
    await send('lost', { sendMode: 'already_claimed' });
    await send('failed', { sendMode: 'claim_failure' });
    await send('different-original', { sendMode: 'mismatched_original' });
    await select('response_unverified'); // Fresh panel, old claimed original.
    await expect(check).toBeEnabled();
    await page.getByRole('button', { name: 'd1_recover', exact: true }).click();
    const after = await snapshot();
    expect.soft(after.reads).toEqual(before.reads);
    expect.soft(after.notices).toEqual(before.notices);
    expect.soft(after.financialPosts - before.financialPosts).toBe(2);
  });
  await test.step('three reads exhaust without a hint; explicit check still works and retains the original', async () => {
    const before = await snapshot();
    await send('unresolved', { autoMode: 'unresolved' });
    const original = (await snapshot()).retained;
    expect.soft(await fire(2000)).toBe(true);
    expect.soft(await fire(4000)).toBe(true);
    const after = await snapshot();
    expect.soft(after.reads.length - before.reads.length).toBe(3);
    expect.soft(after.notices).toEqual(before.notices);
    await check.click();
    await expect(donationStatus(page)).toHaveText('d1_observed');
    const checked = await snapshot();
    expect.soft(checked.manualReads - before.manualReads).toBe(1);
    expect.soft(checked.financialPosts - before.financialPosts).toBe(1);
    expect.soft(checked.retained).toEqual(original);
    await retainedOnly(page);
  });
  await test.step('failed, timed out and late notice responses never release or replay the original', async () => {
    for (const noticeStatus of [503, 0, 504, -1]) {
      const before = await snapshot();
      await send(`notice-${noticeStatus}`, { noticeStatus });
      const sent = await snapshot();
      expect.soft(sent.notices.length - before.notices.length).toBe(1);
      if (noticeStatus === -1) {
        expect.soft(sent.pending).toBe(1);
        expect.soft(await fire(15000)).toBe(true);
        expect.soft((await snapshot()).noticeAborts - before.noticeAborts).toBe(1);
        await release(page);
      }
      await page.evaluate(() => (window as BrowserWindow).donorProbe.advanceClock(11_000));
      const after = await snapshot();
      expect.soft(after.pending).toBe(0);
      expect.soft(after.notices).toEqual(sent.notices);
      expect.soft(after.retained).toEqual(sent.retained);
      expect.soft(after.financialPosts - before.financialPosts).toBe(1);
      expect.soft(after.signatures - before.signatures).toBe(1);
      expect.soft(after.statusCalls).toEqual([]);
      await expect(donationStatus(page)).toHaveText('d1_submitted_unverified');
      await expect(lookup).toBeDisabled();
      await retainedOnly(page);
    }
  });
  await test.step('deadline, scope changes and unmount abort pending work even if it later resolves positively', async () => {
    for (const end of ['deadline', 'wallet', 'incident', 'profile', 'delay', 'unmount']) {
      const before = await snapshot();
      await send(end, { held: end !== 'delay', autoMode: end === 'delay' ? 'unresolved' : 'observed' });
      if (end === 'deadline') expect.soft(await fire(15000)).toBe(true);
      else if (end === 'unmount') await page.evaluate(() => (window as BrowserWindow).donorProbe.unmount());
      else if (end === 'wallet') {
        await page.evaluate(() => (window as BrowserWindow).donorProbe.renderPanel('replacement-wallet', 'wallet', 'A'));
        await expect(page.getByRole('button', { name: 'd1_prepare', exact: true })).toBeEnabled();
      } else {
        await select(end === 'incident' || end === 'delay' ? `changed-${end}` : end, end === 'profile' ? 'B' : 'A');
        await expect(page.getByRole('button', { name: 'd1_prepare', exact: true })).toBeEnabled();
      }
      await release(page);
      const after = await snapshot();
      expect.soft(after.reads.slice(before.reads.length).map(call => call.aborted)).toEqual([true]);
      expect.soft(after.notices).toEqual(before.notices);
      expect.soft(await fire(2000)).toBe(false);
      if (end === 'deadline') await expect(donationStatus(page)).toHaveText('d1_submitted_unverified');
      else await expect(page.getByText('a'.repeat(64), { exact: true })).toHaveCount(0);
    }
  });
});

test('production panel keeps preparation/signing explicit and excludes busy wallet/vote work', async ({ pages: [page] }) => {
  await connect(page);
  expect(await calls(page)).toEqual({ prepare: 0, sign: 0, send: 0, check: 0, wallet: 1, vote: 0 });
  await page.getByLabel('amount_aria', { exact: false }).fill('1.0000001');
  await hold(page, 'prepare');
  await page.getByRole('button', { name: 'd1_prepare', exact: true }).click();
  await expect(page.getByRole('button', { name: 'd1_prepare', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'vote_cta', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'synthe…onor', exact: true })).toBeDisabled();
  await page.locator('form').evaluate(form => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect((await calls(page)).prepare).toBe(1);
  await release(page);
  await expect(page.getByRole('button', { name: 'd1_sign:1.0000001', exact: true })).toBeEnabled();
  await expect(page.getByText('a'.repeat(64), { exact: true })).toBeVisible();
  await expect(page.getByText('d1_retained_amount: 1.0000001 XLM', { exact: true })).toBeVisible();
  expect(await calls(page)).toMatchObject({ prepare: 1, sign: 0, send: 0, check: 0 });
  await hold(page, 'sign');
  await page.getByRole('button', { name: 'd1_sign:1.0000001', exact: true }).click();
  await expect(page.getByRole('button', { name: 'd1_sign:1.0000001', exact: true })).toBeDisabled();
  await release(page);
  const send = page.getByRole('button', { name: 'd1_send:1.0000001', exact: true });
  await expect(send).toBeEnabled();
  expect((await calls(page)).send).toBe(0);
  await hold(page, 'vote');
  await page.getByRole('button', { name: 'vote_cta', exact: true }).click();
  await expect(send).toBeDisabled();
  await release(page);
  await expect(send).toBeEnabled();
  await expect(page.getByRole('button', { name: /^vote_cooldown:/ })).toBeDisabled();
  expect(await page.evaluate(() => (window as BrowserWindow).donorProbe.voteResults)).toEqual([
    { id: 'incident:original', result: { votes: 4, donationStatus: 'community' } },
  ]);
  expect(await calls(page)).toEqual({ prepare: 1, sign: 1, send: 0, check: 0, wallet: 1, vote: 1 });
});

test('production panel retains the unknown original after voting and sending', async ({ pages: [page] }) => {
  await connect(page);
  await page.getByLabel('amount_aria', { exact: false }).fill('1.0000001');
  await page.getByRole('button', { name: 'd1_prepare', exact: true }).click();
  await page.getByRole('button', { name: 'd1_sign:1.0000001', exact: true }).click();
  await page.getByRole('button', { name: 'vote_cta', exact: true }).click();
  const send = page.getByRole('button', { name: 'd1_send:1.0000001', exact: true });
  await expect(send).toBeEnabled();
  await hold(page, 'send'); await send.click();
  await expect(send).toBeDisabled(); await release(page);
  await expect(donationStatus(page)).toHaveText('d1_submitted_unverified');
  await retainedOnly(page);
  expect(await calls(page)).toEqual({ prepare: 1, sign: 1, send: 1, check: 0, wallet: 1, vote: 1 });
});

test('production panel explicitly observes and recovers the retained exact-amount original', async ({ pages: [page] }) => {
  await connect(page);
  await page.getByLabel('amount_aria', { exact: false }).fill('1.0000001');
  await page.getByRole('button', { name: 'd1_prepare', exact: true }).click();
  await page.getByRole('button', { name: 'd1_sign:1.0000001', exact: true }).click();
  await page.getByRole('button', { name: 'd1_send:1.0000001', exact: true }).click();
  await expect(donationStatus(page)).toHaveText('d1_submitted_unverified');
  expect((await calls(page)).check).toBe(0);
  await hold(page, 'check');
  const check = page.getByRole('button', { name: 'd1_check_original', exact: true });
  await check.click(); await expect(check).toBeDisabled(); await release(page);
  await expect(donationStatus(page)).toHaveText('d1_observed');
  await expect(page.locator('time')).toHaveAttribute('datetime', '2027-01-15T08:05:00Z');
  await retainedOnly(page);
  await page.getByRole('button', { name: 'd1_recover', exact: true }).click();
  await expect(check).toBeEnabled(); await retainedOnly(page);
  expect(await calls(page)).toEqual({ prepare: 1, sign: 1, send: 1, check: 1, wallet: 1, vote: 0 });
});

test('pending panel completions cannot repaint a changed incident or an unmounted panel', async ({ pages: [page] }) => {
  await connect(page); await hold(page, 'prepare');
  await page.getByRole('button', { name: 'd1_prepare', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.pending)).toBe(1);
  await page.evaluate(() => (window as BrowserWindow).donorProbe.render('incident:new'));
  await expect(donationStatus(page)).toHaveText('d1_ready');
  await release(page);
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.completed)).toBe(1);
  await expect(page.locator('input[name="amount"]')).toBeVisible();
  await expect(page.getByRole('button', { name: /^d1_sign/ })).toHaveCount(0);
  await hold(page, 'prepare');
  await page.getByRole('button', { name: 'd1_prepare', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.pending)).toBe(1);
  await page.evaluate(() => (window as BrowserWindow).donorProbe.unmount()); await release(page);
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.completed)).toBe(2);
  await expect(page.locator('#root')).toBeEmpty();
  expect(await page.evaluate(() => (window as BrowserWindow).donorProbe.disposed)).toEqual(['incident:original', 'incident:new']);
  expect(await calls(page)).toEqual({ prepare: 2, sign: 0, send: 0, check: 0, wallet: 1, vote: 0 });
});

test('native profile selection is keyboard operable, locked during work, and recovers only its retained scope', async ({ pages: [page] }) => {
  await connect(page);
  const a = page.getByRole('radio', { name: 'd1_profile_a', exact: true });
  const b = page.getByRole('radio', { name: 'd1_profile_b', exact: true });
  await expect(a).toBeChecked(); await expect(a).toBeEnabled();
  await a.focus(); await expect(a).toBeFocused(); await page.keyboard.press('ArrowRight');
  await expect(b).toBeChecked(); await expect(b).toBeFocused();
  await expect(page.getByText('TESTNET · d1_config_pool separate-B-pool')).toBeVisible();
  await hold(page, 'prepare'); await page.getByRole('button', { name: 'd1_prepare', exact: true }).click();
  await expect(a).toBeDisabled(); await expect(b).toBeDisabled();
  await release(page); await expect(a).toBeEnabled();
  await expect(page.getByRole('button', { name: 'd1_sign:5', exact: true })).toBeVisible();
  await a.check(); await expect(page.getByLabel('amount_aria', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'd1_prepare', exact: true }).click();
  await expect(page.getByRole('button', { name: 'd1_sign:5', exact: true })).toBeVisible();
  await b.check();
  await expect(page.getByText('d1_namespace: synthetic-B', { exact: true })).toBeVisible();
  await a.check();
  await expect(page.getByText('d1_namespace: synthetic-namespace', { exact: true })).toBeVisible();
  expect(await calls(page)).toEqual({ prepare: 2, sign: 0, send: 0, check: 0, wallet: 1, vote: 0 });
  expect(await page.evaluate(() => (window as BrowserWindow).donorProbe.configProfiles)).toEqual(['A', 'B', 'A', 'B', 'A']);
});

test('late B configuration cannot repaint an unmounted donor view', async ({ pages: [page] }) => {
  await connect(page); await hold(page, 'config');
  await page.getByRole('radio', { name: 'd1_profile_b', exact: true }).check();
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.pending)).toBe(1);
  await page.evaluate(() => (window as BrowserWindow).donorProbe.unmount()); await release(page);
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.pending)).toBe(0);
  await expect(page.locator('#root')).toBeEmpty();
  expect(await calls(page)).toEqual({ prepare: 0, sign: 0, send: 0, check: 0, wallet: 1, vote: 0 });
});

test('discard is explicit, busy-locked and only shown for the eligible draft in the selected profile', async ({ pages: [page] }) => {
  await connect(page);
  const discard = page.getByRole('button', { name: 'd1_discard_draft', exact: true });
  const prepare = page.getByRole('button', { name: 'd1_prepare', exact: true });
  const a = page.getByRole('radio', { name: 'd1_profile_a', exact: true });
  const b = page.getByRole('radio', { name: 'd1_profile_b', exact: true });
  await expect(discard).toHaveCount(0);
  await prepare.click();
  await expect(discard).toBeVisible();
  await b.check();
  await expect(prepare).toBeEnabled(); await expect(discard).toHaveCount(0);
  await page.evaluate(() => { (window as BrowserWindow).donorProbe.legacy = true; });
  await page.getByLabel('amount_aria', { exact: false }).fill('7');
  await prepare.click();
  await expect(page.getByRole('button', { name: 'd1_sign:7', exact: true })).toBeVisible();
  await expect(discard).toHaveCount(0);
  await a.check(); await expect(discard).toBeEnabled();
  await hold(page, 'discard');
  const before = await calls(page);
  await discard.click();
  await expect(discard).toBeDisabled(); await expect(a).toBeDisabled(); await expect(b).toBeDisabled();
  await expect(page.getByRole('button', { name: 'd1_sign:5', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as BrowserWindow).donorProbe.discards)).toEqual(['synthetic-namespace']);
  await release(page);
  await expect(prepare).toBeEnabled(); await expect(discard).toHaveCount(0);
  expect(await calls(page)).toEqual(before);
  await b.check();
  await expect(page.getByRole('button', { name: 'd1_sign:7', exact: true })).toBeVisible();
  await expect(discard).toHaveCount(0);
  await page.getByRole('button', { name: 'd1_sign:7', exact: true }).click();
  await expect(page.getByRole('button', { name: 'd1_send:7', exact: true })).toBeVisible();
  await expect(discard).toHaveCount(0);
});

async function claimedOriginal(page: Page, profile = 'A') {
  await connect(page);
  if (profile === 'B') await page.getByRole('radio', { name: 'd1_profile_b', exact: true }).check();
  await page.getByRole('button', { name: 'd1_prepare', exact: true }).click();
  await page.getByRole('button', { name: 'd1_sign:5', exact: true }).click();
  await page.getByRole('button', { name: 'd1_send:5', exact: true }).click();
  await expect(page.getByRole('button', { name: 'd1_check_original', exact: true })).toBeEnabled();
}
async function observedOriginal(page: Page, profile = 'A') {
  await claimedOriginal(page, profile);
  await page.getByRole('button', { name: 'd1_check_original', exact: true }).click();
  await expect(page.getByRole('button', { name: 'd1_donor_status_lookup', exact: true })).toBeEnabled();
}
async function readonlyCounters(page: Page) {
  return page.evaluate(() => { const p = (window as BrowserWindow).donorProbe;
    return { calls: p.calls, mutations: p.mutations, recoveries: p.recoveries }; });
}

test('donor status requires a new explicit observation, not a hash-only claim or restored cache', async ({ pages: [page] }) => {
  await claimedOriginal(page);
  const lookup = page.getByRole('button', { name: 'd1_donor_status_lookup', exact: true });
  await expect(lookup).toBeDisabled();
  await expect(page.getByText('d1_donor_status_requires_observation', { exact: true })).toBeVisible();
  await page.evaluate(() => { (window as BrowserWindow).donorProbe.cached = true; });
  await page.getByRole('button', { name: 'd1_recover', exact: true }).click();
  await expect(donationStatus(page)).toHaveText('d1_observed');
  await expect(lookup).toBeDisabled();
  await page.getByRole('button', { name: 'd1_check_original', exact: true }).click();
  await expect(lookup).toBeEnabled();
  expect(await page.evaluate(() => (window as BrowserWindow).donorProbe.statusCalls)).toEqual([]);
  expect((await calls(page)).check).toBe(1);
});

for (const profile of ['A', 'B']) test(`donor status ${profile} shows stored history without further financial or journal effects`, async ({ pages: [page] }) => {
  await observedOriginal(page, profile);
  const before = await readonlyCounters(page);
  await hold(page, 'status');
  const lookup = page.getByRole('button', { name: 'd1_donor_status_lookup', exact: true });
  await lookup.click();
  await expect(lookup).toBeDisabled();
  await expect(page.getByRole('radio', { name: 'd1_profile_a', exact: true })).toBeDisabled();
  await lookup.dispatchEvent('click');
  expect(await page.evaluate(() => (window as BrowserWindow).donorProbe.statusCalls)).toEqual([
    { profile, operationId: '9223372036854775807', transactionHash: 'a'.repeat(64), donor: 'synthetic-donor', aborted: false },
  ]);
  await release(page);
  await expect(page.getByRole('status', { name: 'd1_donor_status_title', exact: true })).toContainText('d1_donor_status_snapshot');
  await expect(page.getByText('d1_donor_status_succeeded_observed', { exact: true })).toBeVisible();
  await expect(page.getByText('b'.repeat(64), { exact: true })).toBeVisible();
  await expect(page.getByText('d1_donor_status_history_notice', { exact: true })).toBeVisible();
  expect(await readonlyCounters(page)).toEqual(before);
  await retainedOnly(page);
});

test('donor status failure keeps the original, performs no recovery write or automatic retry, and focuses its alert', async ({ pages: [page] }) => {
  await observedOriginal(page);
  const before = await readonlyCounters(page);
  await page.evaluate(() => { (window as BrowserWindow).donorProbe.statusMode = 'unavailable'; });
  await page.getByRole('button', { name: 'd1_donor_status_lookup', exact: true }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toHaveText('d1_donor_status_unavailable');
  await expect(alert).toBeFocused();
  expect(await readonlyCounters(page)).toEqual(before);
  expect(await page.evaluate(() => (window as BrowserWindow).donorProbe.statusCalls.length)).toBe(1);
  await retainedOnly(page);
});

for (const change of ['wallet', 'incident', 'profile', 'unmount']) test(`donor status cancels and discards a late completion after ${change} changes`, async ({ pages: [page] }) => {
  await observedOriginal(page);
  const before = await readonlyCounters(page);
  await hold(page, 'status');
  await page.getByRole('button', { name: 'd1_donor_status_lookup', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.pending)).toBe(1);
  await page.evaluate(change => {
    const p = (window as BrowserWindow).donorProbe;
    if (change === 'unmount') p.unmount();
    else p.renderPanel(change === 'wallet' ? 'synthetic-new-donor' : 'synthetic-donor',
      change === 'incident' ? 'incident:new' : 'incident:original', change === 'profile' ? 'B' : 'A');
  }, change);
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.statusCalls[0].aborted)).toBe(true);
  await release(page);
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.pending)).toBe(0);
  await expect(page.getByText('d1_donor_status_snapshot', { exact: true })).toHaveCount(0);
  const after = await readonlyCounters(page);
  expect(after.calls).toEqual(before.calls); expect(after.mutations).toBe(before.mutations);
  expect(await page.evaluate(() => (window as BrowserWindow).donorProbe.statusCalls.length)).toBe(1);
  if (change === 'unmount') await expect(page.locator('#root')).toBeEmpty();
  else await expect(page.getByRole('button', { name: 'd1_prepare', exact: true })).toBeEnabled();
});

async function observedSection(page: Page) {
  await page.addScriptTag({ content: bundle });
  await page.evaluate(() => (window as BrowserWindow).donorProbe.renderSection('synthetic-donor', 'incident:original'));
  await page.getByRole('button', { name: 'd1_prepare', exact: true }).click();
  await page.getByRole('button', { name: 'd1_sign:5', exact: true }).click();
  await page.getByRole('button', { name: 'd1_send:5', exact: true }).click();
  await page.getByRole('button', { name: 'd1_check_original', exact: true }).click();
  await expect(page.getByRole('button', { name: 'd1_donor_status_lookup', exact: true })).toBeEnabled();
}

test('donor status completed snapshot is absent in the first new production-section layout', async ({ pages: [page] }) => {
  await observedSection(page);
  await page.getByRole('button', { name: 'd1_donor_status_lookup', exact: true }).click();
  await expect(page.getByRole('status', { name: 'd1_donor_status_title', exact: true })).toContainText('d1_donor_status_snapshot');
  const before = await calls(page);
  await page.evaluate(() => (window as BrowserWindow).donorProbe.renderSection('synthetic-new-donor', 'incident:original'));
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.layouts.length)).toBe(2);
  expect(await page.evaluate(() => (window as BrowserWindow).donorProbe.layouts[1])).toMatchObject({
    wallet: 'synthetic-new-donor', snapshotVisible: false, originalVisible: false,
  });
  await expect(page.getByRole('button', { name: 'd1_prepare', exact: true })).toBeEnabled();
  expect(await calls(page)).toEqual(before);
});

test('donor status pending lookup is cancelled before the first new production-section layout', async ({ pages: [page] }) => {
  await observedSection(page);
  const before = await calls(page);
  await hold(page, 'status');
  await page.getByRole('button', { name: 'd1_donor_status_lookup', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.pending)).toBe(1);
  await page.evaluate(() => (window as BrowserWindow).donorProbe.renderSection('synthetic-new-donor', 'incident:original'));
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.layouts.length)).toBe(2);
  expect(await page.evaluate(() => (window as BrowserWindow).donorProbe.layouts[1])).toMatchObject({
    wallet: 'synthetic-new-donor', aborted: [true], snapshotVisible: false, originalVisible: false,
  });
  await release(page);
  await expect.poll(() => page.evaluate(() => (window as BrowserWindow).donorProbe.pending)).toBe(0);
  await expect(page.getByRole('radio', { name: 'd1_profile_a', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'd1_prepare', exact: true })).toBeEnabled();
  await expect(page.getByText('d1_donor_status_snapshot', { exact: true })).toHaveCount(0);
  expect(await calls(page)).toEqual(before);
});

// Opaque journal bytes deliberately do not claim signature validity or coordinator coverage.
const journalScript = `(() => { const exports = {}; ${ts.transpileModule(readFileSync(resolve(__dirname, '../../src/lib/d1/donation-journal.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText}\nwindow.journalModule = exports; })();`;
async function loadJournal(page: Page) {
  await page.addScriptTag({ content: journalScript });
  await page.evaluate(async () => { const w = window as BrowserWindow; w.journal = await w.journalModule.openDonationJournal(indexedDB, 'donor-regression'); });
}
test('real IndexedDB permits one cross-instance original claim and retains it after reload', async ({ pages: [a, b] }) => {
  await loadJournal(a); await loadJournal(b);
  const id = '11111111-2222-3333-4444-555555555555';
  const rival = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const scope = 'synthetic-original-scope', intent = ' exact original amount ', signed = ' exact signed bytes\n';
  await a.evaluate(async ({ scope, id, intent, signed }) => {
    const journal = (window as BrowserWindow).journal;
    await journal.acquire(scope, id, intent); await journal.saveSigned(id, intent, signed);
  }, { scope, id, intent, signed });
  const claim = (page: Page) => page.evaluate(({ id, signed }) => (window as BrowserWindow).journal.claimSubmission(id, signed), { id, signed });
  const winners = await Promise.all([claim(a), claim(b)]);
  expect(winners.map(result => result.claimed).sort()).toEqual([false, true]);
  const original = { scope, requestId: id, intent, signed, state: 'submission_claimed' };
  expect(winners.map(result => result.record)).toEqual([original, original]);
  await a.evaluate(() => (window as BrowserWindow).journal.close());
  await a.reload(); await loadJournal(a);
  for (const page of [a, b]) {
    expect(await claim(page)).toEqual({ claimed: false, record: original });
    expect(await page.evaluate(({ scope, rival }) => (window as BrowserWindow).journal.acquire(scope, rival, 'new amount'), { scope, rival }))
      .toEqual({ acquired: false, record: original });
    expect(await page.evaluate(id => (window as BrowserWindow).journal.read(id), id)).toEqual(original);
    await page.evaluate(() => (window as BrowserWindow).journal.close());
  }
  await loadJournal(a);
  const bScope = JSON.stringify(['TESTNET', 'GAYWVFBP2YPYMU245D6AOE7WWTVZOWGPVIFVGOH5EFFSSQ3VZAVR5JCW', '8126a1f4-ed8a-41ec-905b-9ad3442e5e6e', 'same-donor', 'same-incident']);
  expect(await a.evaluate(({ bScope, rival }) => (window as BrowserWindow).journal.acquire(bScope, rival, 'distinct B original'), { bScope, rival })).toMatchObject({ acquired: true, record: { scope: bScope, requestId: rival, state: 'intent' } });
  expect(await claim(a)).toEqual({ claimed: false, record: original });
  await a.reload(); await loadJournal(a);
  expect(await a.evaluate(scope => (window as BrowserWindow).journal.readScope(scope), scope)).toEqual({ record: original, active: true, resolution: null });
  expect(await a.evaluate(bScope => (window as BrowserWindow).journal.readScope(bScope), bScope)).toMatchObject({ active: true, resolution: null, record: { scope: bScope, requestId: rival, state: 'intent', intent: 'distinct B original' } });
  await a.evaluate(() => (window as BrowserWindow).journal.close());
});
