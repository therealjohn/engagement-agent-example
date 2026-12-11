import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { fakeAgent, memoryBlobs, memoryTables } from './fakes.js';

const now = () => new Date('2025-06-15T12:00:00Z');

describe('email draft cards API', () => {
  const id = 'draft-0123456789ab';
  const draft = { id, status: 'draft', body: 'Original.', to: '["Ana"]', subject: 'Recap' };

  it('keeps edits on the exact draft and reloads them without marking it sent', async () => {
    const { app, seed, store } = await setup();
    seed('workcontext', [draft, { ...draft, id: 'draft-aaaaaaaaaaaa', body: 'Other.' }]);
    const response = await app.inject({
      method: 'PATCH', url: `/api/email-drafts/${id}`, payload: { body: '  Edited.\n\nSecond paragraph.  ' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ body: 'Edited.\n\nSecond paragraph.' });
    expect(store('workcontext').get(id)).toMatchObject({
      ...draft, body: 'Edited.\n\nSecond paragraph.', updated_at: '2025-06-15T12:00:00+00:00',
    });
    expect(store('workcontext').get('draft-aaaaaaaaaaaa')!.body).toBe('Other.');
    expect((await app.inject(`/api/email-drafts/${id}`)).json()).toEqual({
      body: 'Edited.\n\nSecond paragraph.', status: 'draft',
    });
  });

  it('refuses missing, invalid, closed and empty drafts without changing storage', async () => {
    const { app, seed, store } = await setup();
    seed('workcontext', [{ ...draft, status: 'sent' }]);
    const edit = (draftId: string, body: string) => app.inject({
      method: 'PATCH', url: `/api/email-drafts/${draftId}`, payload: { body },
    });
    expect((await edit('email-drafts', 'x')).statusCode).toBe(404);
    expect((await edit('draft-000000000000', 'x')).statusCode).toBe(404);
    expect((await edit(id, 'x')).statusCode).toBe(409);
    seed('workcontext', [draft]);
    expect((await edit(id, ' ')).statusCode).toBe(400);
    expect((await edit(id, 'x'.repeat(16001))).statusCode).toBe(400);
    expect(store('workcontext').get(id)).toMatchObject(draft);
  });
});

async function setup() {
  const memory = memoryTables();
  const blobs = memoryBlobs();
  const agent = fakeAgent();
  const app = await buildApp({ tables: memory.tables, blobs, agent, now });
  return { app, ...memory, blobs, agent };
}

describe('customers API', () => {
  it('cascade-deletes everything that references the customer', async () => {
    const { app, seed, store, blobs } = await setup();
    seed('accounts', [{ id: 'acct-a', name: 'Alpha', logo_blob: 'acct-a/logo' }, { id: 'acct-b', name: 'Beta' }]);
    for (const name of ['signals', 'commitments', 'contacts', 'notes', 'blockers'] as const) {
      seed(name, [{ id: `${name}-a`, account_id: 'acct-a' }, { id: `${name}-b`, account_id: 'acct-b' }]);
    }
    seed('followups', [{ id: 'fup-a', account_id: 'acct-a', status: 'open' }, { id: 'fup-b', account_id: 'acct-b', status: 'open' }]);
    seed('followupsteps', [{ id: 'step-a', followup_id: 'fup-a' }, { id: 'step-b', followup_id: 'fup-b' }]);
    seed('followupnotes', [{ id: 'fn-a', followup_id: 'fup-a' }]);
    seed('attachments', [{ id: 'att-a', account_id: 'acct-a', kind: 'file', blob: 'acct-a/att-a/x.txt' }]);
    await blobs.upload('attachments', 'acct-a/att-a/x.txt', Buffer.from('x'), 'text/plain');
    await blobs.upload('logos', 'acct-a/logo', Buffer.from('x'), 'image/png');

    const response = await app.inject({ method: 'DELETE', url: '/api/customers/acct-a' });
    expect(response.statusCode).toBe(204);

    const remaining = (name: string) => [...store(name).keys()];
    expect(remaining('accounts')).toEqual(['acct-b']);
    for (const name of ['signals', 'commitments', 'contacts', 'notes', 'blockers', 'followups']) {
      expect(remaining(name).every((id) => id.endsWith('-b'))).toBe(true);
    }
    expect(remaining('followupsteps')).toEqual(['step-b']);
    expect(remaining('followupnotes')).toEqual([]);
    expect(remaining('attachments')).toEqual([]);
    expect(blobs.items.size).toBe(0);
  });

  it('creates customers with unique slug ids', async () => {
    const { app, seed } = await setup();
    seed('accounts', [{ id: 'acct-contoso', name: 'Contoso' }]);
    const response = await app.inject({ method: 'POST', url: '/api/customers', payload: { name: 'Contoso' } });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ id: 'acct-contoso-2', status: 'active' });
  });
});

