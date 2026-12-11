import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Context } from '../app.js';
import type { AgentEvent } from '../agent.js';
import { HttpError } from '../errors.js';
import type { Row } from '../mapping.js';
import { idParam, messageCreate, parse, threadCreate, threadPatch } from '../schemas.js';
import { stamp } from './customers.js';

interface Thread extends Row { userId: string; title?: string; accountId?: string; createdAt: string; updatedAt: string }

/** Title for a new thread: the first line of the first message, without the customer prefix. */
export function titleFrom(text: string): string {
  const line = text.replace(/^About .+? \([^)]+\):\s*/, '').split('\n').find((l) => l.trim())?.trim() ?? 'New chat';
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}

export function chatRoutes(app: FastifyInstance, context: Context) {
  const threads = () => context.tables.table<Thread>('threads');

  async function ownThread(request: FastifyRequest): Promise<Thread> {
    const { id } = parse(idParam, request.params);
    const thread = await threads().get(id);
    if (!thread || thread.userId !== request.user.id) throw new HttpError(404, 'Chat not found.');
    return thread;
  }

  app.get('/api/threads', async (request) => {
    const query = request.query as { accountId?: string };
    const rows = await threads().list({ userId: request.user.id, ...(query.accountId ? { accountId: query.accountId } : {}) });
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  });

  app.post('/api/threads', async (request, reply) => {
    const body = parse(threadCreate, request.body);
    const id = await context.agent.createConversation();
    const now = stamp(context);
    const row: Thread = { id, userId: request.user.id, title: body.title || undefined, accountId: body.accountId, createdAt: now, updatedAt: now };
    await threads().create(row);
    return reply.status(201).send(row);
  });

  app.patch('/api/threads/:id', async (request) => {
    const thread = await ownThread(request);
    const body = parse(threadPatch, request.body);
    return threads().merge(thread.id, { title: body.title, updatedAt: stamp(context) });
  });

  app.delete('/api/threads/:id', async (request, reply) => {
    const thread = await ownThread(request);
    await threads().delete(thread.id);
    await context.agent.deleteConversation(thread.id).catch((error: unknown) => request.log.warn({ error }, 'Could not delete conversation'));
    return reply.status(204).send();
  });

  app.get('/api/threads/:id/messages', async (request) => {
    const thread = await ownThread(request);
    return { thread, messages: await context.agent.listMessages(thread.id) };
  });

  app.post('/api/threads/:id/messages', async (request, reply) => {
    const thread = await ownThread(request);
    const { text } = parse(messageCreate, request.body);
    await threads().merge(thread.id, { updatedAt: stamp(context), ...(thread.title ? {} : { title: titleFrom(text) }) });

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    const write = (event: string, data: unknown) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const ping = setInterval(() => !res.writableEnded && res.write(': ping\n\n'), 15000);
    try {
      let finished = false;
      for await (const event of context.agent.send(thread.id, text, controller.signal) as AsyncIterable<AgentEvent>) {
        const { type, ...data } = event;
        write(type, data);
        if (type === 'done' || type === 'error') {
          finished = true;
          break;
        }
      }
      if (!finished) write('done', {});
    } catch (error) {
      if (!controller.signal.aborted) {
        request.log.error(error);
        write('error', { message: error instanceof Error ? error.message : 'The agent request failed.' });
      }
    } finally {
      clearInterval(ping);
      res.end();
    }
  });
}
