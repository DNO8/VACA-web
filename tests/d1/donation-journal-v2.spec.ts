import { test as base, expect, chromium, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { Keypair, Networks, Transaction } from '@stellar/stellar-sdk';
import { createDonationFlow } from '../../src/lib/d1/donation-flow';
import type { DonationJournalRecord, DonationJournalV3 } from '../../src/lib/d1/donation-journal';
import { buildDonationTransaction, validateSignedDonation } from '../../src/lib/d1/donation-transaction';

declare global {
  interface Window {
    v2Module: { openDonationJournal(factory: IDBFactory, name: string): Promise<DonationJournalV3> };
    v2Journal: DonationJournalV3;
    v2Name: string;
  }
}
const source = ts.transpileModule(readFileSync('src/lib/d1/donation-journal.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const script = `(() => { const exports = {}; ${source}\nwindow.v2Module = exports; })();`;
const id = 'abcdef01-2345-6789-abcd-0123456789ab';
const rival = 'abcdef02-2345-6789-abcd-0123456789ab';
const third = 'abcdef03-2345-6789-abcd-0123456789ab';
const scope = 'TESTNET|pool|namespace|donor|incident';
const intent = ' { "amount": "1.0000000", "opaque": "é" }\n\u0000';
const signed = ' exact opaque signed payload\n\u0000';
const evidence = ' opaque—not authenticated { "result": null }\n\u0000';
const original = { scope, requestId: id, intent, state: 'intent' } as const;
const signedRecord = { ...original, state: 'signed', signed } as const;
const claimed = { ...signedRecord, state: 'submission_claimed' } as const;
const activeView = { record: original, active: true, resolution: null };
async function load(page: Page, name: string) {
  await page.addScriptTag({ content: script });
  await page.evaluate(name => { window.v2Name = name; }, name);
}
async function open(page: Page) {
  return page.evaluate(async () => {
    try {
      window.v2Journal = await window.v2Module.openDonationJournal(indexedDB, window.v2Name);
      return { opened: true };
    } catch (error) { return { error: (error as Error).message }; }
  });
}
async function call(page: Page, method: keyof DonationJournalV3, args: unknown[] = []) {
  return page.evaluate(async ({ method, args }) => {
    try {
      const operation = window.v2Journal[method] as (...args: unknown[]) => unknown;
      return { value: await operation(...args) };
    } catch (error) { return { error: (error as Error).message }; }
  }, { method, args });
}
type Fixture = {
  version?: number; rows?: unknown[]; owners?: unknown[]; resolutions?: unknown[];
  schema?: 'extra-store' | 'wrong-key' | 'auto-increment' | 'extra-index' | 'missing-index' | 'wrong-index' | 'nonunique' | 'multi-entry';
};
// Native writes are restricted to explicit legacy, resolved, or corrupt fixtures.
async function seed(page: Page, fixture: Fixture) {
  await page.evaluate(async fixture => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(window.v2Name, fixture.version ?? 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        const store = db.createObjectStore('donations', {
          keyPath: fixture.schema === 'wrong-key' ? 'scope' : 'requestId',
          autoIncrement: fixture.schema === 'auto-increment',
        });
        if (fixture.schema !== 'missing-index') store.createIndex('scope', fixture.schema === 'wrong-index' ? 'intent' : 'scope', {
          unique: (fixture.version ?? 1) === 1 && fixture.schema !== 'nonunique',
          multiEntry: fixture.schema === 'multi-entry',
        });
        if (fixture.schema === 'extra-index') store.createIndex('unexpected', 'intent');
        if (fixture.schema === 'extra-store') db.createObjectStore('unexpected');
        for (const row of fixture.rows ?? []) store.add(row);
        if (fixture.version === 2) {
          const owners = db.createObjectStore('scopes', { keyPath: 'scope' });
          const resolutions = db.createObjectStore('resolutions', { keyPath: 'requestId' });
          for (const owner of fixture.owners ?? []) owners.add(owner);
          for (const resolution of fixture.resolutions ?? []) resolutions.add(resolution);
        }
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
  }, fixture);
}
// Only used when a rejecting opener cannot expose rollback/version/schema state.
async function snapshot(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(window.v2Name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const names = Array.from(db.objectStoreNames);
      const tx = db.transaction(names, 'readonly');
      const stores: Record<string, unknown> = {};
      for (const name of names) {
        const store = tx.objectStore(name), rows = store.getAll(), keys = store.getAllKeys();
        keys.onsuccess = () => {
          stores[name] = { keyPath: store.keyPath, autoIncrement: store.autoIncrement,
            indexes: Array.from(store.indexNames, name => {
              const index = store.index(name);
              return { name, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry };
            }), rows: rows.result, keys: keys.result };
        };
      }
      await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
      return { version: db.version, stores };
    } finally { db.close(); }
  });
}
const test = base.extend<{ pages: [Page, Page]; dbName: string }>({
  dbName: async ({}, use) => { await use(`d1-journal-v2-${crypto.randomUUID()}`); },
  pages: async ({ dbName }, use, info) => {
    console.log(`Journal v2 browser output: ${info.project.outputDir}`);
    const browser = await chromium.launch({
      executablePath: process.env.D1_TEST_BROWSER || chromium.executablePath(), headless: true, chromiumSandbox: true,
    });
    try {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      await context.route('**/*', route => route.request().url() === 'http://d1-test.local/'
        ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Offline journal v2</title>' }) : route.abort());
      const pages: [Page, Page] = [await context.newPage(), await context.newPage()];
      for (const page of pages) { await page.goto('http://d1-test.local/'); await load(page, dbName); }
      try { await use(pages); }
      finally {
        for (const page of pages) await page.evaluate(() => window.v2Journal?.close());
        await pages[0].evaluate(async name => {
          await new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase(name);
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error('fixture connection leaked'));
          });
        }, dbName);
      }
    } finally { await browser.close(); }
  },
});

