import assert from 'node:assert/strict';
import test from 'node:test';
import type { Fields, Row, Storage, Table } from '../src/storage.js';
import { nextOccurrence, worker, type Agent } from '../src/worker.js';

function fake() {
  const rows = new Map<string, Row>();
  const key = (table: Table, id: string) => `${table}:${id}`;
  let version = 0;
  const f: Storage = {
    async get(t, id) { const row = rows.get(key(t, id)); return row && { ...row }; },
    async list(t, filter, take) {
      return [...rows].filter(([k, row]) => {
        if (!k.startsWith(`${t}:`)) return false;
        if (filter.startsWith('enabled eq true')) return row.enabled && String(row.due_at) <= filter.split("'")[1];
        if (filter.startsWith('(status')) return false;
        const [field, , expected] = filter.split(' ');
        return row[field] === expected.replaceAll("'", '') || filter.includes(`'${row[field]}'`);
      }).map(([, row]) => ({ ...row })).slice(0, take ?? rows.size);
    },
    async insert(t, id, fields) {
      if (rows.has(key(t, id))) return false;
      rows.set(key(t, id), { ...fields, rowKey: id, etag: `${++version}` });
      return true;
    },
    async merge(t, row, fields) {
      const current = rows.get(key(t, row.rowKey));
      if (current?.etag !== row.etag) return false;
      rows.set(key(t, row.rowKey), { ...current, ...fields, etag: `${++version}` });
      return true;
    },
    async batch(t, changes) {
      if (changes.some(({ row }) => rows.get(key(t, row.rowKey))?.etag !== row.etag)) throw new Error('conflict');
      for (const { row, fields } of changes) await f.merge(t, row, fields);
    },
  };
  return f;
}

function fixture() {
  const storage = fake();
  let clock = new Date('2026-03-06T13:00:00.000Z');
  const calls: string[] = [];
  const agent: Agent = {
    async start(input, id) {
      calls.push(input);
      await storage.insert('runs', id, { status: 'succeeded' });
      return { id: 'response-1', status: 'queued' };
    },
    async retrieve(id) { return { id, status: 'completed' }; },
  };
  const w = worker({
    storage, agent, now: () => clock, sleep: async () => {}, log: () => {},
    runSeconds: 300, dailyEnabled: false, cron: '0 8 * * 1-5', timeZone: 'America/New_York',
  });
  const advance = (ms: number) => { clock = new Date(+clock + ms); };
  const event = (id: string, fields: Fields = {}) => storage.insert('inbox', id, {
    type: 'external', status: 'pending', attempts: 0, received_at: clock.toISOString(),
    priority: 0, payload: JSON.stringify({ text: 'sample event' }), ...fields,
  });
  return { storage, agent, w, event, advance, calls };
}

test('weekday schedule follows daylight saving time', () => {
  assert.equal(nextOccurrence('0 8 * * 1-5', 'America/New_York', new Date('2026-03-06T13:00Z')),
    '2026-03-09T12:00:00.000Z');
});

test('repeated ticks emit and dispatch each timer only once', async () => {
  const { storage, w, calls } = fixture();
  await storage.insert('timers', 'daily-review', {
    enabled: true, kind: 'schedule', cron: '0 8 * * 1-5', time_zone: 'America/New_York', due_at: '2026-03-06T13:00:00.000Z',
  });
  await w.tick();
  await w.tick();
  const row = await storage.get('inbox', 'schedule:daily-review:20260306T130000000Z');
  assert.equal(row?.status, 'done');
  assert.equal(row?.response_id, 'response-1');
  assert.equal(await storage.get('timers', 'daily-review').then(r => r?.due_at), '2026-03-09T12:00:00.000Z');
  assert.equal(calls.length, 1);
});

