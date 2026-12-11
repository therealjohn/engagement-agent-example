import type { FastifyInstance, FastifyReply } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Context } from '../app.js';
import { MAX_UPLOAD } from '../app.js';
import { CONTAINERS } from '../blobs.js';
import {
  contactNames, deleteCustomer, enrichBlocker, enrichFollowUp, loadSnapshot, summarize, type Label,
} from '../crm.js';
import {
  isoDate, newSlugId, ownerDisplay, type Account, type Blocker, type Contact, type WorkOwner,
} from '../domain.js';
import { HttpError } from '../errors.js';
import type { Row } from '../mapping.js';
import {
  blockerCreate, blockerPatch, contactCreate, contactPatch, customerCreate, customerPatch, idParam,
  labelCreate, labelPatch, linkCreate, noteCreate, notePatch, parse,
} from '../schemas.js';

const LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_LOGO = 2 * 1024 * 1024;
const INLINE_TYPES = new Set([...LOGO_TYPES, 'application/pdf', 'text/plain']);

interface Note extends Row { accountId: string; kind: string; body: string; occurredOn?: string; createdAt?: string }
interface Attachment extends Row { accountId: string; kind: 'file' | 'link'; name: string; url?: string; blob?: string; contentType?: string; size?: number }
export interface Step extends Row { followupId: string; text: string; done: boolean; position: number; createdAt?: string }
export interface FollowUpNote extends Row { followupId: string; body: string; createdAt?: string }

export const stamp = (context: Context) => context.now().toISOString();

/** Owner display text for the agent, resolved against the customer's contacts. */
export async function ownerText(context: Context, accountId: string, owners: WorkOwner[]): Promise<string> {
  const contacts = await context.tables.table<Contact>('contacts').list({ accountId });
  return ownerDisplay(owners, contactNames(contacts));
}

