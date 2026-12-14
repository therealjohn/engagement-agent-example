import { QueueClient } from '@azure/storage-queue';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { HttpError } from '../src/errors.js';
import { azureWake } from '../src/wake.js';
import { fakeAgent, memoryBlobs, memoryTables } from './fakes.js';

const now = () => new Date('2025-06-15T12:00:00Z');
const external = { type: 'external', source: 'test.feed', sourceId: 'message_1', payload: { count: 1 } };
const externalId = 'external:test.feed:message_1';

async function setup() {
  const memory = memoryTables();
  const agent = fakeAgent();
  const wake = vi.fn(async (_owner: string) => {});
  const app = await buildApp({ tables: memory.tables, blobs: memoryBlobs(), agent, now, wake });
  const submit = (body: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/events', payload: body });
  return { app, ...memory, agent, wake, submit };
}

describe('external events API', () => {
  it('inserts before waking and treats a duplicate as accepted without changing the saved event', async () => {
    const { agent, wake, submit, store } = await setup();
    let presentOnWake = false;
    wake.mockImplementationOnce(async () => {
      presentOnWake = store('inbox').has(externalId);
    });
    const first = await submit(external);
    const repeat = await submit({ ...external, payload: { count: 2 } });
    expect([first.statusCode, repeat.statusCode]).toEqual([202, 202]);
    expect(first.json()).toEqual({ id: externalId, duplicate: false });
    expect(repeat.json()).toEqual({ id: externalId, duplicate: true });
    expect(store('inbox').get(externalId)).toMatchObject({
      PartitionKey: 'default', RowKey: externalId, type: 'external', origin: 'user', priority: 0,
      status: 'pending', attempts: 0, received_at: now().toISOString(), payload: '{"count":1}',
    });
    expect(wake).toHaveBeenCalledExactlyOnceWith('default');
    expect(presentOnWake).toBe(true);
    expect(agent.sent).toEqual([]);
  });

  it('validates the exact envelope, key components, and serialized UTF-8 size', async () => {
    const { submit, store } = await setup();
    for (const body of [
      { ...external, status: 'done' },
      { ...external, type: 'approval_decided' },
      { ...external, payload: undefined },
      { ...external, source: '' },
      { ...external, source: 'a:b' },
      { ...external, source: 'a\n' },
      { ...external, sourceId: 'a/b' },
      { ...external, sourceId: 'a'.repeat(129) },
    ]) expect((await submit(body)).statusCode, JSON.stringify(body)).toBe(400);

    const payload = 'é'.repeat(16_383);
    expect((await submit({ ...external, payload: `${payload}x` })).statusCode).toBe(413);
    expect(store('inbox').size).toBe(0);
    expect((await submit({ ...external, payload })).statusCode).toBe(202);
    expect(store('inbox').get(externalId)?.payload).toBe(JSON.stringify(payload));
    expect((await submit({ ...external, sourceId: 'null-payload', payload: null })).statusCode).toBe(202);
  });

  it('returns an insert failure, but keeps an event when wake fails', async () => {
    const { submit, store, tables, wake } = await setup();
    vi.spyOn(tables.table('inbox').raw, 'create').mockRejectedValueOnce(new HttpError(503, 'Storage unavailable'));
    expect((await submit(external)).statusCode).toBe(503);
    expect(wake).not.toHaveBeenCalled();
    wake.mockRejectedValueOnce(new Error('queue down'));
    const response = await submit(external);
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ id: externalId, duplicate: false });
    expect(store('inbox').get(externalId)?.status).toBe('pending');
  });

  it('encodes the Azure Functions queue message exactly once', async () => {
    const send = vi.spyOn(QueueClient.prototype, 'sendMessage').mockImplementation(async () => ({}) as never);
    try {
      await azureWake('https://sample.queue.core.windows.net/', { getToken: async () => null })('default');
      expect(send).toHaveBeenCalledExactlyOnceWith('ZGVmYXVsdA==', expect.anything());
      expect(send.mock.contexts[0]).toHaveProperty('url', 'https://sample.queue.core.windows.net/wake');
    } finally {
      send.mockRestore();
    }
  });
});

