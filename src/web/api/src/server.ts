import { DefaultAzureCredential } from '@azure/identity';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { foundryAgentClient, unconfiguredAgentClient } from './agent.js';
import { buildApp } from './app.js';
import { azureBlobStore } from './blobs.js';
import { azureTableFactory, createTables } from './tables.js';
import { azureWake } from './wake.js';

const here = dirname(fileURLToPath(import.meta.url));
const envFile = resolve(here, '../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}. See src/web/README.md.`);
  return value;
}

const credential = new DefaultAzureCredential(
  process.env.AZURE_CLIENT_ID ? { managedIdentityClientId: process.env.AZURE_CLIENT_ID } : {},
);
const foundryEndpoint = process.env.FOUNDRY_PROJECT_ENDPOINT;
const agentName = process.env.AGENT_NAME;
const queueEndpoint = process.env.ENGAGEMENT_QUEUE_ENDPOINT;

const app = await buildApp(
  {
    tables: createTables(azureTableFactory(required('ENGAGEMENT_TABLE_ENDPOINT'), credential)),
    blobs: azureBlobStore(required('ENGAGEMENT_BLOB_ENDPOINT'), credential),
    agent: foundryEndpoint && agentName ? foundryAgentClient(foundryEndpoint, agentName, credential) : unconfiguredAgentClient(),
    wake: queueEndpoint ? azureWake(queueEndpoint, credential) : undefined,
  },
  { clientDist: resolve(here, '../../client/dist'), logger: true },
);

await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
