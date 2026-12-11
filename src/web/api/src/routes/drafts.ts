import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Context } from '../app.js';
import { EMAIL_DRAFT_ID } from '../agent.js';
import { HttpError } from '../errors.js';
import { idParam, parse } from '../schemas.js';

const bodyPatch = z.object({ body: z.string().trim().min(1).max(16000) });

export function draftRoutes(app: FastifyInstance, context: Context) {
  app.get('/api/email-drafts/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    if (!EMAIL_DRAFT_ID.test(id)) throw new HttpError(404, 'Email draft not found.');
    const found = await context.tables.table('workcontext').raw.get(id);
    if (!found || found.entity.id !== id) throw new HttpError(404, 'Email draft not found.');
    if (typeof found.entity.body !== 'string' || typeof found.entity.status !== 'string') {
      throw new HttpError(500, 'The stored email draft is invalid.');
    }
    return { body: found.entity.body, status: found.entity.status };
  });
  app.patch('/api/email-drafts/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    if (!EMAIL_DRAFT_ID.test(id)) throw new HttpError(404, 'Email draft not found.');
    const { body } = parse(bodyPatch, request.body);
    const rows = context.tables.table('workcontext').raw;
    for (let attempt = 0; ; attempt++) {
      const found = await rows.get(id);
      if (!found || found.entity.id !== id) throw new HttpError(404, 'Email draft not found.');
      if (found.entity.status !== 'draft') throw new HttpError(409, 'That draft is already closed. Nothing changed.');
      try {
        await rows.replace({
          ...found.entity, body,
          updated_at: context.now().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
        }, found.etag);
        return { body };
      } catch (error) {
        if (error instanceof HttpError && error.status === 412 && attempt < 2) continue;
        throw error;
      }
    }
  });
}