test('fresh v2 exposes immutable scope views without changing public donation envelopes', async ({ pages: [a] }) => {
  expect(await open(a)).toEqual({ opened: true });
  expect(await call(a, 'readScope', [scope])).toEqual({ value: null });
  expect(await call(a, 'readResolution', [id])).toEqual({ value: null });
  expect(await call(a, 'acquire', [scope, id, intent])).toEqual({ value: { acquired: true, record: original } });
  expect(await call(a, 'readScope', [scope])).toEqual({ value: { ...activeView, discardable: true } });
  expect(await a.evaluate(async scope => {
    const first = await window.v2Journal.readScope(scope), second = await window.v2Journal.readScope(scope);
    return { frozen: [first, first!.record, second, second!.record].every(Object.isFrozen),
      independent: first !== second && first!.record !== second!.record,
      mutation: Reflect.set(first!, 'active', false), methods: Object.keys(window.v2Journal).sort() };
  }, scope)).toEqual({ frozen: true, independent: true, mutation: false,
    methods: ['acquire', 'beginSigning', 'claimSubmission', 'close', 'discardDraft', 'read', 'readResolution', 'readScope', 'saveSigned'].sort() });
  expect(await call(a, 'read', [id])).toEqual({ value: original });
});

test('v1 intent, signed and claimed records migrate byte-exact as active unresolved owners', async ({ pages: [a, b] }) => {
  const rows = [original, { ...signedRecord, scope: scope + '2', requestId: rival }, { ...claimed, scope: scope + '3', requestId: third }];
  await seed(a, { rows });
  expect(await open(a)).toEqual({ opened: true });
  expect(await open(b)).toEqual({ opened: true });
  for (const row of rows) {
    expect(await call(b, 'read', [row.requestId])).toEqual({ value: row });
    expect(await call(a, 'readScope', [row.scope])).toEqual({ value: { record: row, active: true, resolution: null } });
    expect(await call(a, 'readResolution', [row.requestId])).toEqual({ value: null });
    expect(await call(b, 'acquire', [row.scope, 'abcdef04-2345-6789-abcd-0123456789ab', 'other'])).toEqual({ value: { acquired: false, record: row } });
  }
  expect(await call(a, 'saveSigned', [id, intent, signed])).toEqual({ value: signedRecord });
  expect(await call(b, 'claimSubmission', [id, signed])).toEqual({ value: { claimed: true, record: claimed } });
  await a.reload(); await load(a, await b.evaluate(() => window.v2Name));
  expect(await open(a)).toEqual({ opened: true });
  expect(await call(a, 'readScope', [scope])).toEqual({ value: { record: claimed, active: true, resolution: null } });
});

for (const schema of ['extra-store', 'wrong-key', 'auto-increment', 'extra-index', 'missing-index', 'wrong-index', 'nonunique', 'multi-entry'] as const) {
  test(`v1 ${schema} schema rejects with complete schema/data rollback`, async ({ pages: [a] }) => {
    await seed(a, { schema, rows: [original] });
    const before = await snapshot(a);
    expect(await open(a)).toEqual({ error: 'd1_journal_open_failed' });
    expect(await snapshot(a)).toEqual(before);
  });
}
for (const bad of [
  { ...claimed, requestId: third, scope: 'late', extra: true },
  { ...original, requestId: third, scope: 'late', state: 'signed' },
  { ...original, requestId: third, scope: 'late', intent: '' },
  { ...original, requestId: 'zz-invalid-uuid', scope: 'late' },
]) {
  test(`late invalid v1 row rolls back earlier migrated rows: ${JSON.stringify(bad)}`, async ({ pages: [a] }) => {
    await seed(a, { rows: [original, { ...signedRecord, requestId: rival, scope: 'middle' }, bad] });
    const before = await snapshot(a);
    expect(await open(a)).toEqual({ error: 'd1_journal_open_failed' });
    expect(await snapshot(a)).toEqual(before);
  });
}
for (const fault of ['abort', 'request-error'] as const) {
  test(`migration ${fault} after a successful ownership write rolls back schema and all records`, async ({ pages: [a] }) => {
    await seed(a, { rows: [original, { ...claimed, requestId: rival, scope: 'other' }] });
    const before = await snapshot(a);
    expect(await a.evaluate(async fault => {
      let wrote = false;
      const factory = { open(name: string, version?: number) {
        const request = indexedDB.open(name, version);
        request.addEventListener('upgradeneeded', () => {
          const tx = request.transaction!, db = request.result;
          const wrap = (store: IDBObjectStore) => {
            if (store.name !== 'scopes') return store;
            for (const method of ['add', 'put'] as const) {
              const write = store[method].bind(store);
              store[method] = (...args) => {
                const result = write(...args);
                result.addEventListener('success', () => {
                  if (wrote) return;
                  wrote = true;
                  if (fault === 'abort') tx.abort();
                  else IDBObjectStore.prototype.add.call(store, args[0]); // Real duplicate-key error aborts tx.
                });
                return result;
              };
            }
            return store;
          };
          const create = db.createObjectStore.bind(db), objectStore = tx.objectStore.bind(tx);
          db.createObjectStore = (...args) => wrap(create(...args));
          tx.objectStore = name => wrap(objectStore(name));
        });
        return request;
      } } as IDBFactory;
      try { const journal = await window.v2Module.openDonationJournal(factory, window.v2Name); journal.close(); return { opened: true, wrote }; }
      catch (error) { return { error: (error as Error).message, wrote }; }
    }, fault)).toEqual({ error: 'd1_journal_open_failed', wrote: true });
    expect(await snapshot(a)).toEqual(before);
  });
}

