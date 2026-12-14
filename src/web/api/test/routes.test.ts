import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildApp } from '../src/app.js';
import { HttpError } from '../src/errors.js';
import { EXECUTORS } from '../src/routes/actions.js';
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
  const wake = vi.fn(async (_owner: string) => {});
  const app = await buildApp({ tables: memory.tables, blobs, agent, now, wake });
  return { app, ...memory, blobs, agent, wake };
}

describe('run cost API', () => {
  it('returns seven-day token totals and the five largest recent runs', async () => {
    const { app, seed } = await setup();
    seed('runs', [
      { id: 'run-new', trigger: 'teams', status: 'succeeded', started_at: '2025-06-15T10:00:00Z',
        input_tokens: 100, cached_tokens: 25, output_tokens: 20 },
      { id: 'run-old', trigger: 'schedule', status: 'succeeded', started_at: '2025-06-01T10:00:00Z',
        input_tokens: 900, cached_tokens: 0, output_tokens: 100 },
    ]);

    const response = await app.inject('/api/run-costs');
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.days).toHaveLength(7);
    expect(body.days[0]).toMatchObject({ date: '2025-06-09', runs: 0 });
    expect(body.days[6]).toMatchObject({ date: '2025-06-15', runs: 1, inputTokens: 100, cachedTokens: 25, outputTokens: 20 });
    expect(body.expensive).toMatchObject([
      { id: 'run-new', trigger: 'teams', inputTokens: 100, cachedTokens: 25, outputTokens: 20 },
    ]);
  });
});