describe('agent controls API', () => {
  it('lists recent summaries and active timers without returning inbox payloads', async () => {
    const { app, seed } = await setup();
    seed('inbox', [
      { id: 'approval:act-1', type: 'approval_decided', status: 'done', received_at: '2025-06-14T13:00:00+00:00', payload: 'sensitive' },
      { id: externalId, type: 'external', origin: 'user', status: 'pending', received_at: now().toISOString(), payload: 'sensitive', error: 'sensitive' },
    ]);
    seed('timers', [
      { id: 'follow-2', kind: 'follow_up', enabled: true, input: 'Check the reply.', account_id: 'a1', due_at: '2025-06-16T13:00:00Z' },
      { id: 'follow-1', kind: 'follow_up', enabled: true, input: 'Check back.', due_at: '2025-06-15T13:00:00Z' },
      { id: 'daily-review', kind: 'schedule', enabled: false, due_at: '2025-06-16T12:00:00Z', cron: '0 8 * * 1-5', time_zone: 'America/New_York' },
    ]);
    const response = await app.inject('/api/inbox');
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('sensitive');
    const { events, timers, dailyReview } = response.json();
    expect(events.map((event: { id: string }) => event.id)).toEqual([externalId, 'approval:act-1']);
    expect(events[0]).toEqual({
      id: externalId, type: 'external', origin: 'user', status: 'pending', receivedAt: now().toISOString(),
      summary: 'External event from test.feed',
    });
    expect(timers.map((timer: { id: string }) => timer.id)).toEqual(['follow-1', 'follow-2']);
    expect(timers[1]).toMatchObject({ accountId: 'a1', summary: 'Check the reply.' });
    expect(dailyReview).toMatchObject({ id: 'daily-review', enabled: false, timeZone: 'America/New_York' });
  });

  it('defaults to active and pauses or resumes without replacing other settings', async () => {
    const { app, seed, store } = await setup();
    const patch = (body: Record<string, unknown>) => app.inject({ method: 'PATCH', url: '/api/agent-state', payload: body });
    expect((await app.inject('/api/agent-state')).json()).toEqual({ pausedUntil: '', paused: false });
    expect((await patch({ pausedUntil: '2025-06-15T13:00:00+01:00' })).statusCode).toBe(400);
    expect((await patch({ pausedUntil: '', yield_until: 'changed?' })).statusCode).toBe(400);
    expect((await patch({ pausedUntil: '2025-06-15T13:00:00Z' })).json()).toEqual({
      pausedUntil: '2025-06-15T13:00:00.000Z', paused: true,
    });
    seed('agentstate', [{ id: 'settings', paused_until: '2025-06-15T13:00:00.000Z', extra: 'preserved' }]);
    expect((await patch({ pausedUntil: '' })).json()).toEqual({ pausedUntil: '', paused: false });
    expect(store('agentstate').get('settings')).toMatchObject({ paused_until: '', extra: 'preserved' });
  });

  it('cancels only follow-ups and preserves the daily schedule due time when enabling', async () => {
    const { app, seed, store } = await setup();
    const due = '2025-06-14T12:00:00Z';
    seed('timers', [
      { id: 'follow-1', kind: 'follow_up', enabled: true, input: 'Check back.', due_at: due },
      { id: 'daily-review', kind: 'schedule', enabled: false, due_at: due, cron: '0 8 * * 1-5' },
    ]);
    const cancel = (id: string) => app.inject({ method: 'POST', url: `/api/timers/${id}/cancel` });
    expect((await cancel('daily-review')).statusCode).toBe(404);
    expect((await cancel('follow-1')).statusCode).toBe(204);
    expect(store('timers').get('follow-1')).toMatchObject({ enabled: false, input: 'Check back.' });
    const toggle = (enabled: boolean) => app.inject({ method: 'PATCH', url: '/api/timers/daily-review', payload: { enabled } });
    expect((await toggle(true)).json()).toMatchObject({ enabled: true, dueAt: due });
    expect(store('timers').get('daily-review')).toMatchObject({ enabled: true, due_at: due, cron: '0 8 * * 1-5' });
    expect((await toggle(false)).json()).toMatchObject({ enabled: false, dueAt: due });
  });

  it('refuses to mutate a firing timer, including when a tick claims it during cancel', async () => {
    const { app, seed, store, tables } = await setup();
    seed('timers', [
      { id: 'daily-review', kind: 'schedule', enabled: true, firing_id: 'schedule:daily-review:1' },
      { id: 'follow-1', kind: 'follow_up', enabled: true },
    ]);
    const disabled = await app.inject({ method: 'PATCH', url: '/api/timers/daily-review', payload: { enabled: false } });
    expect(disabled.statusCode).toBe(409);
    const raw = tables.table('timers').raw;
    const replace = raw.replace.bind(raw);
    vi.spyOn(raw, 'replace').mockImplementationOnce(async (entity, etag) => {
      await raw.merge({ RowKey: 'follow-1', firing_id: 'timer:follow-1' });
      await replace(entity, etag);
    });
    const canceled = await app.inject({ method: 'POST', url: '/api/timers/follow-1/cancel' });
    expect(canceled.statusCode).toBe(409);
    expect(canceled.json()).toMatchObject({ error: expect.stringContaining('started moving') });
    expect(store('timers').get('follow-1')).toMatchObject({ enabled: true, firing_id: 'timer:follow-1' });
  });
});