export function sendBlob(reply: FastifyReply, content: { stream: NodeJS.ReadableStream; contentType?: string; size?: number }, filename?: string) {
  const type = content.contentType ?? 'application/octet-stream';
  reply.header('Content-Type', type);
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Cache-Control', 'private, max-age=300');
  if (content.size !== undefined) reply.header('Content-Length', content.size);
  if (filename) {
    const disposition = INLINE_TYPES.has(type.split(';')[0]!) ? 'inline' : 'attachment';
    reply.header('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`);
  }
  return reply.send(content.stream);
}

export function customerRoutes(app: FastifyInstance, context: Context) {
  const { tables, blobs } = context;
  const accounts = () => tables.table<Account>('accounts');
  const today = () => isoDate(context.now());

  // Customers
  app.get('/api/customers', async () => {
    const snapshot = await loadSnapshot(tables);
    return snapshot.accounts
      .map((account) => summarize(account, snapshot, today()))
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  app.post('/api/customers', async (request, reply) => {
    const body = parse(customerCreate, request.body);
    const existing = new Set((await accounts().list()).map((a) => a.id));
    const now = stamp(context);
    const row = { ...body, id: newSlugId('acct', body.name, existing), status: body.status ?? 'active', createdAt: now, updatedAt: now } as Account;
    await accounts().create(row);
    return reply.status(201).send(row);
  });

  app.get('/api/customers/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const snapshot = await loadSnapshot(tables);
    const account = snapshot.accounts.find((a) => a.id === id);
    if (!account) throw new HttpError(404, `Customer ${id} was not found.`);
    const [notes, attachments, steps, followUpNotes] = await Promise.all([
      tables.table<Note>('notes').list({ accountId: id }),
      tables.table<Attachment>('attachments').list({ accountId: id }),
      tables.table<Step>('followupsteps').list(),
      tables.table<FollowUpNote>('followupnotes').list(),
    ]);
    const contacts = snapshot.contacts.filter((c) => c.accountId === id).sort((a, b) => a.name.localeCompare(b.name));
    const names = contactNames(contacts);
    const followUps = snapshot.followUps
      .filter((f) => f.accountId === id)
      .map((f) => ({
        ...enrichFollowUp(f, names, today()),
        steps: steps.filter((s) => s.followupId === f.id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)),
        notes: followUpNotes.filter((n) => n.followupId === f.id).sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '')),
      }))
      .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
    return {
      customer: summarize(account, snapshot, today()),
      contacts,
      notes: notes.sort((a, b) => (b.occurredOn ?? '').localeCompare(a.occurredOn ?? '') || (b.createdAt ?? '').localeCompare(a.createdAt ?? '')),
      blockers: snapshot.blockers.filter((b) => b.accountId === id).map((b) => enrichBlocker(b, names))
        .sort((a, b) => a.status.localeCompare(b.status) || (b.createdAt ?? '').localeCompare(a.createdAt ?? '')),
      followUps,
      signals: snapshot.signals.filter((s) => s.accountId === id).sort((a, b) => b.observedOn.localeCompare(a.observedOn)),
      commitments: snapshot.commitments.filter((c) => c.accountId === id).sort((a, b) => (a.due ?? '').localeCompare(b.due ?? '')),
      attachments: attachments.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))),
    };
  });

  app.patch('/api/customers/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const body = parse(customerPatch, request.body);
    await accounts().require(id, 'Customer');
    return accounts().merge(id, { ...body, updatedAt: stamp(context) } as Partial<Account>);
  });

  app.delete('/api/customers/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    await deleteCustomer(tables, blobs, id);
    return reply.status(204).send();
  });

  // Logos
  app.put('/api/customers/:id/logo', async (request) => {
    const { id } = parse(idParam, request.params);
    const account = await accounts().require(id, 'Customer');
    const file = await request.file();
    if (!file) throw new HttpError(400, 'Choose an image to upload.');
    if (!LOGO_TYPES.has(file.mimetype)) throw new HttpError(400, 'Use a PNG, JPEG, GIF, or WebP image.');
    const data = await file.toBuffer();
    if (data.length > MAX_LOGO) throw new HttpError(400, 'Use an image up to 2 MB.');
    const blob = `${id}/${randomUUID()}`;
    await blobs.upload(CONTAINERS.logos, blob, data, file.mimetype);
    const saved = await accounts().merge(id, { logoBlob: blob, logoContentType: file.mimetype, updatedAt: stamp(context) });
    if (account.logoBlob) await blobs.delete(CONTAINERS.logos, account.logoBlob);
    return saved;
  });

  app.get('/api/customers/:id/logo', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const account = await accounts().require(id, 'Customer');
    const content = account.logoBlob ? await blobs.download(CONTAINERS.logos, account.logoBlob) : null;
    if (!content) throw new HttpError(404, 'This customer has no logo.');
    return sendBlob(reply, { ...content, contentType: account.logoContentType ?? content.contentType });
  });

  app.delete('/api/customers/:id/logo', async (request) => {
    const { id } = parse(idParam, request.params);
    const account = await accounts().require(id, 'Customer');
    if (account.logoBlob) await blobs.delete(CONTAINERS.logos, account.logoBlob);
    return accounts().merge(id, { logoBlob: null, logoContentType: null, updatedAt: stamp(context) } as never);
  });

  // Contacts
  app.get('/api/contacts', async (request) => {
    const q = String((request.query as { q?: string }).q ?? '').trim().toLowerCase();
    const [contacts, all] = await Promise.all([tables.table<Contact>('contacts').list(), accounts().list()]);
    const names = new Map(all.map((a) => [a.id, a.name]));
    return contacts
      .map((c) => ({ ...c, customerName: names.get(c.accountId) ?? 'Unknown customer' }))
      .filter((c) => !q || [c.name, c.role, c.topics, c.email, c.customerName].some((v) => String(v ?? '').toLowerCase().includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  app.post('/api/contacts', async (request, reply) => {
    const body = parse(contactCreate, request.body);
    await accounts().require(body.accountId, 'Customer');
    const now = stamp(context);
    const row = { ...body, id: `ct-${randomUUID()}`, createdAt: now, updatedAt: now } as Contact;
    await tables.table<Contact>('contacts').create(row);
    return reply.status(201).send(row);
  });

  app.patch('/api/contacts/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const body = parse(contactPatch, request.body);
    await tables.table('contacts').require(id, 'Contact');
    return tables.table<Contact>('contacts').merge(id, { ...body, updatedAt: stamp(context) } as Partial<Contact>);
  });

  app.delete('/api/contacts/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    await tables.table('contacts').delete(id);
    return reply.status(204).send();
  });

  // Notes
  app.post('/api/customers/:id/notes', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const body = parse(noteCreate, request.body);
    await accounts().require(id, 'Customer');
    const now = stamp(context);
    const row: Note = { id: `note-${randomUUID()}`, accountId: id, kind: body.kind, body: body.body, occurredOn: body.occurredOn ?? today(), createdAt: now, updatedAt: now };
    await tables.table<Note>('notes').create(row);
    return reply.status(201).send(row);
  });

  app.patch('/api/notes/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const body = parse(notePatch, request.body);
    await tables.table('notes').require(id, 'Note');
    return tables.table<Note>('notes').merge(id, { ...body, updatedAt: stamp(context) });
  });

  app.delete('/api/notes/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    await tables.table('notes').delete(id);
    return reply.status(204).send();
  });

  // Blockers
  app.post('/api/customers/:id/blockers', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const body = parse(blockerCreate, request.body);
    await accounts().require(id, 'Customer');
    const now = stamp(context);
    const row = { ...body, owners: body.owners ?? [], id: `blk-${randomUUID()}`, accountId: id, status: 'open', createdAt: now, updatedAt: now } as Blocker;
    await tables.table<Blocker>('blockers').create(row);
    return reply.status(201).send(row);
  });

  app.patch('/api/blockers/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const body = parse(blockerPatch, request.body);
    const current = await tables.table<Blocker>('blockers').require(id, 'Blocker');
    const now = stamp(context);
    const patch: Record<string, unknown> = { ...body, updatedAt: now };
    if (body.status === 'resolved' && current.status !== 'resolved') patch.resolvedAt = now;
    if (body.status === 'open' && current.status === 'resolved') patch.resolvedAt = null;
    return tables.table<Blocker>('blockers').merge(id, patch as Partial<Blocker>);
  });

  app.delete('/api/blockers/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    await tables.table('blockers').delete(id);
    return reply.status(204).send();
  });

  // Labels
  app.get('/api/labels', async () => (await tables.table<Label>('labels').list()).sort((a, b) => a.name.localeCompare(b.name)));

  app.post('/api/labels', async (request, reply) => {
    const body = parse(labelCreate, request.body);
    const existing = new Set((await tables.table('labels').list()).map((l) => l.id));
    const now = stamp(context);
    const row = { ...body, id: newSlugId('lbl', body.name, existing), createdAt: now, updatedAt: now } as Label;
    await tables.table<Label>('labels').create(row);
    return reply.status(201).send(row);
  });

  app.patch('/api/labels/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const body = parse(labelPatch, request.body);
    await tables.table('labels').require(id, 'Label');
    return tables.table<Label>('labels').merge(id, { ...body, updatedAt: stamp(context) } as Partial<Label>);
  });

  app.delete('/api/labels/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const inUse = (await accounts().list({ industryLabelId: id })).length;
    if (inUse) throw new HttpError(409, `This label is used by ${inUse} customer${inUse === 1 ? '' : 's'}. Change them first.`);
    await tables.table('labels').delete(id);
    return reply.status(204).send();
  });

  // Attachments
  app.get('/api/customers/:id/attachments', async (request) => {
    const { id } = parse(idParam, request.params);
    return tables.table<Attachment>('attachments').list({ accountId: id });
  });

  app.post('/api/customers/:id/attachments', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    await accounts().require(id, 'Customer');
    const attachmentId = `att-${randomUUID()}`;
    const base = { id: attachmentId, accountId: id, createdAt: stamp(context) };
    let row: Attachment;
    if (request.isMultipart()) {
      const file = await request.file();
      if (!file) throw new HttpError(400, 'Choose a file to upload.');
      const data = await file.toBuffer();
      if (!data.length) throw new HttpError(400, 'The file is empty.');
      if (data.length > MAX_UPLOAD) throw new HttpError(400, 'Use a file up to 25 MB.');
      const filename = file.filename.replace(/[\\/]/g, '_').slice(0, 200) || 'file';
      const blob = `${id}/${attachmentId}/${filename}`;
      await blobs.upload(CONTAINERS.attachments, blob, data, file.mimetype || 'application/octet-stream');
      row = { ...base, kind: 'file', name: filename, blob, contentType: file.mimetype, size: data.length };
    } else {
      const body = parse(linkCreate, request.body);
      if (!/^https?:$/.test(new URL(body.url).protocol)) throw new HttpError(400, 'Use an http or https link.');
      row = { ...base, kind: 'link', name: body.name, url: body.url };
    }
    await tables.table<Attachment>('attachments').create(row);
    return reply.status(201).send(row);
  });

  app.get('/api/attachments/:id/content', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const attachment = await tables.table<Attachment>('attachments').require(id, 'Attachment');
    const content = attachment.blob ? await blobs.download(CONTAINERS.attachments, attachment.blob) : null;
    if (!content) throw new HttpError(404, 'This attachment has no file.');
    return sendBlob(reply, { ...content, contentType: attachment.contentType ?? content.contentType }, attachment.name);
  });

  app.delete('/api/attachments/:id', async (request, reply) => {
    const { id } = parse(idParam, request.params);
    const attachment = await tables.table<Attachment>('attachments').get(id);
    if (attachment?.blob) await blobs.delete(CONTAINERS.attachments, attachment.blob);
    await tables.table('attachments').delete(id);
    return reply.status(204).send();
  });
}
