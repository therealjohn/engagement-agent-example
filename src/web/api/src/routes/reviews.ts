import type { FastifyInstance } from 'fastify';
import type { Context } from '../app.js';
import { CONTAINERS } from '../blobs.js';
import { HttpError } from '../errors.js';

export function reviewRoutes(app: FastifyInstance, context: Context) {
  app.get('/api/reviews', async () => {
    const blobs = await context.blobs.list(CONTAINERS.plans);
    return blobs
      .filter((b) => b.name.endsWith('.md'))
      .sort((a, b) => b.name.localeCompare(a.name) || b.lastModified.localeCompare(a.lastModified));
  });

  app.get('/api/reviews/:name', async (request, reply) => {
    const { name } = request.params as { name: string };
    if (!/^[\w.-]+\.md$/.test(name)) throw new HttpError(400, 'Invalid review name.');
    const content = await context.blobs.download(CONTAINERS.plans, name);
    if (!content) throw new HttpError(404, 'Review not found.');
    const chunks: Buffer[] = [];
    for await (const chunk of content.stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return reply.type('text/markdown; charset=utf-8').send(Buffer.concat(chunks).toString('utf8'));
  });
}
