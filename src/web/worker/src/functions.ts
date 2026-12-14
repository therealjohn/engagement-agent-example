import { app, type InvocationContext } from '@azure/functions';
import { AIProjectClient } from '@azure/ai-projects';
import { DefaultAzureCredential } from '@azure/identity';
import { setTimeout as sleep } from 'node:timers/promises';
import { azureStorage, OWNER } from './storage.js';
import { worker } from './worker.js';

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function dependencies(context: InvocationContext) {
  const credential = new DefaultAzureCredential();
  const storage = azureStorage(required('ENGAGEMENT_TABLE_ENDPOINT'), credential);
  const project = new AIProjectClient(required('FOUNDRY_PROJECT_ENDPOINT'), credential);
  const client = project.getOpenAIClient({ azureConfig: { agentName: required('AGENT_NAME'), allowPreview: true } });
  const runSeconds = Number(process.env.RUN_MAX_SECONDS || 300);
  if (!Number.isFinite(runSeconds) || runSeconds < 1 || runSeconds > 360) {
    throw new Error('RUN_MAX_SECONDS must be between 1 and 360 for the inbox worker.');
  }
  return worker({
    storage, runSeconds, now: () => new Date(), sleep,
    log: message => context.warn(message),
    cron: process.env.DAILY_REVIEW_CRON || '0 8 * * 1-5',
    timeZone: process.env.DAILY_REVIEW_TIME_ZONE || 'America/New_York',
    dailyEnabled: process.env.DAILY_REVIEW_ENABLED === 'true',
    agent: {
      start: (input, batch, signal) => client.responses.create({
        input, background: true, store: true, metadata: { engagement_batch: batch },
      }, { signal, maxRetries: 0 }),
      async retrieve(id, signal) {
        try {
          return await client.responses.retrieve(id, { stream: false }, { signal, maxRetries: 0 });
        } catch (error) {
          if (typeof error === 'object' && error !== null && 'status' in error && error.status === 404) return;
          throw error;
        }
      },
    },
  });
}

app.timer('tick', {
  schedule: '0 * * * * *',
  handler: (_timer, context) => dependencies(context).tick(),
});

app.storageQueue('wake', {
  queueName: 'wake',
  connection: 'EngagementQueue',
  async handler(message, context) {
    if (message !== OWNER) {
      context.warn('Ignoring wake message without a recognized owner.');
      return;
    }
    await dependencies(context).drain();
  },
});
