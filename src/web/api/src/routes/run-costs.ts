import type { FastifyInstance } from 'fastify';
import type { Context } from '../app.js';

const DAY = 24 * 60 * 60 * 1000;

const text = (value: unknown) => typeof value === 'string' ? value : '';
const count = (value: unknown) => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;

export function runCostRoutes(app: FastifyInstance, context: Context) {
  app.get('/api/run-costs', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const cutoff = context.now().getTime() - 7 * DAY;
    const rows = await context.tables.table('runs').raw.list({}, [
      'trigger', 'status', 'started_at', 'input_tokens', 'cached_tokens', 'output_tokens',
    ]);
    const recent = rows.filter((row) => Date.parse(text(row.started_at)) >= cutoff);
    const days = new Map<string, { runs: number; inputTokens: number; cachedTokens: number; outputTokens: number }>();
    for (let offset = 6; offset >= 0; offset--) {
      const date = new Date(context.now().getTime() - offset * DAY).toISOString().slice(0, 10);
      days.set(date, { runs: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0 });
    }
    for (const row of recent) {
      const date = text(row.started_at).slice(0, 10);
      const day = days.get(date);
      if (!day) continue;
      day.runs += 1;
      day.inputTokens += count(row.input_tokens);
      day.cachedTokens += count(row.cached_tokens);
      day.outputTokens += count(row.output_tokens);
    }
    const expensive = [...recent]
      .sort((a, b) => count(b.input_tokens) + count(b.output_tokens) - count(a.input_tokens) - count(a.output_tokens))
      .slice(0, 5)
      .map((row) => ({
        id: text(row.RowKey), trigger: text(row.trigger), status: text(row.status), startedAt: text(row.started_at),
        inputTokens: count(row.input_tokens), cachedTokens: count(row.cached_tokens), outputTokens: count(row.output_tokens),
      }));
    return { days: [...days].map(([date, values]) => ({ date, ...values })), expensive };
  });
}