describe('follow-ups API', () => {
  it('writes the owner display text alongside structured owners and stamps resolution', async () => {
    const { app, seed, store } = await setup();
    seed('accounts', [{ id: 'acct-a', name: 'Alpha' }]);
    seed('contacts', [{ id: 'ct-1', account_id: 'acct-a', name: 'Dana Ruiz' }]);

    const created = await app.inject({
      method: 'POST', url: '/api/customers/acct-a/followups',
      payload: { description: 'Send pricing', owners: [{ kind: 'me' }, { kind: 'contact', contactId: 'ct-1' }] },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect(store('followups').get(id)).toMatchObject({ owner: 'Me, Dana Ruiz', owners: '[{"kind":"me"},{"kind":"contact","contactId":"ct-1"}]' });

    await app.inject({ method: 'PATCH', url: `/api/followups/${id}`, payload: { status: 'done' } });
    expect(store('followups').get(id)).toMatchObject({ status: 'done', completed_at: '2025-06-15T12:00:00.000Z' });

    const mine = await app.inject({ method: 'GET', url: '/api/followups?status=resolved' });
    expect(mine.json()).toHaveLength(1);
  });

  it('buckets agent-created follow-ups by their owner text', async () => {
    const { app, seed } = await setup();
    seed('accounts', [{ id: 'acct-a', name: 'Alpha' }]);
    seed('followups', [
      { id: 'f1', account_id: 'acct-a', description: 'a', owner: 'Me', status: 'open' },
      { id: 'f2', account_id: 'acct-a', description: 'b', owner: 'Priya', status: 'open' },
      { id: 'f3', account_id: 'acct-a', description: 'c', status: 'open' },
    ]);
    const ids = async (owner: string) =>
      (await app.inject({ method: 'GET', url: `/api/followups?owner=${owner}` })).json().map((f: { id: string }) => f.id);
    expect(await ids('mine')).toEqual(['f1']);
    expect(await ids('waiting')).toEqual(['f2']);
    expect(await ids('unassigned')).toEqual(['f3']);
  });
});

describe('chat API', () => {
  it('streams agent events as SSE and titles the thread from the first message', async () => {
    const { app, store, agent } = await setup();
    const thread = (await app.inject({ method: 'POST', url: '/api/threads', payload: {} })).json();
    const response = await app.inject({
      method: 'POST', url: `/api/threads/${thread.id}/messages`, payload: { text: 'About Alpha (acct-a): What is open?' },
    });
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toBe('event: delta\ndata: {"text":"Hi"}\n\nevent: done\ndata: {}\n\n');
    expect(agent.sent).toEqual(['About Alpha (acct-a): What is open?']);
    expect(store('threads').get(thread.id)).toMatchObject({ title: 'What is open?', user_id: 'local' });
  });

  it('hides other users\' threads', async () => {
    const { app, seed } = await setup();
    seed('threads', [{ id: 'conv_x', user_id: 'someone-else', created_at: 'x', updated_at: 'x' }]);
    expect((await app.inject({ method: 'GET', url: '/api/threads' })).json()).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/threads/conv_x/messages' })).statusCode).toBe(404);
  });
});

describe('meeting requests API', () => {
  const id = 'meeting-0123456789abcdef01234567';
  const dismiss = (app: Awaited<ReturnType<typeof setup>>['app'], requestId = id) =>
    app.inject({ method: 'POST', url: `/api/meeting-requests/${requestId}/dismiss`, payload: {} });

  it('dismisses an open request once and leaves closed requests alone', async () => {
    const { app, seed, store } = await setup();
    seed('workcontext', [
      { id, status: 'proposed', subject: 'Sync', updated_at: '2025-06-14T09:00:00+00:00' },
      { id: 'meeting-ffffffffffffffffffffffff', status: 'completed' },
    ]);

    const first = await dismiss(app);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ status: 'dismissed' });
    expect(store('workcontext').get(id)).toMatchObject({
      status: 'dismissed', subject: 'Sync', updated_at: '2025-06-15T12:00:00+00:00', last_checked_at: '2025-06-15T12:00:00+00:00',
    });
    expect((await dismiss(app)).json()).toEqual({ status: 'already_dismissed' });
    expect((await dismiss(app, 'meeting-ffffffffffffffffffffffff')).json()).toEqual({ status: 'closed' });
    expect(store('workcontext').get('meeting-ffffffffffffffffffffffff')).toMatchObject({ status: 'completed' });
  });

  it('rejects unknown and non-meeting ids', async () => {
    const { app, seed } = await setup();
    seed('workcontext', [{ id: 'email-drafts', status: 'pending' }]);
    for (const requestId of ['meeting-aaaaaaaaaaaaaaaaaaaaaaaa', 'email-drafts', 'meeting-NOT-HEX']) {
      expect((await dismiss(app, requestId)).statusCode).toBe(404);
    }
  });
});
