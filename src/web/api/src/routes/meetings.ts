import type { FastifyInstance } from 'fastify';
import type { Context } from '../app.js';
import { MEETING_REQUEST_ID } from '../agent.js';
import { HttpError } from '../errors.js';
import { idParam, parse } from '../schemas.js';

// Meeting requests are rows the agent owns in work_context.py; this route only dismisses them.
const OPEN = new Set(['pending', 'proposed']);

/** Timestamps in the agent's format (Python isoformat with seconds), which it compares as text. */
const agentStamp = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, '+00:00');

export type DismissOutcome = 'dismissed' | 'already_dismissed' | 'closed';

export function meetingRoutes(app: FastifyInstance, context: Context) {
  const rows = () => context.tables.table('workcontext').raw;

  // Dismiss button on the web chat's meeting proposal card, like Action.Execute in Teams.
  app.post('/api/meeting-requests/:id/dismiss', async (request): Promise<{ status: DismissOutcome }> => {
    const { id } = parse(idParam, request.params);
    if (!MEETING_REQUEST_ID.test(id)) throw new HttpError(404, 'Meeting request not found.');
    for (let attempt = 0; ; attempt++) {
      const found = await rows().get(id);
      if (!found || found.entity.id !== id) throw new HttpError(404, 'Meeting request not found.');
      const status = found.entity.status;
      if (status === 'dismissed') return { status: 'already_dismissed' };
      if (typeof status !== 'string' || !OPEN.has(status)) return { status: 'closed' };
      const now = agentStamp(context.now());
      try {
        await rows().replace({ ...found.entity, status: 'dismissed', updated_at: now, last_checked_at: now }, found.etag);
        return { status: 'dismissed' };
      } catch (error) {
        if (error instanceof HttpError && error.status === 412 && attempt < 2) continue;
        throw error;
      }
    }
  });
}