test('concurrent drains select one winner and honor an interactive reservation', async () => {
  const { storage, w, event, calls, advance } = fixture();
  await event('external:test:1');
  await storage.insert('lease', 'owner', { holder: '', yield_until: '2026-03-06T13:01:00Z' });
  await Promise.all([w.drain(), w.drain()]);
  assert.equal(calls.length, 0);
  advance(61_000);
  await Promise.all([w.drain(), w.drain()]);
  assert.equal(calls.length, 1);
});

test('paused worker still queues timers and records expired approvals', async () => {
  const { storage, w, calls, advance } = fixture();
  await storage.insert('agentstate', 'settings', { paused_until: '2026-03-06T13:01:00Z' });
  await storage.insert('timers', 'check-1', {
    enabled: true, kind: 'follow_up', account_id: 'sample', input: 'Check the notes', due_at: '2026-03-06T12:55:00.000Z',
  });
  await storage.insert('pendingactions', 'act-test', { status: 'pending', expires_at: '2026-03-06T12:59:00Z' });
  await w.tick();
  assert.equal(calls.length, 0);
  assert.equal((await storage.get('inbox', 'timer:check-1'))?.status, 'pending');
  assert.equal((await storage.get('pendingactions', 'act-test'))?.status, 'expired');
  advance(65_000);
  await w.tick();
  assert.match(calls[0], /already recorded approval/);
  assert.equal((await storage.get('inbox', 'timer:check-1'))?.status, 'pending');
});

test('approval batching stops before the next equally prioritized event', async () => {
  const { storage, w, event, advance, calls } = fixture();
  await event('approval:first', { type: 'approval_decided' });
  advance(1_000);
  await event('approval:second', { type: 'approval_decided' });
  advance(1_000);
  await event('external:test:1');
  advance(1_000);
  await event('approval:third', { type: 'approval_decided' });
  await w.drain();
  assert.equal((await storage.get('inbox', 'approval:first'))?.status, 'done');
  assert.equal((await storage.get('inbox', 'approval:second'))?.status, 'done');
  assert.equal((await storage.get('inbox', 'approval:third'))?.status, 'pending');
  await w.drain();
  assert.match(calls[1], /external event/);
});

test('lost submission keeps its lease and retries after expiry and backoff', async () => {
  const { storage, agent, w, event, advance, calls } = fixture();
  await event('external:test:1');
  const start = agent.start;
  agent.start = async () => { throw new Error('response lost'); };
  await assert.rejects(w.drain(), /response lost/);
  await w.drain();
  assert.equal((await storage.get('inbox', 'external:test:1'))?.status, 'claimed');
  advance(361_000);
  await w.drain();
  assert.equal((await storage.get('inbox', 'external:test:1'))?.status, 'pending');
  advance(61_000);
  agent.start = start;
  await w.drain();
  assert.equal((await storage.get('inbox', 'external:test:1'))?.attempts, 2);
  assert.equal((await storage.get('inbox', 'external:test:1'))?.status, 'done');
  assert.equal(calls.length, 1);
});

test('a completed run is recovered without replay if the worker lost the response', async () => {
  const { storage, agent, w, event, advance, calls } = fixture();
  await event('external:test:1', { payload: '"primitive JSON is allowed"' });
  const start = agent.start;
  agent.start = async (...args) => {
    await start(...args);
    throw new Error('response lost after run completed');
  };
  await assert.rejects(w.drain(), /response lost/);
  advance(361_000);
  await w.drain();
  const row = await storage.get('inbox', 'external:test:1');
  assert.equal(row?.status, 'done');
  assert.equal(row?.attempts, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /primitive JSON is allowed/);
});

test('terminal failure stops after three attempts', async () => {
  const { storage, agent, w, event, advance } = fixture();
  await event('external:test:1');
  agent.start = async () => ({ id: 'response-failed', status: 'failed', error: { message: 'Test failure' } });
  for (let attempt = 0; attempt < 4; attempt++) {
    await w.drain();
    advance(361_000);
  }
  const row = await storage.get('inbox', 'external:test:1');
  assert.equal(row?.attempts, 3);
  assert.equal(row?.status, 'failed');
  assert.equal(row?.error, 'Test failure');
});
