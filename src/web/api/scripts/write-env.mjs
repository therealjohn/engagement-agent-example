// Writes api/.env from the azd environment with only the variables the web API needs.
// Usage: npm run env [-- <azd-env-name>]   (default: hosted)
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');
const envName = process.argv[2] ?? 'hosted';

const output = execFileSync('azd', ['env', 'get-values', '-e', envName, '--cwd', repoRoot], {
  encoding: 'utf8',
  shell: process.platform === 'win32',
  env: { ...process.env, AZURE_DEV_USER_AGENT: process.env.AZURE_DEV_USER_AGENT ?? 'microsoft_foundry_skill' },
});

const values = {};
for (const line of output.split(/\r?\n/)) {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)="?(.*?)"?$/.exec(line.trim());
  if (match) values[match[1]] = match[2];
}

const pick = (...keys) => keys.map((k) => values[k]).find(Boolean);
const env = {
  ENGAGEMENT_TABLE_ENDPOINT: pick('ENGAGEMENT_TABLE_ENDPOINT', 'engagementTableEndpoint'),
  ENGAGEMENT_BLOB_ENDPOINT: pick('ENGAGEMENT_BLOB_ENDPOINT', 'engagementBlobEndpoint'),
  ENGAGEMENT_QUEUE_ENDPOINT: pick('ENGAGEMENT_QUEUE_ENDPOINT', 'engagementQueueEndpoint'),
  FOUNDRY_PROJECT_ENDPOINT: pick('FOUNDRY_PROJECT_ENDPOINT', 'AZURE_AI_PROJECT_ENDPOINT'),
  AGENT_NAME: pick('AGENT_NAME', 'AGENT_AGENT_FRAMEWORK_AGENT_BASIC_RESPONSES_NAME') ?? 'persistent-agent-example',
};

const missing = Object.entries(env).filter(([, v]) => !v).map(([k]) => k);
if (missing.length) console.warn(`Not found in azd env "${envName}": ${missing.join(', ')}`);

const target = resolve(here, '../.env');
writeFileSync(target, Object.entries(env).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
console.log(`Wrote ${Object.keys(env).filter((k) => env[k]).join(', ')} to ${target}`);
