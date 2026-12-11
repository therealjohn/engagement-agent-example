import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Context } from '../app.js';
import { contactNames, enrichFollowUp, loadSnapshot } from '../crm.js';
import { buildAttention, isoDate, type Account, type FollowUp } from '../domain.js';
import { HttpError } from '../errors.js';
import {
  followUpCreate, followUpNoteCreate, followUpPatch, followUpQuery, idParam, parse, stepCreate, stepPatch,
} from '../schemas.js';
import { ownerText, stamp, type FollowUpNote, type Step } from './customers.js';

export function followUpRoutes(app: FastifyInstance, context: Context) {
  const { tables } = context;
  const followUps = () => tables.table<FollowUp>('followups');
  const steps = () => tables.table<Step>('followupsteps');
  const notes = () => tables.table<FollowUpNote>('followupnotes');
  const today = () => isoDate(context.now());

  app.get('/api/attention', async () => {
    const snapshot = await loadSnapshot(tables);
    const items = buildAttention(snapshot.accounts, snapshot.blockers, snapshot.followUps, contactNames(snapshot.contacts), today());
    const counts: Record<string, number> = { blocker: 0, overdue: 0, 'due-soon': 0, later: 0, undated: 0 };
    for (const item of items) counts[item.group] = (counts[item.group] ?? 0) + 1;
    return { items, counts };
  });

  app.get('/api/followups', async (request) => {
    const query = parse(followUpQuery, request.query);
    const snapshot = await loadSnapshot(tables);
    const names = contactNames(snapshot.contacts);
    const customers = new Map(snapshot.accounts.map((a) => [a.id, a.name]));
    return snapshot.followUps
      .filter((f) => query.status === 'all' || (query.status === 'open' ? f.status === 'open' : f.status !== 'open'))
      .map((f) => ({ ...enrichFollowUp(f, names, today()), customerName: customers.get(f.accountId) ?? 'Unknown customer' }))
      .filter((f) => !query.owner || f.bucket === query.owner)
      .sort((a, b) => query.status === 'resolved'
        ? String(b.completedAt ?? b.closedAt ?? '').localeCompare(String(a.completedAt ?? a.closedAt ?? ''))
        : (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.customerName.localeCompare(b.customerName));
  });

  app.get('/api/followups/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const item = await followUps().require(id, 'Follow-up');
    const [itemSteps, itemNotes, contacts] = await Promise.all([
      steps().list({ followupId: id }), notes().list({ followupId: id }), tables.table('contacts').list({ accountId: item.accountId }),
    ]);
    return {
      ...enrichFollowUp(item, contactNames(contacts as never), today()),
      steps: itemSteps.sort((a, b) => a.position - b.position),
      notes: itemNotes.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '')),
    };
  });

  app.post('/api/customers/:id/followups', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const body = parse(followUpCreate, request.body);
    await tables.table<Account>('accounts').require(id, 'Customer');
    const owners = body.owners ?? [];
    const now = stamp(context);
    const row = {
      ...body, id: `fup-${randomUUID()}`, accountId: id, owners, owner: await ownerText(context, id, owners),
      status: 'open', createdAt: now, updatedAt: now,
    } as FollowUp;
    await followUps().create(row);
    return reply.status(201).send(row);
  });

  app.patch('/api/followups/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const body = parse(followUpPatch, request.body);
    const current = await followUps().require(id, 'Follow-up');
    const now = stamp(context);
    const patch: Record<string, unknown> = { ...body, updatedAt: now };
    if (body.owners) patch.owner = await ownerText(context, current.accountId, body.owners);
    if (body.status && body.status !== current.status) {
      patch.completedAt = body.status === 'done' ? now : null;
      patch.closedAt = body.status === 'closed' ? now : null;
    }
    return followUps().merge(id, patch as Partial<FollowUp>);
  });

  app.delete('/api/followups/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const [itemSteps, itemNotes] = await Promise.all([steps().list({ followupId: id }), notes().list({ followupId: id })]);
    await Promise.all([...itemSteps.map((s) => steps().delete(s.id)), ...itemNotes.map((n) => notes().delete(n.id))]);
    await followUps().delete(id);
    return reply.status(204).send();
  });

  app.post('/api/followups/:id/steps', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const body = parse(stepCreate, request.body);
    await followUps().require(id, 'Follow-up');
    const existing = await steps().list({ followupId: id });
    const position = existing.reduce((max, s) => Math.max(max, s.position + 1), 0);
    const row: Step = { id: `step-${randomUUID()}`, followupId: id, text: body.text, done: false, position, createdAt: stamp(context) };
    await steps().create(row);
    return reply.status(201).send(row);
  });

  app.patch('/api/steps/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const body = parse(stepPatch, request.body);
    await steps().require(id, 'Step');
    return steps().merge(id, body);
  });

  app.delete('/api/steps/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    await steps().delete(id);
    return reply.status(204).send();
  });

  app.post('/api/followups/:id/notes', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const body = parse(followUpNoteCreate, request.body);
    await followUps().require(id, 'Follow-up');
    const row: FollowUpNote = { id: `fnote-${randomUUID()}`, followupId: id, body: body.body, createdAt: stamp(context) };
    await notes().create(row);
    return reply.status(201).send(row);
  });

  app.delete('/api/followup-notes/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    if (!(await notes().get(id))) throw new HttpError(404, 'Note not found.');
    await notes().delete(id);
    return reply.status(204).send();
  });
}