for (const version of [1, 2]) test(`old v${version} ${version === 1 ? 'closes on upgrade' : 'stays open'}; current journal closes on a later upgrade`, async ({ pages: [a, b] }) => {
  await seed(a, { version, rows: [original], owners: [{ scope, requestId: id, active: true }] });
  const old = await a.evaluateHandle(async version => {
    const request = indexedDB.open(window.v2Name, version);
    const db = await new Promise<IDBDatabase>(resolve => { request.onsuccess = () => resolve(request.result); });
    const state = { db, versions: [] as (number | null)[] };
    db.onversionchange = event => { state.versions.push(event.newVersion); db.close(); };
    return state;
  }, version);
  try {
    expect(await open(b)).toEqual({ opened: true });
    expect(await old.evaluate(state => state.versions)).toEqual(version === 1 ? [2] : []);
    expect(await call(b, 'readScope', [scope])).toEqual({ value: activeView });
    expect(await a.evaluate(version => new Promise(resolve => {
      const request = indexedDB.open(window.v2Name, version);
      request.onerror = () => resolve(request.error?.name);
      request.onsuccess = () => { request.result.close(); resolve('opened'); };
    }), version)).toBe(version === 1 ? 'VersionError' : 'opened');
    await a.evaluate(async () => {
      const request = indexedDB.open(window.v2Name, 4);
      request.onupgradeneeded = () => request.transaction!.abort();
      await new Promise<void>(resolve => { request.onerror = () => resolve(); });
    });
    expect(await call(b, 'read', [id])).toEqual({ error: 'd1_journal_closed' });
    expect(await open(b)).toEqual({ opened: true });
    expect(await call(b, 'read', [id])).toEqual({ value: original });
  } finally { await old.evaluate(state => state.db.close()); await old.dispose(); }
});

test('real blocked migration rejects; releasing the blocker cannot migrate after rejection', async ({ pages: [a] }) => {
  await seed(a, { rows: [original] });
  const before = await snapshot(a);
  expect(await a.evaluate(async () => {
    const request = indexedDB.open(window.v2Name, 1);
    const blocker = await new Promise<IDBDatabase>(resolve => { request.onsuccess = () => resolve(request.result); });
    let terminal: Promise<void> = Promise.resolve();
    const factory = { open(name: string, version?: number) {
      const pending = indexedDB.open(name, version);
      terminal = new Promise<void>(resolve => {
        pending.addEventListener('error', () => resolve());
        pending.addEventListener('success', () => resolve());
      });
      return pending;
    } } as IDBFactory;
    let outcome;
    try { const journal = await window.v2Module.openDonationJournal(factory, window.v2Name); journal.close(); outcome = { opened: true }; }
    catch (error) { outcome = { error: (error as Error).message }; }
    finally { blocker.close(); }
    await terminal;
    return outcome;
  })).toEqual({ error: 'd1_journal_blocked' });
  expect(await snapshot(a)).toEqual(before);
});

