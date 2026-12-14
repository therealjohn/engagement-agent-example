import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Context } from '../app.js';
import { ACTION_ID } from '../agent.js';
import { deleteCustomer, deleteFollowUp } from '../crm.js';
import { HttpError } from '../errors.js';
import { publishInboxEvent } from '../inbox.js';
import type { TableName } from '../tables.js';
import { parse } from '../schemas.js';

const params = z.object({ id: z.string().regex(ACTION_ID) });
const storedAction = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'expired', 'failed']),
  summary: z.string(),
  expires_at: z.iso.datetime({ offset: true }),
  result: z.string(),
});
const recordId = z.string().min(1).max(200).regex(/^[^/\\#?\p{Cc}]+$/u).refine((value) => value.trim().length > 0);
const expired = 'That request expired, so nothing was deleted.';
const kept = 'Kept it. Nothing was deleted.';
const failed = "The deletion didn't finish. Check the record before trying again.";

interface DeleteTarget {
  argument: string;
  table: TableName;
  kind: string;
  remove?: (context: Context, id: string) => Promise<void>;
}

export const EXECUTORS: Readonly<Record<string, DeleteTarget>> = Object.freeze({
  delete_account: {
    argument: 'account_id', table: 'accounts', kind: 'customer',
    remove: ({ tables, blobs }, id) => deleteCustomer(tables, blobs, id),
  },
  delete_note: { argument: 'note_id', table: 'notes', kind: 'note' },
  delete_contact: { argument: 'contact_id', table: 'contacts', kind: 'contact' },
  delete_label: {
    argument: 'label_id', table: 'labels', kind: 'label',
    async remove({ tables, now }, id) {
      await tables.table('labels').delete(id);
      const accounts = tables.table('accounts');
      for (const account of await accounts.list({ industryLabelId: id })) {
        await accounts.merge(account.id, { industryLabelId: '', updatedAt: now().toISOString() });
      }
    },
  },
  delete_blocker: { argument: 'blocker_id', table: 'blockers', kind: 'blocker' },
  delete_follow_up: {
    argument: 'follow_up_id', table: 'followups', kind: 'follow-up',
    remove: ({ tables }, id) => deleteFollowUp(tables, id),
  },
  delete_follow_up_step: { argument: 'step_id', table: 'followupsteps', kind: 'follow-up step' },
});

async function execute(context: Context, tool: unknown, args: unknown): Promise<string> {
  if (typeof tool !== 'string' || !Object.hasOwn(EXECUTORS, tool) || typeof args !== 'string') {
    throw new Error('Invalid stored deletion.');
  }
  const target = EXECUTORS[tool];
  if (!target) throw new Error('No executor for the stored deletion.');
  const storedArguments = z.record(z.string(), recordId).parse(JSON.parse(args));
  const id = storedArguments[target.argument];
  if (!id || Object.keys(storedArguments).length !== 1) throw new Error('Invalid stored delete arguments.');
  const table = context.tables.table(target.table);
  if (!await table.get(id)) return 'The record was already removed. Nothing else was deleted.';
  if (target.remove) await target.remove(context, id);
  else await table.delete(id);
  return `Deleted the ${target.kind}.`;
}

type StoredAction = z.infer<typeof storedAction>;
type DecisionStatus = Exclude<StoredAction['status'], 'pending'>;

function publicStatus(action: StoredAction, now: Date) {
  if (action.status === 'pending' && Date.parse(action.expires_at) <= now.getTime()) {
    return { status: 'expired', summary: action.summary, result: expired };
  }
  const result = action.status === 'approved' && !action.result
    ? 'This request was already approved. Its result has not been recorded yet.'
    : action.result;
  return { status: action.status, summary: action.summary, result };
}

export function actionRoutes(app: FastifyInstance, context: Context) {
  const table = context.tables.table('pendingactions').raw;
  async function read(id: string) {
    const row = await table.get(id);
    if (!row) throw new HttpError(404, "I couldn't find that request, so nothing changed.");
    if (!row.etag) throw new Error('Approval row has no ETag.');
    return { ...row, etag: row.etag, action: storedAction.parse(row.entity) };
  }

  async function publishDecision(id: string, status: DecisionStatus, result: string, log: FastifyBaseLogger) {
    if (status === 'approved' && !result) return;
    try {
      await publishInboxEvent(context, log, {
        id: `approval:${id}`, type: 'approval_decided', origin: 'system',
        payload: JSON.stringify({ action_id: id, status, result }),
      });
      const { entity, etag } = await read(id);
      if (entity.inbox_state === 'pending' && entity.status === status && entity.result === result) {
        await table.replace({ ...entity, inbox_state: 'sent' }, etag);
      }
    } catch (error) {
      log.warn({ err: error, actionId: id }, 'Approval decision saved, but inbox publication failed; the scheduled tick will reconcile it.');
    }
  }

  app.get('/api/actions/:id', async (request, reply) => {
    const { id } = parse(params, request.params);
    reply.header('Cache-Control', 'no-store');
    return publicStatus((await read(id)).action, context.now());
  });

  for (const decision of ['approve', 'reject'] as const) {
    app.post(`/api/actions/:id/${decision}`, async (request) => {
      const { id } = parse(params, request.params);
      const { entity, etag, action } = await read(id);
      const now = context.now();
      const current = publicStatus(action, now);
      if (action.status !== 'pending') return current;
      const status = current.status === 'expired' ? 'expired' : decision === 'approve' ? 'approved' : 'rejected';
      const result = status === 'expired' ? expired : status === 'rejected' ? kept : '';
      try {
        await table.replace({
          ...entity, status, result, decided_at: now.toISOString(), decided_by: `web:${request.user.id}`,
          ...(status !== 'approved' ? { inbox_state: 'pending' } : {}),
        }, etag);
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 412) throw error;
        return publicStatus((await read(id)).action, context.now());
      }
      if (status !== 'approved') {
        await publishDecision(id, status, result, request.log);
        return { status, summary: action.summary, result };
      }

      let outcome: { status: 'approved' | 'failed'; result: string };
      try {
        outcome = { status, result: await execute(context, entity.tool, entity.arguments) };
      } catch (error) {
        request.log.error({ err: error, actionId: id }, 'Approved deletion failed');
        outcome = { status: 'failed', result: failed };
      }
      const claimed = await read(id);
      await table.replace({ ...claimed.entity, ...outcome, inbox_state: 'pending' }, claimed.etag);
      await publishDecision(id, outcome.status, outcome.result, request.log);
      return { summary: action.summary, ...outcome };
    });
  }
}
