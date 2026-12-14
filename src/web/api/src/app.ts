import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import type { AgentClient } from './agent.js';
import { userFromPrincipal, type User } from './auth.js';
import type { BlobStore } from './blobs.js';
import { HttpError } from './errors.js';
import type { Tables } from './tables.js';
import { customerRoutes } from './routes/customers.js';
import { followUpRoutes } from './routes/followups.js';
import { chatRoutes } from './routes/chat.js';
import { meetingRoutes } from './routes/meetings.js';
import { reviewRoutes } from './routes/reviews.js';
import { draftRoutes } from './routes/drafts.js';
import { actionRoutes } from './routes/actions.js';
import { inboxRoutes } from './routes/inbox.js';
import { runCostRoutes } from './routes/run-costs.js';
import { unconfiguredWake, type Wake } from './wake.js';

export interface Deps {
  tables: Tables;
  blobs: BlobStore;
  agent: AgentClient;
  now?: () => Date;
  wake?: Wake;
}

export interface Context extends Required<Deps> {}

declare module 'fastify' {
  interface FastifyRequest {
    user: User;
  }
}

export const MAX_UPLOAD = 25 * 1024 * 1024;

export async function buildApp(deps: Deps, options: { clientDist?: string; logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 1024 * 1024 });
  const context: Context = { ...deps, now: deps.now ?? (() => new Date()), wake: deps.wake ?? unconfiguredWake };

  app.decorateRequest('user', null as unknown as User);
  app.addHook('onRequest', async (request) => {
    request.user = userFromPrincipal(request.headers['x-ms-client-principal']);
  });

  app.setErrorHandler((error: unknown, request: FastifyRequest, reply: FastifyReply) => {
    const err = error as { statusCode?: number; status?: number; code?: string; message?: string; validation?: unknown };
    if (error instanceof HttpError) return reply.status(error.status).send({ error: error.message });
    // Azure SDK RestError: pass storage status codes (403 AuthorizationPermissionMismatch, for example) through.
    const status = err.statusCode ?? err.status;
    if (status && status >= 400 && status < 600) {
      if (status >= 500) request.log.error(error);
      return reply.status(status).send({ error: err.message ?? 'Request failed.', code: err.code });
    }
    request.log.error(error);
    return reply.status(500).send({ error: 'Something went wrong.' });
  });

  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD, files: 1 } });

  app.get('/api/me', async (request) => request.user);
  app.get('/api/health', async () => ({ ok: true }));

  await app.register(async (api) => {
    customerRoutes(api, context);
    followUpRoutes(api, context);
    chatRoutes(api, context);
    meetingRoutes(api, context);
    reviewRoutes(api, context);
    draftRoutes(api, context);
    actionRoutes(api, context);
    inboxRoutes(api, context);
    runCostRoutes(api, context);
  });

  const dist = options.clientDist;
  if (dist && existsSync(dist)) {
    await app.register(fastifyStatic, { root: dist, wildcard: true });
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api/') && !request.url.startsWith('/.auth/')) {
        return reply.type('text/html').sendFile('index.html');
      }
      return reply.status(404).send({ error: 'Not found.' });
    });
  } else {
    app.setNotFoundHandler((_request, reply) => reply.status(404).send({ error: 'Not found.' }));
  }
  return app;
}