test('late real successful open is closed after a blocked signal; higher versions fail closed', async ({ pages: [a] }) => {
  await seed(a, { version: 2, rows: [original], owners: [{ scope, requestId: id, active: true }] });
  // Inject the signal on a same-version open, not an upgrade that must abort on a blocked signal.
  expect(await open(a)).toEqual({ opened: true });
  await call(a, 'close');
  expect(await a.evaluate(async () => {
    let closed = 0;
    let terminal: Promise<void> = Promise.resolve();
    const factory = { open(name: string, version?: number) {
      const request = indexedDB.open(name, version);
      terminal = new Promise<void>(resolve => {
        request.addEventListener('success', () => {
          const db = request.result, close = db.close.bind(db);
          db.close = () => { closed++; close(); };
        });
        // Native dispatch can checkpoint microtasks between listeners. Register
        // this observer after the opener installs onsuccess, not before cleanup.
        queueMicrotask(() => request.addEventListener('success', () => resolve()));
        request.addEventListener('error', () => resolve());
      });
      queueMicrotask(() => request.dispatchEvent(new Event('blocked')));
      return request;
    } } as IDBFactory;
    let error = '';
    try { const journal = await window.v2Module.openDonationJournal(factory, window.v2Name); journal.close(); }
    catch (e) { error = (e as Error).message; }
    await terminal;
    return { error, closed };
  })).toEqual({ error: 'd1_journal_blocked', closed: 1 });
  await a.evaluate(async () => {
    const request = indexedDB.open(window.v2Name, 3);
    await new Promise<void>((resolve, reject) => { request.onsuccess = () => { request.result.close(); resolve(); }; request.onerror = () => reject(request.error); });
  });
  const before = await snapshot(a);
  expect(await open(a)).toEqual({ error: 'd1_journal_open_failed' });
  expect(await snapshot(a)).toEqual(before);
});

test('resolved latest pointer admits one new owner across connections, retaining history and UUID identity', async ({ pages: [a, b], dbName }) => {
  await seed(a, { version: 2, rows: [claimed], owners: [{ scope, requestId: id, active: false }], resolutions: [{ requestId: id, evidence }] });
  for (const page of [a, b]) expect(await open(page)).toEqual({ opened: true });
  const resolved = { record: claimed, active: false, resolution: evidence };
  expect(await call(a, 'readScope', [scope])).toEqual({ value: resolved });
  expect(await call(a, 'readResolution', [id])).toEqual({ value: evidence });
  expect(await call(b, 'acquire', [scope, id, intent])).toEqual({ value: { acquired: false, record: claimed } });
  expect(await call(a, 'readScope', [scope])).toEqual({ value: resolved });
  for (const args of [[scope, id, intent + ' '], [scope + 'other', id, intent]]) {
    expect(await call(b, 'acquire', args)).toEqual({ error: 'd1_journal_conflict' });
    expect(await call(a, 'readScope', [scope])).toEqual({ value: resolved });
  }
  const results = await Promise.all([call(a, 'acquire', [scope, rival, 'next-A']), call(b, 'acquire', [scope, third, 'next-B'])]);
  const values = results.map(result => result.value as { acquired: boolean; record: DonationJournalRecord });
  expect(values.map(value => value.acquired).sort()).toEqual([false, true]);
  const winner = values.find(value => value.acquired)!.record;
  expect(winner).toEqual({ scope, requestId: winner.requestId, intent: winner.requestId === rival ? 'next-A' : 'next-B', state: 'intent' });
  expect([rival, third]).toContain(winner.requestId);
  expect(values[0].record).toEqual(values[1].record);
  await a.reload(); await load(a, dbName); expect(await open(a)).toEqual({ opened: true });
  for (const page of [a, b]) {
    expect(await call(page, 'read', [id])).toEqual({ value: claimed });
    expect(await call(page, 'readResolution', [id])).toEqual({ value: evidence });
    expect(await call(page, 'read', [winner.requestId === rival ? third : rival])).toEqual({ value: null });
    expect(await call(page, 'readScope', [scope])).toEqual({ value: { record: winner, active: true, resolution: null, discardable: true } });
    expect(await call(page, 'acquire', [scope, id, intent])).toEqual({ value: { acquired: false, record: claimed } });
    expect(await call(page, 'readScope', [scope])).toEqual({ value: { record: winner, active: true, resolution: null, discardable: true } });
  }
});

