import type { TokenCredential } from '@azure/identity';
import { QueueClient } from '@azure/storage-queue';

export type Wake = (owner: string) => Promise<void>;

export const unconfiguredWake: Wake = async () => {
  throw new Error('ENGAGEMENT_QUEUE_ENDPOINT is not configured.');
};

export function azureWake(endpoint: string, credential: TokenCredential): Wake {
  const queue = new QueueClient(`${endpoint.replace(/\/+$/, '')}/wake`, credential, { retryOptions: { maxTries: 1 } });
  return async (owner) => {
    // Azure Functions decodes queue messages as base64 by default.
    await queue.sendMessage(Buffer.from(owner, 'utf8').toString('base64'), {
      messageTimeToLive: 300, abortSignal: AbortSignal.timeout(3_000),
    });
  };
}
