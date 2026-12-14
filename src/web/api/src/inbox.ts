import type { FastifyBaseLogger } from 'fastify';
import type { Context } from './app.js';
import { HttpError } from './errors.js';
import { PARTITION } from './mapping.js';

type InboxEvent = { id: string; payload: string } & (
  { type: 'external'; origin: 'user' } | { type: 'approval_decided'; origin: 'system' }
);

export async function publishInboxEvent(context: Context, log: FastifyBaseLogger, event: InboxEvent) {
  const { id, ...fields } = event;
  try {
    await context.tables.table('inbox').raw.create({
      PartitionKey: PARTITION, RowKey: id, ...fields,
      priority: 0, status: 'pending', attempts: 0, received_at: context.now().toISOString(),
    });
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) return { id, duplicate: true };
    throw error;
  }
  try {
    await context.wake(PARTITION);
  } catch (error) {
    log.warn({ err: error, eventId: id }, 'Inbox event saved, but wake failed; the scheduled tick will pick it up.');
  }
  return { id, duplicate: false };
}