const corrupt: [string, Fixture][] = [
  ['missing owner', {}],
  ['missing linked record', { owners: [{ scope, requestId: rival, active: true }] }],
  ['wrong scope linkage', { owners: [{ scope: 'other', requestId: id, active: true }] }],
  ['nonboolean active', { owners: [{ scope, requestId: id, active: 'yes' }] }],
  ['extra pointer field', { owners: [{ scope, requestId: id, active: true, extra: 1 }] }],
  ['active plus resolution', { owners: [{ scope, requestId: id, active: true }], resolutions: [{ requestId: id, evidence }] }],
  ['inactive missing resolution', { owners: [{ scope, requestId: id, active: false }] }],
  ['inactive wrong resolution UUID', { owners: [{ scope, requestId: id, active: false }], resolutions: [{ requestId: rival, evidence }] }],
  ['inactive unclaimed record', { rows: [signedRecord], owners: [{ scope, requestId: id, active: false }], resolutions: [{ requestId: id, evidence }] }],
  ['empty resolution', { owners: [{ scope, requestId: id, active: false }], resolutions: [{ requestId: id, evidence: '' }] }],
  ['oversize resolution', { owners: [{ scope, requestId: id, active: false }], resolutions: [{ requestId: id, evidence: 'x'.repeat(1048577) }] }],
  ['extra resolution field', { owners: [{ scope, requestId: id, active: false }], resolutions: [{ requestId: id, evidence, extra: 1 }] }],
];
for (const [label, fixture] of corrupt) {
  test(`corrupt ${label} fails closed without creating a new donation`, async ({ pages: [a] }) => {
    const row = (fixture.rows?.[0] ?? claimed) as DonationJournalRecord;
    await seed(a, { version: 2, rows: [row], ...fixture });
    expect(await open(a)).toEqual({ opened: true });
    expect(await call(a, 'readScope', [scope])).toEqual({ error: 'd1_journal_invalid_record' });
    if (label === 'wrong scope linkage') {
      expect(await call(a, 'readScope', ['other'])).toEqual({ error: 'd1_journal_invalid_record' });
      expect(await call(a, 'acquire', ['other', third, 'new'])).toEqual({ error: 'd1_journal_invalid_record' });
    }
    if (['empty resolution', 'oversize resolution', 'extra resolution field'].includes(label)) {
      expect(await call(a, 'readResolution', [id])).toEqual({ error: 'd1_journal_invalid_record' });
    }
    expect(await call(a, 'acquire', [scope, third, 'new'])).toEqual({ error: 'd1_journal_invalid_record' });
    expect(await call(a, 'read', [third])).toEqual({ value: null });
    expect(await call(a, 'read', [id])).toEqual({ value: row });
    expect(await call(a, 'readScope', [scope])).toEqual({ error: 'd1_journal_invalid_record' });
  });
}

test('new reads validate arguments and inclusive limits, preserve opaque bytes and honor close', async ({ pages: [a] }) => {
  const maxScope = 's'.repeat(4096), maxEvidence = 'é'.repeat(1048576);
  await seed(a, { version: 2, rows: [{ ...claimed, scope: maxScope }], owners: [{ scope: maxScope, requestId: id, active: false }], resolutions: [{ requestId: id, evidence: maxEvidence }] });
  expect(await open(a)).toEqual({ opened: true });
  for (const bad of ['', 1, null, {}, 'x'.repeat(4097)]) expect(await call(a, 'readScope', [bad])).toEqual({ error: 'd1_journal_invalid_argument' });
  for (const bad of ['', 1, null, {}, id.toUpperCase(), id + '\n']) expect(await call(a, 'readResolution', [bad])).toEqual({ error: 'd1_journal_invalid_argument' });
  expect(await call(a, 'readResolution', [id])).toEqual({ value: maxEvidence });
  expect(await call(a, 'readResolution', [rival])).toEqual({ value: null });
  expect(await call(a, 'readScope', [maxScope])).toEqual({ value: { record: { ...claimed, scope: maxScope }, active: false, resolution: maxEvidence } });
  await call(a, 'close'); await call(a, 'close');
  expect(await call(a, 'readScope', [maxScope])).toEqual({ error: 'd1_journal_closed' });
  expect(await call(a, 'readResolution', [id])).toEqual({ error: 'd1_journal_closed' });
});

test('scope view uses one readonly transaction and never publishes a result before completion', async ({ pages: [a] }) => {
  await seed(a, { version: 2, rows: [claimed], owners: [{ scope, requestId: id, active: false }], resolutions: [{ requestId: id, evidence }] });
  expect(await a.evaluate(async scope => {
    const transactions: { mode: string; names: string[] }[] = [];
    let abortRead = false, succeeded = false;
    const factory = { open(name: string, version?: number) {
      const request = indexedDB.open(name, version);
      request.addEventListener('success', () => {
        const db = request.result, transaction = db.transaction.bind(db);
        db.transaction = (...args) => {
          const tx = transaction(...args), objectStore = tx.objectStore.bind(tx);
          transactions.push({ mode: tx.mode, names: Array.from(tx.objectStoreNames).sort() });
          tx.objectStore = name => {
            const store = objectStore(name), get = store.get.bind(store);
            store.get = key => {
              const read = get(key);
              read.addEventListener('success', () => {
                if (abortRead && name === 'resolutions') { succeeded = true; tx.abort(); }
              });
              return read;
            };
            return store;
          };
          return tx;
        };
      });
      return request;
    } } as IDBFactory;
    const journal = await window.v2Module.openDonationJournal(factory, window.v2Name);
    try {
      transactions.length = 0;
      const view = await journal.readScope(scope), reads = [...transactions];
      abortRead = true;
      let error = '';
      try { await journal.readScope(scope); } catch (e) { error = (e as Error).message; }
      return { view, reads, error, succeeded };
    } finally { journal.close(); }
  }, scope)).toEqual({ view: { record: claimed, active: false, resolution: evidence },
    reads: [{ mode: 'readonly', names: ['donations', 'resolutions', 'scopes'] }], error: 'd1_journal_storage_error', succeeded: true });
  expect(await open(a)).toEqual({ opened: true });
  expect(await call(a, 'readScope', [scope])).toEqual({ value: { record: claimed, active: false, resolution: evidence } });
});

