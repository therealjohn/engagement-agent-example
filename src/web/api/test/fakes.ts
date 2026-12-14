import { Readable } from 'node:stream';
import type { AgentClient, AgentEvent } from '../src/agent.js';
import type { BlobStore } from '../src/blobs.js';
import { HttpError } from '../src/errors.js';
import type { Entity } from '../src/mapping.js';
import { createTables, type RawTable } from '../src/tables.js';

/** In-memory tables keyed by name. `data[name]` holds raw (snake_case) entities by RowKey. */
export function memoryTables() {
  const data = new Map<string, Map<string, Entity>>();
  const store = (name: string) => {
    if (!data.has(name)) data.set(name, new Map());
    return data.get(name)!;
  };
  let version = 0;
  const factory = (name: string): RawTable => ({
    async list(filter = {}, select) {
      return [...store(name).values()]
        .filter((e) => Object.entries(filter).every(([k, v]) => e[k] === v))
        .map((e) => select
          ? Object.fromEntries(['PartitionKey', 'RowKey', ...select].map((key) => [key, e[key]]))
          : { ...e });
    },
    async get(rowKey) {
      const entity = store(name).get(rowKey);
      if (!entity) return null;
      const { etag, ...rest } = entity;
      return { entity: rest, etag: String(etag) };
    },
    async create(entity) {
      const key = String(entity.RowKey);
      if (store(name).has(key)) throw new HttpError(409, 'exists');
      store(name).set(key, { ...entity, etag: ++version });
    },
    async merge(entity) {
      const key = String(entity.RowKey);
      store(name).set(key, { ...store(name).get(key), ...entity, etag: ++version });
    },
    async replace(entity, etag) {
      const key = String(entity.RowKey);
      const current = store(name).get(key);
      if (etag && current && String(current.etag) !== etag) throw new HttpError(412, 'changed');
      store(name).set(key, { ...entity, etag: ++version });
    },
    async delete(rowKey) {
      store(name).delete(rowKey);
    },
  });
  /** Seed raw entities (snake_case, like the agent writes them). */
  const seed = (name: string, rows: Record<string, unknown>[]) => {
    for (const row of rows) store(name).set(String(row.id), { PartitionKey: 'default', RowKey: row.id, ...row, etag: ++version });
  };
  return { tables: createTables(factory), data, store, seed };
}

export function memoryBlobs(): BlobStore & { items: Map<string, { data: Buffer; contentType: string }> } {
  const items = new Map<string, { data: Buffer; contentType: string }>();
  return {
    items,
    async upload(container, name, data, contentType) {
      items.set(`${container}/${name}`, { data, contentType });
    },
    async download(container, name) {
      const item = items.get(`${container}/${name}`);
      return item ? { stream: Readable.from([item.data]), contentType: item.contentType, size: item.data.length } : null;
    },
    async delete(container, name) {
      items.delete(`${container}/${name}`);
    },
    async list(container) {
      return [...items.entries()]
        .filter(([key]) => key.startsWith(`${container}/`))
        .map(([key, item]) => ({ name: key.slice(container.length + 1), size: item.data.length, lastModified: '2025-01-01T00:00:00Z' }));
    },
  };
}

export function fakeAgent(events: AgentEvent[] = [{ type: 'delta', text: 'Hi' }, { type: 'done' }]): AgentClient & { sent: string[] } {
  const sent: string[] = [];
  let n = 0;
  return {
    sent,
    async createConversation() {
      return `conv_${++n}`;
    },
    async deleteConversation() {},
    async listMessages() {
      return [];
    },
    async *send(_id, text) {
      sent.push(text);
      yield* events;
    },
  };
}