describe('delete approvals API', () => {
  const id = 'act-0123456789abcdef01234567';
  const path = `/api/actions/${id}`;
  const eventId = `approval:${id}`;
  const action = {
    id, tool: 'delete_contact', arguments: '{"contact_id":"ct-target"}', summary: 'Delete the target contact.',
    status: 'pending', expires_at: '2025-06-15T13:00:00+00:00', result: '',
  };

  it('has a web executor for every model-facing delete tool', () => {
    const contract = JSON.parse(readFileSync(
      new URL('../../../engagement-agent/tests/approval-executors.json', import.meta.url), 'utf8',
    ));
    expect(Object.fromEntries(Object.entries(EXECUTORS).map(([name, target]) => [name, target.argument]))).toEqual(contract);
  });

  it('only deletes the stored target, once even when approvals race', async () => {
    const { app, seed, store, tables, agent, wake } = await setup();
    seed('pendingactions', [action]);
    seed('contacts', [{ id: 'ct-target' }, { id: 'ct-other' }]);
    const contacts = tables.table('contacts').raw;
    const deleteContact = contacts.delete.bind(contacts);
    const remove = vi.spyOn(contacts, 'delete').mockImplementation(async (contactId) => {
      expect(store('pendingactions').get(id)).toMatchObject({ status: 'approved', result: '' });
      expect(store('inbox').size).toBe(0);
      await deleteContact(contactId);
    });
    expect((await app.inject(path)).json()).toEqual({ status: 'pending', summary: action.summary, result: '' });
    const approve = () => app.inject({ method: 'POST', url: `${path}/approve`, payload: { contact_id: 'ct-other' } });

    const responses = await Promise.all([approve(), approve()]);
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(remove).toHaveBeenCalledExactlyOnceWith('ct-target');
    expect([...store('contacts').keys()]).toEqual(['ct-other']);
    expect(store('pendingactions').get(id)).toMatchObject({
      status: 'approved', decided_by: 'web:local', result: 'Deleted the contact.', inbox_state: 'sent',
    });
    expect(store('inbox').get(eventId)).toMatchObject({
      PartitionKey: 'default', RowKey: eventId, type: 'approval_decided', origin: 'system', priority: 0,
      status: 'pending', attempts: 0, received_at: now().toISOString(),
      payload: JSON.stringify({ action_id: id, status: 'approved', result: 'Deleted the contact.' }),
    });
    expect(wake).toHaveBeenCalledExactlyOnceWith('default');
    expect((await app.inject(path)).json()).toMatchObject({ status: 'approved', result: 'Deleted the contact.' });
    expect(agent.sent).toEqual([]);
  });

  it.each([
    ['reject', '2025-06-15T13:00:00+00:00', 'rejected'],
    ['approve', '2025-06-15T12:00:00+00:00', 'expired'],
  ] as const)('leaves the record intact when deciding %s with expiry %s', async (decision, expiry, status) => {
    const { app, seed, store } = await setup();
    seed('pendingactions', [{ ...action, expires_at: expiry }]);
    seed('contacts', [{ id: 'ct-target' }]);
    const result = await app.inject({ method: 'POST', url: `${path}/${decision}` });
    expect(result.json()).toMatchObject({ status });
    expect(store('pendingactions').get(id)).toMatchObject({ status, inbox_state: 'sent' });
    expect(JSON.parse(String(store('inbox').get(eventId)?.payload))).toEqual({
      action_id: id, status, result: result.json().result,
    });
    expect((await app.inject({ method: 'POST', url: `${path}/approve` })).json()).toMatchObject({ status });
    expect(store('contacts').has('ct-target')).toBe(true);
  });

  it('refuses unknown requests and records failed or invalid stored commands without retrying', async () => {
    const { app, seed, store, tables } = await setup();
    const approve = () => app.inject({ method: 'POST', url: `${path}/approve` });
    expect((await approve()).statusCode).toBe(404);
    seed('contacts', [{ id: 'ct-target' }]);
    seed('pendingactions', [{ ...action, arguments: '{"contact_id":"ct-target","unexpected":true}' }]);
    expect((await approve()).json()).toMatchObject({ status: 'failed' });
    expect(store('contacts').has('ct-target')).toBe(true);
    expect(store('pendingactions').get(id)).toMatchObject({ status: 'failed', inbox_state: 'sent' });
    expect(JSON.parse(String(store('inbox').get(eventId)?.payload))).toMatchObject({ action_id: id, status: 'failed' });

    seed('pendingactions', [action]);
    const remove = vi.spyOn(tables.table('contacts').raw, 'delete').mockRejectedValue(new Error('Storage failure'));
    expect((await approve()).json()).toMatchObject({ status: 'failed' });
    expect((await approve()).json()).toMatchObject({ status: 'failed' });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(store('contacts').has('ct-target')).toBe(true);
  });

  it('returns a recorded decision and leaves the worker a pending marker on inbox failure', async () => {
    const { app, seed, store, tables, wake } = await setup();
    seed('pendingactions', [action]);
    vi.spyOn(tables.table('inbox').raw, 'create').mockRejectedValueOnce(new HttpError(503, 'Storage unavailable'));
    const result = await app.inject({ method: 'POST', url: `${path}/reject` });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ status: 'rejected' });
    expect(store('pendingactions').get(id)).toMatchObject({ status: 'rejected', inbox_state: 'pending' });
    expect(store('inbox').size).toBe(0);
    expect(wake).not.toHaveBeenCalled();
  });

  it('marks a decision sent if the inbox already contains it', async () => {
    const { app, seed, store, wake } = await setup();
    seed('pendingactions', [action]);
    seed('inbox', [{ id: eventId, type: 'approval_decided', status: 'done' }]);
    expect((await app.inject({ method: 'POST', url: `${path}/reject` })).json()).toMatchObject({ status: 'rejected' });
    expect(store('pendingactions').get(id)).toMatchObject({ status: 'rejected', inbox_state: 'sent' });
    expect(store('inbox').get(eventId)).toMatchObject({ status: 'done' });
    expect(wake).not.toHaveBeenCalled();
  });

  it('makes the follow-up cascade disclosed on the card', async () => {
    const { app, seed, store } = await setup();
    seed('followups', [{ id: 'fup-target' }]);
    seed('followupsteps', [{ id: 'step-target', followup_id: 'fup-target' }]);
    seed('followupnotes', [{ id: 'note-target', followup_id: 'fup-target' }]);
    seed('pendingactions', [{ ...action, tool: 'delete_follow_up', arguments: '{"follow_up_id":"fup-target"}' }]);
    expect((await app.inject({ method: 'POST', url: `${path}/approve` })).json()).toMatchObject({ status: 'approved' });
    for (const name of ['followups', 'followupsteps', 'followupnotes']) expect(store(name).size).toBe(0);
  });
});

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