// Coordinator/session run unchanged in Node; each adapter operation crosses into its tab's real IDB connection.
const testDonor = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 91));
const testContext = { config: { network: 'TESTNET' as const, pool_public_key: Keypair.fromRawEd25519Seed(Buffer.alloc(32, 92)).publicKey(),
  namespace: id, donation_ttl_seconds: 300 as const }, donor: testDonor.publicKey(), incidentId: 'synthetic:expired:draft' };
function coordinator(page: Page, hooks: { beforeSigning?: () => Promise<void>; wallet?: () => Promise<void>; } = {}) {
  const clock = { time: 1800000000, requestId: id };
  const calls = { uuid: 0, account: 0, wallet: 0, send: 0 };
  const journal = new Proxy({}, { get: (_target, method: keyof DonationJournalV3) => async (...args: unknown[]) => {
    if (method === 'beginSigning') await hooks.beforeSigning?.();
    const result = await call(page, method, args);
    if (result.error) throw Error(result.error);
    return result.value;
  } }) as DonationJournalV3;
  const flow = createDonationFlow({ ...testContext, journal, uuid: () => { calls.uuid++; return clock.requestId; }, now: () => clock.time,
    fetcher: (async (_url, init) => {
      if (init?.method === 'POST') { calls.send++; throw Error('Unexpected submission'); }
      calls.account++; return Response.json({ account_id: testContext.donor, sequence: '42' });
    }) as typeof fetch,
    signTransaction: async wire => {
      calls.wallet++; await hooks.wallet?.();
      const transaction = new Transaction(wire, Networks.TESTNET);
      transaction.sign(testDonor);
      return { signerAddress: testContext.donor, signedTxXdr: transaction.toXDR() };
    },
  });
  return { flow, clock, calls };
}
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

test('pending v2 wallet approval saves on its original connection while new drafts remain guarded', async ({ pages: [a, b] }) => {
  const { config, donor, incidentId } = testContext;
  const profile = [config.network, config.pool_public_key, config.namespace, donor];
  const snapshot = buildDonationTransaction({ config, donor, incident_id: incidentId, request_id: id, asset: { type: 'native' }, amount: '1.0000000' },
    { sequence: '42', fee: '100', timebounds: { minTime: 0, maxTime: 1800000180 } });
  const legacy = { ...original, scope: JSON.stringify([...profile, incidentId]), intent: JSON.stringify(snapshot) };
  await seed(a, { version: 2, rows: [legacy], owners: [{ scope: legacy.scope, requestId: id, active: true }] });
  const old = await a.evaluateHandle(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(window.v2Name, 2);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    db.onversionchange = () => db.close();
    // The v2 reader requires an exact unsigned envelope before it can enter the wallet callback.
    return { db, readIntent: (requestId: string) => new Promise<DonationJournalRecord>((resolve, reject) => {
      const tx = db.transaction('donations'), read = tx.objectStore('donations').get(requestId);
      tx.oncomplete = () => {
        const row = read.result;
        if (row?.state === 'intent' && Object.keys(row).sort().join(',') === 'intent,requestId,scope,state') resolve(row);
        else reject(new Error('d1_journal_invalid_record'));
      };
      tx.onabort = () => reject(tx.error);
    }) };
  });
  try {
    expect(await old.evaluate((tab, id) => tab.readIntent(id), id)).toEqual(legacy);
    const wallet = deferred();
    const approval = wallet.promise.then(() => {
      const transaction = new Transaction(snapshot.unsignedXdr, Networks.TESTNET); transaction.sign(testDonor);
      return validateSignedDonation(snapshot, { signerAddress: donor, signedTxXdr: transaction.toXDR() });
    });
    expect(await open(b)).toEqual({ opened: true });
    wallet.release();
    const approved = await approval;
    const saved = { ...legacy, state: 'signed' as const, signed: JSON.stringify(approved) };
    await old.evaluate(({ db }, saved) => new Promise<void>((resolve, reject) => {
      const tx = db.transaction('donations', 'readwrite', { durability: 'strict' });
      const store = tx.objectStore('donations'), read = store.get(saved.requestId);
      read.onsuccess = () => {
        if (read.result?.state !== 'intent' || read.result.intent !== saved.intent) tx.abort();
        else store.put(saved);
      };
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    }), saved);
    const hold = { value: { record: saved, active: true, resolution: null } };
    expect(await call(b, 'readScope', [legacy.scope])).toEqual(hold);
    expect((await coordinator(b).flow.recover())?.session).toEqual({ scope: legacy.scope, requestId: id, state: 'signed', snapshot: approved });

    const next = { ...original, scope: JSON.stringify([...profile, 'synthetic:rollout:next']), requestId: rival };
    expect(await call(b, 'acquire', [next.scope, rival, next.intent])).toEqual({ value: { acquired: true, record: next } });
    expect(await call(b, 'readScope', [next.scope])).toEqual({ value: { record: next, active: true, resolution: null, discardable: true } });
    await expect(old.evaluate((tab, id) => tab.readIntent(id), rival)).rejects.toThrow('d1_journal_invalid_record');
    expect(await call(b, 'discardDraft', [next.scope, rival, next.intent])).toEqual({ value: undefined });
    expect(await call(b, 'readScope', [next.scope])).toEqual({ value: null });
    expect(await call(b, 'read', [rival])).toEqual({ value: null });
    expect(await call(b, 'acquire', [next.scope, rival, next.intent])).toEqual({ error: 'd1_journal_discarded' });
    expect(await call(b, 'readScope', [legacy.scope])).toEqual(hold);
  } finally { await old.evaluate(({ db }) => db.close()); await old.dispose(); }
});

