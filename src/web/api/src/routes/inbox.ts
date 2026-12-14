import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Context } from '../app.js';
import { HttpError } from '../errors.js';
import { publishInboxEvent } from '../inbox.js';
import { PARTITION, type Entity } from '../mapping.js';
import { parse } from '../schemas.js';

const SETTINGS = 'settings';
const DAILY_REVIEW = 'daily-review';
const MAX_PAYLOAD_BYTES = 32 * 1024;
const LIST_LIMIT = 25;

const key = z.string().min(1).max(128).refine(
  (value) => !/[^A-Za-z0-9._-]/.test(value), 'Use only letters, numbers, periods, underscores, and hyphens.',
);
const externalEvent = z.strictObject({
  type: z.literal('external'),
  source: key,
  sourceId: key,
  payload: z.unknown().refine((value) => value !== undefined, 'Payload is required.'),
});
const pausePatch = z.strictObject({ pausedUntil: z.union([z.literal(''), z.iso.datetime()]) });
const enabledPatch = z.strictObject({ enabled: z.boolean() });
const timerParams = z.object({ id: key });

const text = (value: unknown) => typeof value === 'string' ? value : '';
const dateValue = (value: unknown) => Date.parse(text(value));

function eventSummary(type: string, id: string): string {
  switch (type) {
    case 'external': {
      const source = id.split(':')[1];
      return source ? `External event from ${source}` : 'External event';
    }
    case 'approval_decided': return 'Approval decision recorded';
    case 'schedule': return 'Scheduled run';
    case 'follow_up': return 'Follow-up check';
    default: return 'Inbox event';
  }
}

function timerSummary(row: Entity) {
  const id = text(row.RowKey);
  const kind = row.kind === 'schedule' ? 'schedule' : 'follow_up';
  const input = text(row.input).replace(/\s+/g, ' ').trim();
  return {
    id, kind, enabled: row.enabled === true, firing: Boolean(row.firing_id), dueAt: text(row.due_at),
    accountId: text(row.account_id), cron: text(row.cron), timeZone: text(row.time_zone),
    summary: kind === 'schedule' ? (id === DAILY_REVIEW ? 'Daily review' : id)
      : input.length > 200 ? `${input.slice(0, 197)}...` : input || 'Follow-up check',
  };
}

export function inboxRoutes(app: FastifyInstance, context: Context) {
  const inbox = context.tables.table('inbox').raw;
  const timers = context.tables.table('timers').raw;
  const state = context.tables.table('agentstate').raw;

  app.post('/api/events', async (request, reply) => {
    const body = parse(externalEvent, request.body);
    let payload: string;
    try {
      payload = JSON.stringify(body.payload);
    } catch {
      throw new HttpError(400, 'Payload must be serializable JSON.');
    }
    if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD_BYTES) {
      throw new HttpError(413, 'Serialized payload must be at most 32 KiB.');
    }
    const result = await publishInboxEvent(context, request.log, {
      id: `external:${body.source}:${body.sourceId}`, type: body.type, origin: 'user', payload,
    });
    return reply.status(202).send(result);
  });

  app.get('/api/inbox', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const [events, scheduled] = await Promise.all([
      inbox.list({}, ['type', 'origin', 'status', 'received_at']),
      timers.list(),
    ]);
    const dailyReview = scheduled.find((row) => row.RowKey === DAILY_REVIEW && row.kind === 'schedule');
    return {
      events: events.filter((row) => Number.isFinite(dateValue(row.received_at)))
        .sort((a, b) => dateValue(b.received_at) - dateValue(a.received_at))
        .slice(0, LIST_LIMIT)
        .map((row) => {
          const id = text(row.RowKey);
          const type = text(row.type);
          return {
            id, type, origin: text(row.origin), status: text(row.status), receivedAt: text(row.received_at),
            summary: eventSummary(type, id),
          };
        }),
      timers: scheduled.filter((row) => row.enabled === true
        && (row.kind === 'schedule' || row.kind === 'follow_up') && Number.isFinite(dateValue(row.due_at)))
        .sort((a, b) => dateValue(a.due_at) - dateValue(b.due_at))
        .slice(0, LIST_LIMIT)
        .map(timerSummary),
      dailyReview: dailyReview ? timerSummary(dailyReview) : null,
    };
  });

  async function agentState() {
    const pausedUntil = text((await state.get(SETTINGS))?.entity.paused_until);
    return { pausedUntil, paused: Date.parse(pausedUntil) > context.now().getTime() };
  }

  app.get('/api/agent-state', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return agentState();
  });

  app.patch('/api/agent-state', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { pausedUntil } = parse(pausePatch, request.body);
    await state.merge({
      PartitionKey: PARTITION, RowKey: SETTINGS, paused_until: pausedUntil ? new Date(pausedUntil).toISOString() : '',
    });
    return agentState();
  });

  async function setEnabled(id: string, kind: 'schedule' | 'follow_up', enabled: boolean) {
    const row = await timers.get(id);
    if (!row || row.entity.kind !== kind) throw new HttpError(404, 'Timer not found.');
    const firing = () => new HttpError(409, 'The scheduled tick has started moving this timer to the inbox.');
    if (row.entity.firing_id) throw firing();
    if (row.entity.enabled === enabled) return row.entity;
    if (!row.etag) throw new Error('Timer row has no ETag.');
    // Preserve due_at on enable so the worker can catch up once if it is overdue.
    const next = { ...row.entity, enabled };
    try {
      await timers.replace(next, row.etag);
    } catch (error) {
      if (error instanceof HttpError && error.status === 412 && (await timers.get(id))?.entity.firing_id) throw firing();
      throw error;
    }
    return next;
  }

  app.post('/api/timers/:id/cancel', async (request, reply) => {
    const { id } = parse(timerParams, request.params);
    await setEnabled(id, 'follow_up', false);
    return reply.status(204).send();
  });

  app.patch('/api/timers/daily-review', async (request) => {
    const { enabled } = parse(enabledPatch, request.body);
    return timerSummary(await setEnabled(DAILY_REVIEW, 'schedule', enabled));
  });
}