test('expired public-flow draft stays retained until explicit discard; stale sign and stale discard cannot touch a replacement', async ({ pages: [a, b], dbName }) => {
  for (const tab of [a, b]) expect(await open(tab)).toEqual({ opened: true });
  const reached = deferred(), proceed = deferred();
  const f = coordinator(a), g = coordinator(b, { beforeSigning: async () => { reached.release(); await proceed.promise; } });
  const old = await f.flow.prepare('1');
  g.clock.time = old.session.snapshot.parameters.timebounds.maxTime + 1;
  expect(await g.flow.prepare('9')).toEqual(old); // Reproduces the expired original pinning the scope.
  expect(g.calls).toEqual({ uuid: 0, account: 0, wallet: 0, send: 0 });
  const staleSign = g.flow.sign(old.session).then(() => 'signed', error => (error as Error).message);
  try {
    expect(await Promise.race([reached.promise.then(() => 'at fence'), staleSign])).toBe('at fence');
    await f.flow.discard(old.session);
    expect(f.calls).toEqual({ uuid: 1, account: 1, wallet: 0, send: 0 });
    expect(await call(a, 'readScope', [old.session.scope])).toEqual({ value: null });
    expect(await call(a, 'read', [id])).toEqual({ value: null });
    await a.reload(); await load(a, dbName); expect(await open(a)).toEqual({ opened: true });
    expect(await f.flow.recover()).toBeNull();
    const { scope, snapshot } = old.session;
    expect(await call(a, 'acquire', [scope, id, JSON.stringify(snapshot)])).toEqual({ error: 'd1_journal_discarded' });
    expect(await call(a, 'saveSigned', [id, JSON.stringify(snapshot), signed])).toEqual({ error: 'd1_journal_not_found' });
    f.clock.time = g.clock.time; f.clock.requestId = rival;
    const fresh = await f.flow.prepare('9');
    expect(fresh.session.requestId).toBe(rival);
    expect(fresh.session.snapshot.transactionHash).not.toBe(snapshot.transactionHash);
    expect(fresh.session.snapshot.intent.amount).toBe('9.0000000');
    const before = await call(a, 'readScope', [scope]);
    await expect(f.flow.discard(old.session)).rejects.toThrow(/^d1_journal_not_discardable$/);
    proceed.release();
    expect(await staleSign).toBe('d1_session_storage_error');
    expect(await call(b, 'readScope', [scope])).toEqual(before);
    expect(await call(b, 'read', [rival])).toEqual({ value: { scope, requestId: rival, intent: JSON.stringify(fresh.session.snapshot), state: 'intent' } });
    expect(await call(b, 'readResolution', [rival])).toEqual({ value: null });
    expect(f.calls).toEqual({ uuid: 2, account: 2, wallet: 0, send: 0 });
    expect(g.calls).toEqual({ uuid: 0, account: 0, wallet: 0, send: 0 });
  } finally { proceed.release(); await staleSign; }
});

for (const interrupted of [false, true]) {
  test(`signing wins before wallet entry and ${interrupted ? 'interruption' : 'exact signed/claimed bytes'} remain nondiscardable on reload`, async ({ pages: [a, b], dbName }) => {
    for (const tab of [a, b]) expect(await open(tab)).toEqual({ opened: true });
    const entered = deferred(), finish = deferred();
    const f = coordinator(a, { wallet: async () => { entered.release(); await finish.promise; if (interrupted) throw Error('ambiguous callback'); } });
    const g = coordinator(b);
    const original = await f.flow.prepare('2'), { scope, snapshot } = original.session;
    const pending = f.flow.sign(original.session).then(result => result, error => (error as Error).message);
    await entered.promise;
    async function refusal() {
      const [row, hold, history] = await Promise.all([call(b, 'read', [id]), call(b, 'readScope', [scope]), call(b, 'readResolution', [id])]);
      await expect(g.flow.discard(original.session)).rejects.toThrow(/^d1_journal_not_discardable$/);
      expect(await call(b, 'read', [id])).toEqual(row);
      expect(await call(b, 'readScope', [scope])).toEqual(hold);
      expect(await call(b, 'readResolution', [id])).toEqual(history);
      expect(g.calls).toEqual({ uuid: 0, account: 0, wallet: 0, send: 0 });
    }
    try { await refusal(); } finally { finish.release(); await pending; }
    const result = await pending;
    if (interrupted) expect(result).toBe('d1_wallet_error');
    else expect(result).toMatchObject({ state: 'signed' });
    await b.reload(); await load(b, dbName); expect(await open(b)).toEqual({ opened: true });
    const recovered = await g.flow.recover();
    expect(recovered?.session).toEqual(interrupted ? original.session : result);
    expect(recovered).not.toHaveProperty('discardable', true);
    await refusal();
    if (!interrupted) {
      const row = (await call(b, 'read', [id])).value as DonationJournalRecord;
      if (row.state !== 'signed') throw Error('expected exact saved signature');
      expect(row.intent).toBe(JSON.stringify(snapshot));
      expect(await call(b, 'claimSubmission', [id, row.signed])).toEqual({ value: { claimed: true, record: { ...row, state: 'submission_claimed' } } });
      await refusal();
    }
  });
}

test('discard restores the exact resolved predecessor, preserves other profiles, and refuses ambiguous v2 drafts', async ({ pages: [a, b] }) => {
  const legacy = { ...original, scope: 'other-profile', requestId: third };
  const older = { ...claimed, requestId: 'abcdef04-2345-6789-abcd-0123456789ab', intent: 'older intent', signed: 'older signed' };
  const olderEvidence = 'older evidence';
  await seed(a, { version: 2, rows: [claimed, legacy, older], owners: [{ scope, requestId: id, active: false },
    { scope: legacy.scope, requestId: third, active: true }], resolutions: [{ requestId: id, evidence }, { requestId: older.requestId, evidence: olderEvidence }] });
  for (const tab of [a, b]) expect(await open(tab)).toEqual({ opened: true });
  const historical = { value: { record: claimed, active: false, resolution: evidence } };
  const other = { value: { record: legacy, active: true, resolution: null } };
  expect(await call(b, 'discardDraft', [legacy.scope, third, intent])).toEqual({ error: 'd1_journal_not_discardable' });
  expect(await call(b, 'readScope', [legacy.scope])).toEqual(other);
  expect(await call(b, 'read', [third])).toEqual({ value: legacy });
  expect(await call(b, 'readResolution', [third])).toEqual({ value: null });
  expect(await call(b, 'readScope', [scope])).toEqual(historical);
  const next = { ...original, requestId: rival, intent: 'new draft' };
  expect(await call(a, 'acquire', [scope, rival, next.intent])).toEqual({ value: { acquired: true, record: next } });
  const hold = await call(b, 'readScope', [scope]);
  expect(await call(a, 'discardDraft', [scope, rival, next.intent + ' '])).toEqual({ error: 'd1_journal_not_discardable' });
  expect(await call(b, 'readScope', [scope])).toEqual(hold);
  expect(await call(b, 'read', [rival])).toEqual({ value: next });
  expect(await call(b, 'readResolution', [id])).toEqual({ value: evidence });
  expect(await call(b, 'discardDraft', [scope, rival, next.intent])).toEqual({ value: undefined });
  expect(await call(a, 'readScope', [scope])).toEqual(historical);
  expect(await call(a, 'read', [id])).toEqual({ value: claimed });
  expect(await call(a, 'readResolution', [id])).toEqual({ value: evidence });
  expect(await call(a, 'read', [older.requestId])).toEqual({ value: older });
  expect(await call(a, 'readResolution', [older.requestId])).toEqual({ value: olderEvidence });
  expect(await call(a, 'readScope', [legacy.scope])).toEqual(other);
  expect(await call(a, 'read', [rival])).toEqual({ value: null });
});

test('aborting a discard after tentative writes restores exact draft and active hold', async ({ pages: [a, b] }) => {
  expect(await open(b)).toEqual({ opened: true });
  expect(await call(b, 'acquire', [scope, id, intent])).toEqual({ value: { acquired: true, record: original } });
  const before = await call(b, 'readScope', [scope]);
  expect(await a.evaluate(async ({ scope, id, intent }) => {
    let wrote = false;
    const factory = { open(name: string, version?: number) {
      const request = indexedDB.open(name, version);
      request.addEventListener('success', () => {
        const db = request.result, transaction = db.transaction.bind(db);
        db.transaction = (...args) => {
          const tx = transaction(...args), objectStore = tx.objectStore.bind(tx);
          tx.objectStore = name => {
            const store = objectStore(name), deleteRow = store.delete.bind(store);
            if (name === 'scopes') store.delete = key => {
              const deletion = deleteRow(key);
              deletion.addEventListener('success', () => { wrote = true; tx.abort(); });
              return deletion;
            };
            return store;
          };
          return tx;
        };
      });
      return request;
    } } as IDBFactory;
    const journal = await window.v2Module.openDonationJournal(factory, window.v2Name);
    try { await journal.discardDraft(scope, id, intent); return { wrote }; }
    catch (error) { return { wrote, error: (error as Error).message }; }
    finally { journal.close(); }
  }, { scope, id, intent })).toEqual({ wrote: true, error: 'd1_journal_storage_error' });
  expect(await call(b, 'readScope', [scope])).toEqual(before);
  expect(await call(b, 'read', [id])).toEqual({ value: original });
  expect(await call(b, 'readResolution', [id])).toEqual({ value: null });
  expect(await call(b, 'discardDraft', [scope, id, intent])).toEqual({ value: undefined });
});
